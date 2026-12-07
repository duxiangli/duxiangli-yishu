/** 统一格式检测与预览组装。 */

import { readZipArchive, gunzipManuscript } from "./archive";
import { parseDocx } from "./docx";
import { decodeImportText } from "./encoding";
import { parseEpub } from "./epub";
import { htmlToImportedText } from "./html";
import { MAX_IMPORT_CHAPTERS, MAX_IMPORT_FILE, MAX_IMPORT_TEXT } from "./limits";
import { parseManuscriptText } from "./manuscript";
import { sortNatural } from "./natural-sort";
import { ImportError, type ImportEncoding, type ImportFormat, type ImportPreviewChapter, type ImportPreviewResult, type ImportWarning } from "./types";

function extensionOf(fileName: string): string {
  const match = /\.([^.\\/]+)$/.exec(fileName);
  return match ? match[1].toLowerCase() : "";
}

function isZip(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && [0x03, 0x05, 0x07].includes(bytes[2]);
}

function detectFormat(fileName: string, bytes: Uint8Array): ImportFormat {
  const ext = extensionOf(fileName);
  if (ext === "gz") {
    if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) throw new ImportError("不是有效的 gzip 文件", "IMPORT_UNSUPPORTED_FORMAT");
    return "gz";
  }
  if (ext === "epub" || ext === "docx" || ext === "zip") {
    if (!isZip(bytes)) throw new ImportError("文件格式与扩展名不匹配，或文件已损坏", "IMPORT_UNSUPPORTED_FORMAT");
    return ext;
  }
  if (ext === "md") return "md";
  if (ext === "txt") return "txt";
  if (isZip(bytes)) return "zip";
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) return "gz";
  throw new ImportError("不支持的文件格式", "IMPORT_UNSUPPORTED_FORMAT");
}

function withVolume(chapters: ImportPreviewChapter[], volumeTitle: string | undefined): ImportPreviewChapter[] {
  return chapters.map((chapter) => ({ ...chapter, volumeTitle: chapter.volumeTitle || volumeTitle }));
}

function parseZip(fileName: string, bytes: Uint8Array): { chapters: ImportPreviewChapter[]; warnings: ImportWarning[]; encodings: ImportEncoding[] } {
  const archive = readZipArchive(bytes, {
    allow: (name) => /\.(?:txt|md|xhtml|html|htm)$/i.test(name),
  });
  const warnings = [...archive.warnings];
  const entries = archive.entries;
  let volumeBase = "";
  const firstSegments = new Set(entries.map((entry) => entry.name.split("/")[0]));
  const allNested = entries.every((entry) => entry.name.includes("/"));
  if (allNested && firstSegments.size === 1) {
    volumeBase = [...firstSegments][0];
  }

  const parsed: Array<{ path: string; chapters: ImportPreviewChapter[]; encoding: ImportEncoding }> = [];
  for (const entry of sortNatural(entries, (item) => item.name)) {
    const relative = volumeBase ? entry.name.slice(volumeBase.length + 1) : entry.name;
    const parts = relative.split("/");
    const volumeTitle = parts.length > 1 ? parts[0] : undefined;
    const innerName = parts.slice(1).join("/") || relative;
    const ext = extensionOf(innerName);
    let text: string;
    let encoding: ImportEncoding;
    try {
      const decoded = decodeImportText(entry.bytes);
      text = decoded.text;
      encoding = decoded.encoding;
      warnings.push(...decoded.warnings.map((warning) => ({ ...warning, sourcePath: entry.name })));
    } catch (error) {
      if (error instanceof ImportError) {
        warnings.push({ code: error.code, message: error.message, sourcePath: entry.name });
        continue;
      }
      throw error;
    }
    let chapters: ImportPreviewChapter[];
    try {
      if (ext === "xhtml" || ext === "html" || ext === "htm") {
        chapters = parseManuscriptText(htmlToImportedText(text), { format: "txt", fileName: innerName });
      } else {
        chapters = parseManuscriptText(text, { format: ext === "md" ? "md" : "txt", fileName: innerName });
      }
    } catch (error) {
      if (error instanceof ImportError) {
        warnings.push({ code: error.code, message: error.message, sourcePath: entry.name });
        continue;
      }
      throw error;
    }
    parsed.push({ path: entry.name, chapters: withVolume(chapters, volumeTitle), encoding });
  }

  const chapters = parsed.flatMap((item) => item.chapters);
  if (!chapters.length) throw new ImportError("压缩包中没有可导入的章节", "IMPORT_EMPTY");
  return { chapters, warnings, encodings: parsed.map((item) => item.encoding) };
}

export function buildImportPreview(input: { fileName: string; bytes: Uint8Array; regex?: string }): ImportPreviewResult {
  const { fileName, bytes } = input;
  if (!bytes.length) throw new ImportError("文件内容为空", "IMPORT_EMPTY");
  if (bytes.length > MAX_IMPORT_FILE) throw new ImportError("文件过大，最大支持 31MB", "IMPORT_FILE_TOO_LARGE", 413);
  const format = detectFormat(fileName, bytes);
  let chapters: ImportPreviewChapter[] = [];
  let warnings: ImportWarning[] = [];
  let encoding: ImportEncoding = "utf-8";

  if (format === "docx") {
    const result = parseDocx(bytes, fileName);
    chapters = result.chapters;
    warnings = result.warnings;
  } else if (format === "epub") {
    const result = parseEpub(bytes);
    chapters = result.chapters;
    warnings = result.warnings;
  } else if (format === "zip") {
    const result = parseZip(fileName, bytes);
    chapters = result.chapters;
    warnings = result.warnings;
    encoding = new Set(result.encodings).size > 1 ? "mixed" : result.encodings[0] ?? "utf-8";
  } else if (format === "gz") {
    const decoded = decodeImportText(gunzipManuscript(bytes));
    encoding = decoded.encoding;
    warnings = decoded.warnings;
    chapters = parseManuscriptText(decoded.text, { format: "txt", fileName: fileName.replace(/\.gz$/i, "") });
  } else {
    const decoded = decodeImportText(bytes);
    encoding = decoded.encoding;
    warnings = decoded.warnings;
    chapters = parseManuscriptText(decoded.text, { format, fileName, regex: input.regex });
  }

  if (!chapters.length) throw new ImportError("没有解析出章节内容", "IMPORT_EMPTY");
  if (chapters.length > MAX_IMPORT_CHAPTERS) {
    throw new ImportError("章节数超过上限，请拆分文件后导入", "IMPORT_TOO_MANY_CHAPTERS");
  }
  const textBytes = chapters.reduce((sum, chapter) => sum + Buffer.byteLength(chapter.content, "utf8"), 0);
  if (textBytes > MAX_IMPORT_TEXT) throw new ImportError("文稿内容超过安全上限", "IMPORT_ARCHIVE_TOO_LARGE", 413);
  const volumes = new Set(chapters.map((chapter) => chapter.volumeTitle || "第一卷"));
  return {
    format,
    encoding,
    fileName,
    total: chapters.length,
    chapters,
    warnings,
    stats: { chapters: chapters.length, volumes: volumes.size, textBytes },
  };
}
