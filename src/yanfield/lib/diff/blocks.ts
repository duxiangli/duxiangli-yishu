/**
 * 正文块级 diff：AI 改动不直接覆盖正文，而是拆成「按块的增/删/改」，
 * 由作者逐块接受或拒绝；未被接受的块保持手写原文不动。
 *
 * 块 = 正文里的一个顶层节点（通常是 <p>，也可能是 <h1>/<blockquote>/<ul> 等）。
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
  /** 变化前的块 html（removed/changed） */
  before?: string;
  /** 变化后的块 html（added/changed） */
  after?: string;
  /** 变化前的纯文本 */
  beforeText?: string;
  /** 变化后的纯文本 */
  afterText?: string;
  /** 块内逐字 diff（changed 时提供） */
  inline?: InlineDiff[];
  /** 该变化插入到哪个块之后（null = 正文开头）；仅对 added/changed 有意义 */
  anchorId: string | null;
}

export interface BlockDiff {
  items: BlockChange[];
  added: number;
  removed: number;
  changed: number;
}

const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);

function stripTags(html: string): string {
  return html
    .replace(/<br\s*\/?>|<\/(?:p|li|h[1-6]|pre)>\s*(?=<(?:li|p|h[1-6]|pre)\b)/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

function hash(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return Math.abs(h).toString(36).slice(0, 6);
}

/** Split editor HTML at top-level tag boundaries, preserving nested elements verbatim. */
export function splitBlocks(html: string): Block[] {
  const source = (html ?? "").trim();
  if (!source) return [];
  const blocks: Block[] = [];
  let cursor = 0;
  const openTags: string[] = [];

  const push = (raw: string) => {
    if (!raw.trim()) return;
    const text = stripTags(raw);
    blocks.push({ id: `b${blocks.length}_${hash(text.trim())}`, html: raw, text });
  };

  const tags = /<!--[\s\S]*?-->|<(\/?)([a-z][\w:-]*)(?=[\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi;
  for (const match of source.matchAll(tags)) {
    if (!openTags.length && source.slice(cursor, match.index).trim()) {
      push(source.slice(cursor, match.index));
      cursor = match.index;
    }
    const [, closing, name] = match;
    if (name) {
      const tag = name.toLowerCase();
      if (closing) {
        const index = openTags.lastIndexOf(tag);
        if (index >= 0) openTags.length = index;
      } else if (!VOID_TAGS.has(tag) && !match[0].endsWith("/>")) {
        openTags.push(tag);
      }
    }
    if (!openTags.length) {
      const end = match.index + match[0].length;
      push(source.slice(cursor, end));
      cursor = end;
    }
  }
  push(source.slice(cursor));
  return blocks;
}

/**
 * 在保留原块外壳与块间空白的前提下重建单个块：
 * - 原块是「单一标签包裹纯文本」（<p>/<h1>/<blockquote> 等）时，保留标签、属性与前导空白，只替换内部文本；
 * - 原块含嵌套/内联结构或不是标签包裹时，保守回退为纯段落，避免吞掉结构。
 * 未被补丁修改的块必须原样使用 block.html，绝不重新序列化（否则会丢块间空行与块级结构）。
 */
export function rebuildBlockHtml(originalHtml: string, nextText: string): string {
  // 块间空白统一由 originalHtml 的前导/尾部提供：nextText 来自 block.text（本身可能带块间前导空白），
  // 若不剥离就会把换行塞进 <p> 内部，破坏「未改动结构 + 块间空行」的不变量。
  const leading = originalHtml.match(/^\s*/)?.[0] ?? "";
  const trailing = originalHtml.match(/\s*$/)?.[0] ?? "";
  let body = nextText;
  if (leading && body.startsWith(leading)) body = body.slice(leading.length);
  else body = body.replace(/^[\r\n\t ]+/, "");
  if (trailing && body.endsWith(trailing)) body = body.slice(0, body.length - trailing.length);
  else body = body.replace(/[\r\n\t ]+$/, "");
  const escaped = body.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  // 保守回退也必须保留原块的前导/尾部空白，否则修改含内联标签的段落会吞掉块间换行
  const fallback = `${leading}<p>${escaped}</p>${trailing}`;
  const match = originalHtml.match(/^(\s*<([a-z][\w:-]*)((?:[^"'<>]|"[^"]*"|'[^']*')*)>)([\s\S]*)(<\/\2\s*>\s*)$/i);
  if (!match) return fallback;
  const [, open, , , inner, close] = match;
  if (/<[a-z][\w:-]*[\s/>]/i.test(inner)) return fallback;
  return `${open}${escaped}${close}`;
}

/** 逐字/逐词 diff：先裁掉公共前后缀，再对中间段做 LCS */
export function diffInline(before: string, after: string): InlineDiff[] {
  if (before === after) return before ? [{ type: "same", text: before }] : [];
  const a = Array.from(before);
  const b = Array.from(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const aMid = a.slice(start, a.length - end);
  const bMid = b.slice(start, b.length - end);
  const out: InlineDiff[] = [];
  const push = (type: DiffLineType, text: string) => {
    if (!text) return;
    const last = out[out.length - 1];
    if (last && last.type === type) last.text += text;
    else out.push({ type, text });
  };
  push("same", a.slice(0, start).join(""));
  if (aMid.length === 0) {
    push("add", bMid.join(""));
  } else if (bMid.length === 0) {
    push("del", aMid.join(""));
  } else if (aMid.length * bMid.length > 60000) {
    push("del", aMid.join(""));
    push("add", bMid.join(""));
  } else {
    const n = aMid.length;
    const m = bMid.length;
    const dp: Uint16Array[] = [];
    for (let i = 0; i <= n; i++) dp.push(new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i][j] = aMid[i] === bMid[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (aMid[i] === bMid[j]) {
        push("same", aMid[i]);
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        push("del", aMid[i]);
        i++;
      } else {
        push("add", bMid[j]);
        j++;
      }
    }
    while (i < n) push("del", aMid[i++]);
    while (j < m) push("add", bMid[j++]);
  }
  push("same", a.slice(a.length - end).join(""));
  return out;
}

/** 比较两段正文，输出块级变化清单 */
export function diffBlocks(beforeHtml: string, afterHtml: string): BlockDiff {
  const a = splitBlocks(beforeHtml);
  const b = splitBlocks(afterHtml);
  const n = a.length;
  const m = b.length;
  const items: BlockChange[] = [];
  const counts = { added: 0, removed: 0, changed: 0 };

  // Compare prose exactly, including spaces. Keep existing formatting for unchanged text.
  const eq = (i: number, j: number) => a[i].text === b[j].text && (a[i].text !== "" || a[i].html === b[j].html);
  type Pair = { i: number; j: number };
  const samePairs: Pair[] = [];
  let start = 0;
  while (start < n && start < m && eq(start, start)) {
    samePairs.push({ i: start, j: start });
    start++;
  }
  let tail = 0;
  while (n - tail > start && m - tail > start && eq(n - tail - 1, m - tail - 1)) tail++;
  const an = n - tail - start;
  const bm = m - tail - start;
  // Fast path: Myers O((N+M)*D) shortest-edit-script for typical chapter edits (D <= 256).
  // Falls back to bounded O(N*M) DP only for massively rewritten chapters, keeping memory bounded.
  if (an > 0 && bm > 0) {
    const maxD = Math.min(an + bm, 256);
    const offset = maxD;
    const v = new Int32Array(2 * maxD + 1);
    const trace: Int32Array[] = [];
    let foundD = -1;

    for (let d = 0; d <= maxD; d++) {
      for (let k = -d; k <= d; k += 2) {
        let x: number;
        if (d === 0) {
          x = 0;
        } else if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) {
          x = v[offset + k + 1];
        } else {
          x = v[offset + k - 1] + 1;
        }
        let y = x - k;
        while (x < an && y < bm && eq(start + x, start + y)) {
          x++;
          y++;
        }
        v[offset + k] = x;
        if (x >= an && y >= bm) {
          foundD = d;
          break;
        }
      }
      if (foundD >= 0) break;
      trace.push(v.slice(offset - d, offset + d + 1));
    }

    if (foundD >= 0) {
      const matched: Pair[] = [];
      let x = an;
      let y = bm;
      for (let step = foundD; step > 0; step--) {
        const prev = trace[step - 1];
        const k = x - y;
        const down = k === -step || (k !== step && prev[k - 1 + (step - 1)] < prev[k + 1 + (step - 1)]);
        const prevK = down ? k + 1 : k - 1;
        const prevX = prev[prevK + (step - 1)];
        const prevY = prevX - prevK;
        const xStart = down ? prevX : prevX + 1;
        const yStart = down ? prevY + 1 : prevY;
        while (x > xStart && y > yStart) {
          x--;
          y--;
          matched.push({ i: start + x, j: start + y });
        }
        x = prevX;
        y = prevY;
      }
      while (x > 0 && y > 0) {
        x--;
        y--;
        matched.push({ i: start + x, j: start + y });
      }
      for (let idx = matched.length - 1; idx >= 0; idx--) samePairs.push(matched[idx]);
    } else if ((an + 1) * (bm + 1) <= 1_000_000) {
      const dp = Array.from({ length: an + 1 }, () => new Uint32Array(bm + 1));
      for (let i = an - 1; i >= 0; i--) {
        for (let j = bm - 1; j >= 0; j--) {
          dp[i][j] = eq(start + i, start + j) ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
        }
      }
      let i = 0, j = 0;
      while (i < an && j < bm) {
        if (eq(start + i, start + j)) {
          samePairs.push({ i: start + i, j: start + j });
          i++; j++;
        } else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
        else j++;
      }
    }
  }
  for (let k = tail; k > 0; k--) samePairs.push({ i: n - k, j: m - k });

  let ai = 0;
  let bj = 0;
  let anchorId: string | null = null;
  for (const p of [...samePairs, { i: n, j: m }]) {
    const aSpan = a.slice(ai, p.i);
    const bSpan = b.slice(bj, p.j);
    const pairCount = Math.min(aSpan.length, bSpan.length);
    for (let k = 0; k < pairCount; k++) {
      const before = aSpan[k];
      const after = bSpan[k];
      items.push({
        id: before.id,
        type: "changed",
        before: before.html,
        after: after.html,
        beforeText: before.text,
        afterText: after.text,
        inline: diffInline(before.text, after.text),
        anchorId,
      });
      counts.changed++;
    }
    for (let k = pairCount; k < aSpan.length; k++) {
      items.push({ id: aSpan[k].id, type: "removed", before: aSpan[k].html, beforeText: aSpan[k].text, anchorId });
      counts.removed++;
    }
    for (let k = pairCount; k < bSpan.length; k++) {
      // Extra paragraphs follow paired replacements in this gap.
      const additionAnchor = pairCount > 0 ? aSpan[pairCount - 1].id : anchorId;
      items.push({ id: bSpan[k].id, type: "added", after: bSpan[k].html, afterText: bSpan[k].text, anchorId: additionAnchor });
      counts.added++;
    }
    if (p.i < n) anchorId = a[p.i].id;
    ai = p.i + 1;
    bj = p.j + 1;
  }

  return { items, ...counts };
}

export interface ApplyBlockDiffManualOptions {
  /** 未改动段落的手动覆盖：key = beforeBlock.id；string 为替换纯文本，null 为删除整段 */
  manualBlockOverrides?: Readonly<Record<string, string | null>>;
  /** 在指定块后手动新增段落：key = beforeBlock.id；value 为新段纯文本列表 */
  manualInsertAfter?: Readonly<Record<string, readonly string[]>>;
}

/**
 * 应用 diff：acceptedIds 中列出的变化被接受，其余保持原文。
 * 可选 blockOverrides 支持为指定改动块写入逐处合并或原地微调后的最终纯文本，
 * 可选 manualOptions 支持在同一次原子提交中落盘未改动上下文段落的手动批改与段后新增段落，
 * 通过 rebuildBlockHtml 完整保留原块外壳标签与块间空白。
 * 返回更新后的正文 HTML。
 */
export function applyBlockDiff(
  beforeHtml: string,
  diff: BlockDiff,
  acceptedIds: string[],
  blockOverrides?: Readonly<Record<string, string>>,
  manualOptions?: ApplyBlockDiffManualOptions,
): string {
  const accepted = new Set(acceptedIds);
  const beforeBlocks = splitBlocks(beforeHtml);
  const replacements = new Map<string, string>();
  const removed = new Set<string>();
  const additions = new Map<string | null, string[]>();

  const buildAddedOverrideHtml = (baseHtml: string, overrideText: string): string => {
    const paragraphs = overrideText.split(/\r?\n\s*\r?\n/).filter((part) => part.trim().length > 0);
    if (paragraphs.length > 1) {
      const leading = baseHtml.match(/^\s*/)?.[0] ?? "";
      const trailing = baseHtml.match(/\s*$/)?.[0] ?? "";
      return (
        leading +
        paragraphs.map((part) => rebuildBlockHtml("<p></p>", part)).join("\n") +
        trailing
      );
    }
    return rebuildBlockHtml(baseHtml || "<p></p>", overrideText);
  };

  for (const item of diff.items) {
    if (!accepted.has(item.id)) continue;
    const hasOverride = Boolean(blockOverrides && Object.hasOwn(blockOverrides, item.id));
    if (item.type === "changed") {
      replacements.set(
        item.id,
        hasOverride
          ? rebuildBlockHtml(item.before ?? item.after ?? "", blockOverrides![item.id])
          : (item.after ?? ""),
      );
    } else if (item.type === "removed") {
      removed.add(item.id);
    } else if (item.type === "added") {
      const key = item.anchorId ?? null;
      const list = additions.get(key) ?? [];
      list.push(
        hasOverride
          ? buildAddedOverrideHtml(item.after ?? "<p></p>", blockOverrides![item.id])
          : (item.after ?? ""),
      );
      additions.set(key, list);
    }
  }

  const manualBlockOverrides = manualOptions?.manualBlockOverrides;
  const manualInsertAfter = manualOptions?.manualInsertAfter;

  const out: string[] = [];
  for (const html of additions.get(null) ?? []) out.push(html);
  for (const block of beforeBlocks) {
    const hasManualOverride = Boolean(manualBlockOverrides && Object.hasOwn(manualBlockOverrides, block.id));
    const manualValue = hasManualOverride ? manualBlockOverrides![block.id] : undefined;
    const removedHere = removed.has(block.id) || (hasManualOverride && manualValue === null);
    if (!removedHere) {
      if (replacements.has(block.id)) {
        out.push(replacements.get(block.id)!);
      } else if (hasManualOverride && typeof manualValue === "string") {
        out.push(rebuildBlockHtml(block.html, manualValue));
      } else {
        out.push(block.html);
      }
    }
    for (const html of additions.get(block.id) ?? []) out.push(html);
    if (manualInsertAfter && Object.hasOwn(manualInsertAfter, block.id)) {
      const extraParagraphs = manualInsertAfter[block.id] ?? [];
      for (const para of extraParagraphs) {
        if (!para.trim()) continue;
        out.push(rebuildBlockHtml("<p></p>", para));
      }
    }
  }
  return out.filter(Boolean).join("");
}
