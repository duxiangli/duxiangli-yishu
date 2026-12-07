/**
 * I-1 `.zip` 书稿工程导入与 AI 智能分拣共享类型（纯类型定义，前后端共用）。
 */

export type ZipItemCategory =
  | "chapter"
  | "outline"
  | "setting"
  | "dossier"
  | "narrative"
  | "ignore";

export type ZipAnalysisMode = "ai" | "rule_only";

export type ZipDossierEntityType = "character" | "faction" | "location" | "item";

export type ZipOutlineScope = "book" | "volume" | "chapter";

export interface ZipSkippedFile {
  path: string;
  reason: string;
}

export interface ZipAnalyzedItemFields {
  // chapter
  volumeTitle?: string;
  chapterSummary?: string;
  // outline
  outlineScope?: ZipOutlineScope;
  linkedChapterHint?: string;
  // setting
  settingCategory?: string;
  tags?: string[];
  // dossier
  entityType?: ZipDossierEntityType;
  aliases?: string[];
  role?: string;
  gender?: string;
  identity?: string;
  traits?: string;
  bio?: string;
  secrets?: string;
  relationships?: string[];
  // narrative
  narrativeKind?: "style" | "foreshadow" | "reference" | "pov";
  foreshadows?: Array<{ title: string; description: string }>;
}

export interface ZipAnalyzedItem {
  itemId: string;
  sourcePath: string;
  sourceExt: string;
  category: ZipItemCategory;
  confidence: number;
  lowConfidence: boolean;
  included: boolean;
  title: string;
  volumeTitle?: string;
  order: number;
  previewText: string;
  wordCount: number;
  /** 仅服务端保留用于落盘，预览返回时可选裁剪。 */
  rawText?: string;
  renderedHtml?: string;
  reason: string;
  fields: ZipAnalyzedItemFields;
}

export interface ZipAnalysisCounts {
  chapters: number;
  volumes: number;
  outlines: number;
  settings: number;
  dossiers: number;
  narrative: number;
  ignored: number;
}

export interface ZipAnalysisSummary {
  counts: ZipAnalysisCounts;
  lowConfidenceItemIds: string[];
  usedAi: boolean;
  aiFallbackReason?: string;
  suggestedBookTitle: string;
}

export interface ZipAnalysisPreview {
  analysisId: string;
  fileName: string;
  mode: ZipAnalysisMode;
  expiresAt: string;
  summary: ZipAnalysisSummary;
  items: ZipAnalyzedItem[];
  skippedFiles: ZipSkippedFile[];
  warnings: string[];
}

export interface ZipApplyOverride {
  itemId: string;
  category?: ZipItemCategory;
  included?: boolean;
  title?: string;
  volumeTitle?: string;
  order?: number;
  fields?: Partial<ZipAnalyzedItemFields>;
}

export interface ZipApplyRequest {
  analysisId: string;
  targetMode: "new_book" | "merge_book";
  targetBookId?: string;
  bookTitle?: string;
  overrides?: ZipApplyOverride[];
}

export interface ZipApplyResult {
  bookId: string;
  bookTitle: string;
  counts: {
    chapters: number;
    volumes: number;
    outlines: number;
    settings: number;
    dossiers: number;
    narrative: number;
    memoryEntities: number;
  };
}
