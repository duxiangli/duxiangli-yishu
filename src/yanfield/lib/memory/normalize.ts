/**
 * P4-2 前后端共用纯函数：统一文本归一化与 R8 证据确定性定位/消歧引擎
 * 零 Node.js 依赖，供服务端 extractor/guards 与浏览器端 MemoryDiffReviewCard 共同使用，
 * 保证 content_hash、R8 偏移坐标与编辑器原文高亮 100% 处于同一坐标空间。
 */
import type { MemoryEvidencePosition } from "@/lib/types";

export function normalizeMemoryText(raw: string): string {
  return raw
    .replace(/\r\n?/g, "\n")
    .replace(/[\u200B\u200C\u200D\uFEFF]/g, "")
    .split("\n")
    .map((line) => line.replace(/[ \t\f\v]+/g, " ").trim())
    .join("\n")
    .trim();
}

export interface LocateEvidenceInput {
  quote: string;
  paragraph_index?: number;
  context_before?: string;
}

export interface LocateEvidenceResult {
  found: boolean;
  normalizedQuote: string;
  start?: number;
  end?: number;
  paragraphIndex?: number;
  positions: MemoryEvidencePosition[];
  ambiguous: boolean;
}

/**
 * 计算归一化文本中指定字符下标所属的自然段序号（0-based，按 `\n` 计数）。
 */
function paragraphIndexAt(normalizedBody: string, offset: number): number {
  let para = 0;
  for (let i = 0; i < offset && i < normalizedBody.length; i += 1) {
    if (normalizedBody.charCodeAt(i) === 10) para += 1;
  }
  return para;
}

/**
 * R8 确定性证据定位与多处命中消歧：
 * 1. 对正文与 quote 均执行 normalizeMemoryText；
 * 2. 查找全部精确命中位置 positions[]；
 * 3. 0 处命中 -> found: false（幻觉拒绝）；
 * 4. 1 处命中 -> 确定性返回唯一 start / end；
 * 5. >1 处命中 -> 优先按 paragraph_index 消歧，其次按 context_before 紧邻消歧；
 *    若仍不唯一，取首处为主偏移并标记 ambiguous: true，保留全部 candidateOffsets。
 */
export function locateEvidenceQuote(
  rawBodyText: string,
  evidence: LocateEvidenceInput,
): LocateEvidenceResult {
  const normalizedBody = normalizeMemoryText(rawBodyText);
  const normalizedQuote = normalizeMemoryText(evidence.quote ?? "");

  if (!normalizedBody || !normalizedQuote) {
    return {
      found: false,
      normalizedQuote,
      positions: [],
      ambiguous: false,
    };
  }

  const positions: MemoryEvidencePosition[] = [];
  let cursor = 0;
  while (cursor <= normalizedBody.length - normalizedQuote.length) {
    const idx = normalizedBody.indexOf(normalizedQuote, cursor);
    if (idx < 0) break;
    positions.push({
      start: idx,
      end: idx + normalizedQuote.length,
      paragraphIndex: paragraphIndexAt(normalizedBody, idx),
    });
    cursor = idx + 1;
  }

  if (positions.length === 0) {
    return {
      found: false,
      normalizedQuote,
      positions: [],
      ambiguous: false,
    };
  }

  if (positions.length === 1) {
    const only = positions[0];
    return {
      found: true,
      normalizedQuote,
      start: only.start,
      end: only.end,
      paragraphIndex: only.paragraphIndex,
      positions,
      ambiguous: false,
    };
  }

  // 多处命中：优先按 paragraph_index 消歧
  if (typeof evidence.paragraph_index === "number" && Number.isInteger(evidence.paragraph_index) && evidence.paragraph_index >= 0) {
    const byPara = positions.filter((p) => p.paragraphIndex === evidence.paragraph_index);
    if (byPara.length === 1) {
      const hit = byPara[0];
      return {
        found: true,
        normalizedQuote,
        start: hit.start,
        end: hit.end,
        paragraphIndex: hit.paragraphIndex,
        positions,
        ambiguous: false,
      };
    }
  }

  // 其次按 context_before 紧邻消歧
  const normBefore = normalizeMemoryText(evidence.context_before ?? "");
  if (normBefore) {
    const byBefore = positions.filter((p) => {
      const windowStart = Math.max(0, p.start - normBefore.length - 8);
      const preceding = normalizedBody.slice(windowStart, p.start);
      return preceding.includes(normBefore);
    });
    if (byBefore.length === 1) {
      const hit = byBefore[0];
      return {
        found: true,
        normalizedQuote,
        start: hit.start,
        end: hit.end,
        paragraphIndex: hit.paragraphIndex,
        positions,
        ambiguous: false,
      };
    }
  }

  // 仍存在歧义：取首处为主偏移并标记 ambiguous
  const first = positions[0];
  return {
    found: true,
    normalizedQuote,
    start: first.start,
    end: first.end,
    paragraphIndex: first.paragraphIndex,
    positions,
    ambiguous: true,
  };
}
