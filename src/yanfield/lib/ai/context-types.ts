import type { AssembledMemoryContext, Chapter, ContextConfig, ID } from "@/lib/types";

export interface ChapterRef {
  chapter: Chapter;
  volumeTitle: string;
  /** 全书 1-based 序号 */
  index: number;
}

export type ContextSectionId =
  | "work-info"
  | "instruction"
  | "style"
  | "novel-outline"
  | "volume-outline"
  | "chapter-blueprint"
  | "chapter-summaries"
  | "archives"
  | "characters"
  | "locations"
  | "world"
  | "foreshadows"
  | "selection"
  | "mentions";

export interface ContextSectionMeta {
  id: ContextSectionId;
  label: string;
  text: string;
  tokens: number;
  included: boolean;
  truncated: boolean;
  /** 越小越先被丢弃 */
  priority: number;
}

export interface AssembledContext {
  text: string;
  sections: ContextSectionMeta[];
  tokens: number;
  budget: number;
  chapterIndex: number | null;
  dropped: ContextSectionId[];
  memoryContext?: AssembledMemoryContext;
}

export interface AssembledContextInput {
  novelId: ID;
  chapterId?: ID | null;
  config: ContextConfig;
  selection?: string;
  mentions?: { type: "character" | "world" | "location" | "chapter" | "archive" | "foreshadow"; id: ID; label: string }[];
  excludedTagIds?: string[];
  castEntityIds?: string[];
  contextWindow?: number;
  budgetAbsCap?: number;
  mode?: "chapter_write" | "local_rewrite";
  sceneInputText?: string;
}

export const DEFAULT_CONTEXT_BUDGET = 6000;
