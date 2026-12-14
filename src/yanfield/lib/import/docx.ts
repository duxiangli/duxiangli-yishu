/** DOCX 基础纯文本提取：只读 word/document.xml，按 Heading 样式拆卷拆章。 */

import { readZipArchive } from "./archive";
import { decodeXmlText } from "./encoding";
import { MAX_IMPORT_CHAPTERS, MAX_IMPORT_TITLE } from "./limits";
import { parseManuscriptText } from "./manuscript";
import { ImportError, type ImportPreviewChapter, type ImportWarning } from "./types";
import { decodeXmlEntities, prepareXml } from "./xml";

interface DocxParagraph {
  text: string;
  level: number | null;
}

function headingLevel(style: string | undefined): number | null {
  if (!style) return null;
  const normalized = style.replace(/[\s_-]/g, "").toLowerCase();
  const match = /^(?:heading|标题)([1-6])$/.exec(normalized);
  return match ? Number(match[1]) : null;
}

function paragraphText(body: string): string {
  return decodeXmlEntities(
    body
      .replace(/<w:tab\b[^>]*\/>/g, "\t")
      .replace(/<w:br\b[^>]*\/>/g, "\n")
      .replace(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g, (_match, text: string) => text)
      .replace(/<w:noBreakHyphen\b[^>]*\/>/g, "-"),
  ).replace(/<[^>]+>/g, "");
}

// 模块级带 /g 的正则自带 lastIndex 状态：多次调用 parseDocx 会互相污染，
// 这里改为函数内新建实例（BLOCK_PATTERN 只作为源码常量保留）。
const BLOCK_PATTERN = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g;
const STYLE = /<w:pStyle\b[^>]*w:val="([^"]+)"/i;

export function parseDocx(bytes: Uint8Array, fileName: string): { chapters: ImportPreviewChapter[]; warnings: ImportWarning[] } {
  const archive = readZipArchive(bytes, {
    allow: (name) => name === "word/document.xml",
    warnUnsupported: false,
  });
  const documentEntry = archive.entries.find((entry) => entry.name === "word/document.xml");
  if (!documentEntry) throw new ImportError("DOCX 缺少 word/document.xml", "IMPORT_DOCX_INVALID");
  const xml = prepareXml(decodeXmlText(documentEntry.bytes));
  const warnings: ImportWarning[] = [];
  if (/<w:tbl\b/i.test(xml)) {
    warnings.push({ code: "IMPORT_DOCX_TABLE_IGNORED", message: "DOCX 表格只按基础文本提取，不保证表格结构" });
  }
  if (/<w:drawing\b|<w:pict\b/i.test(xml)) {
    warnings.push({ code: "IMPORT_DOCX_IMAGE_IGNORED", message: "DOCX 图片已忽略" });
  }

  const paragraphs: DocxParagraph[] = [];
  const block = new RegExp(BLOCK_PATTERN.source, BLOCK_PATTERN.flags);
  let match: RegExpExecArray | null;
  while ((match = block.exec(xml))) {
    const body = match[1];
    const text = paragraphText(body).trim();
    if (!text) continue;
    paragraphs.push({ text, level: headingLevel(STYLE.exec(body)?.[1]) });
  }
  if (!paragraphs.length) throw new ImportError("DOCX 没有可导入的正文", "IMPORT_EMPTY");

  const levels = new Set(paragraphs.map((paragraph) => paragraph.level).filter((level): level is number => level !== null));
  const twoLevels = levels.has(1) && levels.has(2);
  const hasHeading = paragraphs.some((paragraph) => paragraph.level !== null);

  if (!hasHeading) {
    return { chapters: parseManuscriptText(paragraphs.map((paragraph) => paragraph.text).join("\n\n"), { format: "txt", fileName }), warnings };
  }

  const chapters: ImportPreviewChapter[] = [];
  let volumeTitle: string | undefined;
  let current: { title: string; volumeTitle?: string; lines: string[] } | null = null;
  const flush = () => {
    if (!current) return;
    const content = current.lines.join("\n\n").trim();
    if (content) chapters.push({
      title: current.title.slice(0, MAX_IMPORT_TITLE),
      content,
      ...(current.volumeTitle ? { volumeTitle: current.volumeTitle } : {}),
    });
    current = null;
  };

  for (const paragraph of paragraphs) {
    if (paragraph.level !== null) {
      flush();
      if (twoLevels && paragraph.level === 1) {
        volumeTitle = paragraph.text.slice(0, MAX_IMPORT_TITLE);
        continue;
      }
      if (twoLevels && paragraph.level > 2) {
        current = { title: volumeTitle || "前言", volumeTitle, lines: [paragraph.text] };
        continue;
      }
      current = { title: paragraph.text, ...(twoLevels && volumeTitle ? { volumeTitle } : {}), lines: [] };
      continue;
    }
    if (!current) current = { title: "前言", ...(twoLevels && volumeTitle ? { volumeTitle } : {}), lines: [] };
    current.lines.push(paragraph.text);
  }
  flush();
  if (!chapters.length) throw new ImportError("DOCX 没有可导入的章节正文", "IMPORT_EMPTY");
  if (chapters.length > MAX_IMPORT_CHAPTERS) {
    throw new ImportError("章节数超过上限，请拆分文件后导入", "IMPORT_TOO_MANY_CHAPTERS");
  }
  return { chapters, warnings };
}
