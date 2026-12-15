import type { Fields } from "./types";

export const TOOL_RECEIPT_LIMIT = 4000;

const PAGE_KEYS = [
  "id", "title", "wordCount", "field", "fields", "source", "materialKind", "chapterId", "pendingDelete",
] as const;

/** Fit the serialized receipt, including JSON escapes and pagination metadata. */
export function chapterReadPage(row: Fields, offset: number, limit: number): Fields {
  const body = String(row.content ?? "");
  const begin = Math.min(offset, body.length);
  const available = Math.min(limit, body.length - begin);

  const slice = (length: number) => {
    const end = begin + length;
    return {
      content: body.slice(begin, end),
      contentOffset: begin,
      contentEnd: end,
      contentTotal: body.length,
      nextOffset: end < body.length ? end : null,
      truncated: end < body.length,
    };
  };

  const complete = { ...row, ...slice(available) };
  if (JSON.stringify(complete).length <= TOOL_RECEIPT_LIMIT) return complete;

  const compact = (length: number) => {
    const base: Fields = {};
    for (const key of PAGE_KEYS) base[key] = row[key];
    return { ...base, ...slice(length) };
  };

  let fit = 0;
  let remaining = available;
  while (fit < remaining) {
    const probe = fit + Math.ceil((remaining - fit) / 2);
    if (JSON.stringify(compact(probe)).length <= TOOL_RECEIPT_LIMIT) fit = probe;
    else remaining = probe - 1;
  }
  return compact(fit);
}
