/** 压缩文稿导入的解析侧 DTO 与安全错误。 */

import type { ImportChapterDraft } from "@/lib/types";

export type ImportFormat = "txt" | "md" | "zip" | "gz" | "epub" | "docx";
export type ImportEncoding = "utf-8" | "utf-16le" | "utf-16be" | "gb18030" | "mixed";

export type ImportErrorCode =
  | "IMPORT_FILE_TOO_LARGE"
  | "IMPORT_UNSUPPORTED_FORMAT"
  | "IMPORT_EMPTY"
  | "IMPORT_ENCODING_FAILED"
  | "IMPORT_BINARY_CONTENT"
  | "IMPORT_INVALID_REGEX"
  | "IMPORT_ARCHIVE_UNSAFE"
  | "IMPORT_ARCHIVE_TOO_LARGE"
  | "IMPORT_ZIP_BOMB"
  | "IMPORT_TOO_MANY_CHAPTERS"
  | "IMPORT_XML_UNSAFE"
  | "IMPORT_DOCX_INVALID"
  | "IMPORT_EPUB_INVALID"
  | "IMPORT_TARGET_VOLUME_NOT_FOUND"
  | "IMPORT_TARGET_VOLUME_CONFLICT"
  | "IMPORT_APPLY_INVALID"
  | "IMPORT_APPLY_TOO_LARGE"
  | "ZIP_INVALID"
  | "ZIP_EMPTY"
  | "ZIP_SLIP_REJECTED"
  | "ZIP_BOMB_REJECTED"
  | "ZIP_APPLY_INVALID"
  | "ZIP_ANALYSIS_EXPIRED"
  | "ZIP_APPLY_EMPTY"
  | "ZIP_TARGET_BOOK_NOT_FOUND";

export class ImportError extends Error {
  readonly code: ImportErrorCode;
  readonly status: number;
  readonly details?: Record<string, unknown>;

  constructor(message: string, code: ImportErrorCode, status = 400, details?: Record<string, unknown>) {
    super(message);
    this.name = "ImportError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export interface ImportWarning {
  code: string;
  message: string;
  sourcePath?: string;
}

export interface ImportPreviewChapter extends ImportChapterDraft {
  /** 源归档内路径，仅用于预览排查。 */
  sourcePath?: string;
}

export interface ImportPreviewStats {
  chapters: number;
  volumes: number;
  textBytes: number;
}

export interface ImportPreviewResult {
  format: ImportFormat;
  encoding: ImportEncoding;
  fileName: string;
  total: number;
  chapters: ImportPreviewChapter[];
  warnings: ImportWarning[];
  stats: ImportPreviewStats;
}

export interface ImportApplyChapter {
  title: string;
  content: string;
  volumeTitle?: string;
}

export interface ImportApplyNewNovel {
  title: string;
  genre?: string;
  synopsis?: string;
}

export interface ImportApplyRequest {
  novelId?: string | null;
  newNovel?: ImportApplyNewNovel;
  chapters: ImportApplyChapter[];
  volumeTitle?: string;
  targetVolumeId?: string | null;
}
