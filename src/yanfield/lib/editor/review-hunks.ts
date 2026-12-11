/**
 * AgentReview 段内逐处（改动点级）审阅与原地微调纯逻辑模块：
 * - 将 diffInline 产出的逐字片段归并为独立改动点（InlineHunk：替换 / 删除 / 新增）；
 * - 支持按单个改动点独立开关（采纳 AI 修改 ↔ 保留原文）并精准拼接最终段落；
 * - 支持基于当前生效文本进行原地微调（customText），并在整段「还原」或「重置为 AI 建议」时完整复位；
 * - 零服务端与 DOM 依赖，供前端 AgentReview 与单元测试直接共用。
 */
import { diffInline, type InlineDiff } from "@/lib/diff/blocks";

export type InlineHunkKind = "replace" | "delete" | "insert";

export interface InlineHunk {
  id: string;
  index: number;
  beforeText: string;
  afterText: string;
  kind: InlineHunkKind;
}

export type InlineHunkToken =
  | { type: "same"; text: string }
  | { type: "hunk"; hunk: InlineHunk };

export interface ReviewUnitLike {
  id: string;
  type: "added" | "removed" | "changed";
  beforeText?: string;
  afterText?: string;
  inline?: InlineDiff[];
  ids: string[];
}

export interface UnitReviewDraft {
  /**
   * 整段显式决议：
   * - true: 整段确认保留（无 customText 时为一键全采纳 AI；有 customText 时保留微调稿）
   * - false: 整段还原原文（清空逐处开关与微调）
   * - undefined: 处于展开审阅态，可按逐处开关或微调稿精细生效
   */
  decision?: boolean;
  /** 段内各改动点开关：key = hunk.id，true = 采纳 AI 修改，false = 保留原文 */
  hunkChoices?: Record<string, boolean>;
  /** 作者原地微调后的自定义正文（优先级高于自动 diff 拼接） */
  customText?: string;
}

export interface ResolvedUnitOutcome {
  /** 该单元是否已有审阅状态（显式保留/还原、切换过改动点、或已原地微调） */
  reviewed: boolean;
  /** 确认审阅结果时是否需要写入变动（最终生效文本不同于原文，或为保留的删段/新增） */
  willApply: boolean;
  /** 当前最终生效文本（用于渲染预览、进入微调初始值、锁金句校验与最终落盘） */
  effectiveText: string;
  /** 是否处于「仅采纳了部分改动点」状态（非微调、非全采纳、非全退回） */
  isPartial: boolean;
  /** 是否处于「已微调」状态 */
  isCustomized: boolean;
  /** 段内总改动点数（仅 changed 单元 > 0） */
  totalHunks: number;
  /** 当前处于采纳状态的改动点数 */
  acceptedHunks: number;
  /** 是否需要通过 blockOverrides 传自定义文本给服务端（部分保留或原地微调导致文本异于 AI 原稿） */
  needsOverride: boolean;
}

/**
 * 将 InlineDiff[] 归并为「保持原序的同文 + 独立改动点」token 序列。
 * 相邻的 del/add 片段（中间没有 same 隔开）归并为一个 replace 改动点。
 */
export function buildInlineHunkTokens(inline: readonly InlineDiff[]): {
  tokens: InlineHunkToken[];
  hunks: InlineHunk[];
} {
  const tokens: InlineHunkToken[] = [];
  const hunks: InlineHunk[] = [];
  let cursor = 0;

  while (cursor < inline.length) {
    const seg = inline[cursor];
    if (seg.type === "same") {
      if (seg.text) tokens.push({ type: "same", text: seg.text });
      cursor += 1;
      continue;
    }
    let beforeText = "";
    let afterText = "";
    while (cursor < inline.length && inline[cursor].type !== "same") {
      if (inline[cursor].type === "del") beforeText += inline[cursor].text;
      else if (inline[cursor].type === "add") afterText += inline[cursor].text;
      cursor += 1;
    }
    if (!beforeText && !afterText) continue;
    const index = hunks.length;
    const kind: InlineHunkKind =
      beforeText && afterText ? "replace" : beforeText ? "delete" : "insert";
    const hunk: InlineHunk = {
      id: `h${index}`,
      index,
      beforeText,
      afterText,
      kind,
    };
    hunks.push(hunk);
    tokens.push({ type: "hunk", hunk });
  }

  return { tokens, hunks };
}

/** 去除 splitBlocks 附带的块间前导/尾部换行（保留段落内部换行），避免微调输入框出现幽灵空行。 */
function stripEdgeNewlines(text: string): string {
  return text.replace(/^[\r\n]+|[\r\n]+$/g, "");
}

/** 获取审阅单元的改动点拆解（仅文字修订 changed 单元产出 hunks）。 */
export function getUnitInlineHunks(unit: Pick<ReviewUnitLike, "type" | "beforeText" | "afterText" | "inline">): {
  tokens: InlineHunkToken[];
  hunks: InlineHunk[];
} {
  if (unit.type !== "changed") return { tokens: [], hunks: [] };
  const rawBefore = unit.beforeText ?? "";
  const rawAfter = unit.afterText ?? "";
  const cleanBefore = stripEdgeNewlines(rawBefore);
  const cleanAfter = stripEdgeNewlines(rawAfter);
  const inline =
    unit.inline && rawBefore === cleanBefore && rawAfter === cleanAfter
      ? unit.inline
      : diffInline(cleanBefore, cleanAfter);
  return buildInlineHunkTokens(inline);
}

/** 判断指定改动点在当前草稿下是否处于「采纳 AI 修改」状态（未显式设为 false 即视为采纳）。 */
export function isHunkAccepted(hunkId: string, draft?: UnitReviewDraft): boolean {
  if (draft?.decision === false) return false;
  return draft?.hunkChoices?.[hunkId] !== false;
}

/** 按各改动点开关精准拼接最终段落文本。 */
export function composeHunkText(
  tokens: readonly InlineHunkToken[],
  hunkChoices?: Readonly<Record<string, boolean>>,
): string {
  let out = "";
  for (const token of tokens) {
    if (token.type === "same") {
      out += token.text;
    } else {
      const keepAi = hunkChoices?.[token.hunk.id] !== false;
      out += keepAi ? token.hunk.afterText : token.hunk.beforeText;
    }
  }
  return out;
}

/** 切换单个改动点的采纳状态（采纳 AI ↔ 保留原文），并自动清除冲突的整段锁定/微调。 */
export function toggleUnitHunk(
  unit: ReviewUnitLike,
  draft: UnitReviewDraft | undefined,
  hunkId: string,
): UnitReviewDraft {
  const { hunks } = getUnitInlineHunks(unit);
  if (!hunks.some((h) => h.id === hunkId)) return draft ?? {};
  const nextChoices: Record<string, boolean> = {};
  for (const h of hunks) {
    nextChoices[h.id] = isHunkAccepted(h.id, draft);
  }
  nextChoices[hunkId] = !nextChoices[hunkId];
  return {
    hunkChoices: nextChoices,
  };
}

/** 保存作者原地微调文本（优先级最高）。 */
export function applyUnitCustomText(
  draft: UnitReviewDraft | undefined,
  customText: string,
): UnitReviewDraft {
  return {
    ...(draft?.hunkChoices ? { hunkChoices: { ...draft.hunkChoices } } : {}),
    customText,
  };
}

/** 重置为 AI 自动建议（清除原地微调与整段锁定，回到默认 diff 态）。 */
export function resetUnitToAiSuggestion(): UnitReviewDraft {
  return {};
}

/**
 * 整段确认/保留：
 * - 若已有原地微调（customText）或段内逐处开关（hunkChoices），锁定并保留作者当前的生效选择并收起卡片，
 *   严禁清空局部退回或重置为全采纳；
 * - 仅当尚无局部开关/微调（或此前为已还原态）时执行全采纳。
 */
export function acceptWholeUnit(draft?: UnitReviewDraft): UnitReviewDraft {
  if (draft?.decision !== false && draft?.customText !== undefined) {
    return {
      decision: true,
      ...(draft.hunkChoices ? { hunkChoices: { ...draft.hunkChoices } } : {}),
      customText: draft.customText,
    };
  }
  if (draft?.decision !== false && draft?.hunkChoices && Object.keys(draft.hunkChoices).length > 0) {
    return {
      decision: true,
      hunkChoices: { ...draft.hunkChoices },
    };
  }
  return { decision: true };
}

/** 整段一键「还原」：彻底清空逐处开关与手动微调，完全恢复原文。 */
export function revertWholeUnit(): UnitReviewDraft {
  return { decision: false };
}

/** 综合计算单条审阅单元的当前状态与最终生效文本。 */
export function resolveUnitReview(
  unit: ReviewUnitLike,
  draft?: UnitReviewDraft,
): ResolvedUnitOutcome {
  const beforeText = stripEdgeNewlines(unit.beforeText ?? "");
  const afterText = stripEdgeNewlines(unit.afterText ?? "");
  const { tokens, hunks } = getUnitInlineHunks(unit);
  const totalHunks = hunks.length;
  const hasHunkChoices = Boolean(draft?.hunkChoices && Object.keys(draft.hunkChoices).length > 0);
  const isCustomized = draft?.customText !== undefined && draft?.decision !== false;

  if (draft?.decision === false) {
    return {
      reviewed: true,
      willApply: false,
      effectiveText: beforeText,
      isPartial: false,
      isCustomized: false,
      totalHunks,
      acceptedHunks: 0,
      needsOverride: false,
    };
  }

  if (isCustomized) {
    const custom = draft!.customText!;
    const differsFromBefore = unit.type === "added" ? custom.length > 0 : custom !== beforeText;
    const differsFromAfter = custom !== afterText;
    return {
      reviewed: true,
      willApply: differsFromBefore,
      effectiveText: custom,
      isPartial: false,
      isCustomized: true,
      totalHunks,
      acceptedHunks: totalHunks,
      needsOverride: differsFromBefore && differsFromAfter,
    };
  }

  if (unit.type === "changed" && totalHunks > 0) {
    const acceptedHunks = hunks.filter((h) => isHunkAccepted(h.id, draft)).length;
    const composed = hasHunkChoices ? composeHunkText(tokens, draft?.hunkChoices) : afterText;
    const reviewed = draft?.decision === true || hasHunkChoices;
    const isPartial = hasHunkChoices && acceptedHunks > 0 && acceptedHunks < totalHunks;
    const willApply = hasHunkChoices ? composed !== beforeText : draft?.decision === true;
    const needsOverride = willApply && composed !== afterText;
    return {
      reviewed,
      willApply,
      effectiveText: composed,
      isPartial,
      isCustomized: false,
      totalHunks,
      acceptedHunks,
      needsOverride,
    };
  }

  // added / removed / 0-hunk fallback
  const reviewed = draft?.decision === true;
  const effectiveText = unit.type === "removed" ? "" : afterText;
  return {
    reviewed,
    willApply: reviewed,
    effectiveText,
    isPartial: false,
    isCustomized: false,
    totalHunks,
    acceptedHunks: totalHunks,
    needsOverride: false,
  };
}

/**
 * 将审阅界面所有单元的草稿态汇编为服务端 `/apply` 所需的 `blocks` 与 `blockOverrides`。
 * - mode === "all"：所有未显式还原的单元全部采纳（若某单元已有微调或逐处开关，仍尊重其生效文本！）
 * - mode === "reviewed"：仅提交 `willApply === true` 的单元
 */
export function buildReviewCommitPayload(
  units: readonly ReviewUnitLike[],
  draftsByUnitId: Readonly<Record<string, UnitReviewDraft | undefined>>,
  mode: "all" | "reviewed",
): { blocks: string[]; blockOverrides: Record<string, string> } {
  const blocks: string[] = [];
  const blockOverrides: Record<string, string> = {};

  for (const unit of units) {
    const draft = draftsByUnitId[unit.id];
    const outcome = resolveUnitReview(unit, draft);
    const shouldInclude =
      mode === "all"
        ? draft?.decision !== false && (outcome.reviewed ? outcome.willApply : true)
        : outcome.willApply;
    if (!shouldInclude) continue;

    if (outcome.needsOverride && unit.ids.length > 0) {
      // 多块合并的新增单元（new-content）发生原地微调时，以首块承载完整微调正文，避免重复拼接后续旧块
      const primaryId = unit.ids[0];
      blocks.push(primaryId);
      blockOverrides[primaryId] = outcome.effectiveText;
    } else {
      blocks.push(...unit.ids);
    }
  }

  return { blocks, blockOverrides };
}
