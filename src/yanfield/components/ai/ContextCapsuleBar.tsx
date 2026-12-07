"use client";

import * as React from "react";
import { AlertTriangle, Archive, ChevronDown, ChevronUp, Lock, RotateCcw, Sparkles, X } from "lucide-react";
import { useT } from "@/lib/i18n";
import type { AssembledMemoryContext, MemoryContextCapsule } from "@/lib/types";
import { cn } from "@/lib/ui/cn";
import { formatTokens } from "./utils";

export interface ContextCapsuleBarProps {
  memoryContext: AssembledMemoryContext | null | undefined;
  excludedTagIds: string[];
  onExcludeTag: (tagId: string) => void;
  onRestoreAll: () => void;
  onOpenDrawer?: () => void;
  onExtractChapter?: () => void;
  extracting?: boolean;
  canExtract?: boolean;
  loading?: boolean;
  openConflictCount?: number;
  conflictBlocked?: boolean;
  onOpenConflicts?: () => void;
  onOpenArcCompaction?: (range: { startSeq: number; endSeq: number; isStale?: boolean }) => void;
  className?: string;
}

const COMPACT_CAPSULE_LIMIT = 6;

const LAYER_BADGE_CLASS: Record<MemoryContextCapsule["layer"], string> = {
  L2: "bg-accent-soft text-accent border-accent/25",
  L4: "bg-gold/15 text-gold border-gold/30",
  L3: "bg-surface-2 text-ink-2 border-line",
  L1: "bg-surface-2 text-ink-3 border-line/80",
};

/**
 * 写前准备态：L1–L4 确定性上下文胶囊栏与双封顶预算条（收敛于 AiPanel 顶部）。
 */
export function ContextCapsuleBar({
  memoryContext,
  excludedTagIds,
  onExcludeTag,
  onRestoreAll,
  onOpenDrawer,
  onExtractChapter,
  extracting = false,
  canExtract = false,
  loading = false,
  openConflictCount = 0,
  conflictBlocked = false,
  onOpenConflicts,
  onOpenArcCompaction,
  className,
}: ContextCapsuleBarProps) {
  const tr = useT();
  const [collapsed, setCollapsed] = React.useState(true);
  const [expandedAll, setExpandedAll] = React.useState(false);
  const [diagnosticsOpen, setDiagnosticsOpen] = React.useState(false);

  if (!memoryContext) return null;

  const { usedTokens, hardCapTokens, overflowWarning, capsules } = memoryContext;
  const isOverflow = overflowWarning?.code === "L2_EXCEEDS_CAP";
  const usagePercent = hardCapTokens > 0 ? Math.round((usedTokens / hardCapTokens) * 100) : 0;
  const barWidth = Math.min(100, Math.max(0, usagePercent));
  const barTone = isOverflow || usagePercent >= 90 ? "bg-danger" : usagePercent >= 65 ? "bg-gold" : "bg-jade";

  const activeCapsules = capsules.filter((c) => c.included);
  const visibleCapsules = expandedAll ? activeCapsules : activeCapsules.slice(0, COMPACT_CAPSULE_LIMIT);
  const hiddenCount = Math.max(0, activeCapsules.length - visibleCapsules.length);
  const spilloverTotal = memoryContext.budget?.spilloverTotal ?? 0;
  const droppedItems = memoryContext.dropped ?? [];
  const unregisteredWarning = (memoryContext.warnings ?? []).find((w) => w.code === "UNREGISTERED_TERMS");
  const unregisteredTerms =
    unregisteredWarning && unregisteredWarning.code === "UNREGISTERED_TERMS" ? unregisteredWarning.terms : [];
  const hasDiagnostics = droppedItems.length > 0 || unregisteredTerms.length > 0;

  return (
    <div
      data-yf-context-capsule-bar
      className={cn(
        "shrink-0 border-b border-line bg-surface px-2.5 py-1.5 text-[11px] text-ink-2",
        className,
      )}
    >
      {/* 顶行：单行紧凑摘要栏（预算条 + 紧凑状态徽标 + 抽取 + 展开/折叠） */}
      <div className="flex min-w-0 items-center gap-1.5">
        <button
          type="button"
          onClick={() => setCollapsed((v) => !v)}
          aria-expanded={!collapsed}
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded px-1 py-0.5 text-left transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
          title={tr("查看上下文分节明细")}
        >
          <span className="shrink-0 font-medium text-ink-2">{tr("记忆上下文")}</span>
          <div className="h-1.5 min-w-[32px] flex-1 overflow-hidden rounded-full bg-surface-2">
            <div className={cn("h-full rounded-full transition-all duration-200", barTone)} style={{ width: `${barWidth}%` }} />
          </div>
          <span
            className={cn(
              "shrink-0 tabular-nums text-[10.5px]",
              isOverflow ? "font-semibold text-danger" : "text-ink-3",
            )}
          >
            {formatTokens(usedTokens)} / {formatTokens(hardCapTokens)}
          </span>
        </button>

        {collapsed && isOverflow ? (
          <button
            type="button"
            onClick={() => setCollapsed(false)}
            className="inline-flex shrink-0 items-center gap-0.5 rounded border border-danger/40 bg-danger/15 px-1.5 py-0.5 text-[10px] font-medium text-danger"
          >
            <AlertTriangle className="size-2.5 shrink-0" />
            <span>{tr("溢出")}</span>
          </button>
        ) : collapsed && unregisteredTerms.length > 0 ? (
          <button
            type="button"
            onClick={() => {
              setCollapsed(false);
              setDiagnosticsOpen(true);
            }}
            className="inline-flex shrink-0 items-center gap-0.5 rounded border border-gold/40 bg-gold/15 px-1.5 py-0.5 text-[10px] font-medium text-gold"
          >
            <span>{tr("未登记专名 {count}", { count: unregisteredTerms.length })}</span>
          </button>
        ) : null}

        {onOpenConflicts && openConflictCount > 0 ? (
          <button
            type="button"
            onClick={onOpenConflicts}
            className={cn(
              "inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-medium transition-colors",
              conflictBlocked
                ? "border-danger/45 bg-danger/15 text-danger hover:bg-danger/20"
                : "border-gold/40 bg-gold/15 text-gold hover:bg-gold/25",
            )}
            title={tr("打开记忆冲突裁决队列")}
          >
            <AlertTriangle className="size-2.5 shrink-0" />
            <span className="tabular-nums">{openConflictCount}</span>
          </button>
        ) : null}

        {canExtract && onExtractChapter ? (
          <button
            type="button"
            disabled={extracting}
            onClick={onExtractChapter}
            className={cn(
              "inline-flex shrink-0 items-center gap-1 rounded border border-line bg-surface-2 px-1.5 py-0.5 text-[10px] font-medium text-ink-2 transition-colors hover:border-accent/40 hover:text-accent disabled:opacity-50",
            )}
            title={tr("从本章正文抽取结构化状态变更")}
          >
            <Sparkles className={cn("size-3", extracting && "animate-pulse text-accent")} />
            <span>{extracting ? tr("抽取中…") : tr("抽取")}</span>
          </button>
        ) : null}

        <button
          type="button"
          onClick={() => setCollapsed((v) => !v)}
          aria-expanded={!collapsed}
          aria-label={collapsed ? tr("展开记忆胶囊栏") : tr("收起记忆胶囊栏")}
          className="inline-flex size-5 shrink-0 items-center justify-center rounded text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink"
        >
          {collapsed ? <ChevronDown className="size-3.5" /> : <ChevronUp className="size-3.5" />}
        </button>
      </div>

      {/* 展开区（限高滚动，避免挤没对话区） */}
      {!collapsed ? (
        <div className="scroll-thin max-h-[38vh] overflow-y-auto">
      {/* L2 超限护栏告警 */}
      {isOverflow ? (
        <div
          role="alert"
          className="mt-1.5 flex items-start gap-1.5 rounded border border-danger/35 bg-danger/10 px-2 py-1 text-[10.5px] text-danger"
        >
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0 break-words">
            {tr("当前窗口过小，必选 L2 核心快照已超限（已强制保留未截断）")}
          </span>
        </div>
      ) : null}

      {/* 分层胶囊区 */}
      <div className={cn("mt-1.5 flex flex-wrap items-center gap-1", loading && "opacity-70")}>
          {visibleCapsules.map((capsule) => (
            <span
              key={capsule.id}
              title={`${capsule.layer} · ${capsule.label} (${capsule.tokens} tokens)`}
              className={cn(
                "inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] leading-tight",
                LAYER_BADGE_CLASS[capsule.layer],
              )}
            >
              {!capsule.removable ? (
                <Lock className="size-2.5 shrink-0 opacity-80" aria-label={tr("必选核心记忆")} />
              ) : null}
              <span className="shrink-0 font-mono text-[9.5px] opacity-75">{capsule.layer}</span>
              <span className="max-w-[140px] truncate">{capsule.label}</span>
              <span className="shrink-0 tabular-nums opacity-70">{formatTokens(capsule.tokens)}</span>
              {capsule.removable ? (
                <button
                  type="button"
                  onClick={() => onExcludeTag(capsule.id)}
                  aria-label={tr("剔除上下文项")}
                  title={tr("从本次对话上下文中临时剔除")}
                  className="ml-0.5 inline-flex size-3.5 shrink-0 items-center justify-center rounded-full text-ink-3 transition-colors hover:bg-surface hover:text-danger"
                >
                  <X className="size-2.5" />
                </button>
              ) : null}
            </span>
          ))}

          {hiddenCount > 0 ? (
            <button
              type="button"
              onClick={() => setExpandedAll(true)}
              className="inline-flex items-center rounded-full border border-line bg-surface-2 px-2 py-0.5 text-[10.5px] text-ink-3 transition-colors hover:text-ink"
            >
              +{hiddenCount}
            </button>
          ) : expandedAll && activeCapsules.length > COMPACT_CAPSULE_LIMIT ? (
            <button
              type="button"
              onClick={() => setExpandedAll(false)}
              className="inline-flex items-center rounded-full border border-line bg-surface-2 px-2 py-0.5 text-[10.5px] text-ink-3 transition-colors hover:text-ink"
            >
              {tr("收起")}
            </button>
          ) : null}

          {excludedTagIds.length > 0 ? (
            <button
              type="button"
              onClick={onRestoreAll}
              className="inline-flex items-center gap-1 rounded-full border border-accent/30 bg-accent-soft px-2 py-0.5 text-[10.5px] text-accent transition-colors hover:bg-accent-soft/80"
            >
              <RotateCcw className="size-2.5" />
              <span>{tr("恢复已剔除项")} ({excludedTagIds.length})</span>
            </button>
          ) : null}

          {onOpenArcCompaction && memoryContext.staleArcRanges.length > 0
            ? memoryContext.staleArcRanges.map((range) => (
                <button
                  key={`arc-${range.startSeq}-${range.endSeq}`}
                  type="button"
                  onClick={() =>
                    onOpenArcCompaction({ startSeq: range.startSeq, endSeq: range.endSeq, isStale: true })
                  }
                  className="inline-flex items-center gap-1 rounded-full border border-gold/35 bg-gold/15 px-2 py-0.5 text-[10.5px] text-gold transition-colors hover:bg-gold/20"
                  title={tr("点击展开 10 章单元归档审阅卡")}
                >
                  <Archive className="size-2.5" />
                  <span>
                    {tr("第 {start}–{end} 章待归档", { start: range.startSeq, end: range.endSeq })}
                  </span>
                </button>
              ))
            : null}
          {onOpenDrawer ? (
            <button
              type="button"
              onClick={onOpenDrawer}
              className="inline-flex items-center rounded-full border border-line bg-surface-2 px-2 py-0.5 text-[10px] text-ink-3 transition-colors hover:text-ink"
            >
              {tr("查看明细")}
            </button>
          ) : null}
        </div>

      {/* P4-1 四区缓存前缀 / Spillover / 裁剪与未登记专名轻指标行 */}
      {memoryContext.staticZoneVersion !== undefined || spilloverTotal > 0 || hasDiagnostics ? (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5 border-t border-line/60 pt-1.5 text-[10px] text-ink-3">
          {memoryContext.staticZoneVersion !== undefined ? (
            <span className="inline-flex items-center gap-1 rounded bg-surface-2 px-1.5 py-0.5 font-mono text-[10px] text-ink-2">
              {tr("Zone A 缓存 v{version}", { version: memoryContext.staticZoneVersion })}
              <span className="tabular-nums text-ink-3">
                ({formatTokens(memoryContext.cachePrefixTokens ?? 0)})
              </span>
            </span>
          ) : null}

          {spilloverTotal > 0 ? (
            <span className="inline-flex items-center rounded bg-accent-soft/70 px-1.5 py-0.5 font-mono text-[10px] text-accent">
              Spillover +{formatTokens(spilloverTotal)} → C
            </span>
          ) : null}

          {droppedItems.length > 0 ? (
            <button
              type="button"
              onClick={() => setDiagnosticsOpen((v) => !v)}
              className="inline-flex items-center gap-1 rounded border border-line bg-surface-2 px-1.5 py-0.5 text-[10px] text-ink-2 transition-colors hover:border-accent/40 hover:text-ink"
            >
              <span>{tr("已裁 {count} 项", { count: droppedItems.length })}</span>
            </button>
          ) : null}

          {unregisteredTerms.length > 0 ? (
            <button
              type="button"
              onClick={() => setDiagnosticsOpen((v) => !v)}
              className="inline-flex items-center gap-1 rounded border border-gold/35 bg-gold/15 px-1.5 py-0.5 text-[10px] text-gold transition-colors hover:bg-gold/20"
            >
              <span>{tr("未登记专名 {count}", { count: unregisteredTerms.length })}</span>
            </button>
          ) : null}
        </div>
      ) : null}

      {!collapsed && diagnosticsOpen && hasDiagnostics ? (
        <div className="mt-1.5 space-y-1.5 rounded border border-line bg-surface-2/60 px-2 py-1.5 text-[10.5px] text-ink-2">
          {droppedItems.length > 0 ? (
            <div className="space-y-0.5">
              <div className="font-medium text-ink-3">{tr("已按条目边界裁剪")}</div>
              <div className="flex flex-wrap gap-1">
                {droppedItems.slice(0, 8).map((item) => (
                  <span
                    key={`${item.zone}-${item.itemId}`}
                    className="inline-flex max-w-full items-center gap-1 rounded bg-surface px-1.5 py-0.5 font-mono text-[10px] text-ink-3"
                  >
                    <span>Z{item.zone}</span>
                    <span className="max-w-[140px] truncate">{item.itemId}</span>
                    <span className="tabular-nums">({formatTokens(item.tokens)})</span>
                  </span>
                ))}
              </div>
            </div>
          ) : null}
          {unregisteredTerms.length > 0 ? (
            <div className="space-y-0.5">
              <div className="font-medium text-gold">{tr("检测到高频未登记专名")}</div>
              <div className="flex flex-wrap gap-1">
                {unregisteredTerms.map((term) => (
                  <span
                    key={term}
                    className="inline-flex rounded border border-gold/30 bg-gold/10 px-1.5 py-0.5 text-[10px] text-gold"
                  >
                    {term}
                  </span>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
        </div>
      ) : null}
    </div>
  );
}
