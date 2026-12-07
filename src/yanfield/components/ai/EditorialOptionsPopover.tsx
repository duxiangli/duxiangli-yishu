"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { BookMarked, SlidersHorizontal } from "lucide-react";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/ui/cn";
import { isInsideComposedPath } from "@/lib/ui/composed";
import { useOverlayMotion } from "@/lib/ui/overlay-motion";
import { yanfieldPortal } from "@/lib/ui/portal";

export interface EditorialOptionsPopoverProps {
  novelId?: string;
  chapterId?: string | null;
  enableBeatPlan: boolean;
  onEnableBeatPlanChange: (next: boolean) => void;
  enableCritic: boolean;
  onEnableCriticChange: (next: boolean) => void;
  allowMcp: boolean;
  onAllowMcpChange: (next: boolean) => void;
  onOpenPlaybook?: () => void;
  disabled?: boolean;
}

const POPOVER_WIDTH = 228;

/**
 * D-2 输入框底栏紧凑「编审」选项浮层（通过 yanfieldPortal 向上弹出）：
 * 收口「节拍规划 / 自动自检 / 允许 MCP / 本书编审铁律」，按 Esc、点击外部或切换章节自动关闭。
 */
export function EditorialOptionsPopover({
  novelId,
  chapterId,
  enableBeatPlan,
  onEnableBeatPlanChange,
  enableCritic,
  onEnableCriticChange,
  allowMcp,
  onAllowMcpChange,
  onOpenPlaybook,
  disabled = false,
}: EditorialOptionsPopoverProps) {
  const tr = useT();
  const [open, setOpen] = React.useState(false);
  const [pos, setPos] = React.useState<{ top: number; left: number; below: boolean } | null>(null);
  const anchorRef = React.useRef<HTMLSpanElement | null>(null);
  const menuRef = React.useRef<HTMLDivElement | null>(null);
  const { present, ...motion } = useOverlayMotion(open, menuRef);

  const activeCount = (enableBeatPlan ? 1 : 0) + (enableCritic ? 1 : 0) + (allowMcp ? 1 : 0);

  // 切换作品或章节时自动关闭浮层，不留孤儿浮层
  React.useEffect(() => {
    setOpen(false);
  }, [novelId, chapterId]);

  React.useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const anchor = anchorRef.current;
      if (!anchor) return;
      const rect = anchor.getBoundingClientRect();
      const menuHeight = menuRef.current?.offsetHeight ?? 180;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const left = Math.min(Math.max(8, rect.left), Math.max(8, vw - POPOVER_WIDTH - 8));
      const spaceAbove = rect.top;
      const spaceBelow = vh - rect.bottom;
      const below = spaceAbove < menuHeight + 12 && spaceBelow >= spaceAbove;
      let top = below ? rect.bottom + 8 : rect.top - menuHeight - 8;
      top = Math.min(Math.max(8, top), Math.max(8, vh - menuHeight - 8));
      setPos({ top, left, below });
    };
    place();
    const frame = window.requestAnimationFrame(place);
    const onPointerDown = (event: PointerEvent) => {
      if (isInsideComposedPath(event, [menuRef.current, anchorRef.current])) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      setOpen(false);
    };
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  return (
    <span ref={anchorRef} className="inline-flex shrink-0">
      <button
        type="button"
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={tr("编审选项")}
        onClick={() => setOpen((v) => !v)}
        className={cn(
          "inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-md border px-2 text-[11px] transition-colors disabled:opacity-50",
          open || activeCount > 0
            ? "border-accent/35 bg-accent-soft/60 text-accent"
            : "border-line bg-surface text-ink-3 hover:border-ink-3 hover:text-ink",
        )}
      >
        <SlidersHorizontal className="size-3 shrink-0" />
        <span>{activeCount > 0 ? tr("编审 · {count}", { count: activeCount }) : tr("编审")}</span>
      </button>

      {present
        ? createPortal(
            <div
              ref={menuRef}
              {...motion}
              role="dialog"
              aria-label={tr("编审选项")}
              className="yf-menu-motion fixed z-[90] rounded-lg border border-line bg-surface p-2.5 text-[11.5px] text-ink shadow-float"
              style={{ top: pos?.top ?? -9999, left: pos?.left ?? -9999, width: POPOVER_WIDTH }}
            >
              <div className="mb-2 text-[11px] font-medium text-ink-2">{tr("编审选项")}</div>
              <div className="space-y-1.5">
                <label className="flex cursor-pointer items-center justify-between gap-2 rounded px-1.5 py-1 hover:bg-surface-2">
                  <span className="text-ink-2">{tr("节拍规划")}</span>
                  <input
                    type="checkbox"
                    checked={enableBeatPlan}
                    onChange={(e) => onEnableBeatPlanChange(e.target.checked)}
                    className="size-3.5 accent-[var(--accent)]"
                  />
                </label>
                <label className="flex cursor-pointer items-center justify-between gap-2 rounded px-1.5 py-1 hover:bg-surface-2">
                  <span className="text-ink-2">{tr("自动自检")}</span>
                  <input
                    type="checkbox"
                    checked={enableCritic}
                    onChange={(e) => onEnableCriticChange(e.target.checked)}
                    className="size-3.5 accent-[var(--accent)]"
                  />
                </label>
                <label className="flex cursor-pointer items-center justify-between gap-2 rounded px-1.5 py-1 hover:bg-surface-2">
                  <span className="text-ink-2">{tr("允许 MCP")}</span>
                  <input
                    type="checkbox"
                    checked={allowMcp}
                    onChange={(e) => onAllowMcpChange(e.target.checked)}
                    className="size-3.5 accent-[var(--accent)]"
                  />
                </label>
              </div>
              {onOpenPlaybook ? (
                <div className="mt-2 border-t border-line pt-2">
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      onOpenPlaybook();
                    }}
                    className="flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-left text-[11px] text-accent hover:bg-accent-soft/60"
                  >
                    <BookMarked className="size-3.5 shrink-0" />
                    <span>{tr("本书编审铁律…")}</span>
                  </button>
                </div>
              ) : null}
            </div>,
            yanfieldPortal(),
          )
        : null}
    </span>
  );
}
