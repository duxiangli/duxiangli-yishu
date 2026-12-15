/**
 * 书稿 / 设定域路由声明式工具箱。
 *
 * 只用「字段白名单 + 枚举规则 + 生命周期钩子」描述路由，
 * 由工厂统一处理请求体、父资源存在性、乐观锁、syncId 与响应包装，
 * 避免 29 个路由重复同一套样板代码。
 */
import { z } from "zod";
import { ApiError, bad, handle, notFound, ok } from "@/lib/api-utils";
import { tx } from "@/lib/db";
import * as repo from "@/lib/repo";
import type {
  Chapter,
  ChapterBlueprint,
  Character,
  Foreshadow,
  Location,
  Novel,
  NovelOutline,
  PromptPreset,
  StoryArchive,
  Volume,
  VolumeOutline,
  WorldSetting,
} from "@/lib/types";
import { LOCATION_KINDS } from "@/lib/types";
import { countWords } from "./text";
import { isValidNovelWordGoal, MAX_NOVEL_WORD_GOAL } from "@/lib/novel-goal";
import { LOCATION_FIELDS } from "./location-fields";
import {
  AI_FEATURES,
  ARCHIVE_STATUSES,
  CHAPTER_STATUSES,
  CHARACTER_ROLES,
  FORESHADOW_STATUSES,
  NOVEL_STATUSES,
  WORLD_CATEGORIES,
  WORLD_IMPORTANCES,
  optionalSyncId,
  pickEnum,
  pickFields,
  queryParam,
  readBody,
  requireQueryParam,
  requireString,
  isObject,
  type FieldSpec,
  type Json,
} from "./http";
import { hasChapterLocks, reanchorChapterLocks, type LockReanchorSummary } from "@/lib/locks/repo";
import { notifyMemoryChapterContentEditedIfIndexed } from "@/lib/memory/repo";
import { hasBookMemoryDb } from "@/lib/memory/db";
import { evaluateExtractionThrottle } from "@/lib/memory/extractor";
import { countProvenanceByChapter, countProvenanceByNovel } from "@/lib/review/repo";
import { countMigrationCharacterReferences } from "@/lib/universe/repo";
import { removeAssetFiles } from "@/lib/universe/assets";
import { listAssets } from "@/lib/universe/repo";
import { pendingBlueprintChapterIds } from "@/lib/ai/agent/store";
import { CODEX_GROUPS, moveCodexEntry, orderCodexEntries } from "@/lib/editor/codex-order";
import { getCodexOrder, saveCodexOrder } from "@/lib/db/codex-order";

/* ------------------------------ 字段表 ------------------------------ */

export const FIELDS = {
  novel: {
    title: "str", subtitle: "str", author: "str", genre: "str", tags: "str[]", synopsis: "str",
    coverKey: "str", wordGoal: "num", targetChapters: "num", styleGuide: "str", pov: "str", forbiddenWords: "str[]",
  } as FieldSpec,
  volume: { title: "str", summary: "str", orderIndex: "num" } as FieldSpec,
  chapterCreate: { title: "str", content: "str", volumeId: "str|null", orderIndex: "num" } as FieldSpec,
  chapterPatch: { title: "str", content: "str", summary: "str", notes: "str", orderIndex: "num" } as FieldSpec,
  character: {
    name: "str", aliases: "str[]", role: "str", gender: "str", age: "str", identity: "str",
    appearance: "str", personality: "str", goals: "str", secrets: "str", arc: "str", speechStyle: "str",
    relations: "json", currentState: "str", aiVisible: "bool", revealAtChapter: "num|null", tags: "str[]", pinned: "bool",
  } as FieldSpec,
  world: {
    title: "str", category: "str", parentId: "str|null", summary: "str", content: "str", tags: "str[]",
    aiVisible: "bool", revealAtChapter: "num|null", orderIndex: "num", pinned: "bool",
  } as FieldSpec,
  location: LOCATION_FIELDS,
  foreshadow: {
    title: "str", description: "str", plantedChapterId: "str|null", payoffChapterId: "str|null", status: "str", notes: "str",
  } as FieldSpec,
  archive: {
    chapterId: "str|null", chapterTitle: "str", orderIndex: "num", chapterSummary: "str",
    characterStates: "json", settingStates: "json", ledger: "json", timeline: "json", foreshadows: "json", conflicts: "json",
    status: "str", sourceWordCount: "num", generatedBy: "str", model: "str",
  } as FieldSpec,
  preset: {
    novelId: "str|null", name: "str", systemPrompt: "str", userTemplate: "str", temperature: "num", modelRole: "str", enabled: "bool",
  } as FieldSpec,
  blueprint: {
    goal: "str", pov: "str", conflict: "str", emotionalArc: "str", scenes: "json", plotPoints: "str[]", hooks: "str[]",
    suspense: "str", twist: "str", targetWords: "num", notes: "str",
  } as FieldSpec,
  novelOutline: {
    premise: "str", theme: "str", tone: "str", mainPlot: "str", subplots: "str[]", characterArcs: "json",
    worldRules: "str[]", ending: "str", hooks: "str[]",
  } as FieldSpec,
  volumeOutline: { summary: "str", arcGoal: "str", keyEvents: "str[]", foreshadowPlan: "str[]" } as FieldSpec,
} as const;

export interface EnumRule {
  key: string;
  allowed: readonly string[];
  label: string;
}

export const RULES = {
  novelStatus: { key: "status", allowed: NOVEL_STATUSES, label: "作品状态" },
  chapterStatus: { key: "status", allowed: CHAPTER_STATUSES, label: "章节状态" },
  characterRole: { key: "role", allowed: CHARACTER_ROLES, label: "角色定位" },
  worldCategory: { key: "category", allowed: WORLD_CATEGORIES, label: "设定分类" },
  worldImportance: { key: "importance", allowed: WORLD_IMPORTANCES, label: "重要程度" },
  locationKind: { key: "kind", allowed: LOCATION_KINDS, label: "地点类型" },
  foreshadowStatus: { key: "status", allowed: FORESHADOW_STATUSES, label: "伏笔状态" },
  archiveStatus: { key: "status", allowed: ARCHIVE_STATUSES, label: "档案状态" },
  archiveSource: { key: "generatedBy", allowed: ["ai", "manual"], label: "档案来源" },
  modelRole: { key: "modelRole", allowed: ["chat", "prose"], label: "模型角色" },
  aiFeature: { key: "feature", allowed: AI_FEATURES, label: "功能类型" },
} as const satisfies Record<string, EnumRule>;

/* ------------------------------ 通用助手 ------------------------------ */

export function assertSyncId(body: Json, existing: (id: string) => unknown): string | undefined {
  const syncId = optionalSyncId(body);
  if (syncId === null) throw new ApiError("ID 格式无效", 400);
  if (syncId && existing(syncId)) throw new ApiError("ID 已存在", 409);
  return syncId ?? undefined;
}

export function assertOptimisticVersion(expected: unknown, currentUpdatedAt: string, message: string): void {
  if (expected !== undefined && expected !== currentUpdatedAt) throw new ApiError(message, 409);
}

export function trimField(input: Record<string, unknown>, key: string, message: string): string | null {
  if (typeof input[key] !== "string") return null;
  const trimmed = (input[key] as string).trim();
  input[key] = trimmed;
  return trimmed.length > 0 ? null : message;
}

export function applyEnums(body: Json, input: Record<string, unknown>, rules: readonly EnumRule[]): void {
  for (const rule of rules) {
    const selected = pickEnum(body, rule.key, rule.allowed, rule.label);
    if (selected !== undefined) input[rule.key] = selected;
  }
}

export const SYNC_EXISTS = {
  novel: (id: string) => repo.getNovel(id),
  volume: (id: string) => repo.getVolume(id),
  chapter: (id: string) => repo.getChapter(id),
} as const;

export function findForeshadowById(id: string): Foreshadow | undefined {
  for (const novel of repo.listNovels()) {
    const found = repo.listForeshadows(novel.id).find((item) => item.id === id);
    if (found) return found;
  }
  return undefined;
}

export function clampTemperatureFields(input: Record<string, unknown>): void {
  if (typeof input.temperature === "number") {
    input.temperature = Math.min(2, Math.max(0, input.temperature));
  }
}

export function characterArcsIssue(value: unknown): string | null {
  if (value === undefined) return null;
  const valid =
    Array.isArray(value) &&
    value.every((item) => isObject(item) && typeof item.character === "string" && typeof item.arc === "string");
  return valid ? null : "characterArcs 格式不正确";
}

export function relationsIssue(value: unknown): string | null {
  if (value === undefined) return null;
  const valid =
    Array.isArray(value) &&
    value.every((item) => isObject(item) && typeof item.targetId === "string" && typeof item.relation === "string");
  return valid ? null : "relations 格式不正确";
}

export function worldParentIssue(parentId: string | null | undefined, novelId: string, selfId?: string): string | null {
  if (!parentId) return null;
  if (selfId && parentId === selfId) return "父级设定不能是自身";
  const parent = repo.getWorld(parentId);
  return parent && parent.novelId === novelId ? null : "父级设定不存在或不属于该作品";
}

export function foreshadowChapterIssue(chapterId: unknown, novelId: string, side: "planted" | "payoff"): string | null {
  if (!chapterId) return null;
  const chapter = typeof chapterId === "string" ? repo.getChapter(chapterId) : undefined;
  if (chapter && chapter.novelId === novelId) return null;
  return side === "planted" ? "埋设章节不存在或不属于该作品" : "回收章节不存在或不属于该作品";
}

export function chapterVolumeIssue(volumeId: unknown, novelId: string): string | null {
  if (typeof volumeId !== "string") return null;
  const volume = repo.getVolume(volumeId);
  return volume && volume.novelId === novelId ? null : "卷不存在或不属于该作品";
}

const ARCHIVE_ARRAY_KEYS = ["characterStates", "settingStates", "ledger", "timeline", "foreshadows", "conflicts"] as const;

export function archiveInputIssue(input: Record<string, unknown>, novelId: string): string | null {
  for (const key of ARCHIVE_ARRAY_KEYS) {
    const value = input[key];
    if (value !== undefined && !Array.isArray(value)) return `${key} 必须是数组`;
  }
  if (typeof input.chapterId === "string") {
    const chapter = repo.getChapter(input.chapterId);
    if (!chapter || chapter.novelId !== novelId) return "章节不存在或不属于该作品";
  }
  return null;
}

export function presetNovelIssue(input: Record<string, unknown>): string | null {
  if (typeof input.novelId !== "string") return null;
  return repo.getNovel(input.novelId) ? null : "作品不存在";
}

export function validateBlueprintPatch(patch: Record<string, unknown>): string | null {
  if (patch.scenes !== undefined && !Array.isArray(patch.scenes)) return "scenes 必须是数组";
  for (const key of ["suspense", "twist"] as const) {
    const value = patch[key];
    if (value !== undefined && value !== "low" && value !== "medium" && value !== "high") {
      return `${key === "suspense" ? "悬念强度" : "转折强度"}只能是 low、medium、high`;
    }
  }
  return null;
}

/* ------------------------------ 领域校验 / 副效应 / 守卫 ------------------------------ */

export function novelWordGoalIssue(input: Record<string, unknown>): string | null {
  if (input.wordGoal === undefined) return null;
  if (isValidNovelWordGoal(input.wordGoal as number)) return null;
  return `全书目标字数必须是 0 至 ${MAX_NOVEL_WORD_GOAL.toLocaleString("zh-CN")} 之间的整数`;
}

export function prepareChapterWordCount(patch: Record<string, unknown>): void {
  if (typeof patch.content === "string") patch.wordCount = countWords(patch.content);
}

export function finalizeCreatedChapter(created: Chapter, input: Record<string, unknown>): Chapter {
  return typeof input.content === "string"
    ? repo.updateChapter(created.id, { wordCount: countWords(input.content) })
    : created;
}

export function chaptersForRequest(novelId: string, request: Request): Chapter[] {
  let items = repo.listChapters(novelId, queryParam(request, "view") !== "summary");
  const volumeId = queryParam(request, "volumeId");
  if (volumeId) items = items.filter((chapter) => chapter.volumeId === volumeId);
  return items;
}

export function applyChapterContentEffects(
  current: Chapter,
  next: Chapter,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  let lockSummary: LockReanchorSummary | undefined;
  let memoryExtractionHint: Record<string, unknown> | undefined;
  if (typeof patch.content === "string" && patch.content !== current.content) {
    repo.markArchiveStale(current.id);
    repo.markArchivesStaleAfter(current.novelId, current.orderIndex);
    lockSummary = reanchorChapterLocks(current.id);
    notifyMemoryChapterContentEditedIfIndexed(current.novelId, current.id, next.content, next.title);
    if (hasBookMemoryDb(current.novelId)) {
      try {
        const throttle = evaluateExtractionThrottle(current.novelId, current.id, "auto_switch");
        memoryExtractionHint = {
          autoExtractOnLeave: Boolean(repo.getSettings().memoryAutoExtractOnLeave),
          ...throttle,
        };
      } catch {
        /* 章节尚未写入记忆库时静默 */
      }
    }
  }
  return {
    ...next,
    ...(lockSummary ? { lockSummary } : {}),
    ...(memoryExtractionHint ? { memoryExtractionHint } : {}),
  };
}

export async function removeNovelWithAssets(novel: Novel): Promise<void> {
  const assets = listAssets(novel.id);
  repo.deleteNovel(novel.id);
  await removeAssetFiles(assets);
}

export const DELETE_GUARDS = {
  novel: (current: Novel) => {
    if (!countProvenanceByNovel(current.id)) return null;
    return { message: "作品存在本地存证，请先导出或删除存证记录" };
  },
  chapter: (current: Chapter) => {
    if (hasChapterLocks(current.id)) return { message: "该章有锁定金句，请先解锁或导出备份", status: 409 };
    if (countProvenanceByChapter(current.id)) return { message: "章节存在本地存证，请先导出或删除存证记录" };
    return null;
  },
  character: (current: Character) => {
    if (!countMigrationCharacterReferences(current.id)) return null;
    return { message: "角色仍被迁徙事件引用，请先修改或删除相关事件" };
  },
  preset: (current: PromptPreset) => {
    if (!current.isBuiltin) return null;
    return { message: "内置预设不可删除，可通过 PATCH 停用" };
  },
} as const;

/* ------------------------------ 集合路由工厂 ------------------------------ */

export interface CollectionRoutesConfig<T> {
  scope?: "novel" | "global";
  fields: FieldSpec;
  list?: (novelId: string, request: Request) => T[];
  get?: (request: Request) => Promise<Response> | Response;
  create: (novelId: string, input: Record<string, unknown>) => T;
  requiredText?: { key: string; label: string };
  requiredEnum?: { key: string; allowed: readonly string[]; label: string; missingMessage: string };
  enums?: readonly EnumRule[];
  prepare?: (input: Record<string, unknown>, body: Json, novelId: string) => void;
  validate?: (input: Record<string, unknown>, body: Json, novelId: string) => string | null;
  syncExists?: (id: string) => unknown;
  afterCreate?: (created: T, input: Record<string, unknown>) => T;
  shapeList?: (items: T[], request: Request, novelId: string) => unknown;
}

export function defineCollectionRoutes<T>(config: CollectionRoutesConfig<T>) {
  const scope = config.scope ?? "novel";
  const GET = handle(async (request: Request) => {
    if (config.get) return config.get(request);
    const novelId = requireQueryParam(request, "novelId", "novelId");
    if (!repo.getNovel(novelId)) return ok({ items: [] });
    const items = config.list ? config.list(novelId, request) : [];
    return ok(config.shapeList ? config.shapeList(items, request, novelId) : { items });
  });

  const POST = handle(async (request: Request) => {
    const body = await readBody(request);
    let novelId = "";
    if (scope === "novel") {
      novelId = requireString(body, "novelId", "novelId");
      if (!repo.getNovel(novelId)) return notFound("作品不存在");
    }
    let requiredTextValue: string | undefined;
    if (config.requiredText) {
      requiredTextValue = requireString(body, config.requiredText.key, config.requiredText.label);
    }
    let requiredEnumValue: string | undefined;
    if (config.requiredEnum) {
      requiredEnumValue = pickEnum(body, config.requiredEnum.key, config.requiredEnum.allowed, config.requiredEnum.label);
      if (!requiredEnumValue) return bad(config.requiredEnum.missingMessage);
    }
    const input = pickFields(body, config.fields) as Record<string, unknown>;
    if (requiredTextValue !== undefined && config.requiredText) input[config.requiredText.key] = requiredTextValue;
    if (requiredEnumValue !== undefined && config.requiredEnum) input[config.requiredEnum.key] = requiredEnumValue;
    applyEnums(body, input, config.enums ?? []);
    if (config.prepare) config.prepare(input, body, novelId);
    if (config.validate) {
      const issue = config.validate(input, body, novelId);
      if (issue) return bad(issue);
    }
    if (config.syncExists) {
      const syncId = assertSyncId(body, config.syncExists);
      if (syncId) input.id = syncId;
    }
    let created = config.create(novelId, input);
    if (config.afterCreate) created = config.afterCreate(created, input);
    return ok(created, { status: 201 });
  });

  return { GET, POST };
}

/* ------------------------------ 单条资源工厂 ------------------------------ */

export interface EntityItemConfig<T extends { id: string; updatedAt: string }, P extends Record<string, string> = { id: string }> {
  fields: FieldSpec;
  read: (params: P) => T | undefined;
  update: (current: T, patch: Record<string, unknown>, params: P) => T;
  remove?: (current: T, params: P) => void | Promise<void>;
  notFound: string;
  enums?: readonly EnumRule[];
  optimisticMessage?: string;
  optimisticTiming?: "before" | "after";
  readBeforeBody?: boolean;
  noLookupBeforePatch?: boolean;
  transactional?: boolean;
  allowEmptyPatch?: boolean;
  trim?: ReadonlyArray<{ key: string; message: string }>;
  prepare?: (patch: Record<string, unknown>, body: Json, current?: T) => void;
  validate?: (patch: Record<string, unknown>, body: Json, current: T, params: P) => string | null;
  afterUpdate?: (next: T, current: T, patch: Record<string, unknown>, body: Json) => unknown;
  deleteGuard?: (current: T, params: P) => { message: string; status?: number } | null;
}

export function defineEntityItem<T extends { id: string; updatedAt: string }, P extends Record<string, string> = { id: string }>(
  config: EntityItemConfig<T, P>,
) {
  const GET = handle<P>(async (_request, { params }) => {
    const current = config.read(params);
    if (!current) return notFound(config.notFound);
    return ok(current);
  });

  const PATCH = handle<P>(async (request, { params }) => {
    let current: T | undefined;
    let body: Json;
    if (config.noLookupBeforePatch) {
      body = await readBody(request);
    } else if (config.readBeforeBody) {
      body = await readBody(request);
      current = config.read(params);
      if (!current) return notFound(config.notFound);
    } else {
      current = config.read(params);
      if (!current) return notFound(config.notFound);
      body = await readBody(request);
    }

    if (current && config.optimisticMessage && config.optimisticTiming !== "after") {
      assertOptimisticVersion(body.expectedUpdatedAt, current.updatedAt, config.optimisticMessage);
    }
    const patch = pickFields(body, config.fields) as Record<string, unknown>;
    applyEnums(body, patch, config.enums ?? []);
    for (const rule of config.trim ?? []) {
      const issue = trimField(patch, rule.key, rule.message);
      if (issue) return bad(issue);
    }
    if (config.prepare) config.prepare(patch, body, current);
    if (config.validate && current) {
      const issue = config.validate(patch, body, current, params);
      if (issue) return bad(issue);
    }
    if (!config.allowEmptyPatch && Object.keys(patch).length === 0) return bad("没有可更新的字段");

    const run = () => {
      let target = current;
      if (!target || config.noLookupBeforePatch || config.transactional) {
        target = config.read(params);
        if (!target) return notFound(config.notFound);
      }
      if (config.optimisticMessage && config.optimisticTiming === "after") {
        assertOptimisticVersion(body.expectedUpdatedAt, target.updatedAt, config.optimisticMessage);
      }
      const next = config.update(target, patch, params);
      return ok(config.afterUpdate ? config.afterUpdate(next, target, patch, body) : next);
    };
    return config.transactional ? tx(run) : run();
  });

  const DELETE = handle<P>(async (_request, { params }) => {
    const current = config.read(params);
    if (!current) return notFound(config.notFound);
    if (config.deleteGuard) {
      const guard = config.deleteGuard(current, params);
      if (guard) return bad(guard.message, guard.status ?? 400);
    }
    if (config.remove) await config.remove(current, params);
    return ok({ ok: true });
  });

  return { GET, PATCH, DELETE };
}

export interface ReadDeleteConfig<T, P extends Record<string, string> = { id: string }> {
  read: (params: P) => T | undefined;
  remove: (current: T) => void | Promise<void>;
  notFound: string;
}

export function defineReadDeleteItem<T, P extends Record<string, string> = { id: string }>(config: ReadDeleteConfig<T, P>) {
  const GET = handle<P>(async (_request, { params }) => {
    const current = config.read(params);
    if (!current) return notFound(config.notFound);
    return ok(current);
  });
  const DELETE = handle<P>(async (_request, { params }) => {
    const current = config.read(params);
    if (!current) return notFound(config.notFound);
    await config.remove(current);
    return ok({ ok: true });
  });
  return { GET, DELETE };
}

/* ------------------------------ 专用集合读取器 ------------------------------ */

export function readArchiveCollection(request: Request): Response {
  const novelId = queryParam(request, "novelId");
  const chapterId = queryParam(request, "chapterId");
  if (chapterId) {
    const chapter = repo.getChapter(chapterId);
    if (!chapter) return notFound("章节不存在");
    const archive = repo.getArchiveByChapter(chapterId);
    if (novelId && novelId === chapter.novelId) {
      return ok({ item: archive ?? null, items: repo.listArchives(novelId) });
    }
    if (!archive) return ok({ item: null, items: [] });
    return ok({ ...archive, item: archive, items: [archive] });
  }
  if (!novelId) return bad("缺少查询参数 novelId 或 chapterId");
  if (!repo.getNovel(novelId)) return ok({ items: [] });
  return ok({ items: repo.listArchives(novelId) });
}

export function readPresetCollection(request: Request): Response {
  const novelId = queryParam(request, "novelId");
  return ok({ items: repo.listPresets(novelId ?? undefined) });
}

export function readBlueprintCollection(request: Request): Response {
  const novelId = requireQueryParam(request, "novelId", "novelId");
  if (!repo.getNovel(novelId)) return ok({ items: [] });
  return ok({ items: repo.listBlueprints(novelId), pendingChapterIds: pendingBlueprintChapterIds(novelId) });
}

/* ------------------------------ 章纲 / 大纲配置 ------------------------------ */

export const BLUEPRINT_READ: (params: { id: string }) => ChapterBlueprint | undefined = ({ id }) =>
  repo.getChapter(id) ? repo.getBlueprint(id, false) : undefined;

export const NOVEL_OUTLINE_READ: (params: { novelId: string }) => NovelOutline | undefined = ({ novelId }) =>
  repo.getNovel(novelId) ? repo.getNovelOutline(novelId, false) : undefined;

export const VOLUME_OUTLINE_READ: (params: { volumeId: string }) => VolumeOutline | undefined = ({ volumeId }) =>
  repo.getVolume(volumeId) ? repo.getVolumeOutline(volumeId, false) : undefined;

/* ------------------------------ codex-order ------------------------------ */

const codexMoveSchema = z.object({
  novelId: z.string(),
  group: z.enum(CODEX_GROUPS),
  id: z.string(),
  anchor: z.string(),
  after: z.boolean(),
});

export function defineCodexOrderRoutes() {
  const GET = handle(async (request: Request) => {
    const novelId = requireQueryParam(request, "novelId", "作品");
    if (!repo.getNovel(novelId)) return notFound("作品不存在");
    return ok(getCodexOrder(novelId));
  });

  const POST = handle(async (request: Request) => {
    const parsed = codexMoveSchema.safeParse(await readBody(request));
    if (!parsed.success) return bad("资料排序参数无效");
    const { novelId, group, id, anchor, after } = parsed.data;
    if (!repo.getNovel(novelId)) return notFound("作品不存在");
    const entries: Array<{ id: string; parentId?: string | null }> =
      group === "characters"
        ? repo.listCharacters(novelId)
        : group === "locations"
          ? repo.listLocations(novelId)
          : group === "foreshadows"
            ? repo.listForeshadows(novelId)
            : repo.listWorld(novelId).filter((card) => (card.category === "item") === (group === "items"));
    const ids = new Set(entries.map((entry) => entry.id));
    const effectiveParent = (entry: (typeof entries)[number]) =>
      entry.parentId && ids.has(entry.parentId) ? entry.parentId : null;
    const source = entries.find((entry) => entry.id === id);
    const target = entries.find((entry) => entry.id === anchor);
    if (!source || !target || effectiveParent(source) !== effectiveParent(target)) {
      return bad("只能在同一组同一层级内调整顺序");
    }
    const currentOrder = getCodexOrder(novelId);
    const ordered = orderCodexEntries(entries, currentOrder[group] ?? [], (entry) => entry.id).map((entry) => entry.id);
    const next = moveCodexEntry(ordered, id, anchor, after);
    saveCodexOrder(novelId, group, next);
    return ok({ ...currentOrder, [group]: next });
  });

  return { GET, POST };
}

/* ------------------------------ 类型出口（给路由配置用） ------------------------------ */

export type {
  Chapter,
  ChapterBlueprint,
  Character,
  Foreshadow,
  Location,
  Novel,
  NovelOutline,
  PromptPreset,
  StoryArchive,
  Volume,
  VolumeOutline,
  WorldSetting,
};
