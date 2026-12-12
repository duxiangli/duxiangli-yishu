"use client";

/**
 * AgentReview 触屏批改抽屉（Bottom Sheet）与撤销确认气泡。
 *
 * 手机上划词会撞上 iOS / Android 自带的「拷贝 / 全选」黑条，所以触屏完全不依赖选区：
 * 改用「目标短句定位」把意图交给 lib/editor/touch-markup.ts，
 * 再由它翻译成与桌面端完全相同的 review-markup 协议，落盘载荷两条路径完全一致。
 */
import * as React from "react";
import { createPortal } from "react-dom";
import { Check, Pencil, Plus, RotateCcw, Trash2, X } from "lucide-react";
import { Button, IconButton, useMounted, useOverlayEscape } from "@/components/ui/kit";
import { cn } from "@/lib/ui/cn";
import { diffInline } from "@/lib/diff/blocks";
import type { ManualBlockDraft } from "@/lib/editor/review-markup";
import type { TouchInsertSide, TouchIntent } from "@/lib/editor/touch-markup";
import { useT } from "@/lib/i18n";
import { yanfieldPortal } from "@/lib/ui/portal";
import { useYanfieldPanelBounds } from "@/lib/ui/hooks";
import { registerOverlay } from "@/lib/mobile/overlay-registry";

type SheetMode = "retone" | "replace" | "insert" | "addAfter";

const MODES: Array<{ id: SheetMode; label: string }> = [
  { id: "retone", label: "整段微调" },
  { id: "replace", label: "局部替换" },
  { id: "insert", label: "插入" },
  { id: "addAfter", label: "段后加段" },
];

const INSERT_SIDES: Array<{ id: TouchInsertSide; label: string }> = [
  { id: "start", label: "段首" },
  { id: "end", label: "段尾" },
  { id: "before", label: "句前" },
  { id: "after", label: "句后" },
];

export interface TouchMarkupSheetProps {
  open: boolean;
  onClose: () => void;
  blockIndex: number;
  /** 原文（已去掉块边缘换行）。 */
  originalText: string;
  /** 当前生效文本，作为整段微调的初值。 */
  effectiveText: string;
  draft?: ManualBlockDraft;
  insertedAfter: string[];
  /** 返回 null 表示成功；返回中文原因表示被协议拒绝（重叠、定位失败等）。 */
  onIntent: (intent: TouchIntent) => string | null;
}

export function TouchMarkupSheet({
  open,
  onClose,
  blockIndex,
  originalText,
  effectiveText,
  draft,
  insertedAfter,
  onIntent,
}: TouchMarkupSheetProps) {
  const tr = useT();
  const mounted = useMounted();
  const bounds = useYanfieldPanelBounds(open);
  const panelRef = React.useRef<HTMLDivElement>(null);
  useOverlayEscape(panelRef, open, onClose);
  // 安卓返回键：批改抽屉打开时先关抽屉，不回退路由。
  React.useEffect(() => (open ? registerOverlay("sheet", onClose) : undefined), [open, onClose]);

  const [mode, setMode] = React.useState<SheetMode>("retone");
  const [retoneText, setRetoneText] = React.useState("");
  const [target, setTarget] = React.useState("");
  const [replacement, setReplacement] = React.useState("");
  const [side, setSide] = React.useState<TouchInsertSide>("after");
  const [anchor, setAnchor] = React.useState("");
  const [insertText, setInsertText] = React.useState("");
  const [addAfterText, setAddAfterText] = React.useState("");
  const [error, setError] = React.useState("");

  // 每次打开都回到「整段微调」并预填当前生效文本，避免上一次残留的输入串台。
  React.useEffect(() => {
    if (!open) return;
    setMode("retone");
    setRetoneText(effectiveText);
    setTarget("");
    setReplacement("");
    setSide("after");
    setAnchor("");
    setInsertText("");
    setAddAfterText("");
    setError("");
    // effectiveText 只在打开那一刻需要作为初值；后续输入由用户接管。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, blockIndex]);

  const apply = (intent: TouchIntent): boolean => {
    const reason = onIntent(intent);
    if (reason) {
      setError(tr(reason));
      return false;
    }
    setError("");
    return true;
  };

  if (!open || !mounted) return null;

  const needsAnchor = side === "before" || side === "after";
  const retoneChanged = retoneText !== effectiveText;

  return createPortal(
    <div
      data-yf-overlay
      className="fixed z-[70] flex items-end justify-center bg-black/35 backdrop-blur-[2px]"
      style={
        bounds
          ? { left: bounds.left, top: bounds.top, width: bounds.width, height: bounds.height, right: "auto", bottom: "auto" }
          : { inset: 0 }
      }
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        data-testid="agent-touch-sheet"
        data-touch-block-index={blockIndex}
        className="flex w-full flex-col rounded-t-2xl border-t border-line bg-surface shadow-float"
        style={{
          // 键盘弹起时既压缩最大高度又把底栏顶到键盘之上，光标输入行与按钮始终可见。
          maxHeight: "min(86%, calc(var(--yf-vv-height, 100dvh) - 1.5rem))",
          paddingBottom: "max(0.75rem, var(--yf-bottom-pad, 0px))",
        }}
      >
        <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
          <h2 className="text-[14px] font-semibold text-ink">{tr("批改此段")}</h2>
          <IconButton label={tr("关闭")} onClick={onClose} size="sm">
            <X className="size-4" />
          </IconButton>
        </div>

        <div className="flex flex-wrap gap-1.5 border-b border-line/60 px-4 py-2.5">
          {MODES.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={mode === item.id}
              className={cn(
                "min-h-9 rounded-full px-3 py-1.5 text-[12px] transition-colors",
                mode === item.id ? "bg-accent/10 font-medium text-accent" : "text-ink-3 hover:bg-surface-2",
              )}
              onClick={() => {
                setMode(item.id);
                setError("");
              }}
            >
              {tr(item.label)}
            </button>
          ))}
        </div>

        <div className="scroll-thin min-w-0 flex-1 overflow-x-hidden overflow-y-auto px-4 py-3">
          {mode === "retone" ? (
            <div className="space-y-2">
              <textarea
                value={retoneText}
                onChange={(event) => setRetoneText(event.target.value)}
                rows={Math.max(4, Math.min(10, Math.ceil(retoneText.length / 26)))}
                aria-label={tr("整段微调")}
                className="w-full resize-y rounded-lg border border-sky-500/40 bg-paper px-3 py-2 font-serif text-[16px] leading-[1.9] text-ink outline-none focus:border-sky-500"
              />
              <div className="rounded-lg border border-line/60 bg-surface-2/50 px-3 py-2">
                <p className="mb-1 text-[10.5px] text-ink-4">{tr("预览")}</p>
                <p className="whitespace-pre-wrap font-serif text-[15px] leading-[1.9] text-ink-2">
                  {diffInline(originalText, retoneText).map((seg, index) => {
                    if (seg.type === "same") return <span key={index}>{seg.text}</span>;
                    if (seg.type === "del") {
                      return (
                        <del key={index} className="rounded-[3px] bg-danger/10 px-0.5 text-danger decoration-danger/60">
                          {seg.text}
                        </del>
                      );
                    }
                    return (
                      <ins
                        key={index}
                        className="rounded-[3px] bg-sky-500/15 px-0.5 text-sky-700 no-underline underline decoration-sky-500/50 underline-offset-4 dark:text-sky-300"
                      >
                        {seg.text}
                      </ins>
                    );
                  })}
                </p>
              </div>
              <Button
                variant="primary"
                size="md"
                fullWidth
                className="min-h-11"
                disabled={!retoneChanged}
                icon={<Check className="size-4" />}
                onClick={() => {
                  if (apply({ kind: "retone", blockIndex, text: retoneText })) onClose();
                }}
              >
                {tr("应用")}
              </Button>
            </div>
          ) : null}

          {mode === "replace" ? (
            <div className="space-y-3">
              <label className="block">
                <span className="text-[12px] text-ink-2">{tr("目标短句")}</span>
                <input
                  type="text"
                  value={target}
                  onChange={(event) => setTarget(event.target.value)}
                  placeholder={tr("粘贴原文里要改的那一小句")}
                  className="mt-1 h-11 w-full rounded-lg border border-line-strong bg-paper px-3 text-[15px] text-ink outline-none focus:border-accent"
                />
              </label>
              <label className="block">
                <span className="text-[12px] text-ink-2">{tr("替换为")}</span>
                <input
                  type="text"
                  value={replacement}
                  onChange={(event) => setReplacement(event.target.value)}
                  placeholder={tr("留空表示直接删掉这处")}
                  className="mt-1 h-11 w-full rounded-lg border border-line-strong bg-paper px-3 text-[15px] text-ink outline-none focus:border-accent"
                />
              </label>
              <Button
                variant="primary"
                size="md"
                fullWidth
                className="min-h-11"
                disabled={!target}
                icon={<Check className="size-4" />}
                onClick={() => {
                  if (apply({ kind: "replace", blockIndex, target, replacement })) {
                    setTarget("");
                    setReplacement("");
                  }
                }}
              >
                {tr("应用")}
              </Button>
            </div>
          ) : null}

          {mode === "insert" ? (
            <div className="space-y-3">
              <div className="flex flex-wrap gap-1.5">
                {INSERT_SIDES.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className={cn(
                      "min-h-9 rounded-full border px-3 py-1.5 text-[12px] transition-colors",
                      side === item.id
                        ? "border-accent/40 bg-accent-soft font-medium text-accent"
                        : "border-line bg-surface text-ink-3",
                    )}
                    onClick={() => setSide(item.id)}
                  >
                    {tr(item.label)}
                  </button>
                ))}
              </div>
              {needsAnchor ? (
                <label className="block">
                  <span className="text-[12px] text-ink-2">{tr("定位短句")}</span>
                  <input
                    type="text"
                    value={anchor}
                    onChange={(event) => setAnchor(event.target.value)}
                    placeholder={tr("粘贴原文里紧邻插入点的那一小句")}
                    className="mt-1 h-11 w-full rounded-lg border border-line-strong bg-paper px-3 text-[15px] text-ink outline-none focus:border-accent"
                  />
                </label>
              ) : null}
              <label className="block">
                <span className="text-[12px] text-ink-2">{tr("插入内容")}</span>
                <input
                  type="text"
                  value={insertText}
                  onChange={(event) => setInsertText(event.target.value)}
                  className="mt-1 h-11 w-full rounded-lg border border-line-strong bg-paper px-3 text-[15px] text-ink outline-none focus:border-accent"
                />
              </label>
              <Button
                variant="primary"
                size="md"
                fullWidth
                className="min-h-11"
                disabled={!insertText || (needsAnchor && !anchor)}
                icon={<Plus className="size-4" />}
                onClick={() => {
                  if (apply({ kind: "insert", blockIndex, text: insertText, anchor, side })) {
                    setInsertText("");
                    setAnchor("");
                  }
                }}
              >
                {tr("应用")}
              </Button>
            </div>
          ) : null}

          {mode === "addAfter" ? (
            <div className="space-y-3">
              <textarea
                value={addAfterText}
                onChange={(event) => setAddAfterText(event.target.value)}
                rows={4}
                placeholder={tr("输入要插入此段之后的新段落正文…")}
                aria-label={tr("段后加段")}
                className="w-full resize-y rounded-lg border border-line/70 bg-surface px-3 py-2 font-serif text-[16px] leading-[1.9] text-ink outline-none focus:border-sky-500"
              />
              <Button
                variant="primary"
                size="md"
                fullWidth
                className="min-h-11"
                disabled={!addAfterText.trim()}
                icon={<Plus className="size-4" />}
                onClick={() => {
                  if (apply({ kind: "add-after", blockIndex, text: addAfterText })) setAddAfterText("");
                }}
              >
                {tr("添加段落")}
              </Button>
            </div>
          ) : null}

          {insertedAfter.length > 0 ? (
            <div className="mt-4 space-y-2 border-t border-line/60 pt-3">
              {insertedAfter.map((para, index) => (
                <div key={index} className="rounded-md bg-sky-500/[0.06] px-2.5 py-2">
                  <div className="mb-1 flex items-center gap-2 text-[11px]">
                    <span className="text-sky-700 dark:text-sky-300">{tr("新增段落")}</span>
                    <button
                      type="button"
                      className="ml-auto min-h-8 rounded-full px-2 text-ink-3 transition-colors hover:text-danger"
                      onClick={() => apply({ kind: "remove-insert", blockIndex, index })}
                    >
                      {tr("撤销此批改")}
                    </button>
                  </div>
                  <p className="whitespace-pre-wrap font-serif text-[15px] leading-[1.9] text-ink">{para}</p>
                </div>
              ))}
            </div>
          ) : null}

          {error ? (
            <p role="alert" className="mt-3 text-[12px] leading-5 text-danger">
              {error}
            </p>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-line px-4 py-3">
          {draft?.deleteBlock ? (
            <Button
              variant="secondary"
              size="sm"
              className="min-h-10"
              icon={<RotateCcw className="size-3.5" />}
              onClick={() => {
                if (apply({ kind: "restore-block", blockIndex })) onClose();
              }}
            >
              {tr("还原此段")}
            </Button>
          ) : (
            <Button
              variant="danger"
              size="sm"
              className="min-h-10"
              icon={<Trash2 className="size-3.5" />}
              onClick={() => {
                if (apply({ kind: "delete-block", blockIndex })) onClose();
              }}
            >
              {tr("删此段")}
            </Button>
          )}
          {draft && !draft.deleteBlock ? (
            <Button
              variant="ghost"
              size="sm"
              className="min-h-10"
              icon={<RotateCcw className="size-3.5" />}
              onClick={() => {
                if (apply({ kind: "reset-block", blockIndex })) setRetoneText(originalText);
              }}
            >
              {tr("还原")}
            </Button>
          ) : null}
          <Button variant="ghost" size="sm" className="ml-auto min-h-10" icon={<Pencil className="size-3.5" />} onClick={onClose}>
            {tr("完成")}
          </Button>
        </div>
      </div>
    </div>,
    yanfieldPortal(),
  );
}

/**
 * 触屏单步「撤销此批改」确认气泡。
 * 直接内联渲染在被点片段所属段落下方：不需要浮层定位计算，也不会被键盘顶走。
 */
export function MarkupUndoBubble({
  open,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const tr = useT();
  if (!open) return null;
  return (
    <div
      role="alertdialog"
      aria-label={tr("撤销此批改")}
      data-testid="agent-touch-undo"
      className="mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-line-strong bg-surface px-3 py-2 font-sans text-[12px] shadow-float"
    >
      <span className="min-w-0 flex-1 text-ink-2">{tr("撤销此批改？")}</span>
      <Button size="sm" variant="ghost" className="min-h-9" onClick={onCancel}>
        {tr("取消")}
      </Button>
      <Button size="sm" variant="danger" className="min-h-9" onClick={onConfirm}>
        {tr("撤销此批改")}
      </Button>
    </div>
  );
}
