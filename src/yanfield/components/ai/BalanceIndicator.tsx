"use client";

import * as React from "react";
import { Wallet } from "lucide-react";
import { apiPost } from "@/lib/client/api";
import { providerShowsBalance, type ProviderBalance } from "@/lib/ai/balance";
import type { ProviderConfig } from "@/lib/types";
import { type Translate, useT } from "@/lib/i18n";
import { cn } from "@/lib/ui/cn";

type QueryState =
  | { phase: "idle" | "loading" }
  | { phase: "ready"; snapshot: ProviderBalance }
  | { phase: "error"; reason: string };

const CURRENCY_GLYPH: Record<"CNY" | "USD", string> = { CNY: "¥", USD: "$" };

function leadingBalance(payload: ProviderBalance): ProviderBalance["balances"][number] | null {
  const cny = payload.balances.find((row) => row.currency === "CNY");
  return cny ?? payload.balances[0] ?? null;
}

function displayAmount(currency: "CNY" | "USD", raw: string): string {
  const value = Number(raw);
  const digits = Number.isFinite(value) ? value.toFixed(2) : raw;
  return `${CURRENCY_GLYPH[currency]}${digits}`;
}

function tooltipLines(payload: ProviderBalance, tr: Translate): string {
  const statusLine = payload.isAvailable ? tr("DeepSeek 账户可用") : tr("DeepSeek 账户不可用（余额不足）");
  const detailLines = payload.balances.map((row) =>
    tr("{currency}：余额 {total}（赠送 {granted} · 充值 {toppedUp}）", {
      currency: row.currency === "CNY" ? tr("人民币") : tr("美元"),
      total: row.total, granted: row.granted, toppedUp: row.toppedUp,
    }),
  );
  const stamp = new Date(payload.fetchedAt).toLocaleString();
  const tail = [tr("查询于 {time}", { time: stamp }), tr("点击刷新余额")];
  return [statusLine, ...detailLines, ...tail].join("\n");
}

function useBalanceQuery(provider: ProviderConfig | null, tr: Translate) {
  const [queryState, setQueryState] = React.useState<QueryState>({ phase: "idle" });
  const live = React.useRef(true);
  const requestNumber = React.useRef(0);
  const providerId = provider?.id ?? "";
  const eligible = provider !== null && providerShowsBalance(provider);

  React.useEffect(() => {
    live.current = true;
    return function cancelAlive() { live.current = false; };
  }, []);

  React.useEffect(() => {
    requestNumber.current += 1;
    setQueryState({ phase: "idle" });
  }, [providerId]);

  const run = React.useCallback(async () => {
    if (!eligible || !providerId) return;
    const ticket = requestNumber.current + 1;
    requestNumber.current = ticket;
    setQueryState((previous) => (previous.phase === "loading" ? previous : { phase: "loading" }));
    try {
      const snapshot = await apiPost<ProviderBalance>(`/api/providers/${encodeURIComponent(providerId)}/balance`);
      if (live.current && ticket === requestNumber.current) setQueryState({ phase: "ready", snapshot });
    } catch (failure) {
      if (!live.current || ticket !== requestNumber.current) return;
      const reason = failure instanceof Error ? failure.message : tr("余额查询失败，请稍后重试");
      setQueryState({ phase: "error", reason });
    }
  }, [eligible, providerId, tr]);

  return { queryState, eligible, run };
}

export interface BalanceIndicatorProps { provider: ProviderConfig | null; className?: string; }

function describeButton(queryState: QueryState, tr: Translate): { text: string; tooltip: string; busy: boolean } {
  if (queryState.phase === "loading") {
    return { text: tr("查询中…"), tooltip: tr("正在查询 DeepSeek 账户余额…"), busy: true };
  }
  if (queryState.phase === "error") {
    return {
      text: tr("查询失败"),
      tooltip: tr("{message}（点击重试）", { message: queryState.reason }),
      busy: false,
    };
  }
  if (queryState.phase === "ready") {
    const row = leadingBalance(queryState.snapshot);
    const text = row ? tr("余额 {amount}", { amount: displayAmount(row.currency, row.total) }) : tr("余额");
    return { text, tooltip: tooltipLines(queryState.snapshot, tr), busy: false };
  }
  return { text: tr("余额"), tooltip: tr("查询 DeepSeek 账户余额（点击查询）"), busy: false };
}

export function BalanceIndicator({ provider, className }: BalanceIndicatorProps) {
  const tr = useT();
  const { queryState, eligible, run } = useBalanceQuery(provider, tr);
  if (!provider || !eligible) return null;
  const view = describeButton(queryState, tr);

  return (
    <button
      type="button"
      data-testid="balance-indicator"
      aria-label={view.busy ? tr("正在查询 DeepSeek 账户余额") : tr("查询 DeepSeek 账户余额")}
      aria-busy={view.busy}
      title={view.tooltip}
      onClick={() => void run()}
      className={cn(
        'transition-colors tabular-nums text-[10.5px] px-1 rounded whitespace-nowrap gap-1 items-center shrink-0 max-w-[9.5rem] h-6 flex',
        queryState.phase === "error" ? 'text-danger hover:bg-danger/10' : 'hover:text-ink hover:bg-surface-2 text-ink-3',
        view.busy && "opacity-70",
        className,
      )}
    >
      <Wallet className='shrink-0 size-3' strokeWidth={1.5} aria-hidden />
      <span className='truncate'>{view.text}</span>
    </button>
  );
}

export default BalanceIndicator;
