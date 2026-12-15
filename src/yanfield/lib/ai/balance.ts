import type { ProviderConfig } from "@/lib/types";
import { ProviderError } from "./provider-error";
import { getHarnessBridge, harnessRouteOf, type HarnessWallet } from "./harness-bridge";

export interface ProviderBalanceEntry {
  currency: "CNY" | "USD";
  total: string;
  granted: string;
  toppedUp: string;
}

export interface ProviderBalance {
  isAvailable: boolean;
  balances: ProviderBalanceEntry[];
  fetchedAt: string;
}

const OFFICIAL_HOST = "api.deepseek.com";
const DEEPSEEK_ACCOUNT_ROUTE = "deepseek-account";
const BALANCE_ENDPOINT = "https://api.deepseek.com/user/balance";
const REQUEST_TIMEOUT_MS = 15_000;
const AMOUNT_PATTERN = /^-?\d+(?:\.\d+)?$/;

const MESSAGES = {
  unsupported: "此服务暂未接入官方余额查询",
  accountMissing: "没有读到已登录的 DeepSeek 账号：请先在 DSH 里登录 DeepSeek 账号，或给这个服务填官方 API Key",
  missingKey: "请先填写 API Key",
  unauthorized: "余额查询鉴权失败，请检查 API Key",
  badShape: "余额接口返回格式不受支持",
  badAmount: "余额接口返回金额格式异常",
} as const;

function hostnameOf(rawUrl: string): string | null {
  try {
    return new URL(rawUrl).hostname;
  } catch {
    return null;
  }
}

/** 只有 DeepSeek 官方直连地址才能用 API Key 查余额。 */
export function supportsBalance(target: Pick<ProviderConfig, "baseUrl">): boolean {
  return hostnameOf(target.baseUrl) === OFFICIAL_HOST;
}

/** DeepSeek 账号路由的余额由宿主的账号服务读取。 */
export function supportsAccountBalance(target: Pick<ProviderConfig, "kind" | "baseUrl">): boolean {
  return target.kind === "harness" && harnessRouteOf(target.baseUrl) === DEEPSEEK_ACCOUNT_ROUTE;
}

/** 面板底栏与设置页共用的「是否显示余额入口」判断。 */
export function providerShowsBalance(target: Pick<ProviderConfig, "kind" | "baseUrl">): boolean {
  if (supportsAccountBalance(target)) return true;
  return supportsBalance(target);
}

function toCents(raw: string): number {
  const trimmed = raw.trim();
  const decimal = /^(-?)(\d+)(?:\.(\d+))?$/.exec(trimmed);
  if (!decimal) return Math.round((Number(trimmed) || 0) * 100);
  const sign = decimal[1] === "-" ? -1 : 1;
  const whole = Number(decimal[2]) * 100;
  const fraction = Number((decimal[3] ?? "").padEnd(2, "0").slice(0, 2));
  return sign * (whole + fraction);
}

const centsToText = (cents: number): string => (Number.isFinite(cents) ? (cents / 100).toFixed(2) : "0.00");

function walletSum(wallets: HarnessWallet[], currency: "CNY" | "USD"): number {
  let total = 0;
  for (const wallet of wallets) {
    if (wallet.currency === currency) total += toCents(wallet.balance);
  }
  return total;
}

/** 把宿主钱包快照折算成面板需要的 total/granted/toppedUp 三段。 */
function summarizeWallets(topUps: HarnessWallet[], bonuses: HarnessWallet[]): ProviderBalanceEntry[] {
  const currencies = [...new Set([...topUps, ...bonuses].map((wallet) => wallet.currency))];
  // 人民币优先，与面板「余额 ¥xx」的主展示顺序一致。
  currencies.sort((left, right) => Number(right === "CNY") - Number(left === "CNY"));
  const summary: ProviderBalanceEntry[] = [];
  for (const currency of currencies) {
    const toppedUp = walletSum(topUps, currency);
    const granted = walletSum(bonuses, currency);
    summary.push({
      currency,
      total: centsToText(toppedUp + granted),
      granted: centsToText(granted),
      toppedUp: centsToText(toppedUp),
    });
  }
  return summary;
}

function balanceErrorDetail(error: unknown): string {
  return error instanceof Error && error.message ? `：${error.message}` : "";
}

async function fromHarnessAccount(): Promise<ProviderBalance> {
  const bridge = getHarnessBridge();
  const readBalance = bridge?.accountBalance;
  if (!bridge || !readBalance) throw new ProviderError(MESSAGES.unsupported, 400);
  let snapshot;
  try {
    snapshot = await readBalance.call(bridge);
  } catch (error) {
    throw new ProviderError(`余额查询失败${balanceErrorDetail(error)}`, 502);
  }
  if (!snapshot) throw new ProviderError(MESSAGES.accountMissing, 400);
  const balances = summarizeWallets(snapshot.wallets, snapshot.bonusWallets);
  const funded = balances.some((entry) => Number(entry.total) > 0);
  return { isAvailable: funded, balances, fetchedAt: new Date().toISOString() };
}

function parseBalanceEntry(item: Record<string, unknown>): ProviderBalanceEntry {
  const currency = String(item.currency);
  const amounts = [item.total_balance, item.granted_balance, item.topped_up_balance];
  const currencyOk = currency === "CNY" || currency === "USD";
  const amountsOk = amounts.every((value) => typeof value === "string" && AMOUNT_PATTERN.test(value));
  if (!currencyOk || !amountsOk) throw new ProviderError(MESSAGES.badAmount);
  return {
    currency: currency as "CNY" | "USD",
    total: String(item.total_balance),
    granted: String(item.granted_balance),
    toppedUp: String(item.topped_up_balance),
  };
}

async function fromOfficialApi(target: ProviderConfig): Promise<ProviderBalance> {
  const apiKey = target.apiKey?.trim();
  if (!apiKey) throw new ProviderError(MESSAGES.missingKey, 400);
  const response = await fetch(BALANCE_ENDPOINT, {
    headers: { Authorization: `Bearer ${apiKey}` },
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    const denied = response.status === 401;
    const text = denied ? MESSAGES.unauthorized : `余额查询失败（HTTP ${response.status}），请稍后刷新`;
    throw new ProviderError(text, response.status);
  }
  const payload = await response.json();
  if (typeof payload?.is_available !== "boolean" || !Array.isArray(payload.balance_infos)) {
    throw new ProviderError(MESSAGES.badShape);
  }
  const entries: ProviderBalanceEntry[] = [];
  for (const raw of payload.balance_infos as Record<string, unknown>[]) {
    entries.push(parseBalanceEntry(raw));
  }
  return { isAvailable: payload.is_available, balances: entries, fetchedAt: new Date().toISOString() };
}

export async function getProviderBalance(target: ProviderConfig): Promise<ProviderBalance> {
  if (supportsAccountBalance(target)) return fromHarnessAccount();
  if (!supportsBalance(target)) throw new ProviderError(MESSAGES.unsupported, 400);
  return fromOfficialApi(target);
}
