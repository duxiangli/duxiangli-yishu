/**
 * 档案「待确认冲突」带入右侧 AI 助手讨论口径的纯函数构造器。
 *
 * 零 Node / SQL 依赖，可安全进入浏览器包并直接用于离线单元/集成测试。
 */
import { decodeModelSelection, type ModelOverrideSelection } from "@/lib/ai/providers/types";
import type { HandOffDetail } from "@/lib/editor/hand-off";
import type { ArchiveConflict, StoryArchive } from "@/lib/types";

export interface ConflictDiscussionInput {
  archive: Pick<StoryArchive, "id" | "chapterId" | "chapterTitle" | "orderIndex" | "chapterSummary" | "conflicts">;
  chapterNo?: number;
  chapterTitle?: string;
  /** 单条模式传具体冲突项；批量模式传全部待确认冲突列表 */
  conflicts: ArchiveConflict[];
  mode: "single" | "batch";
  /** 单条模式时的序号（仅用于 taskId 区分） */
  conflictIndex?: number;
  /** 面板顶部模型选择器当前值（空串 = 跟随任务分流；profileId 或 profileId::model = 指定覆盖） */
  selectedModelValue?: string | null;
  /** 可选：所选模型的可读展示名（用于提示悬停文案） */
  selectedModelLabel?: string | null;
}

export interface ParsedConflictVoices {
  priorArchiveExcerpt: string | null;
  currentChapterExcerpt: string | null;
  rawDetail: string;
}

/**
 * 尝试从冲突详情文本中拆出「前档/档案口径」与「本章/正文口径」摘录，
 * 同时始终保留完整原文 detail，绝不丢信息。
 */
export function parseConflictVoices(detail: string): ParsedConflictVoices {
  const rawDetail = (detail ?? "").trim();
  if (!rawDetail) {
    return { priorArchiveExcerpt: null, currentChapterExcerpt: null, rawDetail: "" };
  }
  const segments = rawDetail
    .split(/[\n；;]+/)
    .map((part) => part.trim())
    .filter(Boolean);
  const priorParts: string[] = [];
  const chapterParts: string[] = [];

  for (const seg of segments) {
    const isPrior = /(前档|前章|既有档案|原档案|旧档案|档案(?:记|写|称|中|口径)|手动校订)/.test(seg);
    const isCurrent = /(本章|当前章|正文(?:记|写|称|中|口径)|原文)/.test(seg);
    if (isPrior && !isCurrent) {
      priorParts.push(seg);
    } else if (isCurrent && !isPrior) {
      chapterParts.push(seg);
    } else if (isPrior && isCurrent) {
      // 同句对比（如「前档写……，而本章写……」）：拆分为左右两段
      const splitMatch = seg.match(/^(.+?)(?:[,，]\s*(?:而|但|不过|但是|然而)|[；;])\s*(.+)$/);
      if (splitMatch) {
        priorParts.push(splitMatch[1].trim());
        chapterParts.push(splitMatch[2].trim());
      }
    }
  }

  return {
    priorArchiveExcerpt: priorParts.length > 0 ? priorParts.join("；") : null,
    currentChapterExcerpt: chapterParts.length > 0 ? chapterParts.join("；") : null,
    rawDetail,
  };
}

function formatConflictEntryBlock(conflict: ArchiveConflict, ordinal: number): string {
  const topic = conflict.topic?.trim() || `未命名冲突 #${ordinal}`;
  const voices = parseConflictVoices(conflict.detail);
  const lines = [`${ordinal}. 冲突标题：${topic}`];
  if (voices.priorArchiveExcerpt) {
    lines.push(`   - 前档/既有档案口径摘录：${voices.priorArchiveExcerpt}`);
  }
  if (voices.currentChapterExcerpt) {
    lines.push(`   - 本章原文口径摘录：${voices.currentChapterExcerpt}`);
  }
  lines.push(`   - 冲突完整说明：${voices.rawDetail || "（无补充说明）"}`);
  return lines.join("\n");
}

/**
 * 构造「与 AI 讨论口径」交接载荷（支持单条与批量）：
 * - 严格设置 autoSend = false、patchOnly = false，只预填不盲发、严禁直接改写正文；
 * - 挂载只读审计技能 continuity_auditor，引导先核对「前档记忆串号/章节错位 vs 本章正文口径有误」；
 * - 若面板选定了模型（支持 profileId::model），同步透传 modelOverride 给右侧 AI 助手会话。
 */
export function buildConflictDiscussionHandOff(input: ConflictDiscussionInput): HandOffDetail {
  const resolvedNo = input.chapterNo ?? (input.archive.orderIndex || 1);
  const rawTitle = (input.chapterTitle || input.archive.chapterTitle || "").trim();
  const chapterLabel = rawTitle ? `第 ${resolvedNo} 章 · ${rawTitle}` : `第 ${resolvedNo} 章`;
  const items = input.conflicts.filter((item) => item && (item.topic?.trim() || item.detail?.trim()));
  const count = items.length;
  const isSingle = input.mode === "single" && count === 1;
  const firstTopic = items[0]?.topic?.trim() || "未命名冲突";
  const modelOverride: ModelOverrideSelection | null = decodeModelSelection(input.selectedModelValue);

  const summaryExcerpt = (input.archive.chapterSummary ?? "").replace(/\s+/g, " ").trim().slice(0, 260);
  const scenePackLines = [
    "【待确认冲突口径核对上下文】",
    `涉及章节：${chapterLabel}${input.archive.chapterId ? `（chapterId: ${input.archive.chapterId}）` : ""}`,
    `档案编号：${input.archive.id}`,
    summaryExcerpt ? `本章档案摘要参考：${summaryExcerpt}` : "",
    `待确认冲突（共 ${count} 项）：`,
    ...items.map((item, idx) => formatConflictEntryBlock(item, idx + 1)),
    "【讨论纪律】严禁直接改写正文或擅自覆盖记忆档案。请先结合前章/本章原文逐项核对：究竟是「前档记忆串号 / 章节错位 / 滞后摘要」，还是「本章正文口径确实有误」，给出证据与利弊对比，等作者拍板统一口径后再决定修档案还是改正文。",
  ].filter(Boolean);

  const taskId = isSingle
    ? `archive-conflict:${input.archive.id}:${input.conflictIndex ?? 0}`
    : `archive-conflicts:${input.archive.id}`;
  const taskLabel = isSingle
    ? `冲突口径 · ${firstTopic}`
    : `待确认冲突（${count} 项）· 第 ${resolvedNo} 章`;

  const prompt = isSingle
    ? `请帮我核对「${chapterLabel}」的待确认冲突【${firstTopic}】：先比对前章与本章原文，帮我判断这究竟是前档记忆串号/章节错位，还是本章正文口径有误？先和我讨论清楚，等我拍板统一口径后再决定改记忆档案还是改正文（本轮不要直接改稿）。`
    : `请帮我逐条核对「${chapterLabel}」的全部 ${count} 项待确认冲突：先比对前章与本章原文，逐项判断究竟是前档记忆串号/章节错位，还是本章正文口径有误？先和我核对并列出你的判断与取舍建议，等我拍板统一口径后再决定修记忆档案还是改正文（本轮不要直接改稿）。`;

  const modelHintSuffix = modelOverride
    ? `；已同步指定模型：${input.selectedModelLabel || (modelOverride.model ? `${modelOverride.profileId} / ${modelOverride.model}` : modelOverride.profileId)}`
    : "";

  return {
    reference: input.archive.chapterId
      ? { type: "chapter", id: input.archive.chapterId, label: chapterLabel }
      : null,
    taskId,
    taskLabel,
    skillId: "continuity_auditor",
    autoSend: false,
    patchOnly: false,
    modelOverride,
    hint: `已附带${isSingle ? "该条" : `全部 ${count} 条`}冲突的前档与本章口径上下文（仅预填不自动发送${modelHintSuffix}；点 × 可移除）`,
    prompt,
    scenePackText: scenePackLines.join("\n"),
  };
}
