/**
 * 土著梗四阶段发酵状态机与出场轨迹的纯函数（无 SQL，可进浏览器包）。
 *
 * 阶段：NULL（入库待埋）→ seeded → calibrated → inverted → recalled。
 * 严禁默认 seeded：只有作者手动标记或记录首次正文埋设后才进入流转。
 */
import type { MemeFermentationStage } from "@/lib/types";

export const MEME_FERMENTATION_STAGES: readonly MemeFermentationStage[] = [
  "seeded",
  "calibrated",
  "inverted",
  "recalled",
];

export interface MemeOccurrence {
  chapterNum: number;
  fermentationStage?: MemeFermentationStage | null;
}

export function fermentationStageIndex(stage: MemeFermentationStage | null | undefined): number {
  return stage ? MEME_FERMENTATION_STAGES.indexOf(stage) : -1;
}

/** 下一阶段；已到 recalled 或未提供当前阶段时返回 null（未埋设时首次推进即 seeded）。 */
export function nextFermentationStage(stage: MemeFermentationStage | null | undefined): MemeFermentationStage | null {
  const index = fermentationStageIndex(stage);
  if (index < 0) return "seeded";
  return MEME_FERMENTATION_STAGES[index + 1] ?? null;
}

/** 是否属于逐级前进（未埋设 null 只能进入 seeded）。仅作 UI 温和提示判定，写接口不据此阻断跳级或回退。 */
export function canAdvanceFermentation(
  from: MemeFermentationStage | null | undefined,
  to: MemeFermentationStage | null | undefined,
): boolean {
  if (!to) return false;
  const fromIndex = fermentationStageIndex(from);
  const toIndex = fermentationStageIndex(to);
  if (toIndex < 0) return false;
  return toIndex === fromIndex + 1;
}

export function countOccurrences(occurrences: readonly MemeOccurrence[]): number {
  return occurrences.length;
}

/** 距上次出场的相隔章数；无出场记录或章号未知时返回 null。 */
export function chaptersSinceLastOccurrence(
  occurrences: readonly MemeOccurrence[],
  currentChapterNum: number,
): number | null {
  const known = occurrences.map((item) => item.chapterNum).filter((num) => Number.isFinite(num) && num > 0);
  if (!known.length || !Number.isFinite(currentChapterNum) || currentChapterNum <= 0) return null;
  const last = Math.max(...known.filter((num) => num <= currentChapterNum));
  if (!Number.isFinite(last)) return null;
  return currentChapterNum - last;
}

/** 阶段未推进的累计出场次数：出场记录里出现过的不同阶段数不超过 1。 */
export function occurrencesWithoutStageAdvance(occurrences: readonly MemeOccurrence[]): number {
  if (!occurrences.length) return 0;
  const stages = new Set(
    occurrences.map((item) => item.fermentationStage ?? null).filter((stage): stage is MemeFermentationStage => Boolean(stage)),
  );
  return stages.size <= 1 ? occurrences.length : 0;
}

/** 相邻 2 章内是否重复出现（章号未知的不计入）。 */
export function hasAdjacentChapterRepeat(occurrences: readonly MemeOccurrence[]): boolean {
  const nums = [...new Set(occurrences.map((item) => item.chapterNum).filter((num) => Number.isFinite(num) && num > 0))]
    .sort((a, b) => a - b);
  for (let i = 1; i < nums.length; i += 1) {
    if (nums[i] - nums[i - 1] <= 1) return true;
  }
  return false;
}
