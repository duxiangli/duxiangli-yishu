"use client";

/**
 * 编审选项浮层。
 *
 * 触发按钮固定在输入区底栏；展开后的菜单通过 yanfieldPortal 挂到插件宿主，
 * 在宿主边界内按可用空间自动决定向上或向下展开，并随宿主/按钮/内容尺寸变化重算位置。
 * 浮层关闭动画结束前保持挂载但标记 inert，所有内部交互仅在打开且未禁用时可触发。
 */
import * as React from "react";
import { createPortal } from "react-dom";
import { BookMarked, SlidersHorizontal } from "lucide-react";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/ui/cn";
import { isInsideComposedPath } from "@/lib/ui/composed";
import { useOverlayMotion } from "@/lib/ui/overlay-motion";
import { yanfieldPanelBounds, yanfieldPanelElement, yanfieldPortal } from "@/lib/ui/portal";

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

const PANEL_WIDTH = 228;
const PANEL_HEIGHT_GUESS = 206;
const PANEL_INSET = 10;
const PANEL_STEP = 8;

interface PlacedPanel {
  left: number;
  top: number;
  width: number;
  maxHeight: number;
  placement: "above" | "below";
}

function resolveBounds(): { left: number; top: number; width: number; height: number } {
  const host = yanfieldPanelBounds();
  if (host) return host;
  return { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
}

function placePopover(trigger: HTMLElement, surface: HTMLElement | null): PlacedPanel {
  const area = resolveBounds();
  const leftEdge = area.left + PANEL_INSET;
  const rightEdge = area.left + area.width - PANEL_INSET;
  const topEdge = area.top + PANEL_INSET;
  const bottomEdge = area.top + area.height - PANEL_INSET;
  const roomWidth = Math.max(1, rightEdge - leftEdge);
  const width = Math.min(PANEL_WIDTH, roomWidth);
  const hostHeightRoom = Math.max(1, bottomEdge - topEdge);
  const triggerRect = trigger.getBoundingClientRect();
  const wantedLeft = triggerRect.left;
  const left = Math.max(leftEdge, Math.min(wantedLeft, Math.max(leftEdge, rightEdge - width)));
  const rawHeight = surface?.scrollHeight ?? PANEL_HEIGHT_GUESS;
  const aboveRoom = Math.max(0, triggerRect.top - topEdge - PANEL_STEP);
  const belowRoom = Math.max(0, bottomEdge - triggerRect.bottom - PANEL_STEP);
  const preferAbove = belowRoom < rawHeight && aboveRoom > belowRoom;
  const sideRoom = preferAbove ? aboveRoom : belowRoom;
  const maxHeight = Math.max(1, Math.min(hostHeightRoom, sideRoom > 0 ? sideRoom : hostHeightRoom));
  const height = Math.min(Math.max(0, rawHeight), maxHeight);
  const highestTop = Math.max(topEdge, bottomEdge - height);
  let top = preferAbove ? triggerRect.top - PANEL_STEP - height : triggerRect.bottom + PANEL_STEP;
  top = Math.max(topEdge, Math.min(top, highestTop));
  return { left, top, width, maxHeight, placement: preferAbove ? "above" : "below" };
}

function samePanel(left: PlacedPanel | null, right: PlacedPanel): boolean {
  return Boolean(
    left
    && left.left === right.left
    && left.top === right.top
    && left.width === right.width
    && left.maxHeight === right.maxHeight
    && left.placement === right.placement,
  );
}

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
  const [expanded, setExpanded] = React.useState(false);
  const [placed, setPlaced] = React.useState<PlacedPanel | null>(null);
  const triggerRef = React.useRef<HTMLSpanElement | null>(null);
  const surfaceRef = React.useRef<HTMLDivElement | null>(null);
  const motion = useOverlayMotion(expanded, surfaceRef);
  const { present, ...motionProps } = motion;
  const operableRef = React.useRef(false);
  operableRef.current = expanded && !disabled;
  const activeCount = Number(enableBeatPlan) + Number(enableCritic) + Number(allowMcp);
  const collapse = () => {
    operableRef.current = false;
    setExpanded(false);
  };

  React.useEffect(() => {
    if (disabled) setExpanded(false);
  }, [disabled]);

  React.useEffect(() => {
    setExpanded(false);
  }, [novelId, chapterId]);

  React.useLayoutEffect(() => {
    if (!expanded) return;
    const trigger = triggerRef.current;
    if (!trigger) return;
    let frame: number | null = null;
    const measure = () => {
      const next = placePopover(trigger, surfaceRef.current);
      setPlaced((current) => (samePanel(current, next) ? current : next));
    };
    const scheduleMeasure = () => {
      if (frame !== null) return;
      frame = window.requestAnimationFrame(() => {
        frame = null;
        measure();
      });
    };
    measure();
    scheduleMeasure();

    const onPointerDown = (event: PointerEvent) => {
      if (isInsideComposedPath(event, [surfaceRef.current, triggerRef.current])) return;
      collapse();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      collapse();
    };
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(scheduleMeasure);
      observer.observe(trigger);
      if (surfaceRef.current) observer.observe(surfaceRef.current);
      const host = yanfieldPanelElement();
      if (host) observer.observe(host);
    }
    window.addEventListener("resize", scheduleMeasure);
    window.addEventListener("scroll", scheduleMeasure, true);
    const viewport = window.visualViewport;
    viewport?.addEventListener("resize", scheduleMeasure);
    viewport?.addEventListener("scroll", scheduleMeasure);
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      if (frame !== null) window.cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener("resize", scheduleMeasure);
      window.removeEventListener("scroll", scheduleMeasure, true);
      viewport?.removeEventListener("resize", scheduleMeasure);
      viewport?.removeEventListener("scroll", scheduleMeasure);
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [expanded, present]);

  const toggleExpanded = () => {
    if (operableRef.current) {
      collapse();
      return;
    }
    if (disabled) return;
    setExpanded((current) => !current);
  };

  const toggleFlag = (apply: (next: boolean) => void, current: boolean) => {
    if (!operableRef.current) return;
    apply(!current);
  };

  const launchPlaybook = () => {
    if (!operableRef.current || !onOpenPlaybook) return;
    collapse();
    onOpenPlaybook();
  };

  return (
    <span ref={triggerRef} className="inline-flex shrink-0">
      <button
        type="button"
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={expanded}
        aria-label={tr("编审选项")}
        onClick={toggleExpanded}
        className={cn(
          "inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-md border px-2 text-[11px] transition-colors disabled:opacity-50",
          expanded || activeCount > 0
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
              ref={surfaceRef}
              {...motionProps}
              role="dialog"
              aria-label={tr("编审选项")}
              data-yf-editorial-panel
              data-yf-editorial-side={placed?.placement ?? "below"}
              className="yf-menu-motion fixed z-[90] overflow-y-auto rounded-lg border border-line bg-surface p-2.5 text-[11.5px] text-ink shadow-float"
              style={{
                left: placed?.left ?? -9999,
                top: placed?.top ?? -9999,
                width: placed?.width ?? PANEL_WIDTH,
                maxHeight: placed?.maxHeight,
              }}
            >
              <div className="mb-2 text-[11px] font-medium text-ink-2">{tr("编审选项")}</div>
              <div className="space-y-1.5">
                <label className="flex cursor-pointer items-center justify-between gap-2 rounded px-1.5 py-1 hover:bg-surface-2">
                  <span className="text-ink-2">{tr("节拍规划")}</span>
                  <input
                    type="checkbox"
                    disabled={disabled}
                    checked={enableBeatPlan}
                    onChange={() => toggleFlag(onEnableBeatPlanChange, enableBeatPlan)}
                    className="size-3.5 accent-[var(--accent)]"
                  />
                </label>
                <label className="flex cursor-pointer items-center justify-between gap-2 rounded px-1.5 py-1 hover:bg-surface-2">
                  <span className="text-ink-2">{tr("自动自检")}</span>
                  <input
                    type="checkbox"
                    disabled={disabled}
                    checked={enableCritic}
                    onChange={() => toggleFlag(onEnableCriticChange, enableCritic)}
                    className="size-3.5 accent-[var(--accent)]"
                  />
                </label>
                <label className="flex cursor-pointer items-center justify-between gap-2 rounded px-1.5 py-1 hover:bg-surface-2">
                  <span className="text-ink-2">{tr("允许 MCP")}</span>
                  <input
                    type="checkbox"
                    disabled={disabled}
                    checked={allowMcp}
                    onChange={() => toggleFlag(onAllowMcpChange, allowMcp)}
                    className="size-3.5 accent-[var(--accent)]"
                  />
                </label>
              </div>
              {onOpenPlaybook ? (
                <div className="mt-2 border-t border-line pt-2">
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={launchPlaybook}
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
