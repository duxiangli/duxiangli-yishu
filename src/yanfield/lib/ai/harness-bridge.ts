/**
 * 易书与宿主运行时之间的窄桥接层。
 * 领域代码只依赖这里声明的契约，不直接引用宿主内部包。
 */

export interface HarnessBridge {
  /** 宿主当前采用的默认路由标识。 */
  providerRoute(): string;
  /** 可选的异步首选路由解析。 */
  preferredProviderRoute?(): Promise<string>;
  /** 宿主默认模型名。 */
  defaultModel(): string;
  /** 宿主对外暴露的供应方列表。 */
  listProviders(): { id: string; name: string }[];
  /** 查询指定路由下可用的模型目录。 */
  discoverModels(route: string): Promise<HarnessModel[]>;
  /** 获取宿主所有模型路由及其就绪状态。 */
  listRoutes?(): Promise<HarnessRouteOption[]>;
  /** 发起一次流式补全。 */
  stream(input: HarnessStreamInput): AsyncIterable<unknown>;
  /** 读取宿主账号余额；账号不可用或未登录时返回 null。 */
  accountBalance?(): Promise<HarnessAccountBalance | null>;
}

export interface HarnessRouteOption {
  models: HarnessModel[];
  unavailableReason?: string;
  available: boolean;
  name: string;
  id: string;
}

export interface HarnessModel {
  /** 模型唯一标识。 */
  id: string;
  /** 展示名称。 */
  label: string;
  /** 目录未给出上下文窗口时省略。 */
  contextWindow?: number;
  /** 选择器副标题使用的简述。 */
  description?: string;
}

export interface HarnessStreamInput {
  signal?: AbortSignal;
  tools?: unknown[];
  reasoningEffort?: string;
  temperature?: number;
  maxTokens?: number;
  messages: unknown[];
  model: string;
  provider: string;
}

export interface HarnessWallet {
  /** 十进制字符串，允许科学计数法形式。 */
  balance: string;
  currency: "CNY" | "USD";
}

export interface HarnessAccountBalance {
  /** 充值所得余额。 */
  wallets: HarnessWallet[];
  /** 赠送所得余额。 */
  bonusWallets: HarnessWallet[];
}

const ROUTE_NAMESPACE = "harness:";

const bridgeState: { active: HarnessBridge | null } = { active: null };

/** 解析 `harness:<routeId>` 形式的地址，非该格式返回 null。 */
export function harnessRouteOf(baseUrl: string | null | undefined): string | null {
  if (typeof baseUrl !== "string") return null;
  const trimmed = baseUrl.trim();
  if (!trimmed.startsWith(ROUTE_NAMESPACE)) return null;
  const routeId = trimmed.slice(ROUTE_NAMESPACE.length).trim();
  return routeId.length > 0 ? routeId : null;
}

/** 安装或清除当前进程使用的宿主桥接。 */
export function setHarnessBridge(next: HarnessBridge | null): void {
  bridgeState.active = next;
}

/** 读取当前进程已安装的宿主桥接；未安装时为 null。 */
export function getHarnessBridge(): HarnessBridge | null {
  return bridgeState.active;
}
