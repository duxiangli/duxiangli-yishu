/**
 * 作品 / 卷 / 章 / 三级大纲领域模型。
 * 所有字段均为可 JSON 序列化的纯数据，供前后端共享。
 */

/** 统一主键形态。 */
export type ID = string;

/** 带主键的实体基类。 */
export interface Identifiable {
  id: ID;
}

/** 归属于某部作品的实体。 */
export interface NovelOwned {
  novelId: ID;
}

/** 带创建时间与更新时间的实体。 */
export interface Timestamped {
  createdAt: string;
  updatedAt: string;
}

/** 作品库与写作流程中的生命周期状态。 */
export type NovelStatus = "draft" | "serializing" | "completed" | "archived";

export interface Novel extends Identifiable, Timestamped {
  title: string;
  genre: string;
  status: NovelStatus;
  synopsis: string;
  /** 预设封面渐变的 key。 */
  coverKey: string;
  author: string;
  subtitle: string;
  /** 标签与题材关键词。 */
  tags: string[];
  /** 全书计划字数。 */
  wordGoal: number;
  targetChapters: number;
  pov: string;
  /** 叙述视角、语言风格、禁用词等写作约束，会送入 AI 上下文。 */
  styleGuide: string;
  forbiddenWords: string[];
  /** 最近一次打开时间；从未打开时为 null。 */
  lastOpenedAt: string | null;
}

export interface Volume extends NovelOwned, Identifiable, Timestamped {
  orderIndex: number;
  title: string;
  summary: string;
}

export type ChapterStatus = "draft" | "revising" | "done";

export interface Chapter extends NovelOwned, Identifiable, Timestamped {
  title: string;
  status: ChapterStatus;
  /** 正文 HTML（Tiptap 序列化结果）。 */
  content: string;
  /** 本章摘要，后续章节目录与上下文会引用。 */
  summary: string;
  volumeId: ID | null;
  wordCount: number;
  orderIndex: number;
  /** 本章待办与写作备注。 */
  notes: string;
}

/** 不含正文的章节列表项。 */
export type ChapterSummary = Omit<Chapter, "content">;

/** 章节内不可变金句；与全局文风金句库相互独立。 */
export interface ChapterLock extends NovelOwned, Identifiable, Timestamped {
  chapterId: ID;
  status: "active" | "stale";
  /** 规范化后的纯文本原句。 */
  quote: string;
  /** 锁定时的整章文本哈希，用于发现正文漂移。 */
  chapterHash: string;
  /** 原句前 12 字，重复出现时用于消歧。 */
  prefix: string;
  /** 原句在章内出现多次，定位必须依赖前后缀。 */
  ambiguous: boolean;
  /** 原句后 12 字，重复出现时用于消歧。 */
  suffix: string;
  /** 相对 normalizeManuscript(content) 的起止偏移。 */
  startOffset: number;
  endOffset: number;
  /** 句子规范化后的 sha256，用于章内去重。 */
  quoteHash: string;
}

/** 金句列表与违约回执的展示视图，不落库。 */
export interface ChapterLockView extends ChapterLock {
  /** 所属自然段序号（从 0 计数），-1 表示无法定位。 */
  paragraphIndex: number;
  /** 同句在章内第几次出现（从 0 计数）。 */
  occurrenceIndex: number;
}

/* ------------------------------ 大纲 ------------------------------ */

export interface NovelOutline extends NovelOwned, Identifiable {
  /** 一句话故事。 */
  premise: string;
  mainPlot: string;
  theme: string;
  tone: string;
  /** 结局走向。 */
  ending: string;
  subplots: string[];
  worldRules: string[];
  /** 核心冲突与卖点。 */
  hooks: string[];
  characterArcs: { character: string; arc: string }[];
  updatedAt: string;
}

export interface VolumeOutline extends NovelOwned, Identifiable {
  volumeId: ID;
  keyEvents: string[];
  summary: string;
  /** 本卷计划埋设或回收的伏笔。 */
  foreshadowPlan: string[];
  arcGoal: string;
  updatedAt: string;
}

export interface ScenePlan {
  title: string;
  purpose: string;
  summary: string;
  /** 情绪走向，例如「压抑 → 爆发 → 余韵」。 */
  emotion: string;
  location: string;
  characters: string[];
  id: string;
}

/** 章纲的悬念/转折强度标记。 */
export type BlueprintTension = "low" | "medium" | "high";

export interface ChapterBlueprint extends NovelOwned, Identifiable {
  chapterId: ID;
  goal: string;
  /** 悬念强度。 */
  suspense: BlueprintTension;
  conflict: string;
  /** 转折强度。 */
  twist: BlueprintTension;
  /** 情绪曲线。 */
  emotionalArc: string;
  /** 分场计划。 */
  scenes: ScenePlan[];
  plotPoints: string[];
  notes: string;
  /** 章末钩子。 */
  hooks: string[];
  targetWords: number;
  pov: string;
  updatedAt: string;
}
