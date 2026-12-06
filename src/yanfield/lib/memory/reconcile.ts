/**
 * P4-3 二次重提三态对账（keep / update / withdraw / insert）与手工条目保护
 */
import type { DatabaseSync } from "node:sqlite";
import type {
  MemoryKnowledgeConfidence,
  MemoryKnowledgeSourceType,
  MemoryReconcileItem,
  MemoryReconcilePreview,
} from "@/lib/types";
import { uid } from "@/lib/ui/cn";
import { memoryNowIso } from "./db";
import { appendMemoryChangeLog, upsertOpenConflict } from "./conflicts";

export function normalizeReconcileKey(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, "")
    .trim();
}

export function isManualProtectedRow(row: {
  source?: unknown;
  origin_run_id?: unknown;
}): boolean {
  const source = row.source === null || row.source === undefined ? "llm" : String(row.source);
  const originRunId = row.origin_run_id === null || row.origin_run_id === undefined ? null : String(row.origin_run_id);
  return source === "manual" || originRunId === null;
}

/**
 * 为指定章节分配严格单调递增的 diff_seq（COALESCE(MAX(diff_seq), 0) + 1，永不重置为 1）。
 */
export function nextChapterDiffSeq(db: DatabaseSync, chapterId: string): number {
  const row = db
    .prepare("SELECT COALESCE(MAX(diff_seq), 0) AS max_seq FROM chapter_diffs WHERE chapter_id = ?")
    .get(chapterId) as { max_seq: number } | undefined;
  return Number(row?.max_seq ?? 0) + 1;
}

export interface ReconcileFactCandidate {
  tempKey?: string;
  id?: string;
  code?: string | null;
  summary: string;
  isSecret: boolean;
}

export interface ReconcileEdgeCandidate {
  id?: string;
  characterId: string;
  factId?: string;
  factRef?: string;
  sourceType: MemoryKnowledgeSourceType;
  confidence: MemoryKnowledgeConfidence;
  sourceEntityId?: string | null;
  evidenceExcerpt?: string | null;
  untilChapterId?: string | null;
  untilSeqOrder?: number | null;
}

export interface ApplyReconcileInput {
  chapterId: string;
  seqOrder: number;
  runId: string;
  facts?: readonly ReconcileFactCandidate[];
  edges: readonly ReconcileEdgeCandidate[];
  now?: string;
}

export interface ApplyReconcileResult {
  keptCount: number;
  updatedCount: number;
  withdrawnCount: number;
  insertedCount: number;
  manualConflictCount: number;
  factIdByTempKey: Map<string, string>;
}

/**
 * 预览二次重提三态对账结果（不修改数据库）。
 */
export function computeReextractionPreview(
  db: DatabaseSync,
  chapterId: string,
  candidates: {
    facts?: readonly ReconcileFactCandidate[];
    edges?: readonly ReconcileEdgeCandidate[];
  },
): MemoryReconcilePreview {
  const existingEdges = db
    .prepare(`
      SELECT id, character_id, fact_id, source_type, confidence, evidence_excerpt,
             until_chapter_id, until_seq_order, status, source, origin_run_id
      FROM knowledge_edges
      WHERE COALESCE(since_chapter_id, chapter_id) = ?
        AND status IN ('verified', 'active')
    `)
    .all(chapterId) as Array<Record<string, unknown>>;

  const existingFacts = db
    .prepare(`
      SELECT id, code, summary, is_secret, status, source, origin_run_id
      FROM facts
      WHERE origin_chapter_id = ?
        AND status = 'active'
    `)
    .all(chapterId) as Array<Record<string, unknown>>;

  const items: MemoryReconcileItem[] = [];
  const summary = { keep: 0, update: 0, withdraw: 0, insert: 0, manualConflicts: 0 };

  const factCandList = candidates.facts ?? [];
  const existingFactByKey = new Map<string, Record<string, unknown>>();
  for (const row of existingFacts) {
    const key = row.code ? `code:${String(row.code)}` : `sum:${normalizeReconcileKey(String(row.summary))}`;
    existingFactByKey.set(key, row);
  }
  const matchedFactIds = new Set<string>();

  for (const cand of factCandList) {
    const key = cand.code ? `code:${cand.code}` : `sum:${normalizeReconcileKey(cand.summary)}`;
    const existing = (cand.id ? existingFacts.find((r) => String(r.id) === cand.id) : undefined) ?? existingFactByKey.get(key);
    if (!existing) {
      summary.insert += 1;
      items.push({
        key,
        targetTable: "facts",
        action: "insert",
        label: cand.summary,
        after: cand,
      });
      continue;
    }
    matchedFactIds.add(String(existing.id));
    const unchanged =
      String(existing.summary) === cand.summary
      && (Number(existing.is_secret) === 1) === cand.isSecret;
    if (unchanged) {
      summary.keep += 1;
      items.push({
        key,
        targetTable: "facts",
        action: "keep",
        existingId: String(existing.id),
        label: cand.summary,
        isManualProtected: isManualProtectedRow(existing),
      });
    } else if (isManualProtectedRow(existing)) {
      summary.manualConflicts += 1;
      items.push({
        key,
        targetTable: "facts",
        action: "manual_conflict",
        existingId: String(existing.id),
        label: String(existing.summary),
        isManualProtected: true,
        before: { summary: existing.summary, isSecret: Number(existing.is_secret) === 1 },
        after: { summary: cand.summary, isSecret: cand.isSecret },
        reason: "手工条目受保护，已路由至冲突队列",
      });
    } else {
      summary.update += 1;
      items.push({
        key,
        targetTable: "facts",
        action: "update",
        existingId: String(existing.id),
        label: cand.summary,
        before: { summary: existing.summary, isSecret: Number(existing.is_secret) === 1 },
        after: { summary: cand.summary, isSecret: cand.isSecret },
      });
    }
  }

  for (const existing of existingFacts) {
    const id = String(existing.id);
    if (matchedFactIds.has(id)) continue;
    if (isManualProtectedRow(existing)) continue;
    summary.withdraw += 1;
    items.push({
      key: `fact:${id}`,
      targetTable: "facts",
      action: "withdraw",
      existingId: id,
      label: String(existing.summary),
      before: { summary: existing.summary },
    });
  }

  const edgeCandList = candidates.edges ?? [];
  const existingEdgeByKey = new Map<string, Record<string, unknown>>();
  for (const row of existingEdges) {
    const key = `${String(row.character_id)}::${String(row.fact_id)}`;
    existingEdgeByKey.set(key, row);
  }
  const matchedEdgeIds = new Set<string>();

  for (const cand of edgeCandList) {
    const resolvedFactId = cand.factId ?? cand.factRef ?? "";
    const key = `${cand.characterId}::${resolvedFactId}`;
    const existing = existingEdgeByKey.get(key);
    if (!existing) {
      summary.insert += 1;
      items.push({
        key,
        targetTable: "knowledge_edges",
        action: "insert",
        label: `${cand.characterId} -> ${resolvedFactId} (${cand.confidence})`,
        after: cand,
      });
      continue;
    }
    matchedEdgeIds.add(String(existing.id));
    const unchanged =
      String(existing.source_type) === cand.sourceType
      && String(existing.confidence) === cand.confidence
      && String(existing.evidence_excerpt ?? "") === String(cand.evidenceExcerpt ?? "")
      && (existing.until_chapter_id ?? null) === (cand.untilChapterId ?? null);

    if (unchanged) {
      summary.keep += 1;
      items.push({
        key,
        targetTable: "knowledge_edges",
        action: "keep",
        existingId: String(existing.id),
        label: `${cand.characterId} -> ${resolvedFactId} (${cand.confidence})`,
        isManualProtected: isManualProtectedRow(existing),
      });
    } else if (isManualProtectedRow(existing)) {
      summary.manualConflicts += 1;
      items.push({
        key,
        targetTable: "knowledge_edges",
        action: "manual_conflict",
        existingId: String(existing.id),
        label: `${cand.characterId} -> ${resolvedFactId}`,
        isManualProtected: true,
        before: {
          sourceType: existing.source_type,
          confidence: existing.confidence,
          evidenceExcerpt: existing.evidence_excerpt,
        },
        after: {
          sourceType: cand.sourceType,
          confidence: cand.confidence,
          evidenceExcerpt: cand.evidenceExcerpt ?? null,
        },
        reason: "手工认知条目受保护，已路由至冲突队列",
      });
    } else {
      summary.update += 1;
      items.push({
        key,
        targetTable: "knowledge_edges",
        action: "update",
        existingId: String(existing.id),
        label: `${cand.characterId} -> ${resolvedFactId} (${existing.confidence} -> ${cand.confidence})`,
        before: { sourceType: existing.source_type, confidence: existing.confidence },
        after: { sourceType: cand.sourceType, confidence: cand.confidence },
      });
    }
  }

  for (const existing of existingEdges) {
    const id = String(existing.id);
    if (matchedEdgeIds.has(id)) continue;
    if (isManualProtectedRow(existing)) continue;
    summary.withdraw += 1;
    items.push({
      key: `edge:${id}`,
      targetTable: "knowledge_edges",
      action: "withdraw",
      existingId: id,
      label: `${String(existing.character_id)} -> ${String(existing.fact_id)}`,
      before: { sourceType: existing.source_type, confidence: existing.confidence },
    });
  }

  return {
    chapterId,
    isReextraction: existingEdges.length > 0 || existingFacts.length > 0,
    summary,
    items,
  };
}

/**
 * 在事务内执行本章事实与认知边的三态对账（keep / update / withdraw / insert + 手工保护 + 审计日志）。
 * 注意：绝不对旧条目执行物理 DELETE，撤回仅置 status = 'withdrawn'，替换置 status = 'superseded' + superseded_by。
 */
export function applyReconciledChapterEntries(
  db: DatabaseSync,
  input: ApplyReconcileInput,
): ApplyReconcileResult {
  const now = input.now ?? memoryNowIso();
  const factIdByTempKey = new Map<string, string>();
  let keptCount = 0;
  let updatedCount = 0;
  let withdrawnCount = 0;
  let insertedCount = 0;
  let manualConflictCount = 0;

  // 1. 事实对账（仅当调用方传入 facts 列表时对本章源事实做三态对账）
  if (input.facts) {
    const existingFacts = db
      .prepare(`
        SELECT id, code, summary, is_secret, origin_chapter_id, origin_seq_order,
               status, source, origin_run_id
        FROM facts
        WHERE origin_chapter_id = ?
          AND status = 'active'
      `)
      .all(input.chapterId) as Array<Record<string, unknown>>;

    const existingFactByKey = new Map<string, Record<string, unknown>>();
    for (const row of existingFacts) {
      const key = row.code ? `code:${String(row.code)}` : `sum:${normalizeReconcileKey(String(row.summary))}`;
      existingFactByKey.set(key, row);
    }
    const matchedFactIds = new Set<string>();

    for (const cand of input.facts) {
      const key = cand.code ? `code:${cand.code}` : `sum:${normalizeReconcileKey(cand.summary)}`;
      const existing =
        (cand.id ? existingFacts.find((r) => String(r.id) === cand.id) : undefined)
        ?? existingFactByKey.get(key);

      if (!existing) {
        const newId = cand.id ?? uid("fact");
        db.prepare(`
          INSERT INTO facts (
            id, code, summary, is_secret, origin_chapter_id, origin_seq_order,
            status, source, origin_run_id, created_at
          )
          VALUES (?, ?, ?, ?, ?, ?, 'active', 'llm', ?, ?)
        `).run(
          newId,
          cand.code ?? null,
          cand.summary,
          cand.isSecret ? 1 : 0,
          input.chapterId,
          input.seqOrder,
          input.runId,
          now,
        );
        if (cand.tempKey) factIdByTempKey.set(cand.tempKey, newId);
        insertedCount += 1;
        appendMemoryChangeLog(db, {
          runId: input.runId,
          chapterId: input.chapterId,
          targetTable: "facts",
          targetId: newId,
          action: "insert",
          before: null,
          after: { summary: cand.summary, isSecret: cand.isSecret },
        });
        continue;
      }

      const existingId = String(existing.id);
      matchedFactIds.add(existingId);
      const unchanged =
        String(existing.summary) === cand.summary
        && (Number(existing.is_secret) === 1) === cand.isSecret;

      if (unchanged) {
        if (cand.tempKey) factIdByTempKey.set(cand.tempKey, existingId);
        keptCount += 1;
        appendMemoryChangeLog(db, {
          runId: input.runId,
          chapterId: input.chapterId,
          targetTable: "facts",
          targetId: existingId,
          action: "keep",
          before: { summary: existing.summary },
          after: { summary: existing.summary },
        });
      } else if (isManualProtectedRow(existing)) {
        if (cand.tempKey) factIdByTempKey.set(cand.tempKey, existingId);
        manualConflictCount += 1;
        upsertOpenConflict(db, {
          conflictType: "manual_entry_conflict",
          severity: "warn",
          chapterId: input.chapterId,
          entityId: null,
          targetTable: "facts",
          targetId: existingId,
          summary: `二次重提事实「${cand.summary}」与手工条目「${String(existing.summary)}」冲突，已保留手工条目`,
          existing: {
            id: existingId,
            summary: existing.summary,
            isSecret: Number(existing.is_secret) === 1,
            source: existing.source,
          },
          candidate: {
            summary: cand.summary,
            isSecret: cand.isSecret,
            originChapterId: input.chapterId,
            originSeqOrder: input.seqOrder,
            originRunId: input.runId,
          },
        });
        appendMemoryChangeLog(db, {
          runId: input.runId,
          chapterId: input.chapterId,
          targetTable: "facts",
          targetId: existingId,
          action: "manual_conflict",
          before: { summary: existing.summary },
          after: { candidateSummary: cand.summary },
          note: "Manual fact preserved during re-extraction",
        });
      } else {
        const newId = uid("fact");
        db.prepare("UPDATE facts SET status = 'superseded', superseded_by = ? WHERE id = ?")
          .run(newId, existingId);
        db.prepare(`
          INSERT INTO facts (
            id, code, summary, is_secret, origin_chapter_id, origin_seq_order,
            status, source, origin_run_id, created_at
          )
          VALUES (?, NULL, ?, ?, ?, ?, 'active', 'llm', ?, ?)
        `).run(
          newId,
          cand.summary,
          cand.isSecret ? 1 : 0,
          input.chapterId,
          input.seqOrder,
          input.runId,
          now,
        );
        if (cand.tempKey) factIdByTempKey.set(cand.tempKey, newId);
        updatedCount += 1;
        appendMemoryChangeLog(db, {
          runId: input.runId,
          chapterId: input.chapterId,
          targetTable: "facts",
          targetId: newId,
          action: "update",
          before: { id: existingId, summary: existing.summary },
          after: { id: newId, summary: cand.summary, isSecret: cand.isSecret },
          note: `Superseded ${existingId}`,
        });
      }
    }

    for (const existing of existingFacts) {
      const existingId = String(existing.id);
      if (matchedFactIds.has(existingId)) continue;
      if (isManualProtectedRow(existing)) continue;
      db.prepare("UPDATE facts SET status = 'withdrawn' WHERE id = ?").run(existingId);
      withdrawnCount += 1;
      appendMemoryChangeLog(db, {
        runId: input.runId,
        chapterId: input.chapterId,
        targetTable: "facts",
        targetId: existingId,
        action: "withdraw",
        before: { summary: existing.summary, status: existing.status },
        after: { status: "withdrawn" },
      });
    }
  }

  // 2. 认知边三态对账
  const existingEdges = db
    .prepare(`
      SELECT id, character_id, fact_id, chapter_id, seq_order,
             since_chapter_id, until_chapter_id, until_seq_order,
             source_type, confidence, source_entity_id, evidence_excerpt,
             status, source, origin_run_id
      FROM knowledge_edges
      WHERE COALESCE(since_chapter_id, chapter_id) = ?
        AND status IN ('verified', 'active')
    `)
    .all(input.chapterId) as Array<Record<string, unknown>>;

  const existingEdgeByKey = new Map<string, Record<string, unknown>>();
  for (const row of existingEdges) {
    existingEdgeByKey.set(`${String(row.character_id)}::${String(row.fact_id)}`, row);
  }

  const matchedEdgeIds = new Set<string>();
  const dedupedCandidates = new Map<string, ReconcileEdgeCandidate & { resolvedFactId: string }>();
  for (const cand of input.edges) {
    const resolvedFactId = cand.factId ?? (cand.factRef ? (factIdByTempKey.get(cand.factRef) ?? cand.factRef) : "");
    if (!resolvedFactId) continue;
    dedupedCandidates.set(`${cand.characterId}::${resolvedFactId}`, { ...cand, resolvedFactId });
  }

  for (const [key, cand] of dedupedCandidates.entries()) {
    const existing = existingEdgeByKey.get(key);
    if (!existing) {
      const newEdgeId = cand.id ?? uid("ke");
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
        cand.characterId,
        cand.resolvedFactId,
        input.chapterId,
        input.seqOrder,
        input.chapterId,
        cand.untilChapterId ?? null,
        cand.untilSeqOrder ?? null,
        cand.sourceType,
        cand.confidence,
        cand.sourceEntityId ?? null,
        cand.evidenceExcerpt ?? null,
        input.runId,
        now,
      );
      insertedCount += 1;
      appendMemoryChangeLog(db, {
        runId: input.runId,
        chapterId: input.chapterId,
        targetTable: "knowledge_edges",
        targetId: newEdgeId,
        action: "insert",
        before: null,
        after: {
          characterId: cand.characterId,
          factId: cand.resolvedFactId,
          sourceType: cand.sourceType,
          confidence: cand.confidence,
        },
      });
      continue;
    }

    const existingId = String(existing.id);
    matchedEdgeIds.add(existingId);

    const unchanged =
      String(existing.source_type) === cand.sourceType
      && String(existing.confidence) === cand.confidence
      && String(existing.evidence_excerpt ?? "") === String(cand.evidenceExcerpt ?? "")
      && (existing.until_chapter_id ?? null) === (cand.untilChapterId ?? null);

    if (unchanged) {
      keptCount += 1;
      appendMemoryChangeLog(db, {
        runId: input.runId,
        chapterId: input.chapterId,
        targetTable: "knowledge_edges",
        targetId: existingId,
        action: "keep",
        before: { confidence: existing.confidence, sourceType: existing.source_type },
        after: { confidence: existing.confidence, sourceType: existing.source_type },
      });
      continue;
    }

    if (isManualProtectedRow(existing)) {
      manualConflictCount += 1;
      upsertOpenConflict(db, {
        conflictType: "manual_entry_conflict",
        severity: "warn",
        chapterId: input.chapterId,
        entityId: cand.characterId,
        targetTable: "knowledge_edges",
        targetId: existingId,
        summary: `二次重提认知边（${cand.characterId} -> ${cand.resolvedFactId}，${cand.confidence}）与手工条目（${String(existing.confidence)}）冲突，已保留手工条目`,
        existing: {
          id: existingId,
          characterId: existing.character_id,
          factId: existing.fact_id,
          sourceType: existing.source_type,
          confidence: existing.confidence,
          evidenceExcerpt: existing.evidence_excerpt,
          source: existing.source,
        },
        candidate: {
          characterId: cand.characterId,
          factId: cand.resolvedFactId,
          chapterId: input.chapterId,
          sinceChapterId: input.chapterId,
          seqOrder: input.seqOrder,
          untilChapterId: cand.untilChapterId ?? null,
          untilSeqOrder: cand.untilSeqOrder ?? null,
          sourceType: cand.sourceType,
          confidence: cand.confidence,
          sourceEntityId: cand.sourceEntityId ?? null,
          evidenceExcerpt: cand.evidenceExcerpt ?? null,
          originRunId: input.runId,
        },
      });
      appendMemoryChangeLog(db, {
        runId: input.runId,
        chapterId: input.chapterId,
        targetTable: "knowledge_edges",
        targetId: existingId,
        action: "manual_conflict",
        before: {
          sourceType: existing.source_type,
          confidence: existing.confidence,
          evidenceExcerpt: existing.evidence_excerpt,
        },
        after: {
          sourceType: cand.sourceType,
          confidence: cand.confidence,
          evidenceExcerpt: cand.evidenceExcerpt ?? null,
        },
        note: "Manual knowledge_edge preserved during re-extraction",
      });
      continue;
    }

    // LLM 旧条目变更：先标旧边 superseded + superseded_by（释放部分唯一索引），再插入新边
    const newEdgeId = uid("ke");
    db.prepare("UPDATE knowledge_edges SET status = 'superseded', superseded_by = ? WHERE id = ?")
      .run(newEdgeId, existingId);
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
      cand.characterId,
      cand.resolvedFactId,
      input.chapterId,
      input.seqOrder,
      input.chapterId,
      cand.untilChapterId ?? null,
      cand.untilSeqOrder ?? null,
      cand.sourceType,
      cand.confidence,
      cand.sourceEntityId ?? null,
      cand.evidenceExcerpt ?? null,
      input.runId,
      now,
    );
    updatedCount += 1;
    appendMemoryChangeLog(db, {
      runId: input.runId,
      chapterId: input.chapterId,
      targetTable: "knowledge_edges",
      targetId: newEdgeId,
      action: "update",
      before: { id: existingId, sourceType: existing.source_type, confidence: existing.confidence },
      after: { id: newEdgeId, sourceType: cand.sourceType, confidence: cand.confidence },
      note: `Superseded ${existingId}`,
    });
  }

  // 撤回旧 LLM 边（手工条目严禁撤回；绝不物理 DELETE）
  for (const existing of existingEdges) {
    const existingId = String(existing.id);
    if (matchedEdgeIds.has(existingId)) continue;
    if (isManualProtectedRow(existing)) continue;
    db.prepare("UPDATE knowledge_edges SET status = 'withdrawn' WHERE id = ?").run(existingId);
    withdrawnCount += 1;
    appendMemoryChangeLog(db, {
      runId: input.runId,
      chapterId: input.chapterId,
      targetTable: "knowledge_edges",
      targetId: existingId,
      action: "withdraw",
      before: { sourceType: existing.source_type, confidence: existing.confidence, status: existing.status },
      after: { status: "withdrawn" },
    });
  }

  return {
    keptCount,
    updatedCount,
    withdrawnCount,
    insertedCount,
    manualConflictCount,
    factIdByTempKey,
  };
}
