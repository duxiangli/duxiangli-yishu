/**
 * AgentReview 触屏批改抽屉的意图 → review-markup.ts 协议桥（纯逻辑，零 DOM 依赖）。
 *
 * 手机上划词会撞上 iOS / Android 系统自带的「拷贝 / 全选」黑条，所以触屏不依赖选区：
 * 改用「目标短句定位」把意图翻译成与桌面端完全相同的 MarkupOp / ManualBlockDraft，
 * 最终仍然只经由 buildUnifiedReviewCommit 落盘，两条路径产出同一份载荷。
 */
import {
  addMarkupOp,
  removeMarkupOp,
  stripBlockEdgeNewlines,
  type ManualReviewState,
  type MarkupOp,
} from "./review-markup";

export interface TouchBlockLike {
  id: string;
  text: string;
}

export type TouchInsertSide = "before" | "after" | "start" | "end";

export type TouchIntent =
  /** 指定目标短句替换成新文本。 */
  | { kind: "replace"; blockIndex: number; target: string; replacement: string }
  /** 段首 / 段尾插入，或在指定短句的前 / 后插入。 */
  | { kind: "insert"; blockIndex: number; text: string; anchor?: string; side: TouchInsertSide }
  /** 整段微调：改完自动生成行内红蓝 diff 预览。 */
  | { kind: "retone"; blockIndex: number; text: string }
  | { kind: "delete-block"; blockIndex: number }
  /** 已删段一键还原。 */
  | { kind: "restore-block"; blockIndex: number }
  | { kind: "add-after"; blockIndex: number; text: string }
  | { kind: "remove-insert"; blockIndex: number; index: number }
  /** 单步撤销某条区间批改（触屏防误触确认气泡触发）。 */
  | { kind: "undo-op"; blockIndex: number; opId: string }
  /** 清空该段的全部手动批改（保留段后新增段落）。 */
  | { kind: "reset-block"; blockIndex: number };

export interface TouchApplyResult {
  ok: boolean;
  state: ManualReviewState;
  /** 失败原因（中文原文，界面经 tr() 展示）。 */
  reason?: string;
  /** 本次新增的区间批改 id，供界面定位高亮。 */
  opId?: string;
}

const OVERLAP_REASON = "选区与已有批改重叠，请先撤销重叠批改或改用整段微调";
const FROZEN_REASON = "此段已整段微调或标记删除，请先还原";
const NOT_FOUND_REASON = "未找到目标短句，请检查是否与原文一致";
const AMBIGUOUS_REASON = "目标短句在段内出现多次，请改用更长的片段定位";

function fail(state: ManualReviewState, reason: string): TouchApplyResult {
  return { ok: false, state, reason };
}

function done(state: ManualReviewState, opId?: string): TouchApplyResult {
  return opId ? { ok: true, state, opId } : { ok: true, state };
}

/** 定位短句：找不到或出现多次都拒绝，避免改到作者没看的那一处。 */
function locate(original: string, anchor: string): { ok: true; index: number } | { ok: false; reason: string } {
  if (!anchor) return { ok: false, reason: NOT_FOUND_REASON };
  const index = original.indexOf(anchor);
  if (index < 0) return { ok: false, reason: NOT_FOUND_REASON };
  if (original.indexOf(anchor, index + 1) >= 0) return { ok: false, reason: AMBIGUOUS_REASON };
  return { ok: true, index };
}

export function applyTouchIntent(
  state: ManualReviewState,
  intent: TouchIntent,
  blocks: readonly TouchBlockLike[],
  nextId: () => string,
): TouchApplyResult {
  const block = blocks[intent.blockIndex];
  if (!block) return fail(state, "段落不存在");
  const original = stripBlockEdgeNewlines(block.text);
  const draft = state.blocks[intent.blockIndex];
  const nextBlocks = { ...state.blocks };
  const nextInsert = { ...state.insertBlocksAfter };

  switch (intent.kind) {
    case "replace": {
      if (draft?.deleteBlock || draft?.customText !== undefined) return fail(state, FROZEN_REASON);
      if (!intent.target) return fail(state, "请填写要替换的目标短句");
      if (intent.target === intent.replacement) return fail(state, "替换内容与原文相同");
      const found = locate(original, intent.target);
      if (!found.ok) return fail(state, found.reason);
      const op: MarkupOp = {
        id: nextId(),
        type: "replace",
        start: found.index,
        end: found.index + intent.target.length,
        text: intent.replacement,
      };
      const res = addMarkupOp(draft?.ops ?? [], op, original.length);
      if (!res.ok) return fail(state, res.reason ?? OVERLAP_REASON);
      nextBlocks[intent.blockIndex] = { ops: res.ops };
      return done({ blocks: nextBlocks, insertBlocksAfter: nextInsert }, op.id);
    }

    case "insert": {
      if (draft?.deleteBlock || draft?.customText !== undefined) return fail(state, FROZEN_REASON);
      if (!intent.text) return fail(state, "插入内容不能为空");
      let offset: number;
      if (intent.side === "start") offset = 0;
      else if (intent.side === "end") offset = original.length;
      else {
        if (!intent.anchor) return fail(state, "请填写定位短句，或改用段首 / 段尾插入");
        const found = locate(original, intent.anchor);
        if (!found.ok) return fail(state, found.reason);
        offset = intent.side === "before" ? found.index : found.index + (intent.anchor ?? "").length;
      }
      const op: MarkupOp = { id: nextId(), type: "insert", offset, text: intent.text };
      const res = addMarkupOp(draft?.ops ?? [], op, original.length);
      if (!res.ok) return fail(state, res.reason ?? OVERLAP_REASON);
      nextBlocks[intent.blockIndex] = { ops: res.ops };
      return done({ blocks: nextBlocks, insertBlocksAfter: nextInsert }, op.id);
    }

    case "retone": {
      const text = stripBlockEdgeNewlines(intent.text);
      if (text === original) delete nextBlocks[intent.blockIndex];
      else nextBlocks[intent.blockIndex] = { customText: text };
      return done({ blocks: nextBlocks, insertBlocksAfter: nextInsert });
    }

    case "delete-block":
      nextBlocks[intent.blockIndex] = { deleteBlock: true };
      return done({ blocks: nextBlocks, insertBlocksAfter: nextInsert });

    case "restore-block":
      if (!draft?.deleteBlock) return fail(state, "此段未标记删除");
      delete nextBlocks[intent.blockIndex];
      return done({ blocks: nextBlocks, insertBlocksAfter: nextInsert });

    case "add-after": {
      const text = stripBlockEdgeNewlines(intent.text);
      if (!text.trim()) return fail(state, "新增段落内容不能为空");
      nextInsert[intent.blockIndex] = [...(state.insertBlocksAfter[intent.blockIndex] ?? []), text];
      return done({ blocks: nextBlocks, insertBlocksAfter: nextInsert });
    }

    case "remove-insert": {
      const list = [...(state.insertBlocksAfter[intent.blockIndex] ?? [])];
      if (intent.index < 0 || intent.index >= list.length) return fail(state, "该新增段落已撤销");
      list.splice(intent.index, 1);
      if (list.length) nextInsert[intent.blockIndex] = list;
      else delete nextInsert[intent.blockIndex];
      return done({ blocks: nextBlocks, insertBlocksAfter: nextInsert });
    }

    case "undo-op": {
      const ops = draft?.ops ?? [];
      if (!ops.some((op) => op.id === intent.opId)) return fail(state, "该批改已撤销");
      const remaining = removeMarkupOp(ops, intent.opId);
      if (remaining.length) nextBlocks[intent.blockIndex] = { ops: remaining };
      else delete nextBlocks[intent.blockIndex];
      return done({ blocks: nextBlocks, insertBlocksAfter: nextInsert });
    }

    case "reset-block":
      delete nextBlocks[intent.blockIndex];
      return done({ blocks: nextBlocks, insertBlocksAfter: nextInsert });

    default:
      return fail(state, "未知的批改操作");
  }
}
