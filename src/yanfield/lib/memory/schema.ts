/**
 * 记忆引擎状态 Diff 与认知边提议的严格 Zod Schema 校验
 */
import { z } from "zod";
import type {
  MemoryEntityOp,
  MemoryHookPriority,
  MemoryHookState,
  MemoryKnowledgeConfidence,
  MemoryKnowledgeSourceType,
} from "@/lib/types";

export const opPreconditionSchema = z.object({
  entity: z.object({
    id: z.string().trim().min(1),
    field: z.string().trim().min(1),
  }).strict(),
  op: z.enum(["eq", "ne", "in", "not_in", "contains", "not_contains", "exists", "absent"]),
  value: z.unknown().optional(),
}).strict();

export const entityOpSchema = z.object({
  op: z.enum(["set", "merge", "append", "remove", "delete"]),
  entity_id: z.string().trim().min(1),
  field: z.string().trim().min(1),
  old: z.unknown().optional(),
  new: z.unknown().optional(),
  value: z.unknown().optional(),
  evidence: z.string().max(400).optional(),
  requires: z.array(opPreconditionSchema).optional(),
}).strict();

export const diffEntityRefInputSchema = z.object({
  entity_id: z.string().trim().min(1),
  access_type: z.enum(["read", "write", "mentioned"]),
}).strict();

export const proposedKnowledgeEdgeSchema = z.object({
  id: z.string().trim().min(1).optional(),
  character_id: z.string().trim().min(1),
  fact_id: z.string().trim().min(1).optional(),
  fact_code: z.string().trim().min(1).max(64).optional(),
  fact_summary: z.string().trim().min(1).max(160).optional(),
  is_secret: z.boolean().optional().default(true),
  source_type: z.enum(["initial", "witnessed", "heard", "deduced", "document"]),
  confidence: z.enum(["certain", "suspected", "misinformed"]).default("certain"),
  source_entity_id: z.string().trim().min(1).nullable().optional(),
  evidence_excerpt: z.string().max(400).nullable().optional(),
}).strict().refine(
  (item) => Boolean(item.fact_id || item.fact_summary),
  { message: "Each proposed knowledge edge must specify fact_id or fact_summary" },
);

export const proposedHookOpSchema = z.object({
  op: z.enum(["plant", "trigger", "close", "abandon"]),
  hook_id: z.string().trim().min(1).optional(),
  title: z.string().trim().min(1).max(120).optional(),
  description: z.string().trim().min(1).max(500).optional(),
  target_arc: z.string().trim().max(120).nullable().optional(),
  expected_payoff_seq: z.number().int().min(1).nullable().optional(),
  priority: z.enum(["low", "normal", "high"]).optional(),
  entity_ids: z.array(z.string().trim().min(1)).optional().default([]),
}).strict().refine(
  (item) => (item.op === "plant" ? Boolean(item.title && item.description) : Boolean(item.hook_id)),
  { message: "Hook plant requires title/description; trigger/close/abandon requires hook_id" },
);

export const chapterDiffProposalSchema = z.object({
  time_cursor_delta: z.string().trim().max(120).nullable().optional(),
  entity_ops: z.array(entityOpSchema).default([]),
  entity_refs: z.array(diffEntityRefInputSchema).optional().default([]),
  knowledge_edges: z.array(proposedKnowledgeEdgeSchema).optional().default([]),
  hooks: z.array(proposedHookOpSchema).optional().default([]),
  chapter_summary_200: z.string().trim().max(400).optional().default(""),
}).strict();

export type ChapterDiffProposal = z.infer<typeof chapterDiffProposalSchema>;
export type ProposedKnowledgeEdgeInput = {
  id?: string;
  character_id: string;
  fact_id?: string;
  fact_code?: string;
  fact_summary?: string;
  is_secret?: boolean;
  source_type: MemoryKnowledgeSourceType;
  confidence?: MemoryKnowledgeConfidence;
  source_entity_id?: string | null;
  evidence_excerpt?: string | null;
};

export type ProposedHookOpInput = {
  op: "plant" | "trigger" | "close" | "abandon";
  hook_id?: string;
  title?: string;
  description?: string;
  target_arc?: string | null;
  expected_payoff_seq?: number | null;
  priority?: MemoryHookPriority;
  entity_ids?: string[];
};

export function hookStateForOp(op: ProposedHookOpInput["op"]): MemoryHookState {
  switch (op) {
    case "plant": return "open";
    case "trigger": return "triggered";
    case "close": return "closed";
    case "abandon": return "abandoned";
  }
}

export function parseChapterDiffProposal(input: unknown): ChapterDiffProposal {
  const parsed = chapterDiffProposalSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const loc = issue?.path?.length ? issue.path.join(".") : "root";
    throw new Error(`Invalid chapter diff proposal at ${loc}: ${issue?.message ?? "validation failed"}`);
  }
  return parsed.data;
}

export function parseEntityOpsJson(raw: string): MemoryEntityOp[] {
  const json = JSON.parse(raw) as unknown;
  const parsed = z.array(entityOpSchema).safeParse(json);
  if (!parsed.success) {
    throw new Error(`Corrupt entity_ops_json: ${parsed.error.issues[0]?.message ?? "invalid array"}`);
  }
  return parsed.data;
}

/* ============================================================================
 * P1-2 后台异步抽取专用 Zod v4 严格契约（兼容既有 P0-1 入账协议）
 * ============================================================================ */

export const NEW_FACT_REF_RE = /^NEW_FACT_[1-9]\d*$/;

export const evidenceAnchorSchema = z.object({
  quote: z.string().trim().min(1).max(300),
  paragraph_index: z.number().int().min(0).optional(),
  context_before: z.string().max(120).optional(),
  evidenceStart: z.number().int().min(0).optional(),
  evidenceEnd: z.number().int().min(0).optional(),
  candidateOffsets: z
    .array(z.object({ start: z.number().int().min(0), end: z.number().int().min(0), paragraphIndex: z.number().int().min(0) }))
    .optional(),
  ambiguous: z.boolean().optional(),
});

export const riskLevelSchema = z.enum(["high", "medium", "low"]);

export const proposedNewFactSchema = z.object({
  local_id: z.string().min(1).optional(),
  depends_on: z.array(z.string().min(1)).optional(),
  confidence_score: z.number().min(0).max(1).optional(),
  risk: riskLevelSchema.optional(),
  evidence_anchor: evidenceAnchorSchema.optional(),
  temp_key: z.string().regex(NEW_FACT_REF_RE),
  summary: z.string().trim().min(4).max(120),
  is_secret: z.boolean(),
});

export const extractionEntityOpSchema = z.object({
  local_id: z.string().min(1).optional(),
  depends_on: z.array(z.string().min(1)).optional(),
  confidence_score: z.number().min(0).max(1).optional(),
  risk: riskLevelSchema.optional(),
  evidence_anchor: evidenceAnchorSchema.optional(),
  requires: z.array(opPreconditionSchema).optional(),
  op: z.enum(["set", "unset", "add_item", "remove_item"]),
  entity_id: z.string().min(1),
  field: z.string().trim().min(1).max(64),
  old_value: z.unknown().optional(),
  new_value: z.unknown().optional(),
  evidence: z.string().trim().min(1).max(200),
});

export const extractionKnowledgeEdgeSchema = z.object({
  local_id: z.string().min(1).optional(),
  depends_on: z.array(z.string().min(1)).optional(),
  confidence_score: z.number().min(0).max(1).optional(),
  risk: riskLevelSchema.optional(),
  evidence_anchor: evidenceAnchorSchema.optional(),
  character_id: z.string().min(1),
  fact_ref: z.string().min(1),
  source_type: z.enum(["initial", "witnessed", "heard", "deduced", "document"]),
  confidence: z.enum(["certain", "suspected", "misinformed"]),
  source_entity_id: z.string().min(1).nullable().optional(),
  evidence_excerpt: z.string().trim().min(1).max(200),
});

export const extractionHookOpSchema = z.discriminatedUnion("op", [
  z.object({
    local_id: z.string().min(1).optional(),
    depends_on: z.array(z.string().min(1)).optional(),
    confidence_score: z.number().min(0).max(1).optional(),
    risk: riskLevelSchema.optional(),
    evidence_anchor: evidenceAnchorSchema.optional(),
    op: z.literal("plant"),
    title: z.string().trim().min(1).max(120),
    description: z.string().trim().min(2).max(200),
    expected_payoff_seq: z.number().int().positive().nullable().optional(),
    priority: z.enum(["low", "normal", "high"]).optional().default("normal"),
    entity_ids: z.array(z.string().min(1)).default([]),
  }),
  z.object({
    local_id: z.string().min(1).optional(),
    depends_on: z.array(z.string().min(1)).optional(),
    confidence_score: z.number().min(0).max(1).optional(),
    risk: riskLevelSchema.optional(),
    evidence_anchor: evidenceAnchorSchema.optional(),
    op: z.literal("trigger"),
    hook_id: z.string().min(1),
    evidence: z.string().trim().min(1).max(200),
  }),
  z.object({
    local_id: z.string().min(1).optional(),
    depends_on: z.array(z.string().min(1)).optional(),
    confidence_score: z.number().min(0).max(1).optional(),
    risk: riskLevelSchema.optional(),
    evidence_anchor: evidenceAnchorSchema.optional(),
    op: z.literal("close"),
    hook_id: z.string().min(1),
    evidence: z.string().trim().min(1).max(200),
  }),
  z.object({
    local_id: z.string().min(1).optional(),
    depends_on: z.array(z.string().min(1)).optional(),
    confidence_score: z.number().min(0).max(1).optional(),
    risk: riskLevelSchema.optional(),
    evidence_anchor: evidenceAnchorSchema.optional(),
    op: z.literal("abandon"),
    hook_id: z.string().min(1),
    evidence: z.string().trim().min(1).max(200),
  }),
]);

export const extractionDiffProposalSchema = z.object({
  time_cursor_delta: z.string().trim().max(80).nullable().optional().default(null),
  touched_entity_ids: z.array(z.string().min(1)).default([]),
  entity_ops: z.array(extractionEntityOpSchema).default([]),
  new_facts: z.array(proposedNewFactSchema).default([]),
  knowledge_edges: z.array(extractionKnowledgeEdgeSchema).default([]),
  hook_ops: z.array(extractionHookOpSchema).default([]),
  proposed_summary_200: z.string().trim().min(20).max(280),
});

export type ProposedNewFact = z.infer<typeof proposedNewFactSchema>;
export type ExtractionEntityOp = z.infer<typeof extractionEntityOpSchema>;
export type ExtractionKnowledgeEdge = z.infer<typeof extractionKnowledgeEdgeSchema>;
export type ExtractionHookOp = z.infer<typeof extractionHookOpSchema>;
export type ExtractionDiffProposal = z.infer<typeof extractionDiffProposalSchema>;

export function parseExtractionDiffProposal(input: unknown): ExtractionDiffProposal {
  const parsed = extractionDiffProposalSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const loc = issue?.path?.length ? issue.path.join(".") : "root";
    throw new Error(`Invalid extraction diff proposal at ${loc}: ${issue?.message ?? "validation failed"}`);
  }
  return parsed.data;
}

/** 将 P1-2 抽取 op 映射为 P0-1 状态机入账使用的 MemoryEntityOp。 */
export function toMemoryEntityOp(op: ExtractionEntityOp): MemoryEntityOp {
  const requires = op.requires && op.requires.length > 0 ? op.requires : undefined;
  switch (op.op) {
    case "set":
      return {
        op: "set",
        entity_id: op.entity_id,
        field: op.field,
        old: op.old_value,
        new: op.new_value,
        evidence: op.evidence,
        ...(requires ? { requires } : {}),
      };
    case "unset":
      return {
        op: "delete",
        entity_id: op.entity_id,
        field: op.field,
        old: op.old_value,
        evidence: op.evidence,
        ...(requires ? { requires } : {}),
      };
    case "add_item":
      return {
        op: "append",
        entity_id: op.entity_id,
        field: op.field,
        value: op.new_value ?? op.old_value,
        evidence: op.evidence,
        ...(requires ? { requires } : {}),
      };
    case "remove_item":
      return {
        op: "remove",
        entity_id: op.entity_id,
        field: op.field,
        value: op.old_value ?? op.new_value,
        evidence: op.evidence,
        ...(requires ? { requires } : {}),
      };
  }
}

/** 将 P1-2 抽取 hook_op 映射为 P0-1 状态机入账使用的 ProposedHookOpInput。 */
export function toProposedHookOpInput(hookOp: ExtractionHookOp): ProposedHookOpInput {
  if (hookOp.op === "plant") {
    return {
      op: "plant",
      title: hookOp.title,
      description: hookOp.description,
      expected_payoff_seq: hookOp.expected_payoff_seq ?? null,
      priority: hookOp.priority,
      entity_ids: hookOp.entity_ids,
    };
  }
  return {
    op: hookOp.op,
    hook_id: hookOp.hook_id,
    description: hookOp.evidence,
  };
}

/* ============================================================================
 * P3-1 每 10 章 Arc 单元归档汇总 Zod v4 契约
 * ============================================================================ */

export const arcSummaryProposalSchema = z.object({
  arc_title: z.string().trim().min(2).max(32),
  summary_text: z.string().trim().min(120).max(900),
  key_turning_points: z.array(z.string().trim().min(4).max(120)).min(2).max(6),
  carry_over_hooks: z.array(z.string().trim().min(2).max(120)).max(10).default([]),
});

export type ArcSummaryProposal = z.infer<typeof arcSummaryProposalSchema>;

export function parseArcSummaryProposal(input: unknown): ArcSummaryProposal {
  const parsed = arcSummaryProposalSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const loc = issue?.path?.length ? issue.path.join(".") : "root";
    throw new Error(`Invalid arc summary proposal at ${loc}: ${issue?.message ?? "validation failed"}`);
  }
  return parsed.data;
}

/**
 * 将作者确认的 Arc 提案格式化为紧凑确定性纯文本，供 L3 `l3:arcs` 直接装配。
 */
export function formatArcSummaryContent(
  startSeq: number,
  endSeq: number,
  proposal: ArcSummaryProposal,
): string {
  const lines = [
    `【第 ${startSeq}–${endSeq} 章｜${proposal.arc_title}】`,
    proposal.summary_text.trim(),
    `关键节点：${proposal.key_turning_points.map((p) => p.trim()).join("；")}`,
  ];
  if (proposal.carry_over_hooks.length > 0) {
    lines.push(`未收伏笔：${proposal.carry_over_hooks.map((h) => h.trim()).join("；")}`);
  }
  return lines.join("\n");
}
