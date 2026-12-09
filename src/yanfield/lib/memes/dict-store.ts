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

interface IndexedDictSource {
  filePath: string;
  mtimeMs: number;
  size: number;
  source: DictSourceFile;
  haystacks: string[];
  bigramIndex: Map<string, number[]>;
}

const sourceCache = new Map<string, IndexedDictSource>();
const DIR_STAT_TTL_MS = 500;
let dirCache: { dir: string; mtimeMs: number; checkedAt: number; jsonFiles: string[]; entries: IndexedDictSource[] } | null = null;

function buildIndexedSource(filePath: string, mtimeMs: number, size: number, source: DictSourceFile): IndexedDictSource {
  const n = source.items.length;
  const haystacks = new Array<string>(n);
  const bigramIndex = new Map<string, number[]>();
  for (let i = 0; i < n; i++) {
    const item = source.items[i];
    const hay = `${item.phrase} ${item.meaning} ${item.origin ?? ""} ${(item.tags ?? []).join(" ")}`.toLowerCase();
    haystacks[i] = hay;
    // 为长度 >= 2 的子串检索建立去重 2-gram 倒排索引，将扫描复杂度从 O(N) 降到 O(命中候选集)
    const seen = new Set<string>();
    for (let j = 0; j + 1 < hay.length; j++) {
      const bg = hay.slice(j, j + 2);
      if (seen.has(bg)) continue;
      seen.add(bg);
      let list = bigramIndex.get(bg);
      if (!list) {
        list = [];
        bigramIndex.set(bg, list);
      }
      list.push(i);
    }
  }
  return { filePath, mtimeMs, size, source, haystacks, bigramIndex };
}

function readIndexedSource(sourceId: string): IndexedDictSource | null {
  const file = fileOf(sourceId);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(file);
  } catch {
    sourceCache.delete(file);
    return null;
  }
  const cached = sourceCache.get(file);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as DictSourceFile;
    if (!parsed || !Array.isArray(parsed.items)) {
      sourceCache.delete(file);
      return null;
    }
    const indexed = buildIndexedSource(file, stat.mtimeMs, stat.size, parsed);
    sourceCache.set(file, indexed);
    return indexed;
  } catch {
    sourceCache.delete(file);
    return null;
  }
}

function listIndexedSources(): IndexedDictSource[] {
  const dir = dictDir();
  const now = Date.now();
  if (dirCache && dirCache.dir === dir && now - dirCache.checkedAt < DIR_STAT_TTL_MS) {
    return dirCache.entries;
  }
  let dirStat: fs.Stats;
  try {
    dirStat = fs.statSync(dir);
  } catch {
    dirCache = null;
    return [];
  }
  const jsonFiles =
    dirCache && dirCache.dir === dir && dirCache.mtimeMs === dirStat.mtimeMs
      ? dirCache.jsonFiles
      : fs.readdirSync(dir).filter((name) => name.endsWith(".json"));
  const out: IndexedDictSource[] = [];
  for (const name of jsonFiles) {
    const indexed = readIndexedSource(name.replace(/\.json$/, ""));
    if (indexed) out.push(indexed);
  }
  dirCache = { dir, mtimeMs: dirStat.mtimeMs, checkedAt: now, jsonFiles, entries: out };
  return out;
}

/** 读取某源缓存；不存在或损坏时返回 null（不抛错）。 */
export function readSource(sourceId: string): DictSourceFile | null {
  return readIndexedSource(sourceId)?.source ?? null;
}

export function listSources(): DictSourceFile[] {
  return listIndexedSources().map((entry) => entry.source);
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
  const targetFile = fileOf(sourceId);
  fs.writeFileSync(targetFile, JSON.stringify(payload), "utf8");
  try {
    const st = fs.statSync(targetFile);
    sourceCache.set(targetFile, buildIndexedSource(targetFile, st.mtimeMs, st.size, payload));
  } catch {
    sourceCache.delete(targetFile);
  }
  dirCache = null;
  return { added, updated, total: items.length };
}

/** 清空某源缓存，返回被删除的条数。 */
export function clearSource(sourceId: string): number {
  const existing = readSource(sourceId);
  const file = fileOf(sourceId);
  if (fs.existsSync(file)) fs.rmSync(file);
  sourceCache.delete(file);
  dirCache = null;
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
  const indexedSources = listIndexedSources();
  const bySource: Record<string, number> = {};
  for (const entry of indexedSources) bySource[entry.source.sourceId] = entry.source.items.length;

  const keyword = (input.q ?? "").trim().toLowerCase();
  const page = Math.max(1, input.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, input.pageSize ?? 20));
  const offset = (page - 1) * pageSize;
  const pageItems: DictEntry[] = [];
  let total = 0;

  for (const entry of indexedSources) {
    const source = entry.source;
    if (input.sourceId && source.sourceId !== input.sourceId) continue;
    const items = source.items;

    // 长度 >= 2 的关键字先用最稀疏的 2-gram 倒排列表缩小候选集，再做精确子串复核
    let candidateIndices: number[] | null = null;
    if (keyword.length >= 2) {
      let shortest: number[] | undefined;
      for (let j = 0; j + 1 < keyword.length; j++) {
        const list = entry.bigramIndex.get(keyword.slice(j, j + 2));
        if (!list) {
          shortest = [];
          break;
        }
        if (!shortest || list.length < shortest.length) shortest = list;
      }
      candidateIndices = shortest ?? [];
    }

    if (candidateIndices !== null) {
      for (let k = 0; k < candidateIndices.length; k++) {
        const idx = candidateIndices[k];
        const item = items[idx];
        if (input.hideSensitive && (item.profanity === true || item.offense === true)) continue;
        if (input.category && item.category !== input.category) continue;
        if (keyword.length > 2 && !entry.haystacks[idx].includes(keyword)) continue;
        if (total >= offset && pageItems.length < pageSize) pageItems.push(item);
        total += 1;
      }
    } else if (!keyword && !input.hideSensitive && !input.category) {
      // 无过滤条件时 O(1) 跳段切片
      if (pageItems.length < pageSize && offset < total + items.length) {
        const localStart = Math.max(0, offset - total);
        const need = pageSize - pageItems.length;
        for (let i = localStart; i < items.length && pageItems.length < pageSize && i < localStart + need; i++) {
          pageItems.push(items[i]);
        }
      }
      total += items.length;
    } else {
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (input.hideSensitive && (item.profanity === true || item.offense === true)) continue;
        if (input.category && item.category !== input.category) continue;
        if (keyword && !entry.haystacks[i].includes(keyword)) continue;
        if (total >= offset && pageItems.length < pageSize) pageItems.push(item);
        total += 1;
      }
    }
  }

  return {
    items: pageItems,
    total,
    bySource,
    sources: indexedSources.map((entry) => ({
      sourceId: entry.source.sourceId,
      sourceName: entry.source.sourceName,
      count: entry.source.items.length,
      updatedAt: entry.source.updatedAt,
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
