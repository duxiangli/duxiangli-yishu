"use client";

import { Loader2 } from "lucide-react";
import { cn } from "@/lib/ui/cn";
import type { SaveState } from "@/lib/editor/types";
import { useT } from "@/lib/i18n";

/** ISO 时间 → HH:mm（本地时区）；非法输入返回空串 */
export function formatClock(iso: string | null): string {
  if (!iso) return "";
  const moment = new Date(iso);
  if (Number.isNaN(moment.getTime())) return "";
  const hour = String(moment.getHours()).padStart(2, "0");
  const minute = String(moment.getMinutes()).padStart(2, "0");
  return `${hour}:${minute}`;
}

interface SaveIndicatorProps {
  state: SaveState;
  lastSavedAt: string | null;
  className?: string;
  showIdle?: boolean;
}

const INDICATOR_BASE = "whitespace-nowrap inline-flex items-center gap-1.5 text-[11.5px] tabular-nums";

type ToneSpec = {
  fill: string;
  text: string;
  label: string;
  tooltip?: string;
  spinning?: boolean;
};

function buildToneSpec(translate: ReturnType<typeof useT>, state: SaveState, clock: string): ToneSpec | null {
  switch (state) {
    case "saving":
      return { fill: "bg-transparent", text: "text-ink-3", label: translate("保存中…"), spinning: true };
    case "error":
      return {
        fill: "bg-danger",
        text: "text-danger",
        label: translate("保存失败"),
        tooltip: translate("保存失败，修改尚未写入数据库，可点击保存或按 Ctrl/Cmd+S 重试"),
      };
    case "dirty":
      return {
        fill: "bg-gold",
        text: "text-gold",
        label: translate("未保存"),
        tooltip: translate("有未保存的修改，可点击保存或按 Ctrl/Cmd+S"),
      };
    case "saved":
      return {
        fill: "bg-jade",
        text: "text-jade",
        label: clock ? translate("已保存于 {time}", { time: clock }) : translate("已保存"),
      };
    case "idle":
      return clock
        ? { fill: "bg-jade", text: "text-jade", label: translate("已保存于 {time}", { time: clock }) }
        : { fill: "bg-ink-4", text: "text-ink-4", label: translate("未修改") };
    default:
      return null;
  }
}

/** 保存状态指示：只做展示，状态到色调 / 文案的映射由描述符表驱动。 */
export function SaveIndicator({ state, lastSavedAt, className, showIdle = true }: SaveIndicatorProps) {
  const translate = useT();
  const clock = formatClock(lastSavedAt);
  const spec = buildToneSpec(translate, state, clock);
  if (!spec) return null;
  if (!showIdle && state === "idle" && !clock) return null;

  return (
    <span title={spec.tooltip} className={cn(INDICATOR_BASE, spec.text, className)}>
      {spec.spinning ? (
        <Loader2 aria-hidden className="size-3 animate-spin" />
      ) : (
        <span aria-hidden className={cn("rounded-full size-1.5", spec.fill)} />
      )}
      {spec.label}
    </span>
  );
}
