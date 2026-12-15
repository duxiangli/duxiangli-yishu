import type { z } from "zod";
import { ApiError } from "@/lib/api-utils";
import { splitBlocks } from "@/lib/diff/blocks";
import * as repo from "@/lib/repo";
import type { Chapter } from "@/lib/types";
import { countWords, uid } from "@/lib/ui/cn";
import { chapterPositions, hasChapterConflict, readSavedChapter } from "./chapter-directory";
import { editProse, escapeProse } from "./prose-edit";
import { sameFields } from "./schema";
import type { organizeChaptersSchema } from "./tools";
import {
  isChapterOperation,
  type AgentChange,
  type AgentRun,
  type ChapterBatchAction,
  type ChapterBatchEntry,
  type Fields,
} from "./types";

type BatchRequest = z.infer<typeof organizeChaptersSchema>;
type ChapterList = ReturnType<typeof splitBlocks>;

const BLANK_PARAGRAPH = /^<p>\s*(?:<br\s*\/?>\s*)?<\/p>$/i;

function contentBlocks(blocks: ChapterList) {
  return blocks.filter((block) => !BLANK_PARAGRAPH.test(block.html.trim()));
}

function findDuplicatedSuffix(content: string, counterpart: string): { content: string; count: number } | null {
  const source = splitBlocks(content);
  const required = contentBlocks(source);
  const existing = contentBlocks(splitBlocks(counterpart));
  let keptIndex = required.length - 1;
  for (let cursor = existing.length - 1; cursor >= 0 && keptIndex >= 0; cursor -= 1) {
    if (existing[cursor].html.trim() === required[keptIndex].html.trim()) keptIndex -= 1;
  }
  const count = required.length - keptIndex - 1;
  // 只有一行相同不足以证明章尾重复，且至少要保留源章的一个块。
  if (count < 2 || keptIndex < 0) return null;
  const lastKept = required[keptIndex];
  let offset = 0;
  for (const block of source) {
    offset = content.indexOf(block.html, offset) + block.html.length;
    if (block === lastKept) break;
  }
  return { content: content.slice(0, offset), count };
}

export function suggestChapterTailRepair(novelId: string, id: string) {
  const source = repo.getChapter(id);
  if (source?.novelId !== novelId) return undefined;
  const siblings = repo
    .listChapters(novelId, false)
    .filter((chapter) => chapter.volumeId === source.volumeId);
  const position = siblings.findIndex((chapter) => chapter.id === id);
  const candidates: Array<{ duplicateTailIn: string; title: string; paragraphs: number; removedText: string }> = [];
  for (const sibling of siblings.slice(position + 1, position + 4)) {
    const full = repo.getChapter(sibling.id);
    const duplicated = full ? findDuplicatedSuffix(source.content, full.content) : null;
    if (!duplicated) continue;
    candidates.push({
      duplicateTailIn: sibling.id,
      title: sibling.title,
      paragraphs: duplicated.count,
      removedText: source.content.slice(duplicated.content.length),
    });
  }
  candidates.sort((left, right) => right.paragraphs - left.paragraphs);
  const [best, runnerUp] = candidates;
  return best && best.paragraphs !== runnerUp?.paragraphs ? best : undefined;
}

function savedTitles(run: AgentRun, volumeId: string | null): Record<string, string> {
  return Object.fromEntries(
    repo
      .listChapters(run.novelId, false)
      .filter((chapter) => chapter.volumeId === volumeId)
      .map((chapter) => [chapter.id, chapter.title]),
  );
}

function assertTitles(titles: Record<string, string>, replacements: Map<string, string>): void {
  for (const [id, nextTitle] of replacements) {
    const clash = Object.entries(titles).some(
      ([otherId, currentTitle]) =>
        otherId !== id && (replacements.get(otherId) ?? currentTitle) === nextTitle,
    );
    if (clash) throw new ApiError("章节标题或序号已被占用", 409);
  }
}

function proseParagraph(text?: string): string {
  if (!text) return "";
  return "<p>" + escapeProse(text.replace(/\s*\n\s*/g, " ")) + "</p>";
}

function batchChapterIds(input: BatchRequest): Set<string> {
  const ids = new Set<string>();
  for (const item of input.changes) {
    ids.add(item.id);
    if (item.duplicateTailIn) ids.add(item.duplicateTailIn);
  }
  for (const move of input.moves) {
    ids.add(move.id);
    ids.add(move.anchorId);
  }
  return ids;
}

function loadBatchChapters(
  run: AgentRun,
  ids: Set<string>,
  observed: ReadonlyMap<string, Fields | null>,
): Map<string, Chapter> {
  const loaded = new Map<string, Chapter>();
  for (const id of ids) {
    const chapter = observed.has(`chapter:${id}`) ? readSavedChapter(run, id, observed) : repo.getChapter(id);
    if (chapter?.novelId !== run.novelId) throw new ApiError("章节不属于该作品", 400);
    loaded.set(id, chapter as Chapter);
  }
  return loaded;
}

function isAbsorbableDraft(run: AgentRun, change: AgentChange, ids: Set<string>): boolean {
  if (change.kind !== "chapter" || change.state !== "pending" || change.op || isChapterOperation(change)) {
    return false;
  }
  if (!change.targetId || !ids.has(change.targetId)) return false;
  if (typeof change.after.content !== "string" || Object.keys(change.after).length !== 1) return false;
  return !run.changes.some(
    (other) =>
      other.state === "pending" &&
      (other.targetId === change.id ||
        Boolean(other.evidence?.some((evidence) => evidence.candidate && evidence.sourceId === change.id))),
  );
}

function applyChapterItem(
  item: BatchRequest["changes"][number],
  chapters: Map<string, Chapter>,
  staged: Map<string, ChapterBatchEntry>,
  chapterPages: ReadonlyMap<string, number>,
): void {
  const before = chapters.get(item.id) as Chapter;
  const entry: ChapterBatchEntry = staged.get(item.id) ?? { before, after: {} };
  if (!sameFields(before, entry.before)) {
    throw new ApiError("章节在候选生成后发生变化，请重新准备候选", 409);
  }
  const after = entry.after;
  const base = entry.proseBase ?? before.content;

  if (item.title !== undefined) {
    if (item.title === before.title) delete after.title;
    else after.title = item.title;
  }
  if (item.summary !== undefined) {
    if (item.summary === before.summary) {
      delete after.summary;
    } else {
      const chapterLength = (after.content ?? before.content).length;
      if (item.summary && (chapterPages.get(item.id) ?? 0) < chapterLength) {
        throw new ApiError("填写章节摘要前请按 nextOffset 读完整章正文", 400);
      }
      after.summary = item.summary;
    }
  }
  if (item.duplicateTailIn) {
    if (item.duplicateTailIn === item.id) throw new ApiError("请选择两个不同的章节", 400);
    const duplicateIn = chapters.get(item.duplicateTailIn) as Chapter;
    const retainedCopy = staged.get(duplicateIn.id)?.after.content ?? duplicateIn.content;
    const trimmed = findDuplicatedSuffix(base, retainedCopy);
    if (!trimmed) throw new ApiError("未找到可安全截去的重复章尾，请核对两章正文", 409);
    entry.duplicateIn = duplicateIn;
    entry.removedBlocks = trimmed.count;
    entry.removedText = base.slice(trimmed.content.length);
  }
  if (item.transition) {
    entry.transitions = { ...entry.transitions, [item.transition.edge]: item.transition.text };
  }
  if (item.duplicateTailIn || item.transition || item.inlineEdits) {
    const removed = entry.removedText ?? (entry.duplicateIn ? base.slice(after.content?.length) : "");
    let retained = base.slice(0, base.length - removed.length);
    if (item.inlineEdits) {
      retained = editProse(retained, item.inlineEdits);
      entry.proseBase = retained + removed;
    }
    after.content =
      proseParagraph(entry.transitions?.start) + retained + proseParagraph(entry.transitions?.end);
  }
  if (Object.keys(after).length > 0) staged.set(item.id, entry);
  else staged.delete(item.id);
}

function arrangeMoves(
  moves: BatchRequest["moves"],
  initial: ChapterBatchAction["orderBefore"],
  baseline: ChapterBatchAction["orderBefore"],
) {
  const arranged = [...initial];
  for (const move of moves) {
    if (move.id === move.anchorId) throw new ApiError("请选择另一章作为移动位置", 400);
    const [item] = arranged.splice(
      arranged.findIndex((entry) => entry.id === move.id),
      1,
    );
    const anchorIndex = arranged.findIndex((entry) => entry.id === move.anchorId);
    arranged.splice(anchorIndex + Number(move.placement === "after"), 0, item);
  }
  const changed = arranged.some((entry, index) => entry.id !== baseline[index].id);
  const orderAfter = changed ? arranged.map((entry, orderIndex) => ({ ...entry, orderIndex })) : baseline;
  return { changed, orderAfter };
}

export function stageChapterBatch(
  run: AgentRun,
  input: BatchRequest,
  observed: ReadonlyMap<string, Fields | null>,
  chapterPages: ReadonlyMap<string, number>,
): AgentChange {
  const ids = batchChapterIds(input);
  if (ids.size === 0) throw new ApiError("内容没有变化", 400);
  const chapters = loadBatchChapters(run, ids, observed);
  const first = chapters.values().next().value as Chapter;
  const volumeId = first.volumeId;
  for (const chapter of chapters.values()) {
    if (chapter.volumeId !== volumeId) throw new ApiError("每次批量整理只能处理同一卷的章节", 400);
  }
  const volumes = new Set<string | null>([volumeId]);
  const existing = run.changes.find(
    (change) => change.state === "pending" && change.chapterBatch?.volumeId === volumeId,
  );
  const absorbed = run.changes.filter((change) => isAbsorbableDraft(run, change, ids));
  const except = existing ? [existing, ...absorbed] : absorbed;
  if (hasChapterConflict(run, [...ids], volumes, except)) {
    throw new ApiError("这些章节已有待审改动，请先处理后再继续", 409);
  }
  const changeIds = new Set(input.changes.map((item) => item.id));
  const moveIds = new Set(input.moves.map((item) => item.id));
  if (changeIds.size !== input.changes.length || moveIds.size !== input.moves.length) {
    throw new ApiError("改动重复", 400);
  }

  const previous = existing?.chapterBatch;
  const orderBefore = chapterPositions(run.novelId, volumes);
  const titles = savedTitles(run, volumeId);
  if (previous && (!sameFields(orderBefore, previous.orderBefore) || !sameFields(titles, previous.titles))) {
    throw new ApiError("目录在候选生成后发生变化，请重新准备候选", 409);
  }
  const staged = new Map<string, ChapterBatchEntry>();
  for (const entry of previous?.entries ?? []) staged.set(entry.before.id, structuredClone(entry));
  for (const draft of absorbed) {
    const before = chapters.get(draft.targetId as string) as Chapter;
    if (!sameFields(draft.before, before) || staged.has(before.id)) {
      throw new ApiError("章节在候选生成后发生变化，请重新准备候选", 409);
    }
    const content = String(draft.after.content);
    staged.set(before.id, { before, after: { content }, proseBase: content });
  }
  for (const item of input.changes) applyChapterItem(item, chapters, staged, chapterPages);

  const entries = [...staged.values()];
  const repairing = new Set(entries.filter((entry) => entry.duplicateIn).map((entry) => entry.before.id));
  if (entries.some((entry) => entry.duplicateIn && repairing.has(entry.duplicateIn.id))) {
    throw new ApiError("保留重复段落的章节不能同时截尾", 409);
  }
  for (const entry of entries) {
    if (!entry.duplicateIn) continue;
    const counterpart = staged.get(entry.duplicateIn.id);
    if (counterpart?.after.content === undefined) continue;
    const available =
      findDuplicatedSuffix(entry.proseBase ?? entry.before.content, counterpart.after.content)?.count ?? 0;
    if (available < (entry.removedBlocks ?? 0)) {
      throw new ApiError("已有章节未包含完整的待移正文，请核对后再拆章", 409);
    }
  }

  const { changed: orderChanged, orderAfter } = arrangeMoves(
    input.moves,
    previous?.orderAfter ?? orderBefore,
    orderBefore,
  );
  if (!orderChanged && entries.length === 0) throw new ApiError("内容没有变化", 400);

  const titleReplacements = new Map(
    entries
      .filter((entry) => entry.after.title !== undefined)
      .map((entry) => [entry.before.id, entry.after.title as string]),
  );
  assertTitles(titles, titleReplacements);
  const chapterBatch = { volumeId, orderBefore, orderAfter, entries, titles };
  const change: AgentChange =
    existing ??
    ({
      id: uid("change"),
      kind: "chapter",
      targetId: first.id,
      title: first.title,
      before: { ...first },
      after: {},
      reason: input.reason,
      state: "pending",
    } as AgentChange);
  change.chapterBatch = chapterBatch;
  for (const draft of absorbed) draft.state = "rejected";
  const absorbedIds = new Set(absorbed.map((draft) => draft.id));
  for (const step of run.steps) {
    for (const target of step.targets ?? []) {
      if (target.changeId && absorbedIds.has(target.changeId)) target.changeId = change.id;
    }
  }
  if (!existing) run.changes.push(change);
  return change;
}

function assertBatchFresh(run: AgentRun, batch: ChapterBatchAction): void {
  if (
    !sameFields(chapterPositions(run.novelId, new Set([batch.volumeId])), batch.orderBefore) ||
    !sameFields(savedTitles(run, batch.volumeId), batch.titles)
  ) {
    throw new ApiError("目录在候选生成后发生变化，请重新准备候选", 409);
  }
  for (const { before, duplicateIn } of batch.entries) {
    const beforeBroken = before.novelId !== run.novelId || !sameFields(repo.getChapter(before.id), before);
    const duplicateBroken = Boolean(duplicateIn && !sameFields(repo.getChapter(duplicateIn.id), duplicateIn));
    if (beforeBroken || duplicateBroken) {
      throw new ApiError("章节在候选生成后发生变化，请重新准备候选", 409);
    }
  }
}

export function applyChapterBatch(run: AgentRun, change: AgentChange): void {
  const batch = change.chapterBatch as ChapterBatchAction;
  assertBatchFresh(run, batch);
  if (!sameFields(batch.orderBefore, batch.orderAfter)) {
    repo.setChapterPositions(run.novelId, batch.orderAfter);
  }
  for (const entry of batch.entries) {
    const patch =
      entry.after.content === undefined
        ? entry.after
        : { ...entry.after, wordCount: countWords(entry.after.content) };
    entry.saved = repo.updateChapter(entry.before.id, patch);
  }
  change.appliedId = change.targetId as string;
  change.state = "applied";
  repo.markArchivesStaleAfter(run.novelId, -1);
}

export function undoChapterBatch(run: AgentRun, change: AgentChange): void {
  const batch = change.chapterBatch as ChapterBatchAction;
  const appliedTitles = { ...batch.titles };
  for (const entry of batch.entries) {
    if (entry.after.title !== undefined) appliedTitles[entry.before.id] = entry.after.title as string;
  }
  const orderDrift = !sameFields(chapterPositions(run.novelId, new Set([batch.volumeId])), batch.orderAfter);
  const titleDrift = !sameFields(savedTitles(run, batch.volumeId), appliedTitles);
  const entryDrift = batch.entries.some(
    (entry) =>
      entry.before.novelId !== run.novelId || !sameFields(repo.getChapter(entry.before.id), entry.saved),
  );
  if (orderDrift || titleDrift || entryDrift) {
    throw new ApiError("章节或目录已有后续修改，不能覆盖撤回", 409);
  }
  if (!sameFields(batch.orderBefore, batch.orderAfter)) {
    repo.setChapterPositions(run.novelId, batch.orderBefore);
  }
  for (const { before, after } of batch.entries) {
    const patch: Partial<Chapter> = {};
    if (after.content !== undefined) {
      patch.content = before.content;
      patch.wordCount = before.wordCount;
    }
    if (after.title !== undefined) patch.title = before.title;
    if (after.summary !== undefined) patch.summary = before.summary;
    repo.updateChapter(before.id, patch);
  }
  repo.markArchivesStaleAfter(run.novelId, -1);
  change.state = "reverted";
}
