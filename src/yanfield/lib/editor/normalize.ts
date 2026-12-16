/**
 * 接口响应形状兼容层。
 * 成功响应可能是数组本身、`{ items: [...] }` 包装或单个对象，
 * 这里统一成数组 / 单对象，避免 UI 因返回形态差异而崩溃。
 */

export function toItems<T>(data: unknown): T[] {
  if (Array.isArray(data)) return data as T[];
  if (typeof data !== "object" || data === null) return [];
  const wrapped = (data as { items?: unknown }).items;
  return Array.isArray(wrapped) ? (wrapped as T[]) : [];
}

export function toOne<T>(data: unknown): T | null {
  if (data === null || data === undefined) return null;
  if (Array.isArray(data)) return (data[0] as T | undefined) ?? null;
  return data as T;
}
