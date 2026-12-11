/**
 * AgentReview 未改动上下文段落的可视化批改纯逻辑模块（零服务端与 DOM 依赖）：
 * - 支持对任意未改动段落（按 blockIndex）记录互不重叠的区间批改：
 *   1. delete: { id, type: "delete", start, end }
 *   2. replace: { id, type: "replace", start, end, text }
 *   3. insert: { id, type: "insert", offset, text }
 * - 支持块级操作：整段自定义改写 customText、整段标记删除 deleteBlock、段后新增段落 insertBlocksAfter；
 * - 提供 addMarkupOp / removeMarkupOp / renderMarkupSegments / composeMarkupText / buildUnifiedReviewCommit，
 *   与 review-hunks.ts 共用落盘管线，未确认落盘前不污染原章。
 */
import {
  buildReviewCommitPayload,
  type ReviewUnitLike,
  type UnitReviewDraft,
} from "./review-hunks";

export type MarkupOp =
  | { id: string; type: "delete"; start: number; end: number }
  | { id: string; type: "replace"; start: number; end: number; text: string }
  | { id: string; type: "insert"; offset: number; text: string };

export type MarkupSegment =
  | { type: "plain"; text: string; start: number; end: number }
  | { type: "deleted"; text: string; opId: string; start: number; end: number }
  | { type: "inserted"; text: string; opId: string; offset: number };

export interface ManualBlockDraft {
  ops?: MarkupOp[];
  customText?: string;
  deleteBlock?: boolean;
}

export interface ManualReviewState {
  /** key = blockIndex（splitBlocks(beforeHtml) 中的 0 基下标） */
  blocks: Record<number, ManualBlockDraft>;
  /** key = blockIndex（在该块之后新增的段落纯文本数组） */
  insertBlocksAfter: Record<number, string[]>;
}

export function createEmptyManualReviewState(): ManualReviewState {
  return { blocks: {}, insertBlocksAfter: {} };
}

/** 去除 splitBlocks 附带的块间前导/尾部换行（保留段落内部换行）。 */
export function stripBlockEdgeNewlines(text: string): string {
  return text.replace(/^[\r\n]+|[\r\n]+$/g, "");
}

function opPosition(op: MarkupOp): number {
  return op.type === "insert" ? op.offset : op.start;
}

function sortMarkupOps(ops: readonly MarkupOp[]): MarkupOp[] {
  return [...ops].sort((a, b) => {
    const posDiff = opPosition(a) - opPosition(b);
    if (posDiff !== 0) return posDiff;
    // 同一起点时：insert 排在 ranged op 之前（代表「前插入」）；
    // 若 insert 位于前一个 ranged op 的 end，则前一个 ranged op 的 start < end，自然排在 insert 之前（代表「后插入」）。
    const typeRank = (op: MarkupOp) => (op.type === "insert" ? 0 : 1);
    return typeRank(a) - typeRank(b);
  });
}

function opsConflict(a: MarkupOp, b: MarkupOp): boolean {
  if (a.type === "insert" && b.type === "insert") return false;
  if (a.type === "insert" && b.type !== "insert") {
    return b.start < a.offset && a.offset < b.end;
  }
  if (a.type !== "insert" && b.type === "insert") {
    return a.start < b.offset && b.offset < a.end;
  }
  // 两个区间批改（delete / replace）：半开区间 [start, end) 重叠即冲突
  const rA = a as Extract<MarkupOp, { start: number }>;
  const rB = b as Extract<MarkupOp, { start: number }>;
  return rA.start < rB.end && rB.start < rA.end;
}

export interface AddMarkupOpResult {
  ok: boolean;
  ops: MarkupOp[];
  reason?: string;
}

/**
 * 添加一条区间批改操作：自动校验边界并与已有 ops 做冲突检测，
 * 若重叠则返回 ok: false 与原因，不产生错位切片。
 */
export function addMarkupOp(
  ops: readonly MarkupOp[],
  newOp: MarkupOp,
  originalLength?: number,
): AddMarkupOpResult {
  if (newOp.type === "insert") {
    if (!Number.isInteger(newOp.offset) || newOp.offset < 0) {
      return { ok: false, ops: [...ops], reason: "插入位置无效" };
    }
    if (originalLength !== undefined && newOp.offset > originalLength) {
      return { ok: false, ops: [...ops], reason: "插入位置超出段落长度" };
    }
    if (!newOp.text) {
      return { ok: false, ops: [...ops], reason: "插入内容不能为空" };
    }
  } else {
    if (!Number.isInteger(newOp.start) || !Number.isInteger(newOp.end) || newOp.start < 0 || newOp.end <= newOp.start) {
      return { ok: false, ops: [...ops], reason: "批改选区无效" };
    }
    if (originalLength !== undefined && newOp.end > originalLength) {
      return { ok: false, ops: [...ops], reason: "批改选区超出段落长度" };
    }
  }

  for (const existing of ops) {
    if (existing.id === newOp.id) {
      return { ok: false, ops: [...ops], reason: "批改编号重复" };
    }
    if (opsConflict(existing, newOp)) {
      return {
        ok: false,
        ops: [...ops],
        reason: "选区与已有批改重叠，请先撤销重叠批改或改用整段微调",
      };
    }
  }

  return {
    ok: true,
    ops: sortMarkupOps([...ops, newOp]),
  };
}

/** 单点撤销指定 opId 的区间批改，其余批改的原始偏移量保持不变。 */
export function removeMarkupOp(ops: readonly MarkupOp[], opId: string): MarkupOp[] {
  return ops.filter((op) => op.id !== opId);
}

/**
 * 将原文与一组互不重叠的 MarkupOp 拆解为顺序片段（plain / deleted / inserted），
 * 保留 opId 供点击撤销，并保留 plain 片段的原始字符偏移供继续划词批改。
 */
export function renderMarkupSegments(
  originalText: string,
  ops: readonly MarkupOp[],
): MarkupSegment[] {
  if (!ops.length) {
    return originalText
      ? [{ type: "plain", text: originalText, start: 0, end: originalText.length }]
      : [];
  }

  const sorted = sortMarkupOps(ops);
  const segments: MarkupSegment[] = [];
  let cursor = 0;

  for (const op of sorted) {
    if (op.type === "insert") {
      const clamped = Math.max(cursor, Math.min(originalText.length, op.offset));
      if (clamped > cursor) {
        segments.push({
          type: "plain",
          text: originalText.slice(cursor, clamped),
          start: cursor,
          end: clamped,
        });
      }
      if (op.text) {
        segments.push({
          type: "inserted",
          text: op.text,
          opId: op.id,
          offset: clamped,
        });
      }
      cursor = clamped;
      continue;
    }

    const start = Math.max(cursor, Math.min(originalText.length, op.start));
    const end = Math.max(start, Math.min(originalText.length, op.end));
    if (start > cursor) {
      segments.push({
        type: "plain",
        text: originalText.slice(cursor, start),
        start: cursor,
        end: start,
      });
    }
    if (end > start) {
      segments.push({
        type: "deleted",
        text: originalText.slice(start, end),
        opId: op.id,
        start,
        end,
      });
    }
    if (op.type === "replace" && op.text) {
      segments.push({
        type: "inserted",
        text: op.text,
        opId: op.id,
        offset: end,
      });
    }
    cursor = end;
  }

  if (cursor < originalText.length) {
    segments.push({
      type: "plain",
      text: originalText.slice(cursor),
      start: cursor,
      end: originalText.length,
    });
  }

  return segments;
}

/** 按 ops 精确合成最终写回文本（与 renderMarkupSegments 严格一致）。 */
export function composeMarkupText(
  originalText: string,
  ops: readonly MarkupOp[],
): string {
  const segments = renderMarkupSegments(originalText, ops);
  let out = "";
  for (const seg of segments) {
    if (seg.type !== "deleted") out += seg.text;
  }
  return out;
}

export interface ResolvedManualBlock {
  modified: boolean;
  deleteBlock: boolean;
  mode: "none" | "deleteBlock" | "customText" | "markup";
  effectiveText: string;
  opCount: number;
}

/** 计算单个未改动上下文块的当前手动批改状态与最终生效文本。 */
export function resolveManualBlock(
  rawOriginalText: string,
  draft?: ManualBlockDraft,
): ResolvedManualBlock {
  const original = stripBlockEdgeNewlines(rawOriginalText);
  if (!draft) {
    return { modified: false, deleteBlock: false, mode: "none", effectiveText: original, opCount: 0 };
  }
  if (draft.deleteBlock) {
    return { modified: true, deleteBlock: true, mode: "deleteBlock", effectiveText: "", opCount: 1 };
  }
  if (draft.customText !== undefined) {
    const modified = draft.customText !== original;
    return {
      modified,
      deleteBlock: false,
      mode: modified ? "customText" : "none",
      effectiveText: draft.customText,
      opCount: modified ? 1 : 0,
    };
  }
  const ops = draft.ops ?? [];
  if (ops.length > 0) {
    const composed = composeMarkupText(original, ops);
    const modified = composed !== original;
    return {
      modified,
      deleteBlock: false,
      mode: modified ? "markup" : "none",
      effectiveText: composed,
      opCount: modified ? ops.length : 0,
    };
  }
  return { modified: false, deleteBlock: false, mode: "none", effectiveText: original, opCount: 0 };
}

export interface ManualEditStats {
  /** 存在有效批改的未改动段落数 */
  editedBlockCount: number;
  /** 新增的段落总数 */
  insertedParagraphCount: number;
  /** 顶部审阅栏展示的手动批改总处数（每条区间批改/整段微调/整段删 + 每个新增段计 1 处） */
  totalMarks: number;
  /** 所有有手动批改或段后加段的 blockIndex（按升序排列） */
  touchedBlockIndices: number[];
}

export function summarizeManualEdits(
  beforeBlocks: readonly { id: string; text: string }[],
  state: ManualReviewState,
  aiBlockIds?: ReadonlySet<string>,
): ManualEditStats {
  let editedBlockCount = 0;
  let insertedParagraphCount = 0;
  let totalMarks = 0;
  const touched = new Set<number>();

  for (let i = 0; i < beforeBlocks.length; i += 1) {
    const block = beforeBlocks[i];
    if (aiBlockIds?.has(block.id)) continue;
    const resolved = resolveManualBlock(block.text, state.blocks[i]);
    if (resolved.modified) {
      editedBlockCount += 1;
      totalMarks += Math.max(1, resolved.opCount);
      touched.add(i);
    }
    const inserted = (state.insertBlocksAfter[i] ?? []).filter((p) => p.trim().length > 0);
    if (inserted.length > 0) {
      insertedParagraphCount += inserted.length;
      totalMarks += inserted.length;
      touched.add(i);
    }
  }

  return {
    editedBlockCount,
    insertedParagraphCount,
    totalMarks,
    touchedBlockIndices: [...touched].sort((a, b) => a - b),
  };
}

export interface UnifiedReviewCommitInput {
  beforeBlocks: readonly { id: string; text: string }[];
  units: readonly ReviewUnitLike[];
  unitDrafts: Readonly<Record<string, UnitReviewDraft | undefined>>;
  manualState: ManualReviewState;
  mode: "reviewed" | "all";
}

export interface UnifiedReviewCommitPayload {
  blocks: string[];
  blockOverrides: Record<string, string>;
  /** key = beforeBlock.id；value = 覆盖纯文本，null 表示删除整段 */
  manualBlockOverrides: Record<string, string | null>;
  /** key = beforeBlock.id；value = 在该块后插入的段落纯文本数组 */
  manualInsertAfter: Record<string, string[]>;
  hasAnyChanges: boolean;
}

/**
 * 将 AI 审阅单元结果与未改动段的手动批改统一汇总为单次原子落盘载荷。
 */
export function buildUnifiedReviewCommit(
  input: UnifiedReviewCommitInput,
): UnifiedReviewCommitPayload {
  const { blocks, blockOverrides } = buildReviewCommitPayload(
    input.units,
    input.unitDrafts,
    input.mode,
  );
  const aiBlockIds = new Set(
    input.units.filter((u) => u.type !== "added").map((u) => u.id),
  );

  const manualBlockOverrides: Record<string, string | null> = {};
  const manualInsertAfter: Record<string, string[]> = {};

  for (let i = 0; i < input.beforeBlocks.length; i += 1) {
    const block = input.beforeBlocks[i];
    if (!aiBlockIds.has(block.id)) {
      const resolved = resolveManualBlock(block.text, input.manualState.blocks[i]);
      if (resolved.modified) {
        manualBlockOverrides[block.id] = resolved.deleteBlock ? null : resolved.effectiveText;
      }
    }
    const inserted = (input.manualState.insertBlocksAfter[i] ?? [])
      .map((p) => stripBlockEdgeNewlines(p))
      .filter((p) => p.trim().length > 0);
    if (inserted.length > 0) {
      manualInsertAfter[block.id] = inserted;
    }
  }

  const hasAnyChanges =
    blocks.length > 0 ||
    Object.keys(manualBlockOverrides).length > 0 ||
    Object.keys(manualInsertAfter).length > 0;

  return {
    blocks,
    blockOverrides,
    manualBlockOverrides,
    manualInsertAfter,
    hasAnyChanges,
  };
}
