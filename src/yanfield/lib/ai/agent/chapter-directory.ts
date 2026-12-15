import { ApiError } from "@/lib/api-utils";
import { get } from "@/lib/db";
import { hasChapterVersions } from "@/lib/db/chapter-versions";
import * as repo from "@/lib/repo";
import type { Chapter } from "@/lib/types";
import { uid } from "@/lib/ui/cn";
import { sameFields } from "./schema";
import type { AgentChange, AgentRun, ChapterDirectoryAction, ChapterPosition, Fields } from "./types";

type DirectoryRequest = { id: string; reason: string } & (
  | { kind: "move"; anchorId: string; placement: "before" | "after"; title?: string }
  | { kind: "rename"; title: string }
  | { kind: "delete" }
);

type OrderAction = Exclude<ChapterDirectoryAction, { kind: "rename" }>;

export function chapterPositions(novelId: string, volumes: Set<string | null>): ChapterPosition[] {
  const positions: ChapterPosition[] = [];
  for (const chapter of repo.listChapters(novelId, false)) {
    if (!volumes.has(chapter.volumeId)) continue;
    positions.push({ id: chapter.id, volumeId: chapter.volumeId, orderIndex: chapter.orderIndex });
  }
  return positions;
}

export function assertChapterTitle(novelId: string, volumeId: string | null, title: string, exceptId?: string): void {
  const occupied = repo
    .listChapters(novelId, false)
    .some((chapter) => chapter.id !== exceptId && chapter.volumeId === volumeId && chapter.title === title);
  if (occupied) throw new ApiError("章节标题或序号已被占用", 409);
}

const DEPENDENCY_PROBES: Array<{ label: string; present: (chapterId: string) => boolean }> = [
  { label: "章节版本历史", present: (id) => hasChapterVersions(id) },
  { label: "章纲", present: (id) => Boolean(get("SELECT id FROM chapter_blueprints WHERE chapter_id = ?", [id])) },
  { label: "故事档案", present: (id) => Boolean(repo.getArchiveByChapter(id)) },
  {
    label: "伏笔",
    present: (id) => Boolean(get("SELECT id FROM foreshadows WHERE planted_chapter_id = ? OR payoff_chapter_id = ?", [id, id])),
  },
  { label: "会话", present: (id) => Boolean(get("SELECT id FROM chat_sessions WHERE chapter_id = ?", [id])) },
];

export function chapterDependencies(id: string): string[] {
  return DEPENDENCY_PROBES.filter((probe) => probe.present(id)).map((probe) => probe.label);
}

export function reindexChapters(novelId: string, positions: ChapterPosition[]): void {
  repo.setChapterPositions(
    novelId,
    positions.map((entry, orderIndex) => ({ ...entry, orderIndex })),
  );
}

function changeOrder(change: AgentChange): ChapterPosition[] {
  if (change.chapterBatch) return change.chapterBatch.orderBefore;
  if (change.chapterSplit) return change.chapterSplit.orderBefore;
  if (change.chapterPair?.kind === "merge") return change.chapterPair.orderBefore;
  const action = change.chapterDirectory;
  return action && "orderBefore" in action ? action.orderBefore : [];
}

function linkedChapter(change: AgentChange): string | undefined {
  if (change.chapterSplit?.existing) return change.chapterSplit.existing.id;
  if (change.chapterPair) return change.chapterPair.second.id;
  if (change.chapterDirectory?.kind === "move") return change.chapterDirectory.anchorId;
  return undefined;
}

function batchTouches(change: AgentChange, ids: readonly string[]): boolean {
  const entries = change.chapterBatch?.entries;
  if (!entries) return false;
  return entries.some(
    (entry) => ids.includes(entry.before.id) || Boolean(entry.duplicateIn && ids.includes(entry.duplicateIn.id)),
  );
}

export function hasChapterConflict(
  run: AgentRun,
  ids: readonly string[],
  volumes: Set<string | null>,
  except: readonly AgentChange[] = [],
): boolean {
  return run.changes.some((change) => {
    if (except.includes(change) || change.state !== "pending" || change.kind !== "chapter") return false;
    if (change.targetId !== null && ids.includes(change.targetId)) return true;
    const linked = linkedChapter(change);
    if (linked !== undefined && ids.includes(linked)) return true;
    if (batchTouches(change, ids)) return true;
    return changeOrder(change).some((entry) => volumes.has(entry.volumeId));
  });
}

export function readSavedChapter(run: AgentRun, id: string, observed: ReadonlyMap<string, Fields | null>): Chapter {
  const chapter = repo.getChapter(id);
  if (chapter?.novelId !== run.novelId) throw new ApiError("章节不属于该作品", 400);
  if (!sameFields(chapter, observed.get(`chapter:${id}`))) throw new ApiError("请先读取最新保存的章节", 409);
  return chapter;
}

function movedToSameSpot(source: Chapter, anchor: Chapter, placement: "before" | "after", nextTitle: string | undefined): boolean {
  if (source.volumeId !== anchor.volumeId) return false;
  const siblings = repo.listChapters(source.novelId, false).filter((chapter) => chapter.volumeId === source.volumeId);
  const sourceIndex = siblings.findIndex((chapter) => chapter.id === source.id);
  const anchorIndex = siblings.findIndex((chapter) => chapter.id === anchor.id);
  const offset = placement === "after" ? 1 : -1;
  const unchangedTitle = !nextTitle || nextTitle === source.title;
  return sourceIndex === anchorIndex + offset && unchangedTitle;
}

export function stageChapterDirectoryAction(
  run: AgentRun,
  input: DirectoryRequest,
  observed: ReadonlyMap<string, Fields | null>,
): AgentChange {
  const source = readSavedChapter(run, input.id, observed);
  const anchor = input.kind === "move" ? readSavedChapter(run, input.anchorId, observed) : undefined;
  if (anchor && anchor.id === source.id) throw new ApiError("请选择另一章作为移动位置", 400);

  const volumes = new Set<string | null>([source.volumeId]);
  if (anchor) volumes.add(anchor.volumeId);
  const involved = anchor ? [source.id, anchor.id] : [source.id];
  const conflictVolumes = input.kind === "rename" ? new Set<string | null>() : volumes;
  if (hasChapterConflict(run, involved, conflictVolumes)) {
    throw new ApiError("这些章节已有待审改动，请先处理后再继续", 409);
  }

  const requestedTitle = "title" in input ? input.title : undefined;
  if (requestedTitle) {
    assertChapterTitle(run.novelId, anchor ? anchor.volumeId : source.volumeId, requestedTitle, source.id);
  }
  if (input.kind === "rename" && requestedTitle === source.title) throw new ApiError("内容没有变化", 400);

  let action: ChapterDirectoryAction = { kind: "rename" };
  if (input.kind === "move" && anchor) {
    assertChapterTitle(run.novelId, anchor.volumeId, requestedTitle ?? source.title, source.id);
    if (movedToSameSpot(source, anchor, input.placement, requestedTitle)) {
      throw new ApiError("内容没有变化", 400);
    }
    action = {
      kind: "move",
      anchorId: anchor.id,
      anchorTitle: anchor.title,
      volumeId: anchor.volumeId,
      placement: input.placement,
      orderBefore: chapterPositions(run.novelId, volumes),
    };
  } else if (input.kind === "delete") {
    action = {
      kind: "delete",
      orderBefore: chapterPositions(run.novelId, volumes),
      blockers: chapterDependencies(source.id),
    };
  }

  const change: AgentChange = {
    id: uid("change"),
    kind: "chapter",
    targetId: source.id,
    title: source.title,
    reason: input.reason,
    before: { ...source },
    after: requestedTitle ? { title: requestedTitle } : {},
    state: "pending",
    chapterDirectory: action,
  };
  if (input.kind === "delete") change.op = "delete";
  run.changes.push(change);
  return change;
}

function volumesOf(action: OrderAction): Set<string | null> {
  return new Set(action.orderBefore.map((entry) => entry.volumeId));
}

function assertCandidateFresh(run: AgentRun, change: AgentChange, action: ChapterDirectoryAction, source: Chapter): void {
  if (source?.novelId !== run.novelId || !sameFields(source, change.before)) {
    throw new ApiError("章节在候选生成后发生变化，请重新准备候选", 409);
  }
  if (action.kind !== "rename" && !sameFields(chapterPositions(run.novelId, volumesOf(action)), action.orderBefore)) {
    throw new ApiError("目录在候选生成后发生变化，请重新准备候选", 409);
  }
}

function applyMove(run: AgentRun, action: Extract<ChapterDirectoryAction, { kind: "move" }>, source: Chapter): void {
  if (repo.getChapter(action.anchorId)?.title !== action.anchorTitle) {
    throw new ApiError("目录在候选生成后发生变化，请重新准备候选", 409);
  }
  const targetVolume = action.volumeId;
  const siblings = action.orderBefore.filter((entry) => entry.volumeId === targetVolume && entry.id !== source.id);
  const anchorIndex = siblings.findIndex((entry) => entry.id === action.anchorId);
  const insertion = anchorIndex + Number(action.placement === "after");
  siblings.splice(insertion, 0, { id: source.id, volumeId: targetVolume, orderIndex: 0 });
  reindexChapters(run.novelId, siblings);
  if (source.volumeId !== targetVolume) {
    const oldSiblings = action.orderBefore.filter(
      (entry) => entry.volumeId === source.volumeId && entry.id !== source.id,
    );
    reindexChapters(run.novelId, oldSiblings);
  }
}

export function applyChapterDirectoryAction(run: AgentRun, change: AgentChange): void {
  const action = change.chapterDirectory as ChapterDirectoryAction;
  const source = repo.getChapter(change.targetId as string);
  if (!source) throw new ApiError("章节在候选生成后发生变化，请重新准备候选", 409);
  assertCandidateFresh(run, change, action, source);

  const title = typeof change.after.title === "string" ? change.after.title : source.title;
  if (action.kind === "delete") {
    if (chapterDependencies(source.id).length > 0) {
      throw new ApiError("章节仍有关联资料或会话，请先处理关联后再删除", 409);
    }
    repo.deleteChapter(source.id);
    reindexChapters(
      run.novelId,
      action.orderBefore.filter((entry) => entry.id !== source.id),
    );
  } else {
    const targetVolume = action.kind === "move" ? action.volumeId : source.volumeId;
    assertChapterTitle(run.novelId, targetVolume, title, source.id);
    if (action.kind === "move") applyMove(run, action, source);
    if (title !== source.title) repo.updateChapter(source.id, { title });
  }

  const stored = repo.getChapter(source.id);
  if (stored) change.saved = { ...stored };
  if (action.kind !== "rename") {
    action.orderAfter = chapterPositions(run.novelId, volumesOf(action));
    repo.markArchivesStaleAfter(run.novelId, -1);
  } else {
    repo.markArchiveStale(source.id);
  }
  change.appliedId = source.id;
  change.state = "applied";
}

export function undoChapterDirectoryAction(run: AgentRun, change: AgentChange): void {
  const action = change.chapterDirectory as ChapterDirectoryAction;
  const original = change.before as unknown as Chapter;
  const current = repo.getChapter(change.appliedId as string);
  const movedOrDeleted = action.kind !== "rename";
  const directoryDrift =
    movedOrDeleted && !sameFields(chapterPositions(run.novelId, volumesOf(action)), action.orderAfter);
  if (
    original.novelId !== run.novelId ||
    Boolean(current && current.novelId !== run.novelId) ||
    !sameFields(current, change.saved) ||
    directoryDrift
  ) {
    throw new ApiError("章节或目录已有后续修改，不能覆盖撤回", 409);
  }
  if (original.volumeId !== null && repo.getVolume(original.volumeId)?.novelId !== run.novelId) {
    throw new ApiError("所属卷无效", 409);
  }
  assertChapterTitle(run.novelId, original.volumeId, original.title, original.id);
  if (action.kind === "delete") repo.restoreChapter(original);
  if (movedOrDeleted) {
    repo.setChapterPositions(run.novelId, (action as OrderAction).orderBefore);
    repo.markArchivesStaleAfter(run.novelId, -1);
  }
  if (current && current.title !== original.title) {
    repo.updateChapter(original.id, { title: original.title });
    repo.markArchiveStale(original.id);
  }
  change.state = "reverted";
}
