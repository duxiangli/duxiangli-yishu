/**
 * 三道防雷筛子与质量校验规则引擎（纯函数、非阻断预警）。
 *
 * 只返回预警码与定位信息，文案由 UI 层用 tr() 渲染，保证中英双语（AGENTS.md §5.4）。
 */
import type { Meme, MemeFermentationStage } from "@/lib/types";
import { hasAdjacentChapterRepeat, occurrencesWithoutStageAdvance, type MemeOccurrence } from "./fermentation";

export type MemeGuardrailCode =
  | "low_literal_transparency"
  | "shell_swap_risk"
  | "wear_out"
  | "chapter_overload";

export interface MemeGuardrailWarning {
  code: MemeGuardrailCode;
  memeId: string;
  /** 单章新词过载时给出章号。 */
  chapterNum?: number;
}

export interface MemeGuardrailInput {
  meme: Pick<
    Meme,
    "id" | "sourceKind" | "vitalityTier" | "audienceLayer" | "literalTransparency" | "shellSwapReady"
  >;
  occurrences?: readonly MemeOccurrence[];
  /** 作品是否偏严肃/历史语域（决定 T3/T4 出戏预警是否标红）。 */
  seriousRegister?: boolean;
  /** 该条目所在章节当前标记为 seeded 的新造词条数量。 */
  seededCountInChapter?: number;
  /** 三振磨损阈值：累计出场次数（默认 3）。 */
  wearThreshold?: number;
  /** 单章 seeded 新词上限（默认 2）。 */
  seededPerChapterLimit?: number;
}

/** 规则一：去出处容错测试——L4 土著梗字面透明度偏低。 */
function checkLiteralTransparency(input: MemeGuardrailInput): MemeGuardrailWarning[] {
  const { meme } = input;
  if (meme.audienceLayer !== "L4") return [];
  if (meme.literalTransparency !== "low") return [];
  return [{ code: "low_literal_transparency", memeId: meme.id }];
}

/** 规则二：换壳迁移测试——严肃语域下的 T3/T4 现代词皮出戏。 */
function checkShellSwap(input: MemeGuardrailInput): MemeGuardrailWarning[] {
  const { meme } = input;
  if (!input.seriousRegister) return [];
  if (meme.vitalityTier !== "T3" && meme.vitalityTier !== "T4") return [];
  if (meme.shellSwapReady === true) return [];
  return [{ code: "shell_swap_risk", memeId: meme.id }];
}

/** 规则三（上）：三振磨损——非 T0 条目在阶段无推进时高频复读。 */
function checkWearOut(input: MemeGuardrailInput): MemeGuardrailWarning[] {
  const { meme } = input;
  if (meme.vitalityTier === "T0") return [];
  const occurrences = input.occurrences ?? [];
  if (!occurrences.length) return [];
  const threshold = Math.max(1, Math.round(input.wearThreshold ?? 3));
  const stalled = occurrencesWithoutStageAdvance(occurrences) >= threshold;
  const adjacent = hasAdjacentChapterRepeat(occurrences);
  return stalled || adjacent ? [{ code: "wear_out", memeId: meme.id }] : [];
}

/** 规则三（下）：单场景新词上限——同章 seeded 超过上限。 */
function checkChapterOverload(input: MemeGuardrailInput): MemeGuardrailWarning[] {
  const limit = Math.max(0, Math.round(input.seededPerChapterLimit ?? 2));
  const count = input.seededCountInChapter ?? 0;
  if (count <= limit) return [];
  return [{ code: "chapter_overload", memeId: input.meme.id }];
}

export function evaluateMemeGuardrails(input: MemeGuardrailInput): MemeGuardrailWarning[] {
  return [
    ...checkLiteralTransparency(input),
    ...checkShellSwap(input),
    ...checkWearOut(input),
    ...checkChapterOverload(input),
  ];
}

export function warningIdSet(warnings: readonly MemeGuardrailWarning[]): Set<string> {
  return new Set(warnings.map((item) => item.memeId));
}

/** 批量评估：occurrencesByMemeId / seededCountByChapter 由仓储层聚合后传入。 */
export function evaluateMemeGuardrailsBatch(input: {
  memes: readonly Meme[];
  occurrencesByMemeId?: ReadonlyMap<string, readonly MemeOccurrence[]>;
  seededCountByMemeId?: ReadonlyMap<string, number>;
  seriousRegister?: boolean;
}): MemeGuardrailWarning[] {
  return input.memes.flatMap((meme) =>
    evaluateMemeGuardrails({
      meme,
      occurrences: input.occurrencesByMemeId?.get(meme.id) ?? [],
      seededCountInChapter: input.seededCountByMemeId?.get(meme.id) ?? 0,
      seriousRegister: input.seriousRegister,
    }),
  );
}

export type { MemeFermentationStage };
