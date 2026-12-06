/**
 * 长篇写作确定性记忆引擎（Per-Book Derived Index）领域类型
 * 对应 books/<novelId>/memory.db 中的事件溯源账本、认知图谱、伏笔与摘要契约。
 */

export type MemoryChapterState =
  | "drafting"
  | "dirty"
  | "extracting"
  | "pending_review"
  | "verified";

export type MemoryDirtyReason =
  | "self_edited"
  | "upstream_cascade"
  | "manual_mark"
  | "chapter_reordered";

export type MemoryEntityType =
  | "character"
  | "location"
  | "item"
  | "faction"
  | "concept";

export type MemoryDiffStatus =
  | "proposed"
  | "verified"
  | "superseded"
  | "rejected";

export type MemoryEntityAccessType = "read" | "write" | "mentioned";

export type MemoryFactStatus = "active" | "obsolete" | "superseded" | "withdrawn";

export type MemoryKnowledgeSourceType =
  | "initial"
  | "witnessed"
  | "heard"
  | "deduced"
  | "document";

export type MemoryKnowledgeConfidence = "certain" | "suspected" | "misinformed";

export type MemoryKnowledgeStatus =
  | "proposed"
  | "verified"
  | "retracted"
  | "active"
  | "superseded"
  | "withdrawn";

export type MemoryEntrySource = "llm" | "manual";

export type MemoryHookState = "open" | "triggered" | "closed" | "abandoned";

export type MemoryHookPriority = "low" | "normal" | "high";

export type MemorySummaryLevel = "chapter" | "arc" | "volume";

export type MemorySummaryStatus = "draft" | "verified" | "stale";

export type MemoryEntityOpKind = "set" | "merge" | "append" | "remove" | "delete";

export type MemoryOpPreconditionKind =
  | "eq"
  | "ne"
  | "in"
  | "not_in"
  | "contains"
  | "not_contains"
  | "exists"
  | "absent";

export interface MemoryOpPrecondition {
  entity: {
    id: string;
    field: string;
  };
  op: MemoryOpPreconditionKind;
  value?: unknown;
}

export interface MemoryEntityOp {
  op: MemoryEntityOpKind;
  entity_id: string;
  field: string;
  old?: unknown;
  new?: unknown;
  value?: unknown;
  evidence?: string;
  requires?: MemoryOpPrecondition[];
}

export interface MemoryChapterRecord {
  id: string;
  seqOrder: number;
  volumeNo: number;
  title: string;
  filePath: string;
  contentHash: string;
  wordCount: number;
  inStoryTimeStart: string | null;
  inStoryTimeEnd: string | null;
  state: MemoryChapterState;
  dirtyReason: MemoryDirtyReason | string | null;
  lockedByJobId: string | null;
  verifiedAt: string | null;
  updatedAt: string;
}

export interface MemoryEntityRecord {
  id: string;
  type: MemoryEntityType;
  name: string;
  aliases: string[];
  l1DocPath: string | null;
  baseState: Record<string, unknown>;
  isArchived: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface MemoryChapterDiffRecord {
  id: string;
  chapterId: string;
  seqOrder: number;
  diffVersion: number;
  diffSeq?: number;
  sourceContentHash: string;
  status: MemoryDiffStatus;
  timeCursorDelta: string | null;
  entityOps: MemoryEntityOp[];
  rawLlmOutput: unknown | null;
  createdAt: string;
  reviewedAt: string | null;
}

export interface MemoryDiffEntityRef {
  chapterId: string;
  entityId: string;
  seqOrder: number;
  accessType: MemoryEntityAccessType;
}

export interface MemoryFactRecord {
  id: string;
  code: string | null;
  summary: string;
  isSecret: boolean;
  originChapterId: string | null;
  originSeqOrder: number;
  status: MemoryFactStatus;
  source?: MemoryEntrySource | string;
  originRunId?: string | null;
  supersededBy?: string | null;
  createdAt: string;
}

export interface MemoryKnowledgeEdgeRecord {
  id: string;
  characterId: string;
  factId: string;
  chapterId: string | null;
  seqOrder: number;
  sinceChapterId?: string | null;
  untilChapterId?: string | null;
  untilSeqOrder?: number | null;
  sourceType: MemoryKnowledgeSourceType;
  confidence: MemoryKnowledgeConfidence;
  sourceEntityId: string | null;
  evidenceExcerpt: string | null;
  status: MemoryKnowledgeStatus;
  supersededBy?: string | null;
  source?: MemoryEntrySource | string;
  originRunId?: string | null;
  createdAt: string;
}

export interface MemoryHookRecord {
  id: string;
  title: string;
  description: string;
  plantedChapterId: string;
  plantedSeqOrder: number;
  targetArc: string | null;
  expectedPayoffSeq: number | null;
  state: MemoryHookState;
  closedChapterId: string | null;
  closedSeqOrder: number | null;
  priority: MemoryHookPriority;
  updatedAt: string;
}

export interface MemorySummaryRecord {
  id: string;
  level: MemorySummaryLevel;
  startSeq: number;
  endSeq: number;
  chapterId: string | null;
  content: string;
  tokenEstimate: number;
  status: MemorySummaryStatus;
  updatedAt: string;
}

export interface MemoryChapterSearchHit {
  chapterId: string;
  seqOrder: number;
  title: string;
  snippet: string;
  matchMode: "fts5" | "like";
}

export interface WorldLedgerSnapshot {
  targetSeq: number;
  timeCursor: string | null;
  entities: Record<string, Record<string, unknown>>;
  appliedDiffCount: number;
  preconditionViolations?: MemoryReplayPreconditionViolation[];
}

export interface MemoryReplayPreconditionViolation {
  chapterId: string;
  seqOrder: number;
  diffId: string;
  opIndex: number;
  op: MemoryEntityOp;
  failedPrecondition: MemoryOpPrecondition;
  actualValue: unknown;
  reason: string;
}

export type MemoryConflictType =
  | "replay_precondition"
  | "knowledge_time_inverted"
  | "knowledge_state_overlap"
  | "foreshadow_time_inverted"
  | "manual_entry_conflict"
  | "reextraction_mismatch";

export type MemoryConflictSeverity = "info" | "warn" | "error";

export type MemoryConflictResolution = "open" | "keep_new" | "keep_old" | "manual" | "ignored";

export interface MemoryConflictRecord {
  id: string;
  conflictType: MemoryConflictType;
  severity: MemoryConflictSeverity;
  chapterId: string | null;
  entityId: string | null;
  targetTable: string | null;
  targetId: string | null;
  summary: string;
  existing: unknown | null;
  candidate: unknown | null;
  resolution: MemoryConflictResolution;
  resolutionNote: string | null;
  detectedAt: string;
  resolvedAt: string | null;
}

export type MemoryChangeLogAction =
  | "insert"
  | "keep"
  | "update"
  | "withdraw"
  | "supersede"
  | "manual_conflict"
  | "resolve_conflict";

export interface MemoryChangeLogEntry {
  id: string;
  runId: string | null;
  chapterId: string | null;
  targetTable: string;
  targetId: string;
  action: MemoryChangeLogAction;
  before: unknown | null;
  after: unknown | null;
  note: string | null;
  createdAt: string;
}

export interface MemoryConflictGateStatus {
  blocked: boolean;
  unresolvedCount: number;
  threshold: number;
  orderConflictCount: number;
  errorCount: number;
}

export interface MemoryReconcileItem {
  key: string;
  targetTable: "facts" | "knowledge_edges" | "hooks";
  action: "keep" | "update" | "withdraw" | "insert" | "manual_conflict";
  existingId?: string;
  label: string;
  isManualProtected?: boolean;
  before?: unknown;
  after?: unknown;
  reason?: string;
}

export interface MemoryReconcilePreview {
  chapterId: string;
  isReextraction: boolean;
  summary: {
    keep: number;
    update: number;
    withdraw: number;
    insert: number;
    manualConflicts: number;
  };
  items: MemoryReconcileItem[];
}

export interface CharacterKnownFact {
  id: string;
  summary: string;
  sourceType: MemoryKnowledgeSourceType;
  confidence: MemoryKnowledgeConfidence;
  seqOrder: number;
  evidenceExcerpt?: string | null;
}

export interface CharacterBlindSpot {
  id: string;
  summary: string;
}

export interface CharacterEpistemicView {
  characterId: string;
  targetSeq: number;
  knownFacts: CharacterKnownFact[];
  misinformedFacts: CharacterKnownFact[];
  blindSpots: CharacterBlindSpot[];
}

export interface RelevantHookItem {
  id: string;
  title: string;
  description: string;
  state: MemoryHookState;
  expectedPayoffSeq: number | null;
  priority: MemoryHookPriority;
}

export interface MemoryLedgerManifest {
  version: 1;
  novelId: string;
  exportedAt: string;
  chapterOrder: string[];
}

export interface MemoryLedgerHookEntry extends MemoryHookRecord {
  entityIds: string[];
}

export interface MemoryChapterLedgerDiffEntry {
  id: string;
  diffVersion: number;
  diffSeq?: number;
  sourceContentHash: string;
  status: MemoryDiffStatus;
  timeCursorDelta: string | null;
  entityOps: MemoryEntityOp[];
  rawLlmOutput: unknown | null;
  createdAt: string;
  reviewedAt: string | null;
}

export interface MemoryChapterLedgerEdgeEntry {
  id: string;
  characterId: string;
  factId: string;
  sinceChapterId?: string | null;
  untilChapterId?: string | null;
  untilSeqOrder?: number | null;
  sourceType: MemoryKnowledgeSourceType;
  confidence: MemoryKnowledgeConfidence;
  sourceEntityId: string | null;
  evidenceExcerpt: string | null;
  status: MemoryKnowledgeStatus;
  supersededBy?: string | null;
  source?: MemoryEntrySource | string;
  originRunId?: string | null;
  createdAt: string;
}

export interface MemoryChapterLedgerRefEntry {
  entityId: string;
  accessType: MemoryEntityAccessType;
}

export interface MemoryChapterLedgerFile {
  chapterId: string;
  seqOrder: number;
  contentHash: string;
  state: MemoryChapterState;
  dirtyReason: MemoryDirtyReason | string | null;
  verifiedAt: string | null;
  inStoryTimeStart: string | null;
  inStoryTimeEnd: string | null;
  updatedAt: string;
  diffs: MemoryChapterLedgerDiffEntry[];
  entityRefs: MemoryChapterLedgerRefEntry[];
  knowledgeEdges: MemoryChapterLedgerEdgeEntry[];
}

export interface MemoryRebuildReport {
  novelId: string;
  rebuiltChapters: number;
  rebuiltEntities: number;
  rebuiltFacts: number;
  rebuiltHooks: number;
  rebuiltSummaries: number;
  rebuiltDiffs: number;
  rebuiltEdges: number;
  rebuiltAliases?: number;
  rebuiltExtractionRuns?: number;
  rebuiltConflicts?: number;
  rebuiltChangeLogs?: number;
  ftsRowCount: number;
  externalEditedCount: number;
  externalEditedChapterIds: string[];
  unchangedMainChapterIds: string[];
  syncedMainChapterIds: string[];
  createdMainChapterIds: string[];
  reanchoredLocks: Array<{
    chapterId: string;
    active: number;
    stale: number;
    newlyStaleCount: number;
  }>;
}

export interface BackupMemoryFileEntry {
  relativePath: string;
  content: string;
  sha256: string;
}

export interface BackupMemoryBookPayload {
  novelId: string;
  files: BackupMemoryFileEntry[];
}

export interface MemoryContextCapsule {
  id: string;
  layer: "L1" | "L2" | "L3" | "L4";
  label: string;
  tokens: number;
  removable: boolean;
  included: boolean;
  trimmed: boolean;
  excludedByUser: boolean;
  reason?: string;
}

export interface MemoryContextOverflowWarning {
  code: "L2_EXCEEDS_CAP";
  severity: "critical";
  usedTokens: number;
  hardCapTokens: number;
}

export type MemoryExtractionRunStatus = "running" | "succeeded" | "failed" | "superseded";

export interface MemoryExtractionRunRecord {
  id: string;
  chapterId: string;
  contentHash: string;
  promptVersion: string;
  model: string;
  status: MemoryExtractionRunStatus;
  tokensIn: number | null;
  tokensOut: number | null;
  reviewDurationMs: number | null;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export type MemoryRiskLevel = "high" | "medium" | "low";

export interface MemoryEvidencePosition {
  start: number;
  end: number;
  paragraphIndex: number;
}

export interface MemoryEvidenceAnchor {
  quote: string;
  paragraph_index?: number;
  context_before?: string;
  evidenceStart?: number;
  evidenceEnd?: number;
  candidateOffsets?: MemoryEvidencePosition[];
  ambiguous?: boolean;
}

export type MemoryAliasEntityType = MemoryEntityType | "setting";

export interface MemoryAliasRecord {
  id: string;
  entityType: MemoryAliasEntityType;
  entityId: string;
  aliasText: string;
  charLen: number;
  isPrimary: boolean;
  isGeneric: boolean;
  isStopword: boolean;
  requireCooccurrence: boolean;
  minTriggerLen: number;
  weight: number;
  createdAt: string;
}

export type MemoryZoneId = "A" | "B" | "C" | "D";

export interface MemoryZoneAssembly {
  zone: MemoryZoneId;
  cacheable: boolean;
  tokens: number;
  content: string;
  itemIds: string[];
}

export interface MemorySpilloverBudget {
  contextWindow: number;
  maxOutputTokens: number;
  h1: number;
  h2: number;
  hardCapTokens: number;
  budgetRatioCap: number;
  budgetAbsCap: number;
  zoneATokens: number;
  fixedTokens: number;
  reserveTokens: number;
  poolAfterReserve: number;
  bMin: number;
  cMin: number;
  dMin: number;
  bUsed: number;
  cUsed: number;
  dUsed: number;
  spilloverFromB: number;
  spilloverFromD: number;
  spilloverTotal: number;
  cCap: number;
  totalUsed: number;
  headroomUnused: number;
}

export interface MemoryDroppedContextItem {
  itemId: string;
  zone: MemoryZoneId;
  priority: number;
  tokens: number;
  reason: string;
  rankInZone: number;
}

export interface MemoryRetrievalTraceEntry {
  entityType: MemoryAliasEntityType;
  entityId: string;
  entityName: string;
  matchedBy: "alias" | "short_alias_fallback" | "explicit_ref";
  aliasText: string;
  cooccurrenceWith: string | null;
  score: number;
  zone: MemoryZoneId;
}

export type MemoryContextWarning =
  | { code: "ZONE_QUOTA_TRUNCATED"; zone: MemoryZoneId; droppedCount: number }
  | { code: "UNREGISTERED_TERMS"; terms: string[] }
  | { code: "L2_EXCEEDS_CAP"; usedTokens: number; hardCapTokens: number };

export interface AssembledMemoryContext {
  targetSeq: number;
  contextWindow: number;
  rawWindow20Percent: number;
  hardCapTokens: number;
  usedTokens: number;
  usagePercent: number;
  overflowWarning: MemoryContextOverflowWarning | null;
  staleArcRanges: Array<{ startSeq: number; endSeq: number }>;
  capsules: MemoryContextCapsule[];
  systemConstraintBlock: string;
  contextBlocksMarkdown: string;
  mode?: "chapter_write" | "local_rewrite";
  staticZoneVersion?: number;
  cachePrefixTokens?: number;
  zones?: {
    A: MemoryZoneAssembly;
    B: MemoryZoneAssembly;
    C: MemoryZoneAssembly;
    D: MemoryZoneAssembly;
  };
  budget?: MemorySpilloverBudget;
  dropped?: MemoryDroppedContextItem[];
  retrievalTrace?: MemoryRetrievalTraceEntry[];
  warnings?: MemoryContextWarning[];
}

/** 沉浸态正文实体 Hover 浮卡数据（由 /api/memory/snapshot 一次性下发，0 额外请求） */
export interface EntityHoverEntry {
  id: string;
  type: MemoryEntityType;
  name: string;
  aliases: string[];
  location: string | null;
  condition: string | null;
  inventory: string[];
  extra: Record<string, unknown>;
  epistemic?: {
    knownFacts: Array<{ id: string; summary: string; confidence: MemoryKnowledgeConfidence; sourceType: MemoryKnowledgeSourceType; seqOrder: number }>;
    misinformedFacts: Array<{ id: string; summary: string; sourceType: MemoryKnowledgeSourceType; seqOrder: number; evidenceExcerpt?: string | null }>;
    blindSpots: Array<{ id: string; summary: string }>;
  };
}
