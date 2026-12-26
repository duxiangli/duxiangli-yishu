/**
 * 导入 API 的兼容文本层：危险标签清理、章节拆分与错误码翻译。
 * 纯解析逻辑位于 `@/lib/import/`，本文件只做请求侧包装。
 */
import { ApiError } from "@/lib/api-utils";
import { countWords, stripHtml } from "@/lib/ui/cn";
import { DEFAULT_SPLIT_REGEX } from "@/lib/import/manuscript";
import * as manuscript from "@/lib/import/manuscript";
import { looksLikeHtml, textToHtml } from "@/lib/import/html";
import type { ImportChapterDraft } from "@/lib/types";
import { MAX_IMPORT_CHAPTERS } from "@/lib/import/limits";

export { countWords, stripHtml, looksLikeHtml, textToHtml, DEFAULT_SPLIT_REGEX, MAX_IMPORT_CHAPTERS };

const DANGEROUS_BLOCK = new RegExp("<\\s*(script|style|iframe|object|embed)[^>]*>[\\s\\S]*?<\\s*\\/\\s*\\1\\s*>", "gi");
const INLINE_HANDLER = new RegExp("\\son\\w+\\s*=\\s*(?:\"[^\"]*\"|'[^']*'|[^\\s>]+)", "gi");

function scrubActiveMarkup(html: string): string {
  return html.replace(DANGEROUS_BLOCK, "").replace(INLINE_HANDLER, "");
}

/** 章节正文入库前统一转 HTML：已是 HTML 则清掉危险标签/内联事件 */
export function toContentHtml(content: string): string {
  if (!looksLikeHtml(content)) return textToHtml(content);
  return scrubActiveMarkup(content);
}

interface ErrorWithStatus extends Error {
  status?: number;
}

function isImportLayerError(error: unknown): error is ErrorWithStatus {
  return error instanceof Error && error.name === "ImportError";
}

/**
 * 按章节标题拆分纯文本。
 * @param text 原始文本
 * @param customRegex 自定义切分正则（用户提供，可无捕获组；无效时抛 400）
 * @param fallbackTitle 未识别到任何标题时使用的章名
 */
export function splitChapters(text: string, customRegex?: string, fallbackTitle = "正文"): ImportChapterDraft[] {
  try {
    return manuscript.splitChapters(text, customRegex, fallbackTitle);
  } catch (error) {
    if (isImportLayerError(error)) {
      throw new ApiError(error.message, error.status ?? 400);
    }
    throw error;
  }
}
