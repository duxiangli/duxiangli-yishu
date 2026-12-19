/**
 * 书稿主干仓储：作品、卷、章节与三级大纲。
 */
import { all, nowIso, run, tx, type Row } from "../db";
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
import { makeTable, must } from "./shared";

/* ============================== 表描述 ============================== */

const novels = makeTable<Novel>({
  table: "novels",
  fields: [
    "id", "title", "subtitle", "author", "genre", "tags", "synopsis", "coverKey", "status",
    "wordGoal", "targetChapters", "styleGuide", "pov", "forbiddenWords", "createdAt",
    "updatedAt", "lastOpenedAt",
  ],
  writable: [
    "title", "subtitle", "author", "genre", "tags", "synopsis", "coverKey", "status",
    "wordGoal", "targetChapters", "styleGuide", "pov", "forbiddenWords",
  ],
  json: ["tags", "forbiddenWords"],
  numbers: ["wordGoal", "targetChapters"],
  nullableText: ["lastOpenedAt"],
  fallbacks: { genre: "玄幻", coverKey: "ink", status: "draft", wordGoal: 1_000_000, targetChapters: 300 },
});

const volumes = makeTable<Volume>({
  table: "volumes",
  fields: ["id", "novelId", "title", "summary", "orderIndex", "createdAt", "updatedAt"],
  writable: ["title", "summary", "orderIndex"],
  numbers: ["orderIndex"],
});

const chapters = makeTable<Chapter>({
  table: "chapters",
  fields: [
    "id", "novelId", "volumeId", "title", "content", "summary", "status", "orderIndex",
    "wordCount", "notes", "createdAt", "updatedAt",
  ],
  writable: [
    "title", "content", "summary", "status", "orderIndex", "wordCount", "notes", "volumeId",
  ],
  nullableText: ["volumeId"],
  numbers: ["orderIndex", "wordCount"],
  fallbacks: { status: "draft" },
});

const novelOutlines = makeTable<NovelOutline>({
  table: "novel_outlines",
  fields: [
    "id", "novelId", "premise", "theme", "tone", "mainPlot", "subplots", "characterArcs",
    "worldRules", "ending", "hooks", "updatedAt",
  ],
  writable: [
    "premise", "theme", "tone", "mainPlot", "subplots", "characterArcs", "worldRules", "ending", "hooks",
  ],
  json: ["subplots", "characterArcs", "worldRules", "hooks"],
});

const volumeOutlines = makeTable<VolumeOutline>({
  table: "volume_outlines",
  fields: ["id", "volumeId", "novelId", "summary", "arcGoal", "keyEvents", "foreshadowPlan", "updatedAt"],
  writable: ["summary", "arcGoal", "keyEvents", "foreshadowPlan"],
  json: ["keyEvents", "foreshadowPlan"],
});

const blueprints = makeTable<ChapterBlueprint>({
  table: "chapter_blueprints",
  fields: [
    "id", "chapterId", "novelId", "goal", "pov", "conflict", "emotionalArc", "scenes",
    "plotPoints", "hooks", "suspense", "twist", "targetWords", "notes", "updatedAt",
  ],
  writable: [
    "goal", "pov", "conflict", "emotionalArc", "scenes", "plotPoints", "hooks",
    "suspense", "twist", "targetWords", "notes",
  ],
  json: ["scenes", "plotPoints", "hooks"],
  numbers: ["targetWords"],
  fallbacks: { suspense: "medium", twist: "medium", targetWords: 2500 },
  readers: {
    suspense: (raw) => (raw === "low" || raw === "high" ? raw : "medium"),
    twist: (raw) => (raw === "low" || raw === "high" ? raw : "medium"),
  },
});

/* ============================== 作品 ============================== */

export type CreateNovelInput = { title: string; id?: string } & Partial<Omit<Novel, "lastOpenedAt" | "updatedAt" | "createdAt" | "id">>;

export function listNovels(): Novel[] {
  return novels.list("COALESCE(last_opened_at, updated_at) DESC");
}

export function getNovel(id: ID): Novel | undefined {
  return novels.byId(id);
}

export function createNovel(input: CreateNovelInput): Novel {
  const stamp = nowIso();
  const {
    id = uid("nov"),
    title,
    genre = "玄幻",
    subtitle = "",
    author = "",
    synopsis = "",
    coverKey = "ink",
    tags = [],
    status = "draft",
    pov = "第三人称",
    styleGuide = "",
    wordGoal = 1000000,
    targetChapters = 300,
    forbiddenWords = [],
  } = input;
  const novel: Novel = {
    id,
    title: title || "未命名作品",
    genre,
    subtitle,
    author,
    synopsis,
    coverKey,
    tags,
    status,
    pov,
    styleGuide,
    wordGoal,
    targetChapters,
    forbiddenWords,
    createdAt: stamp,
    updatedAt: stamp,
    lastOpenedAt: stamp,
  };
  novels.insert(novel);
  return novel;
}

export function updateNovel(id: ID, data: Partial<Novel>): Novel {
  novels.update(id, data);
  return must(getNovel(id), `novel not found: ${id}`);
}

export function deleteNovel(id: ID): void {
  novels.delete(id);
  removeBookWorkspaceDir(id);
}

export function touchNovel(id: ID): void {
  run('UPDATE novels SET "last_opened_at" = ? WHERE "id" = ?', [nowIso(), id]);
}

/* ============================== 卷 ============================== */

export function listVolumes(novelId: ID): Volume[] {
  return volumes.where("novel_id = ?", [novelId], "order_index, created_at");
}

export function getVolume(id: ID): Volume | undefined {
  return volumes.byId(id);
}

type VolumeDraft = Partial<Pick<Volume, "orderIndex" | "summary" | "title">> & { id?: string };

export function createVolume(novelId: ID, input: VolumeDraft = {}): Volume {
  const stamp = nowIso();
  const existing = volumes.count("novel_id = ?", [novelId]);
  const { id = uid("vol"), title, summary = "", orderIndex = existing } = input;
  const volume: Volume = {
    id,
    novelId,
    title: title?.trim() || `第 ${existing + 1} 卷`,
    summary,
    orderIndex,
    createdAt: stamp,
    updatedAt: stamp,
  };
  volumes.insert(volume);
  return volume;
}

/**
 * 把卷插到同书目标序号并整体重排 order_index。
 * 只改单行序号会与相邻卷撞号，按创建时间再次排序时看起来没有移动。
 */
export function moveVolume(id: ID, orderIndex: number): Volume {
  const current = must(getVolume(id), `volume not found: ${id}`);
  const order = volumes
    .where("novel_id = ? AND id <> ?", [current.novelId, id], "order_index, created_at")
    .map((item) => item.id);
  const target = Math.max(0, Math.min(Math.round(orderIndex), order.length));
  order.splice(target, 0, id);
  const stamp = nowIso();
  tx(() => {
    order.forEach((volumeId, position) => {
      volumes.update(volumeId, { orderIndex: position }, { touch: stamp });
    });
  });
  const next = must(getVolume(id), `volume not found: ${id}`);
  if (hasBookWorkspace(current.novelId)) syncNovelChaptersOrderToMemoryWorkspace(current.novelId);
  return next;
}

export function updateVolume(id: ID, data: Partial<Volume>): Volume {
  const editable: Partial<Volume> = { ...data };
  const targetOrder = editable.orderIndex;
  delete editable.orderIndex;
  const dirty = Object.keys(editable).some((key) => editable[key as keyof Volume] !== undefined);
  if (dirty) volumes.update(id, editable);
  if (typeof targetOrder === "number" && Number.isFinite(targetOrder)) {
    return moveVolume(id, targetOrder);
  }
  return must(getVolume(id), `volume not found: ${id}`);
}

export function deleteVolume(id: ID): void {
  const current = getVolume(id);
  volumes.delete(id);
  if (current && hasBookWorkspace(current.novelId)) syncNovelChaptersOrderToMemoryWorkspace(current.novelId);
}

/* ============================== 章 ============================== */

export function listChapters(novelId: ID, includeContent = true): Chapter[] {
  const projection = includeContent ? "*" : chapters.columnList(["content"]);
  const rows = all<Row>(`SELECT ${projection} FROM chapters WHERE novel_id = ? ORDER BY order_index, created_at`, [novelId]);
  return chapters.decodeMany(rows);
}

export function getChapter(id: ID): Chapter | undefined {
  return chapters.byId(id);
}

export function getChaptersByIds(chapterIds: ID[]): Chapter[] {
  if (!chapterIds.length) return [];
  const slots = new Array(chapterIds.length).fill("?").join(",");
  const rows = all<Row>(`SELECT * FROM chapters WHERE id IN (${slots}) ORDER BY order_index`, chapterIds);
  return chapters.decodeMany(rows);
}

function flattenTreeChapters(tree: {
  volumes: Array<Volume & { chapters: Chapter[] }>;
  looseChapters: Chapter[];
}): Array<{ chapter: Chapter; seqOrder: number; volumeNo: number }> {
  const flat: Array<{ chapter: Chapter; seqOrder: number; volumeNo: number }> = [];
  let seq = 0;
  tree.volumes.forEach((volume, index) => {
    const volumeNo = index + 1;
    for (const chapter of volume.chapters) {
      seq += 1;
      flat.push({ chapter, seqOrder: seq, volumeNo });
    }
  });
  const looseVolumeNo = Math.max(1, tree.volumes.length + (tree.looseChapters.length > 0 ? 1 : 0));
  for (const chapter of tree.looseChapters) {
    seq += 1;
    flat.push({ chapter, seqOrder: seq, volumeNo: looseVolumeNo });
  }
  return flat;
}

function syncNovelChaptersOrderToMemoryWorkspace(novelId: ID): void {
  if (!hasBookWorkspace(novelId)) return;
  const tree = getNovelTree(novelId, true);
  if (!tree) return;
  const flat = flattenTreeChapters(tree);
  if (hasBookMemoryDb(novelId)) {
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
    if (flat.length > 0) reorderMemoryChapters(novelId, flat.map((item) => item.chapter.id));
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

type ChapterDraft = { content?: string; title?: string; orderIndex?: number; id?: string; volumeId?: ID | null };
type ChapterCreateOptions = { trackWriting?: boolean; skipMemorySync?: boolean };

export function createChapter(
  novelId: ID,
  input: ChapterDraft = {},
  options: ChapterCreateOptions = {},
): Chapter {
  const stamp = nowIso();
  const { id = uid("ch"), title, content = "", volumeId = null, orderIndex } = input;
  const siblings = volumeId
    ? chapters.where("volume_id = ?", [volumeId], "order_index")
    : chapters.where("novel_id = ?", [novelId], "order_index");
  const count = siblings.length;
  const chapter: Chapter = {
    id,
    novelId,
    title: title?.trim() || `第 ${count + 1} 章`,
    summary: "",
    content,
    status: "draft",
    volumeId,
    orderIndex: orderIndex ?? count,
    wordCount: countWords(content),
    notes: "",
    createdAt: stamp,
    updatedAt: stamp,
  };
  restoreChapter(chapter, { skipMemorySync: options.skipMemorySync });
  if (options.trackWriting !== false && chapter.wordCount) recordWordDelta(chapter.wordCount, novelId);
  return chapter;
}

export function restoreChapter(chapter: Chapter, options: { skipMemorySync?: boolean } = {}): void {
  chapters.insert(chapter);
  if (!options.skipMemorySync && hasBookWorkspace(chapter.novelId)) {
    syncNovelChaptersOrderToMemoryWorkspace(chapter.novelId);
  }
}

function nextChapterStamp(previousIso: string): string {
  const previous = Date.parse(previousIso);
  if (!Number.isFinite(previous)) return nowIso();
  return new Date(Math.max(Date.now(), previous + 1)).toISOString();
}

export function updateChapter(id: ID, data: Partial<Chapter>, options: { skipMemorySync?: boolean } = {}): Chapter {
  const current = must(getChapter(id), `chapter not found: ${id}`);
  chapters.update(id, data, { touch: nextChapterStamp(current.updatedAt) });
  const next = must(getChapter(id), `chapter not found: ${id}`);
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
  chapters.delete(id);
  if (current?.wordCount) recordWordDelta(-current.wordCount, current.novelId);
  if (current && hasBookWorkspace(current.novelId)) {
    deleteMemoryChapterIfIndexed(current.novelId, current.id);
    syncNovelChaptersOrderToMemoryWorkspace(current.novelId);
  }
}

/** 调用方负责事务边界（书稿行与磁盘目录需要一起提交）。 */
type ChapterPlacement = Pick<Chapter, "orderIndex" | "id" | "volumeId">;

export function setChapterPositions(novelId: ID, positions: readonly ChapterPlacement[]): void {
  for (const placement of positions) {
    chapters.updateWhere(
      { orderIndex: placement.orderIndex, volumeId: placement.volumeId },
      "id = ? AND novel_id = ?",
      [placement.id, novelId],
      { touch: false },
    );
  }
  if (hasBookWorkspace(novelId)) syncNovelChaptersOrderToMemoryWorkspace(novelId);
}

type ChapterMove = { orderIndex?: number; volumeId?: ID | null };

export function moveChapter(id: ID, target: ChapterMove): Chapter {
  const current = must(getChapter(id), `chapter not found: ${id}`);
  const volumeId = typeof target.volumeId === "undefined" ? current.volumeId : target.volumeId;
  const order = chapters
    .where(
      "novel_id = ? AND COALESCE(volume_id,'') = ? AND id <> ?",
      [current.novelId, volumeId ?? "", id],
      "order_index",
    )
    .map((item) => item.id);
  const index = target.orderIndex === undefined
    ? order.length
    : Math.max(0, Math.min(target.orderIndex, order.length));
  order.splice(index, 0, id);
  const stamp = nextChapterStamp(current.updatedAt);
  tx(() => {
    run("UPDATE chapters SET updated_at = ? WHERE id = ?", [stamp, id]);
    setChapterPositions(
      current.novelId,
      order.map((chapterId, orderIndex) => ({ id: chapterId, volumeId, orderIndex })),
    );
  });
  return updateChapter(id, {});
}

export type NovelTree = { novel: Novel; volumes: (Volume & { chapters: Chapter[] })[]; looseChapters: Chapter[] };

/** 卷与章的总览树。 */
export function getNovelTree(novelId: ID, withContent = true): NovelTree | undefined {
  const book = getNovel(novelId);
  if (!book) return undefined;
  const projection = withContent ? "*" : chapters.columnList(["content"]);
  const volumesWithChapters = listVolumes(novelId).map((volume) => {
    const rows = all<Row>(
      `SELECT ${projection} FROM chapters WHERE volume_id = ? AND novel_id = ? ORDER BY order_index`,
      [volume.id, novelId],
    );
    return { ...volume, chapters: chapters.decodeMany(rows) };
  });
  const looseRows = all<Row>(
    `SELECT ${projection} FROM chapters WHERE novel_id = ? AND volume_id IS NULL ORDER BY order_index`,
    [novelId],
  );
  return { novel: book, volumes: volumesWithChapters, looseChapters: chapters.decodeMany(looseRows) };
}

/* ============================== 大纲 ============================== */

export function getNovelOutline(novelId: ID, persist = true): NovelOutline {
  const existing = novelOutlines.one("novel_id = ?", [novelId]);
  if (existing) return existing;
  const stamp = nowIso();
  const outline: NovelOutline = {
    id: persist ? uid("outline") : novelId,
    novelId,
    ending: "",
    hooks: [],
    worldRules: [],
    characterArcs: [],
    subplots: [],
    mainPlot: "",
    tone: "",
    theme: "",
    premise: "",
    updatedAt: stamp,
  };
  if (persist) novelOutlines.insert(outline);
  return outline;
}

export function saveNovelOutline(novelId: ID, data: Partial<NovelOutline>): NovelOutline {
  const current = getNovelOutline(novelId);
  novelOutlines.update(current.id, data);
  return getNovelOutline(novelId);
}

export function getVolumeOutline(volumeId: ID, persist = true): VolumeOutline {
  const existing = volumeOutlines.one("volume_id = ?", [volumeId]);
  if (existing) return existing;
  const volume = getVolume(volumeId);
  const stamp = nowIso();
  const outline: VolumeOutline = {
    id: persist ? uid("outline") : volumeId,
    volumeId,
    novelId: volume?.novelId ?? "",
    foreshadowPlan: [],
    keyEvents: [],
    arcGoal: "",
    summary: "",
    updatedAt: stamp,
  };
  if (persist) volumeOutlines.insert(outline);
  return outline;
}

export function saveVolumeOutline(volumeId: ID, data: Partial<VolumeOutline>): VolumeOutline {
  const current = getVolumeOutline(volumeId);
  volumeOutlines.update(current.id, data);
  return getVolumeOutline(volumeId);
}

export function getBlueprint(chapterId: ID, persist = true): ChapterBlueprint {
  const existing = blueprints.one("chapter_id = ?", [chapterId]);
  if (existing) return existing;
  const chapter = getChapter(chapterId);
  const stamp = nowIso();
  const blueprint: ChapterBlueprint = {
    id: persist ? uid("bp") : chapterId,
    chapterId,
    novelId: chapter?.novelId ?? "",
    suspense: "medium",
    twist: "medium",
    targetWords: 2500,
    notes: "",
    hooks: [],
    plotPoints: [],
    scenes: [],
    emotionalArc: "",
    conflict: "",
    pov: "",
    goal: "",
    updatedAt: stamp,
  };
  if (persist) blueprints.insert(blueprint);
  return blueprint;
}

export function saveBlueprint(chapterId: ID, data: Partial<ChapterBlueprint>): ChapterBlueprint {
  const current = getBlueprint(chapterId);
  blueprints.update(current.id, data);
  return getBlueprint(chapterId);
}

/** 章纲面板一次取全书，避免写作台逐章请求。 */
export function listBlueprints(novelId: ID): ChapterBlueprint[] {
  return blueprints.where("novel_id = ?", [novelId], "updated_at DESC");
}
