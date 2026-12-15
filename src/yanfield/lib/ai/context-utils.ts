import { estimateTokens } from "@/lib/ui/cn";
import type { ContextSectionId, ContextSectionMeta } from "./context-types";

const LINE_BREAK = /<br\s*\/?>/gi;
const BLOCK_CLOSE = /<\/(p|h[1-6]|blockquote|li|div)>/gi;
const TAG_PATTERN = /<[^>]+>/g;

export function stripTags(html: string): string {
  return html
    .replace(LINE_BREAK, "\n")
    .replace(BLOCK_CLOSE, "\n")
    .replace(TAG_PATTERN, "")
    .replace(/&nbsp;/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function preview(text: string, max = 160): string {
  const flattened = text.replace(/\s+/g, " ").trim();
  return flattened.length > max ? `${flattened.slice(0, max)}…` : flattened;
}

export function firstSentences(text: string, count: number): string {
  const flattened = text.replace(/\s+/g, " ").trim();
  if (!flattened) return "";
  const sentences = flattened.match(/[^。！？!?…]+[。！？!?…]?/g) ?? [flattened];
  return sentences.slice(0, count).join("").slice(0, 220);
}

export function bulletList(lines: string[]): string {
  return lines.filter(Boolean).map((line) => `- ${line}`).join("\n");
}

export function estimateSectionTokens(label: string, text: string): number {
  return estimateTokens(`【${label}】\n${text.trim()}`);
}

export function makeSection(
  id: ContextSectionId,
  label: string,
  text: string,
  priority: number,
): ContextSectionMeta {
  return {
    id,
    label,
    text,
    tokens: estimateSectionTokens(label, text),
    included: text.trim().length > 0,
    truncated: false,
    priority,
  };
}
