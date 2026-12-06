/**
 * 无循环依赖的纯磁盘双轨落盘层（chapters/*.md、bible/*.md、ledger/*.json）
 * 严格不依赖 src/yanfield/lib/repo/* 与 src/yanfield/lib/db/index.ts，供状态机、记忆仓储与主库仓储安全调用。
 */
import fs from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import type {
  Character,
  Location,
  MemoryAliasEntityType,
  MemoryAliasRecord,
  MemoryChangeLogAction,
  MemoryChangeLogEntry,
  MemoryChapterLedgerDiffEntry,
  MemoryChapterLedgerEdgeEntry,
  MemoryChapterLedgerFile,
  MemoryChapterLedgerRefEntry,
  MemoryChapterState,
  MemoryConflictRecord,
  MemoryConflictResolution,
  MemoryConflictSeverity,
  MemoryConflictType,
  MemoryEntityAccessType,
  MemoryEntityOp,
  MemoryEntityRecord,
  MemoryEntityType,
  MemoryExtractionRunRecord,
  MemoryExtractionRunStatus,
  MemoryFactRecord,
  MemoryHookPriority,
  MemoryHookState,
  MemoryKnowledgeConfidence,
  MemoryKnowledgeSourceType,
  MemoryKnowledgeStatus,
  MemoryLedgerHookEntry,
  MemoryLedgerManifest,
  MemorySummaryLevel,
  MemorySummaryRecord,
  MemorySummaryStatus,
  WorldSetting,
} from "@/lib/types";
import { bookMemoryDir, getBookMemoryDb, memoryNowIso } from "./db";
import { assertSafeId, atomicWriteJsonFile, atomicWriteTextFile, resolveWithinRoot } from "./fs-safe";
import {
  hashMemoryText,
  parseBibleMarkdown,
  serializeBibleMarkdown,
  serializeChapterMarkdown,
} from "./markdown";

const ALL_ENTITY_TYPES: readonly MemoryEntityType[] = [
  "character",
  "location",
  "item",
  "faction",
  "concept",
];

function listRegularFiles(dirPath: string): string[] {
  if (!fs.existsSync(dirPath)) return [];
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && !entry.isSymbolicLink())
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));
}

export function chapterFileName(seqOrder: number, chapterId: string): string {
  const safeChap = assertSafeId(chapterId, "chapterId");
  const safeSeq = Math.max(1, Math.trunc(seqOrder));
  return `${String(safeSeq).padStart(4, "0")}-${safeChap}.md`;
}

export function bibleFileName(type: MemoryEntityType, entityId: string): string {
  const safeEntity = assertSafeId(entityId, "entityId");
  return `${type}-${safeEntity}.md`;
}

/**
 * 原子写入单章 Markdown（books/<novelId>/chapters/0001-<chapterId>.md），并清理旧序号同名残留。
 */
export function writeChapterMarkdown(
  novelId: string,
  chapter: {
    id: string;
    seqOrder: number;
    volumeNo: number;
    title: string;
    contentHash?: string;
    inStoryTimeStart?: string | null;
    inStoryTimeEnd?: string | null;
    bodyText: string;
  },
): string {
  const bookDir = bookMemoryDir(novelId);
  const chaptersDir = resolveWithinRoot(bookDir, "chapters");
  const safeChapId = assertSafeId(chapter.id, "chapterId");
  const fileName = chapterFileName(chapter.seqOrder, safeChapId);
  const target = resolveWithinRoot(chaptersDir, fileName);
  const cleanBody = chapter.bodyText.replace(/\r\n/g, "\n").trim();
  const contentHash = chapter.contentHash || hashMemoryText(cleanBody);

  const md = serializeChapterMarkdown({
    id: safeChapId,
    seqOrder: Math.max(1, Math.trunc(chapter.seqOrder)),
    volumeNo: Math.max(1, Math.trunc(chapter.volumeNo || 1)),
    title: chapter.title,
    contentHash,
    inStoryTimeStart: chapter.inStoryTimeStart ?? null,
    inStoryTimeEnd: chapter.inStoryTimeEnd ?? null,
    bodyText: cleanBody,
  });

  if (fs.existsSync(chaptersDir)) {
    for (const existingName of listRegularFiles(chaptersDir)) {
      if (existingName !== fileName && existingName.endsWith(`-${safeChapId}.md`)) {
        fs.rmSync(resolveWithinRoot(chaptersDir, existingName), { force: true });
      }
    }
  }

  atomicWriteTextFile(target, md);
  return `chapters/${fileName}`;
}

export function removeChapterMarkdown(novelId: string, chapterId: string): void {
  const bookDir = bookMemoryDir(novelId);
  const chaptersDir = resolveWithinRoot(bookDir, "chapters");
  const safeChapId = assertSafeId(chapterId, "chapterId");
  if (!fs.existsSync(chaptersDir)) return;
  for (const existingName of listRegularFiles(chaptersDir)) {
    if (existingName.endsWith(`-${safeChapId}.md`)) {
      fs.rmSync(resolveWithinRoot(chaptersDir, existingName), { force: true });
    }
  }
}

/**
 * 原子写入单个 L1 静态设定卡（books/<novelId>/bible/<type>-<entityId>.md）。
 */
export function writeBibleEntityMarkdown(
  novelId: string,
  entity: {
    id: string;
    type: MemoryEntityType;
    name: string;
    aliases?: string[];
    isArchived?: boolean;
    baseState?: Record<string, unknown>;
    createdAt?: string;
    updatedAt?: string;
  },
  profileMarkdown = "",
): string {
  const bookDir = bookMemoryDir(novelId);
  const bibleDir = resolveWithinRoot(bookDir, "bible");
  const safeEntityId = assertSafeId(entity.id, "entityId");
  const fileName = bibleFileName(entity.type, safeEntityId);
  const target = resolveWithinRoot(bibleDir, fileName);

  const md = serializeBibleMarkdown({
    id: safeEntityId,
    type: entity.type,
    name: entity.name,
    aliases: entity.aliases ?? [],
    isArchived: Boolean(entity.isArchived),
    baseState: entity.baseState ?? {},
    createdAt: entity.createdAt,
    updatedAt: entity.updatedAt,
    bodyMarkdown: profileMarkdown,
  });

  if (fs.existsSync(bibleDir)) {
    for (const existingName of listRegularFiles(bibleDir)) {
      if (existingName !== fileName && existingName.endsWith(`-${safeEntityId}.md`)) {
        fs.rmSync(resolveWithinRoot(bibleDir, existingName), { force: true });
      }
    }
  }

  atomicWriteTextFile(target, md);
  return `bible/${fileName}`;
}

export function removeBibleEntityMarkdown(novelId: string, entityId: string, type?: MemoryEntityType): void {
  const bookDir = bookMemoryDir(novelId);
  const bibleDir = resolveWithinRoot(bookDir, "bible");
  const safeEntityId = assertSafeId(entityId, "entityId");
  if (!fs.existsSync(bibleDir)) return;
  const targets = type ? [bibleFileName(type, safeEntityId)] : ALL_ENTITY_TYPES.map((t) => bibleFileName(t, safeEntityId));
  for (const name of targets) {
    fs.rmSync(resolveWithinRoot(bibleDir, name), { force: true });
  }
}

export function formatCharacterProfileMarkdown(c: Character): string {
  const lines = [`# ${c.name}`, ""];
  if (c.aliases.length) lines.push(`- 别名：${c.aliases.join("、")}`);
  if (c.role) lines.push(`- 定位：${c.role}`);
  if (c.identity) lines.push(`- 身份：${c.identity}`);
  if (c.appearance) lines.push("", "## 外貌", c.appearance);
  if (c.personality) lines.push("", "## 性格", c.personality);
  if (c.goals) lines.push("", "## 目标", c.goals);
  if (c.secrets) lines.push("", "## 秘密", c.secrets);
  if (c.currentState) lines.push("", "## 初始状态", c.currentState);
  return lines.join("\n").trim();
}

export function formatLocationProfileMarkdown(loc: Location): string {
  const lines = [`# ${loc.name}`, ""];
  if (loc.aliases.length) lines.push(`- 别名：${loc.aliases.join("、")}`);
  lines.push(`- 类型：${loc.kind}`);
  if (loc.summary) lines.push("", "## 概述", loc.summary);
  if (loc.sensory) lines.push("", "## 感官氛围", loc.sensory);
  if (loc.layout) lines.push("", "## 空间布局", loc.layout);
  if (loc.rules) lines.push("", "## 规则禁忌", loc.rules);
  if (loc.currentState) lines.push("", "## 当前状态", loc.currentState);
  return lines.join("\n").trim();
}

export function formatWorldProfileMarkdown(w: WorldSetting): string {
  const lines = [`# ${w.title}`, ""];
  lines.push(`- 分类：${w.category}（重要度：${w.importance}）`);
  if (w.summary) lines.push("", "## 摘要", w.summary);
  if (w.content) lines.push("", "## 正文设定", w.content);
  return lines.join("\n").trim();
}

export function defaultBibleProfileMarkdown(entity: MemoryEntityRecord): string {
  const lines = [`# ${entity.name}`, ""];
  if (entity.aliases.length) lines.push(`- 别名：${entity.aliases.join("、")}`);
  lines.push(`- 实体类型：${entity.type}`);
  return lines.join("\n").trim();
}

/**
 * 将指定 memory.db 连接中的所有表原子刷写到纯本地目录：
 * - books/<novelId>/chapters/*.md
 * - books/<novelId>/bible/*.md
 * - books/<novelId>/ledger/{manifest,entities,facts,hooks,summaries}.json + diffs/<chapterId>.json
 */
export function flushBookLedgerFromDb(novelId: string, db: DatabaseSync): MemoryLedgerManifest {
  const bookDir = bookMemoryDir(novelId);
  const chaptersDir = resolveWithinRoot(bookDir, "chapters");
  const bibleDir = resolveWithinRoot(bookDir, "bible");
  const ledgerDir = resolveWithinRoot(bookDir, "ledger");
  const diffsDir = resolveWithinRoot(ledgerDir, "diffs");

  const chapterRows = db
    .prepare(`
      SELECT c.*, cc.body_text
      FROM chapters c
      LEFT JOIN chapter_contents cc ON cc.chapter_id = c.id
      ORDER BY c.seq_order ASC
    `)
    .all() as Array<Record<string, unknown>>;

  const entityRows = db
    .prepare("SELECT * FROM entities ORDER BY id ASC")
    .all() as Array<Record<string, unknown>>;
  const factRows = db
    .prepare("SELECT * FROM facts ORDER BY origin_seq_order ASC, id ASC")
    .all() as Array<Record<string, unknown>>;
  const hookRows = db
    .prepare("SELECT * FROM hooks ORDER BY planted_seq_order ASC, id ASC")
    .all() as Array<Record<string, unknown>>;
  const hookEntityRows = db
    .prepare("SELECT hook_id, entity_id FROM hook_entities ORDER BY hook_id ASC, entity_id ASC")
    .all() as Array<{ hook_id: string; entity_id: string }>;
  const summaryRows = db
    .prepare("SELECT * FROM summaries ORDER BY start_seq ASC, level ASC, id ASC")
    .all() as Array<Record<string, unknown>>;
  const diffRows = db
    .prepare("SELECT * FROM chapter_diffs ORDER BY chapter_id ASC, diff_version ASC")
    .all() as Array<Record<string, unknown>>;
  const refRows = db
    .prepare("SELECT chapter_id, entity_id, access_type FROM diff_entity_refs ORDER BY chapter_id ASC, entity_id ASC, access_type ASC")
    .all() as Array<{ chapter_id: string; entity_id: string; access_type: MemoryEntityAccessType }>;
  const edgeRows = db
    .prepare("SELECT * FROM knowledge_edges ORDER BY chapter_id ASC, created_at ASC, id ASC")
    .all() as Array<Record<string, unknown>>;

  // 1. 落盘 chapters/*.md 并清理不再存在的章节文件
  const activeChapterIds = new Set<string>();
  const activeChapterFiles = new Set<string>();
  const chapterOrder: string[] = [];
  for (const row of chapterRows) {
    const id = assertSafeId(String(row.id), "chapterId");
    const seqOrder = Number(row.seq_order);
    activeChapterIds.add(id);
    chapterOrder.push(id);
    const bodyText = row.body_text == null ? "" : String(row.body_text);
    const relPath = writeChapterMarkdown(novelId, {
      id,
      seqOrder,
      volumeNo: Number(row.volume_no),
      title: String(row.title),
      contentHash: String(row.content_hash),
      inStoryTimeStart: row.in_story_time_start == null ? null : String(row.in_story_time_start),
      inStoryTimeEnd: row.in_story_time_end == null ? null : String(row.in_story_time_end),
      bodyText,
    });
    activeChapterFiles.add(relPath.slice("chapters/".length));
    if (String(row.file_path) !== relPath) {
      db.prepare("UPDATE chapters SET file_path = ? WHERE id = ?").run(relPath, id);
    }
  }
  if (fs.existsSync(chaptersDir)) {
    for (const name of listRegularFiles(chaptersDir)) {
      if (!activeChapterFiles.has(name)) {
        fs.rmSync(resolveWithinRoot(chaptersDir, name), { force: true });
      }
    }
  }

  // 2. 落盘 bible/*.md（保留磁盘已有纯文本设定描述；已归档实体不重建设定卡文件，仅保留 ledger 记录）
  const entities: MemoryEntityRecord[] = [];
  const activeBibleFiles = new Set<string>();
  for (const row of entityRows) {
    const entity: MemoryEntityRecord = {
      id: assertSafeId(String(row.id), "entityId"),
      type: row.type as MemoryEntityType,
      name: String(row.name),
      aliases: JSON.parse(String(row.aliases_json || "[]")) as string[],
      l1DocPath: row.l1_doc_path == null ? null : String(row.l1_doc_path),
      baseState: JSON.parse(String(row.base_state_json || "{}")) as Record<string, unknown>,
      isArchived: Number(row.is_archived) === 1,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };

    if (!entity.isArchived) {
      const fileName = bibleFileName(entity.type, entity.id);
      const targetPath = resolveWithinRoot(bibleDir, fileName);
      let bodyMarkdown = defaultBibleProfileMarkdown(entity);
      if (fs.existsSync(targetPath)) {
        try {
          const parsedExisting = parseBibleMarkdown(fs.readFileSync(targetPath, "utf8"), `bible/${fileName}`);
          if (parsedExisting.bodyMarkdown) bodyMarkdown = parsedExisting.bodyMarkdown;
        } catch {
          /* fallback to default markdown */
        }
      }
      const relBiblePath = writeBibleEntityMarkdown(novelId, entity, bodyMarkdown);
      activeBibleFiles.add(fileName);
      if (entity.l1DocPath !== relBiblePath) {
        entity.l1DocPath = relBiblePath;
        db.prepare("UPDATE entities SET l1_doc_path = ? WHERE id = ?").run(relBiblePath, entity.id);
      }
    }

    entities.push(entity);
  }
  if (fs.existsSync(bibleDir)) {
    for (const name of listRegularFiles(bibleDir)) {
      if (!activeBibleFiles.has(name)) {
        fs.rmSync(resolveWithinRoot(bibleDir, name), { force: true });
      }
    }
  }

  // 3. 写 ledger/*.json
  const facts: MemoryFactRecord[] = factRows.map((row) => ({
    id: String(row.id),
    code: row.code == null ? null : String(row.code),
    summary: String(row.summary),
    isSecret: Number(row.is_secret) === 1,
    originChapterId: row.origin_chapter_id == null ? null : String(row.origin_chapter_id),
    originSeqOrder: Number(row.origin_seq_order),
    status: row.status as MemoryFactRecord["status"],
    source: row.source == null ? "llm" : String(row.source),
    originRunId: row.origin_run_id == null ? null : String(row.origin_run_id),
    supersededBy: row.superseded_by == null ? null : String(row.superseded_by),
    createdAt: String(row.created_at),
  }));

  const hookEntityMap = new Map<string, string[]>();
  for (const link of hookEntityRows) {
    const list = hookEntityMap.get(link.hook_id) ?? [];
    list.push(link.entity_id);
    hookEntityMap.set(link.hook_id, list);
  }
  const hooks: MemoryLedgerHookEntry[] = hookRows.map((row) => ({
    id: String(row.id),
    title: String(row.title),
    description: String(row.description),
    plantedChapterId: String(row.planted_chapter_id),
    plantedSeqOrder: Number(row.planted_seq_order),
    targetArc: row.target_arc == null ? null : String(row.target_arc),
    expectedPayoffSeq: row.expected_payoff_seq == null ? null : Number(row.expected_payoff_seq),
    state: row.state as MemoryHookState,
    closedChapterId: row.closed_chapter_id == null ? null : String(row.closed_chapter_id),
    closedSeqOrder: row.closed_seq_order == null ? null : Number(row.closed_seq_order),
    priority: row.priority as MemoryHookPriority,
    updatedAt: String(row.updated_at),
    entityIds: hookEntityMap.get(String(row.id)) ?? [],
  }));

  const summaries: MemorySummaryRecord[] = summaryRows.map((row) => ({
    id: String(row.id),
    level: row.level as MemorySummaryLevel,
    startSeq: Number(row.start_seq),
    endSeq: Number(row.end_seq),
    chapterId: row.chapter_id == null ? null : String(row.chapter_id),
    content: String(row.content),
    tokenEstimate: Number(row.token_estimate),
    status: row.status as MemorySummaryStatus,
    updatedAt: String(row.updated_at),
  }));

  const diffsByChapter = new Map<string, MemoryChapterLedgerDiffEntry[]>();
  for (const row of diffRows) {
    const cid = String(row.chapter_id);
    const list = diffsByChapter.get(cid) ?? [];
    list.push({
      id: String(row.id),
      diffVersion: Number(row.diff_version),
      diffSeq: Number(row.diff_seq ?? row.diff_version),
      sourceContentHash: String(row.source_content_hash),
      status: row.status as MemoryChapterLedgerDiffEntry["status"],
      timeCursorDelta: row.time_cursor_delta == null ? null : String(row.time_cursor_delta),
      entityOps: JSON.parse(String(row.entity_ops_json || "[]")) as MemoryEntityOp[],
      rawLlmOutput: row.raw_llm_output_json ? (JSON.parse(String(row.raw_llm_output_json)) as unknown) : null,
      createdAt: String(row.created_at),
      reviewedAt: row.reviewed_at == null ? null : String(row.reviewed_at),
    });
    diffsByChapter.set(cid, list);
  }

  const refsByChapter = new Map<string, MemoryChapterLedgerRefEntry[]>();
  for (const row of refRows) {
    const list = refsByChapter.get(row.chapter_id) ?? [];
    list.push({ entityId: row.entity_id, accessType: row.access_type });
    refsByChapter.set(row.chapter_id, list);
  }

  const edgesByChapter = new Map<string, MemoryChapterLedgerEdgeEntry[]>();
  for (const row of edgeRows) {
    const cid = row.chapter_id == null ? null : String(row.chapter_id);
    if (!cid) continue;
    const list = edgesByChapter.get(cid) ?? [];
    list.push({
      id: String(row.id),
      characterId: String(row.character_id),
      factId: String(row.fact_id),
      sinceChapterId: row.since_chapter_id == null ? cid : String(row.since_chapter_id),
      untilChapterId: row.until_chapter_id == null ? null : String(row.until_chapter_id),
      untilSeqOrder: row.until_seq_order == null ? null : Number(row.until_seq_order),
      sourceType: row.source_type as MemoryKnowledgeSourceType,
      confidence: row.confidence as MemoryKnowledgeConfidence,
      sourceEntityId: row.source_entity_id == null ? null : String(row.source_entity_id),
      evidenceExcerpt: row.evidence_excerpt == null ? null : String(row.evidence_excerpt),
      status: row.status as MemoryKnowledgeStatus,
      supersededBy: row.superseded_by == null ? null : String(row.superseded_by),
      source: row.source == null ? "llm" : String(row.source),
      originRunId: row.origin_run_id == null ? null : String(row.origin_run_id),
      createdAt: String(row.created_at),
    });
    edgesByChapter.set(cid, list);
  }

  const aliasRows = db.prepare(`
    SELECT * FROM entity_aliases
    ORDER BY entity_type ASC, is_primary DESC, alias_text ASC, id ASC
  `).all() as Array<Record<string, unknown>>;

  const aliases: MemoryAliasRecord[] = aliasRows.map((row) => ({
    id: String(row.id),
    entityType: row.entity_type as MemoryAliasEntityType,
    entityId: String(row.entity_id),
    aliasText: String(row.alias_text),
    charLen: Number(row.char_len),
    isPrimary: Number(row.is_primary) === 1,
    isGeneric: Number(row.is_generic) === 1,
    isStopword: Number(row.is_stopword) === 1,
    requireCooccurrence: Number(row.require_cooccurrence) === 1,
    minTriggerLen: Number(row.min_trigger_len),
    weight: Number(row.weight),
    createdAt: String(row.created_at),
  }));

  const extractionRunRows = db.prepare(`
    SELECT * FROM extraction_runs
    ORDER BY started_at ASC, id ASC
  `).all() as Array<Record<string, unknown>>;

  const extractionRuns: MemoryExtractionRunRecord[] = extractionRunRows.map((row) => ({
    id: String(row.id),
    chapterId: String(row.chapter_id),
    contentHash: String(row.content_hash),
    promptVersion: String(row.prompt_version),
    model: String(row.model),
    status: row.status as MemoryExtractionRunStatus,
    tokensIn: row.tokens_in == null ? null : Number(row.tokens_in),
    tokensOut: row.tokens_out == null ? null : Number(row.tokens_out),
    reviewDurationMs: row.review_duration_ms == null ? null : Number(row.review_duration_ms),
    error: row.error == null ? null : String(row.error),
    startedAt: String(row.started_at),
    finishedAt: row.finished_at == null ? null : String(row.finished_at),
  }));

  const conflictRows = db.prepare(`
    SELECT * FROM conflict_queue
    ORDER BY detected_at ASC, id ASC
  `).all() as Array<Record<string, unknown>>;

  const conflicts: MemoryConflictRecord[] = conflictRows.map((row) => ({
    id: String(row.id),
    conflictType: row.conflict_type as MemoryConflictType,
    severity: row.severity as MemoryConflictSeverity,
    chapterId: row.chapter_id == null ? null : String(row.chapter_id),
    entityId: row.entity_id == null ? null : String(row.entity_id),
    targetTable: row.target_table == null ? null : String(row.target_table),
    targetId: row.target_id == null ? null : String(row.target_id),
    summary: String(row.summary),
    existing: row.existing_json ? (JSON.parse(String(row.existing_json)) as unknown) : null,
    candidate: row.candidate_json ? (JSON.parse(String(row.candidate_json)) as unknown) : null,
    resolution: row.resolution as MemoryConflictResolution,
    resolutionNote: row.resolution_note == null ? null : String(row.resolution_note),
    detectedAt: String(row.detected_at),
    resolvedAt: row.resolved_at == null ? null : String(row.resolved_at),
  }));

  const changeLogRows = db.prepare(`
    SELECT * FROM memory_change_log
    ORDER BY created_at ASC, rowid ASC
  `).all() as Array<Record<string, unknown>>;

  const changeLogs: MemoryChangeLogEntry[] = changeLogRows.map((row) => ({
    id: String(row.id),
    runId: row.run_id == null ? null : String(row.run_id),
    chapterId: row.chapter_id == null ? null : String(row.chapter_id),
    targetTable: String(row.target_table),
    targetId: String(row.target_id),
    action: row.action as MemoryChangeLogAction,
    before: row.before_json ? (JSON.parse(String(row.before_json)) as unknown) : null,
    after: row.after_json ? (JSON.parse(String(row.after_json)) as unknown) : null,
    note: row.note == null ? null : String(row.note),
    createdAt: String(row.created_at),
  }));

  const changeLogJsonl = changeLogs.map((entry) => JSON.stringify(entry)).join("\n") + (changeLogs.length > 0 ? "\n" : "");

  const manifest: MemoryLedgerManifest = {
    version: 1,
    novelId: assertSafeId(novelId, "novelId"),
    exportedAt: memoryNowIso(),
    chapterOrder,
  };

  atomicWriteJsonFile(resolveWithinRoot(ledgerDir, "manifest.json"), manifest);
  atomicWriteJsonFile(resolveWithinRoot(ledgerDir, "entities.json"), entities);
  atomicWriteJsonFile(resolveWithinRoot(ledgerDir, "aliases.json"), aliases);
  atomicWriteJsonFile(resolveWithinRoot(ledgerDir, "facts.json"), facts);
  atomicWriteJsonFile(resolveWithinRoot(ledgerDir, "hooks.json"), hooks);
  atomicWriteJsonFile(resolveWithinRoot(ledgerDir, "summaries.json"), summaries);
  atomicWriteJsonFile(resolveWithinRoot(ledgerDir, "extraction_runs.json"), extractionRuns);
  atomicWriteJsonFile(resolveWithinRoot(ledgerDir, "conflicts.json"), conflicts);
  atomicWriteTextFile(resolveWithinRoot(ledgerDir, "change_log.jsonl"), changeLogJsonl);

  for (const row of chapterRows) {
    const cid = assertSafeId(String(row.id), "chapterId");
    const chapterLedger: MemoryChapterLedgerFile = {
      chapterId: cid,
      seqOrder: Number(row.seq_order),
      contentHash: String(row.content_hash),
      state: row.state as MemoryChapterState,
      dirtyReason: row.dirty_reason == null ? null : String(row.dirty_reason),
      verifiedAt: row.verified_at == null ? null : String(row.verified_at),
      inStoryTimeStart: row.in_story_time_start == null ? null : String(row.in_story_time_start),
      inStoryTimeEnd: row.in_story_time_end == null ? null : String(row.in_story_time_end),
      updatedAt: String(row.updated_at),
      diffs: diffsByChapter.get(cid) ?? [],
      entityRefs: refsByChapter.get(cid) ?? [],
      knowledgeEdges: edgesByChapter.get(cid) ?? [],
    };
    atomicWriteJsonFile(resolveWithinRoot(diffsDir, `${cid}.json`), chapterLedger);
  }

  if (fs.existsSync(diffsDir)) {
    for (const fileName of listRegularFiles(diffsDir)) {
      const cid = fileName.replace(/\.json$/i, "");
      if (!activeChapterIds.has(cid)) {
        fs.rmSync(resolveWithinRoot(diffsDir, fileName), { force: true });
      }
    }
  }

  return manifest;
}

export function flushBookLedgerToDisk(novelId: string): MemoryLedgerManifest {
  return flushBookLedgerFromDb(novelId, getBookMemoryDb(novelId));
}
