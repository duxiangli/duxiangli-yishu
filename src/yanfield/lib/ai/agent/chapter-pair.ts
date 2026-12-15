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
import type { mergeChaptersSchema, moveChapterBlocksSchema } from "./tools";
import type { AgentChange, AgentRun, ChapterPairAction, Fields } from "./types";

type TransferRequest = z.infer<typeof moveChapterBlocksSchema>;
type PairRequest = ({ kind: "merge" } & z.infer<typeof mergeChaptersSchema>) | ({ kind: "transfer" } & TransferRequest);
type BlockList = ReturnType<typeof splitBlocks>;

function findSingleBlock(blocks: BlockList, anchor: string): number {
  const hits: number[] = [];
  blocks.forEach((block, index) => {
    if (block.text.trimStart().startsWith(anchor)) hits.push(index);
  });
  if (hits.length !== 1) throw new ApiError("段落位置无法唯一确定，请引用段首原文", 400);
  return hits[0];
}

function blockStarts(content: string, blocks: BlockList): number[] {
  const starts: number[] = [];
  let searchFrom = 0;
  for (const block of blocks) {
    const found = content.indexOf(block.html, searchFrom);
    starts.push(found);
    searchFrom = found + block.html.length;
  }
  return starts;
}

function resolveSourceRange(blocks: BlockList, range: TransferRequest["range"]): { first: number; last: number } {
  if (!("edge" in range)) {
    const first = findSingleBlock(blocks, range.from);
    const last = range.through ? findSingleBlock(blocks, range.through) : first;
    if (last < first) throw new ApiError("移动范围的结束段必须在起始段之后", 400);
    return { first, last };
  }
  if (range.count > blocks.length) throw new ApiError("源章节没有这么多段落", 400);
  const first = range.edge === "start" ? 0 : blocks.length - range.count;
  return { first, last: first + range.count - 1 };
}

function insertionPoint(second: Chapter, insert: TransferRequest["insert"]): number {
  if ("edge" in insert) return insert.edge === "start" ? 0 : second.content.length;
  const blocks = splitBlocks(second.content);
  const starts = blockStarts(second.content, blocks);
  const index = findSingleBlock(blocks, insert.anchor) + Number(insert.placement === "after");
  return starts[index] ?? second.content.length;
}

function planTransfer(first: Chapter, second: Chapter, request: TransferRequest) {
  const blocks = splitBlocks(first.content);
  const starts = blockStarts(first.content, blocks);
  const { first: fromIndex, last: throughIndex } = resolveSourceRange(blocks, request.range);
  const start = starts[fromIndex];
  const end = starts[throughIndex + 1] ?? first.content.length;
  const moved = first.content.slice(start, end);
  const at = insertionPoint(second, request.insert);
  return {
    moved,
    remaining: first.content.slice(0, start) + first.content.slice(end),
    nextContent: second.content.slice(0, at) + moved + second.content.slice(at),
  };
}

function buildMergeAction(run: AgentRun, input: Extract<PairRequest, { kind: "merge" }>, first: Chapter, second: Chapter) {
  const orderBefore = chapterPositions(run.novelId, new Set([first.volumeId]));
  const slot = orderBefore.findIndex((entry) => entry.id === first.id);
  if (orderBefore[slot + 1]?.id !== second.id) {
    throw new ApiError("只能合并同一卷中按顺序相邻的两章", 400);
  }
  if (input.title && input.title !== second.title) {
    assertChapterTitle(run.novelId, first.volumeId, input.title, first.id);
  }
  const after: Fields = { content: first.content + second.content };
  if (input.title) after.title = input.title;
  const pair: ChapterPairAction = {
    kind: "merge",
    second,
    moved: second.content,
    blockers: chapterDependencies(second.id),
    firstLinks: chapterDependencies(first.id),
    orderBefore,
  };
  return { pair, after };
}

export function stageChapterPair(
  run: AgentRun,
  input: PairRequest,
  observed: ReadonlyMap<string, Fields | null>,
): AgentChange {
  const first = readSavedChapter(run, input.id, observed);
  const second = readSavedChapter(run, input.secondId, observed);
  if (first.id === second.id) throw new ApiError("请选择两个不同的章节", 400);

  const volumes = new Set<string | null>([first.volumeId, second.volumeId]);
  const conflictVolumes = input.kind === "merge" ? volumes : new Set<string | null>();
  if (hasChapterConflict(run, [first.id, second.id], conflictVolumes)) {
    throw new ApiError("这些章节已有待审改动，请先处理后再继续", 409);
  }

  let pair: ChapterPairAction;
  let after: Fields;
  if (input.kind === "merge") {
    const merge = buildMergeAction(run, input, first, second);
    pair = merge.pair;
    after = merge.after;
  } else {
    const transfer = planTransfer(first, second, input);
    after = { content: transfer.remaining };
    pair = {
      kind: "transfer",
      second,
      moved: transfer.moved,
      nextContent: transfer.nextContent,
      firstLinks: [],
    };
  }

  const change: AgentChange = {
    id: uid("change"),
    kind: "chapter",
    targetId: first.id,
    title: first.title,
    reason: input.reason,
    before: { ...first },
    after,
    state: "pending",
    chapterPair: pair,
  };
  run.changes.push(change);
  return change;
}

function writeChapterContent(id: string, content: string, title?: string): Chapter {
  const patch: Partial<Chapter> = { content, wordCount: countWords(content) };
  if (title !== undefined) patch.title = title;
  return repo.updateChapter(id, patch);
}

function assertPairFresh(run: AgentRun, change: AgentChange, pair: ChapterPairAction, first: Chapter, second: Chapter) {
  const firstStale = first?.novelId !== run.novelId || !sameFields(first, change.before);
  const secondStale = second?.novelId !== run.novelId || !sameFields(second, pair.second);
  if (firstStale || secondStale) {
    throw new ApiError("章节在候选生成后发生变化，请重新准备候选", 409);
  }
}

function applyMerge(run: AgentRun, pair: ChapterPairAction & { kind: "merge" }, first: Chapter, second: Chapter, title?: string) {
  const volumeSet = new Set<string | null>([first.volumeId]);
  if (!sameFields(chapterPositions(run.novelId, volumeSet), pair.orderBefore)) {
    throw new ApiError("目录在候选生成后发生变化，请重新准备候选", 409);
  }
  if (chapterDependencies(second.id).length > 0) {
    throw new ApiError("后章仍有关联资料或会话，请先处理关联后再合并", 409);
  }
  repo.deleteChapter(second.id);
  if (title) assertChapterTitle(run.novelId, first.volumeId, title, first.id);
  reindexChapters(
    run.novelId,
    pair.orderBefore.filter((entry) => entry.id !== second.id),
  );
  pair.orderAfter = chapterPositions(run.novelId, volumeSet);
}

export function applyChapterPair(run: AgentRun, change: AgentChange): void {
  const pair = change.chapterPair!;
  const first = repo.getChapter(change.targetId!);
  const second = repo.getChapter(pair.second.id);
  if (!first || !second) throw new ApiError("章节在候选生成后发生变化，请重新准备候选", 409);
  assertPairFresh(run, change, pair, first, second);
  const title = typeof change.after.title === "string" ? change.after.title : undefined;
  if (pair.kind === "merge") applyMerge(run, pair, first, second, title);
  else pair.saved = writeChapterContent(second.id, pair.nextContent);

  change.saved = { ...writeChapterContent(first.id, String(change.after.content), title) };
  change.appliedId = first.id;
  change.state = "applied";
  repo.markArchivesStaleAfter(run.novelId, -1);
}

function undoMerge(run: AgentRun, pair: ChapterPairAction & { kind: "merge" }, first: Chapter, second: Chapter | undefined): void {
  const orderMoved = second || !sameFields(chapterPositions(run.novelId, new Set([first.volumeId])), pair.orderAfter);
  if (orderMoved) throw new ApiError("章节或目录已有后续修改，不能覆盖撤回", 409);
  assertChapterTitle(run.novelId, first.volumeId, pair.second.title, first.id);
  repo.restoreChapter(pair.second);
  repo.setChapterPositions(run.novelId, pair.orderBefore);
}

export function undoChapterPair(run: AgentRun, change: AgentChange): void {
  const pair = change.chapterPair!;
  const first = repo.getChapter(change.appliedId!);
  const second = repo.getChapter(pair.second.id);
  if (first?.novelId !== run.novelId || pair.second.novelId !== run.novelId || !sameFields(first, change.saved)) {
    throw new ApiError("章节或目录已有后续修改，不能覆盖撤回", 409);
  }
  if (pair.kind === "merge") {
    undoMerge(run, pair, first, second);
  } else {
    if (!sameFields(second, pair.saved)) throw new ApiError("章节或目录已有后续修改，不能覆盖撤回", 409);
    writeChapterContent(pair.second.id, pair.second.content);
  }
  writeChapterContent(first.id, String(change.before!.content), String(change.before!.title));
  repo.markArchivesStaleAfter(run.novelId, -1);
  change.state = "reverted";
}
