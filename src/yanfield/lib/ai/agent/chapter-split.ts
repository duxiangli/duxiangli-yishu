import type { z } from "zod";
import { ApiError } from "@/lib/api-utils";
import { splitBlocks } from "@/lib/diff/blocks";
import * as repo from "@/lib/repo";
import type { Chapter } from "@/lib/types";
import { countWords, uid } from "@/lib/ui/cn";
import {
  assertChapterTitle,
  chapterDependencies,
  chapterPositions,
  hasChapterConflict,
  readSavedChapter,
  reindexChapters,
} from "./chapter-directory";
import { sameFields } from "./schema";
import type { splitChapterSchema } from "./tools";
import type { AgentChange, AgentRun, Fields } from "./types";

const EMPTY_PARAGRAPH = /^<p>\s*(?:<br\s*\/?>\s*)?<\/p>$/i;

function involvedVolumes(source: Chapter, existing?: Chapter): Set<string | null> {
  const volumes = new Set<string | null>([source.volumeId]);
  if (existing) volumes.add(existing.volumeId);
  return volumes;
}

function meaningfulBlocks(blocks: ReturnType<typeof splitBlocks>): string[] {
  return blocks
    .map((block) => block.html.trim())
    .filter((html) => html.length > 0 && !EMPTY_PARAGRAPH.test(html));
}

function containsOrderedTail(content: string, tail: ReturnType<typeof splitBlocks>): boolean {
  // 已保存的后半章可能多写正文或省略空段落；逐字比较其余块，保留行内格式与内嵌内容。
  const expected = meaningfulBlocks(tail);
  if (expected.length === 0) return false;
  let matched = 0;
  for (const block of splitBlocks(content)) {
    if (block.html.trim() === expected[matched]) matched += 1;
    if (matched === expected.length) return true;
  }
  return false;
}

function locateSplitIndex(blocks: ReturnType<typeof splitBlocks>, anchor: string, blockNo?: number): number {
  const hits: number[] = [];
  blocks.forEach((block, index) => {
    const matchesAnchor = block.text.trimStart().startsWith(anchor);
    const matchesNumber = blockNo === undefined || blockNo === index + 1;
    if (matchesAnchor && matchesNumber) hits.push(index);
  });
  if (hits.length !== 1 || hits[0] === 0) {
    throw new ApiError("拆章位置无法唯一确定，请引用新章首段的开头", 400);
  }
  return hits[0];
}

function contentBoundary(content: string, leadingBlocks: ReturnType<typeof splitBlocks>): number {
  let offset = 0;
  for (const block of leadingBlocks) {
    offset = content.indexOf(block.html, offset) + block.html.length;
  }
  return offset;
}

export function stageChapterSplit(
  run: AgentRun,
  input: z.infer<typeof splitChapterSchema>,
  observed: ReadonlyMap<string, Fields | null>,
): AgentChange {
  const source = readSavedChapter(run, input.id, observed);
  const existing =
    input.destination.kind === "existing" ? readSavedChapter(run, input.destination.id, observed) : undefined;
  if (existing && existing.id === source.id) {
    throw new ApiError("拆章需要指定同一作品中的不同章节", 400);
  }
  const volumes = involvedVolumes(source, existing);
  const conflictIds = existing ? [source.id, existing.id] : [source.id];
  if (hasChapterConflict(run, conflictIds, volumes)) {
    throw new ApiError("这些章节已有待审改动，请先处理后再继续", 409);
  }

  const blocks = splitBlocks(source.content);
  const splitAt = locateSplitIndex(blocks, input.anchor, input.block);
  const boundary = contentBoundary(source.content, blocks.slice(0, splitAt));
  const head = source.content.slice(0, boundary);
  const tail = source.content.slice(boundary);
  if (!blocks.slice(0, splitAt).some((block) => block.text.trim().length > 0)) {
    throw new ApiError("拆章后两章都需要有正文", 400);
  }
  if (existing && !containsOrderedTail(existing.content, blocks.slice(splitAt))) {
    throw new ApiError("已有章节未包含完整的待移正文，请核对后再拆章", 409);
  }
  const title = input.destination.kind === "new" ? input.destination.title : (existing as Chapter).title;
  if (!existing) assertChapterTitle(run.novelId, source.volumeId, title);

  const change: AgentChange = {
    id: uid("change"),
    kind: "chapter",
    targetId: source.id,
    title: source.title,
    reason: input.reason,
    before: { ...source },
    after: { content: head },
    state: "pending",
    chapterSplit: {
      title,
      content: tail,
      existing,
      orderBefore: chapterPositions(run.novelId, volumes),
    },
  };
  run.changes.push(change);
  return change;
}

export function applyChapterSplit(run: AgentRun, change: AgentChange): void {
  const split = change.chapterSplit!;
  const source = repo.getChapter(change.targetId!);
  const existing = split.existing ? repo.getChapter(split.existing.id) : undefined;
  const sourceInvalid = source?.novelId !== run.novelId || !sameFields(source, change.before);
  const existingInvalid = Boolean(existing && existing.novelId !== run.novelId) || !sameFields(existing, split.existing);
  if (sourceInvalid || existingInvalid) {
    throw new ApiError("章节在拆章候选生成后发生变化，请重新准备候选", 409);
  }
  const volumes = involvedVolumes(source as Chapter, existing);
  if (!sameFields(chapterPositions(run.novelId, volumes), split.orderBefore)) {
    throw new ApiError("目录在候选生成后发生变化，请重新准备候选", 409);
  }
  if (!existing) {
    assertChapterTitle(run.novelId, source!.volumeId, split.title);
  } else if (existing.volumeId !== source!.volumeId) {
    assertChapterTitle(run.novelId, source!.volumeId, existing.title);
  }

  const destination =
    existing ??
    repo.createChapter(run.novelId, {
      title: split.title,
      volumeId: source!.volumeId,
      content: split.content,
    });
  const siblings = split.orderBefore.filter(
    (entry) => entry.volumeId === source!.volumeId && entry.id !== destination.id,
  );
  const sourceSlot = siblings.findIndex((entry) => entry.id === source!.id);
  siblings.splice(sourceSlot + 1, 0, { id: destination.id, volumeId: source!.volumeId, orderIndex: 0 });
  reindexChapters(run.novelId, siblings);
  if (existing && existing.volumeId !== source!.volumeId) {
    const leaving = split.orderBefore.filter(
      (entry) => entry.volumeId === existing.volumeId && entry.id !== existing.id,
    );
    reindexChapters(run.novelId, leaving);
  }

  const content = String(change.after.content);
  change.saved = { ...repo.updateChapter(source!.id, { content, wordCount: countWords(content) }) };
  change.appliedId = source!.id;
  change.state = "applied";
  split.saved = repo.getChapter(destination.id);
  split.orderAfter = chapterPositions(run.novelId, volumes);
  repo.markArchivesStaleAfter(run.novelId, -1);
}

export function undoChapterSplit(run: AgentRun, change: AgentChange): void {
  const split = change.chapterSplit!;
  const source = repo.getChapter(change.targetId!);
  const destination = split.saved && repo.getChapter(split.saved.id);
  const ownershipBroken = source?.novelId !== run.novelId || destination?.novelId !== run.novelId;
  const contentDrift = !sameFields(source, change.saved) || !sameFields(destination, split.saved);
  const orderDrift = !sameFields(
    chapterPositions(run.novelId, involvedVolumes(source as Chapter, split.existing)),
    split.orderAfter,
  );
  if (ownershipBroken || contentDrift || orderDrift) {
    throw new ApiError("拆章后正文或目录已有修改，不能覆盖撤回", 409);
  }
  if (!split.existing) {
    if (chapterDependencies(destination!.id).length > 0) {
      throw new ApiError("新章已有后续关联资料，请先处理关联后再撤回", 409);
    }
    repo.deleteChapter(destination!.id);
  }
  repo.setChapterPositions(run.novelId, split.orderBefore);
  const originalContent = String(change.before!.content);
  repo.updateChapter(source!.id, { content: originalContent, wordCount: countWords(originalContent) });
  repo.markArchivesStaleAfter(run.novelId, -1);
  change.state = "reverted";
}
