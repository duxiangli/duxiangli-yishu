/**
 * P1-2 后台异步状态抽取器、活跃事实防重、150 字自动节流、引用净化与审批入账服务层
 *
 * 不可妥协的红线：
 * 1. 严禁静默自动入账：LLM 抽取结果只能落库为 chapter_diffs.status='proposed' + chapters.state='pending_review'。
 * 2. 仅作者显式调用 confirmChapterMemoryDiff 后方可在单事务内写入 facts/knowledge_edges/hooks/verified 并刷盘 ledger/*.json。
 */
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { resolveTarget } from "@/lib/ai/engine";
import { streamCompletion, type AiMessage } from "@/lib/ai/provider";
import { completeUnifiedJson, resolveProfileForRole } from "@/lib/ai/providers/router";
import { stripThinkTags } from "@/lib/ai/providers/security";
import { getChapter, getSettings, listChapters, listCharacters, listNovels } from "@/lib/repo";
import type {
  EntityHoverEntry,
  MemoryChapterState,
  MemoryEntityRecord,
  MemoryFactRecord,
  MemoryHookPriority,
  MemoryHookRecord,
  MemoryHookState,
  MemoryKnowledgeConfidence,
  MemoryKnowledgeSourceType,
} from "@/lib/types";
import { uid } from "@/lib/ui/cn";
import { getBookMemoryDb, hasBookMemoryDb, memoryTx } from "./db";
import {
  getUnresolvedConflictGate,
  listConflicts,
  resolveConflict,
  scanTimelineConflicts,
} from "./conflicts";
import { flushBookLedgerFromDb } from "./disk-writer";
import { applyReconciledChapterEntries, computeReextractionPreview } from "./reconcile";
import {
  checkSummaryUnregisteredTerms,
  classifyItemRisk,
} from "./extraction-guards";
import { locateEvidenceQuote } from "./normalize";
import { queryCharacterEpistemic, queryRelevantHooks, replayWorldState } from "./replay";
import {
  getMemoryChapter,
  hashMemoryText,
  listMemoryChapters,
  searchMemoryChapters,
  stripHtmlToPlainText,
  upsertMemoryChapter,
  upsertMemoryEntity,
  upsertMemoryHook,
} from "./repo";
import {
  extractionDiffProposalSchema,
  parseExtractionDiffProposal,
  toMemoryEntityOp,
  toProposedHookOpInput,
  type ExtractionDiffProposal,
  type ExtractionEntityOp,
  type ExtractionHookOp,
  type ExtractionKnowledgeEdge,
  type ProposedNewFact,
} from "./schema";
import {
  beginExtraction,
  completeExtractionToPendingReview,
  failExtractionToDirty,
  MemoryStateError,
  verifyAndMergeDiff,
} from "./state-machine";

export type ExtractionTrigger = "manual" | "auto_switch" | "finalize";
export const EXTRACTION_PROMPT_VERSION = "p4-2-v1";

export class MemoryApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "MemoryApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function isMemoryNovelExists(novelId: string): boolean {
  return listNovels().some((n) => n.id === novelId) || hasBookMemoryDb(novelId);
}

/**
 * 计算两段纯文本之间的净改动字符数（去掉共同前缀与共同后缀后的最大变更长度）。
 */
export function computeChangedCharDelta(prevText: string, nextText: string): number {
  if (prevText === nextText) return 0;
  let start = 0;
  const minLen = Math.min(prevText.length, nextText.length);
  while (start < minLen && prevText.charCodeAt(start) === nextText.charCodeAt(start)) {
    start += 1;
  }
  let endPrev = prevText.length - 1;
  let endNext = nextText.length - 1;
  while (endPrev >= start && endNext >= start && prevText.charCodeAt(endPrev) === nextText.charCodeAt(endNext)) {
    endPrev -= 1;
    endNext -= 1;
  }
  const removedLen = Math.max(0, endPrev - start + 1);
  const addedLen = Math.max(0, endNext - start + 1);
  return Math.max(removedLen, addedLen);
}

export interface ExtractionThrottleDecision {
  shouldRun: boolean;
  reason: "ALLOWED" | "NOT_DIRTY" | "BELOW_CHAR_THRESHOLD" | "CHAPTER_LOCKED";
  changedCharDelta: number;
  minCharDelta: number;
  chapterState: MemoryChapterState;
}

/**
 * 150 字净改动阈值节流判断：
 * - manual / finalize：只要章节存在且未锁，均允许抽取。
 * - auto_switch：仅当章节 state === 'dirty' 且相对最近一次基线净改动 >= minCharDelta 时才触发。
 */
export function evaluateExtractionThrottle(
  novelId: string,
  chapterId: string,
  trigger: ExtractionTrigger,
  minCharDeltaOverride?: number,
): ExtractionThrottleDecision {
  const settings = getSettings();
  const minCharDelta = Math.max(
    50,
    Math.min(2000, minCharDeltaOverride ?? settings.memoryAutoExtractMinCharDelta ?? 150),
  );
  const db = getBookMemoryDb(novelId);
  const row = db
    .prepare(
      `SELECT c.state, COALESCE(cc.body_text, '') AS body_text
       FROM chapters c
       LEFT JOIN chapter_contents cc ON cc.chapter_id = c.id
       WHERE c.id = ?`,
    )
    .get(chapterId) as { state: MemoryChapterState; body_text: string } | undefined;

  if (!row) {
    throw new MemoryApiError(404, "CHAPTER_NOT_FOUND", `章节 ${chapterId} 不存在`);
  }

  if (row.state === "extracting") {
    return {
      shouldRun: false,
      reason: "CHAPTER_LOCKED",
      changedCharDelta: 0,
      minCharDelta,
      chapterState: row.state,
    };
  }

  if (trigger !== "auto_switch") {
    return {
      shouldRun: true,
      reason: "ALLOWED",
      changedCharDelta: row.body_text.length,
      minCharDelta,
      chapterState: row.state,
    };
  }

  if (row.state !== "dirty") {
    return {
      shouldRun: false,
      reason: "NOT_DIRTY",
      changedCharDelta: 0,
      minCharDelta,
      chapterState: row.state,
    };
  }

  // 与最近一次已验证正文（或最近一次已入库 diff 的基准正文）比对净改动字符数
  const prevSnapshotRow = db
    .prepare(
      `SELECT raw_llm_output_json FROM chapter_diffs
       WHERE chapter_id = ? AND status IN ('verified', 'proposed', 'superseded')
       ORDER BY diff_version DESC LIMIT 1`,
    )
    .get(chapterId) as { raw_llm_output_json: string } | undefined;

  let baselineText = "";
  if (prevSnapshotRow?.raw_llm_output_json) {
    try {
      const parsed = JSON.parse(prevSnapshotRow.raw_llm_output_json) as { baseline_body_text?: string };
      if (typeof parsed.baseline_body_text === "string") {
        baselineText = parsed.baseline_body_text;
      }
    } catch {
      /* ignore */
    }
  }

  const changedCharDelta = computeChangedCharDelta(baselineText, row.body_text);
  if (changedCharDelta < minCharDelta) {
    return {
      shouldRun: false,
      reason: "BELOW_CHAR_THRESHOLD",
      changedCharDelta,
      minCharDelta,
      chapterState: row.state,
    };
  }

  return {
    shouldRun: true,
    reason: "ALLOWED",
    changedCharDelta,
    minCharDelta,
    chapterState: row.state,
  };
}

/**
 * 确保主库章节已同步进 memory.db（按需增量初始化），并返回 memory.db 章节行。
 */
export function ensureMemoryChapterSynced(novelId: string, chapterId: string): {
  seqOrder: number;
  title: string;
  bodyText: string;
  contentHash: string;
} {
  const db = getBookMemoryDb(novelId);
  const existingEntityCount = Number(
    (db.prepare("SELECT COUNT(*) AS cnt FROM entities").get() as { cnt: number }).cnt,
  );
  if (existingEntityCount === 0) {
    for (const ch of listCharacters(novelId)) {
      upsertMemoryEntity(novelId, {
        id: ch.id,
        type: "character",
        name: ch.name,
        baseState: {
          role: ch.role,
          personality: ch.personality,
          appearance: ch.appearance,
        },
      });
    }
  }

  const existing = getMemoryChapter(novelId, chapterId);
  const mainChapter = getChapter(chapterId);
  if (mainChapter && mainChapter.novelId === novelId) {
    const cleanBody = stripHtmlToPlainText(mainChapter.content);
    const mainHash = hashMemoryText(cleanBody);
    if (!existing || existing.contentHash !== mainHash || existing.title !== mainChapter.title) {
      const allMain = listChapters(novelId);
      const idx = allMain.findIndex((c) => c.id === chapterId);
      const seqOrder = existing?.seqOrder ?? (idx >= 0 ? idx + 1 : 1);
      const upserted = upsertMemoryChapter(novelId, {
        id: mainChapter.id,
        volumeNo: existing?.volumeNo ?? 1,
        seqOrder,
        title: mainChapter.title,
        bodyText: cleanBody,
      });
      return {
        seqOrder: upserted.seqOrder,
        title: upserted.title,
        bodyText: cleanBody,
        contentHash: upserted.contentHash,
      };
    }
  }

  if (!existing) {
    throw new MemoryApiError(404, "CHAPTER_NOT_FOUND", `章节 ${chapterId} 不存在`);
  }
  const bodyRow = db.prepare("SELECT body_text FROM chapter_contents WHERE chapter_id = ?").get(chapterId) as
    | { body_text: string }
    | undefined;
  return {
    seqOrder: existing.seqOrder,
    title: existing.title,
    bodyText: bodyRow?.body_text ?? "",
    contentHash: existing.contentHash,
  };
}

interface ExtractionAnchors {
  worldStateJson: string;
  entities: Array<{ id: string; type: string; name: string; aliases: string[] }>;
  activeFacts: Array<{ id: string; summary: string; is_secret: boolean }>;
  activeHooks: Array<{ id: string; title: string; description: string; state: string }>;
}

function loadExtractionAnchors(db: DatabaseSync, seqOrder: number): ExtractionAnchors {
  const replay = replayWorldState(db, seqOrder);
  const worldStateJson = JSON.stringify(
    {
      timeCursor: replay.timeCursor,
      entities: Object.values(replay.entities).map((e) => ({
        entity_id: e.entityId,
        name: e.name,
        type: e.type,
        state: e.state,
      })),
    },
    null,
    2,
  );

  const entityRows = db
    .prepare("SELECT id, type, name, aliases_json FROM entities WHERE is_archived = 0 ORDER BY id ASC")
    .all() as Array<{ id: string; type: string; name: string; aliases_json: string }>;
  const entities = entityRows.map((r) => ({
    id: r.id,
    type: r.type,
    name: r.name,
    aliases: JSON.parse(r.aliases_json || "[]") as string[],
  }));

  const factRows = db
    .prepare("SELECT id, summary, is_secret FROM facts WHERE status = 'active' ORDER BY origin_seq_order DESC, created_at DESC LIMIT 120")
    .all() as Array<{ id: string; summary: string; is_secret: number }>;
  const activeFacts = factRows.map((r) => ({
    id: r.id,
    summary: r.summary,
    is_secret: Boolean(r.is_secret),
  }));

  const hookRows = db
    .prepare("SELECT id, title, description, state FROM hooks WHERE state IN ('open', 'triggered') ORDER BY updated_at DESC LIMIT 60")
    .all() as Array<{ id: string; title: string; description: string; state: string }>;

  return {
    worldStateJson,
    entities,
    activeFacts,
    activeHooks: hookRows,
  };
}

export function buildExtractionMessages(
  seqOrder: number,
  title: string,
  bodyText: string,
  anchors: ExtractionAnchors,
): AiMessage[] {
  const system = [
    "你是长篇小说记忆账本的结构化状态抽取器。",
    "你的唯一职责是从本章正文中提取客观事实变更、角色认知变更与伏笔状态变更。",
    "必须严格输出单个合法 JSON 对象，禁止输出任何 Markdown 代码块、解释文字或多余字段。",
  ].join("\n");

  const user = [
    `请根据以下【既有世界锚点】与【第 ${seqOrder} 章：${title}】正文，提取本章节产生的结构化状态变更提案（Strict JSON）。`,
    "",
    "### 既有世界状态（截至上一章）",
    anchors.worldStateJson,
    "",
    "### 活跃实体字典（禁止杜撰新 entity_id）",
    JSON.stringify(anchors.entities),
    "",
    "### 活跃事实清单（重要：若本章揭示/印证/传闻的仍是既有事实，必须直接复用其 facts.id 作为 fact_ref，严禁在 new_facts 重复新建！）",
    JSON.stringify(anchors.activeFacts),
    "",
    "### 未回收伏笔清单",
    JSON.stringify(anchors.activeHooks),
    "",
    "### 抽取规则",
    "1. 仅记录本章正文有明确文本证据（evidence / evidence_excerpt）的变更；禁止猜测。",
    "2. 若某角色在不知情的情况下相信了错误消息或被欺骗，必须将该条 knowledge_edge 标记为 confidence='misinformed'（如实关联被掩盖或被曲解的真实事实 fact_ref）。",
    "3. 若确实出现了既有 facts 清单中不存在的新事实，方可在 new_facts 中以 NEW_FACT_1、NEW_FACT_2... 临时键定义，并在 knowledge_edges.fact_ref 中引用该 temp_key。",
    "4. 必须严格遵循以下 JSON 结构：",
    "{",
    '  "time_cursor_delta": string | null,',
    '  "touched_entity_ids": string[],',
    '  "entity_ops": [{ "op": "set"|"unset"|"add_item"|"remove_item", "entity_id": string, "field": string, "old_value"?: any, "new_value"?: any, "evidence": string }],',
    '  "new_facts": [{ "temp_key": "NEW_FACT_1", "summary": string, "is_secret": boolean }],',
    '  "knowledge_edges": [{ "character_id": string, "fact_ref": string, "source_type": "initial"|"witnessed"|"heard"|"deduced"|"document", "confidence": "certain"|"suspected"|"misinformed", "source_entity_id"?: string|null, "evidence_excerpt": string }],',
    '  "hook_ops": [{ "op": "plant", "title": string, "description": string, "expected_payoff_seq"?: number|null, "priority"?: "low"|"normal"|"high"|"critical", "entity_ids": string[] } | { "op": "trigger"|"close"|"abandon", "hook_id": string, "evidence": string }],',
    '  "proposed_summary_200": string',
    "}",
    "",
    "### 本章正文",
    bodyText,
  ].join("\n");

  return [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
}

function stripJsonCodeFence(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenced?.[1]) return fenced[1].trim();
  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }
  return trimmed;
}

function buildDemoExtractionProposal(
  seqOrder: number,
  title: string,
  bodyText: string,
  anchors: ExtractionAnchors,
): ExtractionDiffProposal {
  const mentionedEntities = anchors.entities
    .filter((e) => bodyText.includes(e.name) || e.aliases.some((a) => a && bodyText.includes(a)))
    .map((e) => e.id);
  const firstChar = anchors.entities.find((e) => e.type === "character" && mentionedEntities.includes(e.id))
    ?? anchors.entities.find((e) => e.type === "character");
  const excerpt = bodyText.replace(/\s+/g, " ").trim().slice(0, 60) || `第${seqOrder}章正文片段`;

  const knowledgeEdges: ExtractionKnowledgeEdge[] = [];
  if (firstChar && anchors.activeFacts.length > 0) {
    knowledgeEdges.push({
      character_id: firstChar.id,
      fact_ref: anchors.activeFacts[0].id,
      source_type: "witnessed",
      confidence: "certain",
      source_entity_id: null,
      evidence_excerpt: excerpt,
    });
  }

  return parseExtractionDiffProposal({
    time_cursor_delta: `第${seqOrder}章末`,
    touched_entity_ids: mentionedEntities,
    entity_ops: [],
    new_facts: firstChar && anchors.activeFacts.length === 0
      ? [{ temp_key: "NEW_FACT_1", summary: `${title}：${excerpt.slice(0, 40)}`, is_secret: false }]
      : [],
    knowledge_edges: knowledgeEdges,
    hook_ops: [],
    proposed_summary_200: `${title}（第${seqOrder}章）摘要：${bodyText.replace(/\s+/g, " ").trim().slice(0, 120) || "本章推进剧情发展。"}`.slice(0, 260),
  });
}

export interface SanitizedExtractionResult {
  proposal: ExtractionDiffProposal;
  warnings: string[];
}

/**
 * 入 pending_review 前的引用净化（防止模型幻觉出非法 ID 导致入账时 SQLite 外键报错）：
 * - 过滤 entity_ops / touched_entity_ids / knowledge_edges.character_id / source_entity_id / hook_ops.entity_ids 中不在 entities 表的无效 ID；
 * - 校验 knowledge_edges.fact_ref 必须命中活跃 facts.id 或本提案 new_facts[].temp_key；
 * - 校验 hook_ops（trigger/close/abandon）的 hook_id 必须存在于 hooks 表。
 */
export function sanitizeExtractionProposal(
  db: DatabaseSync,
  rawProposal: ExtractionDiffProposal,
  chapterBodyText?: string,
): SanitizedExtractionResult {
  const warnings: string[] = [];

  const validEntityIds = new Set(
    (db.prepare("SELECT id FROM entities").all() as Array<{ id: string }>).map((r) => r.id),
  );
  const validFactIds = new Set(
    (db.prepare("SELECT id FROM facts WHERE status = 'active'").all() as Array<{ id: string }>).map((r) => r.id),
  );
  const validHookIds = new Set(
    (db.prepare("SELECT id FROM hooks").all() as Array<{ id: string }>).map((r) => r.id),
  );

  const resolveEvidence = (
    localLabel: string,
    explicitAnchor: { quote: string; paragraph_index?: number; context_before?: string } | undefined,
    fallbackQuote: string | undefined,
  ) => {
    if (!chapterBodyText) return { ok: true as const, anchor: explicitAnchor };
    if (explicitAnchor) {
      const loc = locateEvidenceQuote(chapterBodyText, explicitAnchor);
      if (!loc.found) {
        warnings.push(`R8_QUOTE_NOT_FOUND(${localLabel}): 证据引文未在归一化正文中找到，已拦截`);
        return { ok: false as const, anchor: undefined };
      }
      if (loc.ambiguous) {
        warnings.push(`EVIDENCE_AMBIGUOUS(${localLabel}): 证据引文在正文出现 ${loc.positions.length} 处`);
      }
      return {
        ok: true as const,
        anchor: {
          ...explicitAnchor,
          evidenceStart: loc.start,
          evidenceEnd: loc.end,
          candidateOffsets: loc.positions,
          ambiguous: loc.ambiguous,
        },
      };
    }
    if (fallbackQuote) {
      const loc = locateEvidenceQuote(chapterBodyText, { quote: fallbackQuote });
      if (loc.found) {
        return {
          ok: true as const,
          anchor: {
            quote: fallbackQuote,
            evidenceStart: loc.start,
            evidenceEnd: loc.end,
            candidateOffsets: loc.positions,
            ambiguous: loc.ambiguous,
          },
        };
      }
    }
    return { ok: true as const, anchor: undefined };
  };

  const touchedEntityIds: string[] = [];
  for (const id of rawProposal.touched_entity_ids) {
    if (validEntityIds.has(id)) {
      if (!touchedEntityIds.includes(id)) touchedEntityIds.push(id);
    } else {
      warnings.push(`已忽略无效实体引用 touched_entity_ids: ${id}`);
    }
  }

  const entityOps: ExtractionEntityOp[] = [];
  rawProposal.entity_ops.forEach((op, idx) => {
    if (!validEntityIds.has(op.entity_id)) {
      warnings.push(`已忽略无效实体变更 entity_ops.entity_id: ${op.entity_id}`);
      return;
    }
    const ev = resolveEvidence(op.local_id ?? `entity_op_${idx + 1}`, op.evidence_anchor, op.evidence);
    if (!ev.ok) return;
    entityOps.push({
      ...op,
      local_id: op.local_id ?? `op_${idx + 1}`,
      risk: op.risk ?? classifyItemRisk("state_diff", op as unknown as Record<string, unknown>),
      confidence_score: op.confidence_score ?? 0.85,
      ...(ev.anchor ? { evidence_anchor: ev.anchor } : {}),
    });
    if (!touchedEntityIds.includes(op.entity_id)) touchedEntityIds.push(op.entity_id);
  });

  const seenTempKeys = new Set<string>();
  const newFacts: ProposedNewFact[] = [];
  rawProposal.new_facts.forEach((nf, idx) => {
    if (seenTempKeys.has(nf.temp_key)) {
      warnings.push(`已忽略重复新事实临时键 new_facts.temp_key: ${nf.temp_key}`);
      return;
    }
    const ev = resolveEvidence(nf.local_id ?? nf.temp_key, nf.evidence_anchor, undefined);
    if (!ev.ok) return;
    seenTempKeys.add(nf.temp_key);
    newFacts.push({
      ...nf,
      local_id: nf.local_id ?? nf.temp_key,
      risk: nf.risk ?? classifyItemRisk("new_fact", nf as unknown as Record<string, unknown>),
      confidence_score: nf.confidence_score ?? 0.85,
      ...(ev.anchor ? { evidence_anchor: ev.anchor } : {}),
    });
  });

  const knowledgeEdges: ExtractionKnowledgeEdge[] = [];
  rawProposal.knowledge_edges.forEach((edge, idx) => {
    if (!validEntityIds.has(edge.character_id)) {
      warnings.push(`已忽略无效角色引用 knowledge_edges.character_id: ${edge.character_id}`);
      return;
    }
    if (!validFactIds.has(edge.fact_ref) && !seenTempKeys.has(edge.fact_ref)) {
      warnings.push(`已忽略无效事实引用 knowledge_edges.fact_ref: ${edge.fact_ref}`);
      return;
    }
    const ev = resolveEvidence(edge.local_id ?? `edge_${idx + 1}`, edge.evidence_anchor, edge.evidence_excerpt);
    if (!ev.ok) return;
    let sourceEntityId = edge.source_entity_id ?? null;
    if (sourceEntityId && !validEntityIds.has(sourceEntityId)) {
      warnings.push(`已清空无效消息来源实体 knowledge_edges.source_entity_id: ${sourceEntityId}`);
      sourceEntityId = null;
    }
    knowledgeEdges.push({
      ...edge,
      local_id: edge.local_id ?? `edge_${idx + 1}`,
      risk: "high",
      confidence_score: edge.confidence_score ?? 0.85,
      source_entity_id: sourceEntityId,
      ...(ev.anchor ? { evidence_anchor: ev.anchor } : {}),
    });
  });

  const hookOps: ExtractionHookOp[] = [];
  rawProposal.hook_ops.forEach((hookOp, idx) => {
    if (hookOp.op === "plant") {
      const ev = resolveEvidence(hookOp.local_id ?? `hook_${idx + 1}`, hookOp.evidence_anchor, undefined);
      if (!ev.ok) return;
      const validLinks = hookOp.entity_ids.filter((id) => {
        if (validEntityIds.has(id)) return true;
        warnings.push(`已忽略伏笔无效实体引用 hook_ops.entity_ids: ${id}`);
        return false;
      });
      hookOps.push({
        ...hookOp,
        local_id: hookOp.local_id ?? `hook_${idx + 1}`,
        risk: hookOp.risk ?? "medium",
        confidence_score: hookOp.confidence_score ?? 0.85,
        entity_ids: validLinks,
        ...(ev.anchor ? { evidence_anchor: ev.anchor } : {}),
      });
    } else {
      if (!validHookIds.has(hookOp.hook_id)) {
        warnings.push(`已忽略无效伏笔引用 hook_ops.hook_id: ${hookOp.hook_id}`);
        return;
      }
      const ev = resolveEvidence(hookOp.local_id ?? `hook_${idx + 1}`, hookOp.evidence_anchor, hookOp.evidence);
      if (!ev.ok) return;
      hookOps.push({
        ...hookOp,
        local_id: hookOp.local_id ?? `hook_${idx + 1}`,
        risk: hookOp.risk ?? "medium",
        confidence_score: hookOp.confidence_score ?? 0.85,
        ...(ev.anchor ? { evidence_anchor: ev.anchor } : {}),
      });
    }
  });

  const unregisteredSummaryTerms = checkSummaryUnregisteredTerms(db, rawProposal.proposed_summary_200);
  if (unregisteredSummaryTerms.length > 0) {
    warnings.push(`R9_UNREGISTERED_SUMMARY_TERMS: ${unregisteredSummaryTerms.join("、")}`);
  }

  return {
    proposal: {
      ...rawProposal,
      touched_entity_ids: touchedEntityIds,
      entity_ops: entityOps,
      new_facts: newFacts,
      knowledge_edges: knowledgeEdges,
      hook_ops: hookOps,
    },
    warnings,
  };
}

export interface ExtractChapterMemoryInput {
  novelId: string;
  chapterId: string;
  trigger?: ExtractionTrigger;
  signal?: AbortSignal;
  minCharDeltaOverride?: number;
  force?: boolean;
}

export type ExtractChapterMemoryResult =
  | {
      skipped: true;
      reason: "NOT_DIRTY" | "BELOW_CHAR_THRESHOLD" | "CHAPTER_LOCKED";
      changedCharDelta: number;
      minCharDelta: number;
      chapterState: MemoryChapterState;
    }
  | {
      skipped: false;
      reusedRun?: boolean;
      extractionRunId?: string;
      diffId: string;
      diffVersion: number;
      chapterId: string;
      state: "pending_review";
      proposal: ExtractionDiffProposal;
      warnings: string[];
    };

export async function extractChapterMemoryDiff(
  input: ExtractChapterMemoryInput,
): Promise<ExtractChapterMemoryResult> {
  if (!isMemoryNovelExists(input.novelId)) {
    throw new MemoryApiError(404, "NOVEL_NOT_FOUND", `作品 ${input.novelId} 不存在`);
  }

  const trigger: ExtractionTrigger = input.trigger ?? "manual";
  const chapterInfo = ensureMemoryChapterSynced(input.novelId, input.chapterId);
  const throttle = evaluateExtractionThrottle(
    input.novelId,
    input.chapterId,
    trigger,
    input.minCharDeltaOverride,
  );

  if (!throttle.shouldRun) {
    if (trigger !== "auto_switch" && throttle.reason === "CHAPTER_LOCKED") {
      throw new MemoryApiError(409, "ALREADY_EXTRACTING", `章节 ${input.chapterId} 正在抽取中，请勿重复并发触发`);
    }
    return {
      skipped: true,
      reason: throttle.reason as "NOT_DIRTY" | "BELOW_CHAR_THRESHOLD" | "CHAPTER_LOCKED",
      changedCharDelta: throttle.changedCharDelta,
      minCharDelta: throttle.minCharDelta,
      chapterState: throttle.chapterState,
    };
  }

  const db = getBookMemoryDb(input.novelId);
  const currentChapRow = db
    .prepare("SELECT content_hash FROM chapters WHERE id = ?")
    .get(input.chapterId) as { content_hash: string } | undefined;
  const currentContentHash = currentChapRow?.content_hash ?? "";

  if (!input.force && currentContentHash) {
    const existingRun = db
      .prepare(
        `SELECT id FROM extraction_runs
         WHERE chapter_id = ? AND content_hash = ? AND prompt_version = ? AND status = 'succeeded'
         LIMIT 1`,
      )
      .get(input.chapterId, currentContentHash, EXTRACTION_PROMPT_VERSION) as { id: string } | undefined;
    if (existingRun) {
      const existingDiff = db
        .prepare(
          `SELECT id, diff_version, raw_llm_output_json
           FROM chapter_diffs
           WHERE chapter_id = ? AND source_content_hash = ? AND status IN ('proposed', 'verified')
           ORDER BY diff_version DESC LIMIT 1`,
        )
        .get(input.chapterId, currentContentHash) as
        | { id: string; diff_version: number; raw_llm_output_json: string | null }
        | undefined;
      if (existingDiff) {
        let parsedRaw: Record<string, unknown> = {};
        try {
          parsedRaw = JSON.parse(existingDiff.raw_llm_output_json || "{}") as Record<string, unknown>;
        } catch {
          parsedRaw = {};
        }
        const check = extractionDiffProposalSchema.safeParse(parsedRaw);
        if (check.success) {
          const reusedWarnings = Array.isArray(parsedRaw.warnings)
            ? parsedRaw.warnings.filter((w): w is string => typeof w === "string")
            : [];
          return {
            skipped: false,
            reusedRun: true,
            extractionRunId: existingRun.id,
            diffId: existingDiff.id,
            diffVersion: Number(existingDiff.diff_version),
            chapterId: input.chapterId,
            state: "pending_review",
            proposal: check.data,
            warnings: reusedWarnings,
          };
        }
      }
    }
  }

  const jobId = uid("mjob");

  let locked: { seqOrder: number; contentHash: string };
  try {
    locked = beginExtraction(db, input.chapterId, jobId);
  } catch (error) {
    if (error instanceof MemoryStateError && error.code === "EXTRACTION_LOCKED_OR_INVALID_STATE") {
      throw new MemoryApiError(409, "ALREADY_EXTRACTING", error.message);
    }
    throw error;
  }

  const extractionRunId = uid("erun");
  let runModelName = "yanfield-demo";
  const startedAt = new Date().toISOString();

  memoryTx(db, () => {
    db.prepare(
      `UPDATE extraction_runs
       SET status = 'superseded', finished_at = COALESCE(finished_at, ?)
       WHERE chapter_id = ? AND content_hash = ? AND prompt_version = ? AND status IN ('succeeded', 'running')`,
    ).run(startedAt, input.chapterId, locked.contentHash, EXTRACTION_PROMPT_VERSION);
    db.prepare(
      `INSERT INTO extraction_runs (id, chapter_id, content_hash, prompt_version, model, status, started_at)
       VALUES (?, ?, ?, ?, ?, 'running', ?)`,
    ).run(extractionRunId, input.chapterId, locked.contentHash, EXTRACTION_PROMPT_VERSION, runModelName, startedAt);
  });

  const markRunFailed = (errMsg: string) => {
    try {
      db.prepare(
        "UPDATE extraction_runs SET status = 'failed', error = ?, finished_at = ? WHERE id = ?",
      ).run(errMsg.slice(0, 500), new Date().toISOString(), extractionRunId);
      flushBookLedgerFromDb(input.novelId, db);
    } catch {
      /* best effort */
    }
  };

  try {
    const anchors = loadExtractionAnchors(db, locked.seqOrder);
    let rawProposal: ExtractionDiffProposal | null = null;
    let tokensIn: number | null = null;
    let tokensOut: number | null = null;

    const routedExtraction = resolveProfileForRole("extraction");
    if (routedExtraction) {
      runModelName = routedExtraction.profile.model;
      db.prepare("UPDATE extraction_runs SET model = ? WHERE id = ?").run(runModelName, extractionRunId);
      const messages = buildExtractionMessages(locked.seqOrder, chapterInfo.title, chapterInfo.bodyText, anchors);
      const sysMsg = messages.find((m) => m.role === "system")?.content ?? "";
      const userMsg = messages.find((m) => m.role === "user")?.content ?? "";
      let lastErrorMsg = "";
      let lastRawText = "";

      for (let attempt = 0; attempt < 2; attempt++) {
        const attemptMsgs: Array<{ role: "user" | "assistant"; content: string }> =
          attempt === 0
            ? [{ role: "user", content: userMsg }]
            : [
                { role: "user", content: userMsg },
                { role: "assistant", content: lastRawText || "{}" },
                {
                  role: "user",
                  content: `你刚才输出的 JSON 未通过 Schema 校验（${lastErrorMsg}）。请严格按要求的字段名、枚举值与类型重新输出单个合法 JSON 对象，禁止任何解释文本。`,
                },
              ];

        const jsonRes = await completeUnifiedJson("extraction", {
          systemStaticPrefix: sysMsg,
          messages: attemptMsgs,
          temperature: 0.1,
          maxOutputTokens: 2048,
          responseFormat: { type: "json_object" },
          signal: input.signal,
        }, routedExtraction.profile.id);

        if (jsonRes.usage) {
          tokensIn = (tokensIn ?? 0) + (jsonRes.usage.inputTokens ?? 0);
          tokensOut = (tokensOut ?? 0) + (jsonRes.usage.outputTokens ?? 0);
        }
        lastRawText = stripThinkTags(jsonRes.text);
        try {
          const parsedJson = JSON.parse(stripJsonCodeFence(lastRawText)) as unknown;
          rawProposal = parseExtractionDiffProposal(parsedJson);
          break;
        } catch (err) {
          lastErrorMsg = err instanceof Error ? err.message : String(err);
        }
      }

      if (!rawProposal) {
        failExtractionToDirty(db, input.chapterId, jobId, "self_edited");
        markRunFailed(`EXTRACTION_VALIDATION_FAILED: ${lastErrorMsg}`);
        throw new MemoryApiError(
          422,
          "EXTRACTION_VALIDATION_FAILED",
          `抽取结果连续两次未通过 JSON/Zod 校验，已安全退回 dirty 状态：${lastErrorMsg}`,
          { rawOutput: lastRawText.slice(0, 1200) },
        );
      }
    } else {
      let target: ReturnType<typeof resolveTarget>;
      try {
        target = resolveTarget("chat");
      } catch {
        const nowIso = new Date().toISOString();
        target = {
          provider: {
            id: "demo",
            name: "离线演示模式",
            kind: "demo",
            baseUrl: "",
            apiKey: "",
            models: [{ id: "yanfield-demo", label: "离线演示模型", contextWindow: 32000 }],
            enabled: true,
            createdAt: nowIso,
            updatedAt: nowIso,
          },
          model: "yanfield-demo",
          role: "chat",
        };
      }

      runModelName = target.model;
      db.prepare("UPDATE extraction_runs SET model = ? WHERE id = ?").run(runModelName, extractionRunId);

      if (target.provider.kind === "demo") {
        rawProposal = buildDemoExtractionProposal(locked.seqOrder, chapterInfo.title, chapterInfo.bodyText, anchors);
      } else {
        const messages = buildExtractionMessages(locked.seqOrder, chapterInfo.title, chapterInfo.bodyText, anchors);
        let lastErrorMsg = "";
        let lastRawText = "";

        for (let attempt = 0; attempt < 2; attempt++) {
          const attemptMessages: AiMessage[] =
            attempt === 0
              ? messages
              : [
                  ...messages,
                  { role: "assistant", content: lastRawText || "{}" },
                  {
                    role: "user",
                    content: `你刚才输出的 JSON 未通过 Schema 校验（${lastErrorMsg}）。请严格按要求的字段名、枚举值与类型重新输出单个合法 JSON 对象，禁止任何解释文本。`,
                  },
                ];

          let collected = "";
          for await (const chunk of streamCompletion({
            provider: target.provider,
            model: target.model,
            thinkingLevel: target.thinkingLevel,
            messages: attemptMessages,
            temperature: 0.1,
            maxTokens: 2048,
            signal: input.signal,
          })) {
            if (chunk.type === "delta") collected += chunk.text;
            if (chunk.type === "usage") {
              tokensIn = (tokensIn ?? 0) + (chunk.promptTokens ?? 0);
              tokensOut = (tokensOut ?? 0) + (chunk.completionTokens ?? 0);
            }
          }
          lastRawText = stripThinkTags(collected);

          try {
            const parsedJson = JSON.parse(stripJsonCodeFence(lastRawText)) as unknown;
            rawProposal = parseExtractionDiffProposal(parsedJson);
            break;
          } catch (err) {
            lastErrorMsg = err instanceof Error ? err.message : String(err);
          }
        }

        if (!rawProposal) {
          failExtractionToDirty(db, input.chapterId, jobId, "self_edited");
          markRunFailed(`EXTRACTION_VALIDATION_FAILED: ${lastErrorMsg}`);
          throw new MemoryApiError(
            422,
            "EXTRACTION_VALIDATION_FAILED",
            `抽取结果连续两次未通过 JSON/Zod 校验，已安全退回 dirty 状态：${lastErrorMsg}`,
            { rawOutput: lastRawText.slice(0, 1200) },
          );
        }
      }
    }

    const sanitized = sanitizeExtractionProposal(db, rawProposal, chapterInfo.bodyText);
    const completeResult = completeExtractionToPendingReview(db, {
      chapterId: input.chapterId,
      jobId,
      sourceContentHash: locked.contentHash,
      proposal: {
        time_cursor_delta: sanitized.proposal.time_cursor_delta ?? undefined,
        entity_ops: sanitized.proposal.entity_ops.map(toMemoryEntityOp),
        entity_refs: sanitized.proposal.touched_entity_ids.map((entity_id) => ({
          entity_id,
          access_type: "write" as const,
        })),
        knowledge_edges: [],
        hooks: [],
        chapter_summary_200: sanitized.proposal.proposed_summary_200,
      },
      rawLlmOutput: {
        ...sanitized.proposal,
        warnings: sanitized.warnings,
        baseline_body_text: chapterInfo.bodyText,
      },
    });

    if (!completeResult.accepted) {
      markRunFailed("STALE_CONTENT_HASH");
      throw new MemoryApiError(
        409,
        "STALE_CONTENT_HASH",
        `章节 ${input.chapterId} 在抽取期间已被修改，已丢弃陈旧提案并退回 dirty`,
      );
    }

    db.prepare(
      `UPDATE extraction_runs
       SET status = 'succeeded', tokens_in = ?, tokens_out = ?, finished_at = ?
       WHERE id = ?`,
    ).run(tokensIn, tokensOut, new Date().toISOString(), extractionRunId);
    flushBookLedgerFromDb(input.novelId, db);

    return {
      skipped: false,
      reusedRun: false,
      extractionRunId,
      diffId: completeResult.diffId,
      diffVersion: completeResult.diffVersion,
      chapterId: input.chapterId,
      state: "pending_review",
      proposal: sanitized.proposal,
      warnings: sanitized.warnings,
    };
  } catch (error) {
    if (error instanceof MemoryApiError) throw error;
    markRunFailed(error instanceof Error ? error.message : String(error));
    failExtractionToDirty(db, input.chapterId, jobId, "self_edited");
    throw error;
  }
}

/* ============================================================================
 * 审阅与入账 API 服务层
 * ============================================================================ */

export interface ChapterDiffReviewPayload {
  novelId: string;
  chapterId: string;
  seqOrder: number;
  title: string;
  chapterState: MemoryChapterState;
  currentContentHash: string;
  latestVerifiedSummary: string | null;
  diff: {
    id: string;
    diffVersion: number;
    status: string;
    sourceContentHash: string;
    isStale: boolean;
    createdAt: string;
    proposal: ExtractionDiffProposal;
    warnings: string[];
  } | null;
  pendingDiff: ChapterDiffReviewPayload["diff"];
  entities: Array<{ id: string; type: MemoryEntityRecord["type"]; name: string }>;
  facts: Array<{ id: string; summary: string; isSecret: boolean }>;
  hooks: Array<{ id: string; title: string; description: string; state: MemoryHookState }>;
}

export function getChapterDiffForReview(novelId: string, chapterId: string): ChapterDiffReviewPayload {
  if (!isMemoryNovelExists(novelId)) {
    throw new MemoryApiError(404, "NOVEL_NOT_FOUND", `作品 ${novelId} 不存在`);
  }
  const db = getBookMemoryDb(novelId);
  const chapter = getMemoryChapter(novelId, chapterId);
  if (!chapter) {
    const mainChapter = getChapter(chapterId);
    if (mainChapter && mainChapter.novelId === novelId) {
      return {
        novelId,
        chapterId: mainChapter.id,
        seqOrder: mainChapter.orderIndex + 1,
        title: mainChapter.title,
        chapterState: "drafting",
        currentContentHash: "",
        latestVerifiedSummary: null,
        diff: null,
        pendingDiff: null,
        entities: [],
        facts: [],
        hooks: [],
      };
    }
    throw new MemoryApiError(404, "CHAPTER_NOT_FOUND", `章节 ${chapterId} 不存在`);
  }

  const diffRow = db
    .prepare(
      `SELECT id, diff_version, status, source_content_hash, time_cursor_delta, entity_ops_json, raw_llm_output_json, created_at
       FROM chapter_diffs
       WHERE chapter_id = ? AND status = 'proposed'
       ORDER BY diff_version DESC LIMIT 1`,
    )
    .get(chapterId) as
    | {
        id: string;
        diff_version: number;
        status: string;
        source_content_hash: string;
        time_cursor_delta: string | null;
        entity_ops_json: string;
        raw_llm_output_json: string;
        created_at: string;
      }
    | undefined;

  let diffPayload: ChapterDiffReviewPayload["diff"] = null;
  if (diffRow) {
    let rawParsed: Record<string, unknown> = {};
    try {
      rawParsed = JSON.parse(diffRow.raw_llm_output_json || "{}") as Record<string, unknown>;
    } catch {
      rawParsed = {};
    }
    const proposalCheck = extractionDiffProposalSchema.safeParse(rawParsed);
    const warnings = Array.isArray(rawParsed.warnings)
      ? rawParsed.warnings.filter((w): w is string => typeof w === "string")
      : [];

    const summaryRow = db
      .prepare("SELECT content FROM summaries WHERE level = 'chapter' AND chapter_id = ? ORDER BY updated_at DESC LIMIT 1")
      .get(chapterId) as { content: string } | undefined;

    const fallbackProposal: ExtractionDiffProposal = proposalCheck.success
      ? proposalCheck.data
      : {
          time_cursor_delta: diffRow.time_cursor_delta,
          touched_entity_ids: [],
          entity_ops: [],
          new_facts: [],
          knowledge_edges: [],
          hook_ops: [],
          proposed_summary_200: summaryRow?.content || "（暂无章节摘要）".padEnd(20, " "),
        };

    diffPayload = {
      id: diffRow.id,
      diffVersion: Number(diffRow.diff_version),
      status: diffRow.status,
      sourceContentHash: diffRow.source_content_hash,
      isStale: diffRow.source_content_hash !== chapter.contentHash,
      createdAt: diffRow.created_at,
      proposal: fallbackProposal,
      warnings,
    };
  }

  const entities = db
    .prepare("SELECT id, type, name FROM entities WHERE is_archived = 0 ORDER BY id ASC")
    .all() as Array<{ id: string; type: MemoryEntityRecord["type"]; name: string }>;
  const facts = (
    db.prepare("SELECT id, summary, is_secret FROM facts WHERE status = 'active' ORDER BY origin_seq_order DESC").all() as Array<{
      id: string;
      summary: string;
      is_secret: number;
    }>
  ).map((f) => ({ id: f.id, summary: f.summary, isSecret: Boolean(f.is_secret) }));
  const hooks = db
    .prepare("SELECT id, title, description, state FROM hooks WHERE state IN ('open', 'triggered') ORDER BY updated_at DESC")
    .all() as Array<{ id: string; title: string; description: string; state: MemoryHookState }>;

  const latestVerifiedSummaryRow = db
    .prepare(
      "SELECT content FROM summaries WHERE level = 'chapter' AND chapter_id = ? AND status = 'verified' ORDER BY updated_at DESC LIMIT 1",
    )
    .get(chapterId) as { content: string } | undefined;

  return {
    novelId,
    chapterId: chapter.id,
    seqOrder: chapter.seqOrder,
    title: chapter.title,
    chapterState: chapter.state,
    currentContentHash: chapter.contentHash,
    latestVerifiedSummary: latestVerifiedSummaryRow?.content ?? null,
    diff: diffPayload,
    pendingDiff: diffPayload,
    entities,
    facts,
    hooks,
  };
}

export interface ConfirmChapterDiffInput {
  diffId?: string;
  expectedContentHash?: string;
  time_cursor_delta?: string | null;
  touched_entity_ids?: string[];
  entity_ops: ExtractionEntityOp[];
  new_facts: ProposedNewFact[];
  knowledge_edges: ExtractionKnowledgeEdge[];
  hook_ops: ExtractionHookOp[];
  summary_200: string;
  reviewDurationMs?: number;
}

export interface ConfirmChapterDiffResult {
  chapterId: string;
  diffId: string;
  verifiedAt: string;
  createdFactMap: Record<string, string>;
  cascadedChapterIds: string[];
  reconcileSummary?: {
    kept: number;
    updated: number;
    withdrawn: number;
    inserted: number;
    manualConflicts: number;
  };
  arcCompactionHint: { needed: boolean; startSeq: number; endSeq: number } | null;
}

function findArcCompactionHint(db: DatabaseSync, seqOrder: number): { needed: boolean; startSeq: number; endSeq: number } | null {
  const maxArcEnd = Math.floor(seqOrder / 10) * 10;
  if (maxArcEnd < 10) return null;
  for (let startSeq = 1; startSeq <= maxArcEnd - 9; startSeq += 10) {
    const endSeq = startSeq + 9;
    const verifiedArc = db
      .prepare("SELECT id FROM summaries WHERE level = 'arc' AND start_seq = ? AND end_seq = ? AND status = 'verified'")
      .get(startSeq, endSeq) as { id: string } | undefined;
    if (verifiedArc) continue;

    const countRow = db
      .prepare("SELECT COUNT(*) AS cnt FROM chapters WHERE seq_order BETWEEN ? AND ? AND state = 'verified'")
      .get(startSeq, endSeq) as { cnt: number };
    if (Number(countRow.cnt) >= 10) {
      return { needed: true, startSeq, endSeq };
    }
  }
  return null;
}

/**
 * 作者确认入账（POST /api/memory/diffs/[chapterId]）单事务映射：
 * 1. 二次校验 source_content_hash === current_content_hash（不匹配则置 dirty 并抛 409 STALE_CONTENT_HASH）；
 * 2. 为作者保留的 new_facts 生成正式 UUID 写入 facts 表，建立 temp_key -> factId 映射；
 * 3. 替换 knowledge_edges.fact_ref 为正式 fact_id 并调用 verifyAndMergeDiff 入账；
 * 4. 事务提交后立即调用 flushBookLedgerFromDb 同步 ledger/*.json 落盘。
 */
export function confirmChapterMemoryDiff(
  novelId: string,
  chapterId: string,
  input: ConfirmChapterDiffInput,
): ConfirmChapterDiffResult {
  if (!isMemoryNovelExists(novelId)) {
    throw new MemoryApiError(404, "NOVEL_NOT_FOUND", `作品 ${novelId} 不存在`);
  }
  const db = getBookMemoryDb(novelId);
  const chapterRow = db
    .prepare("SELECT id, seq_order, state, content_hash FROM chapters WHERE id = ?")
    .get(chapterId) as { id: string; seq_order: number; state: MemoryChapterState; content_hash: string } | undefined;

  if (!chapterRow) {
    throw new MemoryApiError(404, "CHAPTER_NOT_FOUND", `章节 ${chapterId} 不存在`);
  }

  const diffRow = (input.diffId
    ? db.prepare("SELECT id, source_content_hash, status FROM chapter_diffs WHERE id = ? AND chapter_id = ?").get(input.diffId, chapterId)
    : db
        .prepare(
          "SELECT id, source_content_hash, status FROM chapter_diffs WHERE chapter_id = ? AND status = 'proposed' ORDER BY diff_version DESC LIMIT 1",
        )
        .get(chapterId)) as { id: string; source_content_hash: string; status: string } | undefined;

  if (!diffRow) {
    throw new MemoryApiError(404, "DIFF_NOT_FOUND", `章节 ${chapterId} 没有待确认的 proposed Diff`);
  }
  if (diffRow.status === "verified" || diffRow.status === "superseded") {
    throw new MemoryApiError(
      409,
      "INVALID_STATE_TRANSITION",
      `提案 ${diffRow.id} 当前状态为 '${diffRow.status}'，不可重复入账`,
    );
  }

  // 先核对双 Hash（仅针对 proposed 及审阅期改稿提前标为 rejected 的提案）：
  // 先原子提交 rejected + dirty 状态，再抛 409 STALE_CONTENT_HASH，确保前端审阅卡稳定展示过期提示与「重新抽取」入口。
  const hashMismatch =
    diffRow.source_content_hash !== chapterRow.content_hash ||
    (input.expectedContentHash !== undefined && input.expectedContentHash !== chapterRow.content_hash);
  if (hashMismatch) {
    memoryTx(db, () => {
      const now = new Date().toISOString();
      db.prepare("UPDATE chapter_diffs SET status = 'rejected', reviewed_at = ? WHERE id = ? AND status = 'proposed'").run(now, diffRow.id);
      db.prepare("UPDATE knowledge_edges SET status = 'retracted' WHERE chapter_id = ? AND status = 'proposed'").run(chapterId);
      db.prepare(
        "UPDATE chapters SET state = 'dirty', dirty_reason = 'self_edited', locked_by_job_id = NULL, updated_at = ? WHERE id = ?",
      ).run(now, chapterId);
      db.prepare(
        `UPDATE summaries SET status = 'stale', updated_at = ?
         WHERE status = 'verified' AND start_seq <= ? AND end_seq >= ?`,
      ).run(now, Number(chapterRow.seq_order), Number(chapterRow.seq_order));
    });
    throw new MemoryApiError(
      409,
      "STALE_CONTENT_HASH",
      `章节 ${chapterId} 正文在审阅期间已变更，提案已标为 rejected 且章节已退回 dirty`,
    );
  }

  if (diffRow.status !== "proposed") {
    throw new MemoryApiError(404, "DIFF_NOT_FOUND", `章节 ${chapterId} 没有待确认的 proposed Diff`);
  }

  if (chapterRow.state !== "pending_review") {
    throw new MemoryApiError(
      409,
      "INVALID_STATE_TRANSITION",
      `章节 ${chapterId} 当前状态为 '${chapterRow.state}'，仅 'pending_review' 状态可确认入账`,
    );
  }

  // 入账前二次校验作者编辑后的提案引用完整性，防止取消勾选 new_facts 等操作导致悬空引用触发 SQLite 外键 500
  const validEntityIds = new Set(
    (db.prepare("SELECT id FROM entities").all() as Array<{ id: string }>).map((r) => r.id),
  );
  const validFactIds = new Set(
    (db.prepare("SELECT id FROM facts WHERE status = 'active'").all() as Array<{ id: string }>).map((r) => r.id),
  );
  const validHookIds = new Set(
    (db.prepare("SELECT id FROM hooks").all() as Array<{ id: string }>).map((r) => r.id),
  );
  const tempKeys = new Set(input.new_facts.map((nf) => nf.temp_key));
  const invalidRefs: string[] = [];

  for (const id of input.touched_entity_ids ?? []) {
    if (!validEntityIds.has(id)) invalidRefs.push(`touched_entity_ids:${id}`);
  }
  for (const op of input.entity_ops) {
    if (!validEntityIds.has(op.entity_id)) invalidRefs.push(`entity_ops.entity_id:${op.entity_id}`);
  }
  for (const edge of input.knowledge_edges) {
    if (!validEntityIds.has(edge.character_id)) invalidRefs.push(`knowledge_edges.character_id:${edge.character_id}`);
    if (edge.source_entity_id && !validEntityIds.has(edge.source_entity_id)) {
      invalidRefs.push(`knowledge_edges.source_entity_id:${edge.source_entity_id}`);
    }
    if (!tempKeys.has(edge.fact_ref) && !validFactIds.has(edge.fact_ref)) {
      invalidRefs.push(`knowledge_edges.fact_ref:${edge.fact_ref}`);
    }
  }
  for (const hookOp of input.hook_ops) {
    if (hookOp.op === "plant") {
      for (const eid of hookOp.entity_ids) {
        if (!validEntityIds.has(eid)) invalidRefs.push(`hook_ops.entity_ids:${eid}`);
      }
    } else if (!validHookIds.has(hookOp.hook_id)) {
      invalidRefs.push(`hook_ops.hook_id:${hookOp.hook_id}`);
    }
  }
  if (invalidRefs.length > 0) {
    throw new MemoryApiError(
      422,
      "DANGLING_REFERENCE",
      `提案包含悬空或无效引用（可能因取消勾选了关联的新事实）：${invalidRefs.join(", ")}`,
      { invalidRefs },
    );
  }

  const tempKeyToFactId: Record<string, string> = {};
  const txResult = memoryTx(db, () => {
    const now = new Date().toISOString();
    const latestRun = db
      .prepare(
        `SELECT id FROM extraction_runs
         WHERE chapter_id = ? AND content_hash = ? AND status = 'succeeded'
         ORDER BY started_at DESC LIMIT 1`,
      )
      .get(chapterId, diffRow.source_content_hash) as { id: string } | undefined;
    const originRunId = latestRun?.id ?? diffRow.id;

    const reconcileRes = applyReconciledChapterEntries(db, {
      chapterId,
      seqOrder: Number(chapterRow.seq_order),
      runId: originRunId,
      facts: input.new_facts.map((nf) => ({
        tempKey: nf.temp_key,
        summary: nf.summary,
        isSecret: nf.is_secret,
      })),
      edges: input.knowledge_edges.map((edge) => ({
        characterId: edge.character_id,
        factRef: edge.fact_ref,
        sourceType: edge.source_type as MemoryKnowledgeSourceType,
        confidence: edge.confidence as MemoryKnowledgeConfidence,
        sourceEntityId: edge.source_entity_id ?? null,
        evidenceExcerpt: edge.evidence_excerpt,
      })),
      now,
    });
    for (const [k, v] of reconcileRes.factIdByTempKey.entries()) {
      tempKeyToFactId[k] = v;
    }

    const entityRefs = [
      ...new Set([
        ...(input.touched_entity_ids ?? []),
        ...input.entity_ops.map((op) => op.entity_id),
      ]),
    ].map((entity_id) => ({ entity_id, access_type: "write" as const }));

    const verified = verifyAndMergeDiff(db, {
      chapterId,
      diffId: diffRow.id,
      entityOps: input.entity_ops.map(toMemoryEntityOp),
      entityRefs,
      timeCursorDelta: input.time_cursor_delta ?? null,
      approvedEdgeIds: [],
      extraKnowledgeEdges: [],
      skipEdgePromotion: true,
      approvedHooks: input.hook_ops.map(toProposedHookOpInput),
      chapterSummary200: input.summary_200,
    });

    if (typeof input.reviewDurationMs === "number" && Number.isFinite(input.reviewDurationMs) && input.reviewDurationMs >= 0) {
      db.prepare(
        `UPDATE extraction_runs
         SET review_duration_ms = ?
         WHERE id = (
           SELECT id FROM extraction_runs
           WHERE chapter_id = ? AND content_hash = ? AND status = 'succeeded'
           ORDER BY started_at DESC LIMIT 1
         )`,
      ).run(Math.round(input.reviewDurationMs), chapterId, diffRow.source_content_hash);
    }

    return { verified, reconcileRes };
  });

  flushBookLedgerFromDb(novelId, db);
  const arcCompactionHint = findArcCompactionHint(db, Number(chapterRow.seq_order));

  return {
    chapterId,
    diffId: txResult.verified.diffId,
    verifiedAt: txResult.verified.verifiedAt,
    createdFactMap: tempKeyToFactId,
    cascadedChapterIds: txResult.verified.cascadedChapterIds,
    reconcileSummary: {
      kept: txResult.reconcileRes.keptCount,
      updated: txResult.reconcileRes.updatedCount,
      withdrawn: txResult.reconcileRes.withdrawnCount,
      inserted: txResult.reconcileRes.insertedCount,
      manualConflicts: txResult.reconcileRes.manualConflictCount,
    },
    arcCompactionHint,
  };
}

/**
 * 丢弃/驳回当前章节提案：
 * - 绝不修改既有 status='verified' 的 Diff 与认知边；
 * - 按当前 content_hash 恢复 chapters.state（若匹配既有 verified Diff 则回 verified，否则空正文回 drafting，其余回 dirty）。
 */
export function rejectChapterMemoryDiff(
  novelId: string,
  chapterId: string,
): { chapterId: string; state: "verified" | "dirty" | "drafting" } {
  if (!isMemoryNovelExists(novelId)) {
    throw new MemoryApiError(404, "NOVEL_NOT_FOUND", `作品 ${novelId} 不存在`);
  }
  const db = getBookMemoryDb(novelId);
  const row = db
    .prepare("SELECT id, state, content_hash FROM chapters WHERE id = ?")
    .get(chapterId) as { id: string; state: MemoryChapterState; content_hash: string } | undefined;
  if (!row) {
    throw new MemoryApiError(404, "CHAPTER_NOT_FOUND", `章节 ${chapterId} 不存在`);
  }

  const nextState = memoryTx(db, () => {
    const now = new Date().toISOString();
    db.prepare("UPDATE chapter_diffs SET status = 'rejected', reviewed_at = ? WHERE chapter_id = ? AND status = 'proposed'").run(
      now,
      chapterId,
    );
    db.prepare("UPDATE knowledge_edges SET status = 'retracted' WHERE chapter_id = ? AND status = 'proposed'").run(chapterId);

    const verifiedDiff = db
      .prepare("SELECT source_content_hash FROM chapter_diffs WHERE chapter_id = ? AND status = 'verified' ORDER BY diff_version DESC LIMIT 1")
      .get(chapterId) as { source_content_hash: string } | undefined;

    let targetState: "verified" | "dirty" | "drafting";
    let dirtyReason: string | null = null;
    if (verifiedDiff && verifiedDiff.source_content_hash === row.content_hash) {
      targetState = "verified";
    } else if (!verifiedDiff && row.content_hash === hashMemoryText("")) {
      targetState = "drafting";
    } else {
      targetState = "dirty";
      dirtyReason = "self_edited";
    }

    db.prepare("UPDATE chapters SET state = ?, dirty_reason = ?, locked_by_job_id = NULL, updated_at = ? WHERE id = ?").run(
      targetState,
      dirtyReason,
      now,
      chapterId,
    );
    return targetState;
  });

  return { chapterId, state: nextState };
}

/* ============================================================================
 * 快照、伏笔管理与全文检索服务层
 * ============================================================================ */

export function getBookMemorySnapshotView(novelId: string, targetSeq?: number, castEntityIds?: string[]) {
  if (!isMemoryNovelExists(novelId)) {
    throw new MemoryApiError(404, "NOVEL_NOT_FOUND", `作品 ${novelId} 不存在`);
  }
  const db = getBookMemoryDb(novelId);
  const chapters = listMemoryChapters(novelId);
  const maxSeq = chapters.reduce((m, c) => Math.max(m, c.seqOrder), 0);
  const resolvedSeq = targetSeq && targetSeq >= 1 ? targetSeq : maxSeq + 1;

  const worldState = replayWorldState(db, resolvedSeq);
  const hooks = queryRelevantHooks(db, resolvedSeq, castEntityIds ?? []);
  const conflictGate = getUnresolvedConflictGate(db);
  const counts = {
    totalChapters: chapters.length,
    dirtyChapters: chapters.filter((c) => c.state === "dirty").length,
    extractingChapters: chapters.filter((c) => c.state === "extracting").length,
    pendingReviewChapters: chapters.filter((c) => c.state === "pending_review").length,
    verifiedChapters: chapters.filter((c) => c.state === "verified").length,
    openConflicts: conflictGate.unresolvedCount,
  };

  const summaryStmt = db.prepare(
    "SELECT content FROM summaries WHERE level = 'chapter' AND chapter_id = ? AND status = 'verified' ORDER BY updated_at DESC LIMIT 1",
  );

  // 构造 entityHoverMap（供编辑器 Hover 浮卡与划词按角色认知重写直读，0 额外请求）
  const entityMetaRows = db
    .prepare("SELECT id, type, name, aliases_json FROM entities WHERE is_archived = 0 ORDER BY id ASC")
    .all() as Array<{ id: string; type: MemoryEntityRecord["type"]; name: string; aliases_json: string }>;
  const entityHoverMap: Record<string, EntityHoverEntry> = {};
  for (const row of entityMetaRows) {
    const aliases = JSON.parse(row.aliases_json || "[]") as string[];
    const replayed: Record<string, unknown> = worldState.entities[row.id] ?? {};
    const location = typeof replayed.location === "string" && replayed.location.trim() ? replayed.location.trim() : null;
    const condition = typeof replayed.condition === "string" && replayed.condition.trim() ? replayed.condition.trim() : null;
    const rawInv = replayed.inventory;
    const inventory = Array.isArray(rawInv)
      ? rawInv.map((item) => String(item).trim()).filter(Boolean)
      : typeof rawInv === "string" && rawInv.trim()
        ? [rawInv.trim()]
        : [];
    const extra: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(replayed)) {
      if (k !== "location" && k !== "condition" && k !== "inventory" && v !== undefined && v !== null && v !== "") {
        extra[k] = v;
      }
    }
    const entry: EntityHoverEntry = {
      id: row.id,
      type: row.type,
      name: row.name,
      aliases,
      location,
      condition,
      inventory,
      extra,
    };
    if (row.type === "character") {
      const ep = queryCharacterEpistemic(db, row.id, resolvedSeq);
      entry.epistemic = {
        knownFacts: ep.knownFacts.map((f) => ({
          id: f.id,
          summary: f.summary,
          confidence: f.confidence,
          sourceType: f.sourceType,
          seqOrder: f.seqOrder,
        })),
        misinformedFacts: ep.misinformedFacts.map((f) => ({
          id: f.id,
          summary: f.summary,
          sourceType: f.sourceType,
          seqOrder: f.seqOrder,
          evidenceExcerpt: f.evidenceExcerpt ?? null,
        })),
        blindSpots: ep.blindSpots.map((b) => ({
          id: b.id,
          summary: b.summary,
        })),
      };
    }
    entityHoverMap[row.id] = entry;
  }

  return {
    novelId,
    targetSeq: resolvedSeq,
    worldState,
    entityHoverMap,
    hooks,
    conflictGate,
    chapters: chapters.map((c) => {
      const sRow = summaryStmt.get(c.id) as { content: string } | undefined;
      return {
        id: c.id,
        seqOrder: c.seqOrder,
        title: c.title,
        state: c.state,
        dirtyReason: c.dirtyReason,
        summary200: sRow?.content ?? "",
      };
    }),
    counts,
  };
}

export function listBookMemoryHooks(novelId: string, stateFilter?: string): MemoryHookRecord[] {
  if (!isMemoryNovelExists(novelId)) {
    throw new MemoryApiError(404, "NOVEL_NOT_FOUND", `作品 ${novelId} 不存在`);
  }
  const db = getBookMemoryDb(novelId);
  const rows = (stateFilter
    ? db.prepare("SELECT * FROM hooks WHERE state = ? ORDER BY updated_at DESC").all(stateFilter)
    : db.prepare("SELECT * FROM hooks ORDER BY updated_at DESC").all()) as Array<{
    id: string;
    title: string;
    description: string;
    planted_chapter_id: string;
    planted_seq_order: number;
    target_arc: string | null;
    expected_payoff_seq: number | null;
    state: MemoryHookState;
    closed_chapter_id: string | null;
    closed_seq_order: number | null;
    priority: MemoryHookPriority;
    updated_at: string;
  }>;

  const entityStmt = db.prepare("SELECT entity_id FROM hook_entities WHERE hook_id = ?");
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    description: r.description,
    plantedChapterId: r.planted_chapter_id,
    plantedSeqOrder: Number(r.planted_seq_order),
    targetArc: r.target_arc,
    expectedPayoffSeq: r.expected_payoff_seq !== null ? Number(r.expected_payoff_seq) : null,
    state: r.state,
    closedChapterId: r.closed_chapter_id,
    closedSeqOrder: r.closed_seq_order !== null ? Number(r.closed_seq_order) : null,
    priority: r.priority,
    entityIds: (entityStmt.all(r.id) as Array<{ entity_id: string }>).map((e) => e.entity_id),
    updatedAt: r.updated_at,
  }));
}

export function createBookMemoryHook(
  novelId: string,
  input: {
    title: string;
    description: string;
    plantedChapterId: string;
    targetArc?: string | null;
    expectedPayoffSeq?: number | null;
    priority?: MemoryHookPriority;
    entityIds?: string[];
  },
): MemoryHookRecord {
  if (!isMemoryNovelExists(novelId)) {
    throw new MemoryApiError(404, "NOVEL_NOT_FOUND", `作品 ${novelId} 不存在`);
  }
  const db = getBookMemoryDb(novelId);
  const ch = db.prepare("SELECT id, seq_order FROM chapters WHERE id = ?").get(input.plantedChapterId) as
    | { id: string; seq_order: number }
    | undefined;
  if (!ch) {
    throw new MemoryApiError(404, "CHAPTER_NOT_FOUND", `埋设章节 ${input.plantedChapterId} 不存在`);
  }
  return upsertMemoryHook(novelId, {
    title: input.title,
    description: input.description,
    plantedChapterId: input.plantedChapterId,
    plantedSeqOrder: Number(ch.seq_order),
    targetArc: input.targetArc ?? null,
    expectedPayoffSeq: input.expectedPayoffSeq ?? null,
    state: "open",
    priority: input.priority ?? "normal",
    entityIds: input.entityIds ?? [],
  });
}

export function updateBookMemoryHookState(
  novelId: string,
  hookId: string,
  patch: {
    state?: MemoryHookState;
    closedChapterId?: string | null;
    priority?: MemoryHookPriority;
    description?: string;
  },
): MemoryHookRecord {
  if (!isMemoryNovelExists(novelId)) {
    throw new MemoryApiError(404, "NOVEL_NOT_FOUND", `作品 ${novelId} 不存在`);
  }
  const db = getBookMemoryDb(novelId);
  const existing = db.prepare("SELECT * FROM hooks WHERE id = ?").get(hookId) as
    | {
        id: string;
        title: string;
        description: string;
        planted_chapter_id: string;
        planted_seq_order: number;
        target_arc: string | null;
        expected_payoff_seq: number | null;
        state: MemoryHookState;
        closed_chapter_id: string | null;
        closed_seq_order: number | null;
        priority: MemoryHookPriority;
      }
    | undefined;
  if (!existing) {
    throw new MemoryApiError(404, "HOOK_NOT_FOUND", `伏笔 ${hookId} 不存在`);
  }

  let closedSeq: number | null = existing.closed_seq_order;
  if (patch.closedChapterId) {
    const ch = db.prepare("SELECT seq_order FROM chapters WHERE id = ?").get(patch.closedChapterId) as
      | { seq_order: number }
      | undefined;
    closedSeq = ch ? Number(ch.seq_order) : existing.closed_seq_order;
  }

  const linkedEntities = (
    db.prepare("SELECT entity_id FROM hook_entities WHERE hook_id = ?").all(hookId) as Array<{ entity_id: string }>
  ).map((r) => r.entity_id);

  return upsertMemoryHook(novelId, {
    id: existing.id,
    title: existing.title,
    description: patch.description ?? existing.description,
    plantedChapterId: existing.planted_chapter_id,
    plantedSeqOrder: Number(existing.planted_seq_order),
    targetArc: existing.target_arc,
    expectedPayoffSeq: existing.expected_payoff_seq,
    state: patch.state ?? existing.state,
    closedChapterId: patch.closedChapterId !== undefined ? patch.closedChapterId : existing.closed_chapter_id,
    closedSeqOrder: closedSeq,
    priority: patch.priority ?? existing.priority,
    entityIds: linkedEntities,
  });
}

export function searchBookMemory(novelId: string, query: string, limit = 20) {
  if (!isMemoryNovelExists(novelId)) {
    throw new MemoryApiError(404, "NOVEL_NOT_FOUND", `作品 ${novelId} 不存在`);
  }
  const q = query.trim();
  if (!q) return { chapters: [], facts: [], hooks: [] };
  const db = getBookMemoryDb(novelId);
  const chapterHits = searchMemoryChapters(novelId, q, limit);

  const escaped = q.replace(/[\\%_]/g, (m) => `\\${m}`);
  const like = `%${escaped}%`;
  const facts = db
    .prepare("SELECT id, summary, is_secret, origin_chapter_id, origin_seq_order FROM facts WHERE status = 'active' AND summary LIKE ? ESCAPE '\\' LIMIT ?")
    .all(like, limit) as Array<{
    id: string;
    summary: string;
    is_secret: number;
    origin_chapter_id: string;
    origin_seq_order: number;
  }>;
  const hooks = db
    .prepare("SELECT id, title, description, state, priority FROM hooks WHERE title LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\' LIMIT ?")
    .all(like, like, limit) as Array<{
    id: string;
    title: string;
    description: string;
    state: MemoryHookState;
    priority: MemoryHookPriority;
  }>;

  return {
    chapters: chapterHits,
    facts: facts.map((f) => ({
      id: f.id,
      summary: f.summary,
      isSecret: Boolean(f.is_secret),
      originChapterId: f.origin_chapter_id,
      originSeqOrder: Number(f.origin_seq_order),
    })),
    hooks,
  };
}

/* ============================================================================
 * P4-3 冲突队列与二次重提三态对账 API 服务层
 * ============================================================================ */

export function listBookConflictsForApi(
  novelId: string,
  opts?: { resolution?: "open" | "keep_new" | "keep_old" | "manual" | "ignored" | "all"; chapterId?: string; limit?: number },
) {
  if (!isMemoryNovelExists(novelId)) {
    throw new MemoryApiError(404, "NOVEL_NOT_FOUND", `作品 ${novelId} 不存在`);
  }
  const db = getBookMemoryDb(novelId);
  const items = listConflicts(db, opts);
  const gate = getUnresolvedConflictGate(db);
  return { novelId, items, gate };
}

export function scanBookConflictsForApi(novelId: string) {
  if (!isMemoryNovelExists(novelId)) {
    throw new MemoryApiError(404, "NOVEL_NOT_FOUND", `作品 ${novelId} 不存在`);
  }
  const db = getBookMemoryDb(novelId);
  const scan = scanTimelineConflicts(db);
  const items = listConflicts(db, { resolution: "open" });
  const gate = getUnresolvedConflictGate(db);
  flushBookLedgerFromDb(novelId, db);
  return {
    novelId,
    detectedCount: scan.detected.length,
    clearedCount: scan.clearedCount,
    items,
    gate,
  };
}

export function resolveBookConflictForApi(
  novelId: string,
  conflictId: string,
  resolution: "keep_new" | "keep_old" | "manual" | "ignored",
  note?: string | null,
) {
  if (!isMemoryNovelExists(novelId)) {
    throw new MemoryApiError(404, "NOVEL_NOT_FOUND", `作品 ${novelId} 不存在`);
  }
  const db = getBookMemoryDb(novelId);
  const conflict = resolveConflict(db, conflictId, resolution, note ?? null);
  const gate = getUnresolvedConflictGate(db);
  return { novelId, conflict, gate };
}

export function getChapterReconcilePreviewForApi(novelId: string, chapterId: string) {
  if (!isMemoryNovelExists(novelId)) {
    throw new MemoryApiError(404, "NOVEL_NOT_FOUND", `作品 ${novelId} 不存在`);
  }
  const db = getBookMemoryDb(novelId);
  const chapter = db
    .prepare("SELECT id, seq_order FROM chapters WHERE id = ?")
    .get(chapterId) as { id: string; seq_order: number } | undefined;
  if (!chapter) {
    throw new MemoryApiError(404, "CHAPTER_NOT_FOUND", `章节 ${chapterId} 不存在`);
  }

  const diffRow = db
    .prepare("SELECT raw_llm_output_json FROM chapter_diffs WHERE chapter_id = ? AND status = 'proposed' ORDER BY diff_version DESC LIMIT 1")
    .get(chapterId) as { raw_llm_output_json: string | null } | undefined;

  let facts: Array<{ tempKey?: string; summary: string; isSecret: boolean }> = [];
  let edges: Array<{
    characterId: string;
    factRef: string;
    sourceType: MemoryKnowledgeSourceType;
    confidence: MemoryKnowledgeConfidence;
    sourceEntityId?: string | null;
    evidenceExcerpt?: string | null;
  }> = [];

  if (diffRow?.raw_llm_output_json) {
    try {
      const parsed = JSON.parse(diffRow.raw_llm_output_json) as Partial<ExtractionDiffProposal>;
      if (Array.isArray(parsed.new_facts)) {
        facts = parsed.new_facts.map((f) => ({
          tempKey: f.temp_key,
          summary: f.summary,
          isSecret: Boolean(f.is_secret),
        }));
      }
      if (Array.isArray(parsed.knowledge_edges)) {
        edges = parsed.knowledge_edges.map((e) => ({
          characterId: e.character_id,
          factRef: e.fact_ref,
          sourceType: e.source_type as MemoryKnowledgeSourceType,
          confidence: e.confidence as MemoryKnowledgeConfidence,
          sourceEntityId: e.source_entity_id ?? null,
          evidenceExcerpt: e.evidence_excerpt ?? null,
        }));
      }
    } catch {
      /* ignore malformed raw_llm_output_json */
    }
  }

  return computeReextractionPreview(db, chapterId, { facts, edges });
}
