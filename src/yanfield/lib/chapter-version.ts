/**
 * 章节版本快照的契约形状（纯类型模块，运行时无导出值）。
 *
 * 列表接口只回摘要，正文按需单取：长篇正文动辄数万字，
 * 版本列表若带 content 会把整本历史一次性塞进响应。
 */

export type ChapterVersionSource = "manual" | "before_restore";

export interface ChapterVersionSummary {
  id: string;
  chapterTitle: string;
  wordCount: number;
  source: ChapterVersionSource;
  createdAt: string;
}

export interface ChapterVersion extends ChapterVersionSummary {
  content: string;
  /** 快照生成时的锁金句；旧快照没有该字段，回滚时不改锁。 */
  locks?: import("@/lib/types").ChapterLock[];
}
