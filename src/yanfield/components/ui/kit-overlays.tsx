"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/ui/cn";
import { isInsideComposedPath } from "@/lib/ui/composed";
import { useYanfieldPanelBounds } from "@/lib/ui/hooks";
import { useOverlayMotion } from "@/lib/ui/overlay-motion";
import { yanfieldPortal } from "@/lib/ui/portal";
import { registerOverlay, type OverlayKind } from "@/lib/mobile/overlay-registry";
import { Button, IconButton } from "./kit-controls";

export function useMounted(): boolean {
  const [ready, setReady] = React.useState(false);
  React.useEffect(() => {
    setReady(true);
  }, []);
  return ready;
}

function topVisibleOverlay(): Element | undefined {
  const candidates = yanfieldPortal().querySelectorAll("[data-yf-overlay]");
  let topNode: Element | undefined;
  let topZ = -1;
  for (const node of candidates) {
    if (node.closest("[inert]") || node.getClientRects().length === 0) continue;
    const zIndex = Number(window.getComputedStyle(node).zIndex);
    if (zIndex >= topZ) {
      topNode = node;
      topZ = zIndex;
    }
  }
  return topNode;
}

// 多个 portal 浮层互为兄弟：只有最前面的可见浮层响应 Escape。
export function useOverlayEscape(elementRef: React.RefObject<HTMLElement | null>, active: boolean, dismiss: () => void) {
  React.useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== "Escape") return;
      const origin = event.composedPath()[0];
      if (origin instanceof Element && origin.closest('[role="menu"], [role="listbox"]')) return;
      if (topVisibleOverlay() !== elementRef.current) return;
      event.preventDefault();
      dismiss();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [elementRef, active, dismiss]);
}

const OVERLAY_SURFACE = "yf-overlay-motion fixed inset-0 flex bg-black/35 backdrop-blur-[2px]";

type OverlayPortalProps = {
  backKind?: OverlayKind;
  layer?: "drawer" | "modal";
  align?: "center" | "left" | "right";
  children: React.ReactNode;
  open: boolean;
  onClose: () => void;
};

function OverlayPortal(props: OverlayPortalProps) {
  const { open, children, onClose, align = "center", layer = "modal", backKind = "dialog" } = props;
  const surfaceRef = React.useRef<HTMLDivElement>(null);
  const { present, ...motion } = useOverlayMotion(open, surfaceRef);
  useOverlayEscape(surfaceRef, open, onClose);
  React.useEffect(() => (open ? registerOverlay(backKind, onClose) : undefined), [open, backKind, onClose]);
  const panelBounds = useYanfieldPanelBounds(open);
  if (!present) return null;
  const frameBounds: React.CSSProperties | undefined = panelBounds
    ? { bottom: "auto", right: "auto", height: panelBounds.height, left: panelBounds.left, top: panelBounds.top, width: panelBounds.width }
    : undefined;
  const alignment = align === "center" ? "justify-center items-center p-4 overflow-y-auto" : align === "left" ? "justify-start overflow-hidden" : "justify-end overflow-hidden";
  const frameStyle = align === "center"
    ? { ...(frameBounds ?? {}), paddingBottom: "calc(1rem + var(--yf-bottom-pad, 0px))", paddingTop: "calc(1rem + var(--yf-safe-top, 0px))" }
    : frameBounds;
  return createPortal(
    <div
      ref={surfaceRef}
      {...motion}
      data-yf-overlay
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && topVisibleOverlay() === event.currentTarget) onClose();
      }}
      className={cn(OVERLAY_SURFACE, layer === "drawer" ? "z-40" : "z-[70]", alignment)}
      style={frameStyle}
    >
      {children}
    </div>,
    yanfieldPortal(),
  );
}

export interface DialogProps {
  description?: React.ReactNode;
  footer?: React.ReactNode;
  title?: React.ReactNode;
  width?: number | string;
  children: React.ReactNode;
  open: boolean;
  onClose: () => void;
}

const DIALOG_SURFACE = "yf-dialog-motion @container/dialog rounded-lg border border-line bg-surface shadow-float w-full";

export function Dialog(props: DialogProps) {
  const { open, onClose, title, description, footer, width = 560, children } = props;
  const mounted = useMounted();
  const tr = useT();
  const titleId = React.useId();
  if (!mounted) return null;
  const maxWidth = typeof width === "number" ? `${width}px` : width;
  const headingId = title ? titleId : undefined;
  return (
    <OverlayPortal open={open} onClose={onClose}>
      <div role="dialog" aria-modal="true" aria-labelledby={headingId} className={DIALOG_SURFACE} style={{ maxWidth }}>
        <div className="gap-3 items-start justify-between border-line border-b py-3 px-4 flex sm:gap-4 sm:py-4 sm:px-5">
          <div className="min-w-0">
            {title ? <h2 id={titleId} className="font-semibold text-ink text-[15px]">{title}</h2> : null}
            {description ? <p className="leading-relaxed mt-1 text-ink-3 text-[13px]">{description}</p> : null}
          </div>
          <IconButton size="sm" onClick={onClose} label={tr("关闭")}><X className="size-4" /></IconButton>
        </div>
        <div className="scroll-thin min-w-0 overflow-y-auto overflow-x-hidden pb-5 pt-3 px-4 sm:pb-4 sm:pt-4 sm:px-5" style={{ maxHeight: "min(65dvh, calc(var(--yf-vv-height, 100dvh) - 7rem))" }}>
          {children}
        </div>
        {footer ? <div className="gap-2 items-center justify-end border-line border-t py-2.5 px-4 flex sm:py-3 sm:px-5">{footer}</div> : null}
      </div>
    </OverlayPortal>
  );
}

export type ConfirmDialogProps = {
  loading?: boolean;
  danger?: boolean;
  description?: React.ReactNode;
  cancelText?: string;
  confirmText?: string;
  title: React.ReactNode;
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
};

export function ConfirmDialog(props: ConfirmDialogProps) {
  const { open, title, description, confirmText = "确认", cancelText = "取消", danger, loading, onConfirm, onClose } = props;
  const tr = useT();
  const bodyText = description ?? tr("此操作不可撤销，请确认。");
  const locked = Boolean(loading);
  const requestClose = () => {
    if (!locked) onClose();
  };
  const requestConfirm = () => {
    if (!locked) onConfirm();
  };
  const actions = (
    <>
      <Button variant="ghost" onClick={requestClose} disabled={locked}>{tr(cancelText)}</Button>
      <Button loading={locked} onClick={requestConfirm} variant={danger ? "danger" : "primary"}>{tr(confirmText)}</Button>
    </>
  );
  return (
    <Dialog width={420} footer={actions} title={title} onClose={requestClose} open={open}>
      <div className="leading-relaxed text-ink-2 text-[13px]">{bodyText}</div>
    </Dialog>
  );
}

type SheetProps = {
  children: React.ReactNode;
  footer?: React.ReactNode;
  layer?: "drawer" | "modal";
  open: boolean;
  onClose: () => void;
  side?: "left" | "right";
  title?: React.ReactNode;
  width?: number | string;
};

export function Sheet(props: SheetProps) {
  const { open, onClose, title, children, width = 420, footer, side = "right", layer = "modal" } = props;
  const mounted = useMounted();
  const tr = useT();
  if (!mounted) return null;
  const maxWidth = typeof width === "number" ? `${width}px` : width;
  const edgeClass = side === "left" ? "border-r border-line" : "border-l border-line";
  return (
    <OverlayPortal open={open} onClose={onClose} align={side} layer={layer} backKind="sheet">
      <div
        role="dialog"
        aria-modal="true"
        data-yf-drawer-side={side}
        className={cn("h-full w-full flex-col bg-surface shadow-float flex yf-drawer-motion", edgeClass)}
        style={{ maxWidth }}
      >
        <div className="items-center justify-between gap-4 border-line border-b py-3 px-4 flex">
          <h2 className="font-semibold text-ink text-[14px]">{title}</h2>
          <IconButton size="sm" onClick={onClose} label={tr("关闭")}><X className="size-4" /></IconButton>
        </div>
        <div className="scroll-thin min-w-0 flex-1 overflow-y-auto overflow-x-hidden">{children}</div>
        {footer ? <div className="border-line border-t py-3 px-4">{footer}</div> : null}
      </div>
    </OverlayPortal>
  );
}

export type DropdownItem =
  | { hint?: React.ReactNode; danger?: boolean; label: React.ReactNode; icon?: React.ReactNode; disabled?: boolean; onSelect: () => void }
  | { separator: true };

interface MenuPlacement {
  top: number;
  left: number;
  openUp: boolean;
}

function measureMenu(anchor: HTMLElement, menu: HTMLElement | null, align: "start" | "end", width: number): MenuPlacement {
  const rect = anchor.getBoundingClientRect();
  const height = menu ? menu.offsetHeight : 0;
  const rawLeft = align === "end" ? rect.right - width : rect.left;
  const leftBound = Math.max(8, window.innerWidth - width - 8);
  const left = Math.min(Math.max(8, rawLeft), leftBound);
  const belowTop = rect.bottom + 6;
  const openUp = height > 0 && belowTop + height > window.innerHeight - 8;
  const top = openUp ? Math.max(8, rect.top - height - 6) : belowTop;
  return { top, left, openUp };
}

type MenuActionItem = Exclude<DropdownItem, { separator: true }>;

function renderDropdownRows(entries: DropdownItem[], close: () => void): React.ReactNode[] {
  const rows: React.ReactNode[] = [];
  entries.forEach((entry, index) => {
    if ("separator" in entry) {
      rows.push(<div key={`sep-${index}`} className="my-1 h-px bg-line" />);
      return;
    }
    rows.push(
      <DropdownRow
        key={index}
        item={entry}
        onPick={() => {
          close();
          entry.onSelect();
        }}
      />,
    );
  });
  return rows;
}

function DropdownRow({ item, onPick }: { item: MenuActionItem; onPick: () => void }) {
  const rowClass = cn(
    "w-full items-center flex gap-2 px-2.5 py-1.5 rounded-md text-left text-[13px] transition-colors duration-150",
    item.danger ? "hover:bg-danger/10 text-danger" : "hover:bg-surface-2 text-ink",
    item.disabled && "opacity-50 cursor-not-allowed",
  );
  return (
    <button type="button" role="menuitem" disabled={item.disabled} onClick={onPick} className={rowClass}>
      {item.icon ? <span className="text-ink-3 shrink-0">{item.icon}</span> : null}
      <span className="truncate flex-1">{item.label}</span>
      {item.hint ? <span className="text-ink-4 text-[11px]">{item.hint}</span> : null}
    </button>
  );
}

export function Dropdown({ trigger, items, align = "end", width = 208 }: { align?: "start" | "end"; width?: number; trigger: React.ReactNode; items: DropdownItem[] }) {
  const [visible, setVisible] = React.useState(false);
  const hostRef = React.useRef<HTMLSpanElement>(null);
  const listRef = React.useRef<HTMLDivElement>(null);
  const { present, ...motion } = useOverlayMotion(visible, listRef);
  const [placement, setPlacement] = React.useState<MenuPlacement | null>(null);

  React.useLayoutEffect(() => {
    if (!visible) return;
    const reposition = () => {
      const host = hostRef.current;
      if (!host) return;
      setPlacement(measureMenu(host, listRef.current, align, width));
    };
    reposition();
    const rafId = window.requestAnimationFrame(reposition);
    const onPointer = (event: PointerEvent) => {
      if (isInsideComposedPath(event, [listRef.current, hostRef.current])) return;
      setVisible(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== "Escape") return;
      event.preventDefault();
      setVisible(false);
    };
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", reposition, true);
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      window.cancelAnimationFrame(rafId);
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", reposition, true);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [visible, align, width]);

  return (
    <span ref={hostRef} className="inline-flex">
      <span onClick={() => setVisible((value) => !value)} className="inline-flex">{trigger}</span>
      {present ? createPortal(
        <div
          ref={listRef}
          {...motion}
          data-yf-menu-side={placement?.openUp ? "above" : undefined}
          role="menu"
          className="fixed z-[80] yf-menu-motion overflow-hidden rounded-lg border border-line bg-surface p-1 shadow-float"
          style={{ top: placement?.top ?? -9999, left: placement?.left ?? -9999, width }}
        >
          {renderDropdownRows(items, () => setVisible(false))}
        </div>,
        yanfieldPortal(),
      ) : null}
    </span>
  );
}
