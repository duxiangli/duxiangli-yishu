import * as repo from "@/lib/repo";
import * as db from "@/lib/db";
import { ApiError } from "@/lib/api-utils";
import { countWords, stripHtml } from "@/lib/ui/cn";
import { sameFields, validatePatch } from "./schema";
import { applyBlockDiff, diffBlocks, splitBlocks } from "@/lib/diff/blocks";
import type { AgentChange, AgentRun, EntityKind, Fields } from "./types";
import { isChapterOperation } from "./types";
import { applyChapterSplit, undoChapterSplit } from "./chapter-split";
import {
  applyChapterDirectoryAction,
  chapterDependencies,
  undoChapterDirectoryAction,
} from "./chapter-directory";
import { applyChapterPair, undoChapterPair } from "./chapter-pair";
import { applyChapterBatch, undoChapterBatch } from "./chapter-batch";
import { findLockViolations, type LockViolation } from "@/lib/locks/guard";
import { hasChapterLocks, listChapterLocks, reanchorChapterLocks } from "@/lib/locks/repo";
import { deleteRunMemeUsages, recordRunMemeUsages } from "@/lib/memes/repo";
import {
  assertDeletable,
  deleteEntity,
  getRun,
  readEntity,
  saveRun,
  validateLinks,
} from "./store-entities";

type Selection = {
  id: string;
  fields?: string[];
  blocks?: string[];
  blockOverrides?: Record<string, string>;
  manualBlockOverrides?: Record<string, string | null>;
  manualInsertAfter?: Record<string, string[]>;
};

function assertNoChapterLocks(ids: Array<string | null | undefined>): void {
  if (ids.some((id) => id && hasChapterLocks(id))) {
    throw new ApiError("这些章节有锁定金句，请先解锁或导出备份", 409);
  }
}

function lockConflict(message: string, violations: LockViolation[]): ApiError {
  const details = violations.map(({ lockId, reason, occurrenceIndex, paragraphIndex }) => ({
    lockId,
    reason,
    occurrenceIndex,
    paragraphIndex,
  }));
  return new ApiError(message, 409, { code: "LOCK_VIOLATION", violations: details });
}

function worldDepth(id: string | null, novelId: string): number {
  let depth = 0;
  const visited = new Set<string>();
  let row = id ? repo.getWorld(id) : undefined;
  while (row?.parentId && !visited.has(row.id) && row.novelId === novelId) {
    visited.add(row.id);
    depth += 1;
    row = repo.getWorld(row.parentId);
  }
  return depth;
}

function restoreDeleted(change: AgentChange, novelId: string): void {
  const snapshot = change.before!;
  if (readEntity(change.kind, change.appliedId!, novelId)) {
    throw new ApiError(`「${change.title}」已重新存在，不能重复恢复`, 409);
  }
  const keep = {
    id: change.appliedId!,
    createdAt: String(snapshot.createdAt),
    updatedAt: String(snapshot.updatedAt),
  };
  const { id: _id, novelId: _novel, createdAt: _created, updatedAt: _updated, ...fields } = snapshot;
  if (change.kind === "world") {
    if (fields.parentId && repo.getWorld(String(fields.parentId))?.novelId !== novelId) {
      throw new ApiError(`「${change.title}」的父级设定已不存在，不能恢复`, 409);
    }
    repo.createWorld(novelId, fields as Parameters<typeof repo.createWorld>[1], keep);
  } else if (change.kind === "character") {
    repo.createCharacter(novelId, fields as Parameters<typeof repo.createCharacter>[1], keep);
  } else if (change.kind === "location") {
    if (fields.parentId && repo.getLocation(String(fields.parentId))?.novelId !== novelId) {
      throw new ApiError(`「${change.title}」的父级地点已不存在，不能恢复`, 409);
    }
    repo.createLocation(novelId, fields as Parameters<typeof repo.createLocation>[1], keep);
  } else {
    repo.createForeshadow(novelId, fields as Parameters<typeof repo.createForeshadow>[1], keep);
  }
}

function writeEntity(kind: EntityKind, id: string | null, novelId: string, patch: Fields): Fields {
  validateLinks(kind, patch, novelId, id);
  switch (kind) {
    case "chapter": {
      const payload = {
        ...patch,
        ...(typeof patch.content === "string" ? { wordCount: countWords(patch.content) } : {}),
      };
      const saved = id
        ? repo.updateChapter(id, payload)
        : repo.updateChapter(
            repo.createChapter(novelId, payload as Partial<import("@/lib/types").Chapter>).id,
            payload,
          );
      if (typeof patch.content === "string") {
        repo.markArchiveStale(saved.id);
        db.run("UPDATE story_archives SET status='stale' WHERE novel_id=? AND status='fresh'", [novelId]);
      }
      return saved as unknown as Fields;
    }
    case "character":
      return (id
        ? repo.updateCharacter(id, patch)
        : repo.createCharacter(novelId, patch as { name: string })) as unknown as Fields;
    case "world":
      return (id
        ? repo.updateWorld(id, patch)
        : repo.createWorld(novelId, patch as { title: string })) as unknown as Fields;
    case "location":
      return (id
        ? repo.updateLocation(id, patch)
        : repo.createLocation(novelId, patch as { name: string })) as unknown as Fields;
    case "foreshadow":
      return (id
        ? repo.updateForeshadow(id, patch)
        : repo.createForeshadow(novelId, patch as { title: string })) as unknown as Fields;
    case "blueprint":
      return repo.saveBlueprint(id!, patch) as unknown as Fields;
    case "outline":
      return repo.saveNovelOutline(novelId, patch) as unknown as Fields;
    case "volume-outline":
      return repo.saveVolumeOutline(id!, patch) as unknown as Fields;
  }
}

function orderedSelections(value: AgentRun, selections: Selection[]): Selection[] {
  return selections
    .map((choice) => {
      const change = value.changes.find((item) => item.id === choice.id);
      const deleting = change?.op === "delete";
      const depth =
        deleting && change?.kind === "world" ? worldDepth(change.targetId, value.novelId) : 0;
      const priority = deleting ? 0 : change?.kind === "chapter" ? 2 : 1;
      return { choice, priority, depth };
    })
    .sort((left, right) => right.priority - left.priority || right.depth - left.depth)
    .map((entry) => entry.choice);
}

function applyBlockSelection(choice: Selection, change: AgentChange, patch: Fields): void {
  const hasManualOverrides = Boolean(
    choice.manualBlockOverrides && Object.keys(choice.manualBlockOverrides).length > 0,
  );
  const hasManualInserts = Boolean(
    choice.manualInsertAfter && Object.keys(choice.manualInsertAfter).length > 0,
  );
  const touchesBlocks =
    choice.blocks !== undefined || hasManualOverrides || hasManualInserts;
  if (!touchesBlocks) return;
  if (change.kind !== "chapter" || typeof patch.content !== "string") {
    throw new ApiError("只有正文支持逐块审阅", 400);
  }
  const before = String(change.before?.content || "");
  const beforeBlockIds = new Set(splitBlocks(before).map((block) => block.id));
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
  const manual = hasManualOverrides || hasManualInserts
    ? {
        manualBlockOverrides: choice.manualBlockOverrides,
        manualInsertAfter: choice.manualInsertAfter,
      }
    : undefined;
  patch.content = applyBlockDiff(before, diff, acceptedBlocks, choice.blockOverrides, manual);
}

function verifyEvidence(value: AgentRun, change: AgentChange, patch: Fields): void {
  for (const evidence of change.evidence ?? []) {
    if (evidence.field && !Object.hasOwn(patch, evidence.field)) continue;
    const source = evidence.candidate
      ? value.changes.find((item) => item.id === evidence.sourceId && item.kind === "chapter")
      : undefined;
    const chapterId = evidence.candidate
      ? source?.appliedId ?? source?.targetId
      : evidence.sourceId;
    const chapter = chapterId ? repo.getChapter(chapterId) : undefined;
    const quoteStillSaved =
      Boolean(chapter) &&
      chapter!.novelId === value.novelId &&
      stripHtml(chapter!.content).includes(evidence.quote);
    if (!quoteStillSaved) {
      throw new ApiError(
        "资料引用的段落尚未保存或已改变，请先保留相关正文，或取消勾选这项资料改动",
        409,
      );
    }
  }
}

function verifyNewEntityGuards(
  value: AgentRun,
  change: AgentChange,
  target: string | null | undefined,
  patch: Fields,
): void {
  if (
    !target &&
    ["chapter", "character", "world", "location", "foreshadow"].includes(change.kind) &&
    !patch.title &&
    !patch.name
  ) {
    throw new ApiError("新建对象必须保留名称字段", 400);
  }
  if (!target && ["world", "character", "location", "foreshadow"].includes(change.kind)) {
    const name = String(patch.name || patch.title || "");
    const labels =
      change.kind === "world"
        ? repo.listWorld(value.novelId).map((row) => row.title)
        : change.kind === "character"
          ? repo.listCharacters(value.novelId).map((row) => row.name)
          : change.kind === "location"
            ? repo.listLocations(value.novelId).map((row) => row.name)
            : repo.listForeshadows(value.novelId).map((row) => row.title);
    const clash = labels.some((label) => String(label).trim() === name.trim());
    if (clash) throw new ApiError(`「${name}」已存在，请修改已有资料`, 409);
  }
  if (!target && change.kind === "chapter") {
    const volumeId = patch.volumeId ?? null;
    const siblings = repo.listChapters(value.novelId).filter((chapter) => chapter.volumeId === volumeId);
    if (
      siblings.some(
        (chapter) => chapter.title === patch.title || chapter.orderIndex === patch.orderIndex,
      )
    ) {
      throw new ApiError("章节标题或序号已被占用", 409);
    }
    patch.orderIndex =
      patch.orderIndex ?? Math.max(-1, ...siblings.map((chapter) => chapter.orderIndex)) + 1;
  }
}

function applyChapterOperationChange(value: AgentRun, change: AgentChange, choice: Selection): void {
  const hasPartialPayload =
    choice.fields !== undefined ||
    choice.blocks !== undefined ||
    choice.blockOverrides !== undefined ||
    choice.manualBlockOverrides !== undefined ||
    choice.manualInsertAfter !== undefined;
  if (hasPartialPayload) throw new ApiError("请整体应用章节操作候选", 400);
  if (change.chapterSplit) {
    assertNoChapterLocks([change.targetId, change.chapterSplit.existing?.id]);
    applyChapterSplit(value, change);
  } else if (change.chapterPair) {
    assertNoChapterLocks([change.targetId, change.chapterPair.second.id]);
    applyChapterPair(value, change);
  } else if (change.chapterBatch) {
    assertNoChapterLocks(
      change.chapterBatch.entries.flatMap((entry) => [entry.before.id, entry.duplicateIn?.id]),
    );
    applyChapterBatch(value, change);
  } else {
    if (change.chapterDirectory?.kind === "delete") assertNoChapterLocks([change.targetId]);
    applyChapterDirectoryAction(value, change);
  }
}

export function applyChanges(id: string, selections: Selection[]): AgentRun {
  return db.tx(() => {
    const value = getRun(id);
    if (value.status === "running") throw new ApiError("任务还在运行", 409);
    const seen = new Set<string>();
    for (const choice of orderedSelections(value, selections)) {
      if (seen.has(choice.id)) throw new ApiError("改动重复", 400);
      seen.add(choice.id);
      const change = value.changes.find((item) => item.id === choice.id);
      if (!change) throw new ApiError("改动不存在", 400);
      if (change.state === "applied") continue;
      if (change.state !== "pending") throw new ApiError("这项改动已结束", 409);
      if (isChapterOperation(change)) {
        applyChapterOperationChange(value, change, choice);
        continue;
      }

      const dependency = value.changes.find((item) => item.id === change.targetId);
      const target = dependency ? dependency.appliedId : change.targetId;
      if (dependency && !target) throw new ApiError("请先应用新章，再应用它的章纲", 400);
      const current = target ? readEntity(change.kind, target, value.novelId) : null;
      if (change.op === "delete") {
        if (!current) {
          throw new ApiError(`「${change.title}」已经不存在，无需再删除`, 409);
        }
        if (!sameFields(current, change.before)) {
          throw new ApiError(`「${change.title}」在生成后已有修改，请核对后重新生成`, 409);
        }
        if (change.kind === "chapter" && target) assertNoChapterLocks([target]);
        assertDeletable(change.kind, target!, value.novelId);
        deleteEntity(change.kind, target!);
        change.saved = change.before!;
        change.appliedId = target!;
        change.state = "applied";
        continue;
      }

      const stale = !sameFields(current, change.before);
      if (stale) {
        throw new ApiError(`「${change.title}」在生成后已有修改，请核对后重新生成`, 409);
      }
      const keys = choice.fields ?? Object.keys(change.after);
      if (!keys.length || keys.some((key) => !Object.hasOwn(change.after, key))) {
        throw new ApiError("所选字段无效", 400);
      }
      const patch: Fields = Object.fromEntries(keys.map((key) => [key, change.after[key]]));
      verifyEvidence(value, change, patch);
      if (choice.blockOverrides !== undefined && choice.blocks === undefined) {
        throw new ApiError("自定义段落微调必须指定对应的正文改动位置", 400);
      }
      applyBlockSelection(choice, change, patch);
      if (
        change.kind === "chapter" &&
        target &&
        typeof patch.content === "string"
      ) {
        const violations = findLockViolations(
          String(current?.content ?? ""),
          patch.content,
          listChapterLocks(target),
        );
        if (violations.length) {
          throw lockConflict("改动会修改锁定金句，请先解锁或缩小改动范围", violations);
        }
      }
      validatePatch(change.kind, patch);
      verifyNewEntityGuards(value, change, target, patch);
      const saved = writeEntity(change.kind, target || null, value.novelId, patch);
      if (target && change.kind === "chapter" && typeof patch.content === "string") {
        reanchorChapterLocks(target);
      }
      if (change.kind === "chapter" && typeof patch.content === "string") {
        const chapterNum =
          repo.listChapters(value.novelId).findIndex((chapter) => chapter.id === String(saved.id)) + 1;
        recordRunMemeUsages(value, change.id, String(saved.id), chapterNum);
      }
      change.saved = saved;
      change.appliedId =
        ["blueprint", "outline", "volume-outline"].includes(change.kind)
          ? target!
          : String(saved.id);
      change.state = "applied";
      change.after = patch;
    }
    saveRun(value);
    return value;
  });
}

function undoCreatedEntity(value: AgentRun, change: AgentChange, appliedId: string): void {
  if (change.kind === "chapter") {
    if (hasChapterLocks(appliedId)) {
      throw new ApiError("新章已有锁定金句，请先解锁后再撤回", 409);
    }
    if (chapterDependencies(appliedId).length) {
      throw new ApiError("新章已有后续关联资料，请先处理关联后再撤回", 409);
    }
    repo.deleteChapter(appliedId);
  } else if (change.kind === "world") {
    if (repo.listWorld(value.novelId).some((item) => item.parentId === appliedId)) {
      throw new ApiError("新设定已有子级，不能撤回", 409);
    }
    repo.deleteWorld(appliedId);
  } else if (change.kind === "character") {
    if (
      repo
        .listCharacters(value.novelId)
        .some((item) => item.relations.some((relation) => relation.targetId === appliedId))
    ) {
      throw new ApiError("角色已有关系，不能撤回", 409);
    }
    repo.deleteCharacter(appliedId);
  } else if (change.kind === "location") {
    if (repo.listLocations(value.novelId).some((item) => item.parentId === appliedId)) {
      throw new ApiError("新地点已有子级，不能撤回", 409);
    }
    repo.deleteLocation(appliedId);
  } else if (change.kind === "foreshadow") {
    repo.deleteForeshadow(appliedId);
  } else if (change.kind === "blueprint") {
    db.run("DELETE FROM chapter_blueprints WHERE chapter_id=?", [appliedId]);
  } else if (change.kind === "outline") {
    db.run("DELETE FROM novel_outlines WHERE novel_id=?", [appliedId]);
  } else {
    db.run("DELETE FROM volume_outlines WHERE volume_id=?", [appliedId]);
  }
}

export function undoChanges(id: string): AgentRun {
  return db.tx(() => {
    const value = getRun(id);
    const deleted: AgentChange[] = [];
    for (const change of [...value.changes].reverse()) {
      if (change.state !== "applied" || !change.appliedId) continue;
      if (change.kind === "chapter") deleteRunMemeUsages(value.id, change.id);
      if (change.chapterSplit) {
        assertNoChapterLocks([change.targetId, change.chapterSplit.existing?.id]);
        undoChapterSplit(value, change);
        continue;
      }
      if (change.chapterDirectory) {
        if (change.chapterDirectory.kind === "delete") assertNoChapterLocks([change.targetId]);
        undoChapterDirectoryAction(value, change);
        continue;
      }
      if (change.chapterPair) {
        assertNoChapterLocks([change.targetId, change.chapterPair.second.id]);
        undoChapterPair(value, change);
        continue;
      }
      if (change.chapterBatch) {
        assertNoChapterLocks(
          change.chapterBatch.entries.flatMap((entry) => [entry.before.id, entry.duplicateIn?.id]),
        );
        undoChapterBatch(value, change);
        continue;
      }
      if (change.op === "delete") {
        deleted.push(change);
        continue;
      }
      const appliedId = change.appliedId;
      if (!sameFields(readEntity(change.kind, appliedId, value.novelId), change.saved)) {
        throw new ApiError(`「${change.title}」已有后续修改，不能覆盖撤回`, 409);
      }
      if (change.before) {
        const patch = Object.fromEntries(
          Object.keys(change.after).map((key) => [key, change.before![key]]),
        );
        if (change.kind === "chapter" && typeof patch.content === "string") {
          const currentChapter = readEntity("chapter", appliedId, value.novelId);
          const violations = findLockViolations(
            String(currentChapter?.content ?? ""),
            patch.content,
            listChapterLocks(appliedId),
          );
          if (violations.length) {
            throw lockConflict("撤回会修改锁定金句，请先解锁或缩小改动范围", violations);
          }
        }
        writeEntity(change.kind, appliedId, value.novelId, patch);
        if (change.kind === "chapter" && typeof patch.content === "string") {
          reanchorChapterLocks(appliedId);
        }
      } else {
        undoCreatedEntity(value, change, appliedId);
      }
      change.state = "reverted";
    }
    while (deleted.length) {
      const readyIndex = deleted.findIndex((change) => {
        const hasParentLink =
          (change.kind === "world" || change.kind === "location") && Boolean(change.before?.parentId);
        if (!hasParentLink) return true;
        return !deleted.some((other) => other.appliedId === change.before!.parentId);
      });
      const [change] = deleted.splice(readyIndex < 0 ? 0 : readyIndex, 1);
      restoreDeleted(change, value.novelId);
      change.state = "reverted";
    }
    saveRun(value);
    return value;
  });
}
