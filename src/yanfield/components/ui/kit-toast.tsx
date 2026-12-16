"use client";

/**
 * 易书 UI 原语 · Toast：全局单容器提示。
 * ToastProvider 幂等：外层已有 Provider 时直接透传 children，
 * 避免移动壳提出外层后再叠出第二个 fixed 容器。
 */
import * as React from "react";
import { createPortal } from "react-dom";
import { Check, X } from "lucide-react";
import { cn } from "@/lib/ui/cn";
import { yanfieldPortal } from "@/lib/ui/portal";
import { useYanfieldPanelBounds } from "@/lib/ui/hooks";
import { useT } from "@/lib/i18n";

export type ToastTone = "default" | "success" | "error";

export interface ToastInput {
  title: string;
  description?: string;
  tone?: ToastTone;
  duration?: number;
}

interface ToastEntry {
  id: number;
  title: string;
  description?: string;
  tone: ToastTone;
}

interface ToastApi {
  toast: (input: ToastInput) => void;
}

const ToastContext = React.createContext<ToastApi | null>(null);
const MAX_VISIBLE = 4;
const DEFAULT_DURATION = 3200;

export function useToast(): ToastApi {
  const inherited = React.useContext(ToastContext);
  if (!inherited) throw new Error("useToast 只能在 <ToastProvider> 内调用");
  return inherited;
}

/**
 * Toast 上下文挂载点（幂等）。
 * 只调用 useContext；真正的状态与 portal 逻辑放在 ToastProviderInner，
 * 避免条件返回破坏 Hook 规则。
 */
export function ToastProvider({ children }: { children: React.ReactNode }) {
  const inherited = React.useContext(ToastContext);
  if (inherited) return <>{children}</>;
  return <ToastProviderInner>{children}</ToastProviderInner>;
}

const TONE_BORDER: Record<ToastTone, string> = {
  default: "border-line",
  success: "border-success/30",
  error: "border-danger/30",
};

const TONE_ICON_WRAP: Record<ToastTone, string> = {
  default: "bg-surface-2 text-ink-3",
  success: "bg-success/15 text-success",
  error: "bg-danger/15 text-danger",
};

function ToastIcon({ tone }: { tone: ToastTone }) {
  const glyph = tone === "error" ? <X className="size-3" /> : <Check className="size-3" />;
  return <span className={cn("mt-0.5 flex size-4 items-center justify-center rounded-full", TONE_ICON_WRAP[tone])}>{glyph}</span>;
}

function ToastProviderInner({ children }: { children: React.ReactNode }) {
  const tr = useT();
  const [entries, setEntries] = React.useState<ToastEntry[]>([]);
  const bounds = useYanfieldPanelBounds(entries.length > 0);
  const nextId = React.useRef(0);

  const push = React.useCallback((input: ToastInput) => {
    const id = (nextId.current += 1);
    const entry: ToastEntry = {
      id,
      title: input.title,
      description: input.description,
      tone: input.tone ?? "default",
    };
    setEntries((prev) => [...prev.slice(-(MAX_VISIBLE - 1)), entry]);
    window.setTimeout(() => {
      setEntries((prev) => prev.filter((item) => item.id !== id));
    }, input.duration ?? DEFAULT_DURATION);
  }, []);

  const api = React.useMemo<ToastApi>(() => ({ toast: push }), [push]);
  const dismiss = (id: number) => setEntries((prev) => prev.filter((item) => item.id !== id));
  const stackStyle: React.CSSProperties | undefined = bounds
    ? {
        left: bounds.left + bounds.width / 2,
        bottom: Math.max(20, window.innerHeight - bounds.top - bounds.height + 20),
        width: Math.min(420, bounds.width - 24),
      }
    : undefined;

  return (
    <ToastContext.Provider value={api}>
      {children}
      {entries.length > 0
        ? createPortal(
            <div
              role="status"
              className="pointer-events-none fixed bottom-5 left-1/2 z-[75] flex w-[min(92vw,420px)] -translate-x-1/2 flex-col gap-2"
              style={stackStyle}
            >
              {entries.map((entry) => (
                <div
                  key={entry.id}
                  className={cn(
                    "pointer-events-auto rise-in flex items-start gap-2.5 rounded-md border px-3.5 py-2.5 shadow-float backdrop-blur glass",
                    TONE_BORDER[entry.tone],
                  )}
                >
                  <ToastIcon tone={entry.tone} />
                  <div className="min-w-0 flex-1">
                    <p className="text-[13px] font-medium leading-5 text-ink">{entry.title}</p>
                    {entry.description ? (
                      <p className="mt-0.5 text-[12px] leading-relaxed text-ink-3">{entry.description}</p>
                    ) : null}
                  </div>
                  <button
                    type="button"
                    aria-label={tr("关闭提示")}
                    className="mt-0.5 text-ink-4 transition-colors hover:text-ink-2"
                    onClick={() => dismiss(entry.id)}
                  >
                    <X className="size-3.5" />
                  </button>
                </div>
              ))}
            </div>,
            yanfieldPortal(),
          )
        : null}
    </ToastContext.Provider>
  );
}
