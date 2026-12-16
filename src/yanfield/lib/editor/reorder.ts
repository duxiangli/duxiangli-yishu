/**
 * 同列表拖拽排序：insertAt 为「含末尾」的插入位（0..length）。
 * 返回「先取出该项再插入」后的最终下标；原位不动时返回 null。
 */
export function sameListOrderIndex(from: number, insertAt: number): number | null {
  if (from < 0) return null;
  if (insertAt === from || insertAt === from + 1) return null;
  return insertAt > from ? insertAt - 1 : insertAt;
}
