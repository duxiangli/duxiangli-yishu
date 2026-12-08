"use client";

import * as React from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Database,
  ShieldAlert,
  Wrench,
  X,
} from "lucide-react";
import { Badge, Button, useToast } from "@/components/ui/kit";
import { useT } from "@/lib/i18n";
import type { AgentTraceItem, CriticReport, MemoryPatchProposal, TextPatchProposal } from "@/lib/ai/agent/v2/types";
import { copyText } from "@/lib/ui/clipboard";
import { cn } from "@/lib/ui/cn";

interface AgentTraceCardProps {
  traces: AgentTraceItem[];
  criticReport?: CriticReport | null;
  textPatches?: TextPatchProposal[];
  /** 每条补丁是否已合入整章 pending 候选（false = 原文定位失败，需标示「未能自动定位」） */
  mergedPatchFlags?: boolean[];
  /** 已合入整章候选、可在左侧 AgentReview 对照审阅的改动处数量 */
  reviewableCount?: number;
  /** 打开左侧主写作区 AgentReview 做上下对照审阅（绝不在此静默覆写正文） */
  onOpenReview?: () => void;
  /** 打开左侧 AgentReview 并滚动到该补丁对应的改动块 */
  onLocatePatch?: (patch: TextPatchProposal, index: number) => void;
  onDismissTextPatches?: () => void;
  memoryPatches?: MemoryPatchProposal[];
  onAutoRepair?: (report: CriticReport) => void;
  onDismissCritic?: () => void;
  repairing?: boolean;
  repairDone?: boolean;
}

const TOOL_LABEL: Record<string, string> = {
  search_manuscript: "检索前文",
  get_entity_state: "实体状态",
  get_character_knowledge: "角色认知",
  query_foreshadowing: "伏笔查询",
  query_conflicts: "冲突队列",
  read_chapter_slice: "补读远章",
  read_outline: "读取大纲",
  propose_outline_beat: "场次节拍",
  propose_text_patch: "正文补丁",
  trace_entity_timeline: "实体时间线",
  check_voice_samples: "对白口吻样本",
  verify_timeline_sequence: "时间线体检",
  propose_memory_patch: "记忆补丁建议",
};

export function AgentTraceCard({
  traces,
  criticReport,
  textPatches = [],
  mergedPatchFlags,
  reviewableCount = 0,
  onOpenReview,
  onLocatePatch,
  onDismissTextPatches,
  memoryPatches = [],
  onAutoRepair,
  onDismissCritic,
  repairing,
  repairDone,
}: AgentTraceCardProps) {
  const tr = useT();
  const { toast } = useToast();
  const [expanded, setExpanded] = React.useState(false);
  const [patchesCollapsed, setPatchesCollapsed] = React.useState(false);

  if (traces.length === 0 && !criticReport && textPatches.length === 0 && memoryPatches.length === 0) return null;

  const uniqueTools = [...new Set(traces.map((t) => tr(TOOL_LABEL[t.toolName] ?? t.toolName)))].slice(0, 3);
  const hasHighIssue = Boolean(criticReport && !criticReport.passed);

  return (
    <div className="min-w-0 space-y-1.5">
      {/* 默认折叠一行紧凑摘要 */}
      {traces.length > 0 ? (
        <div className="rounded-lg border border-line bg-surface-2/60 text-[11px]">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="flex w-full min-w-0 items-center justify-between gap-1.5 px-2.5 py-1.5 text-left text-ink-2 hover:text-ink"
          >
            <div className="flex min-w-0 items-center gap-1.5">
              {expanded ? (
                <ChevronDown className="size-3 shrink-0 text-ink-3" />
              ) : (
                <ChevronRight className="size-3 shrink-0 text-ink-3" />
              )}
              <Wrench className="size-3 shrink-0 text-ink-3" />
              <span className="truncate font-medium">
                {tr("已查证 {count} 步", { count: traces.length })}
                {uniqueTools.length > 0 ? ` · ${uniqueTools.join("/")}` : ""}
              </span>
            </div>
            {criticReport ? (
              <Badge tone={criticReport.passed ? "accent" : "danger"} className="shrink-0">
                {criticReport.passed ? tr("自检通过") : tr("自检告警")}
              </Badge>
            ) : null}
          </button>

          {expanded ? (
            <div className="space-y-1 border-t border-line px-2.5 py-2">
              {traces.map((t) => {
                // 入参为空对象时不渲染 {} 占位，避免顶行出现无意义文本
                const argsText = (t.argsSummary ?? "").trim();
                const hasArgs = argsText.length > 0 && argsText !== "{}";
                return (
                  <div
                    key={t.id}
                    className="flex min-w-0 items-start justify-between gap-2 rounded border border-line/70 bg-surface px-2 py-1 text-[10.5px]"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className="shrink-0 whitespace-nowrap font-medium text-ink">
                          {tr(TOOL_LABEL[t.toolName] ?? t.toolName)}
                        </span>
                        {t.parallelGroupId ? (
                          <span className="shrink-0 whitespace-nowrap rounded bg-accent-soft px-1 py-0.2 text-[9.5px] text-accent">
                            {tr("并发")}
                          </span>
                        ) : null}
                        {hasArgs ? (
                          <span className="min-w-0 flex-1 truncate text-[10px] text-ink-3" title={argsText}>
                            {argsText}
                          </span>
                        ) : null}
                      </div>
                      {t.resultSummary ? (
                        <p className={cn("mt-0.5 truncate text-[10px]", t.ok === false ? "text-danger" : "text-ink-2")}>
                          {t.resultSummary}
                        </p>
                      ) : null}
                    </div>
                    <div className="flex shrink-0 items-center gap-1 whitespace-nowrap text-[10px] text-ink-3">
                      {typeof t.durationMs === "number" ? (
                        <span className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap">
                          <Clock className="size-2.5 shrink-0" />
                          {t.durationMs}ms
                        </span>
                      ) : null}
                      {t.ok === true ? (
                        <CheckCircle2 className="size-3 shrink-0 text-emerald-500" />
                      ) : t.ok === false ? (
                        <AlertTriangle className="size-3 shrink-0 text-danger" />
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : null}
        </div>
      ) : null}

      {/* 高危一致性终审警报条 */}
      {hasHighIssue && criticReport ? (
        <div
          data-agent-critic-alert="true"
          className="space-y-2 rounded-lg border border-danger/45 bg-danger/10 p-2.5 text-[11px]"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-medium text-danger">
              <ShieldAlert className="size-3.5 shrink-0" />
              <span>{tr("写后一致性自检发现 {count} 处高危冲突", { count: criticReport.issues.length })}</span>
            </div>
            <div className="flex items-center gap-1">
              <Badge tone="default">
                {criticReport.tier === "hybrid" || criticReport.usedModelReview
                  ? tr("混合语义终审")
                  : tr("规则快检")}
              </Badge>
              <Badge tone="danger">{criticReport.score}/100</Badge>
            </div>
          </div>
          <div className="space-y-1">
            {criticReport.issues.slice(0, 4).map((iss, idx) => (
              <div key={idx} className="rounded border border-danger/25 bg-surface/90 p-1.5 text-[10.5px]">
                <div className="break-words font-medium text-ink">{iss.reason}</div>
                {iss.quote ? (
                  <div className="mt-0.5 truncate text-[10px] text-danger">
                    {tr("触发片段：")}{iss.quote}
                  </div>
                ) : null}
                <div className="mt-0.5 text-[10px] text-ink-3">{iss.fixHint}</div>
              </div>
            ))}
          </div>
          <div className="flex flex-wrap items-center justify-end gap-1.5">
            {onDismissCritic ? (
              <Button size="sm" variant="ghost" onClick={onDismissCritic}>
                {tr("忽略并进入审阅")}
              </Button>
            ) : null}
            {onAutoRepair || repairDone ? (
              <Button
                size="sm"
                variant="primary"
                disabled={repairing || repairDone || !onAutoRepair}
                onClick={() => onAutoRepair?.(criticReport)}
              >
                {repairDone
                  ? tr("已完成本轮自修")
                  : repairing
                    ? tr("自修中…")
                    : tr("一键定向自修")}
              </Button>
            ) : null}
          </div>
          {repairDone ? (
            <p className="text-[10px] text-ink-3">
              {tr("本轮服务端外科自修已达 1 次上限；可直接应用上方修订稿到正文，或重新发起生成。")}
            </p>
          ) : null}
        </div>
      ) : null}

      {/* 正文修订提案卡片（支持逐条预览与一键应用；锁金句冲突时明确说明原因） */}
      {textPatches.length > 0 ? (
        <div
          data-agent-text-patches="true"
          className="space-y-1.5 rounded-lg border border-accent/40 bg-surface-2/60 p-2.5 text-[11px]"
        >
          <div className="flex items-center justify-between gap-2 font-medium text-ink">
            <button
              type="button"
              onClick={() => setPatchesCollapsed((v) => !v)}
              className="flex min-w-0 items-center gap-1 text-left hover:text-accent"
            >
              {patchesCollapsed ? (
                <ChevronRight className="size-3.5 shrink-0 text-ink-3" />
              ) : (
                <ChevronDown className="size-3.5 shrink-0 text-ink-3" />
              )}
              <span className="truncate">{tr("正文修订提案（共 {count} 条）", { count: textPatches.length })}</span>
            </button>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => setPatchesCollapsed((v) => !v)}
                className="rounded px-1.5 py-0.5 text-[10px] text-ink-3 transition-colors hover:bg-surface hover:text-ink"
              >
                {patchesCollapsed ? tr("展开") : tr("收起")}
              </button>
              {onDismissTextPatches ? (
                <button
                  type="button"
                  onClick={onDismissTextPatches}
                  aria-label={tr("退出提案面板")}
                  title={tr("退出提案面板")}
                  className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] text-ink-3 transition-colors hover:bg-surface hover:text-danger"
                >
                  <X className="size-3" />
                  <span>{tr("退出")}</span>
                </button>
              ) : null}
            </div>
          </div>
          {reviewableCount > 0 && onOpenReview ? (
            <Button size="sm" variant="primary" className="w-full justify-center" onClick={onOpenReview}>
              {tr("在正文中对照审阅（共 {count} 处）", { count: reviewableCount })}
            </Button>
          ) : null}
          {!patchesCollapsed ? (
          <div className="scroll-thin max-h-[min(42vh,340px)] space-y-1.5 overflow-y-auto pr-1">
          {textPatches.map((patch, idx) => {
            const unlocated = mergedPatchFlags?.[idx] === false;
            return (
              <div
                key={`${patch.anchorQuote.slice(0, 20)}-${idx}`}
                className="space-y-1.5 rounded border border-line bg-surface p-2 text-[10.5px]"
              >
                <div className="break-words font-medium text-ink">{patch.reason}</div>
                <div className="rounded border-l-2 border-danger/35 bg-danger/5 px-2 py-1 text-[10px] text-ink-3 line-through">
                  {patch.anchorQuote.slice(0, 140)}
                </div>
                <div className="rounded border-l-2 border-jade/45 bg-jade/5 px-2 py-1 text-[10.5px] text-ink">
                  {patch.replacementText.slice(0, 220)}
                </div>
                {patch.lockConflict ? (
                  <p className="text-[10px] text-danger">
                    {tr("该提案触碰章节锁金句，已阻止自动覆盖；请先在正文手动解锁，或复制修订稿手动微调。")}
                  </p>
                ) : null}
                <div className="flex flex-wrap items-center justify-end gap-1.5">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      void copyText(patch.replacementText);
                      toast({ title: tr("已复制修订稿"), tone: "success" });
                    }}
                  >
                    {tr("复制修订稿")}
                  </Button>
                  {unlocated ? (
                    <span className="mr-auto rounded bg-danger/10 px-1.5 py-0.5 text-[10px] text-danger">
                      {tr("未能自动定位")}
                    </span>
                  ) : onLocatePatch ? (
                    <Button size="sm" variant="secondary" onClick={() => onLocatePatch(patch, idx)}>
                      {tr("在正文中定位")}
                    </Button>
                  ) : null}
                </div>
              </div>
            );
          })}
          </div>
          ) : null}
        </div>
      ) : null}

      {/* 记忆补丁建议卡片（仅展示预览与复制，绝不自动写入 memory.db） */}
      {memoryPatches.length > 0 ? (
        <div
          data-agent-memory-patches="true"
          className="space-y-1.5 rounded-lg border border-accent/35 bg-surface-2/60 p-2.5 text-[11px]"
        >
          <div className="flex items-center gap-1.5 font-medium text-ink">
            <Database className="size-3.5 text-accent" />
            <span>{tr("记忆库补丁建议（需人工确认，未自动写入）")}</span>
          </div>
          {memoryPatches.map((mp) => (
            <div
              key={mp.id}
              className="space-y-1 rounded border border-line bg-surface p-2 text-[10.5px]"
            >
              <div className="flex items-center justify-between gap-2">
                <Badge tone="accent">{mp.patchType}</Badge>
                <button
                  type="button"
                  onClick={() => {
                    void copyText(JSON.stringify(mp, null, 2));
                    toast({ title: tr("已复制记忆补丁建议"), tone: "success" });
                  }}
                  className="inline-flex items-center gap-1 text-[10px] text-ink-3 hover:text-accent"
                >
                  <Copy className="size-3" />
                  <span>{tr("复制建议")}</span>
                </button>
              </div>
              <div className="break-words text-ink">{mp.reason}</div>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
