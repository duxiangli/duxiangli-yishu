/**
 * 梗库只读审阅诊断（纯函数、零写权限）。
 *
 * 只产出诊断条目供只读审阅技能写入报告，绝不修改正文、绝不产出补丁提案。
 * 调用方（内建只读工具）必须在 settings.memes.enabled === true 时才调用，关闭时零检索。
 */
import type { Meme, MemeUsage } from "@/lib/types"
import {
  CALIBRATED_INVERT_GAP_MIN,
  SEEDED_CALIBRATE_GAP_MAX,
  SEEDED_CALIBRATE_GAP_MIN,
  matchesFactionTags,
} from "./agent-context"
import { chaptersSinceLastOccurrence, hasAdjacentChapterRepeat, occurrencesWithoutStageAdvance } from "./fermentation"

export type MemeReviewDiagnosticCode =
  | "faction_overreach"
  | "encyclopedic_gloss"
  | "anachronism_shell_risk"
  | "mechanical_repeat"
  | "callback_opportunity"

export type MemeReviewSeverity = "high" | "medium" | "low"

export interface MemeReviewDiagnostic {
  code: MemeReviewDiagnosticCode
  severity: MemeReviewSeverity
  memeId?: string
  phrase?: string
  /** 命中的正文句子（不含 HTML）。 */
  quote?: string
  detail: string
  suggestion: string
}

export interface MemeReviewDiagnosticInput {
  memes: readonly Meme[]
  occurrencesByMemeId: ReadonlyMap<string, readonly MemeUsage[]>
  /** 当前章纯文本（已去 HTML）。 */
  chapterText: string
  currentChapterNum: number
  /** 本章在场角色/阵营标签。 */
  factionTags: readonly string[]
  /** 作品是否偏严肃/历史语域。 */
  seriousRegister?: boolean
}

const SEVERITY_ORDER: Record<MemeReviewSeverity, number> = { high: 0, medium: 1, low: 2 }

/** 百科全书式下定义：强模式（所谓X是指/即/就是/意为）与弱模式（又称/亦称/俗称/所谓X）。 */
const STRONG_GLOSS = /所谓[^，。！？；\n]{0,24}?(?:是指|指的是|即是|即|就是|意为)/
const WEAK_GLOSS = /(?:又称|亦称|俗称|简称)[^，。！？；\n]{1,20}|所谓[^，。！？；\n]{1,24}/

export function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[。！？!?\n])/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

function sentenceWith(sentences: readonly string[], needle: string): string | undefined {
  if (needle.length < 2) return undefined;
  return sentences.find((sentence) => sentence.includes(needle));
}

function bumpSeverity(severity: MemeReviewSeverity): MemeReviewSeverity {
  return severity === "low" ? "medium" : "high";
}

function glossaryDiagnostics(sentences: readonly string[], memes: readonly Meme[]): MemeReviewDiagnostic[] {
  const out: MemeReviewDiagnostic[] = [];
  for (const sentence of sentences) {
    const strong = STRONG_GLOSS.test(sentence);
    const weak = WEAK_GLOSS.test(sentence);
    if (!strong && !weak) continue;
    const meme = memes.find((item) => item.phrase.length >= 2 && sentence.includes(item.phrase));
    const baseSeverity: MemeReviewSeverity = strong ? "high" : "medium";
    out.push({
      code: "encyclopedic_gloss",
      severity: meme ? bumpSeverity(baseSeverity) : baseSeverity,
      memeId: meme?.id,
      phrase: meme?.phrase,
      quote: sentence.slice(0, 160),
      detail: meme
        ? `正文对「${meme.phrase}」做了生硬下定义，属于百科全书式注释，会破坏叙事沉浸。`
        : "正文出现生硬下定义的注释句式，属于百科全书式注释，会破坏叙事沉浸。",
      suggestion: "删掉定义句，改为用动作、器物或他人反应让读者自己推断含义；确需解释时交给人物对话且带立场。",
    });
  }
  return out;
}

/** 纯函数诊断：越界用词 / 百科注释 / 出戏词皮 / 机械复读 / 回调机会。 */
export function evaluateMemeReviewDiagnostics(input: MemeReviewDiagnosticInput): MemeReviewDiagnostic[] {
  const sentences = splitSentences(input.chapterText);
  const diagnostics: MemeReviewDiagnostic[] = [...glossaryDiagnostics(sentences, input.memes)];
  const seen = new Set<string>();
  const push = (diagnostic: MemeReviewDiagnostic, memeId: string) => {
    const key = `${diagnostic.code}:${memeId}`;
    if (seen.has(key)) return;
    seen.add(key);
    diagnostics.push(diagnostic);
  };

  for (const meme of input.memes) {
    if (!meme.enabled || meme.deletedAt) continue;
    const occurrences = input.occurrencesByMemeId.get(meme.id) ?? [];
    const gap = chaptersSinceLastOccurrence(occurrences, input.currentChapterNum);
    const quote = sentenceWith(sentences, meme.phrase);
    const usedInChapter = Boolean(quote);

    if (usedInChapter && matchesFactionTags(meme.forbiddenFactions, input.factionTags)) {
      push({
        code: "faction_overreach",
        severity: "high",
        memeId: meme.id,
        phrase: meme.phrase,
        quote: quote!.slice(0, 160),
        detail: `「${meme.phrase}」出现在本章，而本章在场阵营命中该词的禁用边界（${(meme.forbiddenFactions ?? []).join("、")}）。`,
        suggestion: "核对该句说话人：若属于禁用阵营，改为换壳表达或把该词移给允许阵营的角色。",
      }, meme.id);
    }

    if (usedInChapter && (meme.vitalityTier === "T3" || meme.vitalityTier === "T4") && meme.shellSwapReady !== true) {
      push({
        code: "anachronism_shell_risk",
        severity: input.seriousRegister ? "high" : "medium",
        memeId: meme.id,
        phrase: meme.phrase,
        quote: quote!.slice(0, 160),
        detail: `「${meme.phrase}」为 ${meme.vitalityTier} 现代词皮且尚未拆壳，直接写入${input.seriousRegister ? "严肃/历史语域" : "本书语域"}有出戏风险。`,
        suggestion: "先做拆壳留核转译：保留反差内核，换成符合时代与阵营语域的土著表达，再写入正文。",
      }, meme.id);
    }

    if (
      usedInChapter &&
      meme.vitalityTier !== "T0" &&
      (occurrencesWithoutStageAdvance(occurrences) >= 3 || hasAdjacentChapterRepeat(occurrences))
    ) {
      push({
        code: "mechanical_repeat",
        severity: "medium",
        memeId: meme.id,
        phrase: meme.phrase,
        quote: quote!.slice(0, 160),
        detail: `「${meme.phrase}」为非 T0 条目且长期无阶段推进或相邻章重复，本章再次使用属于机械复读。`,
        suggestion: "推进发酵阶段（校准/反用/回收）或改用同阵营的其它词条，避免同一词原样复读。",
      }, meme.id);
    }

    if (!usedInChapter) {
      const factionHit = matchesFactionTags(meme.allowedFactions, input.factionTags);
      const seededWindow =
        meme.fermentationStage === "seeded" &&
        gap !== null &&
        gap >= SEEDED_CALIBRATE_GAP_MIN &&
        gap <= SEEDED_CALIBRATE_GAP_MAX;
      const calibratedWindow = meme.fermentationStage === "calibrated" && gap !== null && gap >= CALIBRATED_INVERT_GAP_MIN;
      if (factionHit || seededWindow || calibratedWindow) {
        push({
          code: "callback_opportunity",
          severity: "low",
          memeId: meme.id,
          phrase: meme.phrase,
          detail: factionHit
            ? `「${meme.phrase}」与本章在场阵营高度契合，但本章尚未出现，是自然回调的好时机。`
            : seededWindow
              ? `「${meme.phrase}」已埋设待校准（距上次出场 ${gap} 章），本章可让不同身份角色错位使用完成校准。`
              : `「${meme.phrase}」已校准待跨语境反用（距上次出场 ${gap} 章），本章可换场景复用制造反用。`,
          suggestion: "在人物口吻自然贴合处使用一次即可，宁少勿硬塞；不要为了用梗改写剧情。",
        }, meme.id);
      }
    }
  }

  diagnostics.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
  return diagnostics;
}
