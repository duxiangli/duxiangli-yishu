/**
 * 确定性事件溯源重放引擎与双轨查询（L2 物理账本快照、角色认知图谱、L4 关联伏笔）
 */
import type { DatabaseSync } from "node:sqlite";
import type {
  CharacterBlindSpot,
  CharacterEpistemicView,
  CharacterKnownFact,
  MemoryEntityOp,
  MemoryHookPriority,
  MemoryHookState,
  MemoryKnowledgeConfidence,
  MemoryKnowledgeSourceType,
  MemoryOpPrecondition,
  MemoryReplayPreconditionViolation,
  RelevantHookItem,
  WorldLedgerSnapshot,
} from "@/lib/types";
import { evaluatePreconditions, upsertOpenConflict } from "./conflicts";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

const FORBIDDEN_OP_FIELDS = new Set(["__proto__", "constructor", "prototype"]);

function deepClone<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => deepClone(item)) as unknown as T;
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (FORBIDDEN_OP_FIELDS.has(k)) continue;
      out[k] = deepClone(v);
    }
    return out as T;
  }
  return value;
}

function valueKey(value: unknown): string {
  return typeof value === "string" ? `s:${value}` : `j:${JSON.stringify(value)}`;
}

/**
 * 纯函数：按顺序将单个章的实体变更列表重放到可变实体状态 Map 上。
 * 若 op 携带 requires 且任一前置条件不满足，则跳过该 op（不改写状态）并通过回调上报违例。
 */
export function applyEntityOps(
  entityStates: Map<string, Record<string, unknown>>,
  ops: readonly MemoryEntityOp[],
  onViolation?: (info: {
    opIndex: number;
    op: MemoryEntityOp;
    failedPrecondition: MemoryOpPrecondition;
    actualValue: unknown;
    reason: string;
  }) => void,
): void {
  for (let opIndex = 0; opIndex < ops.length; opIndex += 1) {
    const op = ops[opIndex];
    if (FORBIDDEN_OP_FIELDS.has(op.field)) continue;
    if (op.requires && op.requires.length > 0) {
      const check = evaluatePreconditions(entityStates, op.requires);
      if (!check.ok && check.failed) {
        onViolation?.({
          opIndex,
          op,
          failedPrecondition: check.failed,
          actualValue: check.actualValue,
          reason: check.reason ?? "前置条件不满足",
        });
        continue;
      }
    }
    let current = entityStates.get(op.entity_id);
    if (!current) {
      current = {};
      entityStates.set(op.entity_id, current);
    }
    const payload = op.new !== undefined ? op.new : op.value;
    switch (op.op) {
      case "set": {
        current[op.field] = deepClone(payload);
        break;
      }
      case "merge": {
        const prev = current[op.field];
        if (isPlainObject(prev) && isPlainObject(payload)) {
          current[op.field] = { ...prev, ...deepClone(payload) };
        } else {
          current[op.field] = deepClone(payload);
        }
        break;
      }
      case "append": {
        const list = Array.isArray(current[op.field]) ? [...(current[op.field] as unknown[])] : [];
        const seen = new Set(list.map(valueKey));
        const additions = Array.isArray(payload) ? payload : payload === undefined ? [] : [payload];
        for (const item of additions) {
          const key = valueKey(item);
          if (!seen.has(key)) {
            seen.add(key);
            list.push(deepClone(item));
          }
        }
        current[op.field] = list;
        break;
      }
      case "remove": {
        const list = Array.isArray(current[op.field]) ? (current[op.field] as unknown[]) : [];
        const removals = new Set((Array.isArray(payload) ? payload : payload === undefined ? [] : [payload]).map(valueKey));
        current[op.field] = list.filter((item) => !removals.has(valueKey(item)));
        break;
      }
      case "delete": {
        delete current[op.field];
        break;
      }
    }
  }
}

/**
 * 重放 1..targetSeq-1 章所有已确认（verified）的 Diff，还原第 targetSeq 章开篇瞬间的物理账本截面。
 */
export function replayWorldState(
  db: DatabaseSync,
  targetSeq: number,
  options?: { recordConflicts?: boolean },
): WorldLedgerSnapshot {
  const entityRows = db
    .prepare("SELECT id, base_state_json FROM entities WHERE is_archived = 0")
    .all() as Array<{ id: string; base_state_json: string }>;

  const stateMap = new Map<string, Record<string, unknown>>();
  for (const row of entityRows) {
    let base: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(row.base_state_json) as unknown;
      if (isPlainObject(parsed)) base = deepClone(parsed);
    } catch {
      base = {};
    }
    stateMap.set(row.id, base);
  }

  const diffRows = db
    .prepare(`
      SELECT cd.id AS diff_id, cd.chapter_id, c.seq_order, cd.time_cursor_delta, cd.entity_ops_json
      FROM chapter_diffs cd
      JOIN chapters c ON c.id = cd.chapter_id
      WHERE cd.status = 'verified'
        AND c.seq_order < ?
      ORDER BY c.seq_order ASC
    `)
    .all(targetSeq) as Array<{
    diff_id: string;
    chapter_id: string;
    seq_order: number;
    time_cursor_delta: string | null;
    entity_ops_json: string;
  }>;

  let timeCursor: string | null = null;
  const preconditionViolations: MemoryReplayPreconditionViolation[] = [];

  for (const diff of diffRows) {
    if (diff.time_cursor_delta) timeCursor = diff.time_cursor_delta;
    let ops: MemoryEntityOp[] = [];
    try {
      const parsed = JSON.parse(diff.entity_ops_json) as unknown;
      if (Array.isArray(parsed)) ops = parsed as MemoryEntityOp[];
    } catch {
      ops = [];
    }
    if (ops.length > 0) {
      applyEntityOps(stateMap, ops, (v) => {
        const violation: MemoryReplayPreconditionViolation = {
          chapterId: diff.chapter_id,
          seqOrder: Number(diff.seq_order),
          diffId: diff.diff_id,
          opIndex: v.opIndex,
          op: v.op,
          failedPrecondition: v.failedPrecondition,
          actualValue: v.actualValue,
          reason: v.reason,
        };
        preconditionViolations.push(violation);
        if (options?.recordConflicts) {
          upsertOpenConflict(db, {
            conflictType: "replay_precondition",
            severity: "error",
            chapterId: diff.chapter_id,
            entityId: v.op.entity_id,
            targetTable: "chapter_diffs",
            targetId: `${diff.diff_id}#${v.opIndex}`,
            summary: `第 ${diff.seq_order} 章重放跳过：${v.reason}`,
            existing: {
              entityId: v.failedPrecondition.entity.id,
              field: v.failedPrecondition.entity.field,
              actualValue: v.actualValue ?? null,
            },
            candidate: {
              op: v.op,
              failedPrecondition: v.failedPrecondition,
            },
          });
        }
      });
    }
  }

  const entities: Record<string, Record<string, unknown>> = {};
  for (const [id, state] of stateMap.entries()) {
    entities[id] = state;
  }

  return {
    targetSeq,
    timeCursor,
    entities,
    appliedDiffCount: diffRows.length,
    ...(preconditionViolations.length > 0 ? { preconditionViolations } : {}),
  };
}

/**
 * 查询某角色在第 targetSeq 章的「已知清单」「误信清单」与「认知盲区」。
 * 采用半开区间 [since, until) 语义：since_seq <= targetSeq AND (until_seq IS NULL OR targetSeq < until_seq)。
 * 注意：confidence = 'misinformed' 严禁混入真实 knownFacts，也不会抹除角色的真实 blindSpots。
 */
export function queryCharacterEpistemic(
  db: DatabaseSync,
  characterId: string,
  targetSeq: number,
): CharacterEpistemicView {
  const knownRows = db
    .prepare(`
      SELECT f.id, f.summary, ke.source_type, ke.confidence,
             COALESCE(sc.seq_order, ke.seq_order, 0) AS live_since_seq,
             ke.evidence_excerpt
      FROM knowledge_edges ke
      JOIN facts f ON f.id = ke.fact_id
      LEFT JOIN chapters sc ON sc.id = COALESCE(ke.since_chapter_id, ke.chapter_id)
      LEFT JOIN chapters uc ON uc.id = ke.until_chapter_id
      WHERE ke.character_id = ?
        AND ke.status IN ('verified', 'active')
        AND ke.confidence IN ('certain', 'suspected')
        AND COALESCE(sc.seq_order, ke.seq_order, 0) <= ?
        AND (
          CASE
            WHEN ke.until_chapter_id IS NOT NULL THEN COALESCE(uc.seq_order, ke.until_seq_order)
            ELSE ke.until_seq_order
          END IS NULL
          OR ? < CASE
            WHEN ke.until_chapter_id IS NOT NULL THEN COALESCE(uc.seq_order, ke.until_seq_order)
            ELSE ke.until_seq_order
          END
        )
        AND f.status = 'active'
      ORDER BY live_since_seq ASC, ke.created_at ASC
    `)
    .all(characterId, targetSeq, targetSeq) as Array<{
    id: string;
    summary: string;
    source_type: MemoryKnowledgeSourceType;
    confidence: MemoryKnowledgeConfidence;
    live_since_seq: number;
    evidence_excerpt: string | null;
  }>;

  const knownFacts: CharacterKnownFact[] = knownRows.map((row) => ({
    id: row.id,
    summary: row.summary,
    sourceType: row.source_type,
    confidence: row.confidence,
    seqOrder: Number(row.live_since_seq),
    evidenceExcerpt: row.evidence_excerpt ?? null,
  }));

  const misinformedRows = db
    .prepare(`
      SELECT f.id, f.summary, ke.source_type, ke.confidence,
             COALESCE(sc.seq_order, ke.seq_order, 0) AS live_since_seq,
             ke.evidence_excerpt
      FROM knowledge_edges ke
      JOIN facts f ON f.id = ke.fact_id
      LEFT JOIN chapters sc ON sc.id = COALESCE(ke.since_chapter_id, ke.chapter_id)
      LEFT JOIN chapters uc ON uc.id = ke.until_chapter_id
      WHERE ke.character_id = ?
        AND ke.status IN ('verified', 'active')
        AND ke.confidence = 'misinformed'
        AND COALESCE(sc.seq_order, ke.seq_order, 0) <= ?
        AND (
          CASE
            WHEN ke.until_chapter_id IS NOT NULL THEN COALESCE(uc.seq_order, ke.until_seq_order)
            ELSE ke.until_seq_order
          END IS NULL
          OR ? < CASE
            WHEN ke.until_chapter_id IS NOT NULL THEN COALESCE(uc.seq_order, ke.until_seq_order)
            ELSE ke.until_seq_order
          END
        )
        AND f.status = 'active'
        AND NOT EXISTS (
          SELECT 1 FROM knowledge_edges ke2
          LEFT JOIN chapters sc2 ON sc2.id = COALESCE(ke2.since_chapter_id, ke2.chapter_id)
          LEFT JOIN chapters uc2 ON uc2.id = ke2.until_chapter_id
          WHERE ke2.fact_id = f.id
            AND ke2.character_id = ?
            AND ke2.status IN ('verified', 'active')
            AND ke2.confidence <> 'misinformed'
            AND COALESCE(sc2.seq_order, ke2.seq_order, 0) <= ?
            AND (
              CASE
                WHEN ke2.until_chapter_id IS NOT NULL THEN COALESCE(uc2.seq_order, ke2.until_seq_order)
                ELSE ke2.until_seq_order
              END IS NULL
              OR ? < CASE
                WHEN ke2.until_chapter_id IS NOT NULL THEN COALESCE(uc2.seq_order, ke2.until_seq_order)
                ELSE ke2.until_seq_order
              END
            )
        )
      ORDER BY live_since_seq ASC, ke.created_at ASC
    `)
    .all(characterId, targetSeq, targetSeq, characterId, targetSeq, targetSeq) as Array<{
    id: string;
    summary: string;
    source_type: MemoryKnowledgeSourceType;
    confidence: MemoryKnowledgeConfidence;
    live_since_seq: number;
    evidence_excerpt: string | null;
  }>;

  const misinformedFacts: CharacterKnownFact[] = misinformedRows.map((row) => ({
    id: row.id,
    summary: row.summary,
    sourceType: row.source_type,
    confidence: row.confidence,
    seqOrder: Number(row.live_since_seq),
    evidenceExcerpt: row.evidence_excerpt ?? null,
  }));

  const blindRows = db
    .prepare(`
      SELECT f.id, f.summary
      FROM facts f
      LEFT JOIN chapters oc ON oc.id = f.origin_chapter_id
      WHERE f.status = 'active'
        AND f.is_secret = 1
        AND COALESCE(oc.seq_order, f.origin_seq_order) < ?
        AND NOT EXISTS (
          SELECT 1 FROM knowledge_edges ke
          LEFT JOIN chapters sc ON sc.id = COALESCE(ke.since_chapter_id, ke.chapter_id)
          LEFT JOIN chapters uc ON uc.id = ke.until_chapter_id
          WHERE ke.fact_id = f.id
            AND ke.character_id = ?
            AND ke.status IN ('verified', 'active')
            AND ke.confidence <> 'misinformed'
            AND COALESCE(sc.seq_order, ke.seq_order, 0) <= ?
            AND (
              CASE
                WHEN ke.until_chapter_id IS NOT NULL THEN COALESCE(uc.seq_order, ke.until_seq_order)
                ELSE ke.until_seq_order
              END IS NULL
              OR ? < CASE
                WHEN ke.until_chapter_id IS NOT NULL THEN COALESCE(uc.seq_order, ke.until_seq_order)
                ELSE ke.until_seq_order
              END
            )
        )
      ORDER BY COALESCE(oc.seq_order, f.origin_seq_order) ASC, f.created_at ASC
    `)
    .all(targetSeq, characterId, targetSeq, targetSeq) as Array<{
    id: string;
    summary: string;
  }>;

  const blindSpots: CharacterBlindSpot[] = blindRows.map((row) => ({
    id: row.id,
    summary: row.summary,
  }));

  return {
    characterId,
    targetSeq,
    knownFacts,
    misinformedFacts,
    blindSpots,
  };
}

/**
 * 检索第 targetSeq 章应关注的所有未闭合伏笔（关联出场角色或未来 3 章内预期回收）。
 */
export function queryRelevantHooks(
  db: DatabaseSync,
  targetSeq: number,
  castEntityIds: readonly string[],
): RelevantHookItem[] {
  const uniqueCast = [...new Set(castEntityIds.filter((id) => typeof id === "string" && id.trim().length > 0))];
  const orderClause = `ORDER BY CASE h.priority WHEN 'high' THEN 3 WHEN 'normal' THEN 2 ELSE 1 END DESC, COALESCE(pc.seq_order, h.planted_seq_order) ASC`;

  const rows = uniqueCast.length > 0
    ? db
        .prepare(`
          SELECT DISTINCT h.id, h.title, h.description, h.state, h.expected_payoff_seq, h.priority,
                          COALESCE(pc.seq_order, h.planted_seq_order) AS live_planted_seq
          FROM hooks h
          LEFT JOIN chapters pc ON pc.id = h.planted_chapter_id
          LEFT JOIN hook_entities he ON he.hook_id = h.id
          WHERE h.state IN ('open', 'triggered')
            AND COALESCE(pc.seq_order, h.planted_seq_order) < ?
            AND (
              he.entity_id IN (${uniqueCast.map(() => "?").join(", ")})
              OR (h.expected_payoff_seq IS NOT NULL AND h.expected_payoff_seq <= ?)
            )
          ${orderClause}
        `)
        .all(targetSeq, ...uniqueCast, targetSeq + 3)
    : db
        .prepare(`
          SELECT DISTINCT h.id, h.title, h.description, h.state, h.expected_payoff_seq, h.priority,
                          COALESCE(pc.seq_order, h.planted_seq_order) AS live_planted_seq
          FROM hooks h
          LEFT JOIN chapters pc ON pc.id = h.planted_chapter_id
          WHERE h.state IN ('open', 'triggered')
            AND COALESCE(pc.seq_order, h.planted_seq_order) < ?
            AND (h.expected_payoff_seq IS NOT NULL AND h.expected_payoff_seq <= ?)
          ${orderClause}
        `)
        .all(targetSeq, targetSeq + 3);

  return (rows as Array<{
    id: string;
    title: string;
    description: string;
    state: MemoryHookState;
    expected_payoff_seq: number | null;
    priority: MemoryHookPriority;
  }>).map((row) => ({
    id: row.id,
    title: row.title,
    description: row.description,
    state: row.state,
    expectedPayoffSeq: row.expected_payoff_seq === null ? null : Number(row.expected_payoff_seq),
    priority: row.priority,
  }));
}
