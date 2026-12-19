"use client";

import * as React from "react";
import { Check, ChevronDown, Loader2 } from "lucide-react";
import { createPortal } from "react-dom";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/ui/cn";
import { isInsideComposedPath } from "@/lib/ui/composed";
import { useOverlayMotion } from "@/lib/ui/overlay-motion";
import { yanfieldPortal } from "@/lib/ui/portal";

export type ButtonVariant = "secondary" | "primary" | "subtle" | "ghost" | "danger";
export type ButtonSize = "md" | "sm" | "icon" | "lg";

const BUTTON_BASE = "inline-flex select-none items-center justify-center font-medium transition-all duration-200 outline-none disabled:cursor-not-allowed disabled:opacity-60";

const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  primary: "shadow-card border border-transparent bg-accent text-accent-ink hover:bg-accent-hover disabled:bg-accent/50",
  secondary: "shadow-xs border border-line bg-surface text-ink hover:border-line-strong hover:bg-surface-2",
  ghost: "border border-transparent bg-transparent text-ink-2 hover:bg-surface-2 hover:text-ink",
  danger: "border border-danger/25 bg-danger/10 text-danger hover:bg-danger/15",
  subtle: "border border-transparent bg-surface-2 text-ink-2 hover:bg-surface-3 hover:text-ink",
};

const BUTTON_SIZES: Record<ButtonSize, string> = {
  sm: "gap-1.5 rounded-sm px-3 text-[13px] h-8",
  md: "gap-2 rounded-md px-4 text-sm h-9",
  lg: "gap-2 rounded-md px-5 text-[15px] h-11",
  icon: "rounded-md justify-center h-9 w-9",
};

export type ButtonProps = React.ButtonHTMLAttributes<HTMLButtonElement> & {
  fullWidth?: boolean;
  icon?: React.ReactNode;
  loading?: boolean;
  size?: ButtonSize;
  variant?: ButtonVariant;
};

export function Button({
  variant = "secondary",
  size = "md",
  loading = false,
  icon,
  fullWidth,
  className,
  children,
  disabled,
  type = "button",
  ...rest
}: ButtonProps) {
  const glyph = loading ? <Loader2 className="animate-spin size-4" aria-hidden /> : icon;
  const inert = disabled || loading;
  return (
    <button
      {...rest}
      disabled={inert}
      className={cn(BUTTON_BASE, BUTTON_VARIANTS[variant], BUTTON_SIZES[size], fullWidth && "w-full", className)}
      type={type}
    >
      {glyph}
      {children}
    </button>
  );
}

export type IconButtonProps = React.ButtonHTMLAttributes<HTMLButtonElement> & {
  label: string;
  active?: boolean;
  size?: "sm" | "md" | "lg";
};

const ICON_SIZES = { sm: "size-7", md: "size-8", lg: "size-10" } as const;
const ICON_BUTTON_BASE = "inline-flex items-center justify-center rounded-md border border-transparent transition-all duration-200 text-ink-2 hover:bg-surface-2 hover:text-ink";

export function IconButton({ label, active, size = "md", className, children, type = "button", ...rest }: IconButtonProps) {
  return (
    <button
      {...rest}
      title={label}
      aria-label={label}
      aria-pressed={active}
      className={cn(ICON_BUTTON_BASE, ICON_SIZES[size], active && "bg-accent-soft text-accent hover:bg-accent-soft", className)}
      type={type}
    >
      {children}
    </button>
  );
}

const FIELD_BASE = "bg-surface text-ink transition-colors duration-200 placeholder:text-ink-4 outline-none focus:border-accent/60 focus:ring-2 focus:ring-accent/10 disabled:opacity-60 w-full rounded-md border border-line";

function useFieldId(id: string | undefined, name: string | undefined): string {
  const generated = React.useId();
  return id ?? name ?? generated;
}

function FieldMeta(props: { error?: string | null; hint?: React.ReactNode; label?: React.ReactNode; id?: string }) {
  const { id, label, hint, error } = props;
  if (!label && !hint && !error) return null;
  const message = error ? error : hint;
  return (
    <div className="gap-3 items-baseline justify-between mb-1.5 flex">
      {label ? <label htmlFor={id} className="text-[13px] text-ink-2 font-medium">{label}</label> : <span />}
      {message ? <span className={cn("text-[12px]", error ? "text-danger" : "text-ink-3")}>{message}</span> : null}
    </div>
  );
}

export type InputProps = Omit<React.InputHTMLAttributes<HTMLInputElement>, "prefix"> & {
  prefix?: React.ReactNode;
  error?: string | null;
  hint?: React.ReactNode;
  label?: React.ReactNode;
};

export function Input({ label, hint, error, prefix, className, id, ...rest }: InputProps) {
  const fieldId = useFieldId(id, rest.name);
  return (
    <div className="w-full">
      <FieldMeta id={fieldId} label={label} hint={hint} error={error} />
      <div className="relative">
        {prefix ? (
          <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-3">{prefix}</span>
        ) : null}
        <input
          id={fieldId}
          {...rest}
          className={cn(FIELD_BASE, "h-9 px-3 text-sm", prefix && "pl-9", error && "border-danger/60", className)}
        />
      </div>
    </div>
  );
}

export type TextareaProps = React.TextareaHTMLAttributes<HTMLTextAreaElement> & {
  error?: string | null;
  hint?: React.ReactNode;
  label?: React.ReactNode;
};

export function Textarea({ label, hint, error, className, id, ...rest }: TextareaProps) {
  const fieldId = useFieldId(id, rest.name);
  return (
    <div className="w-full">
      <FieldMeta id={fieldId} label={label} hint={hint} error={error} />
      <textarea
        id={fieldId}
        {...rest}
        className={cn(FIELD_BASE, "min-h-24 resize-y px-3 py-2 text-sm leading-relaxed", error && "border-danger/60", className)}
      />
    </div>
  );
}

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export type SelectProps = React.SelectHTMLAttributes<HTMLSelectElement> & {
  options: SelectOption[];
  placeholder?: string;
  error?: string | null;
  hint?: React.ReactNode;
  label?: React.ReactNode;
};

interface MenuPosition {
  top: number;
  left: number;
  width: number;
  maxHeight: number;
  openUp: boolean;
}

const MENU_ROW_HEIGHT = 32;
const MENU_CHROME = 8;
const OPTION_ROW_BASE = "flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[13px] transition-colors";

function stepOption(options: SelectOption[], start: number, direction: 1 | -1): number {
  if (options.length === 0) return start;
  let index = start;
  for (let tries = 0; tries < options.length; tries += 1) {
    index = (index + direction + options.length) % options.length;
    if (!options[index]?.disabled) break;
  }
  return index;
}

export function Select(props: SelectProps) {
  const {
    "aria-label": ariaLabel, className, disabled, error, hint, id, label, name, onChange, options, placeholder, required, value,
  } = props;
  const tr = useT();
  const selectId = useFieldId(id, name);
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const popupRef = React.useRef<HTMLDivElement>(null);
  const [cursor, setCursor] = React.useState(0);
  const [expanded, setExpanded] = React.useState(false);
  const { present, ...motion } = useOverlayMotion(expanded, popupRef);
  const [box, setBox] = React.useState<MenuPosition | null>(null);
  const current = String(value ?? "");
  const activeOption = options.find((option) => option.value === current);
  const display = activeOption?.label ?? placeholder ?? tr("请选择");

  const commitValue = (next: string) => {
    setExpanded(false);
    triggerRef.current?.focus();
    const payload = { target: { name: name ?? "", value: next }, currentTarget: { name: name ?? "", value: next } };
    onChange?.(payload as unknown as React.ChangeEvent<HTMLSelectElement>);
  };

  const measure = React.useCallback(() => {
    const anchor = triggerRef.current;
    if (!anchor) return;
    const anchorRect = anchor.getBoundingClientRect();
    const menuWidth = Math.max(168, anchorRect.width);
    const measured = popupRef.current ? popupRef.current.offsetHeight : 240;
    const belowSpace = window.innerHeight - anchorRect.bottom - 12;
    const aboveSpace = anchorRect.top - 12;
    const openUp = belowSpace < Math.min(180, measured) && aboveSpace > belowSpace;
    const usable = (openUp ? aboveSpace : belowSpace) - MENU_CHROME;
    const visibleRows = Math.min(9, Math.max(4, Math.floor(usable / MENU_ROW_HEIGHT)));
    const maxHeight = visibleRows * MENU_ROW_HEIGHT + MENU_CHROME;
    const top = openUp ? Math.max(8, anchorRect.top - Math.min(measured, maxHeight) - 6) : anchorRect.bottom + 6;
    const left = Math.min(Math.max(8, anchorRect.left), Math.max(8, window.innerWidth - menuWidth - 8));
    setBox({ openUp, maxHeight, left, top, width: menuWidth });
  }, []);

  React.useLayoutEffect(() => {
    if (!expanded) return;
    const selectedIndex = options.findIndex((option) => option.value === current);
    setCursor(selectedIndex >= 0 ? selectedIndex : 0);
    measure();
    const frame = window.requestAnimationFrame(measure);
    const onPointerDown = (event: PointerEvent) => {
      // Shadow DOM 下 event.target 会被重定向到宿主，需用 composedPath 判断内外。
      if (isInsideComposedPath(event, [popupRef.current, triggerRef.current])) return;
      setExpanded(false);
    };
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    document.addEventListener("pointerdown", onPointerDown);
    const focusTimer = window.setTimeout(() => popupRef.current?.focus(), 0);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(focusTimer);
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [expanded, options, measure, current]);

  const onMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const key = event.key;
    if (key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setExpanded(false);
      triggerRef.current?.focus();
      return;
    }
    if (key === "ArrowDown" || key === "ArrowUp") {
      event.preventDefault();
      const direction = key === "ArrowDown" ? 1 : -1;
      setCursor((index) => stepOption(options, index, direction));
      return;
    }
    if (key === "Enter") {
      event.preventDefault();
      const targetOption = options[cursor];
      if (targetOption && !targetOption.disabled) commitValue(targetOption.value);
    }
  };

  const toggleMenu = () => {
    if (disabled) return;
    setExpanded((prev) => !prev);
  };

  const onTriggerKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    const openers = ["ArrowDown", "Enter", " "];
    if (disabled || !openers.includes(event.key)) return;
    event.preventDefault();
    setExpanded(true);
  };

  return (
    <div className="w-full">
      <FieldMeta id={selectId} label={label} hint={hint} error={error} />
      <button
        ref={triggerRef}
        id={selectId}
        name={name}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-required={required || undefined}
        aria-expanded={expanded}
        aria-haspopup="listbox"
        onClick={toggleMenu}
        onKeyDown={onTriggerKeyDown}
        className={cn(
          FIELD_BASE,
          "h-9 items-center justify-between gap-2 px-3 text-left text-sm flex",
          expanded && "border-accent/60 ring-2 ring-accent/10",
          error && "border-danger/60",
          disabled && "cursor-not-allowed",
          className,
        )}
        type="button"
      >
        <span className={cn("min-w-0 flex-1 truncate", !activeOption && "text-ink-4")}>{display}</span>
        <ChevronDown className={cn("size-4 shrink-0 text-ink-3 transition-transform duration-150", expanded && "rotate-180")} />
      </button>
      {present ? createPortal(
        <div
          ref={popupRef}
          {...motion}
          tabIndex={-1}
          role="listbox"
          aria-labelledby={selectId}
          data-yf-menu-side={box?.openUp ? "above" : undefined}
          onKeyDown={onMenuKeyDown}
          className="scroll-thin fixed z-[80] overflow-y-auto rounded-lg border border-line bg-surface p-1 shadow-float outline-none yf-menu-motion"
          style={{ maxHeight: box?.maxHeight ?? 280, left: box?.left ?? -9999, top: box?.top ?? -9999, width: box?.width ?? 168 }}
        >
          {placeholder ? (
            <button
              type="button"
              role="option"
              aria-selected={current === ""}
              onClick={() => commitValue("")}
              className={cn(OPTION_ROW_BASE, "text-ink-3 hover:bg-surface-2", current === "" && "bg-accent-soft text-accent")}
            >
              {placeholder}
            </button>
          ) : null}
          {options.map((option, index) => {
            const isSelected = option.value === current;
            const rowClass = cn(
              OPTION_ROW_BASE,
              "text-ink hover:bg-surface-2",
              isSelected && "bg-accent-soft text-accent",
              index === cursor && !isSelected && "bg-surface-2",
              option.disabled && "cursor-not-allowed opacity-40",
            );
            return (
              <button
                key={option.value}
                type="button"
                onClick={() => {
                  if (!option.disabled) commitValue(option.value);
                }}
                onMouseEnter={() => setCursor(index)}
                disabled={option.disabled}
                role="option"
                aria-selected={isSelected}
                className={rowClass}
              >
                <span className="min-w-0 flex-1 truncate">{option.label}</span>
                {isSelected && <Check className="size-3.5 shrink-0" />}
              </button>
            );
          })}
        </div>,
        yanfieldPortal(),
      ) : null}
    </div>
  );
}

export type SwitchProps = {
  "aria-label"?: string;
  disabled?: boolean;
  hint?: React.ReactNode;
  label?: React.ReactNode;
  onChange: (checked: boolean) => void;
  checked: boolean;
};

export function Switch({ checked, onChange, label, hint, disabled, "aria-label": ariaLabel }: SwitchProps) {
  const hasCopy = label !== undefined || hint !== undefined;
  const track = cn("transition-colors duration-200 rounded-full shrink-0 w-9 h-5 mt-0.5 relative", checked ? "bg-accent" : "bg-line-strong");
  const thumb = cn("transition-all duration-200 rounded-full bg-white shadow-xs size-4 absolute top-0.5", checked ? "left-4.5" : "left-0.5");
  const copy = (
    <span className="min-w-0">
      {label ? <span className="text-ink text-sm block">{label}</span> : null}
      {hint ? <span className="block text-xs leading-relaxed text-ink-3 mt-0.5">{hint}</span> : null}
    </span>
  );
  return (
    <label className={cn("items-start gap-3 flex", disabled ? "opacity-60 cursor-not-allowed" : "cursor-pointer")}>
      <button
        role="switch"
        type="button"
        onClick={() => onChange(!checked)}
        disabled={disabled}
        aria-checked={checked}
        aria-label={ariaLabel}
        className={track}
      >
        <span className={thumb} style={{ left: checked ? 18 : 2 }} />
      </button>
      {hasCopy ? copy : null}
    </label>
  );
}

export type SliderProps = {
  disabled?: boolean;
  label?: React.ReactNode;
  hint?: React.ReactNode;
  step?: number;
  max?: number;
  min?: number;
  value: number;
  onChange: (value: number) => void;
};

const RANGE_BASE = "accent-accent w-full cursor-pointer appearance-none bg-line rounded-full h-1.5 [&::-webkit-slider-thumb]:shadow-xs [&::-webkit-slider-thumb]:bg-accent [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:size-4";

export function Slider({ value, min = 0, max = 100, step = 1, onChange, label, hint, disabled }: SliderProps) {
  const showHeader = Boolean(label || hint);
  return (
    <div className="w-full">
      {showHeader ? (
        <div className="items-baseline justify-between gap-3 mb-1.5 flex">
          <span className="font-medium text-[13px] text-ink-2">{label}</span>
          <span className="tabular-nums text-[12px] text-ink-3">{hint ?? value}</span>
        </div>
      ) : null}
      <input
        type="range"
        value={value}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        onChange={(event) => onChange(Number(event.target.value))}
        className={RANGE_BASE}
      />
    </div>
  );
}
