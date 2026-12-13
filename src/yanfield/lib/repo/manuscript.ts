/**
 * 作品 / 卷 / 章节 / 三级大纲 仓储
 */
import { all, get, nowIso, parseJson, run, toJson, tx, type Row } from "../db";
import { hasBookMemoryDb, hasBookWorkspace, removeBookWorkspaceDir } from "../memory/db";
import { writeChapterMarkdown } from "../memory/disk-writer";
import { stripHtmlToPlainText } from "../memory/markdown";
import {
  deleteMemoryChapterIfIndexed,
  notifyMemoryChapterContentEditedIfIndexed,
  reorderMemoryChapters,
  upsertMemoryChapter,
} from "../memory/repo";
import type {
  Chapter,
  ChapterBlueprint,
  ChapterStatus,
  ID,
  Novel,
  NovelOutline,
  NovelStatus,
  Volume,
  VolumeOutline,
} from "../types";
import { countWords, uid } from "../ui/cn";
import { recordWordDelta } from "./metrics";
import { n, patch, s } from "./shared";

/* ============================== 作品 ============================== */

const NOVEL_COLS: Record<string, string> = {
  title: "title",
  subtitle: "subtitle",
  author: "author",
  genre: "genre",
  tags: "tags",
  synopsis: "synopsis",
  coverKey: "cover_key",
  status: "status",
  wordGoal: "word_goal",
  targetChapters: "target_chapters",
  styleGuide: "style_guide",
  pov: "pov",
  forbiddenWords: "forbidden_words",
};

function novelFromRow(r: Row): Novel {
  return {
    id: s(r.id),
    title: s(r.title),
    subtitle: s(r.subtitle),
    author: s(r.author),
    genre: s(r.genre, "玄幻"),
    tags: parseJson<string[]>(r.tags, []),
    synopsis: s(r.synopsis),
    coverKey: s(r.cover_key, "ink"),
    status: s(r.status, "draft") as NovelStatus,
    wordGoal: n(r.word_goal, 1000000),
    targetChapters: n(r.target_chapters, 300),
    styleGuide: s(r.style_guide),
    pov: s(r.pov),
    forbiddenWords: parseJson<string[]>(r.forbidden_words, []),
    createdAt: s(r.created_at),
    updatedAt: s(r.updated_at),
    lastOpenedAt: r.last_opened_at ? s(r.last_opened_at) : null,
  };
}

export type CreateNovelInput = { title: string; id?: string } & Partial<Omit<Novel, "id" | "createdAt" | "updatedAt" | "lastOpenedAt">>;

export function listNovels(): Novel[] {
  return all<Row>("SELECT * FROM novels ORDER BY COALESCE(last_opened_at, updated_at) DESC").map(novelFromRow);
}

export function getNovel(id: ID): Novel | undefined {
  const row = get<Row>("SELECT * FROM novels WHERE id = ?", [id]);
  return row ? novelFromRow(row) : undefined;
}

export function createNovel(input: CreateNovelInput): Novel {
  const now = nowIso();
  const id = input.id ?? uid("nov");
  const data: Novel = {
    id,
    title: input.title || "未命名作品",
    subtitle: input.subtitle ?? "",
    author: input.author ?? "",
    genre: input.genre ?? "玄幻",
    tags: input.tags ?? [],
    synopsis: input.synopsis ?? "",
    coverKey: input.coverKey ?? "ink",
    status: input.status ?? "draft",
    wordGoal: input.wordGoal ?? 1000000,
    targetChapters: input.targetChapters ?? 300,
    styleGuide: input.styleGuide ?? "",
    pov: input.pov ?? "第三人称",
    forbiddenWords: input.forbiddenWords ?? [],
    createdAt: now,
    updatedAt: now,
    lastOpenedAt: now,
  };
  run(
    `INSERT INTO novels (id,title,subtitle,author,genre,tags,synopsis,cover_key,status,word_goal,target_chapters,style_guide,pov,forbidden_words,created_at,updated_at,last_opened_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [data.id, data.title, data.subtitle, data.author, data.genre, toJson(data.tags), data.synopsis, data.coverKey, data.status, data.wordGoal, data.targetChapters, data.styleGuide, data.pov, toJson(data.forbiddenWords), now, now, now],
  );
  return data;
}

export function updateNovel(id: ID, data: Partial<Novel>): Novel {
  patch("novels", id, NOVEL_COLS, data as Record<string, unknown>, ["tags", "forbiddenWords"]);
  const next = getNovel(id);
  if (!next) throw new Error(`novel not found: ${id}`);
  return next;
}

export function deleteNovel(id: ID): void {
  run("DELETE FROM novels WHERE id = ?", [id]);
  removeBookWorkspaceDir(id);
}

export function touchNovel(id: ID): void {
  run("UPDATE novels SET last_opened_at = ? WHERE id = ?", [nowIso(), id]);
}

/* ============================== 卷 ============================== */

const VOLUME_COLS: Record<string, string> = { title: "title", summary: "summary", orderIndex: "order_index" };

function volumeFromRow(r: Row): Volume {
  return {
    id: s(r.id),
    novelId: s(r.novel_id),
    title: s(r.title),
    summary: s(r.summary),
    orderIndex: n(r.order_index),
    createdAt: s(r.created_at),
    updatedAt: s(r.updated_at),
  };
}

export function listVolumes(novelId: ID): Volume[] {
  return all<Row>("SELECT * FROM volumes WHERE novel_id = ? ORDER BY order_index, created_at", [novelId]).map(volumeFromRow);
}

export function getVolume(id: ID): Volume | undefined {
  const row = get<Row>("SELECT * FROM volumes WHERE id = ?", [id]);
  return row ? volumeFromRow(row) : undefined;
}

export function createVolume(
  novelId: ID,
  input: Partial<Pick<Volume, "title" | "summary" | "orderIndex">> & { id?: string } = {},
): Volume {
  const now = nowIso();
  const count = n(get<{ c: number }>("SELECT COUNT(*) AS c FROM volumes WHERE novel_id = ?", [novelId])?.c);
  const vol: Volume = {
    id: input.id ?? uid("vol"),
    novelId,
    title: input.title?.trim() || `第 ${count + 1} 卷`,
    summary: input.summary ?? "",
    orderIndex: input.orderIndex ?? count,
    createdAt: now,
    updatedAt: now,
  };
  run("INSERT INTO volumes (id,novel_id,title,summary,order_index,created_at,updated_at) VALUES (?,?,?,?,?,?,?)", [
    vol.id, vol.novelId, vol.title, vol.summary, vol.orderIndex, now, now,
  ]);
  return vol;
}

/**
 * 把一卷插到同书的目标位置，并重排全部 order_index。
 * 只改一行 order_index 会和邻居撞号，按 created_at 再排时上下移等于没动。
 */
export function moveVolume(id: ID, orderIndex: number): Volume {
  const current = getVolume(id);
  if (!current) throw new Error(`volume not found: ${id}`);
  const siblings = all<Row>(
    "SELECT id FROM volumes WHERE novel_id = ? AND id <> ? ORDER BY order_index, created_at",
    [current.novelId, id],
  ).map((row) => s(row.id));
  const index = Math.max(0, Math.min(Math.round(orderIndex), siblings.length));
  siblings.splice(index, 0, id);
  const now = nowIso();
  tx(() => {
    siblings.forEach((volumeId, position) => {
      run("UPDATE volumes SET order_index = ?, updated_at = ? WHERE id = ?", [position, now, volumeId]);
    });
  });
  const next = getVolume(id);
  if (!next) throw new Error(`volume not found: ${id}`);
  if (hasBookWorkspace(current.novelId)) {
    syncNovelChaptersOrderToMemoryWorkspace(current.novelId);
  }
  return next;
}

export function updateVolume(id: ID, data: Partial<Volume>): Volume {
  const { orderIndex, ...rest } = data;
  if (Object.values(rest).some((value) => value !== undefined)) {
    patch("volumes", id, VOLUME_COLS, rest as Record<string, unknown>);
  }
  if (typeof orderIndex === "number" && Number.isFinite(orderIndex)) {
    return moveVolume(id, orderIndex);
  }
  const next = getVolume(id);
  if (!next) throw new Error(`volume not found: ${id}`);
  return next;
}

export function deleteVolume(id: ID): void {
  const current = getVolume(id);
  run("DELETE FROM volumes WHERE id = ?", [id]);
  if (current && hasBookWorkspace(current.novelId)) {
    syncNovelChaptersOrderToMemoryWorkspace(current.novelId);
  }
}

/* ============================== 章 ============================== */

const CHAPTER_COLS: Record<string, string> = {
  title: "title",
  content: "content",
  summary: "summary",
  status: "status",
  orderIndex: "order_index",
  wordCount: "word_count",
  notes: "notes",
  volumeId: "volume_id",
};

function chapterFromRow(r: Row): Chapter {
  return {
    id: s(r.id),
    novelId: s(r.novel_id),
    volumeId: r.volume_id ? s(r.volume_id) : null,
    title: s(r.title),
    content: s(r.content),
    summary: s(r.summary),
    status: s(r.status, "draft") as ChapterStatus,
    orderIndex: n(r.order_index),
    wordCount: n(r.word_count),
    notes: s(r.notes),
    createdAt: s(r.created_at),
    updatedAt: s(r.updated_at),
  };
}

// List views must not read or serialize every chapter body in a long novel.
const CHAPTER_SUMMARY_COLUMNS = "id, novel_id, volume_id, title, summary, status, order_index, word_count, notes, created_at, updated_at";

export function listChapters(novelId: ID, includeContent = true): Chapter[] {
  const columns = includeContent ? "*" : CHAPTER_SUMMARY_COLUMNS;
  return all<Row>(`SELECT ${columns} FROM chapters WHERE novel_id = ? ORDER BY order_index, created_at`, [novelId]).map(chapterFromRow);
}

export function getChapter(id: ID): Chapter | undefined {
  const row = get<Row>("SELECT * FROM chapters WHERE id = ?", [id]);
  return row ? chapterFromRow(row) : undefined;
}

export function getChaptersByIds(ids: ID[]): Chapter[] {
  if (ids.length === 0) return [];
  const marks = ids.map(() => "?").join(",");
  return all<Row>(`SELECT * FROM chapters WHERE id IN (${marks}) ORDER BY order_index`, ids).map(chapterFromRow);
}

function syncNovelChaptersOrderToMemoryWorkspace(novelId: ID): void {
  if (!hasBookWorkspace(novelId)) return;
  const tree = getNovelTree(novelId, true);
  if (!tree) return;
  const flat: Array<{ chapter: Chapter; seqOrder: number; volumeNo: number }> = [];
  let seq = 0;
  tree.volumes.forEach((vol, vIdx) => {
    const volumeNo = vIdx + 1;
    for (const chapter of vol.chapters) {
      seq += 1;
      flat.push({ chapter, seqOrder: seq, volumeNo });
    }
  });
  const looseVolNo = Math.max(1, tree.volumes.length + (tree.looseChapters.length > 0 ? 1 : 0));
  for (const chapter of tree.looseChapters) {
    seq += 1;
    flat.push({ chapter, seqOrder: seq, volumeNo: looseVolNo });
  }

  if (hasBookMemoryDb(novelId)) {
    const targetIds = new Set(flat.map((item) => item.chapter.id));
    for (const item of flat) {
      upsertMemoryChapter(novelId, {
        id: item.chapter.id,
        seqOrder: item.seqOrder,
        volumeNo: item.volumeNo,
        title: item.chapter.title,
        bodyText: stripHtmlToPlainText(item.chapter.content),
        wordCount: item.chapter.wordCount,
      });
    }
    if (flat.length > 0) {
      reorderMemoryChapters(
        novelId,
        flat.filter((i) => targetIds.has(i.chapter.id)).map((i) => i.chapter.id),
      );
    }
    return;
  }

  for (const item of flat) {
    writeChapterMarkdown(novelId, {
      id: item.chapter.id,
      seqOrder: item.seqOrder,
      volumeNo: item.volumeNo,
      title: item.chapter.title,
      bodyText: stripHtmlToPlainText(item.chapter.content),
    });
  }
}

export function createChapter(
  novelId: ID,
  input: { title?: string; volumeId?: ID | null; orderIndex?: number; content?: string; id?: string } = {},
  options: { trackWriting?: boolean; skipMemorySync?: boolean } = {},
): Chapter {
  const now = nowIso();
  const siblings = input.volumeId
    ? all<Row>("SELECT * FROM chapters WHERE volume_id = ? ORDER BY order_index", [input.volumeId])
    : all<Row>("SELECT * FROM chapters WHERE novel_id = ? ORDER BY order_index", [novelId]);
  const count = siblings.length;
  const chapter: Chapter = {
    id: input.id ?? uid("ch"),
    novelId,
    volumeId: input.volumeId ?? null,
    title: input.title?.trim() || `第 ${count + 1} 章`,
    content: input.content ?? "",
    summary: "",
    status: "draft",
    orderIndex: input.orderIndex ?? count,
    wordCount: countWords(input.content ?? ""),
    notes: "",
    createdAt: now,
    updatedAt: now,
  };
  restoreChapter(chapter, { skipMemorySync: options.skipMemorySync });
  if (options.trackWriting !== false && chapter.wordCount) recordWordDelta(chapter.wordCount, novelId);
  return chapter;
}

export function restoreChapter(chapter: Chapter, options: { skipMemorySync?: boolean } = {}): void {
  run(
    `INSERT INTO chapters (id,novel_id,volume_id,title,content,summary,status,order_index,word_count,notes,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    [chapter.id, chapter.novelId, chapter.volumeId, chapter.title, chapter.content, chapter.summary, chapter.status, chapter.orderIndex, chapter.wordCount, chapter.notes, chapter.createdAt, chapter.updatedAt],
  );
  if (!options.skipMemorySync && hasBookWorkspace(chapter.novelId)) {
    syncNovelChaptersOrderToMemoryWorkspace(chapter.novelId);
  }
}

function nextChapterStamp(previous: string): string {
  const previousMs = Date.parse(previous);
  return Number.isFinite(previousMs)
    ? new Date(Math.max(Date.now(), previousMs + 1)).toISOString()
    : nowIso();
}

export function updateChapter(id: ID, data: Partial<Chapter>, options: { skipMemorySync?: boolean } = {}): Chapter {
  const current = getChapter(id);
  if (!current) throw new Error(`chapter not found: ${id}`);
  patch("chapters", id, CHAPTER_COLS, data as Record<string, unknown>, [], true, nextChapterStamp(current.updatedAt));
  const next = getChapter(id);
  if (!next) throw new Error(`chapter not found: ${id}`);
  if (next.wordCount !== current.wordCount) recordWordDelta(next.wordCount - current.wordCount, current.novelId);
  if (!options.skipMemorySync && hasBookWorkspace(next.novelId)) {
    if (data.orderIndex !== undefined || data.volumeId !== undefined) {
      syncNovelChaptersOrderToMemoryWorkspace(next.novelId);
    } else if (data.content !== undefined || data.title !== undefined) {
      if (hasBookMemoryDb(next.novelId)) {
        notifyMemoryChapterContentEditedIfIndexed(next.novelId, next.id, next.content, next.title);
      } else {
        syncNovelChaptersOrderToMemoryWorkspace(next.novelId);
      }
    }
  }
  return next;
}

export function deleteChapter(id: ID): void {
  const current = getChapter(id);
  run("DELETE FROM chapters WHERE id = ?", [id]);
  if (current?.wordCount) recordWordDelta(-current.wordCount, current.novelId);
  if (current && hasBookWorkspace(current.novelId)) {
    deleteMemoryChapterIfIndexed(current.novelId, current.id);
    syncNovelChaptersOrderToMemoryWorkspace(current.novelId);
  }
}

/** The caller owns the transaction for the manuscript and directory changes. */
export function setChapterPositions(novelId: ID, positions: readonly Pick<Chapter, "id" | "volumeId" | "orderIndex">[]): void {
  for (const { id, volumeId, orderIndex } of positions) {
    run("UPDATE chapters SET volume_id = ?, order_index = ? WHERE novel_id = ? AND id = ?", [volumeId, orderIndex, novelId, id]);
  }
  if (hasBookWorkspace(novelId)) {
    syncNovelChaptersOrderToMemoryWorkspace(novelId);
  }
}

export function moveChapter(id: ID, target: { volumeId?: ID | null; orderIndex?: number }): Chapter {
  const current = getChapter(id);
  if (!current) throw new Error(`chapter not found: ${id}`);
  const volumeId = target.volumeId === undefined ? current.volumeId : target.volumeId;
  const siblings = all<Row>(
    "SELECT id FROM chapters WHERE novel_id = ? AND COALESCE(volume_id,'') = ? AND id <> ? ORDER BY order_index",
    [current.novelId, volumeId ?? "", id],
  ).map((r) => s(r.id));
  const index = target.orderIndex === undefined ? siblings.length : Math.max(0, Math.min(target.orderIndex, siblings.length));
  siblings.splice(index, 0, id);
  tx(() => {
    run("UPDATE chapters SET updated_at = ? WHERE id = ?", [nextChapterStamp(current.updatedAt), id]);
    setChapterPositions(current.novelId, siblings.map((cid, orderIndex) => ({ id: cid, volumeId, orderIndex })));
  });
  return updateChapter(id, {});
}

/** 卷 + 章的总览树 */
export function getNovelTree(
  novelId: ID,
  includeContent = true,
): { novel: Novel; volumes: (Volume & { chapters: Chapter[] })[]; looseChapters: Chapter[] } | undefined {
  const novel = getNovel(novelId);
  if (!novel) return undefined;
  const columns = includeContent ? "*" : CHAPTER_SUMMARY_COLUMNS;
  const volumes = listVolumes(novelId).map((v) => ({
    ...v,
    chapters: all<Row>(
      `SELECT ${columns} FROM chapters WHERE novel_id = ? AND volume_id = ? ORDER BY order_index`,
      [novelId, v.id],
    ).map(chapterFromRow),
  }));
  const looseChapters = all<Row>(
    `SELECT ${columns} FROM chapters WHERE novel_id = ? AND volume_id IS NULL ORDER BY order_index`,
    [novelId],
  ).map(chapterFromRow);
  return { novel, volumes, looseChapters };
}

/* ============================== 大纲 ============================== */

function novelOutlineFromRow(r: Row): NovelOutline {
  return {
    id: s(r.id),
    novelId: s(r.novel_id),
    premise: s(r.premise),
    theme: s(r.theme),
    tone: s(r.tone),
    mainPlot: s(r.main_plot),
    subplots: parseJson<string[]>(r.subplots, []),
    characterArcs: parseJson<{ character: string; arc: string }[]>(r.character_arcs, []),
    worldRules: parseJson<string[]>(r.world_rules, []),
    ending: s(r.ending),
    hooks: parseJson<string[]>(r.hooks, []),
    updatedAt: s(r.updated_at),
  };
}

export function getNovelOutline(novelId: ID, persist = true): NovelOutline {
  const row = get<Row>("SELECT * FROM novel_outlines WHERE novel_id = ?", [novelId]);
  if (row) return novelOutlineFromRow(row);
  const now = nowIso();
  const data: NovelOutline = {
    id: persist ? uid("outline") : novelId, novelId, premise: "", theme: "", tone: "", mainPlot: "",
    subplots: [], characterArcs: [], worldRules: [], ending: "", hooks: [], updatedAt: now,
  };
  if (persist) run("INSERT INTO novel_outlines (id,novel_id,updated_at) VALUES (?,?,?)", [data.id, novelId, now]);
  return data;
}

const NOVEL_OUTLINE_COLS: Record<string, string> = {
  premise: "premise", theme: "theme", tone: "tone", mainPlot: "main_plot", subplots: "subplots",
  characterArcs: "character_arcs", worldRules: "world_rules", ending: "ending", hooks: "hooks",
};

export function saveNovelOutline(novelId: ID, data: Partial<NovelOutline>): NovelOutline {
  const current = getNovelOutline(novelId);
  patch("novel_outlines", current.id, NOVEL_OUTLINE_COLS, data as Record<string, unknown>, ["subplots", "characterArcs", "worldRules", "hooks"]);
  return getNovelOutline(novelId);
}

function volumeOutlineFromRow(r: Row): VolumeOutline {
  return {
    id: s(r.id),
    volumeId: s(r.volume_id),
    novelId: s(r.novel_id),
    summary: s(r.summary),
    arcGoal: s(r.arc_goal),
    keyEvents: parseJson<string[]>(r.key_events, []),
    foreshadowPlan: parseJson<string[]>(r.foreshadow_plan, []),
    updatedAt: s(r.updated_at),
  };
}

export function getVolumeOutline(volumeId: ID, persist = true): VolumeOutline {
  const row = get<Row>("SELECT * FROM volume_outlines WHERE volume_id = ?", [volumeId]);
  if (row) return volumeOutlineFromRow(row);
  const vol = getVolume(volumeId);
  const now = nowIso();
  const data: VolumeOutline = {
    id: persist ? uid("outline") : volumeId, volumeId, novelId: vol?.novelId ?? "", summary: "", arcGoal: "",
    keyEvents: [], foreshadowPlan: [], updatedAt: now,
  };
  if (persist) run("INSERT INTO volume_outlines (id,volume_id,novel_id,updated_at) VALUES (?,?,?,?)", [data.id, volumeId, data.novelId, now]);
  return data;
}

export function saveVolumeOutline(volumeId: ID, data: Partial<VolumeOutline>): VolumeOutline {
  const current = getVolumeOutline(volumeId);
  patch("volume_outlines", current.id, { summary: "summary", arcGoal: "arc_goal", keyEvents: "key_events", foreshadowPlan: "foreshadow_plan" }, data as Record<string, unknown>, ["keyEvents", "foreshadowPlan"]);
  return getVolumeOutline(volumeId);
}

/** 老库或手改过的值都归一到三档，避免坏数据把章纲卡渲染成空白。 */
const tensionOf = (raw: unknown): ChapterBlueprint["suspense"] =>
  raw === "low" || raw === "high" ? raw : "medium";

function blueprintFromRow(r: Row): ChapterBlueprint {
  return {
    id: s(r.id),
    chapterId: s(r.chapter_id),
    novelId: s(r.novel_id),
    goal: s(r.goal),
    pov: s(r.pov),
    conflict: s(r.conflict),
    emotionalArc: s(r.emotional_arc),
    scenes: parseJson<ChapterBlueprint["scenes"]>(r.scenes, []),
    plotPoints: parseJson<string[]>(r.plot_points, []),
    hooks: parseJson<string[]>(r.hooks, []),
    suspense: tensionOf(r.suspense),
    twist: tensionOf(r.twist),
    targetWords: n(r.target_words, 2500),
    notes: s(r.notes),
    updatedAt: s(r.updated_at),
  };
}

export function getBlueprint(chapterId: ID, persist = true): ChapterBlueprint {
  const row = get<Row>("SELECT * FROM chapter_blueprints WHERE chapter_id = ?", [chapterId]);
  if (row) return blueprintFromRow(row);
  const ch = getChapter(chapterId);
  const now = nowIso();
  const data: ChapterBlueprint = {
    id: persist ? uid("bp") : chapterId, chapterId, novelId: ch?.novelId ?? "", goal: "", pov: "", conflict: "",
    emotionalArc: "", scenes: [], plotPoints: [], hooks: [], suspense: "medium", twist: "medium",
    targetWords: 2500, notes: "", updatedAt: now,
  };
  if (persist) run("INSERT INTO chapter_blueprints (id,chapter_id,novel_id,updated_at) VALUES (?,?,?,?)", [data.id, chapterId, data.novelId, now]);
  return data;
}

export function saveBlueprint(chapterId: ID, data: Partial<ChapterBlueprint>): ChapterBlueprint {
  const current = getBlueprint(chapterId);
  patch(
    "chapter_blueprints",
    current.id,
    { goal: "goal", pov: "pov", conflict: "conflict", emotionalArc: "emotional_arc", scenes: "scenes", plotPoints: "plot_points", hooks: "hooks", suspense: "suspense", twist: "twist", targetWords: "target_words", notes: "notes" },
    data as Record<string, unknown>,
    ["scenes", "plotPoints", "hooks"],
  );
  return getBlueprint(chapterId);
}

/** 章纲面板一次取全书（写作台按卷扫读用），避免逐章 80 个请求。 */
export function listBlueprints(novelId: ID): ChapterBlueprint[] {
  return all<Row>("SELECT * FROM chapter_blueprints WHERE novel_id = ? ORDER BY updated_at DESC", [novelId]).map(blueprintFromRow);
}
