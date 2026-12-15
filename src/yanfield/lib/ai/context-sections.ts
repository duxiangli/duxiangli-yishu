import {
  BLUEPRINT_TENSION_LABEL,
  LOCATION_KIND_LABEL,
  type Chapter,
  type Character,
  type ContextConfig,
  type ID,
  type Location,
  type Novel,
  type Volume,
  type WorldSetting,
} from "@/lib/types";
import {
  getBlueprint,
  getChapter,
  getNovelOutline,
  getVolumeOutline,
  listArchives,
  listCharacters,
  listForeshadows,
  listLocations,
  listWorld,
} from "@/lib/repo";
import type { AssembledContextInput, ChapterRef, ContextSectionId, ContextSectionMeta } from "./context-types";
import { filterAiVisible, isAiVisibleAtChapter } from "./context-visibility";
import { bulletList, firstSentences, makeSection, preview, stripTags } from "./context-utils";

interface SectionState {
  novel: Novel;
  config: ContextConfig;
  chapters: ChapterRef[];
  chapterIndex: number | null;
  currentChapter: Chapter | null;
  volume: Volume | undefined;
  input: AssembledContextInput;
  relevanceParts: string[];
  chapterBlueprint: string;
}

type SectionBuilder = (state: SectionState) => ContextSectionMeta[];

const IMPORTANCE_SCORE: Record<WorldSetting["importance"], number> = { high: 20, medium: 0, low: -20 };

/* ------------------------------ 文本格式 ------------------------------ */

function formatNovelOutline(novelId: ID): string {
  const outline = getNovelOutline(novelId);
  const lines: string[] = [];
  pushIf(lines, outline.premise, `一句话故事：${outline.premise}`);
  pushIf(lines, outline.theme, `主题：${outline.theme}`);
  pushIf(lines, outline.tone, `基调：${outline.tone}`);
  pushIf(lines, outline.mainPlot, `主线：${outline.mainPlot}`);
  pushIf(lines, outline.subplots.length, `支线：${outline.subplots.join("；")}`);
  if (outline.characterArcs.length) {
    lines.push(`人物弧光：${outline.characterArcs.map((arc) => `${arc.character}→${arc.arc}`).join("；")}`);
  }
  pushIf(lines, outline.worldRules.length, `世界硬规则：${outline.worldRules.join("；")}`);
  pushIf(lines, outline.ending, `结局构想：${outline.ending}`);
  pushIf(lines, outline.hooks.length, `核心钩子：${outline.hooks.join("；")}`);
  return lines.length ? bulletList(lines) : "";
}

function formatVolumeOutline(volumeId: ID): string {
  const outline = getVolumeOutline(volumeId);
  const lines: string[] = [];
  pushIf(lines, outline.summary, `本卷简介：${outline.summary}`);
  pushIf(lines, outline.arcGoal, `本卷目标：${outline.arcGoal}`);
  pushIf(lines, outline.keyEvents.length, `关键事件：${outline.keyEvents.join("；")}`);
  pushIf(lines, outline.foreshadowPlan.length, `伏笔计划：${outline.foreshadowPlan.join("；")}`);
  return lines.length ? bulletList(lines) : "";
}

function formatBlueprint(chapterId: ID): string {
  const blueprint = getBlueprint(chapterId);
  const authored = Boolean(
    blueprint.goal ||
      blueprint.pov ||
      blueprint.conflict ||
      blueprint.emotionalArc ||
      blueprint.plotPoints.length ||
      blueprint.hooks.length ||
      blueprint.scenes.length ||
      blueprint.notes,
  );
  if (!authored) return "";
  const lines: string[] = [];
  pushIf(lines, blueprint.goal, `本章目标：${blueprint.goal}`);
  pushIf(lines, blueprint.pov, `视角：${blueprint.pov}`);
  pushIf(lines, blueprint.conflict, `核心冲突：${blueprint.conflict}`);
  pushIf(lines, blueprint.emotionalArc, `情绪曲线：${blueprint.emotionalArc}`);
  pushIf(lines, blueprint.plotPoints.length, `关键节点：${blueprint.plotPoints.join("；")}`);
  pushIf(lines, blueprint.hooks.length, `章末钩子：${blueprint.hooks.join("；")}`);
  if (blueprint.scenes.length) {
    const scenes = blueprint.scenes
      .map((scene, sceneIndex) => `  场景${sceneIndex + 1}「${scene.title}」${scene.summary}${scene.emotion ? `（${scene.emotion}）` : ""}`)
      .join("\n");
    lines.push(`分场计划：\n${scenes}`);
  }
  pushIf(lines, blueprint.notes, `备注：${blueprint.notes}`);
  pushIf(lines, blueprint.targetWords, `目标字数：${blueprint.targetWords}`);
  lines.push(`悬念强度：${BLUEPRINT_TENSION_LABEL[blueprint.suspense]}；转折强度：${BLUEPRINT_TENSION_LABEL[blueprint.twist]}`);
  return lines.join("\n");
}

function scoreRelevance(values: string[], relevanceText: string, pinned = false, explicit = false): number {
  let score = (explicit ? 1000 : 0) + (pinned ? 10 : 0);
  for (const value of values) {
    const needle = value.trim().toLocaleLowerCase();
    if (needle.length > 1 && relevanceText.includes(needle)) score += 50;
  }
  return score;
}

function characterLine(
  character: Character,
  detail: "brief" | "standard" | "full",
  nameOf: (targetId: string) => string,
): string {
  if (detail === "brief") {
    return `- ${character.name}${character.identity ? `（${character.identity}）` : ""}：${preview(character.currentState || character.personality, 60)}`;
  }
  const parts: string[] = [];
  pushIf(parts, character.identity, character.identity);
  pushIf(parts, character.personality, `性格：${preview(character.personality, 80)}`);
  pushIf(parts, character.currentState, `当前：${preview(character.currentState, 100)}`);
  if (detail === "full") {
    pushIf(parts, character.appearance, `外貌：${preview(character.appearance, 70)}`);
    pushIf(parts, character.goals, `目标：${preview(character.goals, 80)}`);
    pushIf(parts, character.speechStyle, `说话风格：${preview(character.speechStyle, 60)}`);
    pushIf(parts, character.secrets, `秘密（仅作者知晓）：${preview(character.secrets, 80)}`);
    pushIf(parts, character.arc, `弧光：${preview(character.arc, 80)}`);
  }
  if (character.relations.length) {
    const relations = character.relations
      .map((relation) => {
        const target = nameOf(relation.targetId) || "未知对象";
        return `${target}（${relation.relation}${relation.note ? `，${relation.note}` : ""}）`;
      })
      .join("；");
    parts.push(`关系：${relations}`);
  }
  return `- ${character.name}：${parts.join("；")}`;
}

function importanceMark(level: "high" | "medium" | "low"): string {
  if (level === "high") return "（重要）";
  if (level === "low") return "（次要）";
  return "";
}

function locationLine(place: Location, detail: "brief" | "standard" | "full"): string {
  const mark = importanceMark(place.importance);
  const kind = LOCATION_KIND_LABEL[place.kind];
  if (detail === "brief") return `- ${place.name}${mark}：${preview(place.summary || place.sensory, 60)}`;
  const parts: string[] = [];
  pushIf(parts, place.summary, place.summary);
  pushIf(parts, place.sensory, `感官：${preview(place.sensory, detail === "full" ? 120 : 70)}`);
  pushIf(parts, place.currentState, `此刻：${preview(place.currentState, 80)}`);
  if (detail === "full") {
    pushIf(parts, place.layout, `空间：${preview(place.layout, 80)}`);
    pushIf(parts, place.occupants, `常驻：${preview(place.occupants, 60)}`);
    pushIf(parts, place.rules, `规矩：${preview(place.rules, 80)}`);
    pushIf(parts, place.storyRole, `作用：${preview(place.storyRole, 60)}`);
  }
  return `- ${place.name}〔${kind}〕${mark}：${parts.join("；")}`;
}

function worldLine(setting: WorldSetting, detail: "brief" | "standard" | "full"): string {
  const content = setting.content.replace(/\s+/g, " ").trim();
  const limit = detail === "brief" ? 60 : detail === "standard" ? 140 : 260;
  const body = content || setting.summary;
  const mark = importanceMark(setting.importance);
  return `- ${setting.title}${mark}：${preview(body, limit)}`;
}

/* ------------------------------ 分节构造器 ------------------------------ */

function buildVoiceSections(state: SectionState): ContextSectionMeta[] {
  const { config, novel } = state;
  const result: ContextSectionMeta[] = [];
  if (config.customInstruction.trim()) {
    result.push(makeSection("instruction", "作者补充指令", config.customInstruction.trim(), 80));
  }
  if (config.includeStyleGuide) {
    const styleLines: string[] = [];
    pushIf(styleLines, novel.pov, `叙述视角：${novel.pov}`);
    pushIf(styleLines, novel.styleGuide, `文风要求：${novel.styleGuide}`);
    pushIf(styleLines, novel.forbiddenWords.length, `禁用词：${novel.forbiddenWords.join("、")}`);
    if (styleLines.length) result.push(makeSection("style", "文风指南", bulletList(styleLines), 35));
  }
  return result;
}

function buildOutlineSections(state: SectionState): ContextSectionMeta[] {
  const { config, novel, volume, currentChapter, chapterBlueprint } = state;
  const result: ContextSectionMeta[] = [];
  if (config.includeNovelOutline) {
    result.push(makeSection("novel-outline", "作品总纲", formatNovelOutline(novel.id), 50));
  }
  if (config.includeVolumeOutline && volume) {
    result.push(makeSection("volume-outline", `卷纲（${volume.title}）`, formatVolumeOutline(volume.id), 55));
  }
  if (config.includeChapterBlueprint && currentChapter) {
    result.push(makeSection("chapter-blueprint", "本章章纲", chapterBlueprint, 95));
  }
  return result;
}

function buildSummarySection(state: SectionState): ContextSectionMeta[] {
  const { config, chapters, chapterIndex } = state;
  if (!(config.includeChapterSummaries > 0 && chapterIndex !== null && chapterIndex > 1)) return [];
  const previous = chapters.slice(0, chapterIndex - 1).slice(-config.includeChapterSummaries);
  const lines = previous.map((ref) => {
    const rawContent =
      config.chapterSummaryMode === "tail" || !ref.chapter.summary ? getChapter(ref.chapter.id)?.content ?? "" : "";
    const summaryText =
      config.chapterSummaryMode === "tail"
        ? firstSentences(stripTags(rawContent).slice(-320), 2)
        : ref.chapter.summary || firstSentences(stripTags(rawContent), 3);
    return `第${ref.index}章《${ref.chapter.title}》：${summaryText || "（暂无摘要）"}`;
  });
  state.relevanceParts.push(...lines);
  return [makeSection("chapter-summaries", "前情摘要", lines.join("\n"), 30)];
}

function archiveBlock(archive: ReturnType<typeof listArchives>[number]): string {
  const lines: string[] = [`【第${archive.orderIndex}章《${archive.chapterTitle}》档案】`];
  pushIf(lines, archive.chapterSummary, archive.chapterSummary);
  if (archive.characterStates.length) {
    lines.push(
      `角色状态：${archive.characterStates
        .map((item) => `${item.name}—${item.state}${item.changes ? `（${item.changes}）` : ""}`)
        .join("；")}`,
    );
  }
  if (archive.settingStates.length) {
    lines.push(`设定状态：${archive.settingStates.map((item) => `${item.title}—${item.state}`).join("；")}`);
  }
  if (archive.ledger.length) {
    lines.push(`总账：${archive.ledger.map((item) => `${item.name} ${item.delta}（结余 ${item.balance}）`).join("；")}`);
  }
  if (archive.timeline.length) {
    lines.push(`时间线：${archive.timeline.map((item) => `${item.storyTime} ${item.event}`).join("；")}`);
  }
  return lines.join("\n");
}

function buildArchiveSection(state: SectionState): ContextSectionMeta[] {
  const { config, novel, chapterIndex } = state;
  if (!(config.includeArchives && chapterIndex !== null)) return [];
  const archives = listArchives(novel.id)
    .filter((archive) => archive.orderIndex < chapterIndex)
    .slice(-Math.max(1, config.archiveDepth));
  const blocks = archives.map(archiveBlock);
  state.relevanceParts.push(...blocks);
  return [makeSection("archives", "故事档案", blocks.join("\n\n"), 40)];
}

function buildCharacterSection(state: SectionState): ContextSectionMeta[] {
  const { config, novel, chapterIndex, input } = state;
  if (!config.includeCharacters) return [];
  const characters = listCharacters(novel.id);
  const nameOf = (targetId: string): string => characters.find((character) => character.id === targetId)?.name ?? "";
  const relevanceText = state.relevanceParts.join("\n").toLocaleLowerCase();
  const explicitIds = new Set(input.mentions?.filter((item) => item.type === "character").map((item) => item.id) ?? []);
  const lines = filterAiVisible(characters)
    .filter((character) => isAiVisibleAtChapter(character, chapterIndex) || explicitIds.has(character.id))
    .map((character, index) => ({
      character,
      index,
      score: scoreRelevance([character.name, ...character.aliases], relevanceText, character.pinned, explicitIds.has(character.id)),
    }))
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .map(({ character }) => characterLine(character, config.characterDetail, nameOf));
  return [makeSection("characters", "角色资料", lines.join("\n"), 25)];
}

function buildPlaceSection(state: SectionState): ContextSectionMeta[] {
  const { config, novel, chapterIndex, input } = state;
  if (!config.includeWorld) return [];
  const relevanceText = state.relevanceParts.join("\n").toLocaleLowerCase();
  const explicitIds = new Set(input.mentions?.filter((item) => item.type === "location").map((item) => item.id) ?? []);
  const places = filterAiVisible(listLocations(novel.id))
    .filter((place) => isAiVisibleAtChapter(place, chapterIndex) || explicitIds.has(place.id))
    .map((place) => ({
      place,
      score:
        scoreRelevance([place.name, ...place.aliases, ...place.tags], relevanceText, place.pinned, explicitIds.has(place.id)) +
        (IMPORTANCE_SCORE[place.importance] ?? 0),
    }))
    .sort((left, right) => right.score - left.score)
    .map(({ place }) => locationLine(place, config.characterDetail));
  return [makeSection("locations", "地点", places.join("\n"), 22)];
}

function buildWorldSection(state: SectionState): ContextSectionMeta[] {
  const { config, novel, chapterIndex, input } = state;
  if (!config.includeWorld) return [];
  const relevanceText = state.relevanceParts.join("\n").toLocaleLowerCase();
  const explicitIds = new Set(input.mentions?.filter((item) => item.type === "world").map((item) => item.id) ?? []);
  const settings = filterAiVisible(listWorld(novel.id))
    .filter((setting) => isAiVisibleAtChapter(setting, chapterIndex) || explicitIds.has(setting.id))
    .map((setting) => ({
      setting,
      score:
        scoreRelevance([setting.title, ...setting.tags], relevanceText, setting.pinned, explicitIds.has(setting.id)) +
        (IMPORTANCE_SCORE[setting.importance] ?? 0),
    }))
    .sort((left, right) => right.score - left.score || left.setting.orderIndex - right.setting.orderIndex)
    .map(({ setting }) => worldLine(setting, config.characterDetail));
  return [makeSection("world", "世界观设定", settings.join("\n"), 20)];
}

function buildForeshadowSection(state: SectionState): ContextSectionMeta[] {
  const { config, novel, chapters } = state;
  if (!config.includeForeshadows) return [];
  const relevanceText = state.relevanceParts.join("\n").toLocaleLowerCase();
  const openThreads = listForeshadows(novel.id)
    .filter((foreshadow) => foreshadow.status === "planted" || foreshadow.status === "advanced")
    .map((foreshadow, index) => ({
      foreshadow,
      index,
      score: scoreRelevance([foreshadow.title, foreshadow.description], relevanceText),
    }))
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .map(({ foreshadow }) => foreshadow);
  const lines = openThreads.map((foreshadow) => {
    const payoff = foreshadow.payoffChapterId
      ? chapters.find((ref) => ref.chapter.id === foreshadow.payoffChapterId)
      : undefined;
    return `- ${foreshadow.title}：${foreshadow.description}${payoff ? `（计划第${payoff.index}章回收）` : ""}［${foreshadow.status}］`;
  });
  return [makeSection("foreshadows", "伏笔清单", lines.join("\n"), 10)];
}

function buildLibrarySections(state: SectionState): ContextSectionMeta[] {
  return [
    ...buildCharacterSection(state),
    ...buildPlaceSection(state),
    ...buildWorldSection(state),
    ...buildForeshadowSection(state),
  ];
}

function buildSelectionSection(state: SectionState): ContextSectionMeta[] {
  const { config, input } = state;
  if (!(config.includeSelection && input.selection?.trim())) return [];
  return [makeSection("selection", "选中片段", input.selection.trim(), 100)];
}

type Mention = NonNullable<AssembledContextInput["mentions"]>[number];
type MentionLookups = {
  characters: Map<ID, ReturnType<typeof listCharacters>[number]>;
  locations: Map<ID, ReturnType<typeof listLocations>[number]>;
  worlds: Map<ID, ReturnType<typeof listWorld>[number]>;
  archives: Map<ID, ReturnType<typeof listArchives>[number]>;
  foreshadows: Map<ID, ReturnType<typeof listForeshadows>[number]>;
  chapterContents: Map<ID, string>;
};

function resolveCharacterMention(mention: Mention, lookups: MentionLookups, chapterIndex: number | null): string {
  const character = lookups.characters.get(mention.id);
  if (!character || !isAiVisibleAtChapter(character, chapterIndex, true)) return "";
  const statePart = character.currentState ? `当前：${preview(character.currentState, 100)}` : "";
  return `- 角色「${character.name}」：${character.identity} ${preview(character.personality, 100)} ${statePart}`.trim();
}

function resolveWorldMention(mention: Mention, lookups: MentionLookups, chapterIndex: number | null): string {
  const setting = lookups.worlds.get(mention.id);
  if (!setting || !isAiVisibleAtChapter(setting, chapterIndex, true)) return "";
  return `- 设定「${setting.title}」：${preview(setting.content || setting.summary, 200)}`;
}

function resolveLocationMention(mention: Mention, lookups: MentionLookups, chapterIndex: number | null): string {
  const place = lookups.locations.get(mention.id);
  if (!place || !isAiVisibleAtChapter(place, chapterIndex, true)) return "";
  return `- 地点「${place.name}」：${preview([place.summary, place.sensory, place.currentState].filter(Boolean).join(" "), 200)}`;
}

function resolveChapterMention(mention: Mention, lookups: MentionLookups, chapters: ChapterRef[]): string {
  const ref = chapters.find((item) => item.chapter.id === mention.id);
  if (!ref) return "";
  if (!lookups.chapterContents.has(ref.chapter.id)) {
    lookups.chapterContents.set(ref.chapter.id, getChapter(ref.chapter.id)?.content ?? "");
  }
  const fallback = preview(stripTags(lookups.chapterContents.get(ref.chapter.id) ?? ""), 200);
  return `- 第${ref.index}章《${ref.chapter.title}》：${ref.chapter.summary || fallback}`;
}

function resolveArchiveMention(mention: Mention, lookups: MentionLookups): string {
  const archive = lookups.archives.get(mention.id);
  if (!archive) return "";
  return `- 第${archive.orderIndex}章《${archive.chapterTitle}》档案：${preview(archive.chapterSummary, 200)}`;
}

function resolveForeshadowMention(mention: Mention, lookups: MentionLookups): string {
  const foreshadow = lookups.foreshadows.get(mention.id);
  if (!foreshadow) return "";
  return `- 伏笔「${foreshadow.title}」：${foreshadow.description}［${foreshadow.status}］`;
}

function resolveMention(mention: Mention, state: SectionState, lookups: MentionLookups): string {
  switch (mention.type) {
    case "character":
      return resolveCharacterMention(mention, lookups, state.chapterIndex);
    case "world":
      return resolveWorldMention(mention, lookups, state.chapterIndex);
    case "location":
      return resolveLocationMention(mention, lookups, state.chapterIndex);
    case "chapter":
      return resolveChapterMention(mention, lookups, state.chapters);
    case "archive":
      return resolveArchiveMention(mention, lookups);
    case "foreshadow":
      return resolveForeshadowMention(mention, lookups);
    default:
      return "";
  }
}

function buildMentionsSection(state: SectionState): ContextSectionMeta[] {
  if (!state.input.mentions?.length) return [];
  const novelId = state.novel.id;
  const lookups: MentionLookups = {
    characters: new Map(listCharacters(novelId).map((item) => [item.id, item])),
    locations: new Map(listLocations(novelId).map((item) => [item.id, item])),
    worlds: new Map(listWorld(novelId).map((item) => [item.id, item])),
    archives: new Map(listArchives(novelId).map((item) => [item.id, item])),
    foreshadows: new Map(listForeshadows(novelId).map((item) => [item.id, item])),
    chapterContents: new Map(),
  };
  const lines: string[] = [];
  for (const mention of state.input.mentions) {
    const resolved = resolveMention(mention, state, lookups);
    pushIf(lines, resolved, resolved);
  }
  return lines.length ? [makeSection("mentions", "引用资料", lines.join("\n"), 100)] : [];
}

/** 按展示顺序排列的分节构造器表：改顺序或加一节只需调整本表。 */
const SECTION_BUILDERS: readonly SectionBuilder[] = [
  buildVoiceSections,
  buildOutlineSections,
  buildSummarySection,
  buildArchiveSection,
  buildLibrarySections,
  buildSelectionSection,
  buildMentionsSection,
];

export interface SectionBuildParams {
  novel: Novel;
  config: ContextConfig;
  chapters: ChapterRef[];
  chapterIndex: number | null;
  currentChapter: Chapter | null;
  volume: Volume | undefined;
  input: AssembledContextInput;
}

/** 条件成立时追加一行，让多行格式化逻辑保持声明式。 */
function pushIf(target: string[], condition: unknown, value: string): void {
  if (condition) target.push(value);
}

export function buildContextSections(params: SectionBuildParams): ContextSectionMeta[] {
  const chapterBlueprint =
    params.currentChapter && params.config.includeChapterBlueprint ? formatBlueprint(params.currentChapter.id) : "";
  const currentTail = params.currentChapter ? stripTags(getChapter(params.currentChapter.id)?.content ?? "").slice(-4000) : "";
  const state: SectionState = {
    ...params,
    chapterBlueprint,
    relevanceParts: [
      params.input.selection ?? "",
      params.currentChapter?.title ?? "",
      params.currentChapter?.summary ?? "",
      chapterBlueprint,
      currentTail,
    ],
  };
  const sections: ContextSectionMeta[] = [];
  for (const builder of SECTION_BUILDERS) {
    for (const section of builder(state)) sections.push(section);
  }
  return sections;
}

export function buildWorkInfoSection(
  novel: Novel,
  currentChapter: Chapter | null,
  chapterIndex: number | null,
  volume: Volume | undefined,
): ContextSectionMeta {
  const headerLines: string[] = [`【作品】${novel.title}${novel.genre ? `（${novel.genre}）` : ""}`];
  if (novel.synopsis) headerLines.push(`【简介】${preview(novel.synopsis, 200)}`);
  if (currentChapter) {
    headerLines.push(`【当前章节】第${chapterIndex ?? "?"}章《${currentChapter.title}》${volume ? `（${volume.title}）` : ""}`);
    if (currentChapter.summary) headerLines.push(`【本章已有摘要】${currentChapter.summary}`);
  }
  return makeSection("work-info", "作品信息", headerLines.join("\n"), 91);
}

export type { ContextSectionId };
