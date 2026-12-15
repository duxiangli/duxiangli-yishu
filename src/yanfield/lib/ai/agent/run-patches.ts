/**
 * Agent V2/V3 正文补丁的纯函数装配层：
 *  - 将多条 propose_text_patch 合入整章候选（锚点未命中绝不覆写整段）
 *  - 0 补丁轮次的纯文本兜底（受 prose-purity-gate 与 patchOnly 约束）
 */
import { splitBlocks, rebuildBlockHtml } from "@/lib/diff/blocks";
import { countWords } from "@/lib/ui/cn";
import { proseHtml } from "./schema";
import { editProse, writerPlainText } from "./prose-edit";
import {
  canFallbackFinalTextToChapterProse,
  guardCandidateProseForReview,
} from "./prose-purity-gate";
import type { TextPatchProposal } from "./v2/types";
import type { AgentSkillId } from "./v2/types";
import type { AgentRequest } from "./types";

function normalizeForMatch(value: string): string {
  return value
    .replace(/^\[P\d+\]\s*/i, "")
    .replace(/[\s\u3000“”"‘’'`·—–\-…,.，。！？!?：:；;、（）()【】\[\]]+/g, "");
}

/** 锚点是否真实命中目标段（精确子串或归一化子串），与 patch-merge 的定位口径保持一致。 */
export function anchorHits(target: string, orig: string): boolean {
  if (!orig) return true;
  if (target.includes(orig)) return true;
  const normalized = normalizeForMatch(orig);
  return normalized.length >= 4 && normalizeForMatch(target).includes(normalized);
}

function overlapScore(left: string, right: string): number {
  if (!left || !right) return 0;
  if (left.includes(right) || right.includes(left)) return 1;
  const shorter = left.length <= right.length ? left : right;
  const longer = left.length <= right.length ? right : left;
  if (shorter.length < 4) return 0;
  let hits = 0;
  const total = shorter.length - 1;
  for (let index = 0; index < total; index += 1) {
    if (longer.includes(shorter.slice(index, index + 2))) hits += 1;
  }
  return hits / total;
}

export interface ParagraphPatchOps {
  anchorHit: (blocks: string[], pIdx: number, orig: string) => boolean;
  merge: (paragraph: string, orig: string, replacement: string) => string | null;
}

export interface PatchedChapterResult {
  workingHtml: string | null;
  mergedFlags: boolean[];
}

/**
 * 逐条合入补丁并生成整章候选 HTML。
 * 未命中的块必须原样输出（保留块间空行与块级/内联结构），避免「同文假修订」与格式压平。
 */
export function assemblePatchedChapter(input: {
  sourceHtml: string;
  patches: readonly TextPatchProposal[];
  patchOnly: boolean;
  ops: ParagraphPatchOps;
}): PatchedChapterResult {
  const { sourceHtml, patches, patchOnly, ops } = input;
  const mergedFlags: boolean[] = [];
  const originalBlockList = splitBlocks(sourceHtml);
  const originalBlocks = originalBlockList.map((block) => block.text);
  const blocks = [...originalBlocks];
  const dirty = new Map<number, string>();
  const appended: string[] = [];

  const setBlock = (index: number, nextText: string) => {
    blocks[index] = nextText;
    dirty.set(index, nextText);
  };
  const mergeInto = (index: number, orig: string, repl: string): boolean => {
    const mergedText = ops.merge(blocks[index], orig, repl);
    if (mergedText === null) return false;
    setBlock(index, mergedText);
    mergedFlags.push(true);
    return true;
  };

  let changed = false;
  for (const patch of patches) {
    const orig = patch.anchorQuote.replace(/^\[P\d+\]\s*/i, "").trim();
    const repl = writerPlainText(patch.replacementText)
      .replace(/^\[P\d+\]\s*/i, "")
      .trim();
    // INVARIANT: chat reports / 0-patch runs must never enter revisedText or AgentReview
    if (!repl || !guardCandidateProseForReview(patch.replacementText, repl).ok) {
      mergedFlags.push(false);
      continue;
    }

    if (!orig) {
      if (patchOnly) {
        // patchOnly 必须走显式补丁；空锚点补丁不得落入章末追加分支
        mergedFlags.push(false);
        continue;
      }
      // 空锚点视为追加：只入尾部队列，绝不在循环中改变 blocks 长度，避免后续补丁段号偏移
      appended.push(repl);
      mergedFlags.push(true);
      changed = true;
      continue;
    }

    // 1) 优先按 1-based paragraphIndex 定位（始终以原始段落数校验，杜绝多补丁后的段号偏移）
    const rawIndex = patch.paragraphIndex;
    const pIdx =
      typeof rawIndex === "number" &&
      Number.isInteger(rawIndex) &&
      rawIndex >= 1 &&
      rawIndex <= originalBlocks.length
        ? rawIndex - 1
        : -1;
    if (pIdx >= 0 && ops.anchorHit(blocks, pIdx, orig) && mergeInto(pIdx, orig, repl)) {
      changed = true;
      continue;
    }

    // 2) 精确子串匹配某一段（局部 anchorQuote 严格保留未命中的前后文）
    const exactIdx = blocks.findIndex((text) => text.includes(orig));
    if (exactIdx >= 0 && mergeInto(exactIdx, orig, repl)) {
      changed = true;
      continue;
    }

    // 3) 归一化 + 双字重叠相似度仅用于「猜」候选段；锚点仍须真实命中才能合入
    const normOrig = normalizeForMatch(orig);
    let bestIdx = -1;
    let bestScore = 0;
    for (let index = 0; index < blocks.length; index += 1) {
      const score = overlapScore(normalizeForMatch(blocks[index]), normOrig);
      if (score > bestScore) {
        bestScore = score;
        bestIdx = index;
      }
    }
    if (bestIdx >= 0 && bestScore >= 0.55 && mergeInto(bestIdx, orig, repl)) {
      changed = true;
      continue;
    }
    mergedFlags.push(false);
  }

  if (!changed) return { workingHtml: null, mergedFlags };

  // 只重建被补丁命中的块，其余块原样输出（保留块间空行与块级/内联结构）
  const parts = originalBlockList.map((block, index) => {
    const next = dirty.get(index);
    return next === undefined ? block.html : rebuildBlockHtml(block.html, next);
  });
  for (const extra of appended) parts.push(proseHtml(extra));
  const candidateHtml = parts.join("");
  return {
    workingHtml: candidateHtml !== sourceHtml ? candidateHtml : null,
    mergedFlags,
  };
}

export interface FallbackChapterInput {
  sourceHtml: string;
  sourcePlain: string;
  summary: string;
  selection?: string;
  request: AgentRequest;
  skillId: AgentSkillId;
  readOnlySkill: boolean;
  patchOnly: boolean;
  toolCallCount: number;
  memoryPatchCount: number;
  textPatchCount: number;
}

/** 0 补丁轮次是否允许把助手最终文本转成章节候选；任何不满足门禁的情形返回 null。 */
export function buildFallbackChapterHtml(input: FallbackChapterInput): string | null {
  if (!input.summary.trim()) return null;
  const revised = writerPlainText(input.summary);
  const gate = canFallbackFinalTextToChapterProse({
    patchOnly: input.patchOnly || input.skillId === "chief_editor",
    readOnlySkill: input.readOnlySkill,
    toolCallCount: input.toolCallCount,
    memoryPatchCount: input.memoryPatchCount,
    textPatchCount: input.textPatchCount,
    rawSummary: input.summary,
    plainRevised: revised,
  });
  if (!gate.allowed) return null;

  if (input.request.writingPreset === "continue") {
    return input.sourceHtml + proseHtml(revised);
  }
  if (input.selection && input.selection.trim()) {
    const sel = input.selection.trim();
    try {
      return editProse(input.sourceHtml, [{ original: sel, replacement: revised }]);
    } catch {
      const referenceFrom = input.request.selectionReference?.from;
      const preferredFrom =
        typeof referenceFrom === "number" &&
        input.sourcePlain.slice(referenceFrom, referenceFrom + sel.length) === sel
          ? referenceFrom
          : input.sourcePlain.indexOf(sel);
      if (preferredFrom >= 0) {
        const nextPlain =
          input.sourcePlain.slice(0, preferredFrom) +
          revised +
          input.sourcePlain.slice(preferredFrom + sel.length);
        return proseHtml(nextPlain);
      }
      return null;
    }
  }
  if (
    input.request.writingPreset === "polish" ||
    input.request.writingPreset === "deai" ||
    input.request.writingPreset === "expand" ||
    input.skillId === "character_polish"
  ) {
    const minWords = Math.min(80, Math.floor(countWords(input.sourcePlain) * 0.25));
    if (countWords(revised) >= minWords) return proseHtml(revised);
    return null;
  }
  if (input.skillId === "scene_writer" && countWords(revised) >= 60) {
    return input.sourceHtml + proseHtml(revised);
  }
  return null;
}
