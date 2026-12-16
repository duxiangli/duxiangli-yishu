import { sameListOrderIndex } from "./reorder";

export const CODEX_GROUPS = ["characters", "locations", "world", "items", "foreshadows"] as const;
export type CodexGroup = typeof CODEX_GROUPS[number];
export type CodexOrder = Partial<Record<CodexGroup, string[]>>;

/** 按给定 id 顺序重排条目；未出现在 ids 中的条目保持原相对顺序排在末尾。 */
export function orderCodexEntries<T>(entries: T[], ids: readonly string[], getId: (entry: T) => string): T[] {
  const positions = new Map<string, number>();
  ids.forEach((id, index) => positions.set(id, index));
  const unlisted = ids.length;
  return entries
    .map((entry, originalIndex) => ({
      entry,
      originalIndex,
      rank: positions.get(getId(entry)) ?? unlisted,
    }))
    .sort((left, right) => left.rank - right.rank || left.originalIndex - right.originalIndex)
    .map((item) => item.entry);
}

/** 把条目 id 移动到锚点条目之前/之后；目标位置未变化时返回原数组。 */
export function moveCodexEntry(ids: string[], id: string, anchor: string, after: boolean): string[] {
  const anchorIndex = ids.indexOf(anchor);
  if (anchorIndex < 0) return ids;
  const fromIndex = ids.indexOf(id);
  const insertAt = anchorIndex + (after ? 1 : 0);
  const destination = sameListOrderIndex(fromIndex, insertAt);
  if (destination === null) return ids;
  const reordered = ids.filter((_, index) => index !== fromIndex);
  reordered.splice(destination, 0, id);
  return reordered;
}
