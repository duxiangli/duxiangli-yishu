import type { AgentChange } from "./types";

const MIN_REMOVED_SENTENCE = 6;
const MAX_REMOVED_SENTENCES = 8;
const PREVIEW_LENGTH = 400;

function stripPunctuation(text: string): string {
  return text.replace(/[\s\p{P}\p{S}]/gu, "");
}

function previewOf(value: unknown): string {
  return JSON.stringify(value ?? null).slice(0, PREVIEW_LENGTH);
}

function removedSentences(field: string, before: unknown, after: unknown): { field: string; text: string }[] {
  if (typeof before !== "string" || typeof after !== "string") return [];
  const retained = stripPunctuation(after);
  const found: { field: string; text: string }[] = [];
  for (const piece of before.split(/[\n。；;]/)) {
    const sentence = piece.trim();
    const key = stripPunctuation(sentence);
    if (key.length < MIN_REMOVED_SENTENCE || retained.includes(key)) continue;
    found.push({ field, text: sentence.slice(0, 250) });
    if (found.length >= MAX_REMOVED_SENTENCES) break;
  }
  return found;
}

/** A proposal replaces whole fields. Expose the actual diff to the model, not just an ID. */
export function proposalReceipt(change: AgentChange) {
  const changedFields = Object.keys(change.after);
  const fieldChanges = changedFields.map((field) => ({
    field,
    beforePreview: previewOf(change.before?.[field]),
    afterPreview: previewOf(change.after[field]),
  }));
  const possiblyRemoved = changedFields.flatMap((field) =>
    removedSentences(field, change.before?.[field], change.after[field]),
  );
  return {
    changeId: change.id,
    title: change.title,
    state: change.state,
    changedFields,
    fieldChanges,
    possiblyRemoved,
    semantics:
      "这是字段完整替换，并非向原字段追加；possiblyRemoved 列出未被逐字保留的原句，请核对是否在未经授权的情况下丢失了事实。改写允许措辞不同，但最终说明必须与候选内容一致。",
  };
}
