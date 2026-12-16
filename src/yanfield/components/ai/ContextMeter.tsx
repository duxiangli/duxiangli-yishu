"use client";

import * as React from "react";
import { ChevronUp, Gauge } from "lucide-react";
import { apiPost } from "@/lib/client/api";
import type { ContextConfig } from "@/lib/types";
import { Skeleton } from "@/components/ui/kit";
import { t, useT } from "@/lib/i18n";
import { cn } from "@/lib/ui/cn";
import type { ContextPreview, MentionRef } from "./types";
import { formatTokens, normalizeContextPreview } from "./utils";
import { budgetLabel } from "./model-info";

export interface UseContextPreviewOptions {
  novelId: string; chapterId?: string | null; config: ContextConfig; getSelection?: () => string;
  mentions?: MentionRef[]; excludedTagIds?: string[]; contextWindow?: number; enabled?: boolean;
}

export interface UseContextPreviewResult {
  data: ContextPreview | null; loading: boolean; error: string | null; refresh: () => void;
}

export function useContextPreview(options: UseContextPreviewOptions): UseContextPreviewResult {
  const { novelId, chapterId, config, getSelection, mentions = [], excludedTagIds = [], contextWindow, enabled = true } = options;
  const [snapshot, setSnapshot] = React.useState<ContextPreview | null>(null);
  const [inFlight, setInFlight] = React.useState(false);
  const [failure, setFailure] = React.useState<string | null>(null);
  const [generation, setGeneration] = React.useState(0);
  const configSignature = JSON.stringify(config);
  const mentionSignature = JSON.stringify(mentions);
  const excludedSignature = JSON.stringify(excludedTagIds);

  React.useEffect(() => {
    if (!enabled || !novelId) return;
    let cancelled = false;
    const delay = excludedTagIds.length > 0 ? 150 : 0;
    const handle = window.setTimeout(() => {
      if (cancelled) return;
      setInFlight(true);
      setFailure(null);
      const snippet = getSelection?.().trim();
      const body: Record<string, unknown> = {
        novelId, chapterId: chapterId ?? null, context: config,
        selection: snippet || undefined, mentions,
      };
      if (excludedTagIds.length > 0) { body.excludedTagIds = excludedTagIds; }
      if (typeof contextWindow === "number" && contextWindow > 0) { body.contextWindow = contextWindow; }
      apiPost<unknown>("/api/ai/context", body)
        .then((answer) => { if (!cancelled) setSnapshot(normalizeContextPreview(answer)); })
        .catch((reason: unknown) => {
          if (cancelled) return;
          setSnapshot(null);
          setFailure(reason instanceof Error ? reason.message : t("上下文预览不可用"));
        })
        .finally(() => { if (!cancelled) setInFlight(false); });
    }, delay);
    return () => {
      cancelled = true;
      window.clearTimeout(handle);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [novelId, chapterId, configSignature, mentions, mentionSignature, excludedSignature, contextWindow, getSelection, enabled, generation]);

  const refresh = React.useCallback(() => setGeneration((value) => value + 1), []);
  return { data: snapshot, loading: inFlight, error: failure, refresh };
}

export interface ContextMeterProps {
  data: ContextPreview | null; loading?: boolean; error?: string | null;
  onOpen: () => void; budget?: number; className?: string;
}

function describeMeter(preview: ContextPreview | null, budgetOverride: number | undefined, tr: ReturnType<typeof useT>) {
  const spent = preview?.totalTokens ?? 0;
  const ceiling = typeof budgetOverride === "number" ? budgetOverride : preview?.budget ?? 0;
  const ratio = ceiling > 0 ? Math.min(100, Math.round((spent / ceiling) * 100)) : 0;
  const barClass = ratio >= 85 ? "bg-danger" : ratio >= 60 ? "bg-gold" : "bg-jade";
  const caption = ceiling > 0
    ? tr("已用 {used} / {budget} tokens · {percent}%", { used: formatTokens(spent), budget: tr(budgetLabel(ceiling)), percent: ratio })
    : tr("已用 {used} tokens · 不限制", { used: formatTokens(spent) });
  return { ratio, barClass, caption };
}

export function ContextMeter(props: ContextMeterProps) {
  const tr = useT();
  const { data: preview, loading = false, error, budget, className } = props;
  const meter = describeMeter(preview, budget, tr);
  const mutedText = 'dark:text-ink-3 text-ink-4 text-[11px]';
  return (
    <button type="button" onClick={props.onOpen} title={tr("查看上下文分节明细")}
      className={cn(
        'duration-150 transition-colors text-left py-1.5 px-3 gap-2 items-center w-full flex focus-visible:outline-none focus-visible:bg-surface-2 hover:bg-surface-2 group',
        className,
      )}>
      <Gauge className='dark:text-ink-2 text-ink-3 shrink-0 size-3.5' />
      <span className='dark:text-ink-2 text-ink-3 text-[11px] shrink-0'>{tr("上下文")}</span>
      {loading && !preview ? (
        <Skeleton className='flex-1 h-1.5' />
      ) : error && !preview ? (
        <span className={cn(mutedText, 'truncate flex-1 min-w-0')} title={error}>{tr("预览不可用（点击查看）")}</span>
      ) : preview ? (
        <>
          <span className='bg-surface-2 rounded-full overflow-hidden flex-1 min-w-8 h-1.5 relative'>
            <span className={cn('duration-300 transition-all rounded-full left-0 inset-y-0 absolute', meter.barClass)} style={{ width: `${meter.ratio}%` }} />
          </span>
          <span className='dark:text-ink-2 text-ink-3 tabular-nums text-[11px] shrink-0'>{meter.caption}</span>
        </>
      ) : (
        <span className={cn(mutedText, 'truncate flex-1 min-w-0')}>{tr("点击预览上下文")}</span>
      )}
      <ChevronUp className='dark:text-ink-3 group-hover:-translate-y-0.5 duration-150 transition-transform text-ink-4 shrink-0 size-3' />
    </button>
  );
}
