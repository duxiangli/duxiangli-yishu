import * as repo from "@/lib/repo";
import * as db from "@/lib/db";
import { ApiError } from "@/lib/api-utils";
import { uid } from "@/lib/ui/cn";
import { sameFields, validatePatch } from "./schema";
import { type AgentChange, type AgentRun, type EntityKind, type Fields } from "./types";
import { agentLinkField, agentLinkKey, type AgentLinkKind } from "./links";

const linkReaders = {
  chapter: (id: string) => repo.getChapter(id),
  volume: (id: string) => repo.getVolume(id),
  world: (id: string) => repo.getWorld(id),
  location: (id: string) => repo.getLocation(id),
} satisfies Record<AgentLinkKind, (id: string) => { novelId: string } | undefined>;

function titleForLink(value: AgentRun, relationKind: AgentLinkKind, id: string): string | undefined {
  const row = linkReaders[relationKind](id);
  if (row?.novelId === value.novelId) return "name" in row ? row.name : row.title;
  return value.references.find((item) => item.kind === relationKind && item.id === id)?.title;
}

/** Preserve names alongside finished proposals. Resolve missing names when reading older runs. */
export function withAgentLinkTitles(value: AgentRun): AgentRun {
  const titles = { ...value.linkTitles };
  const checked = new Set<string>();
  for (const change of value.changes) {
    for (const field of Object.keys(change.after)) {
      const relation = agentLinkField(change.kind, field);
      if (!relation) continue;
      const ids = [change.before?.[field], change.after[field]];
      for (const id of ids) {
        if (typeof id !== "string" || !id) continue;
        const key = agentLinkKey(relation.kind, id);
        if (titles[key] || checked.has(key)) continue;
        checked.add(key);
        const title = titleForLink(value, relation.kind, id);
        if (title) titles[key] = title;
      }
    }
  }
  return Object.keys(titles).length ? { ...value, linkTitles: titles } : value;
}

export function saveRun(value: AgentRun): void {
  if (value.status !== "running") {
    value.linkTitles = withAgentLinkTitles(value).linkTitles;
  }
  value.updatedAt = new Date().toISOString();
  const data = JSON.stringify(value);
  db.run(
    "INSERT INTO agent_runs (id, novel_id, data, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data",
    [value.id, value.novelId, data, value.createdAt],
  );
}

export function getRun(id: string): AgentRun {
  const row = db.get<{ data: string }>("SELECT data FROM agent_runs WHERE id = ?", [id]);
  if (!row) throw new ApiError("任务不存在", 404);
  return JSON.parse(row.data) as AgentRun;
}

/** Publish a replacement and retire its old candidates in the same transaction. */
export function supersedeRun(run: AgentRun, previous: AgentRun, retiredIds: string[]): void {
  db.tx(() => {
    const current = getRun(previous.id);
    for (const id of retiredIds) {
      const candidate = current.changes.find((change) => change.id === id);
      const expected = previous.changes.find((change) => change.id === id);
      if (candidate?.state !== "pending" || !sameFields(candidate, expected)) {
        throw new ApiError("原候选已有更新，请重新打开后再继续修改", 409);
      }
      candidate.state = "rejected";
    }
    saveRun(current);
    saveRun(run);
  });
  for (const candidate of previous.changes) {
    if (retiredIds.includes(candidate.id)) candidate.state = "rejected";
  }
}

export function listRuns(novelId: string): AgentRun[] {
  const rows = db.all<{ data: string }>(
    "SELECT data FROM agent_runs WHERE novel_id = ? ORDER BY created_at DESC LIMIT 30",
    [novelId],
  );
  return rows.map((row) => JSON.parse(row.data) as AgentRun);
}

export function pendingBlueprintChapterIds(novelId: string): string[] {
  const rows = db.all<{ chapterId: string }>(
    `SELECT DISTINCT json_extract(change.value, '$.targetId') AS chapterId
       FROM agent_runs, json_each(agent_runs.data, '$.changes') AS change
      WHERE agent_runs.novel_id = ?
        AND json_extract(agent_runs.data, '$.status') <> 'running'
        AND json_extract(change.value, '$.kind') = 'blueprint'
        AND json_extract(change.value, '$.state') = 'pending'
        AND json_type(change.value, '$.targetId') = 'text'`,
    [novelId],
  );
  return rows.map((row) => row.chapterId);
}

/** Outline getters in repo create empty rows. Probe first so agent reads are truly read-only. */
export function readEntity(kind: EntityKind, id: string, novelId: string): Fields | null {
  let loaded: unknown;
  switch (kind) {
    case "chapter":
      loaded = repo.getChapter(id);
      break;
    case "character":
      loaded = repo.getCharacter(id);
      break;
    case "world":
      loaded = repo.getWorld(id);
      break;
    case "location":
      loaded = repo.getLocation(id);
      break;
    case "foreshadow":
      loaded = repo.listForeshadows(novelId).find((row) => row.id === id);
      break;
    case "blueprint":
      if (repo.getChapter(id)?.novelId !== novelId) throw new ApiError("章节不属于该作品", 400);
      loaded = db.get("SELECT id FROM chapter_blueprints WHERE chapter_id = ?", [id]) ? repo.getBlueprint(id) : null;
      break;
    case "outline":
      if (id !== novelId) throw new ApiError("总纲不属于该作品", 400);
      loaded = db.get("SELECT id FROM novel_outlines WHERE novel_id = ?", [id]) ? repo.getNovelOutline(id) : null;
      break;
    case "volume-outline":
      if (repo.getVolume(id)?.novelId !== novelId) throw new ApiError("卷不属于该作品", 400);
      loaded = db.get("SELECT id FROM volume_outlines WHERE volume_id = ?", [id]) ? repo.getVolumeOutline(id) : null;
      break;
  }
  if (!loaded) return null;
  const row = loaded as Fields;
  if (row.novelId !== novelId) throw new ApiError("对象不属于该作品", 400);
  return row;
}

export function visibleEntity(
  kind: EntityKind,
  id: string,
  novelId: string,
  chapterIndex: number | null = null,
  explicitlyReferenced = false,
): Fields | null {
  const row = readEntity(kind, id, novelId);
  if (row?.aiVisible === false) throw new ApiError("这张资料已对 AI 隐藏", 400);
  if (!row || typeof row.revealAtChapter !== "number" || explicitlyReferenced) return row;
  const notYetRevealed = chapterIndex === null || row.revealAtChapter > chapterIndex;
  if (notYetRevealed) {
    throw new ApiError("这张资料尚未在当前章节揭示；如确需使用，请在本轮明确引用", 400);
  }
  return row;
}

function assertNoPendingDelete(run: AgentRun, kind: EntityKind, targetId: string): void {
  const conflicting = run.changes.some(
    (change) =>
      change.op === "delete" &&
      change.kind === kind &&
      change.targetId === targetId &&
      change.state === "pending",
  );
  if (conflicting) {
    throw new ApiError("这张资料已有待确认的删除；如需改为修改，请先丢弃删除候选", 409);
  }
}

function assertNoChapterOperationConflict(run: AgentRun, targetId: string): void {
  const busy = run.changes.some((change) => {
    if (change.state !== "pending") return false;
    if (change.chapterDirectory) return change.targetId === targetId;
    if (change.chapterSplit) {
      return change.targetId === targetId || change.chapterSplit.existing?.id === targetId;
    }
    if (change.chapterPair) {
      return change.targetId === targetId || change.chapterPair.second.id === targetId;
    }
    if (change.chapterBatch) {
      return change.chapterBatch.entries.some(
        (entry) => entry.before.id === targetId || entry.duplicateIn?.id === targetId,
      );
    }
    return false;
  });
  if (busy) throw new ApiError("这些章节已有待审改动，请先处理后再继续", 409);
}

export function propose(
  run: AgentRun,
  kind: EntityKind,
  targetId: string | null,
  patch: unknown,
  reason: string,
  title?: string,
  visibility?: { chapterIndex: number | null; explicitlyReferenced: boolean },
  persist = true,
): AgentChange {
  const after = validatePatch(kind, patch);
  if (targetId) assertNoPendingDelete(run, kind, targetId);
  if (kind === "chapter" && targetId) assertNoChapterOperationConflict(run, targetId);

  const existing = run.changes.find(
    (change) =>
      !change.op &&
      change.kind === kind &&
      change.targetId === targetId &&
      change.state === "pending" &&
      (targetId || change.title === title),
  );
  let before: Fields | null = existing?.before ?? null;
  const dependency = targetId
    ? run.changes.find((change) => change.id === targetId && change.kind === "chapter" && !change.targetId)
    : undefined;

  if (targetId && !dependency && !existing) {
    before = visibleEntity(
      kind,
      targetId,
      run.novelId,
      visibility?.chapterIndex,
      visibility?.explicitlyReferenced,
    );
    const outlineLike = ["blueprint", "outline", "volume-outline"].includes(kind);
    if (!before && !outlineLike) throw new ApiError("要修改的对象不存在", 404);
  }
  if (dependency && kind !== "blueprint") throw new ApiError("该引用只可用于新章的章纲", 400);
  if (!targetId && !["chapter", "character", "world", "location", "foreshadow"].includes(kind)) {
    throw new ApiError("请指定所属章节、卷或作品", 400);
  }
  if (!targetId && !after.title && !after.name) throw new ApiError("新建对象需要名称", 400);

  const merged = { ...existing?.after, ...after };
  for (const key of Object.keys(merged)) {
    if (before && sameFields(before[key], merged[key])) delete merged[key];
  }
  if (!Object.keys(merged).length) throw new ApiError("内容没有变化", 400);

  const fallbackTitle = String(after.title || after.name || before?.title || before?.name || "");
  const change: AgentChange =
    existing ?? {
      id: uid("change"),
      kind,
      targetId,
      title: title || fallbackTitle,
      reason,
      before,
      after: {},
      state: "pending",
    };
  change.after = merged;
  change.reason = reason;
  if (!existing) run.changes.push(change);
  if (persist) saveRun(run);
  return change;
}

export const DELETABLE_KINDS = ["character", "world", "location", "foreshadow"] as const;
type DeletableKind = (typeof DELETABLE_KINDS)[number];

const isDeletable = (kind: EntityKind): kind is DeletableKind =>
  (DELETABLE_KINDS as readonly string[]).includes(kind);

/** A world card with children would cascade-delete them, so children must be removed first or in the same batch. */
export function assertDeletable(
  kind: EntityKind,
  id: string,
  novelId: string,
  alsoDeleting: Set<string> = new Set(),
): void {
  if (kind === "location" && repo.listLocations(novelId).some((place) => place.parentId === id)) {
    throw new ApiError("该地点还有子地点，请先移走或删除子地点", 409);
  }
  if (kind !== "world") return;
  const remainingChildren = repo
    .listWorld(novelId)
    .filter((item) => item.parentId === id && !alsoDeleting.has(item.id));
  if (remainingChildren.length) {
    throw new ApiError("该设定还有子设定，请先移走或删除子设定", 409);
  }
}

/** Deletion is staged like any edit: the full saved row is kept as `before` for version checks and undo. */
export function proposeDelete(
  run: AgentRun,
  kind: EntityKind,
  targetId: string,
  reason: string,
  visibility?: { chapterIndex: number | null; explicitlyReferenced: boolean },
): AgentChange {
  if (!isDeletable(kind)) {
    throw new ApiError("只能删除角色、地点、设定或伏笔条目；正文与大纲请用修改", 400);
  }
  const before = visibleEntity(
    kind,
    targetId,
    run.novelId,
    visibility?.chapterIndex,
    visibility?.explicitlyReferenced,
  );
  if (!before) throw new ApiError("要删除的资料不存在", 404);

  const pendingWorldDeletes = new Set(
    run.changes
      .filter((change) => change.op === "delete" && change.state === "pending" && change.kind === "world")
      .map((change) => change.targetId!),
  );
  assertDeletable(kind, targetId, run.novelId, pendingWorldDeletes);

  const existing = run.changes.find(
    (change) =>
      change.op === "delete" &&
      change.kind === kind &&
      change.targetId === targetId &&
      change.state === "pending",
  );
  if (existing) {
    existing.reason = reason;
    saveRun(run);
    return existing;
  }
  for (const change of run.changes) {
    const sameCardEdit =
      !change.op && change.kind === kind && change.targetId === targetId && change.state === "pending";
    if (sameCardEdit) change.state = "rejected";
  }
  const change: AgentChange = {
    id: uid("change"),
    op: "delete",
    kind,
    targetId,
    title: String(before.title || before.name || ""),
    reason,
    before,
    after: {},
    state: "pending",
  };
  run.changes.push(change);
  saveRun(run);
  return change;
}

export function validateLinks(
  kind: EntityKind,
  patch: Fields,
  novelId: string,
  targetId: string | null,
): void {
  if (kind === "chapter" && patch.volumeId) {
    if (repo.getVolume(String(patch.volumeId))?.novelId !== novelId) {
      throw new ApiError("所属卷无效", 400);
    }
  }
  if (kind === "world" && patch.parentId) {
    let parentId: string = String(patch.parentId);
    const visited = new Set<string>(targetId ? [targetId] : []);
    while (parentId) {
      if (visited.has(parentId)) throw new ApiError("设定父级形成循环", 400);
      visited.add(parentId);
      const parentRow = repo.getWorld(parentId);
      if (!parentRow || parentRow.novelId !== novelId) {
        throw new ApiError("设定父级不属于该作品", 400);
      }
      parentId = parentRow.parentId || "";
    }
  }
  if (kind === "location") {
    const message = repo.locationParentError(
      patch.parentId as string | null | undefined,
      novelId,
      targetId ?? undefined,
    );
    if (message) throw new ApiError(message, 400);
  }
}

/** Used by the apply transaction to drop a stored card after guards pass. */
export function deleteEntity(kind: EntityKind, id: string): void {
  if (kind === "world") repo.deleteWorld(id);
  else if (kind === "character") repo.deleteCharacter(id);
  else if (kind === "location") repo.deleteLocation(id);
  else if (kind === "foreshadow") repo.deleteForeshadow(id);
}
