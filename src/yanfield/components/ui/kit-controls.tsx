"use client";

/**
 * UI 原语 · 操作与表单：Button / IconButton / Input / Textarea / Select / Switch / Slider。
 * 设计约束：只使用设计 token 类名（bg-surface / text-ink / border-line / text-accent ...），
 * 不写死颜色；圆角 rounded-md(10px) / rounded-lg(14px)；动效 150–250ms。
 */
import * as React from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, Loader2 } from "lucide-react";
import { cn } from "@/lib/ui/cn";
import { yanfieldPortal } from "@/lib/ui/portal";
import { useOverlayMotion } from "@/lib/ui/overlay-motion";
import { isInsideComposedPath } from "@/lib/ui/composed";
import { useT } from "@/lib/i18n";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "subtle";
export type ButtonSize = "sm" | "md" | "lg" | "icon";

const VARIANT_CLASS: Record<ButtonVariant, string> = {
  primary: "bg-accent text-accent-ink hover:bg-accent-hover shadow-card border border-transparent disabled:bg-accent/50",
  secondary: "bg-surface text-ink border border-line hover:bg-surface-2 hover:border-line-strong shadow-xs",
  ghost: "bg-transparent text-ink-2 hover:bg-surface-2 hover:text-ink border border-transparent",
  danger: "bg-danger/10 text-danger border border-danger/25 hover:bg-danger/15",
  subtle: "bg-surface-2 text-ink-2 hover:bg-surface-3 hover:text-ink border border-transparent",
};
const SIZE_CLASS: Record<ButtonSize, string> = {
  sm: "h-8 px-3 text-[13px] gap-1.5 rounded-sm", md: "h-9 px-4 text-sm gap-2 rounded-md",
  lg: "h-11 px-5 text-[15px] gap-2 rounded-md", icon: "h-9 w-9 rounded-md justify-center",
};
const BTN_BASE = "inline-flex select-none items-center justify-center font-medium transition-all duration-200 outline-none disabled:cursor-not-allowed disabled:opacity-60";

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant; size?: ButtonSize; loading?: boolean; icon?: React.ReactNode; fullWidth?: boolean;
}

export function Button({ variant = "secondary", size = "md", loading = false, icon, fullWidth, className, children, disabled, ...rest }: ButtonProps) {
  const content = loading ? <Loader2 className="size-4 animate-spin" aria-hidden /> : icon;
  return (
    <button {...rest} type="button" disabled={disabled || loading} className={cn(BTN_BASE, VARIANT_CLASS[variant], SIZE_CLASS[size], fullWidth && "w-full", className)}>
      {content}{children}
    </button>
  );
}

export interface IconButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  label: string; active?: boolean; size?: "sm" | "md" | "lg";
}
const ICON_SIZE = { sm: "size-7", md: "size-8", lg: "size-10" } as const;
const ICON_BTN = "inline-flex items-center justify-center rounded-md border border-transparent transition-all duration-200 text-ink-2 hover:bg-surface-2 hover:text-ink";

export function IconButton({ label, active, size = "md", className, children, ...rest }: IconButtonProps) {
  return (
    <button {...rest} type="button" title={label} aria-label={label} aria-pressed={active}
      className={cn(ICON_BTN, ICON_SIZE[size], active && "bg-accent-soft text-accent hover:bg-accent-soft", className)}>
      {children}
    </button>
  );
}

const FIELD_CLASS = "w-full rounded-md border border-line bg-surface text-ink placeholder:text-ink-4 transition-colors duration-200 outline-none focus:border-accent/60 focus:ring-2 focus:ring-accent/10 disabled:opacity-60";

function FieldCaption({ id, label, hint, error }: { id?: string; label?: React.ReactNode; hint?: React.ReactNode; error?: string | null }) {
  if (!label && !hint && !error) return null;
  const tip = error ? <span className="text-[12px] text-danger">{error}</span> : hint ? <span className="text-[12px] text-ink-3">{hint}</span> : null;
  return (
    <div className="mb-1.5 flex items-baseline justify-between gap-3">
      {label ? <label htmlFor={id} className="text-[13px] font-medium text-ink-2">{label}</label> : <span />}
      {tip}
    </div>
  );
}

export interface InputProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "prefix"> {
  label?: React.ReactNode; hint?: React.ReactNode; error?: string | null; prefix?: React.ReactNode;
}

export function Input({ label, hint, error, prefix, className, id, ...rest }: InputProps) {
  const autoId = React.useId();
  const fieldId = id ?? rest.name ?? autoId;
  return (
    <div className="w-full">
      <FieldCaption id={fieldId} label={label} hint={hint} error={error} />
      <div className="relative">
        {prefix ? <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-3">{prefix}</span> : null}
        <input {...rest} id={fieldId} className={cn(FIELD_CLASS, "h-9 px-3 text-sm", prefix && "pl-9", error && "border-danger/60", className)} />
      </div>
    </div>
  );
}

export interface TextareaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {
  label?: React.ReactNode; hint?: React.ReactNode; error?: string | null;
}
export function Textarea({ label, hint, error, className, id, ...rest }: TextareaProps) {
  const autoId = React.useId();
  const fieldId = id ?? rest.name ?? autoId;
  return (
    <div className="w-full">
      <FieldCaption id={fieldId} label={label} hint={hint} error={error} />
      <textarea {...rest} id={fieldId} className={cn(FIELD_CLASS, "min-h-24 resize-y px-3 py-2 text-sm leading-relaxed", error && "border-danger/60", className)} />
    </div>
  );
}

export interface SelectOption { value: string; label: string; disabled?: boolean; }
export interface SelectProps extends React.SelectHTMLAttributes<HTMLSelectElement> {
  label?: React.ReactNode; hint?: React.ReactNode; error?: string | null; options: SelectOption[]; placeholder?: string;
}

interface MenuBox { top: number; left: number; width: number; maxHeight: number; openUp: boolean; }
const ROW_HEIGHT = 32;
const MENU_PADDING = 8;
const OPTION_ROW = "flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[13px] transition-colors";

export function Select({ label, hint, error, options, placeholder, className, id, name, value, onChange, disabled, required, "aria-label": ariaLabel }: SelectProps) {
  const tr = useT();
  const autoId = React.useId();
  const selectId = id ?? name ?? autoId;
  const [open, setOpen] = React.useState(false);
  const [cursor, setCursor] = React.useState(0);
  const anchorRef = React.useRef<HTMLButtonElement>(null);
  const menuRef = React.useRef<HTMLDivElement>(null);
  const { present, ...motion } = useOverlayMotion(open, menuRef);
  const [box, setBox] = React.useState<MenuBox | null>(null);
  const currentValue = String(value ?? "");
  const chosen = options.find((opt) => opt.value === currentValue);
  const shown = chosen?.label ?? placeholder ?? tr("请选择");

  const commit = (nextValue: string) => {
    setOpen(false);
    anchorRef.current?.focus();
    const synthetic = { target: { value: nextValue, name: name ?? "" }, currentTarget: { value: nextValue, name: name ?? "" } } as React.ChangeEvent<HTMLSelectElement>;
    onChange?.(synthetic);
  };

  const measure = React.useCallback(() => {
    const anchor = anchorRef.current;
    if (!anchor) return;
    const rect = anchor.getBoundingClientRect();
    const width = Math.max(rect.width, 168);
    const menuHeight = menuRef.current?.offsetHeight ?? 240;
    const below = window.innerHeight - rect.bottom - 12;
    const above = rect.top - 12;
    const openUp = below < Math.min(menuHeight, 180) && above > below;
    const room = (openUp ? above : below) - MENU_PADDING;
    const rows = Math.max(4, Math.min(9, Math.floor(room / ROW_HEIGHT)));
    const maxHeight = rows * ROW_HEIGHT + MENU_PADDING;
    const top = openUp ? Math.max(8, rect.top - Math.min(menuHeight, maxHeight) - 6) : rect.bottom + 6;
    const left = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - width - 8));
    setBox({ top, left, width, maxHeight, openUp });
  }, []);

  React.useLayoutEffect(() => {
    if (!open) return;
    const hit = options.findIndex((opt) => opt.value === currentValue);
    setCursor(hit >= 0 ? hit : 0);
    measure();
    const frame = window.requestAnimationFrame(measure);
    const outside = (event: PointerEvent) => {
      // shadow DOM 下 event.target 会被重定向到 host，必须用 composedPath 判断
      if (isInsideComposedPath(event, [menuRef.current, anchorRef.current])) return;
      setOpen(false);
    };
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    document.addEventListener("pointerdown", outside);
    const focusTimer = window.setTimeout(() => menuRef.current?.focus(), 0);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(focusTimer);
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
      document.removeEventListener("pointerdown", outside);
    };
  }, [open, options, measure, currentValue]);

  const handleKeys = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setOpen(false); anchorRef.current?.focus(); return; }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setCursor((index) => {
        let next = index;
        for (let guard = 0; guard < options.length; guard += 1) {
          next = (next + step + options.length) % options.length;
          if (!options[next]?.disabled) break;
        }
        return next;
      });
      return;
    }
    if (event.key === "Enter") { event.preventDefault(); const hit = options[cursor]; if (hit && !hit.disabled) commit(hit.value); }
  };

  return (
    <div className="w-full">
      <FieldCaption id={selectId} label={label} hint={hint} error={error} />
      <button ref={anchorRef} id={selectId} type="button" name={name} disabled={disabled} aria-label={ariaLabel}
        aria-haspopup="listbox" aria-expanded={open} aria-required={required || undefined}
        onClick={() => { if (disabled) return; setOpen((prev) => !prev); }}
        onKeyDown={(event) => { if (!disabled && (event.key === "ArrowDown" || event.key === "Enter" || event.key === " ")) { event.preventDefault(); setOpen(true); } }}
        className={cn(FIELD_CLASS, "flex h-9 items-center justify-between gap-2 px-3 text-left text-sm", open && "border-accent/60 ring-2 ring-accent/10", error && "border-danger/60", disabled && "cursor-not-allowed", className)}>
        <span className={cn("min-w-0 flex-1 truncate", !chosen && "text-ink-4")}>{shown}</span>
        <ChevronDown className={cn("size-4 shrink-0 text-ink-3 transition-transform duration-150", open && "rotate-180")} />
      </button>
      {present ? createPortal(
        <div ref={menuRef} {...motion} data-yf-menu-side={box?.openUp ? "above" : undefined} tabIndex={-1} role="listbox" aria-labelledby={selectId} onKeyDown={handleKeys}
          className="yf-menu-motion scroll-thin fixed z-[80] overflow-y-auto rounded-lg border border-line bg-surface p-1 shadow-float outline-none"
          style={{ top: box?.top ?? -9999, left: box?.left ?? -9999, width: box?.width ?? 168, maxHeight: box?.maxHeight ?? 280 }}>
          {placeholder ? (
            <button type="button" role="option" aria-selected={currentValue === ""} onClick={() => commit("")}
              className={cn(OPTION_ROW, "text-ink-3 hover:bg-surface-2", currentValue === "" && "bg-accent-soft text-accent")}>{placeholder}</button>
          ) : null}
          {options.map((opt, index) => {
            const selected = opt.value === currentValue;
            return (
              <button key={opt.value} type="button" role="option" aria-selected={selected} disabled={opt.disabled} onMouseEnter={() => setCursor(index)}
                onClick={() => { if (!opt.disabled) commit(opt.value); }}
                className={cn(OPTION_ROW, selected ? "bg-accent-soft text-accent" : "text-ink hover:bg-surface-2", index === cursor && !selected && "bg-surface-2", opt.disabled && "cursor-not-allowed opacity-40")}>
                <span className="min-w-0 flex-1 truncate">{opt.label}</span>
                {selected ? <Check className="size-3.5 shrink-0" /> : null}
              </button>
            );
          })}
        </div>, yanfieldPortal()) : null}
    </div>
  );
}

export interface SwitchProps {
  checked: boolean; onChange: (checked: boolean) => void; label?: React.ReactNode; hint?: React.ReactNode; disabled?: boolean; "aria-label"?: string;
}
export function Switch({ checked, onChange, label, hint, disabled, "aria-label": ariaLabel }: SwitchProps) {
  return (
    <label className={cn("flex items-start gap-3", disabled ? "cursor-not-allowed opacity-60" : "cursor-pointer")}>
      <button type="button" role="switch" aria-label={ariaLabel} aria-checked={checked} disabled={disabled} onClick={() => onChange(!checked)}
        className={cn("relative mt-0.5 h-5 w-9 shrink-0 rounded-full transition-colors duration-200", checked ? "bg-accent" : "bg-line-strong")}>
        <span className={cn("absolute top-0.5 size-4 rounded-full bg-white shadow-xs transition-all duration-200", checked ? "left-4.5" : "left-0.5")} style={{ left: checked ? 18 : 2 }} />
      </button>
      {(label || hint) ? (
        <span className="min-w-0">
          {label ? <span className="block text-sm text-ink">{label}</span> : null}
          {hint ? <span className="mt-0.5 block text-xs leading-relaxed text-ink-3">{hint}</span> : null}
        </span>
      ) : null}
    </label>
  );
}

export interface SliderProps {
  value: number; min?: number; max?: number; step?: number; onChange: (value: number) => void;
  label?: React.ReactNode; hint?: React.ReactNode; disabled?: boolean;
}
const RANGE_CLASS = "h-1.5 w-full cursor-pointer appearance-none rounded-full bg-line accent-accent [&::-webkit-slider-thumb]:size-4 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-accent [&::-webkit-slider-thumb]:shadow-xs";

export function Slider({ value, min = 0, max = 100, step = 1, onChange, label, hint, disabled }: SliderProps) {
  return (
    <div className="w-full">
      {(label || hint) ? (
        <div className="mb-1.5 flex items-baseline justify-between gap-3">
          <span className="text-[13px] font-medium text-ink-2">{label}</span>
          <span className="text-[12px] tabular-nums text-ink-3">{hint ?? value}</span>
        </div>
      ) : null}
      <input type="range" value={value} min={min} max={max} step={step} disabled={disabled} onChange={(event) => onChange(Number(event.target.value))} className={RANGE_CLASS} />
    </div>
  );
}
