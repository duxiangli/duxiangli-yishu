/**
 * P4-3 冲突裁决队列、重放前置条件校验（requires）、时间线扫描与未决冲突门禁
 */
import type { DatabaseSync } from "node:sqlite";
import type {
  MemoryChangeLogAction,
  MemoryChangeLogEntry,
  MemoryConflictGateStatus,
  MemoryConflictRecord,
  MemoryConflictResolution,
  MemoryConflictSeverity,
  MemoryConflictType,
  MemoryOpPrecondition,
} from "@/lib/types";
import { uid } from "@/lib/ui/cn";
import {
  getMemoryTxDepth,
  getNovelIdForBookMemoryDb,
  hasBookWorkspace,
  memoryNowIso,
  memoryTx,
} from "./db";
import { flushBookLedgerFromDb } from "./disk-writer";

export const CONFLICT_BACKLOG_THRESHOLD = 5;

const TIMELINE_CONFLICT_TYPES: ReadonlySet<MemoryConflictType> = new Set([
  "knowledge_time_inverted",
  "knowledge_state_overlap",
  "foreshadow_time_inverted",
]);

export class MemoryConflictError extends Error {
  constructor(
    public readonly code:
      | "CONFLICT_NOT_FOUND"
      | "INVALID_RESOLUTION"
      | "E_CONFLICT_BACKLOG_BLOCKED",
    message: string,
    public readonly statusCode = 400,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "MemoryConflictError";
  }
}

function safeJsonParse(raw: unknown): unknown | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "string") return raw;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

function stableEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (typeof a === "object") {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  return false;
}

export function mapConflictRow(row: Record<string, unknown>): MemoryConflictRecord {
  return {
    id: String(row.id),
    conflictType: row.conflict_type as MemoryConflictType,
    severity: row.severity as MemoryConflictSeverity,
    chapterId: row.chapter_id === null || row.chapter_id === undefined ? null : String(row.chapter_id),
    entityId: row.entity_id === null || row.entity_id === undefined ? null : String(row.entity_id),
    targetTable: row.target_table === null || row.target_table === undefined ? null : String(row.target_table),
    targetId: row.target_id === null || row.target_id === undefined ? null : String(row.target_id),
    summary: String(row.summary),
    existing: safeJsonParse(row.existing_json),
    candidate: safeJsonParse(row.candidate_json),
    resolution: row.resolution as MemoryConflictResolution,
    resolutionNote: row.resolution_note === null || row.resolution_note === undefined ? null : String(row.resolution_note),
    detectedAt: String(row.detected_at),
    resolvedAt: row.resolved_at === null || row.resolved_at === undefined ? null : String(row.resolved_at),
  };
}

export function mapChangeLogRow(row: Record<string, unknown>): MemoryChangeLogEntry {
  return {
    id: String(row.id),
    runId: row.run_id === null || row.run_id === undefined ? null : String(row.run_id),
    chapterId: row.chapter_id === null || row.chapter_id === undefined ? null : String(row.chapter_id),
    targetTable: String(row.target_table),
    targetId: String(row.target_id),
    action: row.action as MemoryChangeLogAction,
    before: safeJsonParse(row.before_json),
    after: safeJsonParse(row.after_json),
    note: row.note === null || row.note === undefined ? null : String(row.note),
    createdAt: String(row.created_at),
  };
}

export interface AppendChangeLogInput {
  runId?: string | null;
  chapterId?: string | null;
  targetTable: string;
  targetId: string;
  action: MemoryChangeLogAction;
  before?: unknown;
  after?: unknown;
  note?: string | null;
}

export function appendMemoryChangeLog(
  db: DatabaseSync,
  input: AppendChangeLogInput,
): MemoryChangeLogEntry {
  const id = uid("mcl");
  const now = memoryNowIso();
  const beforeJson = input.before === undefined ? null : JSON.stringify(input.before);
  const afterJson = input.after === undefined ? null : JSON.stringify(input.after);
  db.prepare(`
    INSERT INTO memory_change_log (
      id, run_id, chapter_id, target_table, target_id, action, before_json, after_json, note, created_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    input.runId ?? null,
    input.chapterId ?? null,
    input.targetTable,
    input.targetId,
    input.action,
    beforeJson,
    afterJson,
    input.note ?? null,
    now,
  );
  return {
    id,
    runId: input.runId ?? null,
    chapterId: input.chapterId ?? null,
    targetTable: input.targetTable,
    targetId: input.targetId,
    action: input.action,
    before: input.before === undefined ? null : input.before,
    after: input.after === undefined ? null : input.after,
    note: input.note ?? null,
    createdAt: now,
  };
}

export function listMemoryChangeLogs(
  db: DatabaseSync,
  opts?: { chapterId?: string; limit?: number },
): MemoryChangeLogEntry[] {
  const limit = Math.max(1, Math.min(Math.round(opts?.limit ?? 100), 500));
  const rows = opts?.chapterId
    ? (db
        .prepare("SELECT * FROM memory_change_log WHERE chapter_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?")
        .all(opts.chapterId, limit) as Record<string, unknown>[])
    : (db
        .prepare("SELECT * FROM memory_change_log ORDER BY created_at DESC, rowid DESC LIMIT ?")
        .all(limit) as Record<string, unknown>[]);
  return rows.map(mapChangeLogRow);
}

/**
 * 校验单条重放前置条件（嵌套 entity: { id, field }）。
 */
export function evaluatePrecondition(
  stateMap: ReadonlyMap<string, Record<string, unknown>>,
  cond: MemoryOpPrecondition,
): { ok: boolean; actualValue: unknown; reason: string } {
  const entityState = stateMap.get(cond.entity.id);
  const actual = entityState ? entityState[cond.entity.field] : undefined;
  const label = `${cond.entity.id}.${cond.entity.field}`;

  switch (cond.op) {
    case "eq": {
      const ok = stableEqual(actual, cond.value);
      return {
        ok,
        actualValue: actual,
        reason: ok ? "" : `前置条件不满足：期望 ${label} == ${JSON.stringify(cond.value)}，实际为 ${JSON.stringify(actual)}`,
      };
    }
    case "ne": {
      const ok = !stableEqual(actual, cond.value);
      return {
        ok,
        actualValue: actual,
        reason: ok ? "" : `前置条件不满足：期望 ${label} != ${JSON.stringify(cond.value)}，实际相等`,
      };
    }
    case "in": {
      const ok = Array.isArray(cond.value) && cond.value.some((item) => stableEqual(actual, item));
      return {
        ok,
        actualValue: actual,
        reason: ok ? "" : `前置条件不满足：期望 ${label} 属于 ${JSON.stringify(cond.value)}，实际为 ${JSON.stringify(actual)}`,
      };
    }
    case "not_in": {
      const ok = !Array.isArray(cond.value) || !cond.value.some((item) => stableEqual(actual, item));
      return {
        ok,
        actualValue: actual,
        reason: ok ? "" : `前置条件不满足：期望 ${label} 不属于 ${JSON.stringify(cond.value)}，实际为 ${JSON.stringify(actual)}`,
      };
    }
    case "contains": {
      const ok = Array.isArray(actual)
        ? actual.some((item) => stableEqual(item, cond.value))
        : typeof actual === "string" && typeof cond.value === "string"
          ? actual.includes(cond.value)
          : false;
      return {
        ok,
        actualValue: actual,
        reason: ok ? "" : `前置条件不满足：期望 ${label} 包含 ${JSON.stringify(cond.value)}，实际为 ${JSON.stringify(actual)}`,
      };
    }
    case "not_contains": {
      const contains = Array.isArray(actual)
        ? actual.some((item) => stableEqual(item, cond.value))
        : typeof actual === "string" && typeof cond.value === "string"
          ? actual.includes(cond.value)
          : false;
      const ok = !contains;
      return {
        ok,
        actualValue: actual,
        reason: ok ? "" : `前置条件不满足：期望 ${label} 不包含 ${JSON.stringify(cond.value)}，实际为 ${JSON.stringify(actual)}`,
      };
    }
    case "exists": {
      const ok = actual !== undefined && actual !== null;
      return {
        ok,
        actualValue: actual,
        reason: ok ? "" : `前置条件不满足：期望 ${label} 已存在，实际缺失`,
      };
    }
    case "absent": {
      const ok = actual === undefined || actual === null;
      return {
        ok,
        actualValue: actual,
        reason: ok ? "" : `前置条件不满足：期望 ${label} 不存在，实际为 ${JSON.stringify(actual)}`,
      };
    }
    default: {
      return {
        ok: false,
        actualValue: actual,
        reason: `未知前置条件运算符：${String((cond as { op?: unknown }).op)}`,
      };
    }
  }
}

export function evaluatePreconditions(
  stateMap: ReadonlyMap<string, Record<string, unknown>>,
  requires?: readonly MemoryOpPrecondition[],
): { ok: boolean; failed?: MemoryOpPrecondition; actualValue?: unknown; reason?: string } {
  if (!requires || requires.length === 0) return { ok: true };
  for (const cond of requires) {
    const res = evaluatePrecondition(stateMap, cond);
    if (!res.ok) {
      return {
        ok: false,
        failed: cond,
        actualValue: res.actualValue,
        reason: res.reason,
      };
    }
  }
  return { ok: true };
}

export interface UpsertConflictInput {
  conflictType: MemoryConflictType;
  severity?: MemoryConflictSeverity;
  chapterId?: string | null;
  entityId?: string | null;
  targetTable?: string | null;
  targetId?: string | null;
  summary: string;
  existing?: unknown;
  candidate?: unknown;
}

export function upsertOpenConflict(
  db: DatabaseSync,
  input: UpsertConflictInput,
): MemoryConflictRecord {
  const now = memoryNowIso();
  const severity = input.severity ?? "warn";
  const chapterId = input.chapterId ?? null;
  const entityId = input.entityId ?? null;
  const targetTable = input.targetTable ?? null;
  const targetId = input.targetId ?? null;
  const existingJson = input.existing === undefined ? null : JSON.stringify(input.existing);
  const candidateJson = input.candidate === undefined ? null : JSON.stringify(input.candidate);

  const existingRow = db
    .prepare(`
      SELECT id FROM conflict_queue
      WHERE resolution = 'open'
        AND conflict_type = ?
        AND COALESCE(chapter_id, '') = COALESCE(?, '')
        AND COALESCE(entity_id, '') = COALESCE(?, '')
        AND COALESCE(target_table, '') = COALESCE(?, '')
        AND COALESCE(target_id, '') = COALESCE(?, '')
      LIMIT 1
    `)
    .get(input.conflictType, chapterId, entityId, targetTable, targetId) as { id: string } | undefined;

  if (existingRow) {
    db.prepare(`
      UPDATE conflict_queue
      SET severity = ?,
          summary = ?,
          existing_json = ?,
          candidate_json = ?,
          detected_at = ?
      WHERE id = ?
    `).run(severity, input.summary, existingJson, candidateJson, now, existingRow.id);
    const updated = db.prepare("SELECT * FROM conflict_queue WHERE id = ?").get(existingRow.id) as Record<string, unknown>;
    return mapConflictRow(updated);
  }

  const id = uid("conf");
  db.prepare(`
    INSERT INTO conflict_queue (
      id, conflict_type, severity, chapter_id, entity_id,
      target_table, target_id, summary, existing_json, candidate_json,
      resolution, detected_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)
  `).run(
    id,
    input.conflictType,
    severity,
    chapterId,
    entityId,
    targetTable,
    targetId,
    input.summary,
    existingJson,
    candidateJson,
    now,
  );
  const row = db.prepare("SELECT * FROM conflict_queue WHERE id = ?").get(id) as Record<string, unknown>;
  return mapConflictRow(row);
}

/**
 * 扫描时间线与重排引发的 3 类冲突：
 * 1) knowledge_time_inverted：认知边 until_seq <= since_seq
 * 2) knowledge_state_overlap：同角色同事实在重叠区间存在不同 confidence
 * 3) foreshadow_time_inverted：伏笔 closed_seq < planted_seq
 * 同时自动清理本次扫描已不再存在的旧 open 时间线冲突。
 */
export function scanTimelineConflicts(db: DatabaseSync): {
  detected: MemoryConflictRecord[];
  clearedCount: number;
} {
  return memoryTx(db, () => {
    const detected: MemoryConflictRecord[] = [];
    const activeKeys = new Set<string>();
    const makeKey = (type: MemoryConflictType, targetTable: string, targetId: string) =>
      `${type}::${targetTable}::${targetId}`;

    // 1. 认知边区间倒置与重叠扫描
    const edges = db
      .prepare(`
        SELECT ke.id, ke.character_id, ke.fact_id,
               ke.chapter_id, ke.since_chapter_id, ke.until_chapter_id,
               COALESCE(sc.seq_order, ke.seq_order) AS live_since_seq,
               CASE
                 WHEN ke.until_chapter_id IS NOT NULL THEN COALESCE(uc.seq_order, ke.until_seq_order)
                 ELSE ke.until_seq_order
               END AS live_until_seq,
               ke.confidence, ke.source_type, ke.evidence_excerpt,
               f.summary AS fact_summary,
               e.name AS character_name
        FROM knowledge_edges ke
        LEFT JOIN chapters sc ON sc.id = COALESCE(ke.since_chapter_id, ke.chapter_id)
        LEFT JOIN chapters uc ON uc.id = ke.until_chapter_id
        LEFT JOIN facts f ON f.id = ke.fact_id
        LEFT JOIN entities e ON e.id = ke.character_id
        WHERE ke.status IN ('verified', 'active')
        ORDER BY ke.character_id ASC, ke.fact_id ASC, live_since_seq ASC, ke.id ASC
      `)
      .all() as Array<{
      id: string;
      character_id: string;
      fact_id: string;
      chapter_id: string | null;
      since_chapter_id: string | null;
      until_chapter_id: string | null;
      live_since_seq: number;
      live_until_seq: number | null;
      confidence: string;
      source_type: string;
      evidence_excerpt: string | null;
      fact_summary: string | null;
      character_name: string | null;
    }>;

    // 1a. knowledge_time_inverted
    for (const edge of edges) {
      if (edge.live_until_seq !== null && Number(edge.live_until_seq) <= Number(edge.live_since_seq)) {
        const key = makeKey("knowledge_time_inverted", "knowledge_edges", edge.id);
        activeKeys.add(key);
        const rec = upsertOpenConflict(db, {
          conflictType: "knowledge_time_inverted",
          severity: "error",
          chapterId: edge.since_chapter_id ?? edge.chapter_id ?? null,
          entityId: edge.character_id,
          targetTable: "knowledge_edges",
          targetId: edge.id,
          summary: `角色「${edge.character_name ?? edge.character_id}」对事实「${edge.fact_summary ?? edge.fact_id}」的认知区间倒置：[${edge.live_since_seq}, ${edge.live_until_seq})`,
          existing: {
            edgeId: edge.id,
            sinceSeq: Number(edge.live_since_seq),
            untilSeq: Number(edge.live_until_seq),
            confidence: edge.confidence,
          },
          candidate: null,
        });
        detected.push(rec);
      }
    }

    // 1b. knowledge_state_overlap（仅当重叠区间内 confidence 不同时报错；相同状态重叠允许）
    const byCharFact = new Map<string, typeof edges>();
    for (const edge of edges) {
      const k = `${edge.character_id}::${edge.fact_id}`;
      const list = byCharFact.get(k);
      if (list) list.push(edge);
      else byCharFact.set(k, [edge]);
    }
    for (const group of byCharFact.values()) {
      if (group.length < 2) continue;
      for (let i = 0; i < group.length; i += 1) {
        for (let j = i + 1; j < group.length; j += 1) {
          const a = group[i];
          const b = group[j];
          if (a.confidence === b.confidence) continue;
          const aStart = Number(a.live_since_seq);
          const aEnd = a.live_until_seq === null ? Number.POSITIVE_INFINITY : Number(a.live_until_seq);
          const bStart = Number(b.live_since_seq);
          const bEnd = b.live_until_seq === null ? Number.POSITIVE_INFINITY : Number(b.live_until_seq);
          if (aStart < bEnd && bStart < aEnd) {
            const pairId = [a.id, b.id].sort().join("|");
            const key = makeKey("knowledge_state_overlap", "knowledge_edges", pairId);
            activeKeys.add(key);
            const rec = upsertOpenConflict(db, {
              conflictType: "knowledge_state_overlap",
              severity: "warn",
              chapterId: b.since_chapter_id ?? b.chapter_id ?? a.since_chapter_id ?? a.chapter_id ?? null,
              entityId: a.character_id,
              targetTable: "knowledge_edges",
              targetId: pairId,
              summary: `角色「${a.character_name ?? a.character_id}」对事实「${a.fact_summary ?? a.fact_id}」在重叠区间存在冲突认知状态（${a.confidence} vs ${b.confidence}）`,
              existing: {
                edgeId: a.id,
                sinceSeq: aStart,
                untilSeq: a.live_until_seq,
                confidence: a.confidence,
              },
              candidate: {
                edgeId: b.id,
                sinceSeq: bStart,
                untilSeq: b.live_until_seq,
                confidence: b.confidence,
              },
            });
            detected.push(rec);
          }
        }
      }
    }

    // 2. foreshadow_time_inverted
    const hooks = db
      .prepare(`
        SELECT h.id, h.title, h.planted_chapter_id, h.closed_chapter_id,
               COALESCE(pc.seq_order, h.planted_seq_order) AS live_planted_seq,
               CASE
                 WHEN h.closed_chapter_id IS NOT NULL THEN COALESCE(cc.seq_order, h.closed_seq_order)
                 ELSE h.closed_seq_order
               END AS live_closed_seq,
               h.state
        FROM hooks h
        LEFT JOIN chapters pc ON pc.id = h.planted_chapter_id
        LEFT JOIN chapters cc ON cc.id = h.closed_chapter_id
        WHERE h.closed_chapter_id IS NOT NULL OR h.closed_seq_order IS NOT NULL
      `)
      .all() as Array<{
      id: string;
      title: string;
      planted_chapter_id: string;
      closed_chapter_id: string | null;
      live_planted_seq: number;
      live_closed_seq: number | null;
      state: string;
    }>;

    for (const hook of hooks) {
      if (hook.live_closed_seq !== null && Number(hook.live_closed_seq) < Number(hook.live_planted_seq)) {
        const key = makeKey("foreshadow_time_inverted", "hooks", hook.id);
        activeKeys.add(key);
        const rec = upsertOpenConflict(db, {
          conflictType: "foreshadow_time_inverted",
          severity: "error",
          chapterId: hook.closed_chapter_id ?? hook.planted_chapter_id,
          entityId: null,
          targetTable: "hooks",
          targetId: hook.id,
          summary: `伏笔「${hook.title}」回收章序号（${hook.live_closed_seq}）早于埋设章序号（${hook.live_planted_seq}）`,
          existing: {
            hookId: hook.id,
            plantedSeq: Number(hook.live_planted_seq),
            closedSeq: Number(hook.live_closed_seq),
            state: hook.state,
          },
          candidate: null,
        });
        detected.push(rec);
      }
    }

    // 3. 自动清理已消除的旧 open 时间线冲突
    const openTimelineRows = db
      .prepare(`
        SELECT id, conflict_type, target_table, target_id
        FROM conflict_queue
        WHERE resolution = 'open'
          AND conflict_type IN ('knowledge_time_inverted', 'knowledge_state_overlap', 'foreshadow_time_inverted')
      `)
      .all() as Array<{
      id: string;
      conflict_type: MemoryConflictType;
      target_table: string | null;
      target_id: string | null;
    }>;

    let clearedCount = 0;
    const now = memoryNowIso();
    const clearStmt = db.prepare(`
      UPDATE conflict_queue
      SET resolution = 'ignored',
          resolution_note = 'auto_cleared_by_rescan',
          resolved_at = ?
      WHERE id = ?
    `);
    for (const row of openTimelineRows) {
      const k = makeKey(row.conflict_type, row.target_table ?? "", row.target_id ?? "");
      if (!activeKeys.has(k)) {
        clearStmt.run(now, row.id);
        clearedCount += 1;
      }
    }

    return { detected, clearedCount };
  });
}

export function listConflicts(
  db: DatabaseSync,
  opts?: {
    resolution?: MemoryConflictResolution | "all";
    chapterId?: string;
    limit?: number;
  },
): MemoryConflictRecord[] {
  const resolution = opts?.resolution ?? "open";
  const limit = Math.max(1, Math.min(Math.round(opts?.limit ?? 100), 500));
  const where: string[] = [];
  const params: Array<string | number> = [];

  if (resolution !== "all") {
    where.push("resolution = ?");
    params.push(resolution);
  }
  if (opts?.chapterId) {
    where.push("chapter_id = ?");
    params.push(opts.chapterId);
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const rows = db
    .prepare(`
      SELECT *
      FROM conflict_queue
      ${whereSql}
      ORDER BY
        CASE WHEN conflict_type IN ('knowledge_time_inverted', 'knowledge_state_overlap', 'foreshadow_time_inverted') THEN 0 ELSE 1 END ASC,
        CASE severity WHEN 'error' THEN 0 WHEN 'warn' THEN 1 ELSE 2 END ASC,
        detected_at DESC,
        rowid DESC
      LIMIT ?
    `)
    .all(...params, limit) as Record<string, unknown>[];

  return rows.map(mapConflictRow);
}

export function getUnresolvedConflictGate(
  db: DatabaseSync,
  threshold = CONFLICT_BACKLOG_THRESHOLD,
): MemoryConflictGateStatus {
  const row = db
    .prepare(`
      SELECT
        COUNT(*) AS total_open,
        SUM(CASE WHEN conflict_type IN ('knowledge_time_inverted', 'knowledge_state_overlap', 'foreshadow_time_inverted') THEN 1 ELSE 0 END) AS order_open,
        SUM(CASE WHEN severity = 'error' THEN 1 ELSE 0 END) AS error_open
      FROM conflict_queue
      WHERE resolution = 'open'
    `)
    .get() as { total_open: number; order_open: number | null; error_open: number | null };

  const unresolvedCount = Number(row?.total_open ?? 0);
  const orderConflictCount = Number(row?.order_open ?? 0);
  const errorCount = Number(row?.error_open ?? 0);
  return {
    blocked: unresolvedCount > threshold,
    unresolvedCount,
    threshold,
    orderConflictCount,
    errorCount,
  };
}

export function isTimelineConflictType(type: MemoryConflictType): boolean {
  return TIMELINE_CONFLICT_TYPES.has(type);
}

const VALID_RESOLUTIONS: ReadonlySet<string> = new Set([
  "keep_new",
  "keep_old",
  "manual",
  "ignored",
]);

export function resolveConflict(
  db: DatabaseSync,
  conflictId: string,
  resolution: Exclude<MemoryConflictResolution, "open">,
  resolutionNote?: string | null,
): MemoryConflictRecord {
  if (!VALID_RESOLUTIONS.has(resolution)) {
    throw new MemoryConflictError("INVALID_RESOLUTION", `Unsupported conflict resolution: ${resolution}`, 400);
  }

  const updated = memoryTx(db, () => {
    const row = db.prepare("SELECT * FROM conflict_queue WHERE id = ?").get(conflictId) as Record<string, unknown> | undefined;
    if (!row) {
      throw new MemoryConflictError("CONFLICT_NOT_FOUND", `Conflict not found: ${conflictId}`, 404);
    }

    const before = mapConflictRow(row);
    const now = memoryNowIso();

    // 当作者对 manual_entry_conflict 选择 keep_new 时，原子将旧手工条目置 superseded 并写入候选新条目
    if (
      before.conflictType === "manual_entry_conflict"
      && resolution === "keep_new"
      && before.candidate
      && typeof before.candidate === "object"
    ) {
      const cand = before.candidate as Record<string, unknown>;
      if (before.targetTable === "knowledge_edges" && before.targetId) {
        const oldEdge = db.prepare("SELECT * FROM knowledge_edges WHERE id = ?").get(before.targetId) as Record<string, unknown> | undefined;
        if (oldEdge) {
          const newEdgeId = uid("ke");
          db.prepare("UPDATE knowledge_edges SET status = 'superseded', superseded_by = ? WHERE id = ?")
            .run(newEdgeId, before.targetId);
          db.prepare(`
            INSERT INTO knowledge_edges (
              id, character_id, fact_id, chapter_id, seq_order,
              since_chapter_id, until_chapter_id, until_seq_order,
              source_type, confidence, source_entity_id, evidence_excerpt,
              status, source, origin_run_id, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'verified', 'llm', ?, ?)
          `).run(
            newEdgeId,
            String(cand.characterId ?? oldEdge.character_id),
            String(cand.factId ?? oldEdge.fact_id),
            cand.chapterId !== undefined ? (cand.chapterId as string | null) : (oldEdge.chapter_id as string | null),
            Number(cand.seqOrder ?? oldEdge.seq_order ?? 0),
            cand.sinceChapterId !== undefined
              ? (cand.sinceChapterId as string | null)
              : (oldEdge.since_chapter_id as string | null) ?? (oldEdge.chapter_id as string | null),
            cand.untilChapterId !== undefined ? (cand.untilChapterId as string | null) : (oldEdge.until_chapter_id as string | null),
            cand.untilSeqOrder !== undefined ? (cand.untilSeqOrder as number | null) : (oldEdge.until_seq_order as number | null),
            String(cand.sourceType ?? oldEdge.source_type),
            String(cand.confidence ?? oldEdge.confidence),
            cand.sourceEntityId !== undefined ? (cand.sourceEntityId as string | null) : (oldEdge.source_entity_id as string | null),
            cand.evidenceExcerpt !== undefined ? (cand.evidenceExcerpt as string | null) : (oldEdge.evidence_excerpt as string | null),
            cand.originRunId !== undefined ? (cand.originRunId as string | null) : null,
            now,
          );
          appendMemoryChangeLog(db, {
            runId: typeof cand.originRunId === "string" ? cand.originRunId : null,
            chapterId: before.chapterId,
            targetTable: "knowledge_edges",
            targetId: newEdgeId,
            action: "supersede",
            before: { id: before.targetId, confidence: oldEdge.confidence, sourceType: oldEdge.source_type },
            after: { id: newEdgeId, ...cand, source: "conflict_resolve" },
            note: `conflict_resolve: resolved manual_entry_conflict ${conflictId} with keep_new`,
          });
        }
      } else if (before.targetTable === "facts" && before.targetId) {
        const oldFact = db.prepare("SELECT * FROM facts WHERE id = ?").get(before.targetId) as Record<string, unknown> | undefined;
        if (oldFact) {
          const newFactId = uid("fact");
          db.prepare("UPDATE facts SET status = 'superseded', superseded_by = ? WHERE id = ?")
            .run(newFactId, before.targetId);
          db.prepare(`
            INSERT INTO facts (
              id, code, summary, is_secret, origin_chapter_id, origin_seq_order,
              status, source, origin_run_id, created_at
            )
            VALUES (?, NULL, ?, ?, ?, ?, 'active', 'llm', ?, ?)
          `).run(
            newFactId,
            String(cand.summary ?? oldFact.summary),
            cand.isSecret === false ? 0 : 1,
            cand.originChapterId !== undefined ? (cand.originChapterId as string | null) : (oldFact.origin_chapter_id as string | null),
            Number(cand.originSeqOrder ?? oldFact.origin_seq_order ?? 0),
            cand.originRunId !== undefined ? (cand.originRunId as string | null) : null,
            now,
          );
          appendMemoryChangeLog(db, {
            runId: typeof cand.originRunId === "string" ? cand.originRunId : null,
            chapterId: before.chapterId,
            targetTable: "facts",
            targetId: newFactId,
            action: "supersede",
            before: { id: before.targetId, summary: oldFact.summary },
            after: { id: newFactId, ...cand, source: "conflict_resolve" },
            note: `conflict_resolve: resolved manual_entry_conflict ${conflictId} with keep_new`,
          });
        }
      }
    }

    db.prepare(`
      UPDATE conflict_queue
      SET resolution = ?,
          resolution_note = ?,
          resolved_at = ?
      WHERE id = ?
    `).run(resolution, resolutionNote ?? null, now, conflictId);

    const afterRow = db.prepare("SELECT * FROM conflict_queue WHERE id = ?").get(conflictId) as Record<string, unknown>;
    const after = mapConflictRow(afterRow);

    appendMemoryChangeLog(db, {
      chapterId: after.chapterId,
      targetTable: "conflict_queue",
      targetId: conflictId,
      action: "resolve_conflict",
      before: { resolution: before.resolution },
      after: { resolution: after.resolution, resolutionNote: after.resolutionNote, source: "conflict_resolve" },
      note: resolutionNote ?? "conflict_resolve",
    });

    return after;
  });

  const novelId = getNovelIdForBookMemoryDb(db);
  if (novelId && getMemoryTxDepth(db) === 0 && hasBookWorkspace(novelId)) {
    flushBookLedgerFromDb(novelId, db);
  }
  return updated;
}
