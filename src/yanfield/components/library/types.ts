/**
 * 书架数据契约：列表项、列表响应与汇总元信息。
 *
 * 汇总数字由服务端随列表一次性附带；这里仍把它们声明成「可能缺席」，
 * 这样老数据、降级响应或半途失败的书架请求都不会把整个页面打挂。
 */
import type { Novel } from "@/lib/types";

/** 一部作品在书架上要展示的汇总数字，以及最近一次写到的章节。 */
export type NovelMeta = {
  /** 最近写到的章节 id；一部作品还没开写时为 null。 */
  lastChapterId: string | null;
  /** 全书累计字数。 */
  wordCount: number;
  /** 已定稿的章节数量。 */
  doneChapters: number;
  /** 全部章节数量（含未分卷的散章）。 */
  chapterCount: number;
  /** 分卷数量。 */
  volumeCount: number;
};

/** 书架列表项：作品本体 + 可能缺席的汇总数字。 */
export type NovelListItem = Novel & Partial<NovelMeta>;

/** 书架支持的排序维度：最近打开 / 建档时间 / 字数规模 / 书名。 */
export type SortKey = "recent" | "created" | "words" | "title";

/** 排序下拉里的单个选项。 */
export interface SortOption {
  /** 中文展示名。 */
  label: string;
  /** 实际生效的排序维度。 */
  value: SortKey;
}

/** 排序对照表的一行：维度在前，展示名在后。 */
type SortEntry = readonly [SortKey, string];

/**
 * 排序维度 → 中文展示名的对照表。
 * 数组顺序就是下拉里的展示顺序，改顺序时不必动工具栏组件。
 */
const SORT_TABLE: ReadonlyArray<SortEntry> = [
  ["recent", "最近更新"],
  ["created", "创建时间"],
  ["words", "总字数"],
  ["title", "书名"],
];

/** 工具栏排序下拉的数据源；冻结后调用方无法就地改写顺序。 */
export const SORT_OPTIONS: ReadonlyArray<SortOption> = Object.freeze(
  SORT_TABLE.map(([value, label]) => ({ value, label })),
);

/** 列表接口的响应体：当前只有作品数组这一项。 */
export interface NovelListResponse {
  items: NovelListItem[];
}

/** 类型筛选里「不限类型」那一档的取值。 */
export const GENRE_ALL = "all";

/** 续写位置：章节 id，或「没有可续写章节」的空值。 */
type ResumeChapterId = string | null | undefined;

/**
 * 写作页地址。
 *
 * 带上最近章节 id 时直接落到那一章，省掉读者再去目录里找一次；
 * 还没有章节（刚建的作品）时只给作品地址，由写作页自己挑第一章。
 */
export function editorHref(id: string, lastChapterId?: ResumeChapterId): string {
  const base = `/editor/${id}`;
  if (!lastChapterId) return base;
  const query = new URLSearchParams({ chapterId: lastChapterId });
  return `${base}?${query.toString()}`;
}
