import type { Chapter, ChapterStatus, Novel, Volume } from "@/lib/types";

/** 目录树中的卷节点。 */
export type TreeVolume = Volume & { chapters: Chapter[] };

/** 编辑器左栏的目录数据。 */
export type NovelTree = { looseChapters: Chapter[]; volumes: TreeVolume[]; novel: Novel };

/** 左栏可切换的标签页。 */
export type EditorTab =
  | "toc"
  | "outline"
  | "archives";

/** 章节保存状态：空闲 / 待保存 / 保存中 / 已保存 / 失败。 */
export type SaveState =
  | "idle"
  | "dirty"
  | "saving"
  | "saved"
  | "error";

/** 编辑器当前选区摘要，同时用于向 AI 面板广播。 */
export type SelectionInfo = { text: string; from: number; to: number; empty: boolean };

/** 更新章节时的正文内容字段。 */
type ChapterContentFields = { title?: string; content?: string; summary?: string };

/** 更新章节时的状态与元信息字段。 */
type ChapterMetaFields = { status?: ChapterStatus; wordCount?: number; notes?: string };

/** 章节 PATCH 可提交的可选字段。 */
export type ChapterPatch = ChapterContentFields & ChapterMetaFields;

/** 章节移动的落点。 */
export type MoveTarget = { volumeId: string | null; orderIndex: number };

/** 目录操作集合，由 useNovelTree 注入。每个写操作返回是否成功。 */
export interface TreeActions {
  createVolume(title: string): Promise<boolean>;
  renameVolume(volumeId: string, title: string): Promise<boolean>;
  deleteVolume(volumeId: string): Promise<boolean>;
  moveVolume(volumeId: string, orderIndex: number): Promise<boolean>;
  createChapter(input: { volumeId: string | null; title: string }): Promise<string | null>;
  renameChapter(chapterId: string, title: string): Promise<boolean>;
  deleteChapter(chapterId: string): Promise<boolean>;
  moveChapter(chapterId: string, target: MoveTarget): Promise<boolean>;
  /** 本地乐观更新单个章节，避免整树重拉 */
  patchChapterLocal(chapterId: string, patch: Partial<Chapter>): void;
  refresh(): Promise<void>;
}

/** 展平目录树内的全部章节（卷序 + 卷内序，未分卷章节最后）。 */
export function flattenChapters(tree: NovelTree | null): Chapter[] {
  if (tree === null) return [];
  const collected: Chapter[] = [];
  tree.volumes.forEach((volume) => {
    volume.chapters.forEach((chapter) => collected.push(chapter));
  });
  return collected.concat(tree.looseChapters);
}

/** 按 id 查找章节：先查各卷，再查未分卷。 */
export function findChapter(tree: NovelTree | null, chapterId: string | null): Chapter | null {
  if (tree === null || chapterId === null) return null;
  const groups: Chapter[][] = tree.volumes.map((volume) => volume.chapters);
  groups.push(tree.looseChapters);
  for (const group of groups) {
    const match = group.find((chapter) => chapter.id === chapterId);
    if (match !== undefined) return match;
  }
  return null;
}

/** 返回章节所在的卷；未分卷章节返回 null。 */
export function findVolumeOfChapter(
  tree: NovelTree | null,
  chapterId: string | null,
): TreeVolume | null {
  if (tree === null || chapterId === null) return null;
  return tree.volumes.find((volume) =>
    volume.chapters.some((chapter) => chapter.id === chapterId),
  ) ?? null;
}

/** 计算一卷（含未分卷分组）的总字数。 */
export function volumeWordCount(volume: TreeVolume): number {
  let sum = 0;
  for (const chapter of volume.chapters) sum += chapter.wordCount || 0;
  return sum;
}
