"use client";

import * as React from "react";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  Lock,
  RefreshCw,
  ShieldAlert,
  Trash2,
} from "lucide-react";
import { ApiError, apiDelete, apiGet, apiPost } from "@/lib/client/api";
import { useT } from "@/lib/i18n";
import { yanfieldPortal } from "@/lib/ui/portal";
import type {
  MemoryEvidenceAnchor,
  MemoryHookPriority,
  MemoryKnowledgeConfidence,
  MemoryKnowledgeSourceType,
  MemoryReconcilePreview,
  MemoryRiskLevel,
} from "@/lib/types";
import { cn } from "@/lib/ui/cn";
import { Button, useToast } from "@/components/ui/kit";

export interface ReviewEntityOp {
  local_id?: string;
  depends_on?: string[];
  confidence_score?: number;
  risk?: MemoryRiskLevel;
  evidence_anchor?: MemoryEvidenceAnchor;
  op: "set" | "unset" | "add_item" | "remove_item";
  entity_id: string;
  field: string;
  old_value?: unknown;
  new_value?: unknown;
  evidence: string;
}

export interface ReviewNewFact {
  local_id?: string;
  depends_on?: string[];
  confidence_score?: number;
  risk?: MemoryRiskLevel;
  evidence_anchor?: MemoryEvidenceAnchor;
  temp_key: string;
  summary: string;
  is_secret: boolean;
}

export interface ReviewKnowledgeEdge {
  local_id?: string;
  depends_on?: string[];
  confidence_score?: number;
  risk?: MemoryRiskLevel;
  evidence_anchor?: MemoryEvidenceAnchor;
  character_id: string;
  fact_ref: string;
  source_type: MemoryKnowledgeSourceType;
  confidence: MemoryKnowledgeConfidence;
  source_entity_id?: string | null;
  evidence_excerpt: string;
}

export type ReviewHookOp =
  | {
      local_id?: string;
      depends_on?: string[];
      confidence_score?: number;
      risk?: MemoryRiskLevel;
      evidence_anchor?: MemoryEvidenceAnchor;
      op: "plant";
      title: string;
      description: string;
      expected_payoff_seq?: number | null;
      priority?: MemoryHookPriority;
      entity_ids: string[];
    }
  | {
      local_id?: string;
      depends_on?: string[];
      confidence_score?: number;
      risk?: MemoryRiskLevel;
      evidence_anchor?: MemoryEvidenceAnchor;
      op: "trigger" | "close" | "abandon";
      hook_id: string;
      evidence: string;
    };

export interface ReviewDiffProposal {
  time_cursor_delta: string | null;
  touched_entity_ids: string[];
  entity_ops: ReviewEntityOp[];
  new_facts: ReviewNewFact[];
  knowledge_edges: ReviewKnowledgeEdge[];
  hook_ops: ReviewHookOp[];
  proposed_summary_200: string;
}

export interface ChapterDiffReviewResponse {
  novelId: string;
  chapterId: string;
  seqOrder: number;
  title: string;
  chapterState: string;
  currentContentHash: string;
  diff: {
    id: string;
    diffVersion: number;
    status: string;
    sourceContentHash: string;
    isStale: boolean;
    createdAt: string;
    proposal: ReviewDiffProposal;
    warnings: string[];
  } | null;
  entities: Array<{ id: string; type: string; name: string }>;
  facts: Array<{ id: string; summary: string; isSecret: boolean }>;
  hooks: Array<{ id: string; title: string; description: string; state: string }>;
}

export interface MemoryDiffReviewCardProps {
  novelId: string;
  chapterId: string;
  reviewData: ChapterDiffReviewResponse | null;
  extracting?: boolean;
  onReExtract: () => void;
  onConfirmed: (arcHint: { needed: boolean; startSeq: number; endSeq: number } | null) => void;
  onRejected: () => void;
  className?: string;
}

const NEW_FACT_RE = /^NEW_FACT_[1-9]\d*$/;

function formatDisplayVal(val: unknown): string {
  if (val === undefined || val === null) return "—";
  if (typeof val === "string") return val;
  return JSON.stringify(val);
}

/**
 * 写后审阅态：结构化 State Diff 审阅入账卡（内联呈现于 AiPanel 顶部）。
 * 含强制 NEW_FACT_n 悬空引用联动护栏与双 Hash 过期拦截。
 */
export function MemoryDiffReviewCard({
  novelId,
  chapterId,
  reviewData,
  extracting = false,
  onReExtract,
  onConfirmed,
  onRejected,
  className,
}: MemoryDiffReviewCardProps) {
  const tr = useT();
  const { toast } = useToast();
  const diff = reviewData?.diff ?? null;

  const [collapsed, setCollapsed] = React.useState(false);
  const [warningsOpen, setWarningsOpen] = React.useState(false);
  const [submitting, setSubmitting] = React.useState(false);
  const [rejecting, setRejecting] = React.useState(false);
  const [staleTriggered, setStaleTriggered] = React.useState(false);
  const [ambiguousIdx, setAmbiguousIdx] = React.useState<Record<string, number>>({});
  const [reconcilePreview, setReconcilePreview] = React.useState<MemoryReconcilePreview | null>(null);
  const openedAtRef = React.useRef<number>(Date.now());

  React.useEffect(() => {
    let cancelled = false;
    if (!novelId || !chapterId || !diff) {
      setReconcilePreview(null);
      return;
    }
    apiGet<MemoryReconcilePreview>(
      `/api/memory/reconcile/${encodeURIComponent(chapterId)}?novelId=${encodeURIComponent(novelId)}`,
    )
      .then((res) => {
        if (!cancelled) setReconcilePreview(res);
      })
      .catch(() => {
        if (!cancelled) setReconcilePreview(null);
      });
    return () => {
      cancelled = true;
    };
  }, [novelId, chapterId, diff?.id]);

  // 可编辑状态（随 diff.id 重置）
  const [useTimeCursor, setUseTimeCursor] = React.useState(true);
  const [timeCursor, setTimeCursor] = React.useState("");
  const [opsState, setOpsState] = React.useState<Array<{ checked: boolean; item: ReviewEntityOp }>>([]);
  const [factsState, setFactsState] = React.useState<Array<{ checked: boolean; item: ReviewNewFact }>>([]);
  const [edgesState, setEdgesState] = React.useState<Array<{ checked: boolean; item: ReviewKnowledgeEdge }>>([]);
  const [hooksState, setHooksState] = React.useState<Array<{ checked: boolean; item: ReviewHookOp }>>([]);
  const [summaryText, setSummaryText] = React.useState("");

  React.useEffect(() => {
    if (!diff) return;
    const p = diff.proposal;
    setStaleTriggered(diff.isStale);
    setAmbiguousIdx({});
    openedAtRef.current = Date.now();
    setUseTimeCursor(Boolean(p.time_cursor_delta));
    setTimeCursor(p.time_cursor_delta ?? "");
    setOpsState(p.entity_ops.map((item) => ({ checked: true, item: { ...item } })));
    setFactsState(p.new_facts.map((item) => ({ checked: true, item: { ...item } })));
    setEdgesState(p.knowledge_edges.map((item) => ({ checked: true, item: { ...item } })));
    setHooksState(p.hook_ops.map((item) => ({ checked: true, item: { ...item } })));
    setSummaryText(p.proposed_summary_200 ?? "");
  }, [diff?.id, diff?.isStale]);

  if (!reviewData || !diff) return null;

  const entityNameById = new Map(reviewData.entities.map((e) => [e.id, e.name]));
  const factSummaryById = new Map(reviewData.facts.map((f) => [f.id, f.summary]));
  const hookTitleById = new Map(reviewData.hooks.map((h) => [h.id, h.title]));

  // 强制联动护栏：当前勾选的新事实 temp_key 集合
  const checkedTempKeys = new Set(factsState.filter((f) => f.checked).map((f) => f.item.temp_key));
  const isEdgeDangling = (edge: ReviewKnowledgeEdge): boolean =>
    NEW_FACT_RE.test(edge.fact_ref) && !checkedTempKeys.has(edge.fact_ref);

  const isStale = diff.isStale || staleTriggered;

  const toggleNewFact = (index: number, nextChecked: boolean) => {
    const targetTempKey = factsState[index]?.item.temp_key;
    setFactsState((prev) => prev.map((row, i) => (i === index ? { ...row, checked: nextChecked } : row)));
    // 取消勾选某条 new_facts 时，自动取消勾选依赖该 temp_key 的 knowledge_edges
    if (!nextChecked && targetTempKey) {
      setEdgesState((prev) =>
        prev.map((row) => (row.item.fact_ref === targetTempKey ? { ...row, checked: false } : row)),
      );
    }
  };

  const handleConfirm = async () => {
    if (submitting || isStale) return;
    setSubmitting(true);
    try {
      const selectedNewFacts = factsState.filter((f) => f.checked).map((f) => f.item);
      const activeTempKeys = new Set(selectedNewFacts.map((f) => f.temp_key));
      const selectedEdges = edgesState
        .filter((e) => e.checked && (!NEW_FACT_RE.test(e.item.fact_ref) || activeTempKeys.has(e.item.fact_ref)))
        .map((e) => e.item);
      const selectedOps = opsState.filter((o) => o.checked).map((o) => o.item);
      const selectedHooks = hooksState.filter((h) => h.checked).map((h) => h.item);

      const res = await apiPost<{
        chapterId: string;
        diffId: string;
        arcCompactionHint: { needed: boolean; startSeq: number; endSeq: number } | null;
      }>(`/api/memory/diffs/${encodeURIComponent(chapterId)}`, {
        novelId,
        diffId: diff.id,
        expectedContentHash: reviewData.currentContentHash,
        time_cursor_delta: useTimeCursor && timeCursor.trim() ? timeCursor.trim() : null,
        touched_entity_ids: diff.proposal.touched_entity_ids,
        entity_ops: selectedOps,
        new_facts: selectedNewFacts,
        knowledge_edges: selectedEdges,
        hook_ops: selectedHooks,
        summary_200: summaryText.trim(),
        reviewDurationMs: Math.max(0, Date.now() - openedAtRef.current),
      });

      toast({ title: tr("记忆变更已合并入账"), tone: "success" });
      onConfirmed(res.arcCompactionHint ?? null);
    } catch (error) {
      const details = error instanceof ApiError ? (error.details as { code?: string } | undefined) : undefined;
      if (error instanceof ApiError && error.status === 409 && details?.code === "STALE_CONTENT_HASH") {
        setStaleTriggered(true);
        toast({
          title: tr("本章正文已在抽取后发生修改，当前提案已过期"),
          description: tr("请点击重新抽取以生成最新提案。"),
          tone: "error",
        });
      } else {
        toast({
          title: tr("入账失败"),
          description: error instanceof Error ? error.message : String(error),
          tone: "error",
        });
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleReject = async () => {
    if (rejecting) return;
    setRejecting(true);
    try {
      await apiDelete(`/api/memory/diffs/${encodeURIComponent(chapterId)}?novelId=${encodeURIComponent(novelId)}`);
      toast({ title: tr("已驳回本次记忆提案"), tone: "default" });
      onRejected();
    } catch (error) {
      toast({
        title: tr("驳回失败"),
        description: error instanceof Error ? error.message : String(error),
        tone: "error",
      });
    } finally {
      setRejecting(false);
    }
  };

  const jumpToEvidenceQuote = (quote: string, matchIndex = 0) => {
    const clean = quote.trim();
    if (!clean || typeof document === "undefined") return;
    // 编辑器挂在 shadow root 里：document.querySelector 穿不过 shadow 边界，必须先在当前 root 查。
    const rootNode = yanfieldPortal().getRootNode() as Document | ShadowRoot;
    const scope = typeof rootNode?.querySelector === "function" ? rootNode : document;
    const editorRoot = scope.querySelector(".ProseMirror") ?? document.querySelector(".ProseMirror");
    if (!editorRoot) return;
    const walker = document.createTreeWalker(editorRoot, NodeFilter.SHOW_TEXT);
    const hits: Array<{ node: Text; offset: number }> = [];
    let current = walker.nextNode();
    while (current) {
      const textNode = current as Text;
      const val = textNode.nodeValue ?? "";
      let pos = val.indexOf(clean);
      while (pos >= 0) {
        hits.push({ node: textNode, offset: pos });
        pos = val.indexOf(clean, pos + 1);
      }
      current = walker.nextNode();
    }
    const targetHit = hits[matchIndex % Math.max(1, hits.length)];
    if (!targetHit) return;
    try {
      const range = document.createRange();
      range.setStart(targetHit.node, targetHit.offset);
      range.setEnd(targetHit.node, Math.min(targetHit.node.length, targetHit.offset + clean.length));
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
      targetHit.node.parentElement?.scrollIntoView({ behavior: "smooth", block: "center" });
    } catch {
      /* ignore non-focusable DOM range */
    }
  };

  const highRiskCount =
    edgesState.length + opsState.filter((o) => o.item.risk === "high").length;

  const approveLowRiskOnly = () => {
    setOpsState((prev) => prev.map((r) => (r.item.risk === "low" ? { ...r, checked: true } : r)));
    setFactsState((prev) => prev.map((r) => (r.item.risk === "low" ? { ...r, checked: true } : r)));
  };

  const renderRiskAndConfidenceBadges = (risk?: MemoryRiskLevel, conf?: number) => (
    <>
      {risk === "high" ? (
        <span className="inline-flex items-center rounded border border-danger/35 bg-danger/15 px-1.5 py-0.5 text-[10px] font-semibold text-danger">
          {tr("高风险·需逐条确认")}
        </span>
      ) : risk === "low" && (conf ?? 0.85) >= 0.9 ? (
        <span className="inline-flex items-center rounded border border-jade/35 bg-jade/15 px-1.5 py-0.5 text-[10px] text-jade">
          {tr("高置信建议通过")}
        </span>
      ) : null}
      {typeof conf === "number" && conf < 0.7 ? (
        <span className="inline-flex items-center rounded border border-gold/35 bg-gold/15 px-1.5 py-0.5 text-[10px] text-gold">
          {tr("低置信度")} ({Math.round(conf * 100)}%)
        </span>
      ) : null}
    </>
  );

  const renderEvidenceJump = (key: string, quote?: string, anchor?: MemoryEvidenceAnchor) => {
    const displayQuote = anchor?.quote ?? quote ?? "";
    if (!displayQuote) return null;
    const total = anchor?.candidateOffsets?.length ?? 1;
    const curIdx = ambiguousIdx[key] ?? 0;
    return (
      <div className="flex flex-wrap items-center gap-1.5 text-[10.5px] text-ink-4">
        <button
          type="button"
          onClick={() => jumpToEvidenceQuote(displayQuote, curIdx)}
          className="inline-flex max-w-full items-center gap-1 rounded border border-line/80 bg-surface-2/70 px-1.5 py-0.5 text-left text-[10px] text-ink-2 transition-colors hover:border-accent/40 hover:text-accent"
          title={tr("点击跳转并高亮原文依据")}
        >
          <span className="truncate">{tr("依据：")}{displayQuote}</span>
        </button>
        {anchor?.ambiguous && total > 1 ? (
          <button
            type="button"
            onClick={() => {
              const next = (curIdx + 1) % total;
              setAmbiguousIdx((prev) => ({ ...prev, [key]: next }));
              jumpToEvidenceQuote(displayQuote, next);
            }}
            className="inline-flex shrink-0 items-center rounded border border-gold/35 bg-gold/15 px-1.5 py-0.5 text-[10px] text-gold hover:bg-gold/20"
          >
            {tr("下一处匹配 ({current}/{total})", { current: curIdx + 1, total })}
          </button>
        ) : null}
      </div>
    );
  };

  const confidenceBadge = (confidence: MemoryKnowledgeConfidence) => {
    if (confidence === "misinformed") {
      return (
        <span className="inline-flex items-center gap-0.5 rounded border border-danger/35 bg-danger/15 px-1.5 py-0.5 text-[10px] font-semibold text-danger">
          <ShieldAlert className="size-2.5" />
          {tr("被误导")}
        </span>
      );
    }
    if (confidence === "suspected") {
      return (
        <span className="inline-flex items-center rounded bg-gold/15 px-1.5 py-0.5 text-[10px] font-medium text-gold">
          {tr("存疑")}
        </span>
      );
    }
    return (
      <span className="inline-flex items-center rounded bg-jade/15 px-1.5 py-0.5 text-[10px] font-medium text-jade">
        {tr("确知")}
      </span>
    );
  };

  return (
    <div
      data-yf-memory-diff-card
      className={cn(
        "shrink-0 border-b border-line bg-surface-2/50 text-[12px] text-ink",
        className,
      )}
    >
      {/* 卡片顶栏 */}
      <div className="flex items-center justify-between gap-2 border-b border-line/70 bg-surface px-3 py-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="inline-flex size-2 shrink-0 rounded-full bg-accent" aria-hidden />
          <span className="truncate font-medium text-ink">{tr("本章记忆变更审阅")}</span>
          <span className="shrink-0 rounded bg-surface-2 px-1.5 py-0.5 font-mono text-[10px] text-ink-3">
            v{diff.diffVersion}
          </span>
        </div>
        <button
          type="button"
          onClick={() => setCollapsed((v) => !v)}
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink"
        >
          <span>{collapsed ? tr("展开审阅") : tr("收起对话")}</span>
          {collapsed ? <ChevronDown className="size-3.5" /> : <ChevronUp className="size-3.5" />}
        </button>
      </div>

      {!collapsed ? (
        <div className="max-h-[55vh] space-y-3 overflow-y-auto px-3 py-2.5">
          {/* 陈旧 Hash 护栏 */}
          {isStale ? (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-danger/35 bg-danger/10 px-2.5 py-2 text-[11.5px] text-danger"
            >
              <div className="flex min-w-0 items-start gap-1.5">
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                <span>{tr("本章正文已在抽取后发生修改，当前提案已过期")}</span>
              </div>
              <Button
                size="sm"
                variant="secondary"
                disabled={extracting}
                onClick={onReExtract}
                icon={<RefreshCw className={cn("size-3", extracting && "animate-spin")} />}
              >
                {tr("重新抽取")}
              </Button>
            </div>
          ) : null}

          {/* 二次重提三态对账摘要与手工锁提示 */}
          {reconcilePreview?.isReextraction ? (
            <div className="space-y-1 rounded border border-accent/30 bg-accent-soft/50 px-2.5 py-1.5 text-[10.5px] text-ink-2">
              <div className="font-medium text-accent">
                {tr("二次重提三态对账：保留 {keep} · 更新 {update} · 撤回 {withdraw} · 新增 {insert}", {
                  keep: reconcilePreview.summary.keep,
                  update: reconcilePreview.summary.update,
                  withdraw: reconcilePreview.summary.withdraw,
                  insert: reconcilePreview.summary.insert,
                })}
              </div>
              {reconcilePreview.summary.manualConflicts > 0 ? (
                <div className="flex items-center gap-1 text-gold">
                  <Lock className="size-3 shrink-0" />
                  <span>
                    {tr("含 {count} 条手工条目受保护（冲突已路由至冲突队列）", {
                      count: reconcilePreview.summary.manualConflicts,
                    })}
                  </span>
                </div>
              ) : null}
            </div>
          ) : null}

          {/* 净化警告 */}
          {diff.warnings.length > 0 ? (
            <div className="rounded border border-gold/30 bg-gold/10 px-2.5 py-1.5 text-[11px] text-ink-2">
              <button
                type="button"
                onClick={() => setWarningsOpen((v) => !v)}
                className="flex w-full items-center justify-between text-left font-medium text-gold"
              >
                <span>{tr("已自动净化 {count} 项无效引用", { count: diff.warnings.length })}</span>
                {warningsOpen ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />}
              </button>
              {warningsOpen ? (
                <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[10.5px] text-ink-3">
                  {diff.warnings.map((w, idx) => (
                    <li key={idx} className="break-words">{w}</li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}

          {/* 1. 书内时间游标 */}
          <div className="space-y-1">
            <label className="flex items-center gap-1.5 text-[11px] font-medium text-ink-2">
              <input
                type="checkbox"
                checked={useTimeCursor}
                onChange={(e) => setUseTimeCursor(e.target.checked)}
                className="accent-accent"
              />
              <span>{tr("书内时间游标")}</span>
            </label>
            <input
              type="text"
              value={timeCursor}
              disabled={!useTimeCursor}
              onChange={(e) => setTimeCursor(e.target.value)}
              placeholder={tr("例如：第三日 · 亥时初")}
              className="w-full rounded border border-line bg-surface px-2 py-1 text-[11.5px] text-ink placeholder:text-ink-4 focus:border-accent focus:outline-none disabled:opacity-50"
            />
          </div>

          {/* 2. 物理账本变更 */}
          {opsState.length > 0 ? (
            <div className="space-y-1.5">
              <div className="text-[11px] font-medium text-ink-2">{tr("物理账本变更")} ({opsState.length})</div>
              <div className="space-y-1.5">
                {opsState.map((row, idx) => (
                  <div key={idx} className="rounded border border-line bg-surface p-2 text-[11px]">
                    <div className="flex items-start gap-1.5">
                      <input
                        type="checkbox"
                        checked={row.checked}
                        onChange={(e) =>
                          setOpsState((prev) => prev.map((r, i) => (i === idx ? { ...r, checked: e.target.checked } : r)))
                        }
                        className="mt-0.5 accent-accent"
                      />
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1">
                          <span className="font-medium text-ink">
                            {entityNameById.get(row.item.entity_id) ?? row.item.entity_id}
                          </span>
                          <span className="rounded bg-surface-2 px-1 py-0.5 font-mono text-[10px] text-ink-3">
                            {row.item.field} ({row.item.op})
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-1 text-[10.5px] text-ink-3">
                          <span className="truncate">{formatDisplayVal(row.item.old_value)}</span>
                          <span>→</span>
                          <input
                            type="text"
                            value={typeof row.item.new_value === "string" ? row.item.new_value : formatDisplayVal(row.item.new_value)}
                            onChange={(e) => {
                              const nextVal = e.target.value;
                              setOpsState((prev) =>
                                prev.map((r, i) => (i === idx ? { ...r, item: { ...r.item, new_value: nextVal } } : r)),
                              );
                            }}
                            className="min-w-[80px] flex-1 rounded border border-line bg-surface-2 px-1.5 py-0.5 text-[11px] text-ink focus:border-accent focus:outline-none"
                          />
                        </div>
                        <div className="text-[10.5px] text-ink-4 break-words">{tr("依据：")}{row.item.evidence}</div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          {/* 3. 新增事实 */}
          {factsState.length > 0 ? (
            <div className="space-y-1.5">
              <div className="text-[11px] font-medium text-ink-2">{tr("新增事实")} ({factsState.length})</div>
              <div className="space-y-1.5">
                {factsState.map((row, idx) => (
                  <div key={row.item.temp_key} className="rounded border border-line bg-surface p-2 text-[11px]">
                    <div className="flex items-start gap-1.5">
                      <input
                        type="checkbox"
                        checked={row.checked}
                        onChange={(e) => toggleNewFact(idx, e.target.checked)}
                        className="mt-0.5 accent-accent"
                      />
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center justify-between gap-1">
                          <span className="font-mono text-[10px] text-ink-3">{row.item.temp_key}</span>
                          <button
                            type="button"
                            onClick={() =>
                              setFactsState((prev) =>
                                prev.map((r, i) =>
                                  i === idx ? { ...r, item: { ...r.item, is_secret: !r.item.is_secret } } : r,
                                ),
                              )
                            }
                            className={cn(
                              "inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] transition-colors",
                              row.item.is_secret
                                ? "border-accent/35 bg-accent-soft text-accent"
                                : "border-line bg-surface-2 text-ink-3",
                            )}
                          >
                            {row.item.is_secret ? <EyeOff className="size-2.5" /> : <Eye className="size-2.5" />}
                            <span>{row.item.is_secret ? tr("隐秘情报") : tr("公开事实")}</span>
                          </button>
                        </div>
                        <input
                          type="text"
                          value={row.item.summary}
                          onChange={(e) => {
                            const val = e.target.value;
                            setFactsState((prev) =>
                              prev.map((r, i) => (i === idx ? { ...r, item: { ...r.item, summary: val } } : r)),
                            );
                          }}
                          className="w-full rounded border border-line bg-surface-2 px-1.5 py-0.5 text-[11px] text-ink focus:border-accent focus:outline-none"
                        />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          {/* 3b. 角色认知边（高风险置顶，禁批量通过，含悬空 NEW_FACT_n 联动拦截） */}
          {edgesState.length > 0 ? (
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-1">
                <div className="flex items-center gap-1.5 text-[11px] font-medium text-danger">
                  <ShieldAlert className="size-3.5 shrink-0" />
                  <span>{tr("角色认知变化")} ({edgesState.length})</span>
                  {highRiskCount > 0 ? (
                    <span className="rounded bg-danger/15 px-1.5 py-0.5 text-[10px] text-danger">
                      {tr("高风险禁批量通过")}
                    </span>
                  ) : null}
                </div>
                <button
                  type="button"
                  onClick={approveLowRiskOnly}
                  className="text-[10px] text-accent hover:underline"
                >
                  {tr("仅批量勾选低风险项")}
                </button>
              </div>
              <div className="space-y-1.5">
                {edgesState.map((row, idx) => {
                  const dangling = isEdgeDangling(row.item);
                  const linkedNewFact = factsState.find((f) => f.item.temp_key === row.item.fact_ref)?.item;
                  const factLabel = linkedNewFact?.summary ?? factSummaryById.get(row.item.fact_ref) ?? row.item.fact_ref;
                  return (
                    <div
                      key={idx}
                      className={cn(
                        "rounded border p-2 text-[11px]",
                        dangling
                          ? "border-danger/35 bg-danger/5 opacity-70"
                          : row.item.confidence === "misinformed"
                            ? "border-danger/30 bg-surface"
                            : "border-line bg-surface",
                      )}
                    >
                      <div className="flex items-start gap-1.5">
                        <input
                          type="checkbox"
                          checked={!dangling && row.checked}
                          disabled={dangling}
                          onChange={(e) =>
                            setEdgesState((prev) => prev.map((r, i) => (i === idx ? { ...r, checked: e.target.checked } : r)))
                          }
                          className="mt-0.5 accent-accent"
                        />
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-medium text-ink">
                              {entityNameById.get(row.item.character_id) ?? row.item.character_id}
                            </span>
                            {confidenceBadge(row.item.confidence)}
                            {renderRiskAndConfidenceBadges("high", row.item.confidence_score)}
                            <span className="rounded bg-surface-2 px-1 py-0.5 text-[10px] text-ink-3">
                              {row.item.source_type}
                            </span>
                          </div>
                          <div className="break-words text-ink-2">{factLabel}</div>
                          {renderEvidenceJump(`edge-${idx}`, row.item.evidence_excerpt, row.item.evidence_anchor)}
                          {dangling ? (
                            <div className="text-[10.5px] font-medium text-danger">
                              {tr("依赖的新事实已取消勾选，已自动禁用")}
                            </div>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}

          {/* 4. 伏笔变动 */}
          {hooksState.length > 0 ? (
            <div className="space-y-1.5">
              <div className="text-[11px] font-medium text-ink-2">{tr("伏笔变动")} ({hooksState.length})</div>
              <div className="space-y-1.5">
                {hooksState.map((row, idx) => (
                  <div key={idx} className="rounded border border-line bg-surface p-2 text-[11px]">
                    <div className="flex items-start gap-1.5">
                      <input
                        type="checkbox"
                        checked={row.checked}
                        onChange={(e) =>
                          setHooksState((prev) => prev.map((r, i) => (i === idx ? { ...r, checked: e.target.checked } : r)))
                        }
                        className="mt-0.5 accent-accent"
                      />
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="rounded bg-gold/15 px-1.5 py-0.5 font-mono text-[10px] text-gold">
                            {row.item.op}
                          </span>
                          <span className="font-medium text-ink">
                            {row.item.op === "plant"
                              ? row.item.title
                              : hookTitleById.get(row.item.hook_id) ?? row.item.hook_id}
                          </span>
                        </div>
                        <div className="break-words text-[10.5px] text-ink-3">
                          {row.item.op === "plant" ? row.item.description : row.item.evidence}
                        </div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          {/* 5. 本章 200 字细纲 */}
          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-ink-2">{tr("本章 200 字细纲")}</label>
            <textarea
              rows={3}
              maxLength={280}
              value={summaryText}
              onChange={(e) => setSummaryText(e.target.value)}
              className="w-full resize-none rounded border border-line bg-surface px-2 py-1.5 text-[11.5px] leading-relaxed text-ink focus:border-accent focus:outline-none"
            />
          </div>

          {/* 底部提交栏 */}
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line/70 pt-2">
            <Button
              size="sm"
              variant="ghost"
              disabled={rejecting || submitting}
              onClick={() => void handleReject()}
              icon={<Trash2 className="size-3.5" />}
            >
              {rejecting ? tr("驳回中…") : tr("驳回提案")}
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={isStale || submitting || rejecting}
              onClick={() => void handleConfirm()}
              icon={<Check className="size-3.5" />}
            >
              {submitting ? tr("入账中…") : tr("确认合并入账")}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
