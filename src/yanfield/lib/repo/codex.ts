/**
 * 设定库仓储：角色、世界观设定、伏笔、地点与故事档案。
 */
import { get, nowIso, tx } from "../db";
import { getBookMemoryDb, hasBookMemoryDb, hasBookWorkspace } from "../memory/db";
import {
  formatCharacterProfileMarkdown,
  formatLocationProfileMarkdown,
  formatWorldProfileMarkdown,
  writeBibleEntityMarkdown,
} from "../memory/disk-writer";
import {
  archiveMemoryEntityIfIndexed,
  getMemoryEntityBaseState,
  upsertMemoryEntity,
  upsertMemoryHook,
} from "../memory/repo";
import { LOCATION_KINDS } from "../types";
import type {
  ArchiveStatus,
  Character,
  CharacterRelation,
  CharacterRole,
  Foreshadow,
  ForeshadowStatus,
  ID,
  Location,
  LocationKind,
  MemoryEntityType,
  MemoryHookState,
  StoryArchive,
  WorldCategory,
  WorldImportance,
  WorldSetting,
} from "../types";
import { uid } from "../ui/cn";
import { getChapter } from "./manuscript";
import { b, makeTable, must, n, pickEnum, s, type KeptIdentity } from "./shared";

/* ============================== 表描述 ============================== */

const characters = makeTable<Character>({
  table: "characters",
  fields: [
    "id", "novelId", "name", "aliases", "role", "gender", "age", "identity", "appearance",
    "personality", "goals", "secrets", "arc", "speechStyle", "relations", "currentState",
    "aiVisible", "revealAtChapter", "tags", "pinned", "createdAt", "updatedAt",
  ],
  writable: [
    "name", "aliases", "role", "gender", "age", "identity", "appearance", "personality",
    "goals", "secrets", "arc", "speechStyle", "relations", "currentState", "aiVisible",
    "revealAtChapter", "tags", "pinned",
  ],
  json: ["aliases", "relations", "tags"],
  flags: ["aiVisible", "pinned"],
  nullableNumber: ["revealAtChapter"],
  fallbacks: { role: "supporting" },
});

const worldSettings = makeTable<WorldSetting>({
  table: "world_settings",
  fields: [
    "id", "novelId", "parentId", "title", "category", "importance", "summary", "content",
    "tags", "aiVisible", "revealAtChapter", "orderIndex", "pinned", "createdAt", "updatedAt",
  ],
  writable: [
    "parentId", "title", "category", "importance", "summary", "content", "tags", "aiVisible",
    "revealAtChapter", "orderIndex", "pinned",
  ],
  json: ["tags"],
  flags: ["aiVisible", "pinned"],
  nullableText: ["parentId"],
  nullableNumber: ["revealAtChapter"],
  numbers: ["orderIndex"],
  fallbacks: { category: "custom", importance: "medium" },
  readers: {
    importance: (raw) => pickEnum(raw, ["high", "medium", "low"], "medium"),
  },
});

const foreshadows = makeTable<Foreshadow>({
  table: "foreshadows",
  fields: [
    "id", "novelId", "title", "description", "plantedChapterId", "payoffChapterId", "status",
    "notes", "createdAt", "updatedAt",
  ],
  writable: ["title", "description", "plantedChapterId", "payoffChapterId", "status", "notes"],
  nullableText: ["plantedChapterId", "payoffChapterId"],
  fallbacks: { status: "planted" },
});

const locations = makeTable<Location>({
  table: "locations",
  fields: [
    "id", "novelId", "parentId", "name", "aliases", "kind", "importance", "summary", "sensory",
    "layout", "occupants", "rules", "storyRole", "currentState", "tags", "aiVisible",
    "revealAtChapter", "pinned", "createdAt", "updatedAt",
  ],
  writable: [
    "parentId", "name", "aliases", "kind", "importance", "summary", "sensory", "layout",
    "occupants", "rules", "storyRole", "currentState", "tags", "aiVisible", "revealAtChapter", "pinned",
  ],
  json: ["aliases", "tags"],
  flags: ["aiVisible", "pinned"],
  nullableText: ["parentId"],
  nullableNumber: ["revealAtChapter"],
  fallbacks: { kind: "other", importance: "medium" },
  readers: {
    kind: (raw) => pickEnum(raw, LOCATION_KINDS, "other"),
    importance: (raw) => pickEnum(raw, ["high", "medium", "low"], "medium"),
  },
});

const archives = makeTable<StoryArchive>({
  table: "story_archives",
  fields: [
    "id", "novelId", "chapterId", "chapterTitle", "orderIndex", "chapterSummary",
    "characterStates", "settingStates", "ledger", "timeline", "foreshadows", "conflicts",
    "status", "sourceWordCount", "generatedBy", "model", "createdAt", "updatedAt",
  ],
  writable: [
    "chapterId", "chapterTitle", "orderIndex", "chapterSummary", "characterStates",
    "settingStates", "ledger", "timeline", "foreshadows", "conflicts", "status",
    "sourceWordCount", "generatedBy", "model",
  ],
  json: ["characterStates", "settingStates", "ledger", "timeline", "foreshadows", "conflicts"],
  nullableText: ["chapterId"],
  numbers: ["orderIndex", "sourceWordCount"],
  fallbacks: { status: "fresh", generatedBy: "ai" },
  readers: {
    generatedBy: (raw) => (s(raw, "ai") === "manual" ? "manual" : "ai"),
  },
});

/* ============================== 记忆工作区同步 ============================== */

function syncEntityIfMemoryActive(
  novelId: ID,
  entity: {
    id: string;
    type: MemoryEntityType;
    name: string;
    aliases: string[];
    defaultBaseState: Record<string, unknown>;
    createdAt: string;
    updatedAt: string;
  },
  profileMarkdown: string,
): void {
  if (!hasBookWorkspace(novelId)) return;
  const storedState = getMemoryEntityBaseState(novelId, entity.id);
  const baseState = storedState ?? entity.defaultBaseState;
  const relativePath = writeBibleEntityMarkdown(
    novelId,
    {
      id: entity.id,
      type: entity.type,
      name: entity.name,
      aliases: entity.aliases,
      isArchived: false,
      baseState,
      createdAt: entity.createdAt,
      updatedAt: entity.updatedAt,
    },
    profileMarkdown,
  );
  if (!hasBookMemoryDb(novelId)) return;
  upsertMemoryEntity(novelId, {
    id: entity.id,
    type: entity.type,
    name: entity.name,
    aliases: entity.aliases,
    l1DocPath: relativePath,
    baseState,
  });
}

function syncForeshadowIfMemoryActive(foreshadow: Foreshadow): void {
  if (!hasBookMemoryDb(foreshadow.novelId) || !foreshadow.plantedChapterId) return;
  const memoryDb = getBookMemoryDb(foreshadow.novelId);
  const plantedRow = memoryDb
    .prepare("SELECT seq_order FROM chapters WHERE id = ?")
    .get(foreshadow.plantedChapterId) as { seq_order: number } | undefined;
  if (!plantedRow) return;
  const hookStates: Record<ForeshadowStatus, MemoryHookState> = {
    planted: "open",
    advanced: "triggered",
    paid: "closed",
    dropped: "abandoned",
  };
  let closedSeqOrder: number | null = null;
  if (foreshadow.payoffChapterId) {
    const payoffRow = memoryDb
      .prepare("SELECT seq_order FROM chapters WHERE id = ?")
      .get(foreshadow.payoffChapterId) as { seq_order: number } | undefined;
    closedSeqOrder = payoffRow ? Number(payoffRow.seq_order) : null;
  }
  upsertMemoryHook(foreshadow.novelId, {
    id: foreshadow.id,
    title: foreshadow.title,
    description: foreshadow.description || foreshadow.notes || "",
    plantedChapterId: foreshadow.plantedChapterId,
    plantedSeqOrder: Number(plantedRow.seq_order),
    state: hookStates[foreshadow.status] ?? "open",
    closedChapterId: foreshadow.payoffChapterId,
    closedSeqOrder,
  });
}

function stampInsert<T extends object>(
  record: T,
  keep: KeptIdentity | undefined,
  now: string,
): { insertRecord: T; returned: T } {
  const stamps = {
    createdAt: keep?.createdAt ?? now,
    updatedAt: keep?.updatedAt ?? now,
  };
  const insertRecord = { ...record, ...stamps } as T;
  const returned = keep ? insertRecord : record;
  return { insertRecord, returned };
}

/* ============================== 角色 ============================== */

export function listCharacters(novelId: ID): Character[] {
  return characters.where("novel_id = ?", [novelId], "pinned DESC, created_at");
}

export function getCharacter(id: ID): Character | undefined {
  return characters.byId(id);
}

type CharacterDraft = Partial<Character> & { name: string };

export function createCharacter(novelId: ID, input: CharacterDraft, keep?: KeptIdentity): Character {
  const at = nowIso();
  const id = keep?.id ?? uid("char");
  const scaffold: Character = {
    id,
    novelId,
    name: input.name,
    role: "supporting",
    aliases: [],
    gender: "",
    appearance: "",
    age: "",
    personality: "",
    identity: "",
    goals: "",
    arc: "",
    secrets: "",
    speechStyle: "",
    relations: [],
    currentState: "",
    pinned: false,
    tags: [],
    aiVisible: true,
    revealAtChapter: null,
    createdAt: at,
    updatedAt: at,
  };
  const merged: Character = { ...scaffold, ...input, id, novelId };
  const { insertRecord, returned } = stampInsert(merged, keep, at);
  characters.insert(insertRecord);
  syncEntityIfMemoryActive(
    returned.novelId,
    {
      id: returned.id,
      type: "character",
      name: returned.name,
      aliases: returned.aliases,
      defaultBaseState: { role: returned.role, identity: returned.identity, currentState: returned.currentState },
      createdAt: returned.createdAt,
      updatedAt: returned.updatedAt,
    },
    formatCharacterProfileMarkdown(returned),
  );
  return returned;
}

export function updateCharacter(id: ID, data: Partial<Character>): Character {
  characters.update(id, data);
  const next = must(getCharacter(id), `character not found: ${id}`);
  syncEntityIfMemoryActive(
    next.novelId,
    {
      id: next.id,
      type: "character",
      name: next.name,
      aliases: next.aliases,
      defaultBaseState: { role: next.role, identity: next.identity, currentState: next.currentState },
      createdAt: next.createdAt,
      updatedAt: next.updatedAt,
    },
    formatCharacterProfileMarkdown(next),
  );
  return next;
}

export function deleteCharacter(id: ID): void {
  const existing = getCharacter(id);
  characters.delete(id);
  if (existing) archiveMemoryEntityIfIndexed(existing.novelId, existing.id);
}

export function reorderCharacters(ids: ID[]): void {
  tx(() => {
    ids.forEach((id, index) => {
      characters.updateWhere({ pinned: index === 0 }, "id = ?", [id], { touch: false });
    });
  });
}

/* ============================== 世界观设定 ============================== */

export function listWorld(novelId: ID): WorldSetting[] {
  return worldSettings.where("novel_id = ?", [novelId], "order_index, created_at");
}

export function getWorld(id: ID): WorldSetting | undefined {
  return worldSettings.byId(id);
}

type WorldDraft = Partial<WorldSetting> & { title: string };

export function createWorld(novelId: ID, input: WorldDraft, keep?: KeptIdentity): WorldSetting {
  const at = nowIso();
  const siblings = worldSettings.count("novel_id = ?", [novelId]);
  const id = keep?.id ?? uid("world");
  const defaults: WorldSetting = {
    id,
    novelId,
    title: input.title,
    category: "custom",
    parentId: null,
    importance: "medium",
    content: "",
    summary: "",
    orderIndex: siblings,
    pinned: false,
    tags: [],
    aiVisible: true,
    revealAtChapter: null,
    createdAt: at,
    updatedAt: at,
  };
  const merged: WorldSetting = { ...defaults, ...input, id, novelId, orderIndex: input.orderIndex ?? siblings };
  const { insertRecord, returned } = stampInsert(merged, keep, at);
  worldSettings.insert(insertRecord);
  syncEntityIfMemoryActive(
    returned.novelId,
    {
      id: returned.id,
      type: returned.category === "item" ? "item" : "concept",
      name: returned.title,
      aliases: [],
      defaultBaseState: { category: returned.category, importance: returned.importance },
      createdAt: returned.createdAt,
      updatedAt: returned.updatedAt,
    },
    formatWorldProfileMarkdown(returned),
  );
  return returned;
}

export function updateWorld(id: ID, data: Partial<WorldSetting>): WorldSetting {
  worldSettings.update(id, data);
  const next = must(getWorld(id), `world setting not found: ${id}`);
  syncEntityIfMemoryActive(
    next.novelId,
    {
      id: next.id,
      type: next.category === "item" ? "item" : "concept",
      name: next.title,
      aliases: [],
      defaultBaseState: { category: next.category, importance: next.importance },
      createdAt: next.createdAt,
      updatedAt: next.updatedAt,
    },
    formatWorldProfileMarkdown(next),
  );
  return next;
}

export function deleteWorld(id: ID): void {
  const existing = getWorld(id);
  worldSettings.delete(id);
  if (existing) archiveMemoryEntityIfIndexed(existing.novelId, existing.id);
}

/* ============================== 伏笔 ============================== */

export function listForeshadows(novelId: ID): Foreshadow[] {
  return foreshadows.where("novel_id = ?", [novelId], "created_at");
}

type ForeshadowDraft = Partial<Foreshadow> & { title: string };

export function createForeshadow(novelId: ID, input: ForeshadowDraft, keep?: KeptIdentity): Foreshadow {
  const at = nowIso();
  const id = keep?.id ?? uid("fore");
  const defaults: Foreshadow = {
    id,
    novelId,
    status: "planted",
    title: input.title,
    notes: "",
    description: "",
    payoffChapterId: null,
    plantedChapterId: null,
    createdAt: at,
    updatedAt: at,
  };
  const merged: Foreshadow = { ...defaults, ...input, id, novelId };
  const { insertRecord, returned } = stampInsert(merged, keep, at);
  foreshadows.insert(insertRecord);
  syncForeshadowIfMemoryActive(returned);
  return returned;
}

export function updateForeshadow(id: ID, data: Partial<Foreshadow>): Foreshadow {
  foreshadows.update(id, data);
  const next = must(foreshadows.byId(id), `foreshadow not found: ${id}`);
  syncForeshadowIfMemoryActive(next);
  return next;
}

export function deleteForeshadow(id: ID): void {
  const existing = foreshadows.byId(id);
  foreshadows.delete(id);
  if (existing) syncForeshadowIfMemoryActive({ ...existing, status: "dropped" });
}

/* ============================== 地点 ============================== */

export function listLocations(novelId: ID): Location[] {
  return locations.where("novel_id = ?", [novelId], "pinned DESC, created_at");
}

export function getLocation(id: ID): Location | undefined {
  return locations.byId(id);
}

export function locationParentError(parent: string | null | undefined, bookId: ID, self?: ID): string | null {
  if (!parent) return null;
  if (parent === self) return "父级地点不能是自身";
  const seen = new Set<string>(self ? [self] : []);
  let currentId: string | null = parent;
  while (currentId) {
    if (seen.has(currentId)) return "地点父级形成循环";
    seen.add(currentId);
    const entry = getLocation(currentId);
    if (!entry || entry.novelId !== bookId) return "父级地点不存在或不属于该作品";
    currentId = entry.parentId;
  }
  return null;
}

type LocationDraft = Partial<Location> & { name: string };

export function createLocation(novelId: ID, input: LocationDraft, keep?: KeptIdentity): Location {
  const at = nowIso();
  const id = keep?.id ?? uid("loc");
  const defaults: Location = {
    id,
    novelId,
    name: input.name,
    kind: "other",
    parentId: null,
    importance: "medium",
    aliases: [],
    currentState: "",
    storyRole: "",
    rules: "",
    occupants: "",
    layout: "",
    sensory: "",
    summary: "",
    pinned: false,
    tags: [],
    aiVisible: true,
    revealAtChapter: null,
    createdAt: at,
    updatedAt: at,
  };
  const merged: Location = { ...defaults, ...input, id, novelId };
  const { insertRecord, returned } = stampInsert(merged, keep, at);
  locations.insert(insertRecord);
  syncEntityIfMemoryActive(
    returned.novelId,
    {
      id: returned.id,
      type: "location",
      name: returned.name,
      aliases: returned.aliases,
      defaultBaseState: { kind: returned.kind, currentState: returned.currentState },
      createdAt: returned.createdAt,
      updatedAt: returned.updatedAt,
    },
    formatLocationProfileMarkdown(returned),
  );
  return returned;
}

export function updateLocation(id: ID, data: Partial<Location>): Location {
  locations.update(id, data);
  const next = must(getLocation(id), `location not found: ${id}`);
  syncEntityIfMemoryActive(
    next.novelId,
    {
      id: next.id,
      type: "location",
      name: next.name,
      aliases: next.aliases,
      defaultBaseState: { kind: next.kind, currentState: next.currentState },
      createdAt: next.createdAt,
      updatedAt: next.updatedAt,
    },
    formatLocationProfileMarkdown(next),
  );
  return next;
}

export function deleteLocation(id: ID): void {
  const existing = getLocation(id);
  locations.delete(id);
  if (existing) archiveMemoryEntityIfIndexed(existing.novelId, existing.id);
}

/* ============================== 故事档案 ============================== */

export function listArchives(novelId: ID): StoryArchive[] {
  return archives.where("novel_id = ?", [novelId], "order_index, created_at");
}

export function getArchiveByChapter(chapterId: ID): StoryArchive | undefined {
  return archives.one("chapter_id = ?", [chapterId]);
}

export function getArchive(id: ID): StoryArchive | undefined {
  return archives.byId(id);
}

type ArchiveDraft = Partial<StoryArchive> & { novelId: ID; chapterId: ID | null };

export function upsertArchive(input: ArchiveDraft): StoryArchive {
  const prior = input.chapterId ? getArchiveByChapter(input.chapterId) : undefined;
  const stamp = nowIso();
  if (prior) {
    archives.update(prior.id, input);
    return getArchive(prior.id)!;
  }
  const chapter = input.chapterId ? getChapter(input.chapterId) : undefined;
  let order = 0;
  if (chapter) {
    const countRow = get<{ total: unknown }>(
      "SELECT COUNT(*) AS total FROM chapters WHERE novel_id = ? AND order_index <= ?",
      [input.novelId, chapter.orderIndex],
    );
    order = n(countRow?.total);
  }
  const archive: StoryArchive = {
    id: uid("arch"),
    chapterId: input.chapterId,
    novelId: input.novelId,
    status: input.status ?? "fresh",
    chapterTitle: input.chapterTitle ?? chapter?.title ?? "",
    orderIndex: input.orderIndex ?? order,
    model: input.model ?? "",
    generatedBy: input.generatedBy ?? "ai",
    sourceWordCount: input.sourceWordCount ?? chapter?.wordCount ?? 0,
    chapterSummary: input.chapterSummary ?? "",
    conflicts: input.conflicts ?? [],
    foreshadows: input.foreshadows ?? [],
    ledger: input.ledger ?? [],
    timeline: input.timeline ?? [],
    characterStates: input.characterStates ?? [],
    settingStates: input.settingStates ?? [],
    createdAt: stamp,
    updatedAt: stamp,
  };
  archives.insert(archive);
  return archive;
}

export function deleteArchive(id: ID): void {
  archives.delete(id);
}

/** 第 N 章变化后，后续仍为 fresh 的档案统一标记过期。 */
export function markArchivesStaleAfter(novelId: ID, chapterOrderIndex: number): void {
  archives.updateWhere(
    { status: "stale" },
    "novel_id = ? AND order_index > ? AND status = ?",
    [novelId, chapterOrderIndex, "fresh"],
  );
}

/** 单章内容大幅变化时标记自身档案过期。 */
export function markArchiveStale(chapterId: ID): void {
  archives.updateWhere({ status: "stale" }, "chapter_id = ? AND status = ?", [chapterId, "fresh"]);
}
