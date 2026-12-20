/**
 * 金句库（goldenSnippets）的统一原子操作：按稳定 ID 幂等增删。
 *
 * 不依赖 React / 数据库 / 服务端模块，供设置路由、移动本地 API 与测试共用：
 *  - add：ID 已存在时保持原位置与原内容（重试幂等，不重复、不移动）；
 *          新 ID 置顶，超过 200 条时淘汰最旧一条；
 *  - remove：仅删除匹配 ID，缺失时幂等无变化。
 */
import type { GoldenSnippet } from "./types";

export const MAX_GOLDEN_SNIPPETS = 200;

export type GoldenSnippetsOperation =
  | { op: "add"; snippet: GoldenSnippet }
  | { op: "remove"; id: string };

export type GoldenSnippetsDecodeResult =
  | { operation: GoldenSnippetsOperation }
  | { error: "format" | "operation" };

/**
 * 文本规范化（幂等）：先 trim，再按上限安全截断（不拆代理对），最后去掉截断暴露的尾空白。
 * 客户端、服务端 POST、移动本地与版本 ID 共用同一结果，重复规范化不再改变长度或内容。
 */
export function normalizeGoldenSnippetText(raw: string, limit = 4000): string {
  let text = typeof raw === "string" ? raw.trim() : "";
  if (text.length > limit) {
    let end = limit;
    const last = text.charCodeAt(end - 1);
    if (last >= 0xd800 && last <= 0xdbff) end -= 1;
    text = text.slice(0, end);
  }
  // 输入边界可能存在未配对高代理项；截断后如末尾仍是孤立高代理则丢弃。
  while (text.length > 0) {
    const tail = text.charCodeAt(text.length - 1);
    if (tail >= 0xd800 && tail <= 0xdbff) text = text.slice(0, -1);
    else break;
  }
  return text.trimEnd();
}

/** 与历史 PATCH 规范化兼容（trim / 4000 上限）且幂等的单条金句解析；空 id 或空 text 视为无效条目。 */
export function normalizeGoldenSnippetEntry(raw: unknown): GoldenSnippet | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const source = raw as Record<string, unknown>;
  if (typeof source.id !== "string" || typeof source.tag !== "string" || typeof source.text !== "string") return null;
  const id = source.id.slice(0, 200);
  const text = normalizeGoldenSnippetText(source.text, 4000);
  if (!id || !text) return null;
  return {
    id,
    tag: normalizeGoldenSnippetText(source.tag, 100),
    text,
    createdAt: typeof source.createdAt === "string" ? source.createdAt : new Date().toISOString(),
  };
}

/** 原 PATCH 整数组入参解析：格式非法（非数组、超 200、字段类型错误）返回 null。 */
export function parseGoldenSnippetsArray(raw: unknown): GoldenSnippet[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_GOLDEN_SNIPPETS) return null;
  const out: GoldenSnippet[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
    const source = entry as Record<string, unknown>;
    if (typeof source.id !== "string" || typeof source.tag !== "string" || typeof source.text !== "string") return null;
    const normalized = normalizeGoldenSnippetEntry(source);
    if (normalized) out.push(normalized);
  }
  return out;
}

/** 解析并校验 POST /api/settings 的 goldenSnippetsOp；错误分类供调用方映射本地化文案。 */
export function decodeGoldenSnippetsOperation(raw: unknown): GoldenSnippetsDecodeResult {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { error: "operation" };
  const source = raw as Record<string, unknown>;
  if (source.op === "add") {
    const snippet = normalizeGoldenSnippetEntry(source.snippet);
    if (!snippet) return { error: "format" };
    return { operation: { op: "add", snippet } };
  }
  if (source.op === "remove") {
    if (typeof source.id !== "string" || !source.id.trim()) return { error: "operation" };
    return { operation: { op: "remove", id: source.id.slice(0, 200) } };
  }
  return { error: "operation" };
}

/** 在最新金句数组上应用一次幂等操作，保持既有顺序与 200 上限。 */
export function applyGoldenSnippetsOperation(current: GoldenSnippet[], operation: GoldenSnippetsOperation): GoldenSnippet[] {
  const list = Array.isArray(current) ? current : [];
  if (operation.op === "add") {
    const snippet = operation.snippet;
    if (list.some((item) => item.id === snippet.id)) return list.slice();
    return [snippet, ...list].slice(0, MAX_GOLDEN_SNIPPETS);
  }
  return list.filter((item) => item.id !== operation.id);
}

/** 按规范化正文生成稳定版本后缀（FNV-1a 32 位）：同内容重试同 ID，正文改变得到新操作身份。 */
export function versionedSnippetId(prefix: string, rawText: string): string {
  const text = typeof rawText === "string" ? normalizeGoldenSnippetText(rawText, 4000) : "";
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${prefix}-${(hash >>> 0).toString(36)}`.slice(0, 200);
}
