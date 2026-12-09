/**
 * A-3 跨轮历史工具输出自动压缩器：
 * - 仅在多步循环进入第 3 步及以上时，对倒数 2 轮之前的只读工具消息压缩为紧凑摘要（<= 600 字符）；
 * - 严格只作用于动态对话轮次 messages，绝不改动 systemStaticPrefix（Zone A），保持前缀缓存字节级命中。
 * 服务端专用模块，纳入 scripts/check-arch.mjs FORBIDDEN_BROWSER_FILES。
 */
import type { UnifiedMessage } from "@/lib/ai/providers/types";

export const MAX_COMPACTED_TOOL_CHARS = 600;
export const MAX_SINGLE_TOOL_RESULT_CHARS = 2400;

/**
 * 在将单条工具返回体写回对话 messages 前做硬长度裁剪，避免超大 JSON 撑爆上下文与推理消耗。
 */
export function truncateToolMessageForContext(
  content: string,
  maxChars = MAX_SINGLE_TOOL_RESULT_CHARS,
): string {
  const limit = Math.max(0, Math.floor(maxChars));
  if (content.length <= limit) return content;
  const suffix = `\n...[工具返回已裁剪，原长 ${content.length} 字符]`;
  if (limit <= suffix.length) return content.slice(0, limit);
  const budget = limit - suffix.length;
  return `${content.slice(0, budget)}${suffix}`;
}

function extractKeyHints(raw: string): string {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const parts: string[] = [];
    if (typeof parsed.summary === "string" && parsed.summary.trim()) {
      parts.push(parsed.summary.trim());
    }
    if (typeof parsed.error === "string" && parsed.error.trim()) {
      parts.push(`error=${parsed.error.trim()}`);
    }
    if (typeof parsed.entityName === "string") parts.push(`entity=${parsed.entityName}`);
    if (typeof parsed.characterName === "string") parts.push(`character=${parsed.characterName}`);
    if (typeof parsed.upToChapterSeq === "number") parts.push(`seq<=${parsed.upToChapterSeq}`);
    if (Array.isArray(parsed.hits)) {
      const seqs = parsed.hits
        .slice(0, 5)
        .map((h) => (h && typeof h === "object" && "chapterSeq" in h ? `第${(h as { chapterSeq: unknown }).chapterSeq}章` : ""))
        .filter(Boolean);
      if (seqs.length) parts.push(`hits=${seqs.join(",")}`);
    }
    if (Array.isArray(parsed.events)) {
      parts.push(`events=${parsed.events.length}`);
    }
    if (Array.isArray(parsed.samples)) {
      parts.push(`samples=${parsed.samples.length}`);
    }
    if (Array.isArray(parsed.overdueHooks)) {
      parts.push(`overdueHooks=${parsed.overdueHooks.length}`);
    }
    if (parts.length > 0) {
      return parts.join(" | ");
    }
  } catch {
    /* non-JSON tool output */
  }
  return raw.replace(/\s+/g, " ").trim();
}

export function compactSingleToolOutput(
  toolName: string,
  content: string,
  maxChars = MAX_COMPACTED_TOOL_CHARS,
): string {
  if (content.length <= maxChars) return content;
  const keyHints = extractKeyHints(content);
  const prefix = `[历史工具摘要:${toolName}] `;
  const budget = Math.max(80, maxChars - prefix.length - 16);
  const body = keyHints.length <= budget ? keyHints : `${keyHints.slice(0, budget)}…`;
  return `${prefix}${body} (原长${content.length}字)`.slice(0, maxChars);
}

/**
 * 在第 step >= 3 轮执行前，对倒数 2 轮之前的历史 tool 消息进行原地摘要压缩。
 * 返回本次被压缩的条目数（便于测试断言）。
 */
export function compactOlderToolMessages(
  messages: UnifiedMessage[],
  currentStep: number,
  readOnlyToolNames?: ReadonlySet<string>,
  options?: { keepRecentTurns?: number },
): number {
  const keepRecentTurns = Math.max(0, options?.keepRecentTurns ?? 2);
  if (currentStep < 3 && keepRecentTurns >= 2) return 0;

  // 找到所有带 toolCalls 的 assistant 轮次索引，保留最近 keepRecentTurns 轮工具结果不压缩
  const assistantToolTurnIndices: number[] = [];
  for (let i = 0; i < messages.length; i += 1) {
    if (messages[i].role === "assistant" && messages[i].toolCalls && messages[i].toolCalls!.length > 0) {
      assistantToolTurnIndices.push(i);
    }
  }
  if (assistantToolTurnIndices.length <= keepRecentTurns) return 0;

  // 倒数第 keepRecentTurns 轮工具调用的起始位置之前的所有 tool 消息属于需要压缩的历史轮次
  const keepFromIndex =
    keepRecentTurns === 0
      ? messages.length
      : assistantToolTurnIndices[assistantToolTurnIndices.length - keepRecentTurns];
  let compacted = 0;
  for (let i = 0; i < keepFromIndex; i += 1) {
    const msg = messages[i];
    if (msg.role !== "tool") continue;
    const tName = msg.toolName || "tool";
    if (readOnlyToolNames && !readOnlyToolNames.has(tName)) continue;
    if (msg.content.length <= MAX_COMPACTED_TOOL_CHARS) continue;
    const next = compactSingleToolOutput(tName, msg.content, MAX_COMPACTED_TOOL_CHARS);
    if (next !== msg.content) {
      messages[i] = { ...msg, content: next };
      compacted += 1;
    }
  }
  return compacted;
}
