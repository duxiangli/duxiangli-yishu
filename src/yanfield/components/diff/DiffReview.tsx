"use client";

/**
 * 逐块 diff 审阅：输入修改前/后的 HTML，用 diffBlocks 拆块渲染，
 * 作者逐块勾选后由 applyBlockDiff 生成新 HTML 交给编辑器 bridge。
 * mode="dialog" 弹窗审阅；mode="inline" 内嵌展示；readOnly 纯展示。
 */
import * as React from "react";
import { FileText } from "lucide-react";
import { Button, Dialog, EmptyState } from "@/components/ui/kit";
import { useT } from "@/lib/i18n";
import { applyBlockDiff, diffBlocks, splitBlocks, type BlockDiff } from "@/lib/diff/blocks";
import { cn, countWords } from "@/lib/ui/cn";
import { DiffBlockView } from "./DiffBlockView";

export interface DiffReviewProps {
  open: boolean; beforeHtml: string; afterHtml: string; title?: string; description?: string;
  mode?: "dialog" | "inline"; readOnly?: boolean; canApply?: boolean; applyDisabledHint?: string;
  /** 编辑器是否支持整章写回（bridge.setHtml 缺失时置 false） */
  onClose?: () => void; onApply?: (html: string, acceptedIds: string[]) => void; className?: string;
}

type ViewKind = "blocks" | "stacked";
const EMPTY_DIFF: BlockDiff = {items: [], added: 0, removed: 0, changed: 0};
const NOOP = () => undefined;
const plainOf = (html: string): string => splitBlocks(html).map((block) => block.text).join("\n\n");

const VIEW_CHIP = "rounded px-2 py-0.5 text-[11px] transition-colors";
const VIEW_CHIP_ON = "rounded px-2 py-0.5 text-[11px] transition-colors bg-accent/15 font-medium text-accent";
const VIEW_CHIP_OFF = "rounded px-2 py-0.5 text-[11px] transition-colors text-ink-3 hover:text-ink";
const PILL = "rounded-full px-1.5 py-0.5 text-[10.5px]";

function SummaryBar({ diff, readOnly, view, onView, acceptedCount, onAll, onNone }: {
  diff: BlockDiff; readOnly: boolean; view: ViewKind; onView: (next: ViewKind) => void;
  acceptedCount: number; onAll: () => void; onNone: () => void;
}) {
  const tr = useT();
  const tones: Array<[boolean, string, string]> = [
    [diff.added > 0, "bg-success/10 text-success", tr("新增 {count} 处", { count: diff.added })],
    [diff.removed > 0, "bg-danger/10 text-danger", tr("删除 {count} 处", { count: diff.removed })],
    [diff.changed > 0, "bg-gold-soft text-gold", tr("修改 {count} 处", { count: diff.changed })],
  ];
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border border-line bg-surface-2 px-2.5 py-1.5">
      <span className="text-[11px] text-ink-3">{tr("共 {count} 块改动", { count: diff.items.length })}</span>
      {tones.filter(([show]) => show).map(([, tone, label]) => <span key={tone} className={cn(PILL, tone)}>{label}</span>)}
      <div className="ml-auto flex flex-wrap items-center gap-1">
        <div role="group" aria-label={tr("对照视图")} className="inline-flex items-center rounded-md border border-line bg-surface p-0.5">
          <button type="button" aria-pressed={view === "blocks"} onClick={() => onView("blocks")} className={view === "blocks" ? VIEW_CHIP_ON : VIEW_CHIP_OFF}>{tr("逐段上下对照")}</button>
          <button type="button" aria-pressed={view === "stacked"} onClick={() => onView("stacked")} className={view === "stacked" ? VIEW_CHIP_ON : VIEW_CHIP_OFF}>{tr("全文上下分栏")}</button>
        </div>
        {readOnly || view === "stacked" ? null : (
          <>
            <Button variant="ghost" size="sm" onClick={onAll} disabled={diff.items.length === 0}>{tr("全选")}</Button>
            <Button variant="ghost" size="sm" onClick={onNone} disabled={acceptedCount === 0}>{tr("全不选")}</Button>
          </>
        )}
      </div>
    </div>
  );
}

function SplitView({ beforeText, afterText, beforeCount, afterCount }: {
  beforeText: string; afterText: string; beforeCount: number; afterCount: number;
}) {
  const tr = useT();
  const delta = afterCount - beforeCount;
  const deltaLabel = delta === 0 ? "" : `（${delta > 0 ? "+" : ""}${delta}）`;
  const scrollBox = "scroll-thin max-h-60 overflow-y-auto whitespace-pre-wrap break-words font-serif text-[14px] leading-[1.9]";
  const head = "mb-2 flex items-center justify-between gap-2 text-[11px] font-medium";
  return (
    <div className="flex flex-col gap-3">
      <section className="rounded-lg border border-line bg-surface-2/60 p-3">
        <div className={cn(head, "text-ink-3")}>
          <span>{tr("原文（修改前）")}</span>
          <span className="tabular-nums text-ink-4">{tr("{count} 字", { count: beforeCount })}</span>
        </div>
        <div className={cn(scrollBox, "text-ink-2")}>{beforeText || tr("正文为空")}</div>
      </section>
      <section className="rounded-lg border border-jade/30 bg-jade-soft/20 p-3">
        <div className={cn(head, "text-jade")}>
          <span>{tr("修订稿（修改后）")}</span>
          <span className="tabular-nums text-ink-3">{tr("{count} 字", { count: afterCount })}{deltaLabel}</span>
        </div>
        <div className={cn(scrollBox, "text-ink")}>{afterText || tr("正文为空")}</div>
      </section>
    </div>
  );
}

function ShrinkNotice({ beforeCount, afterCount }: { beforeCount: number; afterCount: number }) {
  const tr = useT();
  if (beforeCount < 300 || afterCount <= 0 || afterCount >= beforeCount * 0.35) return null;
  return (
    <div role="status" className="rounded-md border border-gold/30 bg-gold-soft/40 px-3 py-2 text-[11.5px] leading-relaxed text-ink-2">
      {tr("提示：修订稿（{after} 字）远少于当前原文（{before} 字）。若只需修改局部段落，建议先在编辑器中选中目标段落再打开上下对照，避免误删其余章节正文。", { after: afterCount, before: beforeCount })}
    </div>
  );
}

export function DiffReview({
  open, beforeHtml, afterHtml, title, description, mode = "dialog", readOnly = false,
  canApply = true, applyDisabledHint, onClose, onApply, className,
}: DiffReviewProps) {
  const tr = useT();
  const active = mode !== "dialog" || open;
  const diff = React.useMemo<BlockDiff>(() => (active ? diffBlocks(beforeHtml, afterHtml) : EMPTY_DIFF), [active, beforeHtml, afterHtml]);
  const [checked, setChecked] = React.useState<Set<string>>(new Set());
  const [view, setView] = React.useState<ViewKind>("blocks");
  const beforeText = React.useMemo(() => plainOf(beforeHtml), [beforeHtml]);
  const afterText = React.useMemo(() => plainOf(afterHtml), [afterHtml]);
  const beforeCount = React.useMemo(() => countWords(beforeText), [beforeText]);
  const afterCount = React.useMemo(() => countWords(afterText), [afterText]);

  // 重算 diff 或重新打开时：修订稿大幅短于原文则默认不勾选删除块，避免误删整章
  React.useEffect(() => {
    if (!active) return;
    const heavyShrink = beforeCount >= 200 && afterCount < beforeCount * 0.5;
    const initial = heavyShrink ? diff.items.filter((entry) => entry.type !== "removed") : diff.items;
    setChecked(new Set(initial.map((entry) => entry.id)));
  }, [diff, active, beforeCount, afterCount]);

  const pickAll = React.useCallback(() => setChecked(new Set(diff.items.map((entry) => entry.id))), [diff.items]);
  const pickNone = React.useCallback(() => setChecked(new Set()), []);
  const flip = React.useCallback((id: string, on: boolean) => setChecked((prev) => {
    const next = new Set(prev);
    if (on) next.add(id);
    else next.delete(id);
    return next;
  }), []);

  const confirmApply = React.useCallback(() => {
    if (!onApply || !canApply) return;
    const allIds = diff.items.map((entry) => entry.id);
    if (view === "stacked") { onApply(afterHtml, allIds); return; }
    if (checked.size === 0) return;
    const keepIds = diff.items.filter((entry) => checked.has(entry.id)).map((entry) => entry.id);
    onApply(applyBlockDiff(beforeHtml, diff, keepIds), keepIds);
  }, [checked, afterHtml, beforeHtml, canApply, diff, onApply, view]);

  const summaryNode = (
    <SummaryBar diff={diff} readOnly={readOnly} view={view} onView={setView} acceptedCount={checked.size} onAll={pickAll} onNone={pickNone} />
  );
  const noticeNode = <ShrinkNotice beforeCount={beforeCount} afterCount={afterCount} />;
  const hint = applyDisabledHint ?? tr("当前页面没有可写入的编辑器");
  const bodyNode = view === "stacked" ? (
    <SplitView beforeText={beforeText} afterText={afterText} beforeCount={beforeCount} afterCount={afterCount} />
  ) : diff.items.length === 0 ? (
    <EmptyState icon={<FileText className="size-5" />} title={tr("没有可审阅的改动")} description={tr("AI 输出与当前正文一致，无需应用。")} />
  ) : (
    <div className="flex flex-col gap-2">
      {diff.items.map((entry, index) => (
        <DiffBlockView key={entry.id} item={entry} index={index} checked={readOnly || checked.has(entry.id)} onToggle={(on) => flip(entry.id, on)} readOnly={readOnly} />
      ))}
    </div>
  );

  if (mode === "inline") {
    const statusText = canApply ? tr("已选 {selected} / {total} 块", { selected: checked.size, total: diff.items.length }) : hint;
    return (
      <div className={cn("rounded-md border border-line bg-surface p-3", className)}>
        <div className="mb-2">
          <div className="font-serif text-[14px] text-ink">{title ?? tr("改动预览")}</div>
          {description ? <div className="mt-0.5 text-[11.5px] leading-relaxed text-ink-3">{description}</div> : null}
        </div>
        {summaryNode}{noticeNode}
        <div className="mt-2">{bodyNode}</div>
        {readOnly || !onApply ? null : (
          <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
            <span className="mr-auto text-[11px] text-ink-4">{statusText}</span>
            <Button variant="primary" size="sm" onClick={confirmApply} disabled={!canApply || checked.size === 0} title={!canApply ? hint : undefined}>{tr("应用到正文（接受 {count} 项）", { count: checked.size })}</Button>
          </div>
        )}
      </div>
    );
  }

  if (!open) return null;

  const dialogFooter = (
    <div className="flex w-full flex-wrap items-center gap-2">
      <span className="min-w-0 flex-1 text-[11px] text-ink-4">
        {canApply ? tr("将应用已勾选的 {count} 项改动，未勾选的保持原样", { count: checked.size }) : hint}
      </span>
      <Button variant="ghost" size="sm" onClick={onClose ?? NOOP}>{tr("取消")}</Button>
      <Button variant="primary" size="sm" onClick={confirmApply} disabled={!canApply || (view === "blocks" && checked.size === 0)} title={!canApply ? hint : undefined}>{view === "stacked" ? tr("整篇替换为修订稿") : tr("应用到正文（接受 {count} 项）", { count: checked.size })}</Button>
    </div>
  );

  return (
    <Dialog
      open={open} onClose={onClose ?? NOOP} width={820} footer={dialogFooter}
      title={title ?? tr("逐块审阅 AI 改动")}
      description={description ?? tr("AI 改动了 {count} 块内容，请逐块确认；只有勾选的块会被写入正文。", { count: diff.items.length })}
    >
      <div className="flex flex-col gap-3">{summaryNode}{noticeNode}{bodyNode}</div>
    </Dialog>
  );
}
