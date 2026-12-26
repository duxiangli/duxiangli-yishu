/**
 * 导出工具：按格式渲染作品 / 卷 / 章，并生成附件下载响应。
 *
 * 结构分成两层：`TEXT_CODECS` 只描述 Markdown 与纯文本的差异，
 * `buildExport` 负责统一的文档骨架（书名 → 卷 → 章），不再为两种格式各写一套模板。
 */
import TurndownService from "turndown";
import { stripHtml } from "@/lib/ui/cn";
import type { Volume, Chapter, Novel } from "@/lib/types";
import { textToHtml, looksLikeHtml } from "./text";

export type ExportScope = "chapter" | "volume" | "book";
export type ExportFormat = "txt" | "md";

export interface ExportVolumeGroup { volume: Volume; chapters: Chapter[] }
export interface ExportInput {
  scope: ExportScope;
  format: ExportFormat;
  novel: Novel;
  looseChapters: Chapter[];
  volumes: ExportVolumeGroup[];
}
export interface ExportResult { body: string; fileName: string; contentType: string }

const SCOPE_TEXT: Record<ExportScope, string> = { chapter: "单章", book: "全书", volume: "分卷" };

/* ------------------------------ Markdown 转换器 ------------------------------ */

const converter = new TurndownService({
  hr: "---",
  emDelimiter: "*",
  bulletListMarker: "-",
  codeBlockStyle: "fenced",
  headingStyle: "atx",
});
converter.addRule("yf-strike", {
  replacement: (text) => `~~${text}~~`,
  filter: (node) => ["STRIKE", "DEL", "S"].includes(node.nodeName),
});
converter.addRule("yf-underline", {
  replacement: (text) => `<u>${text}</u>`,
  filter: "u",
});
converter.addRule("yf-mark", {
  replacement: (text) => `<mark>${text}</mark>`,
  filter: "mark",
});

/* ------------------------------ 查询参数归一 ------------------------------ */

export function asExportFormat(raw: string | null | undefined): ExportFormat {
  if (raw === "txt") return "txt";
  return "md";
}

export function asExportScope(raw: string | null | undefined): ExportScope {
  return raw === "volume" || raw === "chapter" ? raw : "book";
}

export function dateStamp(now: Date = new Date()): string {
  const chunks = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, "0"), String(now.getDate()).padStart(2, "0")];
  return chunks.join("");
}

/** 文件名去非法字符（保留中文）并限制长度 */
export function safeFileName(inputName: string): string {
  const illegal = /[\\/:*?"<>|\u0000-\u001f]/g;
  const normalized = inputName.replace(illegal, " ").replace(/\s+/g, " ").trim();
  return Array.from(normalized).slice(0, 80).join("") || "yanfield";
}

/* ------------------------------ 正文净化 ------------------------------ */

const CRLF = /\r\n?/g;
const TRIPLE_BREAK = /\n{3,}/g;

function toPlainText(content: string): string {
  const plain = stripHtml(content);
  return plain.replace(CRLF, "\n").replace(TRIPLE_BREAK, "\n\n").trim();
}

const MD_BLOCK_HINT = /<(?:hr|pre|code|u|s|del|mark)\b[^>]*>/i;

function toMarkdownBody(content: string): string {
  if (content.trim().length === 0) return "";
  const htmlLike = looksLikeHtml(content) || MD_BLOCK_HINT.test(content);
  return converter.turndown(htmlLike ? content : textToHtml(content)).trim();
}

function collapseLines(text: string): string {
  return text.replace(/\n+/g, " ");
}

/* ------------------------------ 格式编解码器 ------------------------------ */

interface TextCodec {
  readonly format: ExportFormat;
  readonly contentType: string;
  heading(text: string, level: number): string;
  body(content: string): string;
  summary(summary: string): string;
  novelLines(novel: Novel): string[];
}

function metaParts(novel: Novel, includeTags: boolean): string[] {
  const parts: string[] = [];
  if (novel.author) parts.push(`作者：${novel.author}`);
  if (novel.genre) parts.push(`题材：${novel.genre}`);
  if (includeTags && novel.tags.length > 0) parts.push(`标签：${novel.tags.join(" / ")}`);
  return parts;
}

const MARKDOWN_CODEC: TextCodec = {
  format: "md",
  contentType: "text/markdown; charset=utf-8",
  heading: (text, level) => `${"#".repeat(level)} ${text}`,
  body: toMarkdownBody,
  summary: (summary) => `> ${collapseLines(summary)}`,
  novelLines: (novel) => {
    const lines = [`# ${novel.title}`, ""];
    const mdMeta = metaParts(novel, true);
    if (mdMeta.length > 0) lines.push(mdMeta.join("  \n"), "");
    const intro = novel.synopsis.trim();
    if (intro) lines.push(`> ${collapseLines(intro)}`, "");
    return lines;
  },
};

const TEXT_CODEC: TextCodec = {
  format: "txt",
  contentType: "text/plain; charset=utf-8",
  heading: (text) => text,
  body: toPlainText,
  summary: (summary) => summary,
  novelLines: (novel) => {
    const lines = [novel.title, ""];
    const txtMeta = metaParts(novel, false);
    if (txtMeta.length > 0) {
      lines.push(txtMeta.join("\n"));
      lines.push("");
    }
    const intro = novel.synopsis.trim();
    if (intro) {
      lines.push("简介", "", intro, "");
    }
    return lines;
  },
};

const TEXT_CODECS: Record<ExportFormat, TextCodec> = { md: MARKDOWN_CODEC, txt: TEXT_CODEC };

/* ------------------------------ 文档骨架 ------------------------------ */

function chapterBlock(chapter: Chapter, level: number, codec: TextCodec): string[] {
  const lines = [codec.heading(chapter.title, level)];
  const body = codec.body(chapter.content);
  if (body) lines.push("", body);
  lines.push("");
  return lines;
}

function volumeBlock(group: ExportVolumeGroup, level: number, codec: TextCodec): string[] {
  const lines = [codec.heading(group.volume.title, level)];
  const summary = toPlainText(group.volume.summary);
  if (summary) lines.push("", codec.summary(summary));
  lines.push("");
  for (const chapter of group.chapters) lines.push(...chapterBlock(chapter, level + 1, codec));
  return lines;
}

function firstChapter(volumes: ExportVolumeGroup[], looseChapters: Chapter[]): Chapter | undefined {
  for (const group of volumes) {
    if (group.chapters.length > 0) return group.chapters[0];
  }
  return looseChapters[0];
}

export function buildExport(source: ExportInput): ExportResult {
  const { novel, format, scope, volumes, looseChapters } = source;
  const codec = TEXT_CODECS[format];
  const lines: string[] = [...codec.novelLines(novel)];

  if (scope === "book") {
    for (const group of volumes) lines.push(...volumeBlock(group, 2, codec));
    if (looseChapters.length > 0) {
      lines.push(codec.heading("未分卷章节", 2), "");
      for (const chapter of looseChapters) lines.push(...chapterBlock(chapter, 3, codec));
    }
  } else if (scope === "volume") {
    const only = volumes[0];
    if (only) lines.push(...volumeBlock(only, 2, codec));
  } else {
    const chapter = firstChapter(volumes, looseChapters);
    if (chapter) lines.push(...chapterBlock(chapter, 2, codec));
  }

  return {
    body: `${lines.join("\n").trim()}\n`,
    fileName: `${safeFileName(novel.title)}-${SCOPE_TEXT[scope]}-${dateStamp()}.${codec.format}`,
    contentType: codec.contentType,
  };
}

/** 构造带 Content-Disposition 的附件下载响应（中文文件名走 RFC 5987） */
export function buildExportResponse(doc: ExportResult): Response {
  const extension = doc.contentType.includes("markdown") ? "md" : "txt";
  const fallback = `yanfield-${dateStamp()}.${extension}`;
  const headers = new Headers();
  headers.set("Content-Type", doc.contentType);
  headers.set("Content-Disposition", `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(doc.fileName)}`);
  headers.set("Cache-Control", "no-store");
  return new Response(doc.body, { headers, status: 200 });
}
