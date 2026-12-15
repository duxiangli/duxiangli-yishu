import { stripHtml } from "@/lib/ui/cn";
import type { SelectionReference } from "@/lib/editor/selection-reference";

const PROSE_TOKEN = /<[^>]*>|&(?:#\d+|#x[\da-f]+|[a-z][a-z\d]*);|[^<&]+|[<&]/gi;
const BLOCK_OPENING = /^<(p|h[1-6]|pre)(?:\s|>)/i;
const LINE_BREAK_TAG = /^<br\b/i;
const WHOLE_TAG = /^<[^>]*>$/;
const SENTENCE_BREAK = /[\r\n\u2028\u2029]/;
const EDIT_FAILURE = "选区已变化或无法定位，请重新选择正文";

export function escapeProse(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function writerPlainText(output: string): string {
  const unfenced = output
    .trim()
    .replace(/^```(?:html|text)?\s*\n([\s\S]*?)\n```$/i, "$1")
    .trim();
  return /^<p(?:\s[^>]*)?>[\s\S]*<\/p>$/i.test(unfenced) ? stripHtml(unfenced) : unfenced;
}

interface OffsetSpan {
  from: number;
  to: number;
}

interface DecodedMarkup {
  text: string;
  spans: OffsetSpan[];
}

function decodeToken(value: string): string {
  if (!value.startsWith("&")) return value;
  const decoded = stripHtml(value);
  if (decoded) return decoded;
  if (value === "&nbsp;" || value === "&#160;") return " ";
  return value;
}

/** 把 HTML 正文解成纯文本，并记录每个字符对应的原始源码区间。 */
function mapMarkupToText(html: string): DecodedMarkup {
  const spans: OffsetSpan[] = [];
  const pieces: string[] = [];
  let hasBlock = false;
  const append = (value: string, from: number, to: number): void => {
    pieces.push(value);
    for (let index = 0; index < value.length; index += 1) spans.push({ from, to });
  };

  for (const match of html.matchAll(PROSE_TOKEN)) {
    const token = match[0];
    const start = match.index;
    if (BLOCK_OPENING.test(token)) {
      if (hasBlock) append("\n", start, start);
      hasBlock = true;
    } else if (LINE_BREAK_TAG.test(token)) {
      append("\n", start, start + token.length);
    } else if (!WHOLE_TAG.test(token)) {
      const decoded = decodeToken(token);
      if (decoded !== token) {
        append(decoded, start, start + token.length);
      } else {
        for (let index = 0; index < token.length; index += 1) {
          append(token[index], start + index, start + index + 1);
        }
      }
    }
  }
  return { text: pieces.join(""), spans };
}

function editedLine(line: string, replacement: string): string {
  const trimmed = replacement.trim();
  if (!trimmed) return "";
  const leading = line.length - line.trimStart().length;
  const trailingStart = line.trimEnd().length;
  return line.slice(0, leading) + trimmed + line.slice(trailingStart);
}

function linePatches(line: string, spans: OffsetSpan[], replacement: string) {
  const revised = editedLine(line, replacement);
  if (line === revised) return [];
  let commonPrefix = 0;
  while (commonPrefix < line.length && line[commonPrefix] === revised[commonPrefix]) commonPrefix += 1;
  let commonSuffix = 0;
  while (
    commonSuffix < line.length - commonPrefix &&
    commonSuffix < revised.length - commonPrefix &&
    line[line.length - 1 - commonSuffix] === revised[revised.length - 1 - commonSuffix]
  ) {
    commonSuffix += 1;
  }
  const middle = spans.slice(commonPrefix, line.length - commonSuffix);
  const inserted = escapeProse(revised.slice(commonPrefix, revised.length - commonSuffix));
  if (middle.length === 0) {
    const anchor = spans[commonPrefix]?.from ?? spans[spans.length - 1].to;
    return [{ from: anchor, to: anchor, value: inserted }];
  }
  return middle.map((span, index) => ({ ...span, value: index === 0 ? inserted : "" }));
}

/** Resolve a selection against the saved manuscript before asking the model to edit it. */
export function prepareProseEdit(html: string, original: string, range?: SelectionReference) {
  const decoded = mapMarkupToText(html);
  const offset = range?.from ?? decoded.text.indexOf(original);
  const end = range?.to ?? offset + original.length;
  const mismatched = offset < 0 || decoded.text.slice(offset, end) !== original;
  const ambiguous = !range && offset >= 0 && decoded.text.indexOf(original, offset + 1) !== -1;
  if (mismatched || ambiguous) throw new Error(EDIT_FAILURE);

  let cursor = offset;
  const fragments: Array<{ id: number; text: string; spans: OffsetSpan[] }> = [];
  original.split("\n").forEach((line, index) => {
    const spans = decoded.spans.slice(cursor, cursor + line.length);
    cursor += line.length + 1;
    if (line.trim()) fragments.push({ id: index + 1, text: line, spans });
  });

  return {
    fragments: fragments.map(({ id, text }) => ({ id, text })),
    patches: (replacement: ReadonlyMap<number, string>) =>
      fragments.flatMap(({ id, text: line, spans }) => {
        const next = replacement.get(id);
        return next === undefined ? [] : linePatches(line, spans, next);
      }),
  };
}

export function applyProsePatches(html: string, patches: { from: number; to: number; value: string }[]): string {
  let boundary = html.length;
  const ordered = [...patches].sort((left, right) => right.from - left.from);
  for (const patch of ordered) {
    const zeroWidthAtBoundary = patch.from === boundary && patch.from === patch.to;
    if (patch.to > boundary || zeroWidthAtBoundary) throw new Error("局部修改范围重叠，请合并后重试");
    html = html.slice(0, patch.from) + patch.value + html.slice(patch.to);
    boundary = patch.from;
  }
  return html;
}

/** Apply unique excerpts without changing unrelated manuscript markup. */
export function editProse(html: string, edits: { original: string; replacement: string }[]): string {
  const patches: { from: number; to: number; value: string }[] = [];
  for (const edit of edits) {
    if (SENTENCE_BREAK.test(edit.original) || SENTENCE_BREAK.test(edit.replacement)) {
      throw new Error("修订未能保留原来的段落结构，请重试或缩小选区");
    }
    patches.push(...prepareProseEdit(html, edit.original).patches(new Map([[1, edit.replacement]])));
  }
  return applyProsePatches(html, patches);
}
