/**
 * 双轨持久化门面：纯本地 Markdown（chapters/*.md, bible/*.md）+ 纯文本事件日志（ledger/*.json）
 * 职责：
 * 1) 原子落盘 chapters/*.md、bible/*.md 与 ledger/*.json；
 * 2) 删掉 memory.db 后从纯文本 100% 无损重建 memory.db 与 chapter_fts；
 * 3) content_hash 守卫同步回 yanfield.db（绝不覆盖未变更章节的 Tiptap HTML 与锁金句/存证）；
 * 4) 为 .yanfield 备份/恢复提供采集、强校验、选书复制重映射与自动重建（显式排除 memory.db/-wal/-shm）。
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import { tx } from "@/lib/db";
import { reanchorChapterLocks } from "@/lib/locks/repo";
import {
  listCharacters,
  listLocations,
  listWorld,
  markArchiveStale,
} from "@/lib/repo/codex";
import {
  getChapter,
  getNovel,
  getNovelTree,
  listVolumes,
  restoreChapter,
  updateChapter,
} from "@/lib/repo/manuscript";
import type {
  BackupMemoryBookPayload,
  BackupMemoryFileEntry,
  MemoryAliasRecord,
  MemoryChangeLogEntry,
  MemoryChapterLedgerFile,
  MemoryChapterState,
  MemoryConflictRecord,
  MemoryEntityRecord,
  MemoryEntityType,
  MemoryExtractionRunRecord,
  MemoryFactRecord,
  MemoryLedgerHookEntry,
  MemoryLedgerManifest,
  MemoryRebuildReport,
  MemorySummaryRecord,
} from "@/lib/types";
import { uid } from "@/lib/ui/cn";
import {
  bookMemoryDir,
  getBookMemoryDb,
  hasBookMemoryDb,
  memoryNowIso,
  memoryTx,
  removeBookMemoryDbFiles,
  removeBookWorkspaceDir,
} from "./db";
import {
  bibleFileName,
  chapterFileName,
  flushBookLedgerToDisk,
  formatCharacterProfileMarkdown,
  formatLocationProfileMarkdown,
  formatWorldProfileMarkdown,
  writeBibleEntityMarkdown,
  writeChapterMarkdown,
} from "./disk-writer";
import {
  assertSafeId,
  atomicWriteTextFile,
  resolveWithinRoot,
} from "./fs-safe";
import {
  hashMemoryText,
  markdownBodyToTiptapHtml,
  parseBibleMarkdown,
  parseChapterMarkdown,
  serializeBibleMarkdown,
  serializeChapterMarkdown,
  stripHtmlToPlainText,
  type ChapterMarkdownData,
} from "./markdown";
import {
  upsertMemoryChapter,
  upsertMemoryEntity,
} from "./repo";
import { markOverlappingSummariesStale } from "./state-machine";

export {
  bibleFileName,
  chapterFileName,
  flushBookLedgerToDisk,
  writeBibleEntityMarkdown,
  writeChapterMarkdown,
};

const MAX_BACKUP_MEMORY_FILES = 20_000;
const MAX_BACKUP_MEMORY_FILE_BYTES = 5 * 1024 * 1024;
export const ALLOWED_MEMORY_BACKUP_PATH_RE =
  /^(?:chapters\/[A-Za-z0-9_.-]+\.md|bible\/[A-Za-z0-9_.-]+\.md|ledger\/(?:manifest|entities|aliases|facts|hooks|summaries|extraction_runs|conflicts)\.json|ledger\/change_log\.jsonl|ledger\/diffs\/[A-Za-z0-9_-]+\.json)$/;

function sha256HexUtf8(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function listRegularFiles(dirPath: string): string[] {
  if (!fs.existsSync(dirPath)) return [];
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && !entry.isSymbolicLink())
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));
}

/**
 * 从主库 yanfield.db 将全书章节正文与 Codex L1 设定同步至 memory.db 与纯本地双轨文件。
 */
export function syncNovelFilesToDisk(novelId: string): MemoryLedgerManifest {
  assertSafeId(novelId, "novelId");
  const tree = getNovelTree(novelId, true);
  if (!tree) throw new Error(`Novel not found: ${novelId}`);

  const db = getBookMemoryDb(novelId);
  const existingBaseStates = new Map<string, Record<string, unknown>>();
  for (const row of db.prepare("SELECT id, base_state_json FROM entities").all() as Array<{ id: string; base_state_json: string }>) {
    try {
      const parsed = JSON.parse(row.base_state_json) as unknown;
      if (isPlainObject(parsed)) existingBaseStates.set(row.id, parsed);
    } catch {
      /* ignore invalid historical json */
    }
  }

  let seq = 0;
  tree.volumes.forEach((vol, vIdx) => {
    const volumeNo = vIdx + 1;
    for (const ch of vol.chapters) {
      seq += 1;
      const bodyText = stripHtmlToPlainText(ch.content);
      upsertMemoryChapter(novelId, {
        id: ch.id,
        seqOrder: seq,
        volumeNo,
        title: ch.title,
        filePath: `chapters/${chapterFileName(seq, ch.id)}`,
        bodyText,
        wordCount: ch.wordCount,
      });
    }
  });
  const looseVolumeNo = Math.max(1, tree.volumes.length + (tree.looseChapters.length > 0 ? 1 : 0));
  for (const ch of tree.looseChapters) {
    seq += 1;
    const bodyText = stripHtmlToPlainText(ch.content);
    upsertMemoryChapter(novelId, {
      id: ch.id,
      seqOrder: seq,
      volumeNo: looseVolumeNo,
      title: ch.title,
      filePath: `chapters/${chapterFileName(seq, ch.id)}`,
      bodyText,
      wordCount: ch.wordCount,
    });
  }

  for (const ch of listCharacters(novelId)) {
    const relPath = writeBibleEntityMarkdown(
      novelId,
      {
        id: ch.id,
        type: "character",
        name: ch.name,
        aliases: ch.aliases,
        isArchived: false,
        baseState: existingBaseStates.get(ch.id) ?? {
          role: ch.role,
          identity: ch.identity,
          currentState: ch.currentState,
        },
        createdAt: ch.createdAt,
        updatedAt: ch.updatedAt,
      },
      formatCharacterProfileMarkdown(ch),
    );
    upsertMemoryEntity(novelId, {
      id: ch.id,
      type: "character",
      name: ch.name,
      aliases: ch.aliases,
      l1DocPath: relPath,
      baseState: existingBaseStates.get(ch.id) ?? {
        role: ch.role,
        identity: ch.identity,
        currentState: ch.currentState,
      },
    });
  }

  for (const loc of listLocations(novelId)) {
    const relPath = writeBibleEntityMarkdown(
      novelId,
      {
        id: loc.id,
        type: "location",
        name: loc.name,
        aliases: loc.aliases,
        isArchived: false,
        baseState: existingBaseStates.get(loc.id) ?? { kind: loc.kind, currentState: loc.currentState },
        createdAt: loc.createdAt,
        updatedAt: loc.updatedAt,
      },
      formatLocationProfileMarkdown(loc),
    );
    upsertMemoryEntity(novelId, {
      id: loc.id,
      type: "location",
      name: loc.name,
      aliases: loc.aliases,
      l1DocPath: relPath,
      baseState: existingBaseStates.get(loc.id) ?? { kind: loc.kind, currentState: loc.currentState },
    });
  }

  for (const world of listWorld(novelId)) {
    const type: MemoryEntityType = world.category === "item" ? "item" : "concept";
    const relPath = writeBibleEntityMarkdown(
      novelId,
      {
        id: world.id,
        type,
        name: world.title,
        aliases: [],
        isArchived: false,
        baseState: existingBaseStates.get(world.id) ?? { category: world.category, importance: world.importance },
        createdAt: world.createdAt,
        updatedAt: world.updatedAt,
      },
      formatWorldProfileMarkdown(world),
    );
    upsertMemoryEntity(novelId, {
      id: world.id,
      type,
      name: world.title,
      aliases: [],
      l1DocPath: relPath,
      baseState: existingBaseStates.get(world.id) ?? { category: world.category, importance: world.importance },
    });
  }

  return flushBookLedgerToDisk(novelId);
}

function readOptionalJsonFile<T>(filePath: string): T | null {
  if (!fs.existsSync(filePath)) return null;
  return JSON.parse(fs.readFileSync(filePath, "utf8")) as T;
}

/**
 * 删掉或丢失 memory.db 后的确定性重建闭环：
 * removeBookMemoryDbFiles -> chapters/*.md -> bible/*.md -> ledger/*.json -> （可选且严格 hash 守卫的）yanfield.db 外部修改回写。
 */
export function rebuildBookMemoryFromDisk(
  novelId: string,
  options: { syncToMainDb?: boolean } = {},
): MemoryRebuildReport {
  const safeNovelId = assertSafeId(novelId, "novelId");
  const bookDir = bookMemoryDir(safeNovelId);
  const chaptersDir = resolveWithinRoot(bookDir, "chapters");
  const bibleDir = resolveWithinRoot(bookDir, "bible");
  const ledgerDir = resolveWithinRoot(bookDir, "ledger");
  const diffsDir = resolveWithinRoot(ledgerDir, "diffs");

  // 0. 显式释放 WAL 句柄并清除旧派生库文件
  removeBookMemoryDbFiles(safeNovelId);

  const manifest = readOptionalJsonFile<MemoryLedgerManifest>(resolveWithinRoot(ledgerDir, "manifest.json"));
  const manifestOrderIndex = new Map<string, number>();
  if (manifest && Array.isArray(manifest.chapterOrder)) {
    manifest.chapterOrder.forEach((id, idx) => {
      if (typeof id === "string") manifestOrderIndex.set(id, idx);
    });
  }

  // 1. 解析 chapters/*.md
  const chapterDocs: Array<{
    parsed: ChapterMarkdownData;
    fileName: string;
    relPath: string;
    bodyHash: string;
    wordCount: number;
  }> = [];
  for (const fileName of listRegularFiles(chaptersDir)) {
    if (!fileName.toLowerCase().endsWith(".md")) continue;
    const fullPath = resolveWithinRoot(chaptersDir, fileName);
    const raw = fs.readFileSync(fullPath, "utf8");
    const parsed = parseChapterMarkdown(raw, fileName);
    const chapterId = assertSafeId(parsed.id, "chapterId");
    const cleanBody = parsed.bodyText.replace(/\r\n/g, "\n").trim();
    const bodyHash = hashMemoryText(cleanBody);
    const wordCount = cleanBody.replace(/\s+/g, "").length;
    chapterDocs.push({
      parsed: { ...parsed, id: chapterId, bodyText: cleanBody },
      fileName,
      relPath: `chapters/${fileName}`,
      bodyHash,
      wordCount,
    });
  }

  chapterDocs.sort((a, b) => {
    const ma = manifestOrderIndex.get(a.parsed.id);
    const mb = manifestOrderIndex.get(b.parsed.id);
    if (ma !== undefined && mb !== undefined && ma !== mb) return ma - mb;
    if (a.parsed.seqOrder !== b.parsed.seqOrder) return a.parsed.seqOrder - b.parsed.seqOrder;
    return a.fileName.localeCompare(b.fileName);
  });

  // 2. 重建全新 memory.db 并写入 chapters + chapter_contents(自动触发 FTS5 同步)
  const db = getBookMemoryDb(safeNovelId);
  const now = memoryNowIso();
  const liveSeqByChapter = new Map<string, number>();
  const externalEditedChapterIds: string[] = [];
  let rebuiltEntities = 0;
  let rebuiltAliases = 0;
  let rebuiltFacts = 0;
  let rebuiltHooks = 0;
  let rebuiltSummaries = 0;
  let rebuiltDiffs = 0;
  let rebuiltEdges = 0;
  let rebuiltExtractionRuns = 0;
  let rebuiltConflicts = 0;
  let rebuiltChangeLogs = 0;

  memoryTx(db, () => {
    const insertChap = db.prepare(`
      INSERT INTO chapters (
        id, seq_order, volume_no, title, file_path, content_hash, word_count,
        in_story_time_start, in_story_time_end, state, updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'drafting', ?)
    `);
    const insertContent = db.prepare(`
      INSERT INTO chapter_contents (chapter_id, seq_order, title, body_text, content_hash, synced_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);

    chapterDocs.forEach((doc, index) => {
      const liveSeq = index + 1;
      liveSeqByChapter.set(doc.parsed.id, liveSeq);
      insertChap.run(
        doc.parsed.id,
        liveSeq,
        doc.parsed.volumeNo,
        doc.parsed.title,
        doc.relPath,
        doc.bodyHash,
        doc.wordCount,
        doc.parsed.inStoryTimeStart,
        doc.parsed.inStoryTimeEnd,
        now,
      );
      insertContent.run(doc.parsed.id, liveSeq, doc.parsed.title, doc.parsed.bodyText, doc.bodyHash, now);
    });

    // 3. 解析 bible/*.md
    const knownEntityIds = new Set<string>();
    const upsertEntStmt = db.prepare(`
      INSERT INTO entities (id, type, name, aliases_json, l1_doc_path, base_state_json, is_archived, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        type = excluded.type,
        name = excluded.name,
        aliases_json = excluded.aliases_json,
        l1_doc_path = excluded.l1_doc_path,
        base_state_json = excluded.base_state_json,
        is_archived = excluded.is_archived,
        updated_at = excluded.updated_at
    `);
    for (const fileName of listRegularFiles(bibleDir)) {
      if (!fileName.toLowerCase().endsWith(".md")) continue;
      const fullPath = resolveWithinRoot(bibleDir, fileName);
      const raw = fs.readFileSync(fullPath, "utf8");
      const parsed = parseBibleMarkdown(raw, `bible/${fileName}`);
      const entityId = assertSafeId(parsed.id, "entityId");
      upsertEntStmt.run(
        entityId,
        parsed.type,
        parsed.name,
        JSON.stringify(parsed.aliases),
        `bible/${fileName}`,
        JSON.stringify(parsed.baseState),
        parsed.isArchived ? 1 : 0,
        parsed.createdAt ?? now,
        parsed.updatedAt ?? now,
      );
      if (!knownEntityIds.has(entityId)) {
        knownEntityIds.add(entityId);
        rebuiltEntities += 1;
      }
    }

    // 4. 重放 ledger/*.json
    const ledgerEntities = readOptionalJsonFile<MemoryEntityRecord[]>(resolveWithinRoot(ledgerDir, "entities.json")) ?? [];
    const insertMissingEntStmt = db.prepare(`
      INSERT OR IGNORE INTO entities (id, type, name, aliases_json, l1_doc_path, base_state_json, is_archived, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const ent of ledgerEntities) {
      const entityId = assertSafeId(ent.id, "entityId");
      const res = insertMissingEntStmt.run(
        entityId,
        ent.type,
        ent.name,
        JSON.stringify(ent.aliases ?? []),
        ent.l1DocPath ?? null,
        JSON.stringify(ent.baseState ?? {}),
        ent.isArchived ? 1 : 0,
        ent.createdAt ?? now,
        ent.updatedAt ?? now,
      );
      if (!knownEntityIds.has(entityId) && Number(res.changes) > 0) {
        knownEntityIds.add(entityId);
        rebuiltEntities += 1;
      }
    }

    const ledgerAliases = readOptionalJsonFile<MemoryAliasRecord[]>(resolveWithinRoot(ledgerDir, "aliases.json")) ?? [];
    const insertAliasStmt = db.prepare(`
      INSERT OR IGNORE INTO entity_aliases (
        id, entity_type, entity_id, alias_text, char_len,
        is_primary, is_generic, is_stopword, require_cooccurrence, min_trigger_len, weight, created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const al of ledgerAliases) {
      const aliasText = String(al.aliasText ?? "").trim();
      if (!aliasText) continue;
      const isGeneric = al.isGeneric ? 1 : 0;
      const requireCooccurrence = isGeneric === 1 ? 1 : al.requireCooccurrence ? 1 : 0;
      const res = insertAliasStmt.run(
        al.id,
        al.entityType,
        al.entityId,
        aliasText,
        aliasText.length,
        al.isPrimary ? 1 : 0,
        isGeneric,
        al.isStopword ? 1 : 0,
        requireCooccurrence,
        Math.max(1, Number(al.minTriggerLen ?? 2)),
        Number(al.weight ?? 1.0),
        al.createdAt ?? now,
      );
      if (Number(res.changes) > 0) rebuiltAliases += 1;
    }

    const ledgerFacts = readOptionalJsonFile<MemoryFactRecord[]>(resolveWithinRoot(ledgerDir, "facts.json")) ?? [];
    const knownFactIds = new Set<string>();
    const insertFactStmt = db.prepare(`
      INSERT INTO facts (
        id, code, summary, is_secret, origin_chapter_id, origin_seq_order,
        status, source, origin_run_id, superseded_by, created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const fact of ledgerFacts) {
      const originChapId = fact.originChapterId && liveSeqByChapter.has(fact.originChapterId) ? fact.originChapterId : null;
      const originSeq = originChapId ? liveSeqByChapter.get(originChapId)! : Number(fact.originSeqOrder ?? 0);
      insertFactStmt.run(
        fact.id,
        fact.code ?? null,
        fact.summary,
        fact.isSecret ? 1 : 0,
        originChapId,
        originSeq,
        fact.status ?? "active",
        fact.source ?? "llm",
        fact.originRunId ?? null,
        fact.supersededBy ?? null,
        fact.createdAt ?? now,
      );
      knownFactIds.add(fact.id);
      rebuiltFacts += 1;
    }

    const ledgerHooks = readOptionalJsonFile<MemoryLedgerHookEntry[]>(resolveWithinRoot(ledgerDir, "hooks.json")) ?? [];
    const insertHookStmt = db.prepare(`
      INSERT INTO hooks (
        id, title, description, planted_chapter_id, planted_seq_order,
        target_arc, expected_payoff_seq, state, closed_chapter_id, closed_seq_order, priority, updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const linkHookEntStmt = db.prepare("INSERT OR IGNORE INTO hook_entities (hook_id, entity_id) VALUES (?, ?)");
    for (const hook of ledgerHooks) {
      const plantedSeq = liveSeqByChapter.get(hook.plantedChapterId);
      if (plantedSeq === undefined) continue;
      const closedChap = hook.closedChapterId && liveSeqByChapter.has(hook.closedChapterId) ? hook.closedChapterId : null;
      const closedSeq = closedChap ? liveSeqByChapter.get(closedChap)! : (hook.closedSeqOrder ?? null);
      insertHookStmt.run(
        hook.id,
        hook.title,
        hook.description,
        hook.plantedChapterId,
        plantedSeq,
        hook.targetArc ?? null,
        hook.expectedPayoffSeq ?? null,
        hook.state ?? "open",
        closedChap,
        closedSeq,
        hook.priority ?? "normal",
        hook.updatedAt ?? now,
      );
      for (const eid of hook.entityIds ?? []) {
        if (knownEntityIds.has(eid)) linkHookEntStmt.run(hook.id, eid);
      }
      rebuiltHooks += 1;
    }

    const ledgerSummaries = readOptionalJsonFile<MemorySummaryRecord[]>(resolveWithinRoot(ledgerDir, "summaries.json")) ?? [];
    const insertSummaryStmt = db.prepare(`
      INSERT INTO summaries (id, level, start_seq, end_seq, chapter_id, content, token_estimate, status, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const sum of ledgerSummaries) {
      if (sum.level === "chapter") {
        if (!sum.chapterId) continue;
        const seq = liveSeqByChapter.get(sum.chapterId);
        if (seq === undefined) continue;
        insertSummaryStmt.run(sum.id, "chapter", seq, seq, sum.chapterId, sum.content, sum.tokenEstimate, sum.status, sum.updatedAt ?? now);
      } else {
        insertSummaryStmt.run(sum.id, sum.level, sum.startSeq, sum.endSeq, null, sum.content, sum.tokenEstimate, sum.status, sum.updatedAt ?? now);
      }
      rebuiltSummaries += 1;
    }

    const ledgerExtractionRuns =
      readOptionalJsonFile<MemoryExtractionRunRecord[]>(resolveWithinRoot(ledgerDir, "extraction_runs.json")) ?? [];
    const insertRunStmt = db.prepare(`
      INSERT OR IGNORE INTO extraction_runs (
        id, chapter_id, content_hash, prompt_version, model, status,
        tokens_in, tokens_out, review_duration_ms, error, started_at, finished_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const runRow of ledgerExtractionRuns) {
      if (!liveSeqByChapter.has(runRow.chapterId)) continue;
      const res = insertRunStmt.run(
        runRow.id,
        runRow.chapterId,
        runRow.contentHash,
        runRow.promptVersion,
        runRow.model,
        runRow.status,
        runRow.tokensIn ?? null,
        runRow.tokensOut ?? null,
        runRow.reviewDurationMs ?? null,
        runRow.error ?? null,
        runRow.startedAt ?? now,
        runRow.finishedAt ?? null,
      );
      if (Number(res.changes) > 0) rebuiltExtractionRuns += 1;
    }

    const ledgerConflicts =
      readOptionalJsonFile<MemoryConflictRecord[]>(resolveWithinRoot(ledgerDir, "conflicts.json")) ?? [];
    const insertConflictStmt = db.prepare(`
      INSERT OR IGNORE INTO conflict_queue (
        id, conflict_type, severity, chapter_id, entity_id,
        target_table, target_id, summary, existing_json, candidate_json,
        resolution, resolution_note, detected_at, resolved_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const conf of ledgerConflicts) {
      const chapId = conf.chapterId && liveSeqByChapter.has(conf.chapterId) ? conf.chapterId : null;
      const res = insertConflictStmt.run(
        conf.id,
        conf.conflictType,
        conf.severity ?? "warn",
        chapId,
        conf.entityId ?? null,
        conf.targetTable ?? null,
        conf.targetId ?? null,
        conf.summary,
        conf.existing === undefined || conf.existing === null ? null : JSON.stringify(conf.existing),
        conf.candidate === undefined || conf.candidate === null ? null : JSON.stringify(conf.candidate),
        conf.resolution ?? "open",
        conf.resolutionNote ?? null,
        conf.detectedAt ?? now,
        conf.resolvedAt ?? null,
      );
      if (Number(res.changes) > 0) rebuiltConflicts += 1;
    }

    const changeLogPath = resolveWithinRoot(ledgerDir, "change_log.jsonl");
    if (fs.existsSync(changeLogPath)) {
      const lines = fs.readFileSync(changeLogPath, "utf8").split(/\r?\n/).filter((l) => l.trim().length > 0);
      const insertChangeLogStmt = db.prepare(`
        INSERT OR IGNORE INTO memory_change_log (
          id, run_id, chapter_id, target_table, target_id, action, before_json, after_json, note, created_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const line of lines) {
        try {
          const entry = JSON.parse(line) as MemoryChangeLogEntry;
          const chapId = entry.chapterId && liveSeqByChapter.has(entry.chapterId) ? entry.chapterId : null;
          const res = insertChangeLogStmt.run(
            entry.id,
            entry.runId ?? null,
            chapId,
            entry.targetTable,
            entry.targetId,
            entry.action,
            entry.before === undefined || entry.before === null ? null : JSON.stringify(entry.before),
            entry.after === undefined || entry.after === null ? null : JSON.stringify(entry.after),
            entry.note ?? null,
            entry.createdAt ?? now,
          );
          if (Number(res.changes) > 0) rebuiltChangeLogs += 1;
        } catch {
          /* ignore malformed jsonl line */
        }
      }
    }

    // 5. 逐章重放 ledger/diffs/<chapterId>.json 并检测磁盘外部编辑
    const insertDiffStmt = db.prepare(`
      INSERT INTO chapter_diffs (
        id, chapter_id, seq_order, diff_version, diff_seq, source_content_hash,
        status, time_cursor_delta, entity_ops_json, raw_llm_output_json, created_at, reviewed_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertRefStmt = db.prepare(`
      INSERT OR IGNORE INTO diff_entity_refs (chapter_id, entity_id, seq_order, access_type)
      VALUES (?, ?, ?, ?)
    `);
    const insertEdgeStmt = db.prepare(`
      INSERT INTO knowledge_edges (
        id, character_id, fact_id, chapter_id, seq_order,
        since_chapter_id, until_chapter_id, until_seq_order,
        source_type, confidence, source_entity_id, evidence_excerpt,
        status, superseded_by, source, origin_run_id, created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const updateChapMetaStmt = db.prepare(`
      UPDATE chapters
      SET state = ?,
          dirty_reason = ?,
          locked_by_job_id = NULL,
          verified_at = ?,
          in_story_time_start = COALESCE(?, in_story_time_start),
          in_story_time_end = COALESCE(?, in_story_time_end),
          updated_at = ?
      WHERE id = ?
    `);

    const diskHashByChapter = new Map(chapterDocs.map((d) => [d.parsed.id, d.bodyHash]));
    for (const fileName of listRegularFiles(diffsDir)) {
      if (!fileName.toLowerCase().endsWith(".json")) continue;
      const chapLedger = readOptionalJsonFile<MemoryChapterLedgerFile>(resolveWithinRoot(diffsDir, fileName));
      if (!chapLedger) continue;
      const liveSeq = liveSeqByChapter.get(chapLedger.chapterId);
      if (liveSeq === undefined) continue;

      for (const diff of chapLedger.diffs ?? []) {
        insertDiffStmt.run(
          diff.id,
          chapLedger.chapterId,
          liveSeq,
          diff.diffVersion,
          diff.diffSeq ?? diff.diffVersion,
          diff.sourceContentHash,
          diff.status,
          diff.timeCursorDelta ?? null,
          JSON.stringify(diff.entityOps ?? []),
          diff.rawLlmOutput === undefined || diff.rawLlmOutput === null ? null : JSON.stringify(diff.rawLlmOutput),
          diff.createdAt ?? now,
          diff.reviewedAt ?? null,
        );
        rebuiltDiffs += 1;
      }

      for (const ref of chapLedger.entityRefs ?? []) {
        if (knownEntityIds.has(ref.entityId)) {
          insertRefStmt.run(chapLedger.chapterId, ref.entityId, liveSeq, ref.accessType);
        }
      }

      for (const edge of chapLedger.knowledgeEdges ?? []) {
        if (!knownEntityIds.has(edge.characterId) || !knownFactIds.has(edge.factId)) continue;
        const sourceEntityId = edge.sourceEntityId && knownEntityIds.has(edge.sourceEntityId) ? edge.sourceEntityId : null;
        const sinceChap = edge.sinceChapterId && liveSeqByChapter.has(edge.sinceChapterId)
          ? edge.sinceChapterId
          : chapLedger.chapterId;
        const untilChap = edge.untilChapterId && liveSeqByChapter.has(edge.untilChapterId)
          ? edge.untilChapterId
          : null;
        const untilSeq = untilChap ? liveSeqByChapter.get(untilChap)! : (edge.untilSeqOrder ?? null);
        insertEdgeStmt.run(
          edge.id,
          edge.characterId,
          edge.factId,
          chapLedger.chapterId,
          liveSeq,
          sinceChap,
          untilChap,
          untilSeq,
          edge.sourceType,
          edge.confidence ?? "certain",
          sourceEntityId,
          edge.evidenceExcerpt ?? null,
          edge.status ?? "proposed",
          edge.supersededBy ?? null,
          edge.source ?? "llm",
          edge.originRunId ?? null,
          edge.createdAt ?? now,
        );
        rebuiltEdges += 1;
      }

      const diskHash = diskHashByChapter.get(chapLedger.chapterId);
      const externallyEdited = diskHash !== undefined && Boolean(chapLedger.contentHash) && diskHash !== chapLedger.contentHash;
      if (externallyEdited) {
        externalEditedChapterIds.push(chapLedger.chapterId);
        updateChapMetaStmt.run(
          "dirty",
          "self_edited",
          chapLedger.verifiedAt ?? null,
          chapLedger.inStoryTimeStart ?? null,
          chapLedger.inStoryTimeEnd ?? null,
          now,
          chapLedger.chapterId,
        );
        markOverlappingSummariesStale(db, chapLedger.chapterId, liveSeq, now);
      } else {
        const restoredState: MemoryChapterState =
          chapLedger.state === "extracting" ? "dirty" : chapLedger.state;
        const restoredDirtyReason =
          chapLedger.state === "extracting" ? (chapLedger.dirtyReason ?? "manual_mark") : (chapLedger.dirtyReason ?? null);
        updateChapMetaStmt.run(
          restoredState,
          restoredDirtyReason,
          chapLedger.verifiedAt ?? null,
          chapLedger.inStoryTimeStart ?? null,
          chapLedger.inStoryTimeEnd ?? null,
          chapLedger.updatedAt ?? now,
          chapLedger.chapterId,
        );
      }
    }
  });

  const ftsRowCount = Number(
    (db.prepare("SELECT COUNT(*) AS count FROM chapter_fts").get() as { count: number }).count,
  );

  // 6. 有损往返护栏：优先比对 content_hash，仅对磁盘确有外部修改或缺失的章节同步回 yanfield.db
  const unchangedMainChapterIds: string[] = [];
  const syncedMainChapterIds: string[] = [];
  const createdMainChapterIds: string[] = [];
  const reanchoredLocks: MemoryRebuildReport["reanchoredLocks"] = [];

  if (options.syncToMainDb !== false && getNovel(safeNovelId)) {
    tx(() => {
      const volumes = listVolumes(safeNovelId);
      const volumeIdByNo = new Map<number, string>();
      volumes.forEach((v, idx) => volumeIdByNo.set(idx + 1, v.id));

      chapterDocs.forEach((doc, idx) => {
        const existing = getChapter(doc.parsed.id);
        if (existing) {
          const mainHash = hashMemoryText(stripHtmlToPlainText(existing.content));
          if (mainHash === doc.bodyHash) {
            unchangedMainChapterIds.push(doc.parsed.id);
            return;
          }
          updateChapter(
            doc.parsed.id,
            {
              title: doc.parsed.title,
              content: markdownBodyToTiptapHtml(doc.parsed.bodyText),
              wordCount: doc.wordCount,
            },
            { skipMemorySync: true },
          );
          markArchiveStale(doc.parsed.id);
          const lockSummary = reanchorChapterLocks(doc.parsed.id);
          reanchoredLocks.push({
            chapterId: doc.parsed.id,
            active: lockSummary.active,
            stale: lockSummary.stale,
            newlyStaleCount: lockSummary.newlyStale.length,
          });
          syncedMainChapterIds.push(doc.parsed.id);
        } else {
          restoreChapter(
            {
              id: doc.parsed.id,
              novelId: safeNovelId,
              volumeId: volumeIdByNo.get(doc.parsed.volumeNo) ?? null,
              title: doc.parsed.title,
              content: markdownBodyToTiptapHtml(doc.parsed.bodyText),
              summary: "",
              status: "draft",
              orderIndex: idx,
              wordCount: doc.wordCount,
              notes: "",
              createdAt: now,
              updatedAt: now,
            },
            { skipMemorySync: true },
          );
          createdMainChapterIds.push(doc.parsed.id);
        }
      });
    });
  }

  return {
    novelId: safeNovelId,
    rebuiltChapters: chapterDocs.length,
    rebuiltEntities,
    rebuiltAliases,
    rebuiltFacts,
    rebuiltHooks,
    rebuiltSummaries,
    rebuiltDiffs,
    rebuiltEdges,
    rebuiltExtractionRuns,
    rebuiltConflicts,
    rebuiltChangeLogs,
    ftsRowCount,
    externalEditedCount: externalEditedChapterIds.length,
    externalEditedChapterIds,
    unchangedMainChapterIds,
    syncedMainChapterIds,
    createdMainChapterIds,
    reanchoredLocks,
  };
}

/* ============================================================================
 * .yanfield 备份与恢复衔接（纳入 chapters/bible/ledger，显式排除 memory.db/-wal/-shm）
 * ============================================================================ */

function walkRelativeBookFiles(rootDir: string, currentRel = "", acc: BackupMemoryFileEntry[] = []): BackupMemoryFileEntry[] {
  const dirPath = currentRel ? resolveWithinRoot(rootDir, currentRel) : rootDir;
  if (!fs.existsSync(dirPath)) return acc;
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const rel = currentRel ? `${currentRel}/${entry.name}` : entry.name;
    const full = resolveWithinRoot(rootDir, rel);
    if (entry.isDirectory()) {
      walkRelativeBookFiles(rootDir, rel, acc);
    } else if (entry.isFile()) {
      if (!ALLOWED_MEMORY_BACKUP_PATH_RE.test(rel)) continue;
      const content = fs.readFileSync(full, "utf8");
      acc.push({
        relativePath: rel,
        content,
        sha256: sha256HexUtf8(content),
      });
    }
  }
  return acc;
}

/**
 * 采集指定作品的 books/<novelId>/{chapters,bible,ledger}/ 纯文本文件供 .yanfield 导出。
 * 显式排除 memory.db / memory.db-wal / memory.db-shm。
 */
export function collectMemoryBookBackups(novelIds: readonly string[]): BackupMemoryBookPayload[] {
  const result: BackupMemoryBookPayload[] = [];
  for (const novelId of novelIds) {
    let bookDir: string;
    try {
      bookDir = bookMemoryDir(novelId);
    } catch {
      continue;
    }
    if (hasBookMemoryDb(novelId)) {
      flushBookLedgerToDisk(novelId);
    }
    if (!fs.existsSync(bookDir)) continue;
    const files: BackupMemoryFileEntry[] = [];
    for (const folder of ["chapters", "bible", "ledger"] as const) {
      walkRelativeBookFiles(bookDir, folder, files);
    }
    if (files.length > 0) {
      files.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
      result.push({ novelId: assertSafeId(novelId, "novelId"), files });
    }
  }
  return result;
}

/**
 * 严格校验导入快照中的 memoryBooks 载荷（拦截路径穿越、.db/-wal/-shm、篡改 sha256）。
 */
export function validateMemoryBookBackups(
  raw: unknown,
  allowedNovelIds: ReadonlySet<string>,
): BackupMemoryBookPayload[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new Error("memoryBooks must be an array");

  const seenNovels = new Set<string>();
  const validated: BackupMemoryBookPayload[] = [];
  let totalFiles = 0;

  for (const item of raw) {
    if (!isPlainObject(item) || typeof item.novelId !== "string" || !Array.isArray(item.files)) {
      throw new Error("invalid memoryBooks entry");
    }
    const novelId = assertSafeId(item.novelId, "novelId");
    if (!allowedNovelIds.has(novelId) || seenNovels.has(novelId)) {
      throw new Error(`unexpected memoryBooks novelId: ${novelId}`);
    }
    seenNovels.add(novelId);

    const seenPaths = new Set<string>();
    const cleanFiles: BackupMemoryFileEntry[] = [];
    for (const f of item.files) {
      totalFiles += 1;
      if (totalFiles > MAX_BACKUP_MEMORY_FILES) {
        throw new Error("memoryBooks exceeds file limit");
      }
      if (!isPlainObject(f) || typeof f.relativePath !== "string" || typeof f.content !== "string" || typeof f.sha256 !== "string") {
        throw new Error("invalid memoryBooks file entry");
      }
      const rel = f.relativePath.replace(/\\/g, "/");
      if (rel.includes("..") || rel.includes("\0") || !ALLOWED_MEMORY_BACKUP_PATH_RE.test(rel) || seenPaths.has(rel)) {
        throw new Error(`disallowed memoryBooks path: ${f.relativePath}`);
      }
      if (Buffer.byteLength(f.content, "utf8") > MAX_BACKUP_MEMORY_FILE_BYTES) {
        throw new Error(`memoryBooks file too large: ${rel}`);
      }
      if (sha256HexUtf8(f.content) !== f.sha256) {
        throw new Error(`memoryBooks checksum mismatch: ${rel}`);
      }
      seenPaths.add(rel);
      cleanFiles.push({
        relativePath: rel,
        content: f.content,
        sha256: f.sha256,
      });
    }
    validated.push({ novelId, files: cleanFiles });
  }

  return validated;
}

function remapIdsDeep(value: unknown, ids: ReadonlyMap<string, string>): unknown {
  if (typeof value === "string") return ids.get(value) ?? value;
  if (Array.isArray(value)) return value.map((item) => remapIdsDeep(item, ids));
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = remapIdsDeep(v, ids);
    return out;
  }
  return value;
}

/**
 * 在选书复制导入（copy 模式）时重映射 novelId / chapterId / entityId / factId / hookId / diffId / edgeId / summaryId
 * 及内部 JSON 引用（entity_ops / knowledge_edges / baseState），并同步重算 sha256，确保零悬空外键。
 */
export function remapMemoryBookBackup(
  book: BackupMemoryBookPayload,
  ids: ReadonlyMap<string, string>,
): BackupMemoryBookPayload {
  const effectiveIds = new Map<string, string>(ids);
  const ensureMappedId = (id: string, prefix: string): string => {
    const existing = effectiveIds.get(id);
    if (existing) return existing;
    const generated = assertSafeId(uid(prefix), "remappedId");
    effectiveIds.set(id, generated);
    return generated;
  };

  // 第一遍扫描：为未在 yanfield.db id 映射表中的纯记忆对象 ID 预先分配全书统一的新主键
  ensureMappedId(book.novelId, "nov");
  for (const file of book.files) {
    const rel = file.relativePath;
    if (rel.startsWith("chapters/") && rel.endsWith(".md")) {
      const parsed = parseChapterMarkdown(file.content, rel.slice("chapters/".length));
      ensureMappedId(parsed.id, "ch");
    } else if (rel.startsWith("bible/") && rel.endsWith(".md")) {
      const parsed = parseBibleMarkdown(file.content, rel);
      ensureMappedId(parsed.id, "ent");
    } else if (rel === "ledger/entities.json") {
      for (const ent of JSON.parse(file.content) as MemoryEntityRecord[]) ensureMappedId(ent.id, "ent");
    } else if (rel === "ledger/aliases.json") {
      for (const al of JSON.parse(file.content) as MemoryAliasRecord[]) {
        ensureMappedId(al.id, "alias");
        ensureMappedId(al.entityId, "ent");
      }
    } else if (rel === "ledger/facts.json") {
      for (const fact of JSON.parse(file.content) as MemoryFactRecord[]) ensureMappedId(fact.id, "fact");
    } else if (rel === "ledger/hooks.json") {
      for (const hook of JSON.parse(file.content) as MemoryLedgerHookEntry[]) ensureMappedId(hook.id, "hook");
    } else if (rel === "ledger/summaries.json") {
      for (const sum of JSON.parse(file.content) as MemorySummaryRecord[]) ensureMappedId(sum.id, "sum");
    } else if (rel === "ledger/extraction_runs.json") {
      for (const runRow of JSON.parse(file.content) as MemoryExtractionRunRecord[]) {
        ensureMappedId(runRow.id, "erun");
        ensureMappedId(runRow.chapterId, "ch");
      }
    } else if (rel === "ledger/conflicts.json") {
      for (const conf of JSON.parse(file.content) as MemoryConflictRecord[]) {
        ensureMappedId(conf.id, "conf");
        if (conf.chapterId) ensureMappedId(conf.chapterId, "ch");
        if (conf.entityId) ensureMappedId(conf.entityId, "ent");
      }
    } else if (rel === "ledger/change_log.jsonl") {
      for (const line of file.content.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const entry = JSON.parse(line) as MemoryChangeLogEntry;
        ensureMappedId(entry.id, "mcl");
        if (entry.chapterId) ensureMappedId(entry.chapterId, "ch");
      }
    } else if (rel.startsWith("ledger/diffs/") && rel.endsWith(".json")) {
      const parsed = JSON.parse(file.content) as MemoryChapterLedgerFile;
      ensureMappedId(parsed.chapterId, "ch");
      for (const diff of parsed.diffs ?? []) ensureMappedId(diff.id, "diff");
      for (const edge of parsed.knowledgeEdges ?? []) {
        ensureMappedId(edge.id, "ke");
        ensureMappedId(edge.factId, "fact");
        ensureMappedId(edge.characterId, "ent");
        if (edge.sourceEntityId) ensureMappedId(edge.sourceEntityId, "ent");
      }
    }
  }

  const mapId = (id: string) => effectiveIds.get(id) ?? id;
  const nextNovelId = assertSafeId(mapId(book.novelId), "novelId");
  const nextFiles: BackupMemoryFileEntry[] = [];

  for (const file of book.files) {
    let rel = file.relativePath;
    let content = file.content;

    if (rel.startsWith("chapters/") && rel.endsWith(".md")) {
      const fileName = rel.slice("chapters/".length);
      const parsed = parseChapterMarkdown(content, fileName);
      const nextChapterId = assertSafeId(mapId(parsed.id), "chapterId");
      rel = `chapters/${chapterFileName(parsed.seqOrder, nextChapterId)}`;
      content = serializeChapterMarkdown({
        ...parsed,
        id: nextChapterId,
      });
    } else if (rel.startsWith("bible/") && rel.endsWith(".md")) {
      const parsed = parseBibleMarkdown(content, rel);
      const nextEntityId = assertSafeId(mapId(parsed.id), "entityId");
      rel = `bible/${bibleFileName(parsed.type, nextEntityId)}`;
      content = serializeBibleMarkdown({
        ...parsed,
        id: nextEntityId,
        baseState: remapIdsDeep(parsed.baseState, effectiveIds) as Record<string, unknown>,
      });
    } else if (rel === "ledger/manifest.json") {
      const parsed = JSON.parse(content) as MemoryLedgerManifest;
      content = `${JSON.stringify({
        ...parsed,
        novelId: nextNovelId,
        chapterOrder: (parsed.chapterOrder ?? []).map(mapId),
      }, null, 2)}\n`;
    } else if (rel === "ledger/entities.json") {
      const parsed = JSON.parse(content) as MemoryEntityRecord[];
      const mapped = parsed.map((ent) => {
        const nextId = assertSafeId(mapId(ent.id), "entityId");
        return {
          ...ent,
          id: nextId,
          l1DocPath: ent.l1DocPath ? `bible/${bibleFileName(ent.type, nextId)}` : null,
          baseState: remapIdsDeep(ent.baseState, effectiveIds) as Record<string, unknown>,
        };
      });
      content = `${JSON.stringify(mapped, null, 2)}\n`;
    } else if (rel === "ledger/aliases.json") {
      const parsed = JSON.parse(content) as MemoryAliasRecord[];
      const mapped = parsed.map((al) => ({
        ...al,
        id: assertSafeId(mapId(al.id), "aliasId"),
        entityId: assertSafeId(mapId(al.entityId), "entityId"),
      }));
      content = `${JSON.stringify(mapped, null, 2)}\n`;
    } else if (rel === "ledger/facts.json") {
      const parsed = JSON.parse(content) as MemoryFactRecord[];
      const mapped = parsed.map((fact) => ({
        ...fact,
        id: assertSafeId(mapId(fact.id), "factId"),
        originChapterId: fact.originChapterId ? mapId(fact.originChapterId) : null,
      }));
      content = `${JSON.stringify(mapped, null, 2)}\n`;
    } else if (rel === "ledger/hooks.json") {
      const parsed = JSON.parse(content) as MemoryLedgerHookEntry[];
      const mapped = parsed.map((hook) => ({
        ...hook,
        id: assertSafeId(mapId(hook.id), "hookId"),
        plantedChapterId: mapId(hook.plantedChapterId),
        closedChapterId: hook.closedChapterId ? mapId(hook.closedChapterId) : null,
        entityIds: (hook.entityIds ?? []).map(mapId),
      }));
      content = `${JSON.stringify(mapped, null, 2)}\n`;
    } else if (rel === "ledger/summaries.json") {
      const parsed = JSON.parse(content) as MemorySummaryRecord[];
      const mapped = parsed.map((sum) => ({
        ...sum,
        id: assertSafeId(mapId(sum.id), "summaryId"),
        chapterId: sum.chapterId ? mapId(sum.chapterId) : null,
      }));
      content = `${JSON.stringify(mapped, null, 2)}\n`;
    } else if (rel === "ledger/extraction_runs.json") {
      const parsed = JSON.parse(content) as MemoryExtractionRunRecord[];
      const mapped = parsed.map((runRow) => ({
        ...runRow,
        id: assertSafeId(mapId(runRow.id), "runId"),
        chapterId: assertSafeId(mapId(runRow.chapterId), "chapterId"),
      }));
      content = `${JSON.stringify(mapped, null, 2)}\n`;
    } else if (rel === "ledger/conflicts.json") {
      const parsed = JSON.parse(content) as MemoryConflictRecord[];
      const mapped = parsed.map((conf) => ({
        ...conf,
        id: assertSafeId(mapId(conf.id), "conflictId"),
        chapterId: conf.chapterId ? mapId(conf.chapterId) : null,
        entityId: conf.entityId ? mapId(conf.entityId) : null,
        targetId: conf.targetId ? (effectiveIds.get(conf.targetId) ?? conf.targetId) : null,
        existing: remapIdsDeep(conf.existing, effectiveIds),
        candidate: remapIdsDeep(conf.candidate, effectiveIds),
      }));
      content = `${JSON.stringify(mapped, null, 2)}\n`;
    } else if (rel === "ledger/change_log.jsonl") {
      const lines = content.split(/\r?\n/).filter((l) => l.trim().length > 0);
      const mappedLines = lines.map((line) => {
        const entry = JSON.parse(line) as MemoryChangeLogEntry;
        return JSON.stringify({
          ...entry,
          id: assertSafeId(mapId(entry.id), "changeLogId"),
          runId: entry.runId ? (effectiveIds.get(entry.runId) ?? entry.runId) : null,
          chapterId: entry.chapterId ? mapId(entry.chapterId) : null,
          targetId: effectiveIds.get(entry.targetId) ?? entry.targetId,
          before: remapIdsDeep(entry.before, effectiveIds),
          after: remapIdsDeep(entry.after, effectiveIds),
        });
      });
      content = mappedLines.join("\n") + (mappedLines.length > 0 ? "\n" : "");
    } else if (rel.startsWith("ledger/diffs/") && rel.endsWith(".json")) {
      const parsed = JSON.parse(content) as MemoryChapterLedgerFile;
      const nextChapterId = assertSafeId(mapId(parsed.chapterId), "chapterId");
      rel = `ledger/diffs/${nextChapterId}.json`;
      content = `${JSON.stringify({
        ...parsed,
        chapterId: nextChapterId,
        diffs: (parsed.diffs ?? []).map((d) => ({
          ...d,
          id: assertSafeId(mapId(d.id), "diffId"),
          entityOps: (d.entityOps ?? []).map((op) => ({
            ...op,
            entity_id: mapId(op.entity_id),
            ...(op.old !== undefined ? { old: remapIdsDeep(op.old, effectiveIds) } : {}),
            ...(op.new !== undefined ? { new: remapIdsDeep(op.new, effectiveIds) } : {}),
            ...(op.value !== undefined ? { value: remapIdsDeep(op.value, effectiveIds) } : {}),
          })),
        })),
        entityRefs: (parsed.entityRefs ?? []).map((r) => ({ ...r, entityId: mapId(r.entityId) })),
        knowledgeEdges: (parsed.knowledgeEdges ?? []).map((e) => ({
          ...e,
          id: assertSafeId(mapId(e.id), "edgeId"),
          characterId: mapId(e.characterId),
          factId: mapId(e.factId),
          sinceChapterId: e.sinceChapterId ? mapId(e.sinceChapterId) : nextChapterId,
          untilChapterId: e.untilChapterId ? mapId(e.untilChapterId) : null,
          sourceEntityId: e.sourceEntityId ? mapId(e.sourceEntityId) : null,
          supersededBy: e.supersededBy ? mapId(e.supersededBy) : null,
          originRunId: e.originRunId ? (effectiveIds.get(e.originRunId) ?? e.originRunId) : null,
        })),
      }, null, 2)}\n`;
    }

    nextFiles.push({
      relativePath: rel,
      content,
      sha256: sha256HexUtf8(content),
    });
  }

  return { novelId: nextNovelId, files: nextFiles };
}

/**
 * 将校验后的纯文本记忆双轨写入 books/<novelId>/ 并立即重建派生 memory.db。
 */
export function writeMemoryBookFilesAndRebuild(book: BackupMemoryBookPayload): MemoryRebuildReport {
  const safeNovelId = assertSafeId(book.novelId, "novelId");
  removeBookWorkspaceDir(safeNovelId);
  const bookDir = bookMemoryDir(safeNovelId);
  for (const entry of book.files) {
    const cleanRel = entry.relativePath.replace(/\\/g, "/");
    if (!ALLOWED_MEMORY_BACKUP_PATH_RE.test(cleanRel)) {
      throw new Error(`Disallowed memory backup file path: ${entry.relativePath}`);
    }
    const target = resolveWithinRoot(bookDir, ...cleanRel.split("/"));
    atomicWriteTextFile(target, entry.content);
  }
  return rebuildBookMemoryFromDisk(safeNovelId, { syncToMainDb: false });
}
