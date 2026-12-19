/**
 * 工作区仓储：写作统计总览、闪念收件箱与跨实体全文检索。
 *
 * 闪念的持久化与行解码统一走 shared 里的声明式表描述；统计与检索保留针对性 SQL，
 * 但改为一处聚合、表清单驱动的 LIKE 回退，避免每条语句都是独立手写模板。
 */
import { all, get, nowIso, type Row } from "../db";
import { currentStreak, fillDailySeries } from "../stats/trends";
import type { DashboardStats, SearchResult, SparkNote } from "../types";
import { uid } from "../ui/cn";
import { getEffectiveAiPricing } from "./ai";
import { getChapter, getNovel, listNovels } from "./manuscript";
import { localDayRange, tokenBucket } from "./metrics";
import { makeTable, n, pickEnum, s } from "./shared";

const SPARK_SOURCES = ["manual", "voice", "import"] as const;

const sparkNotes = makeTable<SparkNote>({
  table: "spark_notes",
  fields: ["id", "novelId", "chapterId", "content", "source", "status", "createdAt", "updatedAt"],
  nullableText: ["novelId", "chapterId"],
  readers: {
    source: (raw) => pickEnum(raw, ["voice", "import"], "manual"),
    status: (raw) => pickEnum(raw, ["converted", "done"], "inbox"),
  },
});

/* ============================== 字数统计 ============================== */

export function getStats(): DashboardStats {
  const totals = get<Row>(
    `SELECT
       (SELECT COALESCE(SUM(word_count), 0) FROM chapters) AS words,
       (SELECT COUNT(*) FROM chapters) AS chapters,
       (SELECT COUNT(*) FROM chapters WHERE status = 'done') AS finished,
       (SELECT COUNT(*) FROM novels) AS books,
       (SELECT COUNT(*) FROM ai_logs) AS calls`,
  );
  const totalWords = n(totals?.words);
  const chapterCount = n(totals?.chapters);
  const doneChapters = n(totals?.finished);
  const novelCount = n(totals?.books);
  const aiCalls = n(totals?.calls);

  const today = new Date().toISOString().slice(0, 10);
  const todayWords = n(
    get<{ v: unknown }>("SELECT COALESCE(words, 0) AS v FROM word_snapshots WHERE date = ?", [today])?.v,
  );

  const snapshotRows = all<Row>(
    "SELECT words, date, ai_tokens FROM word_snapshots ORDER BY date DESC LIMIT 365",
  );
  const snapshotPoints = snapshotRows.map((row) => ({ date: s(row.date), words: n(row.words) }));
  const weekWords = fillDailySeries(snapshotPoints, today, 7).reduce((sum, point) => sum + point.words, 0);

  const allTokens = tokenBucket("");
  const range = localDayRange();
  const todayAi = tokenBucket("WHERE created_at >= ? AND created_at < ?", [range.start, range.end]);
  const tokenByDay = new Map(snapshotRows.map((row) => [s(row.date), n(row.ai_tokens)]));

  const daily = fillDailySeries(snapshotPoints, today, 14).map((point) => ({
    ...point,
    aiTokens: tokenByDay.get(point.date) ?? 0,
  }));
  const streakDays = currentStreak(fillDailySeries(snapshotPoints, today, 365));

  return {
    aiPricing: getEffectiveAiPricing(),
    totalWords,
    recentNovels: listNovels()
      .slice(0, 4)
      .map((nv) => ({
        wordGoal: nv.wordGoal,
        coverKey: nv.coverKey,
        title: nv.title,
        updatedAt: nv.updatedAt,
        genre: nv.genre,
        id: nv.id,
      })),
    todayWords,
    chapterCount,
    weekWords,
    doneChapters,
    novelCount,
    daily,
    aiCalls,
    aiTokens: allTokens.promptTokens + allTokens.completionTokens,
    aiPromptTokens: allTokens.promptTokens,
    aiCompletionTokens: allTokens.completionTokens,
    streakDays,
    todayAiCalls: todayAi.calls,
    todayPromptTokens: todayAi.promptTokens,
    todayCompletionTokens: todayAi.completionTokens,
    aiCachedInputTokens: allTokens.cachedInputTokens,
    aiCacheReportedInputTokens: allTokens.cacheReportedInputTokens,
    todayCachedInputTokens: todayAi.cachedInputTokens,
    todayCacheReportedInputTokens: todayAi.cacheReportedInputTokens,
  };
}

/* ============================== 闪念收件箱 ============================== */

export function listSparkNotes(novelId?: string | null): SparkNote[] {
  const order = "updated_at DESC";
  return novelId
    ? sparkNotes.where("novel_id = ? OR novel_id IS NULL", [novelId], order, 500)
    : sparkNotes.list(order, 500);
}

export function getSparkNote(id: string): SparkNote | undefined {
  return sparkNotes.byId(id);
}

function ensureSparkScope(novelId: string | null, chapterId: string | null): void {
  if (novelId && !getNovel(novelId)) throw new Error("作品不存在");
  if (chapterId && (!novelId || getChapter(chapterId)?.novelId !== novelId)) throw new Error("章节不属于该作品");
}

export function createSparkNote(input: {
  content: string;
  novelId?: string | null;
  chapterId?: string | null;
  source?: SparkNote["source"];
}): SparkNote {
  const content = input.content.trim().slice(0, 20000);
  if (!content) throw new Error("闪念内容不能为空");
  const novelId = input.novelId ?? null;
  const chapterId = input.chapterId ?? null;
  ensureSparkScope(novelId, chapterId);
  const stamp = nowIso();
  const id = uid("spark");
  sparkNotes.insert({
    id,
    novelId,
    chapterId,
    content,
    source: pickEnum(input.source, SPARK_SOURCES, "manual"),
    status: "inbox",
    createdAt: stamp,
    updatedAt: stamp,
  });
  return sparkNotes.byId(id) as SparkNote;
}

export function updateSparkNote(
  id: string,
  data: Partial<Pick<SparkNote, "content" | "novelId" | "chapterId" | "status">>,
  expectedUpdatedAt?: string,
): SparkNote {
  const current = sparkNotes.byId(id);
  if (!current) throw new Error("闪念不存在");
  if (expectedUpdatedAt && current.updatedAt !== expectedUpdatedAt) {
    throw new Error("闪念已被其他操作修改，请刷新后重试");
  }
  const novelId = data.novelId === undefined ? current.novelId : data.novelId;
  const chapterId = data.chapterId === undefined ? current.chapterId : data.chapterId;
  ensureSparkScope(novelId, chapterId);
  const content = data.content === undefined ? current.content : data.content.trim().slice(0, 20000);
  if (!content) throw new Error("闪念内容不能为空");
  const status = pickEnum(data.status, ["converted", "done"], "inbox");
  sparkNotes.update(id, { novelId, chapterId, content, status });
  return sparkNotes.byId(id) as SparkNote;
}

export function deleteSparkNote(id: string): void {
  sparkNotes.delete(id);
}

/* ============================== 全文检索 ============================== */

const stripMarkup = (text: string): string =>
  text
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 180);

interface LikeSource {
  table: string;
  select: string;
  filter: string;
  limit: number;
  scopeColumn: "id" | "novel_id" | null;
  toResult: (row: Row) => SearchResult;
}

const hit = (
  type: SearchResult["type"],
  id: string,
  novelId: string,
  title: string,
  snippet: string,
  chapterId?: string,
): SearchResult => ({
  snippet,
  title,
  novelId,
  id,
  type,
  ...(chapterId === undefined ? {} : { chapterId }),
});

const LIKE_SOURCES: readonly LikeSource[] = [
  {
    table: "novels",
    select: "synopsis, id, title",
    filter: "title LIKE ? OR synopsis LIKE ?",
    limit: 10,
    scopeColumn: "id",
    toResult: (r) => hit("novel", s(r.id), s(r.id), s(r.title), stripMarkup(s(r.synopsis))),
  },
  {
    table: "chapters",
    select: "id, novel_id, title, substr(content, 1, 240) AS c",
    filter: "title LIKE ? OR content LIKE ?",
    limit: 15,
    scopeColumn: "novel_id",
    toResult: (r) => {
      const id = s(r.id);
      return hit("chapter", id, s(r.novel_id), s(r.title), stripMarkup(s(r.c)), id);
    },
  },
  {
    table: "characters",
    select: "identity, name, id, novel_id",
    filter: "name LIKE ? OR identity LIKE ?",
    limit: 10,
    scopeColumn: "novel_id",
    toResult: (r) => hit("character", s(r.id), s(r.novel_id), s(r.name), stripMarkup(s(r.identity))),
  },
  {
    table: "world_settings",
    select: "id, novel_id, title, summary",
    filter: "title LIKE ? OR summary LIKE ?",
    limit: 10,
    scopeColumn: "novel_id",
    toResult: (r) => hit("world", s(r.id), s(r.novel_id), s(r.title), stripMarkup(s(r.summary))),
  },
  {
    table: "locations",
    select: "summary, id, novel_id, name",
    filter: "name LIKE ? OR summary LIKE ? OR aliases LIKE ?",
    limit: 10,
    scopeColumn: "novel_id",
    toResult: (r) => hit("location", s(r.id), s(r.novel_id), s(r.name), stripMarkup(s(r.summary))),
  },
  {
    table: "foreshadows",
    select: "id, novel_id, title, description",
    filter: "title LIKE ? OR description LIKE ?",
    limit: 10,
    scopeColumn: "novel_id",
    toResult: (r) => hit("foreshadow", s(r.id), s(r.novel_id), s(r.title), stripMarkup(s(r.description))),
  },
  {
    table: "story_archives",
    select: "chapter_title, id, novel_id, chapter_summary",
    filter: "chapter_summary LIKE ?",
    limit: 10,
    scopeColumn: "novel_id",
    toResult: (r) => hit("archive", s(r.id), s(r.novel_id), s(r.chapter_title), stripMarkup(s(r.chapter_summary))),
  },
];

function searchByFts(query: string, novelId?: string): SearchResult[] {
  const match = `"${query.replace(/"/g, '""')}"`;
  const scope = novelId ? " AND novel_id = ?" : "";
  const params: unknown[] = [match];
  if (novelId) params.push(novelId);
  const rows = all<Row>(
    `SELECT content, novel_id, type, entity_id, title,
            snippet(yanfield_fts, 4, '[', ']', '…', 24) AS hit
       FROM yanfield_fts
      WHERE yanfield_fts MATCH ?${scope}
      ORDER BY bm25(yanfield_fts)
      LIMIT 40`,
    params,
  );
  return rows.map((row) => {
    const type = s(row.type) as SearchResult["type"];
    const id = s(row.entity_id);
    return hit(
      type,
      id,
      s(row.novel_id),
      s(row.title),
      stripMarkup(s(row.hit) || s(row.content)),
      type === "chapter" ? id : undefined,
    );
  });
}

function searchByLike(query: string, novelId?: string): SearchResult[] {
  const like = `%${query.replace(/[%_]/g, "")}%`;
  const hits: SearchResult[] = [];
  for (const source of LIKE_SOURCES) {
    const slots = (source.filter.match(/\?/g) ?? []).length;
    const params: unknown[] = new Array(slots).fill(like);
    if (novelId && source.scopeColumn) params.push(novelId);
    const scope = novelId && source.scopeColumn ? ` AND ${source.scopeColumn} = ?` : "";
    const rows = all<Row>(
      `SELECT ${source.select} FROM ${source.table} WHERE (${source.filter})${scope} LIMIT ${source.limit}`,
      params,
    );
    for (const row of rows) hits.push(source.toResult(row));
  }
  return hits.slice(0, 40);
}

export function search(q: string, novelId?: string): SearchResult[] {
  const query = q.trim();
  if (!query) return [];
  return query.length >= 3 ? searchByFts(query, novelId) : searchByLike(query, novelId);
}
