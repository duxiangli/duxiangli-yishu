/**
 * 单书记忆引擎统一仓储门面（协调 DDL/连接、章节/实体/伏笔 CRUD、两段式重排同步、FTS5/LIKE 安全检索与重放）
 */
import type { DatabaseSync } from "node:sqlite";
import type {
  CharacterEpistemicView,
  MemoryChapterDiffRecord,
  MemoryChapterRecord,
  MemoryChapterSearchHit,
  MemoryChapterState,
  MemoryDirtyReason,
  MemoryEntityOp,
  MemoryEntityRecord,
  MemoryEntityType,
  MemoryFactRecord,
  MemoryFactStatus,
  MemoryHookPriority,
  MemoryHookRecord,
  MemoryHookState,
  MemorySummaryLevel,
  MemorySummaryRecord,
  MemorySummaryStatus,
  RelevantHookItem,
  WorldLedgerSnapshot,
} from "@/lib/types";
import { estimateTokens, uid } from "@/lib/ui/cn";
import { getBookMemoryDb, getMemoryTxDepth, hasBookMemoryDb, hasBookWorkspace, memoryNowIso, memoryTx } from "./db";
import { scanTimelineConflicts } from "./conflicts";
import { flushBookLedgerFromDb, removeBibleEntityMarkdown, removeChapterMarkdown } from "./disk-writer";
import { hashMemoryText, stripHtmlToPlainText } from "./markdown";
import { queryCharacterEpistemic, queryRelevantHooks, replayWorldState } from "./replay";
import {
  beginExtraction,
  cascadeDirtyByEntities,
  completeExtractionToPendingReview,
  DEFAULT_STALE_EXTRACTION_LOCK_TTL_MS,
  failExtractionToDirty,
  markChapterDirty,
  markOverlappingSummariesStale,
  recoverStaleExtractionLock,
  verifyAndMergeDiff,
  type CompleteExtractionInput,
  type CompleteExtractionResult,
  type VerifyDiffInput,
  type VerifyDiffResult,
} from "./state-machine";

export { hashMemoryText, stripHtmlToPlainText };

function flushIfTopLevel(novelId: string, db: DatabaseSync): void {
  if (getMemoryTxDepth(db) === 0 && hasBookWorkspace(novelId)) {
    flushBookLedgerFromDb(novelId, db);
  }
}

function mapChapterRow(row: Record<string, unknown>): MemoryChapterRecord {
  return {
    id: String(row.id),
    seqOrder: Number(row.seq_order),
    volumeNo: Number(row.volume_no),
    title: String(row.title),
    filePath: String(row.file_path),
    contentHash: String(row.content_hash),
    wordCount: Number(row.word_count),
    inStoryTimeStart: row.in_story_time_start === null ? null : String(row.in_story_time_start),
    inStoryTimeEnd: row.in_story_time_end === null ? null : String(row.in_story_time_end),
    state: row.state as MemoryChapterState,
    dirtyReason: row.dirty_reason === null ? null : String(row.dirty_reason),
    lockedByJobId: row.locked_by_job_id === null ? null : String(row.locked_by_job_id),
    verifiedAt: row.verified_at === null ? null : String(row.verified_at),
    updatedAt: String(row.updated_at),
  };
}

function mapEntityRow(row: Record<string, unknown>): MemoryEntityRecord {
  return {
    id: String(row.id),
    type: row.type as MemoryEntityType,
    name: String(row.name),
    aliases: JSON.parse(String(row.aliases_json || "[]")) as string[],
    l1DocPath: row.l1_doc_path === null ? null : String(row.l1_doc_path),
    baseState: JSON.parse(String(row.base_state_json || "{}")) as Record<string, unknown>,
    isArchived: Number(row.is_archived) === 1,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export interface UpsertMemoryChapterInput {
  id: string;
  seqOrder: number;
  volumeNo?: number;
  title: string;
  filePath?: string;
  bodyText: string;
  wordCount?: number;
  inStoryTimeStart?: string | null;
  inStoryTimeEnd?: string | null;
}

export function upsertMemoryChapter(novelId: string, input: UpsertMemoryChapterInput): MemoryChapterRecord {
  const db = getBookMemoryDb(novelId);
  return memoryTx(db, () => {
    const now = memoryNowIso();
    const cleanBody = input.bodyText.replace(/\r\n/g, "\n");
    const contentHash = hashMemoryText(cleanBody);
    const wordCount = Math.max(0, input.wordCount ?? cleanBody.replace(/\s+/g, "").length);
    const filePath = input.filePath ?? `chapters/${String(input.seqOrder).padStart(4, "0")}-${input.id}.md`;
    const existing = db.prepare("SELECT * FROM chapters WHERE id = ?").get(input.id) as Record<string, unknown> | undefined;

    if (!existing) {
      db.prepare(`
        INSERT INTO chapters (
          id, seq_order, volume_no, title, file_path, content_hash, word_count,
          in_story_time_start, in_story_time_end, state, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'drafting', ?)
      `).run(
        input.id,
        input.seqOrder,
        input.volumeNo ?? 1,
        input.title,
        filePath,
        contentHash,
        wordCount,
        input.inStoryTimeStart ?? null,
        input.inStoryTimeEnd ?? null,
        now,
      );
    } else {
      const contentChanged = String(existing.content_hash) !== contentHash;
      db.prepare(`
        UPDATE chapters
        SET volume_no = ?,
            title = ?,
            file_path = ?,
            word_count = ?,
            in_story_time_start = COALESCE(?, in_story_time_start),
            in_story_time_end = COALESCE(?, in_story_time_end),
            updated_at = ?
        WHERE id = ?
      `).run(
        input.volumeNo ?? Number(existing.volume_no),
        input.title,
        filePath,
        wordCount,
        input.inStoryTimeStart ?? null,
        input.inStoryTimeEnd ?? null,
        now,
        input.id,
      );

      if (Number(existing.seq_order) !== input.seqOrder) {
        const currentRows = db.prepare("SELECT id FROM chapters ORDER BY seq_order ASC").all() as Array<{ id: string }>;
        const others = currentRows.map((r) => r.id).filter((id) => id !== input.id);
        const clamped = Math.max(0, Math.min(input.seqOrder - 1, others.length));
        others.splice(clamped, 0, input.id);
        reorderMemoryChaptersInTx(db, others);
      }

      if (contentChanged) {
        const currentState = String(existing.state) as MemoryChapterState;
        if (currentState === "verified" || currentState === "pending_review" || currentState === "dirty") {
          markChapterDirty(db, input.id, "self_edited", contentHash);
        } else {
          db.prepare("UPDATE chapters SET content_hash = ?, updated_at = ? WHERE id = ?").run(contentHash, now, input.id);
        }
      }
    }

    const existingContent = db.prepare("SELECT doc_id FROM chapter_contents WHERE chapter_id = ?").get(input.id) as { doc_id: number } | undefined;
    const latestSeq = Number((db.prepare("SELECT seq_order FROM chapters WHERE id = ?").get(input.id) as { seq_order: number }).seq_order);
    if (existingContent) {
      db.prepare(`
        UPDATE chapter_contents
        SET seq_order = ?, title = ?, body_text = ?, content_hash = ?, synced_at = ?
        WHERE chapter_id = ?
      `).run(latestSeq, input.title, cleanBody, contentHash, now, input.id);
    } else {
      db.prepare(`
        INSERT INTO chapter_contents (chapter_id, seq_order, title, body_text, content_hash, synced_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(input.id, latestSeq, input.title, cleanBody, contentHash, now);
    }

    return mapChapterRow(db.prepare("SELECT * FROM chapters WHERE id = ?").get(input.id) as Record<string, unknown>);
  });
}

export function getMemoryChapter(novelId: string, chapterId: string): MemoryChapterRecord | undefined {
  const db = getBookMemoryDb(novelId);
  const row = db.prepare("SELECT * FROM chapters WHERE id = ?").get(chapterId) as Record<string, unknown> | undefined;
  return row ? mapChapterRow(row) : undefined;
}

export function listMemoryChapters(novelId: string): MemoryChapterRecord[] {
  const db = getBookMemoryDb(novelId);
  const rows = db.prepare("SELECT * FROM chapters ORDER BY seq_order ASC").all() as Record<string, unknown>[];
  return rows.map(mapChapterRow);
}

export interface UpsertMemoryEntityInput {
  id: string;
  type: MemoryEntityType;
  name: string;
  aliases?: string[];
  l1DocPath?: string | null;
  baseState?: Record<string, unknown>;
  isArchived?: boolean;
}

export function getMemoryEntityBaseState(novelId: string, entityId: string): Record<string, unknown> | undefined {
  if (!hasBookMemoryDb(novelId)) return undefined;
  const db = getBookMemoryDb(novelId);
  const row = db.prepare("SELECT base_state_json FROM entities WHERE id = ?").get(entityId) as { base_state_json: string } | undefined;
  if (!row) return undefined;
  try {
    const parsed = JSON.parse(row.base_state_json) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

export function upsertMemoryEntity(novelId: string, input: UpsertMemoryEntityInput): MemoryEntityRecord {
  const db = getBookMemoryDb(novelId);
  const record = memoryTx(db, () => {
    const now = memoryNowIso();
    const aliasesJson = JSON.stringify(input.aliases ?? []);
    const baseStateJson = JSON.stringify(input.baseState ?? {});
    const archived = input.isArchived ? 1 : 0;
    const existing = db.prepare("SELECT id FROM entities WHERE id = ?").get(input.id) as { id: string } | undefined;
    if (existing) {
      db.prepare(`
        UPDATE entities
        SET type = ?, name = ?, aliases_json = ?, l1_doc_path = ?, base_state_json = ?, is_archived = ?, updated_at = ?
        WHERE id = ?
      `).run(input.type, input.name, aliasesJson, input.l1DocPath ?? null, baseStateJson, archived, now, input.id);
    } else {
      db.prepare(`
        INSERT INTO entities (id, type, name, aliases_json, l1_doc_path, base_state_json, is_archived, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(input.id, input.type, input.name, aliasesJson, input.l1DocPath ?? null, baseStateJson, archived, now, now);
    }
    return mapEntityRow(db.prepare("SELECT * FROM entities WHERE id = ?").get(input.id) as Record<string, unknown>);
  });
  flushIfTopLevel(novelId, db);
  return record;
}

export function archiveMemoryEntityIfIndexed(novelId: string, entityId: string): void {
  if (hasBookWorkspace(novelId)) {
    removeBibleEntityMarkdown(novelId, entityId);
  }
  if (!hasBookMemoryDb(novelId)) return;
  const db = getBookMemoryDb(novelId);
  const changed = memoryTx(db, () => {
    const res = db
      .prepare("UPDATE entities SET is_archived = 1, l1_doc_path = NULL, updated_at = ? WHERE id = ?")
      .run(memoryNowIso(), entityId);
    return Number(res.changes) > 0;
  });
  if (changed) flushIfTopLevel(novelId, db);
}

export interface UpsertMemoryFactInput {
  id?: string;
  code?: string | null;
  summary: string;
  isSecret?: boolean;
  originChapterId?: string | null;
  originSeqOrder?: number;
  status?: MemoryFactStatus;
}

export function upsertMemoryFact(novelId: string, input: UpsertMemoryFactInput): MemoryFactRecord {
  const db = getBookMemoryDb(novelId);
  const record = memoryTx(db, () => {
    const id = input.id ?? uid("fact");
    const now = memoryNowIso();
    const existing = db.prepare("SELECT id FROM facts WHERE id = ?").get(id) as { id: string } | undefined;
    if (existing) {
      db.prepare(`
        UPDATE facts
        SET code = ?, summary = ?, is_secret = ?, origin_chapter_id = ?, origin_seq_order = ?, status = ?
        WHERE id = ?
      `).run(
        input.code ?? null,
        input.summary,
        input.isSecret === false ? 0 : 1,
        input.originChapterId ?? null,
        input.originSeqOrder ?? 0,
        input.status ?? "active",
        id,
      );
    } else {
      db.prepare(`
        INSERT INTO facts (id, code, summary, is_secret, origin_chapter_id, origin_seq_order, status, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id,
        input.code ?? null,
        input.summary,
        input.isSecret === false ? 0 : 1,
        input.originChapterId ?? null,
        input.originSeqOrder ?? 0,
        input.status ?? "active",
        now,
      );
    }
    const row = db.prepare("SELECT * FROM facts WHERE id = ?").get(id) as Record<string, unknown>;
    return {
      id: String(row.id),
      code: row.code === null ? null : String(row.code),
      summary: String(row.summary),
      isSecret: Number(row.is_secret) === 1,
      originChapterId: row.origin_chapter_id === null ? null : String(row.origin_chapter_id),
      originSeqOrder: Number(row.origin_seq_order),
      status: row.status as MemoryFactStatus,
      createdAt: String(row.created_at),
    };
  });
  flushIfTopLevel(novelId, db);
  return record;
}

export interface UpsertMemoryHookInput {
  id?: string;
  title: string;
  description: string;
  plantedChapterId: string;
  plantedSeqOrder?: number;
  targetArc?: string | null;
  expectedPayoffSeq?: number | null;
  state?: MemoryHookState;
  closedChapterId?: string | null;
  closedSeqOrder?: number | null;
  priority?: MemoryHookPriority;
  entityIds?: string[];
}

export function upsertMemoryHook(novelId: string, input: UpsertMemoryHookInput): MemoryHookRecord {
  const db = getBookMemoryDb(novelId);
  const record = memoryTx(db, () => {
    const id = input.id ?? uid("hook");
    const now = memoryNowIso();
    const plantedSeq = input.plantedSeqOrder
      ?? Number((db.prepare("SELECT seq_order FROM chapters WHERE id = ?").get(input.plantedChapterId) as { seq_order: number } | undefined)?.seq_order ?? 1);
    const existing = db.prepare("SELECT id FROM hooks WHERE id = ?").get(id) as { id: string } | undefined;
    if (existing) {
      db.prepare(`
        UPDATE hooks
        SET title = ?, description = ?, planted_chapter_id = ?, planted_seq_order = ?,
            target_arc = ?, expected_payoff_seq = ?, state = ?, closed_chapter_id = ?, closed_seq_order = ?,
            priority = ?, updated_at = ?
        WHERE id = ?
      `).run(
        input.title,
        input.description,
        input.plantedChapterId,
        plantedSeq,
        input.targetArc ?? null,
        input.expectedPayoffSeq ?? null,
        input.state ?? "open",
        input.closedChapterId ?? null,
        input.closedSeqOrder ?? null,
        input.priority ?? "normal",
        now,
        id,
      );
    } else {
      db.prepare(`
        INSERT INTO hooks (
          id, title, description, planted_chapter_id, planted_seq_order,
          target_arc, expected_payoff_seq, state, closed_chapter_id, closed_seq_order, priority, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id,
        input.title,
        input.description,
        input.plantedChapterId,
        plantedSeq,
        input.targetArc ?? null,
        input.expectedPayoffSeq ?? null,
        input.state ?? "open",
        input.closedChapterId ?? null,
        input.closedSeqOrder ?? null,
        input.priority ?? "normal",
        now,
      );
    }

    if (input.entityIds) {
      db.prepare("DELETE FROM hook_entities WHERE hook_id = ?").run(id);
      const linkStmt = db.prepare("INSERT OR IGNORE INTO hook_entities (hook_id, entity_id) VALUES (?, ?)");
      for (const eid of input.entityIds) linkStmt.run(id, eid);
    }

    const row = db.prepare("SELECT * FROM hooks WHERE id = ?").get(id) as Record<string, unknown>;
    return {
      id: String(row.id),
      title: String(row.title),
      description: String(row.description),
      plantedChapterId: String(row.planted_chapter_id),
      plantedSeqOrder: Number(row.planted_seq_order),
      targetArc: row.target_arc === null ? null : String(row.target_arc),
      expectedPayoffSeq: row.expected_payoff_seq === null ? null : Number(row.expected_payoff_seq),
      state: row.state as MemoryHookState,
      closedChapterId: row.closed_chapter_id === null ? null : String(row.closed_chapter_id),
      closedSeqOrder: row.closed_seq_order === null ? null : Number(row.closed_seq_order),
      priority: row.priority as MemoryHookPriority,
      updatedAt: String(row.updated_at),
    };
  });
  flushIfTopLevel(novelId, db);
  return record;
}

export interface UpsertMemorySummaryInput {
  id?: string;
  level: MemorySummaryLevel;
  startSeq: number;
  endSeq: number;
  chapterId?: string | null;
  content: string;
  status?: MemorySummaryStatus;
}

export function upsertMemorySummary(novelId: string, input: UpsertMemorySummaryInput): MemorySummaryRecord {
  const db = getBookMemoryDb(novelId);
  const record = memoryTx(db, () => {
    const now = memoryNowIso();
    const tokenEstimate = estimateTokens(input.content);
    const status = input.status ?? "verified";
    let existingId = input.id;
    if (!existingId && input.level === "chapter" && input.chapterId) {
      const existing = db
        .prepare("SELECT id FROM summaries WHERE chapter_id = ? AND level = 'chapter'")
        .get(input.chapterId) as { id: string } | undefined;
      existingId = existing?.id;
    }
    const id = existingId ?? uid("sum");
    const exists = db.prepare("SELECT id FROM summaries WHERE id = ?").get(id) as { id: string } | undefined;
    if (exists) {
      db.prepare(`
        UPDATE summaries
        SET level = ?, start_seq = ?, end_seq = ?, chapter_id = ?, content = ?, token_estimate = ?, status = ?, updated_at = ?
        WHERE id = ?
      `).run(input.level, input.startSeq, input.endSeq, input.chapterId ?? null, input.content, tokenEstimate, status, now, id);
    } else {
      db.prepare(`
        INSERT INTO summaries (id, level, start_seq, end_seq, chapter_id, content, token_estimate, status, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(id, input.level, input.startSeq, input.endSeq, input.chapterId ?? null, input.content, tokenEstimate, status, now);
    }
    const row = db.prepare("SELECT * FROM summaries WHERE id = ?").get(id) as Record<string, unknown>;
    return {
      id: String(row.id),
      level: row.level as MemorySummaryLevel,
      startSeq: Number(row.start_seq),
      endSeq: Number(row.end_seq),
      chapterId: row.chapter_id === null ? null : String(row.chapter_id),
      content: String(row.content),
      tokenEstimate: Number(row.token_estimate),
      status: row.status as MemorySummaryStatus,
      updatedAt: String(row.updated_at),
    };
  });
  flushIfTopLevel(novelId, db);
  return record;
}

function reorderMemoryChaptersInTx(db: DatabaseSync, orderedChapterIds: readonly string[]): number[] {
  const existing = db.prepare("SELECT id, seq_order FROM chapters ORDER BY seq_order ASC").all() as Array<{ id: string; seq_order: number }>;
  const oldSeqById = new Map(existing.map((row) => [row.id, Number(row.seq_order)]));
  const newOrderIds = orderedChapterIds.filter((id) => oldSeqById.has(id));
  const included = new Set(newOrderIds);
  for (const row of existing) {
    if (!included.has(row.id)) newOrderIds.push(row.id);
  }

  let minAffectedSeq = Infinity;
  const newSeqById = new Map<string, number>();
  const oldToNewSeq = new Map<number, number>();
  newOrderIds.forEach((id, idx) => {
    const newSeq = idx + 1;
    const oldSeq = oldSeqById.get(id)!;
    newSeqById.set(id, newSeq);
    oldToNewSeq.set(oldSeq, newSeq);
    if (newSeq !== oldSeq) {
      minAffectedSeq = Math.min(minAffectedSeq, oldSeq, newSeq);
    }
  });

  if (!Number.isFinite(minAffectedSeq)) return [];

  const now = memoryNowIso();
  // 两段式负偏移规避 UNIQUE(seq_order) 碰撞
  const tempShiftStmt = db.prepare("UPDATE chapters SET seq_order = ? WHERE id = ?");
  for (const [id, oldSeq] of oldSeqById.entries()) {
    tempShiftStmt.run(-(oldSeq + 1_000_000), id);
  }

  const updateChapSeq = db.prepare("UPDATE chapters SET seq_order = ?, updated_at = ? WHERE id = ?");
  const updateDiffSeq = db.prepare("UPDATE chapter_diffs SET seq_order = ? WHERE chapter_id = ?");
  const updateRefSeq = db.prepare("UPDATE diff_entity_refs SET seq_order = ? WHERE chapter_id = ?");
  const updateEdgeSeq = db.prepare("UPDATE knowledge_edges SET seq_order = ? WHERE COALESCE(since_chapter_id, chapter_id) = ?");
  const updateEdgeUntilSeq = db.prepare("UPDATE knowledge_edges SET until_seq_order = ? WHERE until_chapter_id = ?");
  const updateContentSeq = db.prepare("UPDATE chapter_contents SET seq_order = ? WHERE chapter_id = ?");
  const updateFactSeq = db.prepare("UPDATE facts SET origin_seq_order = ? WHERE origin_chapter_id = ?");
  const updateHookPlantSeq = db.prepare("UPDATE hooks SET planted_seq_order = ?, updated_at = ? WHERE planted_chapter_id = ?");
  const updateHookCloseSeq = db.prepare("UPDATE hooks SET closed_seq_order = ?, updated_at = ? WHERE closed_chapter_id = ?");
  const updateChapterSummarySeq = db.prepare("UPDATE summaries SET start_seq = ?, end_seq = ?, status = 'stale', updated_at = ? WHERE chapter_id = ? AND level = 'chapter'");

  for (const [id, newSeq] of newSeqById.entries()) {
    updateChapSeq.run(newSeq, now, id);
    updateDiffSeq.run(newSeq, id);
    updateRefSeq.run(newSeq, id);
    updateEdgeSeq.run(newSeq, id);
    updateEdgeUntilSeq.run(newSeq, id);
    updateContentSeq.run(newSeq, id);
    updateFactSeq.run(newSeq, id);
    updateHookPlantSeq.run(newSeq, now, id);
    updateHookCloseSeq.run(newSeq, now, id);
    if (newSeq >= minAffectedSeq || oldSeqById.get(id)! >= minAffectedSeq) {
      updateChapterSummarySeq.run(newSeq, newSeq, now, id);
    } else {
      db.prepare("UPDATE summaries SET start_seq = ?, end_seq = ? WHERE chapter_id = ? AND level = 'chapter'").run(newSeq, newSeq, id);
    }
  }

  // 同步映射 hooks.expected_payoff_seq
  const payoffHooks = db
    .prepare("SELECT id, expected_payoff_seq FROM hooks WHERE expected_payoff_seq IS NOT NULL")
    .all() as Array<{ id: string; expected_payoff_seq: number }>;
  const updateHookPayoff = db.prepare("UPDATE hooks SET expected_payoff_seq = ?, updated_at = ? WHERE id = ?");
  for (const h of payoffHooks) {
    const mapped = oldToNewSeq.get(Number(h.expected_payoff_seq));
    if (mapped !== undefined && mapped !== Number(h.expected_payoff_seq)) {
      updateHookPayoff.run(mapped, now, h.id);
    }
  }

  // 因果防呆：受波及区间起的已入账章节标记 dirty(chapter_reordered)，跨区间摘要标 stale
  db.prepare(`
    UPDATE chapters
    SET state = 'dirty',
        dirty_reason = 'chapter_reordered',
        updated_at = ?
    WHERE seq_order >= ?
      AND state = 'verified'
  `).run(now, minAffectedSeq);

  db.prepare(`
    UPDATE summaries
    SET status = 'stale',
        updated_at = ?
    WHERE end_seq >= ?
  `).run(now, minAffectedSeq);

  scanTimelineConflicts(db);

  return [minAffectedSeq];
}

/**
 * 两段式章节重排，同步全库全部 seq_order 并对受影响区间标脏/标旧。
 */
export function reorderMemoryChapters(novelId: string, orderedChapterIds: readonly string[]): MemoryChapterRecord[] {
  const db = getBookMemoryDb(novelId);
  memoryTx(db, () => {
    reorderMemoryChaptersInTx(db, orderedChapterIds);
  });
  flushIfTopLevel(novelId, db);
  return listMemoryChapters(novelId);
}

export function deleteMemoryChapterIfIndexed(novelId: string, chapterId: string): void {
  if (hasBookWorkspace(novelId)) {
    removeChapterMarkdown(novelId, chapterId);
  }
  if (!hasBookMemoryDb(novelId)) return;
  const db = getBookMemoryDb(novelId);
  const changed = memoryTx(db, () => {
    const res = db.prepare("DELETE FROM chapters WHERE id = ?").run(chapterId);
    return Number(res.changes) > 0;
  });
  if (changed) flushIfTopLevel(novelId, db);
}

/**
 * 历史正文反查（Patch 4a：>=3 字走 FTS5 trigram 转义安全匹配；1–2 字走 LIKE ESCAPE '\'）。
 */
export function searchMemoryChapters(
  novelId: string,
  query: string,
  limit = 20,
): MemoryChapterSearchHit[] {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const db = getBookMemoryDb(novelId);
  const safeLimit = Math.max(1, Math.min(Math.round(limit), 100));

  if (trimmed.length >= 3) {
    const ftsPhrase = `"${trimmed.replace(/"/g, '""')}"`;
    const rows = db
      .prepare(`
        SELECT cc.chapter_id, cc.seq_order, cc.title,
               snippet(chapter_fts, 1, '[', ']', '…', 24) AS hit
        FROM chapter_fts
        JOIN chapter_contents cc ON cc.doc_id = chapter_fts.rowid
        WHERE chapter_fts MATCH ?
        ORDER BY bm25(chapter_fts)
        LIMIT ?
      `)
      .all(ftsPhrase, safeLimit) as Array<{ chapter_id: string; seq_order: number; title: string; hit: string }>;

    return rows.map((row) => ({
      chapterId: row.chapter_id,
      seqOrder: Number(row.seq_order),
      title: row.title,
      snippet: row.hit ?? "",
      matchMode: "fts5",
    }));
  }

  const escaped = trimmed.replace(/[\\%_]/g, "\\$&");
  const likePattern = `%${escaped}%`;
  const rows = db
    .prepare(`
      SELECT chapter_id, seq_order, title, substr(body_text, 1, 160) AS body_preview
      FROM chapter_contents
      WHERE title LIKE ? ESCAPE '\\'
         OR body_text LIKE ? ESCAPE '\\'
      ORDER BY seq_order ASC
      LIMIT ?
    `)
    .all(likePattern, likePattern, safeLimit) as Array<{
    chapter_id: string;
    seq_order: number;
    title: string;
    body_preview: string;
  }>;

  return rows.map((row) => ({
    chapterId: row.chapter_id,
    seqOrder: Number(row.seq_order),
    title: row.title,
    snippet: row.body_preview,
    matchMode: "like",
  }));
}

export function listChapterDiffs(novelId: string, chapterId: string): MemoryChapterDiffRecord[] {
  const db = getBookMemoryDb(novelId);
  const rows = db
    .prepare("SELECT * FROM chapter_diffs WHERE chapter_id = ? ORDER BY diff_version DESC")
    .all(chapterId) as Record<string, unknown>[];
  return rows.map((row) => ({
    id: String(row.id),
    chapterId: String(row.chapter_id),
    seqOrder: Number(row.seq_order),
    diffVersion: Number(row.diff_version),
    diffSeq: Number(row.diff_seq ?? row.diff_version),
    sourceContentHash: String(row.source_content_hash),
    status: row.status as MemoryChapterDiffRecord["status"],
    timeCursorDelta: row.time_cursor_delta === null ? null : String(row.time_cursor_delta),
    entityOps: JSON.parse(String(row.entity_ops_json || "[]")) as MemoryEntityOp[],
    rawLlmOutput: row.raw_llm_output_json ? (JSON.parse(String(row.raw_llm_output_json)) as unknown) : null,
    createdAt: String(row.created_at),
    reviewedAt: row.reviewed_at === null ? null : String(row.reviewed_at),
  }));
}

export function getBookReplaySnapshot(novelId: string, targetSeq: number): WorldLedgerSnapshot {
  return replayWorldState(getBookMemoryDb(novelId), targetSeq);
}

export function getBookCharacterEpistemic(
  novelId: string,
  characterId: string,
  targetSeq: number,
): CharacterEpistemicView {
  return queryCharacterEpistemic(getBookMemoryDb(novelId), characterId, targetSeq);
}

export function getBookRelevantHooks(
  novelId: string,
  targetSeq: number,
  castEntityIds: readonly string[],
): RelevantHookItem[] {
  return queryRelevantHooks(getBookMemoryDb(novelId), targetSeq, castEntityIds);
}

export function beginBookChapterExtraction(
  novelId: string,
  chapterId: string,
  jobId: string,
  options?: { staleTtlMs?: number; nowMs?: number },
): { seqOrder: number; contentHash: string } {
  return beginExtraction(getBookMemoryDb(novelId), chapterId, jobId, options);
}

export function recoverBookStaleExtractionLock(
  novelId: string,
  chapterId: string,
  staleTtlMs = DEFAULT_STALE_EXTRACTION_LOCK_TTL_MS,
  nowMs = Date.now(),
): boolean {
  return recoverStaleExtractionLock(getBookMemoryDb(novelId), chapterId, staleTtlMs, nowMs);
}

export function completeBookChapterExtraction(novelId: string, input: CompleteExtractionInput): CompleteExtractionResult {
  return completeExtractionToPendingReview(getBookMemoryDb(novelId), input);
}

export function failBookChapterExtraction(novelId: string, chapterId: string, jobId: string, reason?: MemoryDirtyReason): boolean {
  return failExtractionToDirty(getBookMemoryDb(novelId), chapterId, jobId, reason);
}

export function verifyBookChapterDiff(novelId: string, input: VerifyDiffInput): VerifyDiffResult {
  return verifyAndMergeDiff(getBookMemoryDb(novelId), input);
}

export function markBookChapterDirty(novelId: string, chapterId: string, reason: MemoryDirtyReason): void {
  const db = getBookMemoryDb(novelId);
  markChapterDirty(db, chapterId, reason);
  flushIfTopLevel(novelId, db);
}

export function cascadeBookDirtyByEntities(novelId: string, editedSeq: number, changedEntityIds: readonly string[]): string[] {
  const db = getBookMemoryDb(novelId);
  const affected = cascadeDirtyByEntities(db, editedSeq, changedEntityIds);
  if (affected.length > 0) flushIfTopLevel(novelId, db);
  return affected;
}

/**
 * 现有主库编辑章节后的低侵入联动钩子：
 * 仅当该作品已建立 books/<novelId>/memory.db 且该章已入索引时同步正文字段并标脏。
 */
export function notifyMemoryChapterContentEditedIfIndexed(
  novelId: string,
  chapterId: string,
  htmlOrText: string,
  title: string,
): void {
  if (!hasBookMemoryDb(novelId)) return;
  const db = getBookMemoryDb(novelId);
  const updated = memoryTx(db, () => {
    const row = db
      .prepare("SELECT id, seq_order, title, state, content_hash, locked_by_job_id FROM chapters WHERE id = ?")
      .get(chapterId) as { id: string; seq_order: number; title: string; state: MemoryChapterState; content_hash: string; locked_by_job_id: string | null } | undefined;
    if (!row) return false;

    const cleanBody = stripHtmlToPlainText(htmlOrText);
    const nextHash = hashMemoryText(cleanBody);
    const now = memoryNowIso();
    const contentChanged = nextHash !== row.content_hash;
    const titleChanged = title !== row.title;

    if (contentChanged && (row.state === "verified" || row.state === "pending_review" || row.state === "dirty")) {
      markChapterDirty(db, chapterId, "self_edited", nextHash);
      if (titleChanged) {
        db.prepare("UPDATE chapters SET title = ?, word_count = ?, updated_at = ? WHERE id = ?")
          .run(title, cleanBody.replace(/\s+/g, "").length, now, chapterId);
      }
    } else if (contentChanged || titleChanged) {
      db.prepare("UPDATE chapters SET content_hash = ?, title = ?, word_count = ?, updated_at = ? WHERE id = ?")
        .run(nextHash, title, cleanBody.replace(/\s+/g, "").length, now, chapterId);
      if (contentChanged && row.state === "extracting") {
        // 中途编辑：completeExtractionToPendingReview 的 source_content_hash 护栏将捕获并丢弃旧结果
        markOverlappingSummariesStale(db, chapterId, Number(row.seq_order), now);
      }
    }

    const existingContent = db.prepare("SELECT doc_id FROM chapter_contents WHERE chapter_id = ?").get(chapterId) as { doc_id: number } | undefined;
    if (existingContent) {
      db.prepare("UPDATE chapter_contents SET title = ?, body_text = ?, content_hash = ?, synced_at = ? WHERE chapter_id = ?")
        .run(title, cleanBody, nextHash, now, chapterId);
    } else {
      db.prepare("INSERT INTO chapter_contents (chapter_id, seq_order, title, body_text, content_hash, synced_at) VALUES (?, ?, ?, ?, ?, ?)")
        .run(chapterId, Number(row.seq_order), title, cleanBody, nextHash, now);
    }
    return contentChanged || titleChanged;
  });
  if (updated) flushIfTopLevel(novelId, db);
}

export { MemoryStateError } from "./state-machine";
export type { CompleteExtractionInput, CompleteExtractionResult, VerifyDiffInput, VerifyDiffResult } from "./state-machine";
