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
/* ---------- 四维分类与分级（v19） ---------- */
/** 来源类型：世界观内生行话 / 外部通用梗 / 传统典故 / 热点抽离的底层冲突结构。 */
export type MemeTaxonomySource = "argot" | "meme" | "allusion" | "trend_core";
/** 生命力分级：T0 原型级 → T4 表层损耗级。 */
export type MemeVitalityTier = "T0" | "T1" | "T2" | "T3" | "T4";
/** 修辞与触发机制（多选）。 */
export type MemeTriggerMechanism =
  | "phonetic"
  | "irony"
  | "double_entendre"
  | "register_clash"
  | "logic_break"
  | "scale_imbalance"
  | "intertextual";
/** 承载形态。 */
export type MemeCarrierForm =
  | "trope"
  | "construction"
  | "inworld_argot"
  | "allusion_easter"
  | "character_dynamic"
  | "action_motif";
/** 传播门槛分层：L1 全民通约 → L4 文本独占。 */
export type MemeAudienceLayer = "L1" | "L2" | "L3" | "L4";
/** 土著梗衍生引擎（可选）。 */
export type MemeOriginEngine = "taboo_evasion" | "work_compression" | "class_friction" | "trauma_humor";
/** 四阶段发酵；NULL = 入库待埋（严禁默认 seeded）。 */
export type MemeFermentationStage = "seeded" | "calibrated" | "inverted" | "recalled";
/** 去掉出处后的字面自洽度。 */
export type MemeLiteralTransparency = "high" | "medium" | "low";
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
  /* ---------- v19 四维坐标与土著梗发酵 ---------- */
  /** 来源类型（注意与同步源类型 MemeSourceKind 无关）。 */
  sourceKind?: MemeTaxonomySource;
  /** 生命力分级；NULL = 未分级（不触发 T3/T4 出戏预警）。 */
  vitalityTier?: MemeVitalityTier | null;
  triggerMechanisms?: MemeTriggerMechanism[];
  carrierForm?: MemeCarrierForm;
  /** 传播门槛；NULL = 未分级。 */
  audienceLayer?: MemeAudienceLayer | null;
  originEngine?: MemeOriginEngine | null;
  /** 允许自然使用该词的阶层/阵营标签。 */
  allowedFactions?: string[];
  /** 不该知晓或说出该词的阵营/角色限制。 */
  forbiddenFactions?: string[];
  /** 传播路径说明。 */
  propagationPath?: string;
  /** 四阶段发酵；缺省 = 入库待埋。 */
  fermentationStage?: MemeFermentationStage | null;
  literalTransparency?: MemeLiteralTransparency;
  /** 是否已剥离现代词皮、仅保留内核反差/结构。 */
  shellSwapReady?: boolean;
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
  /* ---------- v19 出场轨迹扩展（全部可空，兼容旧记录） ---------- */
  /** 当次出场所处的发酵阶段。 */
  fermentationStage?: MemeFermentationStage | null;
  /** 使用场景摘要。 */
  sceneSummary?: string | null;
  /** 关联角色。 */
  characters?: string[] | null;
  /** 复用的物理/动作/物件锚点。 */
  anchorDetail?: string | null;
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
