/**
 * 块级正文差异：AI 对正文的改写不会直接覆盖原文，而是被拆解为「以顶层块为单位」的
 * 增、删、改清单，交由作者逐块裁决；未获接受的块保持手写原文原样不动。
 *
 * 一个块对应正文中的一个顶层节点（常见为 <p>，也覆盖 <h1>、<blockquote>、<ul> 等）。
 */

export interface Block {
  id: string;
  html: string;
  text: string;
}

export type DiffLineType = "same" | "add" | "del";

export interface InlineDiff {
  type: DiffLineType;
  text: string;
}

export interface BlockChange {
  id: string;
  type: "added" | "removed" | "changed";
  /** 变更前的块 HTML（removed / changed） */
  before?: string;
  /** 变更后的块 HTML（added / changed） */
  after?: string;
  /** 变更前的纯文本 */
  beforeText?: string;
  /** 变更后的纯文本 */
  afterText?: string;
  /** 块内逐字差异（仅 changed 提供） */
  inline?: InlineDiff[];
  /** 该变更挂在哪个块之后（null 表示正文最前）；对 added / changed 有意义 */
  anchorId: string | null;
}

export interface BlockDiff {
  items: BlockChange[];
  added: number;
  removed: number;
  changed: number;
}

export interface ApplyBlockDiffManualOptions {
  /** 对未改动段落的手动改写：键为原始块 id；字符串表示替换后的纯文本，null 表示整段删除 */
  manualBlockOverrides?: Readonly<Record<string, string | null>>;
  /** 在指定块之后手动追加段落：键为原始块 id；值为新增段落的纯文本列表 */
  manualInsertAfter?: Readonly<Record<string, readonly string[]>>;
}

/* ------------------------------ 基础工具 ------------------------------ */

const VOID_ELEMENTS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img",
  "input", "link", "meta", "param", "source", "track", "wbr",
]);

const TOP_LEVEL_TOKEN =
  /<!--[\s\S]*?-->|<(\/?)([a-z][\w:-]*)(?=[\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi;

const ENTITY_REPLACEMENTS: ReadonlyArray<readonly [RegExp, string]> = [
  [/&nbsp;/g, " "],
  [/&lt;/g, "<"],
  [/&gt;/g, ">"],
  [/&quot;/g, '"'],
  [/&#39;/g, "'"],
  [/&amp;/g, "&"],
];

/** 将一段块 HTML 压平成供比较用的纯文本（保留换行语义、解码常见实体）。 */
function htmlToPlainText(html: string): string {
  let text = html.replace(
    /<br\s*\/?>|<\/(?:p|li|h[1-6]|pre)>\s*(?=<(?:li|p|h[1-6]|pre)\b)/gi,
    "\n",
  );
  text = text.replace(/<[^>]+>/g, "");
  for (const [pattern, replacement] of ENTITY_REPLACEMENTS) {
    text = text.replace(pattern, replacement);
  }
  return text;
}

/** 短散列：djb2 变体，取 base36 前 6 位，用作块 id 后缀。 */
function shortDigest(text: string): string {
  let accumulator = 5381;
  for (let index = 0; index < text.length; index += 1) {
    accumulator = (accumulator * 33 + text.charCodeAt(index)) | 0;
  }
  return Math.abs(accumulator).toString(36).slice(0, 6);
}

function buildBlock(blocks: Block[], raw: string): void {
  if (!raw.trim()) return;
  const text = htmlToPlainText(raw);
  blocks.push({
    id: `b${blocks.length}_${shortDigest(text.trim())}`,
    html: raw,
    text,
  });
}

/* ------------------------------ 块拆分 ------------------------------ */

/**
 * 按顶层标签边界把编辑器 HTML 拆成块；嵌套结构与块间空白原样保留在所属块的 html 中。
 */
export function splitBlocks(html: string): Block[] {
  const source = (html ?? "").trim();
  if (!source) return [];
  const blocks: Block[] = [];
  const openStack: string[] = [];
  let cursor = 0;

  for (const token of source.matchAll(TOP_LEVEL_TOKEN)) {
    const tokenStart = token.index ?? 0;
    if (openStack.length === 0 && source.slice(cursor, tokenStart).trim()) {
      buildBlock(blocks, source.slice(cursor, tokenStart));
      cursor = tokenStart;
    }

    const [, slash, rawName] = token;
    if (rawName) {
      const name = rawName.toLowerCase();
      if (slash) {
        const depth = openStack.lastIndexOf(name);
        if (depth >= 0) openStack.length = depth;
      } else if (!VOID_ELEMENTS.has(name) && !token[0].endsWith("/>")) {
        openStack.push(name);
      }
    }

    if (openStack.length === 0) {
      const tokenEnd = tokenStart + token[0].length;
      buildBlock(blocks, source.slice(cursor, tokenEnd));
      cursor = tokenEnd;
    }
  }
  buildBlock(blocks, source.slice(cursor));
  return blocks;
}

/* ------------------------------ 单块重建 ------------------------------ */

/** 提取原块首尾空白，并剥离 nextText 自带的对应空白。 */
function normalizeTextPadding(
  originalHtml: string,
  nextText: string,
): { leading: string; trailing: string; body: string } {
  const leading = originalHtml.match(/^\s*/)?.[0] ?? "";
  const trailing = originalHtml.match(/\s*$/)?.[0] ?? "";
  let body = nextText;
  if (leading && body.startsWith(leading)) body = body.slice(leading.length);
  else body = body.replace(/^[\r\n\t ]+/, "");
  if (trailing && body.endsWith(trailing)) body = body.slice(0, body.length - trailing.length);
  else body = body.replace(/[\r\n\t ]+$/, "");
  return { leading, trailing, body };
}

function escapeBareText(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * 在保留原块外壳标签、属性与块间空白的前提下重建单个块：
 * - 原块是单一标签包裹的纯文本时，只替换内部文本；
 * - 原块含嵌套标签或本就不是标签包裹时，保守降级为纯段落，避免破坏结构。
 */
export function rebuildBlockHtml(originalHtml: string, nextText: string): string {
  const { leading, trailing, body } = normalizeTextPadding(originalHtml, nextText);
  const encoded = escapeBareText(body);
  const fallback = `${leading}<p>${encoded}</p>${trailing}`;
  const wrapped = originalHtml.match(
    /^(\s*<([a-z][\w:-]*)((?:[^"'<>]|"[^"]*"|'[^']*')*)>)([\s\S]*)(<\/\2\s*>\s*)$/i,
  );
  if (!wrapped) return fallback;
  const innerHtml = wrapped[4];
  if (/<[a-z][\w:-]*[\s/>]/i.test(innerHtml)) return fallback;
  return `${wrapped[1]}${encoded}${wrapped[5]}`;
}

/* ------------------------------ 逐字差异 ------------------------------ */

/**
 * 逐字 / 逐词差异：先裁掉公共前后缀，再对中间段做 LCS；
 * 中间段过大时退化为「整段删除 + 整段新增」。
 */
export function diffInline(before: string, after: string): InlineDiff[] {
  if (before === after) return before ? [{ type: "same", text: before }] : [];

  const leftChars = Array.from(before);
  const rightChars = Array.from(after);
  const leftLen = leftChars.length;
  const rightLen = rightChars.length;

  let head = 0;
  while (head < leftLen && head < rightLen && leftChars[head] === rightChars[head]) head += 1;
  let tail = 0;
  while (
    tail < leftLen - head &&
    tail < rightLen - head &&
    leftChars[leftLen - 1 - tail] === rightChars[rightLen - 1 - tail]
  ) {
    tail += 1;
  }

  const leftMid = leftChars.slice(head, leftLen - tail);
  const rightMid = rightChars.slice(head, rightLen - tail);
  const runs: InlineDiff[] = [];
  const emitRun = (type: DiffLineType, text: string): void => {
    if (!text) return;
    const previous = runs[runs.length - 1];
    if (previous && previous.type === type) previous.text += text;
    else runs.push({ type, text });
  };

  emitRun("same", leftChars.slice(0, head).join(""));
  const tailText = leftChars.slice(leftLen - tail).join("");

  if (leftMid.length === 0) {
    emitRun("add", rightMid.join(""));
  } else if (rightMid.length === 0) {
    emitRun("del", leftMid.join(""));
  } else if (leftMid.length * rightMid.length > 60_000) {
    emitRun("del", leftMid.join(""));
    emitRun("add", rightMid.join(""));
  } else {
    const rows = leftMid.length;
    const cols = rightMid.length;
    const table: Uint16Array[] = Array.from({ length: rows + 1 }, () => new Uint16Array(cols + 1));
    for (let row = rows - 1; row >= 0; row -= 1) {
      for (let col = cols - 1; col >= 0; col -= 1) {
        table[row][col] = leftMid[row] === rightMid[col]
          ? table[row + 1][col + 1] + 1
          : Math.max(table[row + 1][col], table[row][col + 1]);
      }
    }
    let row = 0;
    let col = 0;
    while (row < rows && col < cols) {
      if (leftMid[row] === rightMid[col]) {
        emitRun("same", leftMid[row]);
        row += 1;
        col += 1;
      } else if (table[row + 1][col] >= table[row][col + 1]) {
        emitRun("del", leftMid[row]);
        row += 1;
      } else {
        emitRun("add", rightMid[col]);
        col += 1;
      }
    }
    while (row < rows) emitRun("del", leftMid[row++]);
    while (col < cols) emitRun("add", rightMid[col++]);
  }
  emitRun("same", tailText);
  return runs;
}

/* ------------------------------ 块对齐 ------------------------------ */

interface BlockAnchor {
  i: number;
  j: number;
}

function sameBlockText(left: Block, right: Block): boolean {
  return left.text === right.text && (left.text !== "" || left.html === right.html);
}

/**
 * 中段对齐：优先 Myers O((N+M)·D) 短编辑脚本（D ≤ 256 覆盖常见章节改写）；
 * 超限时在 O(N·M) 规模可控的范围内退回动态规划；再大则放弃中段匹配。
 */
function alignMiddle(
  left: Block[],
  right: Block[],
  offsetI: number,
  offsetJ: number,
  countI: number,
  countJ: number,
): BlockAnchor[] {
  if (countI <= 0 || countJ <= 0) return [];
  const editLimit = Math.min(countI + countJ, 256);
  const origin = editLimit + 1;
  const frontier = new Int32Array(editLimit * 2 + 3);
  const snapshots: Int32Array[] = [];
  let foundD = -1;

  for (let d = 0; d <= editLimit && foundD < 0; d += 1) {
    for (let diagonal = -d; diagonal <= d; diagonal += 2) {
      let x: number;
      if (d === 0) {
        x = 0;
      } else {
        const fromAbove = diagonal === -d || (
          diagonal !== d &&
          frontier[origin + diagonal - 1] < frontier[origin + diagonal + 1]
        );
        x = fromAbove ? frontier[origin + diagonal + 1] : frontier[origin + diagonal - 1] + 1;
      }
      let y = x - diagonal;
      while (
        x < countI &&
        y < countJ &&
        sameBlockText(left[offsetI + x], right[offsetJ + y])
      ) {
        x += 1;
        y += 1;
      }
      frontier[origin + diagonal] = x;
      if (x >= countI && y >= countJ) {
        foundD = d;
        break;
      }
    }
    snapshots.push(frontier.slice());
  }

  if (foundD >= 0) {
    const reversed: BlockAnchor[] = [];
    let x = countI;
    let y = countJ;
    for (let step = foundD; step > 0; step -= 1) {
      const previous = snapshots[step - 1];
      const diagonal = x - y;
      const fromAbove = diagonal === -step || (
        diagonal !== step &&
        previous[origin + diagonal - 1] < previous[origin + diagonal + 1]
      );
      const previousDiagonal = fromAbove ? diagonal + 1 : diagonal - 1;
      const previousX = previous[origin + previousDiagonal];
      const previousY = previousX - previousDiagonal;
      const segmentX = fromAbove ? previousX : previousX + 1;
      const segmentY = fromAbove ? previousY + 1 : previousY;
      while (x > segmentX && y > segmentY) {
        x -= 1;
        y -= 1;
        reversed.push({ i: offsetI + x, j: offsetJ + y });
      }
      x = previousX;
      y = previousY;
    }
    while (x > 0 && y > 0) {
      x -= 1;
      y -= 1;
      reversed.push({ i: offsetI + x, j: offsetJ + y });
    }
    return reversed.reverse();
  }

  if ((countI + 1) * (countJ + 1) > 1_000_000) return [];
  const lcs: Uint32Array[] = Array.from({ length: countI + 1 }, () => new Uint32Array(countJ + 1));
  for (let i = countI - 1; i >= 0; i -= 1) {
    for (let j = countJ - 1; j >= 0; j -= 1) {
      lcs[i][j] = sameBlockText(left[offsetI + i], right[offsetJ + j])
        ? lcs[i + 1][j + 1] + 1
        : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const anchors: BlockAnchor[] = [];
  let cursorI = 0;
  let cursorJ = 0;
  while (cursorI < countI && cursorJ < countJ) {
    if (sameBlockText(left[offsetI + cursorI], right[offsetJ + cursorJ])) {
      anchors.push({ i: offsetI + cursorI, j: offsetJ + cursorJ });
      cursorI += 1;
      cursorJ += 1;
    } else if (lcs[cursorI + 1][cursorJ] >= lcs[cursorI][cursorJ + 1]) {
      cursorI += 1;
    } else {
      cursorJ += 1;
    }
  }
  return anchors;
}

/** 比较两段正文，输出块级变化清单。 */
export function diffBlocks(beforeHtml: string, afterHtml: string): BlockDiff {
  const beforeBlocks = splitBlocks(beforeHtml);
  const afterBlocks = splitBlocks(afterHtml);
  const beforeCount = beforeBlocks.length;
  const afterCount = afterBlocks.length;

  const anchors: BlockAnchor[] = [];
  let prefix = 0;
  while (
    prefix < beforeCount &&
    prefix < afterCount &&
    sameBlockText(beforeBlocks[prefix], afterBlocks[prefix])
  ) {
    anchors.push({ i: prefix, j: prefix });
    prefix += 1;
  }
  let suffix = 0;
  while (
    beforeCount - suffix > prefix &&
    afterCount - suffix > prefix &&
    sameBlockText(beforeBlocks[beforeCount - suffix - 1], afterBlocks[afterCount - suffix - 1])
  ) {
    suffix += 1;
  }
  const middleAnchors = alignMiddle(
    beforeBlocks,
    afterBlocks,
    prefix,
    prefix,
    beforeCount - prefix - suffix,
    afterCount - prefix - suffix,
  );
  for (const anchor of middleAnchors) anchors.push(anchor);
  for (let step = suffix; step > 0; step -= 1) {
    anchors.push({ i: beforeCount - step, j: afterCount - step });
  }

  const items: BlockChange[] = [];
  let cursorBefore = 0;
  let cursorAfter = 0;
  let previousAnchorId: string | null = null;
  const stops: BlockAnchor[] = [...anchors, { i: beforeCount, j: afterCount }];

  for (const stop of stops) {
    const droppedSpan = beforeBlocks.slice(cursorBefore, stop.i);
    const insertedSpan = afterBlocks.slice(cursorAfter, stop.j);
    const replacementCount = Math.min(droppedSpan.length, insertedSpan.length);

    for (let slot = 0; slot < replacementCount; slot += 1) {
      const prior = droppedSpan[slot];
      const next = insertedSpan[slot];
      items.push({
        id: prior.id,
        type: "changed",
        before: prior.html,
        after: next.html,
        beforeText: prior.text,
        afterText: next.text,
        inline: diffInline(prior.text, next.text),
        anchorId: previousAnchorId,
      });
    }
    for (let slot = replacementCount; slot < droppedSpan.length; slot += 1) {
      const dropped = droppedSpan[slot];
      items.push({
        id: dropped.id,
        type: "removed",
        before: dropped.html,
        beforeText: dropped.text,
        anchorId: previousAnchorId,
      });
    }
    for (let slot = replacementCount; slot < insertedSpan.length; slot += 1) {
      const inserted = insertedSpan[slot];
      const anchor = replacementCount > 0 ? droppedSpan[replacementCount - 1].id : previousAnchorId;
      items.push({
        id: inserted.id,
        type: "added",
        after: inserted.html,
        afterText: inserted.text,
        anchorId: anchor,
      });
    }
    if (stop.i < beforeCount) previousAnchorId = beforeBlocks[stop.i].id;
    cursorBefore = stop.i + 1;
    cursorAfter = stop.j + 1;
  }

  return {
    items,
    added: items.filter((item) => item.type === "added").length,
    removed: items.filter((item) => item.type === "removed").length,
    changed: items.filter((item) => item.type === "changed").length,
  };
}

/* ------------------------------ 应用差异 ------------------------------ */

function addedOverrideHtml(baseHtml: string, overrideText: string): string {
  const paragraphs = overrideText
    .split(/\r?\n\s*\r?\n/)
    .filter((part) => part.trim().length > 0);
  if (paragraphs.length <= 1) {
    return rebuildBlockHtml(baseHtml || "<p></p>", overrideText);
  }
  const leading = baseHtml.match(/^\s*/)?.[0] ?? "";
  const trailing = baseHtml.match(/\s*$/)?.[0] ?? "";
  const body = paragraphs.map((part) => rebuildBlockHtml("<p></p>", part)).join("\n");
  return `${leading}${body}${trailing}`;
}

/**
 * 应用块级差异：只有 acceptedIds 中的变更被接受，其余保持原文。
 * blockOverrides 可为指定变更块提供微调后的最终文本；manualOptions 支持在同一次
 * 原子提交中落盘未改动段落的手动批改与段后新增段落。
 */
export function applyBlockDiff(
  beforeHtml: string,
  diff: BlockDiff,
  acceptedIds: string[],
  blockOverrides?: Readonly<Record<string, string>>,
  manualOptions?: ApplyBlockDiffManualOptions,
): string {
  const accepted = new Set(acceptedIds);
  const originals = splitBlocks(beforeHtml);
  const replacements = new Map<string, string>();
  const droppedIds = new Set<string>();
  const insertions = new Map<string | null, string[]>();

  for (const item of diff.items) {
    if (!accepted.has(item.id)) continue;
    const override = blockOverrides && Object.hasOwn(blockOverrides, item.id)
      ? blockOverrides[item.id]
      : undefined;
    if (item.type === "changed") {
      replacements.set(
        item.id,
        override === undefined
          ? (item.after ?? "")
          : rebuildBlockHtml(item.before ?? item.after ?? "", override),
      );
    } else if (item.type === "removed") {
      droppedIds.add(item.id);
    } else {
      const anchor = item.anchorId ?? null;
      const bucket = insertions.get(anchor) ?? [];
      bucket.push(
        override === undefined
          ? (item.after ?? "")
          : addedOverrideHtml(item.after ?? "<p></p>", override),
      );
      insertions.set(anchor, bucket);
    }
  }

  const manualOverrides = manualOptions?.manualBlockOverrides;
  const manualInserts = manualOptions?.manualInsertAfter;
  const pieces: string[] = [...(insertions.get(null) ?? [])];

  for (const block of originals) {
    const hasManual = Boolean(manualOverrides && Object.hasOwn(manualOverrides, block.id));
    const manual = hasManual ? manualOverrides![block.id] : undefined;
    const discarded = droppedIds.has(block.id) || (hasManual && manual === null);
    if (!discarded) {
      if (replacements.has(block.id)) {
        pieces.push(replacements.get(block.id)!);
      } else if (typeof manual === "string") {
        pieces.push(rebuildBlockHtml(block.html, manual));
      } else {
        pieces.push(block.html);
      }
    }
    for (const extra of insertions.get(block.id) ?? []) pieces.push(extra);
    if (manualInserts && Object.hasOwn(manualInserts, block.id)) {
      for (const paragraph of manualInserts[block.id] ?? []) {
        if (!paragraph.trim()) continue;
        pieces.push(rebuildBlockHtml("<p></p>", paragraph));
      }
    }
  }
  return pieces.filter(Boolean).join("");
}
