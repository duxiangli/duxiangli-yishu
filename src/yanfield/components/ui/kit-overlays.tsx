"use client";

/**
 * UI 原语 · 浮层：弹窗 / 抽屉 / 下拉菜单与 Escape 栈管理。
 * 浮层经 portal 挂到插件自己的挂载点，Shadow DOM 下用 composedPath 判断外部点击。
 */
import * as React from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { cn } from "@/lib/ui/cn";
import { yanfieldPortal } from "@/lib/ui/portal";
import { useYanfieldPanelBounds } from "@/lib/ui/hooks";
import { useOverlayMotion } from "@/lib/ui/overlay-motion";
import { isInsideComposedPath } from "@/lib/ui/composed";
import { useT } from "@/lib/i18n";
import { registerOverlay, type OverlayKind } from "@/lib/mobile/overlay-registry";
import { Button, IconButton } from "./kit-controls";

export function useMounted(): boolean {
  const [mounted, setMounted] = React.useState(false);
  React.useEffect(() => setMounted(true), []);
  return mounted;
}

function topVisibleOverlay(): Element | undefined {
  let winner: Element | undefined;
  let level = -1;
  for (const node of yanfieldPortal().querySelectorAll("[data-yf-overlay]")) {
    if (node.closest("[inert]") || !node.getClientRects().length) continue;
    const z = Number(window.getComputedStyle(node).zIndex);
    if (z >= level) { winner = node; level = z; }
  }
  return winner;
}

// 多个 portal 浮层互为兄弟：只有最前面的可见浮层响应 Escape
export function useOverlayEscape(ref: React.RefObject<HTMLElement | null>, open: boolean, onClose: () => void) {
  React.useEffect(() => {
    if (!open) return;
    const listener = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const origin = event.composedPath()[0];
      if (origin instanceof Element && origin.closest('[role="menu"], [role="listbox"]')) return;
      if (topVisibleOverlay() !== ref.current) return;
      event.preventDefault();
      onClose();
    };
    document.addEventListener("keydown", listener);
    return () => document.removeEventListener("keydown", listener);
  }, [ref, open, onClose]);
}

const OVERLAY_BASE = "yf-overlay-motion fixed inset-0 flex bg-black/35 backdrop-blur-[2px]";

function Overlay({ open, children, onClose, align = "center", layer = "modal", backKind = "dialog" }: {
  open: boolean; children: React.ReactNode; onClose: () => void; align?: "center" | "left" | "right";
  layer?: "drawer" | "modal"; backKind?: OverlayKind;
}) {
  const ref = React.useRef<HTMLDivElement>(null);
  const { present, ...motion } = useOverlayMotion(open, ref);
  useOverlayEscape(ref, open, onClose);
  // 登记到浮层表：安卓返回键优先关最上面的抽屉 / 弹窗，而不是直接回退路由或退出
  React.useEffect(() => (open ? registerOverlay(backKind, onClose) : undefined), [open, backKind, onClose]);
  const bounds = useYanfieldPanelBounds(open);
  if (!present) return null;
  const boxStyle: React.CSSProperties | undefined = bounds ? { left: bounds.left, top: bounds.top, width: bounds.width, height: bounds.height, right: "auto", bottom: "auto" } : undefined;
  const placement = align === "center" ? "items-center justify-center overflow-y-auto p-4" : align === "left" ? "justify-start overflow-hidden" : "justify-end overflow-hidden";
  const style = align === "center"
    ? { ...(boxStyle ?? {}), paddingTop: "calc(1rem + var(--yf-safe-top, 0px))", paddingBottom: "calc(1rem + var(--yf-bottom-pad, 0px))" }
    : boxStyle;
  return createPortal(
    <div ref={ref} {...motion} data-yf-overlay className={cn(OVERLAY_BASE, layer === "drawer" ? "z-40" : "z-[70]", placement)} style={style}
      onMouseDown={(event) => { if (event.target === event.currentTarget && topVisibleOverlay() === event.currentTarget) onClose(); }}>
      {children}
    </div>, yanfieldPortal());
}

export interface DialogProps {
  open: boolean; onClose: () => void; title?: React.ReactNode; description?: React.ReactNode; footer?: React.ReactNode; width?: number | string; children: React.ReactNode;
}
const DIALOG_BOX = "yf-dialog-motion @container/dialog w-full rounded-lg border border-line bg-surface shadow-float";

export function Dialog({ open, onClose, title, description, footer, width = 560, children }: DialogProps) {
  const tr = useT();
  const mounted = useMounted();
  const titleId = React.useId();
  if (!mounted) return null;
  return (
    <Overlay open={open} onClose={onClose}>
      <div role="dialog" aria-modal="true" aria-labelledby={title ? titleId : undefined} className={DIALOG_BOX} style={{ maxWidth: typeof width === "number" ? `${width}px` : width }}>
        <div className="flex items-start justify-between gap-3 border-b border-line px-4 py-3 sm:gap-4 sm:px-5 sm:py-4">
          <div className="min-w-0">
            {title ? <h2 id={titleId} className="text-[15px] font-semibold text-ink">{title}</h2> : null}
            {description ? <p className="mt-1 text-[13px] leading-relaxed text-ink-3">{description}</p> : null}
          </div>
          <IconButton label={tr("关闭")} onClick={onClose} size="sm"><X className="size-4" /></IconButton>
        </div>
        <div className="scroll-thin min-w-0 overflow-x-hidden overflow-y-auto px-4 pt-3 pb-5 sm:px-5 sm:pt-4 sm:pb-4" style={{ maxHeight: "min(65dvh, calc(var(--yf-vv-height, 100dvh) - 7rem))" }}>
          {children}
        </div>
        {footer ? <div className="flex items-center justify-end gap-2 border-t border-line px-4 py-2.5 sm:px-5 sm:py-3">{footer}</div> : null}
      </div>
    </Overlay>
  );
}

export interface ConfirmDialogProps {
  open: boolean; title: React.ReactNode; description?: React.ReactNode; confirmText?: string; cancelText?: string;
  danger?: boolean; loading?: boolean; onConfirm: () => void; onClose: () => void;
}
export function ConfirmDialog({ open, title, description, confirmText = "确认", cancelText = "取消", danger, loading, onConfirm, onClose }: ConfirmDialogProps) {
  const tr = useT();
  return (
    <Dialog open={open} onClose={onClose} title={title} width={420}
      footer={<><Button variant="ghost" onClick={onClose}>{tr(cancelText)}</Button><Button variant={danger ? "danger" : "primary"} onClick={onConfirm} loading={loading}>{tr(confirmText)}</Button></>}>
      <div className="text-[13px] leading-relaxed text-ink-2">{description ?? tr("此操作不可撤销，请确认。")}</div>
    </Dialog>
  );
}

export function Sheet({ open, onClose, title, children, width = 420, footer, side = "right", layer = "modal" }: {
  open: boolean; onClose: () => void; title?: React.ReactNode; children: React.ReactNode; width?: number | string;
  footer?: React.ReactNode; side?: "left" | "right"; layer?: "drawer" | "modal";
}) {
  const tr = useT();
  const mounted = useMounted();
  if (!mounted) return null;
  return (
    <Overlay open={open} onClose={onClose} align={side} layer={layer} backKind="sheet">
      <div role="dialog" aria-modal="true" data-yf-drawer-side={side}
        className={cn("yf-drawer-motion flex h-full w-full flex-col bg-surface shadow-float", side === "left" ? "border-r border-line" : "border-l border-line")}
        style={{ maxWidth: typeof width === "number" ? `${width}px` : width }}>
        <div className="flex items-center justify-between gap-4 border-b border-line px-4 py-3">
          <h2 className="text-[14px] font-semibold text-ink">{title}</h2>
          <IconButton label={tr("关闭")} onClick={onClose} size="sm"><X className="size-4" /></IconButton>
        </div>
        <div className="scroll-thin min-w-0 flex-1 overflow-x-hidden overflow-y-auto">{children}</div>
        {footer ? <div className="border-t border-line px-4 py-3">{footer}</div> : null}
      </div>
    </Overlay>
  );
}

export type DropdownItem =
  | { label: React.ReactNode; icon?: React.ReactNode; danger?: boolean; disabled?: boolean; onSelect: () => void; hint?: React.ReactNode }
  | { separator: true };

export function Dropdown({ trigger, items, align = "end", width = 208 }: { trigger: React.ReactNode; items: DropdownItem[]; align?: "start" | "end"; width?: number }) {
  const [open, setOpen] = React.useState(false);
  const anchorRef = React.useRef<HTMLSpanElement>(null);
  const menuRef = React.useRef<HTMLDivElement>(null);
  const { present, ...motion } = useOverlayMotion(open, menuRef);
  const [pos, setPos] = React.useState<{ top: number; left: number; openUp: boolean } | null>(null);

  // 菜单用 portal 渲染：避免被 header/滚动容器 overflow 裁切，也不受父级 z-index 层级影响
  React.useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const anchor = anchorRef.current;
      if (!anchor) return;
      const rect = anchor.getBoundingClientRect();
      const menuHeight = menuRef.current?.offsetHeight ?? 0;
      const leftEdge = align === "end" ? rect.right - width : rect.left;
      const left = Math.min(Math.max(8, leftEdge), Math.max(8, window.innerWidth - width - 8));
      let top = rect.bottom + 6;
      const openUp = menuHeight > 0 && top + menuHeight > window.innerHeight - 8;
      if (openUp) top = Math.max(8, rect.top - menuHeight - 6);
      setPos({ top, left, openUp });
    };
    place();
    const frame = window.requestAnimationFrame(place);
    const onPointerDown = (event: PointerEvent) => {
      if (isInsideComposedPath(event, [menuRef.current, anchorRef.current])) return;
      setOpen(false);
    };
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      setOpen(false);
    };
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onEscape, true);
    return () => {
      document.removeEventListener("keydown", onEscape, true);
      window.cancelAnimationFrame(frame);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [open, align, width]);

  return (
    <span ref={anchorRef} className="inline-flex">
      <span onClick={() => setOpen((value) => !value)} className="inline-flex">{trigger}</span>
      {present ? createPortal(
        <div ref={menuRef} {...motion} data-yf-menu-side={pos?.openUp ? "above" : undefined} role="menu"
          className="yf-menu-motion fixed z-[80] overflow-hidden rounded-lg border border-line bg-surface p-1 shadow-float"
          style={{ top: pos?.top ?? -9999, left: pos?.left ?? -9999, width }}>
          {items.map((item, index) => "separator" in item ? <div key={`sep-${index}`} className="my-1 h-px bg-line" /> : (
            <button key={index} type="button" role="menuitem" disabled={item.disabled}
              onClick={() => { setOpen(false); item.onSelect(); }}
              className={cn("flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[13px] transition-colors duration-150",
                item.danger ? "text-danger hover:bg-danger/10" : "text-ink hover:bg-surface-2", item.disabled && "cursor-not-allowed opacity-50")}>
              {item.icon ? <span className="shrink-0 text-ink-3">{item.icon}</span> : null}
              <span className="flex-1 truncate">{item.label}</span>
              {item.hint ? <span className="text-[11px] text-ink-4">{item.hint}</span> : null}
            </button>
          ))}
        </div>, yanfieldPortal()) : null}
    </span>
  );
}
