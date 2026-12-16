interface WorldCard {
  id: string;
  parentId: string | null;
}

interface WorldRow<T> {
  setting: T;
  depth: number;
}

/**
 * 展开世界设定树为可见行：父卡缺失的孤儿卡与历史遗留的环引用都保证可达且只出现一次。
 */
export function worldRows<T extends WorldCard>(
  settings: T[],
  collapsed: ReadonlySet<string> = new Set(),
): WorldRow<T>[] {
  const knownIds = new Set<string>();
  for (const card of settings) knownIds.add(card.id);

  const childIndex = new Map<string, T[]>();
  for (const card of settings) {
    if (!card.parentId) continue;
    const bucket = childIndex.get(card.parentId);
    if (bucket) bucket.push(card);
    else childIndex.set(card.parentId, [card]);
  }

  const rows: WorldRow<T>[] = [];
  const visited = new Set<string>();
  const visit = (card: T, depth: number, visible: boolean): void => {
    if (visited.has(card.id)) return;
    visited.add(card.id);
    if (visible) rows.push({ setting: card, depth });
    const children = childIndex.get(card.id);
    if (!children) return;
    const childrenVisible = visible && !collapsed.has(card.id);
    for (const child of children) visit(child, depth + 1, childrenVisible);
  };

  for (const card of settings) {
    if (!card.parentId || !knownIds.has(card.parentId)) visit(card, 0, true);
  }
  for (const card of settings) {
    if (!visited.has(card.id)) visit(card, 0, true);
  }
  return rows;
}
