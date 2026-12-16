"use client";

import {
  Children,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { Maximize2, Minimize2, Minus, X } from "lucide-react";

import { IconButton, useOverlayEscape } from "@/components/ui/kit";
import { cn } from "@/lib/ui/cn";
import { yanfieldPanelBounds, yanfieldPortal } from "@/lib/ui/portal";
import { useYanfieldPanelBounds } from "@/lib/ui/hooks";
import { useOverlayMotion } from "@/lib/ui/overlay-motion";
import { useT } from "@/lib/i18n";

type Point = { x: number; y: number };
type BoxSize = { width: number; height: number };

const GEOMETRY = {
  edgeGap: 8,
  viewportGutter: 24,
  baseWidth: 560,
  minWidth: 360,
  minHeight: 260,
  maxWidth: 920,
  defaultTop: 76,
  defaultLeft: 292,
} as const;

const SIZE_STORAGE_KEY = "yanfield:float-window:size";

/** 会话内共享的“最后一次调整过的尺寸”，避免每个浮窗实例各读各的 localStorage */
let rememberedBox: BoxSize | null = null;

export const resetFloatWindowSize = (): void => {
  rememberedBox = null;
};

function readRememberedBox(): BoxSize | null {
  if (rememberedBox) return rememberedBox;
  if (typeof window === "undefined") return null;
  try {
    const stored = window.localStorage.getItem(SIZE_STORAGE_KEY);
    if (!stored) return null;
    const parsed = JSON.parse(stored) as Partial<BoxSize> | null;
    if (!parsed || typeof parsed.width !== "number" || typeof parsed.height !== "number") return null;
    if (!Number.isFinite(parsed.width) || !Number.isFinite(parsed.height)) return null;
    rememberedBox = { width: parsed.width, height: parsed.height };
    return rememberedBox;
  } catch {
    return null;
  }
}

function writeRememberedBox(box: BoxSize): void {
  rememberedBox = box;
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(SIZE_STORAGE_KEY, JSON.stringify(box));
  } catch {
    /* 配额 / 隐私模式静默忽略，仅保留会话内记忆 */
  }
}

function fitBoxToPanel(candidate: BoxSize): BoxSize {
  if (typeof window === "undefined") return candidate;
  const panel = yanfieldPanelBounds();
  const widest = Math.min(GEOMETRY.maxWidth, Math.max(0, (panel?.width ?? window.innerWidth) - GEOMETRY.viewportGutter));
  const tallest = Math.max(0, (panel?.height ?? window.innerHeight) - GEOMETRY.viewportGutter);
  const narrowest = Math.min(GEOMETRY.minWidth, widest);
  const shortest = Math.min(GEOMETRY.minHeight, tallest);
  return {
    width: Math.round(Math.min(Math.max(candidate.width, narrowest), widest)),
    height: Math.round(Math.min(Math.max(candidate.height, shortest), tallest)),
  };
}

function fitPointInPanel(next: Point, node: HTMLElement | null, box?: BoxSize | null): Point {
  if (typeof window === "undefined") return next;
  const panel = yanfieldPanelBounds() ?? { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
  const width = box ? box.width : node ? node.offsetWidth : Math.min(GEOMETRY.baseWidth, panel.width - GEOMETRY.viewportGutter);
  const height = box ? box.height : node ? node.offsetHeight : 0;
  const leftLimit = panel.left + GEOMETRY.edgeGap;
  const topLimit = panel.top + GEOMETRY.edgeGap;
  const rightLimit = Math.max(leftLimit, panel.left + panel.width - width - GEOMETRY.edgeGap);
  const bottomLimit = Math.max(topLimit, panel.top + panel.height - height - GEOMETRY.edgeGap);
  return {
    x: Math.min(Math.max(leftLimit, next.x), rightLimit),
    y: Math.min(Math.max(topLimit, next.y), bottomLimit),
  };
}

const useSafeLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

interface ResizeGripProps {
  readonly onPointerDown: (event: PointerEvent<HTMLButtonElement>) => void;
  readonly onPointerMove: (event: PointerEvent<HTMLButtonElement>) => void;
  readonly onPointerUp: () => void;
}

function ResizeGrip({ onPointerDown, onPointerMove, onPointerUp }: ResizeGripProps) {
  const tr = useT();
  const gripClass = "bottom-0 right-0 absolute flex size-4 cursor-nwse-resize touch-none items-end justify-end rounded-br-[7px] border-0 bg-transparent p-0.5 text-ink-4 outline-none transition-colors hover:bg-accent-soft hover:text-ink active:bg-accent-soft";
  return (
    <button
      type="button"
      aria-label={tr("调整窗口大小")}
      title={tr("拖动调整窗口大小")}
      className={gripClass}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onLostPointerCapture={onPointerUp}
    >
      <svg viewBox="0 0 10 10" className="size-2.5" aria-hidden="true">
        <path
          d="M9 2.5 2.5 9M9 6.5 6.5 9"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.2"
          strokeLinecap="round"
        />
      </svg>
    </button>
  );
}

/**
 * 浮窗：几何矩形约束 + 指针会话状态机；经 yanfieldPortal 渲染。
 * Shadow DOM 下以根节点作用域查找 [data-yf-reference-sidebar] 计算初始位置。
 */
export function FloatWindow(props: {
  open: boolean;
  title: string;
  minimized: boolean;
  onMinimizedChange: (minimized: boolean) => void;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
  initialOffset?: number;
}) {
  const { open, title, minimized, onMinimizedChange, onClose, children, footer, className, initialOffset = 0 } = props;
  const bounds = useYanfieldPanelBounds(open);
  const tr = useT();
  const [anchor, setAnchor] = useState<Point>({ x: GEOMETRY.defaultLeft, y: GEOMETRY.defaultTop });
  const placed = useRef(false);
  const [box, setBox] = useState<BoxSize | null>(null);
  const [restorePoint, setRestorePoint] = useState<{ anchor: Point; box: BoxSize | null } | null>(null);
  const shellRef = useRef<HTMLDivElement | null>(null);
  const { present, ...motion } = useOverlayMotion(open, shellRef);
  const cached = useRef({ title, minimized, children, footer });
  const content = open
    ? { title, minimized, children, footer }
    : {
        ...cached.current,
        children: Children.toArray(children).length ? children : cached.current.children,
      };

  useSafeLayoutEffect(() => {
    if (open) cached.current = { title, minimized, children, footer };
  }, [open, title, minimized, children, footer]);
  useOverlayEscape(shellRef, open, onClose);

  const dragSession = useRef<{ pointerX: number; pointerY: number; originX: number; originY: number } | null>(null);
  const resizeSession = useRef<{
    pointerX: number;
    pointerY: number;
    originWidth: number;
    originHeight: number;
    moved: boolean;
  } | null>(null);
  const pendingBox = useRef<BoxSize | null>(null);

  // 首次挂载时沿用上次尺寸（本会话共享 / localStorage）
  useSafeLayoutEffect(() => {
    const stored = readRememberedBox();
    if (!stored) return;
    const fitted = fitBoxToPanel(stored);
    setBox((current) => current ?? fitted);
    setAnchor((current) => {
      const bounded = fitPointInPanel(current, shellRef.current, fitted);
      return bounded.x === current.x && bounded.y === current.y ? current : bounded;
    });
  }, []);

  // 打开时套用“最后一次调整过的尺寸”，让后开的浮窗与已有浮窗保持一致
  useEffect(() => {
    if (!open) return;
    const shared = readRememberedBox();
    if (!shared) return;
    const fitted = fitBoxToPanel(shared);
    setBox((current) => (current && current.width === fitted.width && current.height === fitted.height ? current : fitted));
    setAnchor((current) => {
      const bounded = fitPointInPanel(current, shellRef.current, fitted);
      return bounded.x === current.x && bounded.y === current.y ? current : bounded;
    });
  }, [open]);

  const clampAnchor = useCallback(() => {
    setAnchor((current) => {
      const bounded = fitPointInPanel(current, shellRef.current);
      return bounded.x === current.x && bounded.y === current.y ? current : bounded;
    });
  }, []);

  const raiseWindow = useCallback(() => {
    const topWindow = yanfieldPortal().querySelector("[data-yf-front-float]");
    if (!shellRef.current || topWindow === shellRef.current) return;
    topWindow?.removeAttribute("data-yf-front-float");
    shellRef.current.setAttribute("data-yf-front-float", "");
  }, []);

  useSafeLayoutEffect(() => {
    if (open) raiseWindow();
  }, [open, raiseWindow]);

  // 挂载 / 展开 / 最小化变化后夹回视口（layout 阶段执行，不会闪到屏幕外）
  useSafeLayoutEffect(() => {
    if (!open || !bounds) return;
    if (placed.current || !shellRef.current) {
      clampAnchor();
      return;
    }
    placed.current = true;
    const scope = shellRef.current.getRootNode() as ShadowRoot | Document;
    const sidebar = Array.from(scope.querySelectorAll("[data-yf-reference-sidebar]"))
      .find((element) => element.getClientRects().length > 0);
    const leftEdge = (sidebar?.getBoundingClientRect().right ?? bounds.left) + GEOMETRY.edgeGap + initialOffset * 28;
    const topEdge = bounds.top + 64 + initialOffset * 24;
    setAnchor(fitPointInPanel({ x: leftEdge, y: topEdge }, shellRef.current));
  }, [bounds, open, minimized, clampAnchor]);

  useEffect(() => {
    const host = shellRef.current;
    if (!open || !host || typeof ResizeObserver === "undefined") return;
    const watcher = new ResizeObserver(clampAnchor);
    watcher.observe(host);
    return () => watcher.disconnect();
  }, [open, clampAnchor]);

  if (!present || typeof document === "undefined") return null;

  const toggleMaximize = () => {
    if (restorePoint) {
      setBox(restorePoint.box ? fitBoxToPanel(restorePoint.box) : null);
      setAnchor(restorePoint.anchor);
      setRestorePoint(null);
      return;
    }
    const panel = yanfieldPanelBounds() ?? { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
    const expanded = fitBoxToPanel({
      width: Math.min(GEOMETRY.maxWidth, Math.max(shellRef.current?.offsetWidth ?? GEOMETRY.baseWidth, panel.width * 0.72)),
      height: panel.height - GEOMETRY.viewportGutter,
    });
    setRestorePoint({ anchor, box });
    setBox(expanded);
    setAnchor(fitPointInPanel(
      { x: panel.left + panel.width - expanded.width - GEOMETRY.edgeGap, y: panel.top + GEOMETRY.edgeGap },
      shellRef.current,
      expanded,
    ));
  };

  const startMove = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('button, [role="button"], a')) return;
    dragSession.current = {
      pointerX: event.clientX,
      pointerY: event.clientY,
      originX: anchor.x,
      originY: anchor.y,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const applyMove = (event: PointerEvent<HTMLDivElement>) => {
    const session = dragSession.current;
    if (!session) return;
    setAnchor(fitPointInPanel({
      x: session.originX + event.clientX - session.pointerX,
      y: session.originY + event.clientY - session.pointerY,
    }, shellRef.current));
  };

  const endMove = () => {
    dragSession.current = null;
  };

  const startResize = (event: PointerEvent<HTMLButtonElement>) => {
    const host = shellRef.current;
    if (event.button !== 0 || !host) return;
    event.preventDefault();
    event.stopPropagation();
    resizeSession.current = {
      pointerX: event.clientX,
      pointerY: event.clientY,
      originWidth: host.offsetWidth,
      originHeight: host.offsetHeight,
      moved: false,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const applyResize = (event: PointerEvent<HTMLButtonElement>) => {
    const session = resizeSession.current;
    if (!session) return;
    setRestorePoint(null);
    session.moved = true;
    const resized = fitBoxToPanel({
      width: session.originWidth + event.clientX - session.pointerX,
      height: session.originHeight + event.clientY - session.pointerY,
    });
    pendingBox.current = resized;
    setBox((current) => (current && current.width === resized.width && current.height === resized.height ? current : resized));
    setAnchor((current) => {
      const bounded = fitPointInPanel(current, shellRef.current, resized);
      return bounded.x === current.x && bounded.y === current.y ? current : bounded;
    });
  };

  const endResize = () => {
    const session = resizeSession.current;
    if (!session) return;
    resizeSession.current = null;
    // 只有真正拖动过才记忆尺寸，避免误点把手把默认尺寸也写死成固定高度
    if (session.moved && pendingBox.current) writeRememberedBox(pendingBox.current);
    pendingBox.current = null;
    setAnchor((current) => {
      const bounded = fitPointInPanel(current, shellRef.current);
      return bounded.x === current.x && bounded.y === current.y ? current : bounded;
    });
  };

  const viewportWidth = bounds ? bounds.width - GEOMETRY.viewportGutter : "calc(100vw - 24px)";
  const viewportHeight = bounds
    ? Math.min(box ? bounds.height : 760, bounds.height - GEOMETRY.viewportGutter)
    : "calc(100vh - 24px)";
  const shellStyle = {
    left: anchor.x,
    top: anchor.y,
    width: box?.width ?? (bounds ? Math.max(GEOMETRY.minWidth, Math.min(GEOMETRY.baseWidth, bounds.width / 2)) : GEOMETRY.baseWidth),
    height: content.minimized ? undefined : box?.height,
    maxWidth: viewportWidth,
    maxHeight: viewportHeight,
  };
  const windowClass = cn(
    "yf-window-motion fixed z-50 flex flex-col overflow-hidden rounded-lg border border-line bg-surface shadow-float data-yf-front-float:z-[51]",
    className,
  );
  const dragClass = "flex cursor-grab touch-none select-none items-center gap-2 border-b border-line px-3 py-2 active:cursor-grabbing";
  const bodyClass = cn("flex min-h-0 flex-1 flex-col", content.minimized && "hidden");
  const titlebarText = content.minimized ? tr("已最小化") : tr("拖动");
  const maximizeLabel = restorePoint ? tr("还原窗口大小") : tr("放大窗口");
  const minimizeLabel = content.minimized ? tr("展开") : tr("最小化");
  const portalHost = yanfieldPortal();
  const maximizeGlyph = restorePoint
    ? <Minimize2 className="size-3.5" />
    : <Maximize2 className="size-3.5" />;

  return createPortal(
    <div
      ref={shellRef}
      {...motion}
      role="dialog"
      data-yf-overlay
      aria-label={content.title}
      onPointerDownCapture={raiseWindow}
      onFocusCapture={raiseWindow}
      className={windowClass}
      style={shellStyle}
    >
      <div
        className={dragClass}
        onPointerDown={startMove}
        onPointerMove={applyMove}
        onPointerUp={endMove}
        onPointerCancel={endMove}
        onLostPointerCapture={endMove}
      >
        <p className="min-w-0 flex-1 truncate text-[13px] font-medium text-ink">{content.title}</p>
        <span className="shrink-0 text-[11px] text-ink-4">{titlebarText}</span>
        {!content.minimized && (
          <IconButton label={maximizeLabel} size="sm" onClick={toggleMaximize}>
            {maximizeGlyph}
          </IconButton>
        )}
        <IconButton label={minimizeLabel} size="sm" onClick={() => onMinimizedChange(!minimized)}>
          <Minus className="size-3.5" />
        </IconButton>
        <IconButton label={tr("关闭")} size="sm" onClick={onClose}>
          <X className="size-3.5" />
        </IconButton>
      </div>
      {/* 最小化时只隐藏内容，保持子组件挂载，展开后未保存的草稿仍在 */}
      <div className={bodyClass}>
        <div className="yf-reference-document scroll-thin min-h-0 flex-1 overflow-y-auto">
          {content.children}
        </div>
        {content.footer ? (
          <div className="border-t border-line py-3 pl-5 pr-7">{content.footer}</div>
        ) : null}
      </div>
      {/* 右下角缩放把手：同时调整宽高；最小化时隐藏（内容已收起，无高度可调） */}
      {!content.minimized && (
        <ResizeGrip onPointerDown={startResize} onPointerMove={applyResize} onPointerUp={endResize} />
      )}
    </div>,
    portalHost,
  );
}
