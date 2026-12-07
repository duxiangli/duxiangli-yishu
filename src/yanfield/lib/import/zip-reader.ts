/**
 * I-1 安全 ZIP 解析器（Zip-Slip / Symlink / Zip-Bomb / GB18030 中文文件名自愈）
 * 与 Markdown -> 编辑器原生 HTML 清洗转换器。
 * 服务端专用模块，纳入 scripts/check-arch.mjs FORBIDDEN_BROWSER_FILES。
 */
import { inflateRawSync } from "node:zlib";
import { parseDocx } from "./docx";
import { decodeImportText } from "./encoding";
import { sanitizeImportedHtml } from "./html";
import { compareNatural } from "./natural-sort";
import { ImportError } from "./types";
import type { ZipSkippedFile } from "./zip-types";

export const ZIP_MAX_SINGLE_FILE_BYTES = 5 * 1024 * 1024; // 5 MB
export const ZIP_MAX_TOTAL_UNCOMPRESSED_BYTES = 50 * 1024 * 1024; // 50 MB
export const ZIP_MAX_VALID_FILES = 500;
export const ZIP_MAX_BOMB_RATIO = 100;
export const ZIP_BOMB_MIN_UNCOMPRESSED_BYTES = 10 * 1024 * 1024; // 10 MB

const SUPPORTED_TEXT_EXTS = new Set([".md", ".markdown", ".txt", ".docx", ".json"]);
const SYSTEM_FILES = new Set([".ds_store", "thumbs.db", "desktop.ini"]);

export interface ZipDecodedTextFile {
  path: string;
  fileName: string;
  dirPath: string;
  ext: string;
  text: string;
  encoding: string;
  uncompressedBytes: number;
}

export interface ReadProjectZipResult {
  files: ZipDecodedTextFile[];
  skippedFiles: ZipSkippedFile[];
  warnings: string[];
}

function decodeZipFileName(rawBytes: Uint8Array, isUtf8Flag: boolean): string {
  if (isUtf8Flag) {
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(rawBytes);
    } catch {
      /* fallback below */
    }
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(rawBytes);
  } catch {
    try {
      return new TextDecoder("gb18030", { fatal: false }).decode(rawBytes);
    } catch {
      return new TextDecoder("latin1").decode(rawBytes);
    }
  }
}

function isIgnoredSystemEntry(normalizedPath: string): boolean {
  const lower = normalizedPath.toLowerCase();
  const segments = lower.split("/");
  if (segments.some((s) => s === "__macosx" || s === ".git" || s === ".svn" || s === "node_modules")) {
    return true;
  }
  const base = segments[segments.length - 1] ?? "";
  return SYSTEM_FILES.has(base) || base.startsWith("._");
}

function validateZipEntryPath(rawPath: string): string {
  if (!rawPath || rawPath.includes("\0") || /[\u0000-\u001f]/.test(rawPath)) {
    throw new ImportError("压缩包包含非法控制字符路径", "ZIP_SLIP_REJECTED", 400);
  }
  if (rawPath.startsWith("/") || rawPath.startsWith("\\") || /^[a-zA-Z]:/.test(rawPath)) {
    throw new ImportError(`压缩包包含绝对路径或盘符：${rawPath}`, "ZIP_SLIP_REJECTED", 400);
  }
  const posix = rawPath.replace(/\\/g, "/").replace(/\/+$/g, "");
  if (!posix) {
    throw new ImportError("压缩包包含空路径条目", "ZIP_SLIP_REJECTED", 400);
  }
  const parts = posix.split("/");
  if (parts.some((p) => !p || p === "." || p === "..")) {
    throw new ImportError(`压缩包包含路径穿越条目：${rawPath}`, "ZIP_SLIP_REJECTED", 400);
  }
  return parts.join("/");
}

function findEocdOffset(buf: Buffer): number {
  const minOffset = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minOffset; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      return i;
    }
  }
  return -1;
}

/**
 * 解析 ZIP 中央目录并执行严格安全护栏：
 * - Zip-Slip（.. / 盘符 / 绝对路径）拒绝
 * - UNIX Symlink 拒绝
 * - 单文件 <= 5MB、总解压 <= 50MB、有效文件 <= 500、膨胀比 > 100x（且 > 10MB）拒绝
 * - 自动识别 UTF-8 标志位与 Windows GBK/GB18030 中文文件名
 */
export function readProjectZip(rawInput: Uint8Array): ReadProjectZipResult {
  const buf = Buffer.from(rawInput.buffer, rawInput.byteOffset, rawInput.byteLength);
  if (buf.length < 22) {
    throw new ImportError("不是有效的 ZIP 压缩包", "ZIP_INVALID", 400);
  }
  const eocdOffset = findEocdOffset(buf);
  if (eocdOffset < 0) {
    throw new ImportError("无法定位 ZIP 中央目录，文件可能已损坏", "ZIP_INVALID", 400);
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdSize = buf.readUInt32LE(eocdOffset + 12);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  if (cdOffset + cdSize > buf.length) {
    throw new ImportError("ZIP 中央目录边界异常", "ZIP_INVALID", 400);
  }

  const files: ZipDecodedTextFile[] = [];
  const skippedFiles: ZipSkippedFile[] = [];
  const warnings: string[] = [];
  const seenLower = new Set<string>();
  let totalUncompressed = 0;

  let ptr = cdOffset;
  for (let idx = 0; idx < totalEntries; idx += 1) {
    if (ptr + 46 > buf.length || buf.readUInt32LE(ptr) !== 0x02014b50) {
      throw new ImportError("ZIP 中央目录条目损坏", "ZIP_INVALID", 400);
    }
    const versionMadeBy = buf.readUInt16LE(ptr + 4);
    const flags = buf.readUInt16LE(ptr + 8);
    const method = buf.readUInt16LE(ptr + 10);
    const compressedSize = buf.readUInt32LE(ptr + 20);
    const uncompressedSize = buf.readUInt32LE(ptr + 24);
    const nameLen = buf.readUInt16LE(ptr + 28);
    const extraLen = buf.readUInt16LE(ptr + 30);
    const commentLen = buf.readUInt16LE(ptr + 32);
    const externalAttr = buf.readUInt32LE(ptr + 38);
    const localHeaderOffset = buf.readUInt32LE(ptr + 42);

    const nameBytes = buf.subarray(ptr + 46, ptr + 46 + nameLen);
    ptr += 46 + nameLen + extraLen + commentLen;

    const isUtf8 = (flags & 0x0800) !== 0;
    const rawName = decodeZipFileName(nameBytes, isUtf8);

    // 目录条目跳过
    const unixMode = (externalAttr >>> 16) & 0o170000;
    if (rawName.endsWith("/") || rawName.endsWith("\\") || ((versionMadeBy >> 8) === 3 && unixMode === 0o040000)) {
      continue;
    }

    // 符号链接拒绝
    if ((versionMadeBy >> 8) === 3 && unixMode === 0o120000) {
      throw new ImportError(`压缩包包含符号链接条目，已拒绝：${rawName}`, "ZIP_SLIP_REJECTED", 400);
    }

    const safePath = validateZipEntryPath(rawName);
    if (isIgnoredSystemEntry(safePath)) {
      skippedFiles.push({ path: safePath, reason: "系统隐藏文件" });
      continue;
    }

    const lowerPath = safePath.toLowerCase();
    if (seenLower.has(lowerPath)) {
      skippedFiles.push({ path: safePath, reason: "重名条目已跳过" });
      continue;
    }
    seenLower.add(lowerPath);

    const dotIdx = safePath.lastIndexOf(".");
    const slashIdx = safePath.lastIndexOf("/");
    const ext = dotIdx > slashIdx ? safePath.slice(dotIdx).toLowerCase() : "";
    if (!SUPPORTED_TEXT_EXTS.has(ext)) {
      skippedFiles.push({ path: safePath, reason: `不支持的文件类型 (${ext || "无扩展名"})` });
      continue;
    }

    if (files.length >= ZIP_MAX_VALID_FILES) {
      throw new ImportError(`压缩包有效文件数超过上限（${ZIP_MAX_VALID_FILES}）`, "ZIP_BOMB_REJECTED", 400);
    }

    if (uncompressedSize > ZIP_MAX_SINGLE_FILE_BYTES) {
      throw new ImportError(`单文件解压体积超过 5MB 上限：${safePath}`, "ZIP_BOMB_REJECTED", 400);
    }
    if (
      uncompressedSize > ZIP_BOMB_MIN_UNCOMPRESSED_BYTES ||
      (uncompressedSize >= ZIP_BOMB_MIN_UNCOMPRESSED_BYTES && compressedSize > 0 && uncompressedSize / compressedSize > ZIP_MAX_BOMB_RATIO)
    ) {
      throw new ImportError(`压缩包压缩比或单文件体积异常，已按 Zip-Bomb 拒绝：${safePath}`, "ZIP_BOMB_REJECTED", 400);
    }
    if (
      compressedSize > 0 &&
      uncompressedSize > ZIP_BOMB_MIN_UNCOMPRESSED_BYTES &&
      uncompressedSize / compressedSize > ZIP_MAX_BOMB_RATIO
    ) {
      throw new ImportError(`压缩包压缩比超过 100x，已按 Zip-Bomb 拒绝：${safePath}`, "ZIP_BOMB_REJECTED", 400);
    }

    // 读取本地文件头并解压
    if (localHeaderOffset + 30 > buf.length || buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new ImportError(`ZIP 条目本地头损坏：${safePath}`, "ZIP_INVALID", 400);
    }
    const localNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > buf.length) {
      throw new ImportError(`ZIP 条目数据越界：${safePath}`, "ZIP_INVALID", 400);
    }
    const compressedSlice = buf.subarray(dataStart, dataEnd);

    let inflated: Buffer;
    if (method === 0) {
      inflated = Buffer.from(compressedSlice);
    } else if (method === 8) {
      try {
        inflated = inflateRawSync(compressedSlice, { maxOutputLength: ZIP_MAX_SINGLE_FILE_BYTES + 1 });
      } catch {
        throw new ImportError(`单文件解压超过 5MB 或数据损坏：${safePath}`, "ZIP_BOMB_REJECTED", 400);
      }
    } else {
      skippedFiles.push({ path: safePath, reason: `不支持的压缩方式 (method=${method})` });
      continue;
    }

    if (inflated.length > ZIP_MAX_SINGLE_FILE_BYTES) {
      throw new ImportError(`单文件解压体积超过 5MB 上限：${safePath}`, "ZIP_BOMB_REJECTED", 400);
    }
    totalUncompressed += inflated.length;
    if (totalUncompressed > ZIP_MAX_TOTAL_UNCOMPRESSED_BYTES) {
      throw new ImportError("整包解压总大小超过 50MB 上限，已拒绝", "ZIP_BOMB_REJECTED", 400);
    }
    if (
      totalUncompressed > ZIP_BOMB_MIN_UNCOMPRESSED_BYTES &&
      buf.length > 0 &&
      totalUncompressed / buf.length > ZIP_MAX_BOMB_RATIO
    ) {
      throw new ImportError("整包解压膨胀比超过 100x，已按 Zip-Bomb 拒绝", "ZIP_BOMB_REJECTED", 400);
    }

    const fileName = slashIdx >= 0 ? safePath.slice(slashIdx + 1) : safePath;
    const dirPath = slashIdx >= 0 ? safePath.slice(0, slashIdx) : "";

    try {
      if (ext === ".docx") {
        const parsed = parseDocx(new Uint8Array(inflated), fileName);
        const joined = parsed.chapters
          .map((ch) => (parsed.chapters.length > 1 ? `## ${ch.title}\n\n${ch.content}` : ch.content))
          .join("\n\n");
        if (!joined.trim()) {
          skippedFiles.push({ path: safePath, reason: "空 DOCX 文档" });
          continue;
        }
        files.push({
          path: safePath,
          fileName,
          dirPath,
          ext,
          text: joined,
          encoding: "utf-8",
          uncompressedBytes: inflated.length,
        });
      } else {
        const decoded = decodeImportText(new Uint8Array(inflated));
        if (!decoded.text.trim()) {
          skippedFiles.push({ path: safePath, reason: "空文本文件" });
          continue;
        }
        if (decoded.warnings.length > 0) {
          warnings.push(`${safePath}: ${decoded.warnings[0].message}`);
        }
        files.push({
          path: safePath,
          fileName,
          dirPath,
          ext,
          text: decoded.text.replace(/\r\n?/g, "\n"),
          encoding: decoded.encoding,
          uncompressedBytes: inflated.length,
        });
      }
    } catch (err) {
      skippedFiles.push({
        path: safePath,
        reason: err instanceof Error ? err.message : "内容解码失败",
      });
    }
  }

  files.sort((a, b) => compareNatural(a.path, b.path));
  if (files.length === 0) {
    throw new ImportError("压缩包中没有可识别的文本/文档文件", "ZIP_EMPTY", 400);
  }
  return { files, skippedFiles, warnings };
}

/* ============================================================================
 * Markdown -> 编辑器原生富文本 HTML 清洗（杜绝裸 ### / ** 入库）
 * ============================================================================ */

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function renderInlineMarkdown(raw: string): string {
  let html = escapeHtml(raw);
  // Inline code
  html = html.replace(/`([^`\n]+)`/g, "<code>$1</code>");
  // Bold (**text** or __text__)
  html = html.replace(/\*\*([^*\n]+?)\*\*/g, "<strong>$1</strong>");
  html = html.replace(/__([^_\n]+?)__/g, "<strong>$1</strong>");
  // Italic (*text* or _text_)
  html = html.replace(/(?<!\*)\*([^*\n]+?)\*(?!\*)/g, "<em>$1</em>");
  // Markdown links [label](url) -> keep readable label text only
  html = html.replace(/\[([^\]]+)\]\((?:https?:\/\/|mailto:)[^)]+\)/g, "$1");
  return html;
}

export function markdownToEditorHtml(markdown: string): string {
  const lines = String(markdown ?? "").replace(/\r\n?/g, "\n").split("\n");
  const blocks: string[] = [];
  let inUl = false;
  let inOl = false;
  let inQuote = false;
  let quoteLines: string[] = [];
  let paraLines: string[] = [];

  const flushPara = () => {
    if (!paraLines.length) return;
    const text = paraLines.join("<br>").trim();
    if (text) blocks.push(`<p>${text}</p>`);
    paraLines = [];
  };
  const flushLists = () => {
    if (inUl) {
      blocks.push("</ul>");
      inUl = false;
    }
    if (inOl) {
      blocks.push("</ol>");
      inOl = false;
    }
  };
  const flushQuote = () => {
    if (!inQuote) return;
    blocks.push(`<blockquote>${quoteLines.map((l) => `<p>${l}</p>`).join("")}</blockquote>`);
    quoteLines = [];
    inQuote = false;
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      flushPara();
      flushLists();
      flushQuote();
      continue;
    }

    // Horizontal rule
    if (/^(?:---+|\*\*\*+|___+)$/.test(trimmed)) {
      flushPara();
      flushLists();
      flushQuote();
      blocks.push("<hr>");
      continue;
    }

    // Headings (# .. ######)
    const headingMatch = trimmed.match(/^(#{1,6})\s+(.+?)\s*#*$/);
    if (headingMatch) {
      flushPara();
      flushLists();
      flushQuote();
      const level = Math.min(6, Math.max(1, headingMatch[1].length));
      blocks.push(`<h${level}>${renderInlineMarkdown(headingMatch[2])}</h${level}>`);
      continue;
    }

    // Blockquote
    const quoteMatch = trimmed.match(/^>\s?(.*)$/);
    if (quoteMatch) {
      flushPara();
      flushLists();
      inQuote = true;
      quoteLines.push(renderInlineMarkdown(quoteMatch[1]));
      continue;
    }
    if (inQuote) flushQuote();

    // Unordered list
    const ulMatch = trimmed.match(/^[-*+]\s+(.+)$/);
    if (ulMatch) {
      flushPara();
      if (inOl) {
        blocks.push("</ol>");
        inOl = false;
      }
      if (!inUl) {
        blocks.push("<ul>");
        inUl = true;
      }
      blocks.push(`<li>${renderInlineMarkdown(ulMatch[1])}</li>`);
      continue;
    }

    // Ordered list
    const olMatch = trimmed.match(/^\d+[.)]\s+(.+)$/);
    if (olMatch) {
      flushPara();
      if (inUl) {
        blocks.push("</ul>");
        inUl = false;
      }
      if (!inOl) {
        blocks.push("<ol>");
        inOl = true;
      }
      blocks.push(`<li>${renderInlineMarkdown(olMatch[1])}</li>`);
      continue;
    }

    flushLists();
    paraLines.push(renderInlineMarkdown(trimmed));
  }

  flushPara();
  flushLists();
  flushQuote();

  const rawHtml = blocks.join("\n") || "<p></p>";
  return sanitizeImportedHtml(rawHtml);
}
