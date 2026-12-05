"use client";

import * as React from "react";
import {
  AlertTriangle,
  Archive,
  Check,
  ChevronDown,
  ChevronUp,
  History,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from "lucide-react";
import { ApiError, apiPost, notifyDataChanged } from "@/lib/client/api";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/ui/cn";
import { Button, useToast } from "@/components/ui/kit";

export interface ArcProposalData {
  arc_title: string;
  summary_text: string;
  key_turning_points: string[];
  carry_over_hooks: string[];
}

interface ProposeArcResponse {
  startSeq: number;
  endSeq: number;
  sourceFingerprint: string;
  previousSummaryContent: string | null;
  proposal: ArcProposalData;
}

export interface ArcCompactionCardProps {
  novelId: string;
  startSeq: number;
  endSeq: number;
  isStale?: boolean;
  onClose: () => void;
  onConfirmed: () => void;
  className?: string;
}

/**
 * 每 10 章 Arc 单元归档汇总内联审阅卡（P3-1）
 * - 零静默覆盖：propose 仅生成提案，作者确认后才调用 /api/memory/arcs/confirm 入账；
 * - 旧版对照：重算 stale 单元时默认折叠展示上一版已归档摘要；
 * - 陈旧源指纹护栏：收到 409 STALE_ARC_SOURCE / ARC_UNIT_INCOMPLETE 时禁用提交并提供「重新生成提案」。
 */
export function ArcCompactionCard({
  novelId,
  startSeq,
  endSeq,
  isStale = false,
  onClose,
  onConfirmed,
  className,
}: ArcCompactionCardProps) {
  const tr = useT();
  const { toast } = useToast();

  const [collapsed, setCollapsed] = React.useState(false);
  const [prevOpen, setPrevOpen] = React.useState(false);
  const [loading, setLoading] = React.useState(false);
  const [submitting, setSubmitting] = React.useState(false);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [staleBlocked, setStaleBlocked] = React.useState(false);

  const [sourceFingerprint, setSourceFingerprint] = React.useState("");
  const [previousSummaryContent, setPreviousSummaryContent] = React.useState<string | null>(null);
  const [arcTitle, setArcTitle] = React.useState("");
  const [summaryText, setSummaryText] = React.useState("");
  const [turningPoints, setTurningPoints] = React.useState<string[]>([]);
  const [carryOverHooks, setCarryOverHooks] = React.useState<string[]>([]);

  const loadProposal = React.useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    setStaleBlocked(false);
    try {
      const res = await apiPost<ProposeArcResponse>("/api/memory/arcs/propose", {
        novelId,
        startSeq,
        endSeq,
      });
      setSourceFingerprint(res.sourceFingerprint);
      setPreviousSummaryContent(res.previousSummaryContent);
      setArcTitle(res.proposal.arc_title);
      setSummaryText(res.proposal.summary_text);
      setTurningPoints(res.proposal.key_turning_points);
      setCarryOverHooks(res.proposal.carry_over_hooks ?? []);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(false);
    }
  }, [novelId, startSeq, endSeq]);

  React.useEffect(() => {
    void loadProposal();
  }, [loadProposal]);

  const trimmedTitle = arcTitle.trim();
  const charCount = summaryText.trim().length;
  const validTurningPoints = turningPoints.map((p) => p.trim()).filter(Boolean);
  const validationError =
    trimmedTitle.length === 0
      ? tr("请填写单元标题")
      : charCount < 120 || charCount > 900
        ? tr("归档摘要需在 120–900 字之间")
        : validTurningPoints.length < 2 || validTurningPoints.length > 6
          ? tr("关键节点需填写 2–6 条有效内容")
          : null;

  const handleConfirm = async () => {
    if (submitting || loading || staleBlocked || !sourceFingerprint || validationError) return;
    setSubmitting(true);
    try {
      await apiPost("/api/memory/arcs/confirm", {
        novelId,
        startSeq,
        endSeq,
        expectedSourceFingerprint: sourceFingerprint,
        proposal: {
          arc_title: arcTitle.trim(),
          summary_text: summaryText.trim(),
          key_turning_points: turningPoints.map((p) => p.trim()).filter(Boolean),
          carry_over_hooks: carryOverHooks.map((h) => h.trim()).filter(Boolean),
        },
      });
      toast({
        title: tr("第 {start}–{end} 章已归档入账", { start: startSeq, end: endSeq }),
        tone: "success",
      });
      notifyDataChanged("memory");
      onConfirmed();
    } catch (error) {
      const details = error instanceof ApiError ? (error.details as { code?: string } | undefined) : undefined;
      if (
        error instanceof ApiError &&
        error.status === 409 &&
        (details?.code === "STALE_ARC_SOURCE" || details?.code === "ARC_UNIT_INCOMPLETE")
      ) {
        setStaleBlocked(true);
        toast({
          title: tr("区间内章节已发生变化，请先处理标脏章节或重新生成提案"),
          tone: "error",
        });
      } else {
        toast({
          title: tr("归档入账失败"),
          description: error instanceof Error ? error.message : String(error),
          tone: "error",
        });
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      data-yf-arc-compaction-card
      className={cn(
        "shrink-0 border-b border-line bg-surface-2/50 text-[12px] text-ink",
        className,
      )}
    >
      {/* 顶栏 */}
      <div className="flex items-center justify-between gap-2 border-b border-line/70 bg-surface px-3 py-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <Archive className="size-3.5 shrink-0 text-accent" />
          <span className="truncate font-medium text-ink">
            {tr("第 {start}–{end} 章归档审阅", { start: startSeq, end: endSeq })}
          </span>
          <span
            className={cn(
              "shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium",
              isStale || previousSummaryContent
                ? "bg-gold/15 text-gold"
                : "bg-accent-soft text-accent",
            )}
          >
            {isStale || previousSummaryContent ? tr("源章节已改·重算") : tr("待归档")}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => setCollapsed((v) => !v)}
            className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink"
          >
            <span>{collapsed ? tr("展开") : tr("收起")}</span>
            {collapsed ? <ChevronDown className="size-3.5" /> : <ChevronUp className="size-3.5" />}
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label={tr("关闭归档审阅")}
            className="inline-flex size-5 items-center justify-center rounded text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink"
          >
            <X className="size-3.5" />
          </button>
        </div>
      </div>

      {!collapsed ? (
        <div className="max-h-[55vh] space-y-3 overflow-y-auto px-3 py-2.5">
          {loading ? (
            <div className="flex items-center gap-2 py-4 text-[11.5px] text-ink-3">
              <RefreshCw className="size-3.5 animate-spin text-accent" />
              <span>{tr("正在汇总第 {start}–{end} 章归档提案…", { start: startSeq, end: endSeq })}</span>
            </div>
          ) : loadError ? (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-danger/35 bg-danger/10 px-2.5 py-2 text-[11.5px] text-danger"
            >
              <div className="flex min-w-0 items-start gap-1.5">
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                <span className="break-words">{loadError}</span>
              </div>
              <Button size="sm" variant="secondary" onClick={() => void loadProposal()}>
                {tr("重新生成提案")}
              </Button>
            </div>
          ) : (
            <>
              {/* 陈旧源指纹护栏 */}
              {staleBlocked ? (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-danger/35 bg-danger/10 px-2.5 py-2 text-[11.5px] text-danger"
                >
                  <div className="flex min-w-0 items-start gap-1.5">
                    <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                    <span>{tr("区间内章节已发生变化，请先处理标脏章节或重新生成提案")}</span>
                  </div>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => void loadProposal()}
                    icon={<RefreshCw className="size-3" />}
                  >
                    {tr("重新生成提案")}
                  </Button>
                </div>
              ) : null}

              {/* 上一版已归档摘要对照（默认折叠） */}
              {previousSummaryContent ? (
                <div className="rounded border border-line bg-surface px-2.5 py-1.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setPrevOpen((v) => !v)}
                    className="flex w-full items-center justify-between text-left font-medium text-ink-2 hover:text-ink"
                  >
                    <span className="inline-flex items-center gap-1">
                      <History className="size-3 text-ink-3" />
                      {tr("展开上一版已归档摘要")}
                    </span>
                    {prevOpen ? <ChevronUp className="size-3.5" /> : <ChevronDown className="size-3.5" />}
                  </button>
                  {prevOpen ? (
                    <div className="mt-1.5 whitespace-pre-wrap break-words border-t border-line/60 pt-1.5 text-[11px] leading-relaxed text-ink-3">
                      {previousSummaryContent}
                    </div>
                  ) : null}
                </div>
              ) : null}

              {/* 1. 单元标题 */}
              <div className="space-y-1">
                <label className="block text-[11px] font-medium text-ink-2">{tr("单元标题")}</label>
                <input
                  type="text"
                  maxLength={32}
                  value={arcTitle}
                  onChange={(e) => setArcTitle(e.target.value)}
                  className="w-full rounded border border-line bg-surface px-2 py-1 text-[11.5px] text-ink focus:border-accent focus:outline-none"
                />
              </div>

              {/* 2. 单元摘要 */}
              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <label className="font-medium text-ink-2">{tr("单元归档摘要")}</label>
                  <span
                    className={cn(
                      "tabular-nums text-[10.5px]",
                      charCount < 120 || charCount > 900 ? "text-danger" : "text-ink-3",
                    )}
                  >
                    {charCount} {tr("字")}（{tr("建议 350–600 字")}）
                  </span>
                </div>
                <textarea
                  rows={5}
                  maxLength={900}
                  value={summaryText}
                  onChange={(e) => setSummaryText(e.target.value)}
                  className="w-full resize-y rounded border border-line bg-surface px-2 py-1.5 text-[11.5px] leading-relaxed text-ink focus:border-accent focus:outline-none"
                />
              </div>

              {/* 3. 关键节点列表 */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-medium text-ink-2">
                    {tr("关键节点")} ({turningPoints.length})
                  </span>
                  {turningPoints.length < 6 ? (
                    <button
                      type="button"
                      onClick={() => setTurningPoints((prev) => [...prev, ""])}
                      className="inline-flex items-center gap-0.5 text-[10.5px] text-accent hover:underline"
                    >
                      <Plus className="size-3" />
                      {tr("添加节点")}
                    </button>
                  ) : null}
                </div>
                <div className="space-y-1">
                  {turningPoints.map((pt, idx) => (
                    <div key={idx} className="flex items-center gap-1">
                      <input
                        type="text"
                        maxLength={120}
                        value={pt}
                        onChange={(e) =>
                          setTurningPoints((prev) => prev.map((v, i) => (i === idx ? e.target.value : v)))
                        }
                        className="min-w-0 flex-1 rounded border border-line bg-surface px-2 py-1 text-[11px] text-ink focus:border-accent focus:outline-none"
                      />
                      {turningPoints.length > 2 ? (
                        <button
                          type="button"
                          onClick={() => setTurningPoints((prev) => prev.filter((_, i) => i !== idx))}
                          aria-label={tr("删除节点")}
                          className="inline-flex size-6 shrink-0 items-center justify-center rounded text-ink-3 hover:bg-surface hover:text-danger"
                        >
                          <Trash2 className="size-3" />
                        </button>
                      ) : null}
                    </div>
                  ))}
                </div>
              </div>

              {/* 4. 遗留伏笔 */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-medium text-ink-2">
                    {tr("遗留伏笔")} ({carryOverHooks.length})
                  </span>
                  {carryOverHooks.length < 10 ? (
                    <button
                      type="button"
                      onClick={() => setCarryOverHooks((prev) => [...prev, ""])}
                      className="inline-flex items-center gap-0.5 text-[10.5px] text-accent hover:underline"
                    >
                      <Plus className="size-3" />
                      {tr("添加伏笔")}
                    </button>
                  ) : null}
                </div>
                {carryOverHooks.length > 0 ? (
                  <div className="space-y-1">
                    {carryOverHooks.map((hk, idx) => (
                      <div key={idx} className="flex items-center gap-1">
                        <input
                          type="text"
                          maxLength={120}
                          value={hk}
                          onChange={(e) =>
                            setCarryOverHooks((prev) => prev.map((v, i) => (i === idx ? e.target.value : v)))
                          }
                          className="min-w-0 flex-1 rounded border border-line bg-surface px-2 py-1 text-[11px] text-ink focus:border-accent focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => setCarryOverHooks((prev) => prev.filter((_, i) => i !== idx))}
                          aria-label={tr("删除伏笔")}
                          className="inline-flex size-6 shrink-0 items-center justify-center rounded text-ink-3 hover:bg-surface hover:text-danger"
                        >
                          <Trash2 className="size-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="text-[10.5px] text-ink-4">{tr("本单元无未收伏笔")}</div>
                )}
              </div>

              {/* 底部提交栏 */}
              <div className="space-y-1.5 border-t border-line/70 pt-2">
                {validationError ? (
                  <p className="text-[11px] text-danger" role="status">
                    {validationError}
                  </p>
                ) : null}
                <div className="flex flex-wrap items-center justify-end gap-2">
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={submitting}
                    onClick={() => void loadProposal()}
                    icon={<RefreshCw className="size-3" />}
                  >
                    {tr("重新生成提案")}
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={staleBlocked || submitting || Boolean(validationError)}
                    onClick={() => void handleConfirm()}
                    icon={<Check className="size-3.5" />}
                  >
                    {submitting ? tr("归档中…") : tr("确认归档入账")}
                  </Button>
                </div>
              </div>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
