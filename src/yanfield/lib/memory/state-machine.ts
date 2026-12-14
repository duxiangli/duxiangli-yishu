/**
 * 记忆引擎单向章节状态机、并发锁护栏与事件溯源 Diff 合并/标脏逻辑
 */
import type { DatabaseSync } from "node:sqlite";
import type {
  MemoryChapterState,
  MemoryDirtyReason,
  MemoryEntityAccessType,
  MemoryEntityOp,
} from "@/lib/types";
import { estimateTokens, uid } from "@/lib/ui/cn";
import { getMemoryTxDepth, getNovelIdForBookMemoryDb, hasBookWorkspace, memoryNowIso, memoryTx } from "./db";
import { scanTimelineConflicts } from "./conflicts";
import { flushBookLedgerFromDb } from "./disk-writer";
import { nextChapterDiffSeq } from "./reconcile";
import {
  entityOpSchema,
  hookStateForOp,
  parseChapterDiffProposal,
  type ChapterDiffProposal,
  type ProposedHookOpInput,
  type ProposedKnowledgeEdgeInput,
} from "./schema";
import { z } from "zod";

export class MemoryStateError extends Error {
  constructor(
    public readonly code:
      | "CHAPTER_NOT_FOUND"
      | "EXTRACTION_LOCKED_OR_INVALID_STATE"
      | "EXTRACTION_LOCK_MISMATCH"
      | "INVALID_DIFF_SCHEMA"
      | "DIFF_NOT_FOUND"
      | "INVALID_STATE_TRANSITION"
      | "STALE_CONTENT_HASH",
    message: string,
  ) {
    super(message);
    this.name = "MemoryStateError";
  }
}

interface ChapterRow {
  id: string;
  seq_order: number;
  content_hash: string;
  state: MemoryChapterState;
  dirty_reason: string | null;
  locked_by_job_id: string | null;
  updated_at?: string | null;
}

export const DEFAULT_STALE_EXTRACTION_LOCK_TTL_MS = 5 * 60_000;

interface DiffRow {
  id: string;
  chapter_id: string;
  seq_order: number;
  diff_version: number;
  source_content_hash: string;
  status: string;
  time_cursor_delta: string | null;
  entity_ops_json: string;
}

function getChapterRow(db: DatabaseSync, chapterId: string): ChapterRow {
  const row = db
    .prepare("SELECT id, seq_order, content_hash, state, dirty_reason, locked_by_job_id, updated_at FROM chapters WHERE id = ?")
    .get(chapterId) as ChapterRow | undefined;
  if (!row) throw new MemoryStateError("CHAPTER_NOT_FOUND", `Memory chapter not found: ${chapterId}`);
  return row;
}

/**
 * 回收超时孤儿抽取锁：若章节处于 extracting 且对应活跃 extraction_runs（或章节更新时间）超过 staleTtlMs，
 * 自动释放 locked_by_job_id 并将章节复位为 dirty，防止进程崩溃导致永久死锁。
 */
export function recoverStaleExtractionLock(
  db: DatabaseSync,
  chapterId: string,
  staleTtlMs = DEFAULT_STALE_EXTRACTION_LOCK_TTL_MS,
  nowMs = Date.now(),
): boolean {
  const row = getChapterRow(db, chapterId);
  if (row.state !== "extracting" || !row.locked_by_job_id) return false;

  const runRow = db
    .prepare(
      `SELECT id, status, started_at, finished_at
       FROM extraction_runs
       WHERE chapter_id = ?
       ORDER BY started_at DESC
       LIMIT 1`,
    )
    .get(chapterId) as
    | { id: string; status: string; started_at: string | null; finished_at: string | null }
    | undefined;

  const refIso = runRow?.started_at || row.updated_at || "";
  const refMs = refIso ? Date.parse(refIso) : Number.NaN;
  if (!Number.isFinite(refMs)) return false;
  if (nowMs - refMs < staleTtlMs) return false;

  const nowIso = new Date(nowMs).toISOString();
  db.prepare(
    `UPDATE chapters
     SET state = 'dirty',
         locked_by_job_id = NULL,
         dirty_reason = COALESCE(dirty_reason, 'manual_dirty'),
         updated_at = ?
     WHERE id = ? AND state = 'extracting' AND locked_by_job_id = ?`,
  ).run(nowIso, chapterId, row.locked_by_job_id);

  if (runRow && runRow.status === "running") {
    db.prepare(
      `UPDATE extraction_runs
       SET status = 'failed',
           error = 'stale_lock_recovered',
           finished_at = ?
       WHERE id = ? AND status = 'running'`,
    ).run(nowIso, runRow.id);
  }
  return true;
}

/**
 * 同步将与 seq_order 重叠的分级摘要（chapter / arc / volume）标为 stale。
 */
export function markOverlappingSummariesStale(
  db: DatabaseSync,
  chapterId: string,
  seqOrder: number,
  now = memoryNowIso(),
): void {
  db.prepare(`
    UPDATE summaries
    SET status = 'stale',
        updated_at = ?
    WHERE chapter_id = ?
       OR (start_seq <= ? AND end_seq >= ?)
  `).run(now, chapterId, seqOrder, seqOrder);
}

/**
 * 状态跃迁：drafting / dirty -> extracting。
 * 必须原子抢占 locked_by_job_id；若从 dirty 启动，清除本章旧 proposed 草稿。
 */
export function beginExtraction(
  db: DatabaseSync,
  chapterId: string,
  jobId: string,
  options?: { staleTtlMs?: number; nowMs?: number },
): { seqOrder: number; contentHash: string } {
  const trimmedJob = jobId.trim();
  if (!trimmedJob) throw new Error("jobId is required");

  return memoryTx(db, () => {
    const staleTtlMs = options?.staleTtlMs ?? DEFAULT_STALE_EXTRACTION_LOCK_TTL_MS;
    const nowMs = options?.nowMs ?? Date.now();
    // 尝试自动回收超时孤儿锁（未超时绝不抢占，保持并发锁强互斥）
    // 只吞掉「章节尚不存在」（由下方 UPDATE 的 changes 判定统一处理）；
    // 任何其他异常（SQL 列名错误、锁占用、IO 失败）必须原样抛出，
    // 否则 memoryTx 会带着半途状态继续，章节永久卡在 extracting。
    try {
      recoverStaleExtractionLock(db, chapterId, staleTtlMs, nowMs);
    } catch (error) {
      if (!(error instanceof MemoryStateError && error.code === "CHAPTER_NOT_FOUND")) throw error;
    }
    const now = memoryNowIso();
    const res = db
      .prepare(`
        UPDATE chapters
        SET state = 'extracting',
            locked_by_job_id = ?,
            updated_at = ?
        WHERE id = ?
          AND state IN ('drafting', 'dirty')
          AND locked_by_job_id IS NULL
      `)
      .run(trimmedJob, now, chapterId);

    if (Number(res.changes) !== 1) {
      const current = getChapterRow(db, chapterId);
      if (current.locked_by_job_id) {
        throw new MemoryStateError(
          "EXTRACTION_LOCKED_OR_INVALID_STATE",
          `Chapter ${chapterId} is already locked by extraction job ${current.locked_by_job_id}`,
        );
      }
      throw new MemoryStateError(
        "EXTRACTION_LOCKED_OR_INVALID_STATE",
        `Cannot start extraction from state '${current.state}' for chapter ${chapterId}`,
      );
    }

    db.prepare("DELETE FROM chapter_diffs WHERE chapter_id = ? AND status = 'proposed'").run(chapterId);
    db.prepare("DELETE FROM knowledge_edges WHERE chapter_id = ? AND status = 'proposed'").run(chapterId);

    const lockedRow = getChapterRow(db, chapterId);
    return { seqOrder: Number(lockedRow.seq_order), contentHash: lockedRow.content_hash };
  });
}

function resolveOrCreateFact(
  db: DatabaseSync,
  edge: ProposedKnowledgeEdgeInput,
  chapterId: string,
  seqOrder: number,
  now: string,
): string {
  if (edge.fact_id) {
    const existing = db.prepare("SELECT id FROM facts WHERE id = ?").get(edge.fact_id) as { id: string } | undefined;
    if (existing) return existing.id;
    const summary = edge.fact_summary?.trim();
    if (!summary) throw new Error(`Referenced fact_id '${edge.fact_id}' does not exist and no fact_summary provided`);
    db.prepare(`
      INSERT INTO facts (id, code, summary, is_secret, origin_chapter_id, origin_seq_order, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 'active', ?)
    `).run(edge.fact_id, edge.fact_code ?? null, summary, edge.is_secret === false ? 0 : 1, chapterId, seqOrder, now);
    return edge.fact_id;
  }

  const factId = uid("fact");
  const summary = edge.fact_summary?.trim() || "未命名事实";
  db.prepare(`
    INSERT INTO facts (id, code, summary, is_secret, origin_chapter_id, origin_seq_order, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 'active', ?)
  `).run(factId, edge.fact_code ?? null, summary, edge.is_secret === false ? 0 : 1, chapterId, seqOrder, now);
  return factId;
}

export interface CompleteExtractionInput {
  chapterId: string;
  jobId: string;
  sourceContentHash: string;
  proposal: ChapterDiffProposal | unknown;
  rawLlmOutput?: unknown;
}

export type CompleteExtractionResult =
  | { accepted: true; diffId: string; diffVersion: number }
  | { accepted: false; reason: "stale_content_hash" };

/**
 * 状态跃迁：extracting -> pending_review（或若正文在中途被改写，则丢弃并退回 dirty）。
 */
export function completeExtractionToPendingReview(
  db: DatabaseSync,
  input: CompleteExtractionInput,
): CompleteExtractionResult {
  let proposal: ChapterDiffProposal;
  try {
    proposal = parseChapterDiffProposal(input.proposal);
  } catch (error) {
    throw new MemoryStateError(
      "INVALID_DIFF_SCHEMA",
      error instanceof Error ? error.message : String(error),
    );
  }

  return memoryTx(db, () => {
    const row = getChapterRow(db, input.chapterId);
    if (row.state !== "extracting" || row.locked_by_job_id !== input.jobId) {
      throw new MemoryStateError(
        "EXTRACTION_LOCK_MISMATCH",
        `Chapter ${input.chapterId} is not extracting under job ${input.jobId} (state=${row.state}, lock=${row.locked_by_job_id})`,
      );
    }

    const now = memoryNowIso();
    if (input.sourceContentHash !== row.content_hash) {
      db.prepare(`
        UPDATE chapters
        SET state = 'dirty',
            dirty_reason = 'self_edited',
            locked_by_job_id = NULL,
            updated_at = ?
        WHERE id = ?
      `).run(now, input.chapterId);
      markOverlappingSummariesStale(db, input.chapterId, Number(row.seq_order), now);
      return { accepted: false, reason: "stale_content_hash" };
    }

    db.prepare("DELETE FROM chapter_diffs WHERE chapter_id = ? AND status = 'proposed'").run(input.chapterId);
    db.prepare("DELETE FROM knowledge_edges WHERE chapter_id = ? AND status = 'proposed'").run(input.chapterId);

    const maxVerRow = db
      .prepare("SELECT COALESCE(MAX(diff_version), 0) AS max_ver FROM chapter_diffs WHERE chapter_id = ?")
      .get(input.chapterId) as { max_ver: number };
    const diffVersion = Number(maxVerRow.max_ver) + 1;
    const diffSeq = nextChapterDiffSeq(db, input.chapterId);
    const diffId = uid("diff");
    const payloadToStore = input.rawLlmOutput === undefined ? proposal : input.rawLlmOutput;

    db.prepare(`
      INSERT INTO chapter_diffs (
        id, chapter_id, seq_order, diff_version, diff_seq, source_content_hash,
        status, time_cursor_delta, entity_ops_json, raw_llm_output_json, created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, 'proposed', ?, ?, ?, ?)
    `).run(
      diffId,
      input.chapterId,
      Number(row.seq_order),
      diffVersion,
      diffSeq,
      input.sourceContentHash,
      proposal.time_cursor_delta ?? null,
      JSON.stringify(proposal.entity_ops),
      JSON.stringify(payloadToStore),
      now,
    );

    const insertEdge = db.prepare(`
      INSERT INTO knowledge_edges (
        id, character_id, fact_id, chapter_id, seq_order, since_chapter_id,
        source_type, confidence, source_entity_id, evidence_excerpt, status, source, origin_run_id, created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'proposed', 'llm', ?, ?)
    `);

    for (const edge of proposal.knowledge_edges) {
      const factId = resolveOrCreateFact(db, edge, input.chapterId, Number(row.seq_order), now);
      insertEdge.run(
        edge.id ?? uid("ke"),
        edge.character_id,
        factId,
        input.chapterId,
        Number(row.seq_order),
        input.chapterId,
        edge.source_type,
        edge.confidence ?? "certain",
        edge.source_entity_id ?? null,
        edge.evidence_excerpt ?? null,
        diffId,
        now,
      );
    }

    db.prepare(`
      UPDATE chapters
      SET state = 'pending_review',
          locked_by_job_id = NULL,
          updated_at = ?
      WHERE id = ?
    `).run(now, input.chapterId);

    return { accepted: true, diffId, diffVersion };
  });
}

/**
 * 状态跃迁：extracting -> dirty（请求超时、断网或 Schema 校验失败）。
 * 释放锁，保留已有的 verified 数据不受损。
 */
export function failExtractionToDirty(
  db: DatabaseSync,
  chapterId: string,
  jobId: string,
  reason: MemoryDirtyReason = "manual_mark",
): boolean {
  return memoryTx(db, () => {
    const now = memoryNowIso();
    const res = db
      .prepare(`
        UPDATE chapters
        SET state = 'dirty',
            dirty_reason = COALESCE(dirty_reason, ?),
            locked_by_job_id = NULL,
            updated_at = ?
        WHERE id = ?
          AND state = 'extracting'
          AND locked_by_job_id = ?
      `)
      .run(reason, now, chapterId, jobId);
    return Number(res.changes) === 1;
  });
}

/**
 * 标记章节为 dirty（含 self_edited / upstream_cascade / manual_mark / chapter_reordered），
 * 并同步将该章及跨该章的汇总摘要标为 stale。
 */
export function markChapterDirty(
  db: DatabaseSync,
  chapterId: string,
  reason: MemoryDirtyReason,
  newContentHash?: string,
): void {
  memoryTx(db, () => {
    const row = getChapterRow(db, chapterId);
    const now = memoryNowIso();
    if (reason === "self_edited") {
      db.prepare("UPDATE chapter_diffs SET status = 'rejected', reviewed_at = ? WHERE chapter_id = ? AND status = 'proposed'").run(now, chapterId);
      db.prepare("UPDATE knowledge_edges SET status = 'retracted' WHERE chapter_id = ? AND status = 'proposed'").run(chapterId);
    }
    if (newContentHash !== undefined) {
      db.prepare(`
        UPDATE chapters
        SET state = 'dirty',
            dirty_reason = ?,
            locked_by_job_id = NULL,
            content_hash = ?,
            updated_at = ?
        WHERE id = ?
      `).run(reason, newContentHash, now, chapterId);
    } else {
      db.prepare(`
        UPDATE chapters
        SET state = 'dirty',
            dirty_reason = ?,
            locked_by_job_id = NULL,
            updated_at = ?
        WHERE id = ?
      `).run(reason, now, chapterId);
    }
    markOverlappingSummariesStale(db, chapterId, Number(row.seq_order), now);
  });
}

/**
 * 实体级下游脏级联：仅将 seq_order > editedSeq 且读写/提及了 changedEntityIds 的 verified 章节置为 dirty，
 * 绝不静默重算，同时把受波及章节对应的 summaries 置为 stale。
 */
export function cascadeDirtyByEntities(
  db: DatabaseSync,
  editedSeq: number,
  changedEntityIds: readonly string[],
): string[] {
  const uniqueEntities = [...new Set(changedEntityIds.filter((id) => typeof id === "string" && id.trim().length > 0))];
  if (uniqueEntities.length === 0) return [];

  return memoryTx(db, () => {
    const marks = uniqueEntities.map(() => "?").join(", ");
    const affected = db
      .prepare(`
        SELECT id, seq_order
        FROM chapters
        WHERE seq_order > ?
          AND state = 'verified'
          AND id IN (
            SELECT DISTINCT chapter_id
            FROM diff_entity_refs
            WHERE entity_id IN (${marks})
              AND seq_order > ?
          )
      `)
      .all(editedSeq, ...uniqueEntities, editedSeq) as Array<{ id: string; seq_order: number }>;

    if (affected.length === 0) return [];

    db.prepare(`
      UPDATE chapters
      SET state = 'dirty',
          dirty_reason = 'upstream_cascade',
          updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE seq_order > ?
        AND state = 'verified'
        AND id IN (
          SELECT DISTINCT chapter_id
          FROM diff_entity_refs
          WHERE entity_id IN (${marks})
            AND seq_order > ?
        )
    `).run(editedSeq, ...uniqueEntities, editedSeq);

    const now = memoryNowIso();
    for (const row of affected) {
      markOverlappingSummariesStale(db, row.id, Number(row.seq_order), now);
    }

    return affected.map((row) => row.id);
  });
}

export interface VerifyDiffInput {
  chapterId: string;
  diffId: string;
  entityOps?: MemoryEntityOp[];
  entityRefs?: Array<{ entity_id: string; access_type: MemoryEntityAccessType }>;
  timeCursorDelta?: string | null;
  approvedEdgeIds?: string[];
  extraKnowledgeEdges?: ProposedKnowledgeEdgeInput[];
  approvedHooks?: ProposedHookOpInput[];
  chapterSummary200?: string;
  skipEdgePromotion?: boolean;
}

export interface VerifyDiffResult {
  diffId: string;
  verifiedAt: string;
  cascadedChapterIds: string[];
}

/**
 * 状态跃迁：pending_review -> verified。
 * 在单个 SQLite 事务内原子完成：
 * 1) 核对 source_content_hash == chapters.content_hash；
 * 2) 旧 verified Diff -> superseded，新 Diff -> verified；
 * 3) 写入 diff_entity_refs 与审批后的 knowledge_edges / hooks / 200字摘要；
 * 4) 更新章节状态为 verified 并释放锁；
 * 5) 基于 diff_entity_refs 触发实体级下游 upstream_cascade 标脏。
 */
export function verifyAndMergeDiff(db: DatabaseSync, input: VerifyDiffInput): VerifyDiffResult {
  const validatedOps = input.entityOps !== undefined
    ? z.array(entityOpSchema).parse(input.entityOps)
    : undefined;

  let staleError: MemoryStateError | null = null;
  const result = memoryTx(db, () => {
    const chapter = getChapterRow(db, input.chapterId);
    if (chapter.state !== "pending_review") {
      throw new MemoryStateError(
        "INVALID_STATE_TRANSITION",
        `Chapter ${input.chapterId} must be 'pending_review' to verify diff (actual='${chapter.state}')`,
      );
    }

    const diff = db
      .prepare("SELECT id, chapter_id, seq_order, diff_version, source_content_hash, status, time_cursor_delta, entity_ops_json FROM chapter_diffs WHERE id = ?")
      .get(input.diffId) as DiffRow | undefined;

    if (!diff || diff.chapter_id !== input.chapterId) {
      throw new MemoryStateError("DIFF_NOT_FOUND", `Diff ${input.diffId} not found for chapter ${input.chapterId}`);
    }
    if (diff.status !== "proposed") {
      throw new MemoryStateError("INVALID_STATE_TRANSITION", `Diff ${input.diffId} must be 'proposed' (actual='${diff.status}')`);
    }

    const now = memoryNowIso();
    if (diff.source_content_hash !== chapter.content_hash) {
      db.prepare("UPDATE chapter_diffs SET status = 'rejected', reviewed_at = ? WHERE id = ?").run(now, diff.id);
      db.prepare("UPDATE knowledge_edges SET status = 'retracted' WHERE chapter_id = ? AND status = 'proposed'").run(input.chapterId);
      db.prepare("UPDATE chapters SET state = 'dirty', dirty_reason = 'self_edited', locked_by_job_id = NULL, updated_at = ? WHERE id = ?").run(now, input.chapterId);
      markOverlappingSummariesStale(db, input.chapterId, Number(chapter.seq_order), now);
      staleError = new MemoryStateError(
        "STALE_CONTENT_HASH",
        `Chapter ${input.chapterId} content changed after extraction; diff ${diff.id} rejected`,
      );
      return null as unknown as VerifyDiffResult;
    }

    const previousVerified = db
      .prepare("SELECT id, entity_ops_json FROM chapter_diffs WHERE chapter_id = ? AND status = 'verified'")
      .get(input.chapterId) as { id: string; entity_ops_json: string } | undefined;

    const finalOps: MemoryEntityOp[] = validatedOps ?? (JSON.parse(diff.entity_ops_json) as MemoryEntityOp[]);
    const finalTimeCursor = input.timeCursorDelta !== undefined ? input.timeCursorDelta : diff.time_cursor_delta;

    // 收集变更涉及的实体（供下游依赖章标脏）
    const changedEntities = new Set<string>(finalOps.map((op) => op.entity_id));
    if (previousVerified) {
      try {
        const oldOps = JSON.parse(previousVerified.entity_ops_json) as MemoryEntityOp[];
        for (const op of oldOps) changedEntities.add(op.entity_id);
      } catch {
        /* ignore corrupt historical json */
      }
      db.prepare("UPDATE chapter_diffs SET status = 'superseded', reviewed_at = ? WHERE id = ?").run(now, previousVerified.id);
    }

    db.prepare(`
      UPDATE chapter_diffs
      SET status = 'verified',
          time_cursor_delta = ?,
          entity_ops_json = ?,
          reviewed_at = ?
      WHERE id = ?
    `).run(finalTimeCursor ?? null, JSON.stringify(finalOps), now, diff.id);

    // 认知边审阅确认
    if (!input.skipEdgePromotion) {
      if (input.approvedEdgeIds !== undefined) {
        const approvedSet = new Set(input.approvedEdgeIds);
        const proposedEdges = db
          .prepare("SELECT id, character_id, fact_id, since_chapter_id, source_entity_id FROM knowledge_edges WHERE chapter_id = ? AND status = 'proposed'")
          .all(input.chapterId) as Array<{ id: string; character_id: string; fact_id: string; since_chapter_id: string | null; source_entity_id: string | null }>;
        for (const edge of proposedEdges) {
          if (approvedSet.has(edge.id)) {
            db.prepare(`
              UPDATE knowledge_edges
              SET status = 'superseded', superseded_by = ?
              WHERE character_id = ? AND fact_id = ? AND COALESCE(since_chapter_id, '__INIT__') = ?
                AND status IN ('verified', 'active') AND id <> ?
            `).run(edge.id, edge.character_id, edge.fact_id, edge.since_chapter_id ?? input.chapterId, edge.id);
            db.prepare("UPDATE knowledge_edges SET status = 'verified', since_chapter_id = COALESCE(since_chapter_id, chapter_id) WHERE id = ?").run(edge.id);
            changedEntities.add(edge.character_id);
          } else {
            db.prepare("UPDATE knowledge_edges SET status = 'retracted' WHERE id = ?").run(edge.id);
          }
        }
      } else {
        const promoted = db
          .prepare("SELECT id, character_id, fact_id, since_chapter_id FROM knowledge_edges WHERE chapter_id = ? AND status = 'proposed'")
          .all(input.chapterId) as Array<{ id: string; character_id: string; fact_id: string; since_chapter_id: string | null }>;
        for (const edge of promoted) {
          db.prepare(`
            UPDATE knowledge_edges
            SET status = 'superseded', superseded_by = ?
            WHERE character_id = ? AND fact_id = ? AND COALESCE(since_chapter_id, '__INIT__') = ?
              AND status IN ('verified', 'active') AND id <> ?
          `).run(edge.id, edge.character_id, edge.fact_id, edge.since_chapter_id ?? input.chapterId, edge.id);
          db.prepare("UPDATE knowledge_edges SET status = 'verified', since_chapter_id = COALESCE(since_chapter_id, chapter_id) WHERE id = ?").run(edge.id);
          changedEntities.add(edge.character_id);
        }
      }
    }

    if (input.extraKnowledgeEdges?.length) {
      const insertEdge = db.prepare(`
        INSERT INTO knowledge_edges (
          id, character_id, fact_id, chapter_id, seq_order, since_chapter_id,
          source_type, confidence, source_entity_id, evidence_excerpt, status, source, origin_run_id, created_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'verified', 'llm', ?, ?)
      `);
      for (const extra of input.extraKnowledgeEdges) {
        const factId = resolveOrCreateFact(db, extra, input.chapterId, Number(chapter.seq_order), now);
        const edgeId = extra.id ?? uid("ke");
        db.prepare(`
          UPDATE knowledge_edges
          SET status = 'superseded', superseded_by = ?
          WHERE character_id = ? AND fact_id = ? AND COALESCE(since_chapter_id, '__INIT__') = ?
            AND status IN ('verified', 'active')
        `).run(edgeId, extra.character_id, factId, input.chapterId);
        insertEdge.run(
          edgeId,
          extra.character_id,
          factId,
          input.chapterId,
          Number(chapter.seq_order),
          input.chapterId,
          extra.source_type,
          extra.confidence ?? "certain",
          extra.source_entity_id ?? null,
          extra.evidence_excerpt ?? null,
          diff.id,
          now,
        );
        changedEntities.add(extra.character_id);
      }
    }

    // 伏笔追踪变更
    const hookEntityRefs = new Set<string>();
    if (input.approvedHooks?.length) {
      const insertHook = db.prepare(`
        INSERT INTO hooks (
          id, title, description, planted_chapter_id, planted_seq_order,
          target_arc, expected_payoff_seq, state, closed_chapter_id, closed_seq_order, priority, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const linkEntity = db.prepare("INSERT OR IGNORE INTO hook_entities (hook_id, entity_id) VALUES (?, ?)");
      for (const hookOp of input.approvedHooks) {
        const nextState = hookStateForOp(hookOp.op);
        if (hookOp.op === "plant") {
          const hookId = hookOp.hook_id ?? uid("hook");
          insertHook.run(
            hookId,
            hookOp.title ?? "未命名伏笔",
            hookOp.description ?? "",
            input.chapterId,
            Number(chapter.seq_order),
            hookOp.target_arc ?? null,
            hookOp.expected_payoff_seq ?? null,
            "open",
            null,
            null,
            hookOp.priority ?? "normal",
            now,
          );
          for (const eid of hookOp.entity_ids ?? []) {
            linkEntity.run(hookId, eid);
            hookEntityRefs.add(eid);
            changedEntities.add(eid);
          }
        } else if (hookOp.hook_id) {
          const isTerminal = nextState === "closed" || nextState === "abandoned";
          db.prepare(`
            UPDATE hooks
            SET state = ?,
                closed_chapter_id = CASE WHEN ? = 1 THEN ? ELSE closed_chapter_id END,
                closed_seq_order = CASE WHEN ? = 1 THEN ? ELSE closed_seq_order END,
                updated_at = ?
            WHERE id = ?
          `).run(
            nextState,
            isTerminal ? 1 : 0,
            input.chapterId,
            isTerminal ? 1 : 0,
            Number(chapter.seq_order),
            now,
            hookOp.hook_id,
          );
          for (const eid of hookOp.entity_ids ?? []) {
            linkEntity.run(hookOp.hook_id, eid);
            hookEntityRefs.add(eid);
            changedEntities.add(eid);
          }
          const linked = db.prepare("SELECT entity_id FROM hook_entities WHERE hook_id = ?").all(hookOp.hook_id) as Array<{ entity_id: string }>;
          for (const row of linked) changedEntities.add(row.entity_id);
        }
      }
    }

    // 重建本章 diff_entity_refs（写 + 显式读/提及）
    db.prepare("DELETE FROM diff_entity_refs WHERE chapter_id = ?").run(input.chapterId);
    const refPairs = new Map<string, { entityId: string; accessType: MemoryEntityAccessType }>();
    const addRef = (entityId: string, accessType: MemoryEntityAccessType) => {
      if (!entityId) return;
      refPairs.set(`${entityId}::${accessType}`, { entityId, accessType });
    };
    for (const op of finalOps) addRef(op.entity_id, "write");
    for (const ref of input.entityRefs ?? []) addRef(ref.entity_id, ref.access_type);
    for (const eid of hookEntityRefs) addRef(eid, "mentioned");

    const verifiedEdgesForChapter = db
      .prepare("SELECT character_id, source_entity_id FROM knowledge_edges WHERE chapter_id = ? AND status = 'verified'")
      .all(input.chapterId) as Array<{ character_id: string; source_entity_id: string | null }>;
    for (const edge of verifiedEdgesForChapter) {
      addRef(edge.character_id, "write");
      if (edge.source_entity_id) addRef(edge.source_entity_id, "read");
    }

    const existsStmt = db.prepare("SELECT 1 AS ok FROM entities WHERE id = ?");
    const insertRefStmt = db.prepare(`
      INSERT OR IGNORE INTO diff_entity_refs (chapter_id, entity_id, seq_order, access_type)
      VALUES (?, ?, ?, ?)
    `);
    for (const { entityId, accessType } of refPairs.values()) {
      if (existsStmt.get(entityId)) {
        insertRefStmt.run(input.chapterId, entityId, Number(chapter.seq_order), accessType);
      }
    }

    // 本章 200 字细纲摘要
    const summaryText = input.chapterSummary200?.trim();
    if (summaryText) {
      const existingSummary = db
        .prepare("SELECT id FROM summaries WHERE chapter_id = ? AND level = 'chapter'")
        .get(input.chapterId) as { id: string } | undefined;
      const tokens = estimateTokens(summaryText);
      if (existingSummary) {
        db.prepare(`
          UPDATE summaries
          SET start_seq = ?, end_seq = ?, content = ?, token_estimate = ?, status = 'verified', updated_at = ?
          WHERE id = ?
        `).run(Number(chapter.seq_order), Number(chapter.seq_order), summaryText, tokens, now, existingSummary.id);
      } else {
        db.prepare(`
          INSERT INTO summaries (id, level, start_seq, end_seq, chapter_id, content, token_estimate, status, updated_at)
          VALUES (?, 'chapter', ?, ?, ?, ?, ?, 'verified', ?)
        `).run(uid("sum"), Number(chapter.seq_order), Number(chapter.seq_order), input.chapterId, summaryText, tokens, now);
      }
    }

    // 单章重入账时，同步将覆盖该章的既有 verified 级 arc 单元摘要标为 stale（保留原内容供重算对照）
    db.prepare(`
      UPDATE summaries
      SET status = 'stale',
          updated_at = ?
      WHERE level = 'arc'
        AND status = 'verified'
        AND start_seq <= ?
        AND end_seq >= ?
    `).run(now, Number(chapter.seq_order), Number(chapter.seq_order));

    db.prepare(`
      UPDATE chapters
      SET state = 'verified',
          dirty_reason = NULL,
          locked_by_job_id = NULL,
          verified_at = ?,
          in_story_time_end = COALESCE(?, in_story_time_end),
          updated_at = ?
      WHERE id = ?
    `).run(now, finalTimeCursor ?? null, now, input.chapterId);

    const cascadedChapterIds = cascadeDirtyByEntities(db, Number(chapter.seq_order), [...changedEntities]);
    scanTimelineConflicts(db);
    return {
      diffId: diff.id,
      verifiedAt: now,
      cascadedChapterIds,
    };
  });
  if (staleError) throw staleError;
  if (getMemoryTxDepth(db) === 0) {
    const novelId = getNovelIdForBookMemoryDb(db);
    if (novelId && hasBookWorkspace(novelId)) {
      flushBookLedgerFromDb(novelId, db);
    }
  }
  return result;
}
