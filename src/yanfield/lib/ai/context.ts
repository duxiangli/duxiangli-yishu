/**
 * 上下文装配（服务端门面）
 *
 * 职责分为三块：
 * 1. 章节展开与可见性（防剧透）：由 context-types / context-visibility 提供公开契约；
 * 2. 分节构造：委托 context-sections 的 SECTION_BUILDERS 表按顺序拼装；
 * 3. 预算裁剪与渲染：委托 context-trim 的优先级丢弃与二分截断。
 *
 * 预算取 contextBudget；0 表示不限；缺省时回退旧字段 maxTokens，最后回退内置默认值。
 */
import type { AssembledMemoryContext, ChapterBlueprint, ContextConfig, ID } from "@/lib/types";
import { hasBookMemoryDb } from "@/lib/memory/db";
import { buildDeterministicMemoryContext, buildLocalRewriteMemoryContext } from "@/lib/memory/context-builder";
import { getBlueprint, getChapter, getNovel, getNovelTree, getVolume } from "@/lib/repo";
import {
  DEFAULT_CONTEXT_BUDGET,
  type AssembledContext,
  type AssembledContextInput,
  type ChapterRef,
} from "./context-types";
import { buildContextSections, buildWorkInfoSection } from "./context-sections";
import { renderContextSections, trimContextSections } from "./context-trim";
import { stripTags } from "./context-utils";

export * from "./context-types";
export { filterAiVisible, isAiVisibleAtChapter } from "./context-visibility";
export { trimContextSections };

/** 把卷章树拍平成全书顺序的章节列表 */
export function flattenChapters(novelId: ID, includeContent = true): ChapterRef[] {
  const tree = getNovelTree(novelId, includeContent);
  if (!tree) return [];
  const ordered: ChapterRef[] = [];
  for (const volume of tree.volumes) {
    for (const chapter of volume.chapters) {
      ordered.push({ chapter, volumeTitle: volume.title, index: ordered.length + 1 });
    }
  }
  for (const chapter of tree.looseChapters) {
    ordered.push({ chapter, volumeTitle: "", index: ordered.length + 1 });
  }
  return ordered;
}

function contextBudgetOf(config: ContextConfig): number {
  const configured = config.contextBudget;
  if (configured === 0) return 0;
  if (configured && configured > 0) return configured;
  if (config.maxTokens > 0) return config.maxTokens;
  return DEFAULT_CONTEXT_BUDGET;
}

function outlineHint(blueprint: ChapterBlueprint | undefined): string {
  if (!blueprint) return "";
  const fragments = [
    blueprint.goal,
    blueprint.conflict,
    blueprint.pov,
    blueprint.notes,
    ...blueprint.plotPoints,
    ...blueprint.hooks,
    ...blueprint.scenes.map((scene) => `${scene.title} ${scene.summary}`),
  ];
  return fragments.filter(Boolean).join("\n");
}

function localRewriteMemory(
  input: AssembledContextInput,
  chapterIndex: number | null,
  currentChapter: ChapterRef["chapter"] | null,
): AssembledMemoryContext {
  const plain = currentChapter ? stripTags(currentChapter.content) : "";
  const selectionText = input.selection?.trim() ?? "";
  const position = plain ? plain.indexOf(selectionText) : -1;
  const beforeContext = position >= 0 ? plain.slice(Math.max(0, position - 300), position) : "";
  const afterEnd = position + selectionText.length;
  const afterContext = position >= 0 ? plain.slice(afterEnd, afterEnd + 300) : "";
  return buildLocalRewriteMemoryContext({
    novelId: input.novelId,
    chapterId: currentChapter?.id ?? null,
    targetSeq: chapterIndex ?? undefined,
    contextWindow: input.contextWindow,
    targetCharacterIds: input.castEntityIds ?? [],
    selectionText,
    beforeContext,
    afterContext,
  });
}

function deterministicMemory(
  input: AssembledContextInput,
  chapterIndex: number | null,
  currentChapter: ChapterRef["chapter"] | null,
  outlineHintText: string,
): AssembledMemoryContext {
  const explicitMentionEntityIds = (input.mentions ?? [])
    .filter((mention) => mention.type === "character" || mention.type === "location" || mention.type === "world")
    .map((mention) => mention.id);
  return buildDeterministicMemoryContext({
    novelId: input.novelId,
    chapterId: currentChapter?.id ?? null,
    targetSeq: chapterIndex ?? undefined,
    contextWindow: input.contextWindow,
    budgetAbsCap: input.budgetAbsCap,
    castEntityIds: input.castEntityIds,
    explicitMentionEntityIds,
    excludedTagIds: input.excludedTagIds,
    outlineHintText,
    sceneInputText: input.sceneInputText ?? input.selection,
  });
}

/**
 * 组装上下文。
 * @throws Error("作品不存在")
 */
export function assembleContext(input: AssembledContextInput): AssembledContext {
  const novel = getNovel(input.novelId);
  if (!novel) throw new Error("作品不存在");

  const chapters = flattenChapters(input.novelId, false);
  const currentRef = input.chapterId ? chapters.find((ref) => ref.chapter.id === input.chapterId) : undefined;
  const chapterIndex = currentRef ? currentRef.index : null;
  const currentChapter = currentRef?.chapter ?? null;
  const volume = currentChapter?.volumeId ? getVolume(currentChapter.volumeId) : undefined;

  const sections = buildContextSections({
    novel,
    config: input.config,
    chapters,
    chapterIndex,
    currentChapter,
    volume,
    input,
  });
  sections.unshift(buildWorkInfoSection(novel, currentChapter, chapterIndex, volume));

  const budget = contextBudgetOf(input.config);
  const { tokens, dropped } = trimContextSections(sections, budget);
  const text = renderContextSections(sections);

  let memoryContext: AssembledMemoryContext | undefined;
  if (hasBookMemoryDb(input.novelId)) {
    const blueprint = currentChapter ? getBlueprint(currentChapter.id, false) : undefined;
    const outlineHintText = outlineHint(blueprint);
    memoryContext =
      input.mode === "local_rewrite" && input.selection?.trim()
        ? localRewriteMemory(input, chapterIndex, currentChapter)
        : deterministicMemory(input, chapterIndex, currentChapter, outlineHintText);
  }

  const assembled: AssembledContext = { text, sections, tokens, budget, chapterIndex, dropped };
  if (memoryContext) assembled.memoryContext = memoryContext;
  return assembled;
}
