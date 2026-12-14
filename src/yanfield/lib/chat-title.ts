/**
 * 对话标题：完全本地、确定性生成，不额外调用模型，也不把正文外发。
 * 标题只是给书架/列表一个可辨认的标签，长度上限固定为 24 个字符（按码点计）。
 */

const DEFAULT_TITLE = "新对话";
const MAX_TITLE_POINTS = 24;
const ELLIPSIS = "…";

/** 空白（含换行、全角空格）折叠成单个半角空格。 */
const WHITESPACE_RUN = /\s+/g;

export function isDefaultChatTitle(title: string): boolean {
  const trimmed = title.trim();
  return trimmed === "" || trimmed === DEFAULT_TITLE;
}

export function chatTitleFromMessage(content: string): string {
  const collapsed = content.replace(WHITESPACE_RUN, " ").trim();
  const points = Array.from(collapsed);
  if (points.length <= MAX_TITLE_POINTS) return collapsed;
  return points.slice(0, MAX_TITLE_POINTS).join("") + ELLIPSIS;
}
