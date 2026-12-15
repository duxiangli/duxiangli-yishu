/** 卡级可见性开关先于按章节过滤生效。 */
export function filterAiVisible<T extends { aiVisible: boolean }>(items: T[]): T[] {
  const visible: T[] = [];
  for (const item of items) {
    if (item.aiVisible) visible.push(item);
  }
  return visible;
}

export function isAiVisibleAtChapter(
  item: { aiVisible: boolean; revealAtChapter: number | null },
  chapterIndex: number | null,
  explicitlyReferenced = false,
): boolean {
  if (!item.aiVisible) return false;
  if (explicitlyReferenced) return true;
  if (item.revealAtChapter === null) return true;
  return chapterIndex !== null && item.revealAtChapter <= chapterIndex;
}
