/**
 * 热梗库 / 灵感 / 审计 / 存证 / 试读 / 搜索 / 系统信息 领域类型
 */
import type { ID } from "./novel";

export interface GoldenSnippet {
  id: string;
  tag: string;
  text: string;
  createdAt: string;
}

/* ============================== 热梗库 ============================== */

export type MemeIntensity = "light" | "medium" | "heavy";
export type MemeAdaptation = "auto" | "direct" | "adapted";

export interface MemeConfig {
  /** 热梗模块总开关；默认关闭，按需点亮。 */
  enabled: boolean;
  defaultIntensity: MemeIntensity;
  defaultAdaptation: MemeAdaptation;
  /** 未手动选梗时，是否允许按冷却窗口本地自动择梗。 */
  autoSelect: boolean;
  /** 默认冷却天数；单条梗可覆盖。 */
  cooldownDays: number;
  /** 注入提示词的最大字符预算。 */
  promptBudget: number;
  /** 五平台实时抓取配置（默认关闭，确保冷启动 0 外部请求）。 */
  liveSync?: {
    enabled: boolean;
    syncIntervalMinutes: number;
    retentionDays: number;
  };
}

export type MemePlatform = "bilibili" | "weibo" | "zhihu" | "douyin" | "tieba" | "custom";
export type MemeSourceKind = "builtin" | "rss" | "custom_json";
export type MemeLifecycle = "active" | "archived";
export type MemeHistoryCategory = "trending" | "historical_internet" | "historical_idiom" | "manual";
export type MemeHistoryGroup = "internet_2010s" | "trending_2020_2025" | "ancient_idiom" | "webnovel_trope";

export interface MemeEnrichedCard {
  meaning: string;
  usageContext: string;
  sampleDialogue: string;
  genreTags: string[];
}

export interface MemeHistoryCatalogItem {
  id: string;
  title: string;
  summary: string;
  era: string;
  category: MemeHistoryCategory;
  group: MemeHistoryGroup;
  genreTags: string[];
  usageContext: string;
  sampleDialogue: string;
  alreadyImported?: boolean;
}

export interface MemeLiveSyncSourcePublic {
  id: string;
  name: string;
  platform: MemePlatform;
  kind: MemeSourceKind;
  enabled: boolean;
  primaryUrl: string;
  fallbackUrl: string | null;
  historyArchiveUrl?: string | null;
  hasCookie: boolean;
  lastSyncAt: string | null;
  lastError: string | null;
}

export interface MemeLiveSyncSourceResult {
  sourceId: string;
  platform: MemePlatform;
  ok: boolean;
  usedFallback: boolean;
  cached304: boolean;
  statusCode?: number;
  itemCount: number;
  error?: string;
}

export interface MemeLiveSyncStatusSummary {
  liveSyncEnabled: boolean;
  syncIntervalMinutes: number;
  retentionDays: number;
  archivePoolLimit?: number;
  lastSyncAt: string | null;
  sources: MemeLiveSyncSourcePublic[];
}

export interface Meme {
  id: ID;
  /** NULL = 全局热梗库；非空 = 单书专属梗。 */
  novelId: ID | null;
  phrase: string;
  normalizedPhrase: string;
  category: string;
  tags: string[];
  tone: string;
  intensity: MemeIntensity;
  adaptation: MemeAdaptation;
  cooldownDays: number;
  enabled: boolean;
  /** 纯文本来源说明，严禁 URL。 */
  source: string;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** 由 meme_usages 聚合，非表字段。 */
  lastUsedAt?: string | null;
  usageCount?: number;
  /** M-1 实时抓取扩展字段（存储在本地隔离元数据，不破坏 SCHEMA_VERSION = 18）。 */
  platforms?: MemePlatform[];
  dedupKey?: string;
  heatScore?: number;
  pinned?: boolean;
  muted?: boolean;
  firstSeenAt?: string;
  lastSeenAt?: string;
  sourceUrl?: string;
  summary?: string;
  isLiveSync?: boolean;
  enrichedCard?: MemeEnrichedCard;
  /** M-2 历史归档与年代分类元数据（同样隔离在本地元数据，向后兼容老数据）。 */
  lifecycle?: MemeLifecycle;
  era?: string;
  historyCategory?: MemeHistoryCategory;
  firstSeenDate?: string;
  lastSeenDate?: string;
}

export interface MemeSubscription {
  novelId: ID;
  category: string;
  enabled: boolean;
  updatedAt: string;
}

export interface MemeUsage {
  id: ID;
  novelId: ID;
  chapterId: ID | null;
  chapterNum: number;
  memeId: ID;
  source: "manual" | "ai";
  mode: "direct" | "adapted";
  phraseUsed: string;
  runId: string | null;
  changeId: string | null;
  createdAt: string;
}

/** 交给 AI 的结构化用梗指令。 */
export interface MemeInjection {
  ids: string[];
  intensity?: MemeIntensity;
  adaptation?: MemeAdaptation;
  characterId?: ID | null;
}

export interface StyleDnaConfig {
  summary: string;
  forbiddenWords: string[];
}

export interface SparkNote {
  id: string;
  novelId: string | null;
  chapterId: string | null;
  content: string;
  source: "manual" | "voice" | "import";
  status: "inbox" | "converted" | "done";
  createdAt: string;
  updatedAt: string;
}

export interface AiPricing {
  /** Undefined means not configured; zero explicitly permits free cached input. */
  cachedInputPerMillion?: number | null;
  inputPerMillion: number;
  outputPerMillion: number;
}

export interface ImportChapterDraft {
  title: string;
  content: string;
  volumeTitle?: string;
}

/* ============================== 审计 / 存证 / 试读 ============================== */

export type AuditSeverity = "info" | "warning" | "critical";
export type AuditFindingStatus = "open" | "resolved" | "dismissed";
export type AuditFindingKind = "continuity" | "timeline" | "foreshadow" | "spoiler" | "setting" | "character";

export interface AuditEvidence {
  sourceId: string;
  sourceTitle: string;
  quote: string;
  chapterId?: string;
}

export interface AuditFinding {
  id: string;
  chapterId: string | null;
  kind: AuditFindingKind;
  code: string;
  params: Record<string, string | number>;
  severity: AuditSeverity;
  confidence: number;
  title: string;
  detail: string;
  suggestion: string;
  evidence: AuditEvidence[];
  status: AuditFindingStatus;
}

export interface AuditReport {
  id: string;
  novelId: string;
  chapterId: string | null;
  title: string;
  status: "running" | "complete" | "partial" | "aborted" | "error";
  source: "rules" | "model" | "mixed";
  summary: string;
  findings: AuditFinding[];
  provider: string;
  model: string;
  inputFingerprint: string;
  error: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProvenanceManifestData {
  version: 1;
  canonicalization: "yanfield-text-v1";
  hashAlgorithm: "SHA-256";
  novelId: string;
  chapterId: string;
  chapterTitle: string;
  versionId: string | null;
  sequence: number;
  contentHash: string;
  previousHash: string | null;
  createdAt: string;
  sourceUpdatedAt: string;
  wordCount: number;
}

export interface ProvenanceManifest {
  id: string;
  novelId: string;
  chapterId: string;
  versionId: string | null;
  sequence: number;
  contentHash: string;
  previousHash: string | null;
  manifestHash: string;
  manifest: ProvenanceManifestData;
  contentText: string;
  createdAt: string;
}

export type ReaderCommentStatus = "open" | "resolved";

export interface ReaderComment {
  id: string;
  novelId: string;
  chapterId: string;
  parentId: string | null;
  startOffset: number;
  endOffset: number;
  quote: string;
  body: string;
  authorName: string;
  externalId: string | null;
  contentHash: string;
  anchorState: "valid" | "stale";
  status: ReaderCommentStatus;
  createdAt: string;
  updatedAt: string;
}

export interface TrialParagraph {
  index: number;
  startOffset: number;
  endOffset: number;
  /** sha256(normalizeParagraph(text)) */
  hash: string;
}

export interface TrialChapter {
  id: string;
  title: string;
  contentHtml: string;
  contentText: string;
  contentHash: string;
  /** Trial protocol v2; v1 packs omit this field. */
  paragraphs?: TrialParagraph[];
}

export interface TrialComment {
  id: string;
  chapterId: string;
  parentId: string | null;
  startOffset: number;
  endOffset: number;
  quote: string;
  body: string;
  authorName: string;
  status: ReaderCommentStatus;
  createdAt: string;
  /** Trial protocol v2 relocation hints; v1 comments omit them. */
  paragraphIndex?: number;
  paragraphHash?: string;
  prefix?: string;
  suffix?: string;
}

export interface TrialCommentImport {
  format: "yanfield-comments";
  version: 1 | 2;
  novelId: string;
  exportedAt: string;
  comments: TrialComment[];
}

export interface TrialPack {
  format: "yanfield-trial";
  version: 1 | 2;
  novelId: string;
  title: string;
  exportedAt: string;
  chapters: TrialChapter[];
}

export interface SearchResult {
  type: "novel" | "chapter" | "character" | "world" | "location" | "archive" | "foreshadow";
  id: ID;
  novelId: ID;
  title: string;
  snippet: string;
  chapterId?: ID;
}

/** GET /api/system：运行环境信息 */
export interface SystemInfo {
  version: string;
  schemaVersion: number;
  workspaceRevision: string;
  secretStorageMode: "os_keychain" | "local_encrypted_vault" | "env_master_key" | "host_env";
  dbPath: string;
  dataDir: string;
  customDbPath: boolean;
  unrecoverableLegacyCredentials?: number;
}
