"use client";
import * as React from "react";
import { Coins, Database, Gauge } from "lucide-react";
import { estimateAiCost, formatCny, type TokenPrice } from "@/lib/ai/cost";
import { inputBreakdown } from "@/lib/ai/cache-usage";
import type { AiUsage } from "@/lib/types";
import { useT, type Translate } from "@/lib/i18n";
import { formatTokens } from "./utils";
import { isInsideComposedPath } from "@/lib/ui/composed";

function formatReported(value: NonNullable<AiUsage["reportedCost"]>): string {
  const symbol = value.currency === "USD" ? "US$" : "¥";
  return `${symbol}${value.amount.toLocaleString("en-US", { maximumFractionDigits: 6 })}`;
}

function buildBreakdownRows(input: {
  tr: Translate;
  promptTokens: number;
  completionTokens: number;
  calls?: number;
  latencyMs?: number;
  cost: number | null;
  cache: ReturnType<typeof inputBreakdown>;
  price: TokenPrice;
  actual?: NonNullable<AiUsage["reportedCost"]>;
  reportedCost?: AiUsage["reportedCost"];
  hasCacheReport: boolean;
}): Array<[string, string]> {
  const { tr, promptTokens, completionTokens, calls, latencyMs, cost, cache, price, actual, reportedCost, hasCacheReport } = input;
  const rows: Array<[string, string]> = [[tr("输入总量"), `${promptTokens.toLocaleString()} tokens`]];
  if (hasCacheReport) {
    const rateTitle = cache.unknown > 0 ? tr("已报告部分命中率") : tr("缓存命中率");
    const rateText = cache.reported > 0 ? `${((100 * cache.cached) / cache.reported).toFixed(1)}%` : "—";
    rows.push([rateTitle, rateText]);
    rows.push([tr("缓存命中"), `${cache.cached.toLocaleString()} tokens`]);
    rows.push([tr("缓存未命中"), `${cache.uncached.toLocaleString()} tokens`]);
  }
  if (cache.unknown > 0) rows.push([tr("缓存未报告"), `${cache.unknown.toLocaleString()} tokens`]);
  rows.push([tr("输出"), `${completionTokens.toLocaleString()} tokens`]);
  if (calls !== undefined) rows.push([tr("调用"), tr("{calls} 次", { count: calls, calls })]);
  if (latencyMs) rows.push([tr("耗时"), tr("{seconds} 秒", { seconds: (latencyMs / 1000).toFixed(1) })]);
  const feeTitle = actual ? tr("接口费用") : tr("预估费用");
  const feeValue = actual
    ? formatReported(actual)
    : cost === null
      ? cache.cached > 0 && price.cachedInputPerMillion == null
        ? tr("未设置缓存单价")
        : tr("未设置单价")
      : formatCny(cost);
  rows.push([feeTitle, feeValue]);
  if (reportedCost && !actual) rows.push([tr("接口部分费用"), formatReported(reportedCost)]);
  return rows;
}

function spendNotice(input: {
  tr: Translate;
  scope: string;
  actual?: NonNullable<AiUsage["reportedCost"]>;
  reportedCost?: AiUsage["reportedCost"];
  cache: ReturnType<typeof inputBreakdown>;
  price: TokenPrice;
  estimatedTokens?: boolean;
}): string {
  const { tr, scope, actual, reportedCost, cache, price, estimatedTokens } = input;
  const base =
    scope === "今日"
      ? tr("今日合计按 token 与配置单价预估，每次调用的接口费用见消息用量。")
      : actual
        ? tr("费用由服务商接口返回，保留原币种。")
        : reportedCost
          ? tr("部分调用未返回费用，不能视为本轮完整账单。预估按设置中的单价计算。")
          : tr("接口未提供可识别费用，预估按设置中的单价计算。");
  return [
    base,
    cache.unknown > 0 ? tr(" 未报告缓存的输入按普通单价估算，不能作为实付金额。") : "",
    cache.cached > 0 && price.cachedInputPerMillion == null ? tr(" 缓存命中单价尚未配置。") : "",
    estimatedTokens ? tr(" Token 也是本地估算。") : "",
    scope === "今日" ? tr(" 日累计可能包含本地估算的 token。") : "",
  ].join("");
}

export function UsageIndicator(props: {
  promptTokens: number;
  completionTokens: number;
  price: TokenPrice;
  calls?: number;
  latencyMs?: number;
  iconOnly?: boolean;
  label?: string;
  reportedCost?: AiUsage["reportedCost"];
  estimatedTokens?: boolean;
  cachedInputTokens?: number;
  cacheReportedInputTokens?: number;
}) {
  const tr = useT();
  const [open, setOpen] = React.useState(false);
  const anchorRef = React.useRef<HTMLDivElement>(null);
  const compact = props.iconOnly ?? false;
  const scope = props.label ?? "本次";
  const inTokens = props.promptTokens;
  const outTokens = props.completionTokens;

  React.useEffect(() => {
    if (!open) return;
    const onOutside = (event: PointerEvent) => {
      if (!isInsideComposedPath(event, [anchorRef.current])) setOpen(false);
    };
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onOutside);
    document.addEventListener("keydown", onEscape);
    return () => {
      document.removeEventListener("pointerdown", onOutside);
      document.removeEventListener("keydown", onEscape);
    };
  }, [open]);

  const total = inTokens + outTokens;
  const cost = estimateAiCost(inTokens, outTokens, props.price, {
    cachedInputTokens: props.cachedInputTokens,
    cacheReportedInputTokens: props.cacheReportedInputTokens,
  });
  const cache = inputBreakdown(inTokens, {
    cachedInputTokens: props.cachedInputTokens,
    cacheReportedInputTokens: props.cacheReportedInputTokens,
  });
  const actual = props.reportedCost?.complete ? props.reportedCost : undefined;
  const costText = actual
    ? tr("接口 {cost}", { cost: formatReported(actual) })
    : cost === null
      ? tr("费用未知")
      : tr("预估 {cost}", { cost: formatCny(cost) });
  const rows = open
    ? buildBreakdownRows({
        tr,
        promptTokens: inTokens,
        completionTokens: outTokens,
        calls: props.calls,
        latencyMs: props.latencyMs,
        cost,
        cache,
        price: props.price,
        actual,
        reportedCost: props.reportedCost,
        hasCacheReport: props.cacheReportedInputTokens !== undefined,
      })
    : [];
  const notice = open
    ? spendNotice({
        tr,
        scope,
        actual,
        reportedCost: props.reportedCost,
        cache,
        price: props.price,
        estimatedTokens: props.estimatedTokens,
      })
    : "";

  return (
    <div ref={anchorRef} className='min-w-0 relative'>
      <button
        type="button"
        aria-label={tr("查看{label}用量与费用", { label: tr(scope) })}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className='transition-colors tabular-nums text-[10px] px-1 rounded whitespace-nowrap gap-1.5 items-center h-6 flex hover:text-ink hover:bg-surface-2 text-ink-3'
      >
        <Database className='size-3' strokeWidth={1.5} />
        {compact ? null : (
          <>
            {scope === "今日" ? <span className='text-ink-4'>{tr("今日")}</span> : null}
            <span>{formatTokens(total)} tok</span>
            <span className='mx-1 text-line-strong'>·</span>
            <Coins className='size-3' strokeWidth={1.5} />
            <span>{costText}</span>
          </>
        )}
      </button>
      {open ? (
        <div
          role="dialog"
          aria-label={tr("{label}用量明细", { label: tr(scope) })}
          className='border-line bg-surface text-ink-2 shadow-float absolute bottom-full left-0 z-50 mb-2 w-72 max-w-[calc(100vw-2rem)] rounded-lg border p-4 text-[12px]'
        >
          <p className='font-medium mb-3 text-ink'>{tr("{label}用量", { label: tr(scope) })}</p>
          <dl className='tabular-nums space-y-2'>
            {rows.map(([name, value]) => (
              <div key={name} className='gap-3 justify-between flex'>
                <dt className='text-ink-3'>{name}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
          <p className='leading-relaxed text-[10px] pt-2 border-t mt-3 text-ink-4 border-line'>{notice}</p>
        </div>
      ) : null}
    </div>
  );
}

export function ContextStatus(props: {
  tokens: number;
  budget: number;
  onClick: () => void;
  loading?: boolean;
  error?: string | null;
}) {
  const tr = useT();
  const { tokens, budget, loading, error } = props;
  const percentLabel = budget > 0 ? `${Math.round((tokens / budget) * 100)}%` : tr("不限");
  const statusText = props.loading ? "…" : props.error ? "—" : percentLabel;
  const title =
    error ||
    tr("预计上下文 {tokens} / {budget} tokens", {
      tokens: formatTokens(tokens),
      budget: budget > 0 ? formatTokens(budget) : tr("不限"),
    });
  return (
    <button
      type="button"
      aria-label={tr("查看上下文用量")}
      title={title}
      onClick={props.onClick}
      className='tabular-nums text-[10px] px-1 gap-1.5 items-center shrink-0 h-6 flex ml-auto hover:text-ink text-ink-3'
    >
      <Gauge className='size-3' strokeWidth={1.5} />
      {statusText}
    </button>
  );
}
