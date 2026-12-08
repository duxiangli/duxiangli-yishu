"use client";

/**
 * 逐块 diff 审阅：接收修改前/后的 HTML，用 diffBlocks 拆块渲染，
 * 作者逐块勾选后通过 applyBlockDiff 生成新 HTML 交给编辑器 bridge。
 * - mode="dialog"：弹窗审阅（AI 正文类 action 默认入口）
 * - mode="inline"：内嵌展示，可用于编辑器侧栏 / 任务完成预览
 * - readOnly=true：纯展示模式（复用同一套 DiffBlockView）
 */
import * as React from "react";
import { FileText } from "lucide-react";
import { Button, Dialog, EmptyState } from "@/components/ui/kit";
import { useT } from "@/lib/i18n";
import { applyBlockDiff, diffBlocks, splitBlocks, type BlockDiff } from "@/lib/diff/blocks";
import { cn, countWords } from "@/lib/ui/cn";
import { DiffBlockView } from "./DiffBlockView";

export interface DiffReviewProps {
  open: boolean;
  beforeHtml: string;
  afterHtml: string;
  title?: string;
  description?: string;
  mode?: "dialog" | "inline";
  /** 纯展示：隐藏勾选与操作 */
  readOnly?: boolean;
  /** 编辑器是否支持整章写回（bridge.setHtml 缺失时置 false） */
  canApply?: boolean;
  applyDisabledHint?: string;
  onClose?: () => void;
  onApply?: (html: string, acceptedIds: string[]) => void;
  className?: string;
}

const EMPTY_DIFF: BlockDiff = { items: [], added: 0, removed: 0, changed: 0 };

export function DiffReview({
  open,
  beforeHtml,
  afterHtml,
  title,
  description,
  mode = "dialog",
  readOnly = false,
  canApply = true,
  applyDisabledHint,
  onClose,
  onApply,
  className,
}: DiffReviewProps) {
  const tr = useT();
  // 弹窗关闭时不计算 diff，避免无谓的逐块比较
  const diff = React.useMemo<BlockDiff>(() => {
    if (mode === "dialog" && !open) return EMPTY_DIFF;
    return diffBlocks(beforeHtml, afterHtml);
  }, [mode, open, beforeHtml, afterHtml]);

  const [accepted, setAccepted] = React.useState<Set<string>>(new Set());
  const [viewMode, setViewMode] = React.useState<"blocks" | "stacked">("blocks");

  const beforePlain = React.useMemo(
    () => splitBlocks(beforeHtml).map((b) => b.text).join("\n\n"),
    [beforeHtml],
  );
  const afterPlain = React.useMemo(
    () => splitBlocks(afterHtml).map((b) => b.text).join("\n\n"),
    [afterHtml],
  );
  const beforeWords = React.useMemo(() => countWords(beforePlain), [beforePlain]);
  const afterWords = React.useMemo(() => countWords(afterPlain), [afterPlain]);

  // 每次重新计算 diff（或重新打开）：若修订稿大幅短于原文，默认不勾选「删除」块，防止误删整章其余段落
  React.useEffect(() => {
    if (mode === "dialog" && !open) return;
    const isHeavyShrink = beforeWords >= 200 && afterWords < beforeWords * 0.5;
    const initialIds = isHeavyShrink
      ? diff.items.filter((item) => item.type !== "removed").map((item) => item.id)
      : diff.items.map((item) => item.id);
    setAccepted(new Set(initialIds));
  }, [diff, mode, open, beforeWords, afterWords]);

  const selectAll = React.useCallback(() => {
    setAccepted(new Set(diff.items.map((item) => item.id)));
  }, [diff.items]);

  const clearAll = React.useCallback(() => setAccepted(new Set()), []);

  const toggle = React.useCallback((id: string, checked: boolean) => {
    setAccepted((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  const apply = React.useCallback(() => {
    if (!onApply || !canApply) return;
    if (viewMode === "stacked") {
      onApply(afterHtml, diff.items.map((item) => item.id));
      return;
    }
    if (accepted.size === 0) return;
    const ids = diff.items.filter((item) => accepted.has(item.id)).map((item) => item.id);
    onApply(applyBlockDiff(beforeHtml, diff, ids), ids);
  }, [accepted, afterHtml, beforeHtml, canApply, diff, onApply, viewMode]);

  const summary = (
    <div className="flex flex-wrap items-center gap-2 rounded-md border border-line bg-surface-2 px-2.5 py-1.5">
      <span className="text-[11px] text-ink-3">{tr("共 {count} 块改动", { count: diff.items.length })}</span>
      {diff.added > 0 ? (
        <span className="rounded-full bg-success/10 px-1.5 py-0.5 text-[10.5px] text-success">
          {tr("新增 {count} 处", { count: diff.added })}
        </span>
      ) : null}
      {diff.removed > 0 ? (
        <span className="rounded-full bg-danger/10 px-1.5 py-0.5 text-[10.5px] text-danger">
          {tr("删除 {count} 处", { count: diff.removed })}
        </span>
      ) : null}
      {diff.changed > 0 ? (
        <span className="rounded-full bg-gold-soft px-1.5 py-0.5 text-[10.5px] text-gold">
          {tr("修改 {count} 处", { count: diff.changed })}
        </span>
      ) : null}
      <div className="ml-auto flex flex-wrap items-center gap-1">
        <div role="group" aria-label={tr("对照视图")} className="inline-flex items-center rounded-md border border-line bg-surface p-0.5">
          <button
            type="button"
            aria-pressed={viewMode === "blocks"}
            onClick={() => setViewMode("blocks")}
            className={cn(
              "rounded px-2 py-0.5 text-[11px] transition-colors",
              viewMode === "blocks" ? "bg-accent/15 font-medium text-accent" : "text-ink-3 hover:text-ink",
            )}
          >
            {tr("逐段上下对照")}
          </button>
          <button
            type="button"
            aria-pressed={viewMode === "stacked"}
            onClick={() => setViewMode("stacked")}
            className={cn(
              "rounded px-2 py-0.5 text-[11px] transition-colors",
              viewMode === "stacked" ? "bg-accent/15 font-medium text-accent" : "text-ink-3 hover:text-ink",
            )}
          >
            {tr("全文上下分栏")}
          </button>
        </div>
        {readOnly || viewMode === "stacked" ? null : (
          <>
            <Button variant="ghost" size="sm" onClick={selectAll} disabled={diff.items.length === 0}>
              {tr("全选")}
            </Button>
            <Button variant="ghost" size="sm" onClick={clearAll} disabled={accepted.size === 0}>
              {tr("全不选")}
            </Button>
          </>
        )}
      </div>
    </div>
  );

  const stackedView = (
    <div className="flex flex-col gap-3">
      <section className="rounded-lg border border-line bg-surface-2/60 p-3">
        <div className="mb-2 flex items-center justify-between gap-2 text-[11px] font-medium text-ink-3">
          <span>{tr("原文（修改前）")}</span>
          <span className="tabular-nums text-ink-4">{tr("{count} 字", { count: beforeWords })}</span>
        </div>
        <div className="scroll-thin max-h-60 overflow-y-auto whitespace-pre-wrap break-words font-serif text-[14px] leading-[1.9] text-ink-2">
          {beforePlain || tr("正文为空")}
        </div>
      </section>
      <section className="rounded-lg border border-jade/30 bg-jade-soft/20 p-3">
        <div className="mb-2 flex items-center justify-between gap-2 text-[11px] font-medium text-jade">
          <span>{tr("修订稿（修改后）")}</span>
          <span className="tabular-nums text-ink-3">
            {tr("{count} 字", { count: afterWords })}
            {afterWords !== beforeWords ? `（${afterWords > beforeWords ? "+" : ""}${afterWords - beforeWords}）` : ""}
          </span>
        </div>
        <div className="scroll-thin max-h-60 overflow-y-auto whitespace-pre-wrap break-words font-serif text-[14px] leading-[1.9] text-ink">
          {afterPlain || tr("正文为空")}
        </div>
      </section>
    </div>
  );

  const shrinkWarning =
    beforeWords >= 300 && afterWords > 0 && afterWords < beforeWords * 0.35 ? (
      <div
        role="status"
        className="rounded-md border border-gold/30 bg-gold-soft/40 px-3 py-2 text-[11.5px] leading-relaxed text-ink-2"
      >
        {tr(
          "提示：修订稿（{after} 字）远少于当前原文（{before} 字）。若只需修改局部段落，建议先在编辑器中选中目标段落再打开上下对照，避免误删其余章节正文。",
          { after: afterWords, before: beforeWords },
        )}
      </div>
    ) : null;

  const blocks =
    viewMode === "stacked" ? stackedView :
    diff.items.length === 0 ? (
      <EmptyState
        icon={<FileText className="size-5" />}
        title={tr("没有可审阅的改动")}
        description={tr("AI 输出与当前正文一致，无需应用。")}
      />
    ) : (
      <div className="flex flex-col gap-2">
        {diff.items.map((item, index) => (
          <DiffBlockView
            key={item.id}
            item={item}
            index={index}
            checked={readOnly || accepted.has(item.id)}
            onToggle={(checked) => toggle(item.id, checked)}
            readOnly={readOnly}
          />
        ))}
      </div>
    );

  const disabledHint = applyDisabledHint ?? tr("当前页面没有可写入的编辑器");

  if (mode === "inline") {
    return (
      <div className={cn("rounded-md border border-line bg-surface p-3", className)}>
        <div className="mb-2">
          <div className="font-serif text-[14px] text-ink">{title ?? tr("改动预览")}</div>
          {description ? (
            <div className="mt-0.5 text-[11.5px] leading-relaxed text-ink-3">{description}</div>
          ) : null}
        </div>
        {summary}
        {shrinkWarning}
        <div className="mt-2">{blocks}</div>
        {readOnly || !onApply ? null : (
          <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
            <span className="mr-auto text-[11px] text-ink-4">
              {canApply ? tr("已选 {selected} / {total} 块", { selected: accepted.size, total: diff.items.length }) : disabledHint}
            </span>
            <Button
              variant="primary"
              size="sm"
              onClick={apply}
              disabled={!canApply || accepted.size === 0}
              title={!canApply ? disabledHint : undefined}
            >
              {tr("应用到正文（接受 {count} 项）", { count: accepted.size })}
            </Button>
          </div>
        )}
      </div>
    );
  }

  if (!open) return null;

  const footer = (
    <div className="flex w-full flex-wrap items-center gap-2">
      <span className="min-w-0 flex-1 text-[11px] text-ink-4">
        {canApply ? tr("将应用已勾选的 {count} 项改动，未勾选的保持原样", { count: accepted.size }) : disabledHint}
      </span>
      <Button variant="ghost" size="sm" onClick={onClose ?? (() => undefined)}>
        {tr("取消")}
      </Button>
      <Button
        variant="primary"
        size="sm"
        onClick={apply}
        disabled={!canApply || (viewMode === "blocks" && accepted.size === 0)}
        title={!canApply ? disabledHint : undefined}
      >
        {viewMode === "stacked" ? tr("整篇替换为修订稿") : tr("应用到正文（接受 {count} 项）", { count: accepted.size })}
      </Button>
    </div>
  );

  return (
    <Dialog
      open={open}
      onClose={onClose ?? (() => undefined)}
      title={title ?? tr("逐块审阅 AI 改动")}
      description={
        description ??
        tr("AI 改动了 {count} 块内容，请逐块确认；只有勾选的块会被写入正文。", { count: diff.items.length })
      }
      footer={footer}
      width={820}
    >
      <div className="flex flex-col gap-3">
        {summary}
        {shrinkWarning}
        {blocks}
      </div>
    </Dialog>
  );
}
