/**
 * 全本地统一词典存储层（userData/meme-dicts/*.json）。
 *
 * 硬约束：
 * - 所有拉取下来的词典数据只落本地只读缓存文件，**绝不自动写入 SQLite memes 表**；
 *   只有作者手动点「收入梗库」才入库。
 * - 复用现有 v19 Schema，不新增任何表结构。
 * - 严禁定时自动拉取：所有写入均由作者手动触发的拉取动作产生。
 */
import fs from "node:fs";
import path from "node:path";
import { getDbPath } from "@/lib/db/path";

export interface DictEntry {
  id: string;
  sourceId: string;
  sourceName: string;
  phrase: string;
  meaning: string;
  origin?: string;
  examples?: string[];
  tags?: string[];
  category?: string;
  year?: string;
  sourceUrl?: string;
  profanity?: boolean;
  offense?: boolean;
}

export interface DictSourceFile {
  sourceId: string;
  sourceName: string;
  updatedAt: string;
  count: number;
  meta?: Record<string, unknown>;
  items: DictEntry[];
}

/** 缓存目录：与数据库同级的 meme-dicts/。 */
export function dictDir(): string {
  return path.join(path.dirname(getDbPath()), "meme-dicts");
}

function fileOf(sourceId: string): string {
  const safe = sourceId.replace(/[^a-zA-Z0-9_-]/g, "_");
  return path.join(dictDir(), `${safe}.json`);
}

function ensureDir(): void {
  fs.mkdirSync(dictDir(), { recursive: true });
}

/** 读取某源缓存；不存在或损坏时返回 null（不抛错）。 */
export function readSource(sourceId: string): DictSourceFile | null {
  const file = fileOf(sourceId);
  if (!fs.existsSync(file)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as DictSourceFile;
    if (!parsed || !Array.isArray(parsed.items)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function listSources(): DictSourceFile[] {
  const dir = dictDir();
  if (!fs.existsSync(dir)) return [];
  const out: DictSourceFile[] = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith(".json")) continue;
    const parsed = readSource(name.replace(/\.json$/, ""));
    if (parsed) out.push(parsed);
  }
  return out;
}

/**
 * 合并写入某源缓存：按 phrase 去重增量合并。
 * `overwrite=true` 时整体覆盖（刷新）；返回新增/更新条数。
 */
export function mergeSource(
  sourceId: string,
  sourceName: string,
  incoming: Array<Omit<DictEntry, "id" | "sourceId" | "sourceName">>,
  options: { overwrite?: boolean; meta?: Record<string, unknown> } = {},
): { added: number; updated: number; total: number } {
  ensureDir();
  const existing = options.overwrite ? null : readSource(sourceId);
  const byPhrase = new Map<string, DictEntry>();
  for (const item of existing?.items ?? []) byPhrase.set(item.phrase, item);

  let added = 0;
  let updated = 0;
  for (const raw of incoming) {
    const phrase = (raw.phrase ?? "").trim();
    if (!phrase) continue;
    const prev = byPhrase.get(phrase);
    const entry: DictEntry = {
      id: `${sourceId}:${phrase}`,
      sourceId,
      sourceName,
      phrase,
      meaning: (raw.meaning ?? "").trim(),
      origin: raw.origin,
      examples: raw.examples,
      tags: raw.tags,
      category: raw.category,
      year: raw.year,
      sourceUrl: raw.sourceUrl,
      profanity: raw.profanity,
      offense: raw.offense,
    };
    if (!prev) added += 1;
    else if (JSON.stringify(prev) !== JSON.stringify(entry)) updated += 1;
    else continue;
    byPhrase.set(phrase, entry);
  }

  const items = [...byPhrase.values()];
  const payload: DictSourceFile = {
    sourceId,
    sourceName,
    updatedAt: new Date().toISOString(),
    count: items.length,
    meta: options.meta,
    items,
  };
  fs.writeFileSync(fileOf(sourceId), JSON.stringify(payload), "utf8");
  return { added, updated, total: items.length };
}

/** 清空某源缓存，返回被删除的条数。 */
export function clearSource(sourceId: string): number {
  const existing = readSource(sourceId);
  const file = fileOf(sourceId);
  if (fs.existsSync(file)) fs.rmSync(file);
  return existing?.items.length ?? 0;
}

/** 全本地检索：跨源合并 + 过滤 + 分页。 */
export function searchLocal(input: {
  q?: string;
  sourceId?: string;
  category?: string;
  hideSensitive?: boolean;
  page?: number;
  pageSize?: number;
}): { items: DictEntry[]; total: number; bySource: Record<string, number>; sources: Array<{ sourceId: string; sourceName: string; count: number; updatedAt: string }> } {
  const sources = listSources();
  const bySource: Record<string, number> = {};
  for (const source of sources) bySource[source.sourceId] = source.items.length;

  const keyword = (input.q ?? "").trim().toLowerCase();
  const merged: DictEntry[] = [];
  for (const source of sources) {
    if (input.sourceId && source.sourceId !== input.sourceId) continue;
    for (const item of source.items) {
      if (input.hideSensitive && (item.profanity === true || item.offense === true)) continue;
      if (input.category && item.category !== input.category) continue;
      if (keyword) {
        const hay = `${item.phrase} ${item.meaning} ${item.origin ?? ""} ${(item.tags ?? []).join(" ")}`.toLowerCase();
        if (!hay.includes(keyword)) continue;
      }
      merged.push(item);
    }
  }

  const page = Math.max(1, input.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, input.pageSize ?? 20));
  return {
    items: merged.slice((page - 1) * pageSize, page * pageSize),
    total: merged.length,
    bySource,
    sources: sources.map((source) => ({
      sourceId: source.sourceId,
      sourceName: source.sourceName,
      count: source.items.length,
      updatedAt: source.updatedAt,
    })),
  };
}

/** 精确判断某词条是否已在本地未删 memes 表中（去首尾空白后精确匹配，避免宽松误判）。 */
export function isAlreadyImported(phrases: string[], existingPhrases: Iterable<string>): Set<string> {
  const normalized = new Set<string>();
  for (const phrase of existingPhrases) normalized.add(String(phrase).trim());
  const hit = new Set<string>();
  for (const phrase of phrases) {
    if (normalized.has(String(phrase).trim())) hit.add(phrase);
  }
  return hit;
}
