import { estimateTokens } from "@/lib/ui/cn";
import type { ContextSectionId, ContextSectionMeta } from "./context-types";
import { estimateSectionTokens } from "./context-utils";

const BUDGET_TRUNCATION_MARKER = "\n…（已按上下文预算截断）";
const RELEVANCE_OMISSION_MARKER = "\n…（其余资料已按相关性省略）";
const ITEM_REMOVABLE_IDS: ReadonlySet<ContextSectionId> = new Set<ContextSectionId>([
  "archives",
  "chapter-summaries",
  "characters",
  "locations",
  "world",
  "foreshadows",
]);

export function renderContextSections(sections: ContextSectionMeta[]): string {
  const blocks: string[] = [];
  for (const section of sections) {
    if (section.included && section.text.trim()) {
      blocks.push(`【${section.label}】\n${section.text.trim()}`);
    }
  }
  return blocks.join("\n\n");
}

function countSectionTokens(section: ContextSectionMeta): number {
  return estimateSectionTokens(section.label, section.text);
}

function omitOneItem(section: ContextSectionMeta): boolean {
  if (!ITEM_REMOVABLE_IDS.has(section.id)) return false;
  const separator = section.id === "archives" ? "\n\n" : "\n";
  const body = section.text.endsWith(RELEVANCE_OMISSION_MARKER)
    ? section.text.slice(0, -RELEVANCE_OMISSION_MARKER.length)
    : section.text;
  const items = body.split(separator).filter(Boolean);
  if (items.length <= 1) return false;
  const dropAt = section.id === "archives" || section.id === "chapter-summaries" ? 0 : items.length - 1;
  items.splice(dropAt, 1);
  section.text = `${items.join(separator)}${RELEVANCE_OMISSION_MARKER}`;
  section.tokens = countSectionTokens(section);
  section.truncated = true;
  return true;
}

function pruneLowPriority(
  sections: ContextSectionMeta[],
  budget: number,
  measure: () => number,
): { tokens: number; dropped: ContextSectionId[] } {
  const dropped: ContextSectionId[] = [];
  let total = measure();
  if (budget <= 0 || total <= budget) return { tokens: total, dropped };

  const droppable = sections
    .filter((section) => section.included && section.priority < 90)
    .sort((left, right) => left.priority - right.priority);
  for (const section of droppable) {
    if (total <= budget) break;
    while (total > budget && omitOneItem(section)) total = measure();
    if (total <= budget) break;
    section.included = false;
    total = measure();
    dropped.push(section.id);
  }
  return { tokens: total, dropped };
}

function binaryShorten(
  section: ContextSectionMeta,
  original: string,
  budget: number,
  measure: () => number,
): number {
  let low = 0;
  let high = Math.max(0, original.length - 1);
  let best = -1;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    section.text = `${original.slice(0, middle).trimEnd()}${BUDGET_TRUNCATION_MARKER}`;
    if (measure() <= budget) {
      best = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return best;
}

function truncateRemaining(
  sections: ContextSectionMeta[],
  budget: number,
  dropped: ContextSectionId[],
  measure: () => number,
): number {
  let total = measure();
  const candidates = sections
    .filter((section) => section.included)
    .sort((left, right) => left.priority - right.priority || right.tokens - left.tokens);
  for (const section of candidates) {
    if (total <= budget) break;
    const original = section.text;
    const best = binaryShorten(section, original, budget, measure);
    if (best >= 0) {
      section.text = `${original.slice(0, best).trimEnd()}${BUDGET_TRUNCATION_MARKER}`;
      section.tokens = countSectionTokens(section);
      section.truncated = true;
      total = measure();
    } else {
      section.text = original;
      section.included = false;
      dropped.push(section.id);
      total = measure();
    }
  }
  return total;
}

export function trimContextSections(
  sections: ContextSectionMeta[],
  budget: number,
): { tokens: number; dropped: ContextSectionId[] } {
  const measure = (): number => estimateTokens(renderContextSections(sections));
  const pruned = pruneLowPriority(sections, budget, measure);
  if (budget <= 0 || pruned.tokens <= budget) return pruned;
  return { tokens: truncateRemaining(sections, budget, pruned.dropped, measure), dropped: pruned.dropped };
}
