import type { EntityKind } from "@/lib/ai/agent/types";

/**
 * 实体类型的色板：一处定义「边框 / 底色 / 文字」三件套，避免各处手抄导致
 * 同类型在两处深浅不一致。未登记的类型走 neutral 默认，保证卡片不会掉样式。
 */

const TONE_CLASSES: Record<string, string> = {
  character: "border-purple-400/20 bg-purple-400/10 text-purple-700 dark:text-purple-300",
  world: "border-emerald-400/20 bg-emerald-400/10 text-emerald-700 dark:text-emerald-300",
  location: "border-sky-400/25 bg-sky-400/10 text-sky-800 dark:text-sky-200",
  foreshadow: "border-amber-400/20 bg-amber-400/10 text-amber-700 dark:text-amber-300",
  chapter: "border-blue-400/20 bg-blue-400/10 text-blue-700 dark:text-blue-300",
};

const NEUTRAL_TONE = "border-indigo-400/20 bg-indigo-400/10 text-indigo-700 dark:text-indigo-300";

export function entityTone(kind: EntityKind): string {
  return TONE_CLASSES[kind as string] ?? NEUTRAL_TONE;
}
