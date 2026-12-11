import * as repo from "@/lib/repo";
import { all, get, run as sql, tx } from "@/lib/db";
import { ApiError } from "@/lib/api-utils";
import { countWords, stripHtml, uid } from "@/lib/ui/cn";
import { sameFields, validatePatch } from "./schema";
import { applyBlockDiff, diffBlocks, splitBlocks } from "@/lib/diff/blocks";
import type { AgentChange, AgentRun, EntityKind, Fields } from "./types";
import { agentLinkField, agentLinkKey, type AgentLinkKind } from "./links";
import { applyChapterSplit, undoChapterSplit } from "./chapter-split";
import { applyChapterDirectoryAction, chapterDependencies, undoChapterDirectoryAction } from "./chapter-directory";
import { applyChapterPair, undoChapterPair } from "./chapter-pair";
import { applyChapterBatch, undoChapterBatch } from "./chapter-batch";
import { isChapterOperation } from "./types";
import { findLockViolations, type LockViolation } from "@/lib/locks/guard";
import { hasChapterLocks, listChapterLocks, reanchorChapterLocks } from "@/lib/locks/repo";
import { deleteRunMemeUsages, recordRunMemeUsages } from "@/lib/memes/repo";

function assertNoChapterLocks(ids: Array<string | null | undefined>): void {
  if (ids.some((id) => id && hasChapterLocks(id))) {
    throw new ApiError("这些章节有锁定金句，请先解锁或导出备份", 409);
  }
}

function lockConflict(message: string, violations: LockViolation[]): ApiError {
  return new ApiError(message, 409, {
    code: "LOCK_VIOLATION",
    violations: violations.map(({ lockId, reason, occurrenceIndex, paragraphIndex }) => ({
      lockId, reason, occurrenceIndex, paragraphIndex,
    })),
  });
}

const linkReaders = {
  chapter: repo.getChapter,
  volume: repo.getVolume,
  world: repo.getWorld,
  location: repo.getLocation,
} satisfies Record<AgentLinkKind, (id: string) => { novelId: string } | undefined>;

/** Preserve names alongside finished proposals. Resolve missing names when reading older runs. */
export function withAgentLinkTitles(value: AgentRun): AgentRun {
  const titles = { ...value.linkTitles };
  const seen = new Set<string>();
  for (const change of value.changes) {
    for (const field of Object.keys(change.after)) {
      const relation = agentLinkField(change.kind, field);
      if (!relation) continue;
      for (const id of [change.before?.[field], change.after[field]]) {
        if (typeof id !== "string" || !id) continue;
        const key = agentLinkKey(relation.kind, id);
        if (titles[key] || seen.has(key)) continue;
        seen.add(key);
        const row = linkReaders[relation.kind](id);
        const reference = value.references.find(item => item.kind === relation.kind && item.id === id);
        const title = row?.novelId === value.novelId ? ("name" in row ? row.name : row.title) : reference?.title;
        if (title) titles[key] = title;
      }
    }
  }
  return Object.keys(titles).length ? { ...value, linkTitles: titles } : value;
}

export function saveRun(value: AgentRun): void {
  if (value.status !== "running") value.linkTitles = withAgentLinkTitles(value).linkTitles;
  value.updatedAt = new Date().toISOString();
  sql("INSERT INTO agent_runs (id,novel_id,data,created_at) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data", [value.id,value.novelId,JSON.stringify(value),value.createdAt]);
}
export function getRun(id: string): AgentRun {
  const row = get<{data:string}>("SELECT data FROM agent_runs WHERE id=?",[id]);
  if (!row) throw new ApiError("任务不存在",404);
  return JSON.parse(row.data) as AgentRun;
}

/** Publish a replacement and retire its old candidates in the same transaction. */
export function supersedeRun(run: AgentRun, previous: AgentRun, retiredIds: string[]): void {
  tx(() => {
    const current = getRun(previous.id);
    for (const id of retiredIds) {
      const candidate = current.changes.find(change => change.id === id);
      const expected = previous.changes.find(change => change.id === id);
      if (candidate?.state !== "pending" || !sameFields(candidate, expected)) {
        throw new ApiError("原候选已有更新，请重新打开后再继续修改",409);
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
  return all<{data:string}>("SELECT data FROM agent_runs WHERE novel_id=? ORDER BY created_at DESC LIMIT 30",[novelId]).map(r=>JSON.parse(r.data));
}

export function pendingBlueprintChapterIds(novelId: string): string[] {
  return all<{ chapterId: string }>(`
    SELECT DISTINCT json_extract(change.value, '$.targetId') AS chapterId
    FROM agent_runs, json_each(agent_runs.data, '$.changes') AS change
    WHERE agent_runs.novel_id = ?
      AND json_extract(agent_runs.data, '$.status') <> 'running'
      AND json_extract(change.value, '$.kind') = 'blueprint'
      AND json_extract(change.value, '$.state') = 'pending'
      AND json_type(change.value, '$.targetId') = 'text'
  `, [novelId]).map(row => row.chapterId)
}

/** Outline getters in repo create empty rows. Probe first so agent reads are truly read-only. */
export function readEntity(kind: EntityKind, id: string, novelId: string): Fields | null {
  let result: unknown;
  if (kind === "chapter") result = repo.getChapter(id);
  if (kind === "character") result = repo.getCharacter(id);
  if (kind === "world") result = repo.getWorld(id);
  if (kind === "location") result = repo.getLocation(id);
  if (kind === "foreshadow") result = repo.listForeshadows(novelId).find(x=>x.id===id);
  if (kind === "blueprint") {
    if (repo.getChapter(id)?.novelId !== novelId) throw new ApiError("章节不属于该作品",400);
    result = get("SELECT id FROM chapter_blueprints WHERE chapter_id=?",[id]) ? repo.getBlueprint(id) : null;
  }
  if (kind === "outline") {
    if (id !== novelId) throw new ApiError("总纲不属于该作品",400);
    result = get("SELECT id FROM novel_outlines WHERE novel_id=?",[id]) ? repo.getNovelOutline(id) : null;
  }
  if (kind === "volume-outline") {
    if (repo.getVolume(id)?.novelId !== novelId) throw new ApiError("卷不属于该作品",400);
    result = get("SELECT id FROM volume_outlines WHERE volume_id=?",[id]) ? repo.getVolumeOutline(id) : null;
  }
  const row = result ? result as Fields : null;
  if (row && row.novelId !== novelId) throw new ApiError("对象不属于该作品",400);
  return row;
}
export function visibleEntity(
  kind: EntityKind,
  id: string,
  novelId: string,
  chapterIndex: number | null = null,
  explicitlyReferenced = false,
): Fields | null {
  const row = readEntity(kind,id,novelId);
  if (row?.aiVisible === false) throw new ApiError("这张资料已对 AI 隐藏",400);
  if (
    row &&
    typeof row.revealAtChapter === "number" &&
    (chapterIndex === null || row.revealAtChapter > chapterIndex) &&
    !explicitlyReferenced
  ) {
    throw new ApiError("这张资料尚未在当前章节揭示；如确需使用，请在本轮明确引用",400);
  }
  return row;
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
  const after = validatePatch(kind,patch);
  if (targetId && run.changes.some(c=>c.op==="delete" && c.kind===kind && c.targetId===targetId && c.state==="pending")) throw new ApiError("这张资料已有待确认的删除；如需改为修改，请先丢弃删除候选",409);
  if (kind === "chapter" && targetId &&
    (run.changes.some(c => c.chapterDirectory && c.targetId === targetId && c.state === "pending") ||
    run.changes.some(c => c.chapterSplit && c.state === "pending" &&
      (c.targetId === targetId || c.chapterSplit.existing?.id === targetId)) ||
    run.changes.some(c => c.chapterPair && c.state === "pending" &&
      (c.targetId === targetId || c.chapterPair.second.id === targetId)) ||
    run.changes.some(c => c.chapterBatch && c.state === "pending" &&
      c.chapterBatch.entries.some(entry => entry.before.id === targetId || entry.duplicateIn?.id === targetId)))) {
    throw new ApiError("这些章节已有待审改动，请先处理后再继续", 409);
  }
  const existing = run.changes.find(c=>!c.op && c.kind===kind && c.targetId===targetId && c.state==="pending" && (targetId || c.title === title));
  let before: Fields | null = existing?.before ?? null;
  const dependency = targetId ? run.changes.find(c=>c.id===targetId && c.kind==="chapter" && !c.targetId) : undefined;
  if (targetId && !dependency && !existing) {
    before = visibleEntity(kind,targetId,run.novelId,visibility?.chapterIndex,visibility?.explicitlyReferenced);
    if (!before && !["blueprint","outline","volume-outline"].includes(kind)) throw new ApiError("要修改的对象不存在",404);
  }
  if (dependency && kind!=="blueprint") throw new ApiError("该引用只可用于新章的章纲",400);
  if (!targetId && !["chapter","character","world","location","foreshadow"].includes(kind)) throw new ApiError("请指定所属章节、卷或作品",400);
  if (!targetId && !after.title && !after.name) throw new ApiError("新建对象需要名称",400);
  const merged = {...existing?.after,...after};
  // Only actual changed fields are displayed and applied. Empty strings are intentional edits.
  for (const key of Object.keys(merged)) if (before && sameFields(before[key],merged[key])) delete merged[key];
  if (!Object.keys(merged).length) throw new ApiError("内容没有变化",400);
  const change: AgentChange = existing ?? {id:uid("change"),kind,targetId,title:title || String(after.title||after.name||before?.title||before?.name||""),reason,before,after:{},state:"pending"};
  change.after=merged; change.reason=reason;
  if (!existing) run.changes.push(change);
  if (persist) saveRun(run);
  return change;
}

export const DELETABLE_KINDS = ["character","world","location","foreshadow"] as const;
type DeletableKind = typeof DELETABLE_KINDS[number];
const isDeletable = (kind: EntityKind): kind is DeletableKind => (DELETABLE_KINDS as readonly string[]).includes(kind);

/** A world card with children would cascade-delete them, so children must be removed first or in the same batch. */
function assertDeletable(kind: EntityKind, id: string, novelId: string, alsoDeleting: Set<string> = new Set()): void {
  if (kind === "location" && repo.listLocations(novelId).some((place) => place.parentId === id)) {
    throw new ApiError("该地点还有子地点，请先移走或删除子地点", 409);
  }
  if (kind !== "world") return;
  const children = repo.listWorld(novelId).filter(w=>w.parentId===id && !alsoDeleting.has(w.id));
  if (children.length) throw new ApiError("该设定还有子设定，请先移走或删除子设定", 409);
}

/** Deletion is staged like any edit: the full saved row is kept as `before` for version checks and undo. */
export function proposeDelete(
  run: AgentRun,
  kind: EntityKind,
  targetId: string,
  reason: string,
  visibility?: { chapterIndex: number | null; explicitlyReferenced: boolean },
): AgentChange {
  if (!isDeletable(kind)) throw new ApiError("只能删除角色、地点、设定或伏笔条目；正文与大纲请用修改",400);
  const before = visibleEntity(kind,targetId,run.novelId,visibility?.chapterIndex,visibility?.explicitlyReferenced);
  if (!before) throw new ApiError("要删除的资料不存在",404);
  const pendingDeletes = new Set(run.changes.filter(c=>c.op==="delete"&&c.state==="pending"&&c.kind==="world").map(c=>c.targetId!));
  assertDeletable(kind,targetId,run.novelId,pendingDeletes);
  const existing = run.changes.find(c=>c.op==="delete" && c.kind===kind && c.targetId===targetId && c.state==="pending");
  if (existing) { existing.reason = reason; saveRun(run); return existing; }
  // A deletion supersedes any pending edit of the same card in this run.
  for (const c of run.changes) if (!c.op && c.kind===kind && c.targetId===targetId && c.state==="pending") c.state="rejected";
  const change: AgentChange = {id:uid("change"),op:"delete",kind,targetId,title:String(before.title||before.name||""),reason,before,after:{},state:"pending"};
  run.changes.push(change);
  saveRun(run);
  return change;
}

function worldDepth(id: string | null, novelId: string): number {
  let depth = 0;
  const seen = new Set<string>();
  let current = id ? repo.getWorld(id) : undefined;
  while (current?.parentId && !seen.has(current.id) && current.novelId===novelId) {
    seen.add(current.id); depth++; current = repo.getWorld(current.parentId);
  }
  return depth;
}

function restoreDeleted(change: AgentChange, novelId: string): void {
  const row = change.before!;
  if (readEntity(change.kind,change.appliedId!,novelId)) throw new ApiError(`「${change.title}」已重新存在，不能重复恢复`,409);
  const keep = {id:change.appliedId!,createdAt:String(row.createdAt),updatedAt:String(row.updatedAt)};
  const {id: _id, novelId: _novel, createdAt: _created, updatedAt: _updated, ...fields} = row;
  if (change.kind==="world") {
    if (fields.parentId && repo.getWorld(String(fields.parentId))?.novelId!==novelId) throw new ApiError(`「${change.title}」的父级设定已不存在，不能恢复`,409);
    repo.createWorld(novelId,fields as Parameters<typeof repo.createWorld>[1],keep);
  } else if (change.kind==="character") repo.createCharacter(novelId,fields as Parameters<typeof repo.createCharacter>[1],keep);
  else if (change.kind==="location") {
    if (fields.parentId && repo.getLocation(String(fields.parentId))?.novelId!==novelId) throw new ApiError(`「${change.title}」的父级地点已不存在，不能恢复`,409);
    repo.createLocation(novelId,fields as Parameters<typeof repo.createLocation>[1],keep);
  }
  else repo.createForeshadow(novelId,fields as Parameters<typeof repo.createForeshadow>[1],keep);
}

function deleteEntity(kind: EntityKind, id: string): void {
  if (kind==="world") repo.deleteWorld(id);
  else if (kind==="character") repo.deleteCharacter(id);
  else if (kind==="location") repo.deleteLocation(id);
  else if (kind==="foreshadow") repo.deleteForeshadow(id);
}

export function validateLinks(kind: EntityKind, patch: Fields, novelId: string, targetId: string | null): void {
  if (kind === "chapter" && patch.volumeId && repo.getVolume(String(patch.volumeId))?.novelId!==novelId) throw new ApiError("所属卷无效",400);
  if (kind === "world" && patch.parentId) {
    let parent = String(patch.parentId);
    const seen = new Set<string>(targetId ? [targetId] : []);
    while (parent) {
      if (seen.has(parent)) throw new ApiError("设定父级形成循环",400);
      seen.add(parent);
      const row = repo.getWorld(parent);
      if (!row || row.novelId!==novelId) throw new ApiError("设定父级不属于该作品",400);
      parent=row.parentId||"";
    }
  }
  if (kind === "location") {
    const error = repo.locationParentError(patch.parentId as string | null | undefined, novelId, targetId ?? undefined);
    if (error) throw new ApiError(error, 400);
  }
}
function write(kind: EntityKind,id: string | null,novelId: string, patch: Fields): Fields {
  validateLinks(kind,patch,novelId,id);
  switch(kind) {
    case "chapter": {
      const data = {...patch,...(typeof patch.content==="string" ? {wordCount:countWords(patch.content)} : {})};
      const ch = id ? repo.updateChapter(id,data) : repo.updateChapter(repo.createChapter(novelId,data as Partial<import("@/lib/types").Chapter>).id,data);
      if (typeof patch.content==="string") {
        repo.markArchiveStale(ch.id);
        // Global order differs from volume-local orderIndex. Conservative invalidation avoids stale facts.
        sql("UPDATE story_archives SET status='stale' WHERE novel_id=? AND status='fresh'",[novelId]);
      }
      return ch as unknown as Fields;
    }
    case "character": return (id ? repo.updateCharacter(id,patch) : repo.createCharacter(novelId,patch as {name:string})) as unknown as Fields;
    case "world": return (id ? repo.updateWorld(id,patch) : repo.createWorld(novelId,patch as {title:string})) as unknown as Fields;
    case "location": return (id ? repo.updateLocation(id,patch) : repo.createLocation(novelId,patch as {name:string})) as unknown as Fields;
    case "foreshadow": return (id ? repo.updateForeshadow(id,patch) : repo.createForeshadow(novelId,patch as {title:string})) as unknown as Fields;
    case "blueprint": return repo.saveBlueprint(id!,patch) as unknown as Fields;
    case "outline": return repo.saveNovelOutline(novelId,patch) as unknown as Fields;
    case "volume-outline": return repo.saveVolumeOutline(id!,patch) as unknown as Fields;
  }
}

export function applyChanges(
  id: string,
  selections: {
    id: string;
    fields?: string[];
    blocks?: string[];
    blockOverrides?: Record<string, string>;
    manualBlockOverrides?: Record<string, string | null>;
    manualInsertAfter?: Record<string, string[]>;
  }[],
): AgentRun {
  return tx(()=>{
    const value = getRun(id);
    if (value.status==="running") throw new ApiError("任务还在运行",409);
    const seen = new Set<string>();
    // Save prose before its dependent notes. Run deletions after edits, deepest settings first.
    const ordered = selections.map(choice=>{
      const change = value.changes.find(c=>c.id===choice.id);
      const deleting = change?.op==="delete";
      const depth = deleting && change.kind==="world" ? worldDepth(change.targetId,value.novelId) : 0;
      return {choice,priority:deleting?0:change?.kind==="chapter"?2:1,depth};
    }).sort((a,b)=>b.priority-a.priority || b.depth-a.depth).map(x=>x.choice);
    for (const choice of ordered) {
      if (seen.has(choice.id)) throw new ApiError("改动重复",400);
      seen.add(choice.id);
      const change = value.changes.find(c=>c.id===choice.id);
      if (!change) throw new ApiError("改动不存在",400);
      if (change.state==="applied") continue; // persistent idempotency
      if (change.state!=="pending") throw new ApiError("这项改动已结束",409);
      if (isChapterOperation(change)) {
        if (
          choice.fields !== undefined ||
          choice.blocks !== undefined ||
          choice.blockOverrides !== undefined ||
          choice.manualBlockOverrides !== undefined ||
          choice.manualInsertAfter !== undefined
        ) {
          throw new ApiError("请整体应用章节操作候选", 400);
        }
        if (change.chapterSplit) {
          assertNoChapterLocks([change.targetId, change.chapterSplit.existing?.id]);
          applyChapterSplit(value, change);
        } else if (change.chapterPair) {
          assertNoChapterLocks([change.targetId, change.chapterPair.second.id]);
          applyChapterPair(value, change);
        } else if (change.chapterBatch) {
          assertNoChapterLocks(change.chapterBatch.entries.flatMap((entry) => [entry.before.id, entry.duplicateIn?.id]));
          applyChapterBatch(value, change);
        } else {
          if (change.chapterDirectory?.kind === "delete") assertNoChapterLocks([change.targetId]);
          applyChapterDirectoryAction(value, change);
        }
        continue;
      }
      const dependency = value.changes.find(c=>c.id===change.targetId);
      const target = dependency ? dependency.appliedId : change.targetId;
      if (dependency && !target) throw new ApiError("请先应用新章，再应用它的章纲",400);
      const current = target ? readEntity(change.kind,target,value.novelId) : null;
      if (change.op==="delete") {
        if (!current) throw new ApiError(`「${change.title}」已经不存在，无需再删除`,409);
        if (!sameFields(current,change.before)) throw new ApiError(`「${change.title}」在生成后已有修改，请核对后重新生成`,409);
        if (change.kind === "chapter" && target) assertNoChapterLocks([target]);
        assertDeletable(change.kind,target!,value.novelId);
        deleteEntity(change.kind,target!);
        change.saved=change.before!; change.appliedId=target!; change.state="applied";
        continue;
      }
      if (!sameFields(current,change.before)) throw new ApiError(`「${change.title}」在生成后已有修改，请核对后重新生成`,409);
      const keys = choice.fields ?? Object.keys(change.after);
      if (!keys.length || keys.some(k=>!Object.hasOwn(change.after,k))) throw new ApiError("所选字段无效",400);
      const patch: Fields = Object.fromEntries(keys.map(k=>[k,change.after[k]]));
      for (const evidence of change.evidence ?? []) {
        if (evidence.field && !Object.hasOwn(patch,evidence.field)) continue;
        const source = evidence.candidate ? value.changes.find(c=>c.id===evidence.sourceId && c.kind==="chapter") : undefined;
        const chapterId = evidence.candidate ? source?.appliedId ?? source?.targetId : evidence.sourceId;
        const chapter = chapterId ? repo.getChapter(chapterId) : undefined;
        if (!chapter || chapter.novelId!==value.novelId || !stripHtml(chapter.content).includes(evidence.quote)) {
          throw new ApiError("资料引用的段落尚未保存或已改变，请先保留相关正文，或取消勾选这项资料改动",409);
        }
      }
      // Content overrides can only be an exact subset of this proposal's block changes.
      if (choice.blockOverrides !== undefined && choice.blocks === undefined) {
        throw new ApiError("自定义段落微调必须指定对应的正文改动位置", 400);
      }
      const hasManualOverrides = Boolean(choice.manualBlockOverrides && Object.keys(choice.manualBlockOverrides).length > 0);
      const hasManualInserts = Boolean(choice.manualInsertAfter && Object.keys(choice.manualInsertAfter).length > 0);
      if (choice.blocks !== undefined || hasManualOverrides || hasManualInserts) {
        if (change.kind !== "chapter" || typeof patch.content !== "string") throw new ApiError("只有正文支持逐块审阅", 400);
        const before = String(change.before?.content || "");
        const beforeBlockIds = new Set(splitBlocks(before).map((b) => b.id));
        const diff = diffBlocks(before, patch.content);
        const acceptedBlocks = choice.blocks ?? [];
        if (acceptedBlocks.some((blockId) => !diff.items.some((item) => item.id === blockId))) {
          throw new ApiError("正文改动位置无效", 400);
        }
        if (!acceptedBlocks.length && !hasManualOverrides && !hasManualInserts) {
          throw new ApiError("请至少保留一处改动", 400);
        }
        const acceptedSet = new Set(acceptedBlocks);
        if (choice.blockOverrides) {
          const overrideKeys = Object.keys(choice.blockOverrides);
          if (overrideKeys.some((key) => !acceptedSet.has(key))) {
            throw new ApiError("正文微调位置不在已选改动范围内", 400);
          }
        }
        if (choice.manualBlockOverrides) {
          const manualKeys = Object.keys(choice.manualBlockOverrides);
          if (manualKeys.some((key) => !beforeBlockIds.has(key))) {
            throw new ApiError("手动批改段落位置无效", 400);
          }
          if (manualKeys.some((key) => acceptedSet.has(key))) {
            throw new ApiError("手动批改段落与已选 AI 改动位置冲突", 400);
          }
        }
        if (choice.manualInsertAfter) {
          const insertKeys = Object.keys(choice.manualInsertAfter);
          if (insertKeys.some((key) => !beforeBlockIds.has(key))) {
            throw new ApiError("手动新增段落锚点无效", 400);
          }
        }
        patch.content = applyBlockDiff(
          before,
          diff,
          acceptedBlocks,
          choice.blockOverrides,
          hasManualOverrides || hasManualInserts
            ? {
                manualBlockOverrides: choice.manualBlockOverrides,
                manualInsertAfter: choice.manualInsertAfter,
              }
            : undefined,
        );
      }
      if (change.kind === "chapter" && target && typeof patch.content === "string") {
        const violations = findLockViolations(String(current?.content ?? ""), patch.content, listChapterLocks(target));
        if (violations.length) throw lockConflict("改动会修改锁定金句，请先解锁或缩小改动范围", violations);
      }
      validatePatch(change.kind,patch);
      if(!target && ["chapter","character","world","location","foreshadow"].includes(change.kind) && !patch.title && !patch.name) throw new ApiError("新建对象必须保留名称字段",400);
      if (!target && ["world","character","location","foreshadow"].includes(change.kind)) {
        const name=String(patch.name||patch.title||"");
        const list = change.kind==="world" ? repo.listWorld(value.novelId) : change.kind==="character" ? repo.listCharacters(value.novelId) : change.kind==="location" ? repo.listLocations(value.novelId) : repo.listForeshadows(value.novelId);
        if (list.some(c=>String("name" in c ? c.name : c.title).trim()===name.trim())) throw new ApiError(`「${name}」已存在，请修改已有资料`,409);
      }
      if (!target && change.kind==="chapter") {
        const volumeId=patch.volumeId??null;
        const chapters=repo.listChapters(value.novelId).filter(c=>c.volumeId===volumeId);
        if (chapters.some(c=>c.title===patch.title || c.orderIndex===patch.orderIndex)) throw new ApiError("章节标题或序号已被占用",409);
        patch.orderIndex=patch.orderIndex ?? Math.max(-1,...chapters.map(c=>c.orderIndex))+1;
      }
      const saved=write(change.kind,target||null,value.novelId,patch);
      if (target && change.kind === "chapter" && typeof patch.content === "string") reanchorChapterLocks(target);
      if (change.kind === "chapter" && typeof patch.content === "string") {
        const chapterNum = repo.listChapters(value.novelId).findIndex((chapter) => chapter.id === String(saved.id)) + 1;
        recordRunMemeUsages(value, change.id, String(saved.id), chapterNum);
      }
      change.saved=saved; change.appliedId=String(saved.id); change.state="applied";
      // For singleton documents, targetId is the parent identity, not the row identity.
      if (["blueprint","outline","volume-outline"].includes(change.kind)) change.appliedId=target!;
      change.after=patch;
    }
    saveRun(value);
    return value;
  });
}

export function undoChanges(id: string): AgentRun {
  return tx(()=>{
    const value=getRun(id);
    const deleted:AgentChange[]=[];
    for (const c of [...value.changes].reverse()) {
      if (c.state!=="applied" || !c.appliedId) continue;
      if (c.kind === "chapter") deleteRunMemeUsages(value.id, c.id);
      if (c.chapterSplit) {
        assertNoChapterLocks([c.targetId, c.chapterSplit.existing?.id]);
        undoChapterSplit(value, c);
        continue;
      }
      if (c.chapterDirectory) {
        if (c.chapterDirectory.kind === "delete") assertNoChapterLocks([c.targetId]);
        undoChapterDirectoryAction(value, c);
        continue;
      }
      if (c.chapterPair) {
        assertNoChapterLocks([c.targetId, c.chapterPair.second.id]);
        undoChapterPair(value, c);
        continue;
      }
      if (c.chapterBatch) {
        assertNoChapterLocks(c.chapterBatch.entries.flatMap((entry) => [entry.before.id, entry.duplicateIn?.id]));
        undoChapterBatch(value, c);
        continue;
      }
      if (c.op==="delete") { deleted.push(c); continue; }
      if (!sameFields(readEntity(c.kind,c.appliedId,value.novelId),c.saved)) throw new ApiError(`「${c.title}」已有后续修改，不能覆盖撤回`,409);
      if (c.before) {
        const patch=Object.fromEntries(Object.keys(c.after).map(k=>[k,c.before![k]]));
        if (c.kind === "chapter" && typeof patch.content === "string") {
          const violations = findLockViolations(String(readEntity("chapter", c.appliedId, value.novelId)?.content ?? ""), patch.content, listChapterLocks(c.appliedId));
          if (violations.length) throw lockConflict("撤回会修改锁定金句，请先解锁或缩小改动范围", violations);
        }
        write(c.kind,c.appliedId,value.novelId,patch);
        if (c.kind === "chapter" && typeof patch.content === "string") reanchorChapterLocks(c.appliedId);
      } else {
        if (c.kind==="chapter") {
          if (hasChapterLocks(c.appliedId)) throw new ApiError("新章已有锁定金句，请先解锁后再撤回",409);
          if (chapterDependencies(c.appliedId).length) throw new ApiError("新章已有后续关联资料，请先处理关联后再撤回",409);
          repo.deleteChapter(c.appliedId);
        } else if (c.kind==="world") {
          if (repo.listWorld(value.novelId).some(w=>w.parentId===c.appliedId)) throw new ApiError("新设定已有子级，不能撤回",409);
          repo.deleteWorld(c.appliedId);
        } else if (c.kind==="character") {
          if (repo.listCharacters(value.novelId).some(p=>p.relations.some(r=>r.targetId===c.appliedId))) throw new ApiError("角色已有关系，不能撤回",409);
          repo.deleteCharacter(c.appliedId);
        } else if (c.kind==="location") {
          if (repo.listLocations(value.novelId).some(p=>p.parentId===c.appliedId)) throw new ApiError("新地点已有子级，不能撤回",409);
          repo.deleteLocation(c.appliedId);
        } else if (c.kind==="foreshadow") repo.deleteForeshadow(c.appliedId);
        else if(c.kind==="blueprint") sql("DELETE FROM chapter_blueprints WHERE chapter_id=?",[c.appliedId]);
        else if(c.kind==="outline") sql("DELETE FROM novel_outlines WHERE novel_id=?",[c.appliedId]);
        else sql("DELETE FROM volume_outlines WHERE volume_id=?",[c.appliedId]);
      }
      c.state="reverted";
    }
    // Restore deleted settings parent-first; anything left over has a parent that no longer exists.
    while (deleted.length) {
      const index=deleted.findIndex(c=>(c.kind!=="world" && c.kind!=="location") || !c.before?.parentId || !deleted.some(d=>d.appliedId===c.before!.parentId));
      const [c]=deleted.splice(index<0?0:index,1);
      restoreDeleted(c,value.novelId);
      c.state="reverted";
    }
    saveRun(value); return value;
  });
}
