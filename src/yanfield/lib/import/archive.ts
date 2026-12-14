/** ZIP/GZ 安全读取：全程内存，不落盘。 */

import { gunzipSync, inflateRawSync } from "node:zlib";
import {
  MAX_IMPORT_ENTRY,
  MAX_IMPORT_FILE,
  MAX_IMPORT_TEXT,
  MAX_IMPORT_ZIP_ENTRIES,
  MAX_ZIP_RATIO,
  ZIP_RATIO_MIN_BYTES,
} from "./limits";
import { ImportError, type ImportWarning } from "./types";

export interface SafeZipEntry {
  name: string;
  bytes: Uint8Array;
}

export interface ZipReadResult {
  entries: SafeZipEntry[];
  warnings: ImportWarning[];
}

const SYSTEM_PATHS = [".ds_store", "thumbs.db"];

export function isSystemArchiveEntry(name: string): boolean {
  const lower = name.toLowerCase();
  return lower.startsWith("__macosx/") || SYSTEM_PATHS.some((file) => lower === file || lower.endsWith(`/${file}`));
}

/** 只接受归档内相对 POSIX 路径；目录由调用方先过滤。 */
export function safeArchivePath(name: string): string {
  if (!name || name.includes("\\") || name.includes("\0") || /[\u0000-\u001f]/.test(name)) {
    throw new ImportError("压缩包包含不安全的文件路径", "IMPORT_ARCHIVE_UNSAFE");
  }
  if (name.startsWith("/") || /^[a-zA-Z]:/.test(name) || name.startsWith("//")) {
    throw new ImportError("压缩包包含绝对路径", "IMPORT_ARCHIVE_UNSAFE");
  }
  if (Buffer.byteLength(name, "utf8") > 240) {
    throw new ImportError("压缩包内文件名过长", "IMPORT_ARCHIVE_UNSAFE");
  }
  const parts = name.split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) {
    throw new ImportError("压缩包包含路径穿越片段", "IMPORT_ARCHIVE_UNSAFE");
  }
  return parts.join("/");
}

function assertZipSize(bytes: Uint8Array): void {
  if (bytes.length > MAX_IMPORT_FILE) {
    throw new ImportError("文件过大，最大支持 31MB", "IMPORT_FILE_TOO_LARGE", 413);
  }
}

function findEocdOffset(buf: Buffer): number {
  const minOffset = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minOffset; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) return i;
  }
  return -1;
}

/** 文件名解码：UTF-8 优先（fatal），失败回退 GB18030 / latin1，兼容 Windows 中文压缩包。 */
function decodeZipFileName(raw: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(raw);
  } catch {
    /* 回退到本地代码页 */
  }
  try {
    return new TextDecoder("gb18030", { fatal: false }).decode(raw);
  } catch {
    return new TextDecoder("latin1").decode(raw);
  }
}

/**
 * 安全读取 ZIP：自行解析中央目录并**逐条目有界解压**。
 *
 * 旧实现用 fflate `unzipSync` + `filter`，在 filter 里直接信任不可信的头字段
 * `info.originalSize` / `info.size` 做 Zip Bomb 判定：攻击者把头里的 originalSize 伪造成极小值
 * 即可绕过全部体积与压缩比护栏，解压时内存直接爆掉。这里改为按实际解压字节数裁决。
 */
export function readZipArchive(
  bytes: Uint8Array,
  options: { allow?: (name: string) => boolean; maxEntries?: number; warnUnsupported?: boolean } = {},
): ZipReadResult {
  assertZipSize(bytes);
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const warnings: ImportWarning[] = [];
  const maxEntries = options.maxEntries ?? MAX_IMPORT_ZIP_ENTRIES;
  const corrupt = () => new ImportError("压缩包无法解析或已损坏", "IMPORT_ARCHIVE_UNSAFE");

  const eocd = findEocdOffset(buf);
  if (eocd < 0) throw corrupt();
  // ZIP64（超大归档）在 31MB 上限内不会出现，直接拒绝而不是去解析扩展头
  if (eocd >= 20 && buf.readUInt32LE(eocd - 20) === 0x07064b50) throw corrupt();
  const totalEntries = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (cdOffset + cdSize > buf.length) throw corrupt();

  const entries: SafeZipEntry[] = [];
  const seen = new Set<string>();
  let entryCount = 0;
  let totalOriginal = 0;
  let ptr = cdOffset;

  for (let index = 0; index < totalEntries; index += 1) {
    entryCount += 1;
    if (entryCount > maxEntries) {
      throw new ImportError("压缩包条目过多", "IMPORT_ARCHIVE_TOO_LARGE", 413);
    }
    if (ptr + 46 > buf.length || buf.readUInt32LE(ptr) !== 0x02014b50) throw corrupt();
    const method = buf.readUInt16LE(ptr + 10);
    const compressedSize = buf.readUInt32LE(ptr + 20);
    const nameLen = buf.readUInt16LE(ptr + 28);
    const extraLen = buf.readUInt16LE(ptr + 30);
    const commentLen = buf.readUInt16LE(ptr + 32);
    const localHeaderOffset = buf.readUInt32LE(ptr + 42);
    const nameBytes = buf.subarray(ptr + 46, ptr + 46 + nameLen);
    ptr += 46 + nameLen + extraLen + commentLen;

    if (compressedSize === 0xffffffff || localHeaderOffset === 0xffffffff) throw corrupt();

    const rawName = decodeZipFileName(nameBytes);
    if (rawName.endsWith("/")) continue;
    const safe = safeArchivePath(rawName);
    const lower = safe.toLowerCase();
    if (seen.has(lower)) {
      throw new ImportError("压缩包包含大小写重名文件", "IMPORT_ARCHIVE_UNSAFE");
    }
    seen.add(lower);
    if (isSystemArchiveEntry(safe)) {
      warnings.push({ code: "IMPORT_IGNORED_SYSTEM_FILE", message: "已跳过系统文件", sourcePath: safe });
      continue;
    }
    // 不支持的条目一律不解压：连「伪装成小体积的炸弹」都没有机会进入内存
    if (options.allow && !options.allow(safe)) {
      if (options.warnUnsupported !== false) {
        warnings.push({ code: "IMPORT_IGNORED_UNSUPPORTED_ENTRY", message: "已跳过不支持的文件", sourcePath: safe });
      }
      continue;
    }

    if (localHeaderOffset + 30 > buf.length || buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) throw corrupt();
    const localNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > buf.length) throw corrupt();
    const compressed = buf.subarray(dataStart, dataEnd);

    let inflated: Buffer;
    if (method === 0) {
      if (compressed.length > MAX_IMPORT_ENTRY) {
        throw new ImportError("压缩包单文件解压后超过 32MB", "IMPORT_ARCHIVE_TOO_LARGE", 413);
      }
      inflated = Buffer.from(compressed);
    } else if (method === 8) {
      try {
        // 真实字节数才是裁决依据：超出上限立即终止，绝不按头字段放行
        inflated = inflateRawSync(compressed, { maxOutputLength: MAX_IMPORT_ENTRY + 1 });
      } catch (error) {
        if ((error as { code?: string }).code === "ERR_BUFFER_TOO_LARGE") {
          throw new ImportError("压缩包单文件解压后超过 32MB", "IMPORT_ARCHIVE_TOO_LARGE", 413);
        }
        throw corrupt();
      }
      if (inflated.length > MAX_IMPORT_ENTRY) {
        throw new ImportError("压缩包单文件解压后超过 32MB", "IMPORT_ARCHIVE_TOO_LARGE", 413);
      }
    } else {
      throw corrupt();
    }

    totalOriginal += inflated.length;
    if (totalOriginal > MAX_IMPORT_TEXT) {
      throw new ImportError("压缩包解压后内容超过安全上限", "IMPORT_ARCHIVE_TOO_LARGE", 413);
    }
    if (
      inflated.length >= ZIP_RATIO_MIN_BYTES &&
      compressedSize > 0 &&
      inflated.length / compressedSize > MAX_ZIP_RATIO
    ) {
      throw new ImportError("压缩包压缩比异常，已按 Zip Bomb 拒绝", "IMPORT_ZIP_BOMB", 413);
    }
    entries.push({ name: safe, bytes: new Uint8Array(inflated) });
  }

  if (!entries.length) throw new ImportError("压缩包中没有可导入的文本文件", "IMPORT_EMPTY");
  return { entries, warnings };
}

export function gunzipManuscript(bytes: Uint8Array): Uint8Array {
  if (bytes.length > MAX_IMPORT_FILE) {
    throw new ImportError("文件过大，最大支持 31MB", "IMPORT_FILE_TOO_LARGE", 413);
  }
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) {
    throw new ImportError("不是有效的 gzip 文件", "IMPORT_UNSUPPORTED_FORMAT");
  }
  let output: Uint8Array;
  try {
    output = gunzipSync(bytes, { maxOutputLength: MAX_IMPORT_TEXT });
  } catch {
    throw new ImportError("gzip 解压失败或解压后超过安全上限", "IMPORT_ARCHIVE_TOO_LARGE", 413);
  }
  if (output.length >= 262) {
    const marker = new TextDecoder("latin1").decode(output.subarray(257, 262));
    if (marker === "ustar") throw new ImportError("不支持 tar 归档，请解压后上传文本", "IMPORT_UNSUPPORTED_FORMAT");
  }
  return output;
}
