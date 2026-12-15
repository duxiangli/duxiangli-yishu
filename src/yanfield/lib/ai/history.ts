/**
 * 对话历史的预算裁剪（不做语义摘要）。
 *
 * 右侧 AI 只携带最近若干条消息；单条消息很长时，即使条数不多也可能撑爆上下文。
 * 这里按「条数上限 + 总字符上限」从最新往前保留：
 * - 条数超限：丢掉最早的；
 * - 字符超限：继续从最早丢弃，直到总字符回到预算内（至少留下最新 1 条，过长则中间省略）。
 */

export interface ChatHistoryEntry {
  role: string;
  content: string;
}

/** 最多保留 10 条（与历史行为一致）。 */
export const DEFAULT_HISTORY_MESSAGES = 10;

/** 历史消息总字符上限（约 12k tokens）；超过就从最早的消息开始丢。 */
export const DEFAULT_HISTORY_CHARS = 24000;

const LIMIT_CAP = { messages: 30, chars: 200000 } as const;
const MESSAGE_SPAN = { floor: 10, ceiling: 40, budgetPerMessage: 4000 } as const;
const CHAR_SPAN = { floor: 24000, ceiling: 240000, multiplier: 2 } as const;
const GAP_MARKER = "\n[中间内容因预算省略]\n";

export interface HistoryLimits {
  maxMessages: number;
  maxChars: number;
}

/** 按上下文预算换算聊天历史的上限：预算越大带越多；0（不限）给一个宽松但有限的上限。 */
export function historyLimitsFor(contextBudget: number): HistoryLimits {
  if (!(contextBudget > 0)) return { maxMessages: LIMIT_CAP.messages, maxChars: LIMIT_CAP.chars };
  const estimatedMessages = Math.round(contextBudget / MESSAGE_SPAN.budgetPerMessage);
  const maxMessages = Math.min(MESSAGE_SPAN.ceiling, Math.max(MESSAGE_SPAN.floor, estimatedMessages));
  const maxChars = Math.min(CHAR_SPAN.ceiling, Math.max(CHAR_SPAN.floor, contextBudget * CHAR_SPAN.multiplier));
  return { maxMessages, maxChars };
}

export interface TrimmedHistory<T extends ChatHistoryEntry> {
  kept: T[];
  /** 是否有消息被丢掉（调用方据此在 system prompt 里加提示）。 */
  trimmed: boolean;
  /** 被丢掉的消息条数。 */
  dropped: number;
  /** 保留下来的总字符数。 */
  chars: number;
}

export interface HistoryTrimOptions {
  maxMessages?: number;
  maxChars?: number;
}

function positiveCeiling(value: number): number {
  return Math.max(1, Math.floor(value));
}

function shortenMiddle(text: string, budget: number): string {
  if (text.length <= budget) return text;
  if (budget < GAP_MARKER.length) return text.slice(-Math.max(0, budget));
  const payload = budget - GAP_MARKER.length;
  const lead = Math.floor(payload / 3);
  const trail = payload - lead;
  const prefix = text.slice(0, lead);
  const suffix = trail > 0 ? text.slice(text.length - trail) : "";
  return prefix + GAP_MARKER + suffix;
}

export function trimChatHistory<T extends ChatHistoryEntry>(messages: T[], options: HistoryTrimOptions = {}): TrimmedHistory<T> {
  const maxMessages = positiveCeiling(options.maxMessages ?? DEFAULT_HISTORY_MESSAGES);
  const maxChars = positiveCeiling(options.maxChars ?? DEFAULT_HISTORY_CHARS);
  const newestFirst = messages.slice(-maxMessages).slice().reverse();
  const collected: T[] = [];
  let retainedChars = 0;
  let shortened = false;
  for (const entry of newestFirst) {
    const rawLength = (entry.content ?? "").length;
    let content = entry.content ?? "";
    if (collected.length === 0 && rawLength > maxChars) {
      content = shortenMiddle(content, maxChars);
      shortened = true;
    } else if (collected.length > 0 && retainedChars + rawLength > maxChars) {
      break;
    }
    collected.push(content === entry.content ? entry : { ...entry, content });
    retainedChars += content.length;
  }
  const kept = collected.reverse();
  const removed = messages.length - kept.length;
  return { kept, chars: retainedChars, dropped: removed, trimmed: shortened || removed > 0 };
}
