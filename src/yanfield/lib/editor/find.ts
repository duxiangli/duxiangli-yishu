/**
 * 正文查找 / 替换的纯文本匹配工具（不依赖 DOM 与 Tiptap 运行时）。
 *
 * 1. 将 ProseMirror 文档中的文本块摊平成位置片段；位置直接使用文档 position，
 *    文本长度与 JS 字符串 UTF-16 码元一致。
 * 2. 在片段内查找命中，返回可交给 editor.chain().setTextSelection 的区间。
 *
 * 匹配严格限定在单个文本块内：跨块之间可能隔着图片、分隔线等非文本节点，
 * 无法表达为安全区间，因此跨块查询一律忽略。
 */

/** 文本块在文档中的位置区间与纯文本。 */
export type TextSegment = { text: string; to: number; from: number };

/** 一处查询命中。 */
export type FindMatch = {
  segmentIndex: number;
  index: number;
  from: number;
  to: number;
  text: string;
};

/** 只依赖遍历接口的最小文档形状，便于测试注入假实现。 */
export interface TraversableDocument {
  descendants(
    visit: (node: TraversableNode, pos: number) => void | boolean,
  ): void;
}

export interface TraversableNode {
  isTextblock: boolean;
  forEach(
    callback: (node: { text?: string }, offset: number) => void,
  ): void;
}

interface TextPiece {
  offset: number;
  content: string;
}

/**
 * 提取文档内全部非空文本片段。
 * 位置遵循 ProseMirror 语义：块节点起始为 pos，内容从 pos + 1 开始。
 */
export function collectTextSegments(doc: TraversableDocument): TextSegment[] {
  const output: TextSegment[] = [];

  const inspectBlock = (block: TraversableNode, blockPos: number): false | void => {
    if (!block.isTextblock) return;
    const pieces: TextPiece[] = [];
    block.forEach((child, offset) => {
      if (typeof child.text !== "string") return;
      pieces.push({ offset, content: child.text });
    });
    // 同一块内位置紧邻的文本节点合并为一个片段
    let cursor = 0;
    while (cursor < pieces.length) {
      let end = cursor;
      let merged = pieces[cursor].content;
      while (end + 1 < pieces.length) {
        const boundary = pieces[end].offset + pieces[end].content.length;
        if (pieces[end + 1].offset !== boundary) break;
        end += 1;
        merged += pieces[end].content;
      }
      if (merged.length > 0) {
        const from = blockPos + 1 + pieces[cursor].offset;
        output.push({ from, to: from + merged.length, text: merged });
      }
      cursor = end + 1;
    }
    return false;
  };

  doc.descendants(inspectBlock);
  return output;
}

/**
 * 在片段列表中查找 query 的全部命中（区分大小写、互不重叠、按位置递增）。
 * query 为空时返回空数组。
 */
export function findMatches(
  segments: TextSegment[],
  query: string,
): FindMatch[] {
  if (!query) return [];
  const hits: FindMatch[] = [];
  for (let segmentIndex = 0; segmentIndex < segments.length; segmentIndex += 1) {
    const { text, from } = segments[segmentIndex];
    let at = text.indexOf(query);
    while (at >= 0) {
      hits.push({
        segmentIndex,
        index: at,
        from: from + at,
        to: from + at + query.length,
        text: query,
      });
      at = text.indexOf(query, at + query.length);
    }
  }
  return hits;
}

/** 循环推进命中下标；无命中返回 0，越界时回到首处（正向）或末处（反向）。 */
export function stepMatchIndex(
  current: number,
  total: number,
  step: 1 | -1,
): number {
  if (total < 1) return 0;
  if (current < 0 || current >= total) {
    return step > 0 ? 0 : total - 1;
  }
  const moved = current + step;
  if (moved < 0) return total - 1;
  return moved >= total ? 0 : moved;
}

/** 将命中下标限制在 [0, total - 1]；total 为 0 时返回 0。 */
export function clampMatchIndex(index: number, total: number): number {
  if (total < 1) return 0;
  return Math.max(0, Math.min(total - 1, index));
}

/** 全部替换的处理顺序：按文档位置从后往前，避免替换使位置偏移。 */
export function sortMatchesForReplacement(
  matches: readonly FindMatch[],
): FindMatch[] {
  return Array.from(matches).sort((left, right) => right.from - left.from);
}
