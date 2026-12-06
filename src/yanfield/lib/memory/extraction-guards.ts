/**
 * P4-2 语义防线与后端拓扑写入引擎（R1/R2/R3/R8/R9/R11/R13/R14 + 风险分级）
 *
 * 严格服务端模块（已加入 FORBIDDEN_BROWSER_FILES）：
 * - R1: 批内 local_id 唯一
 * - R2: depends_on DAG 无环检测（Kahn 算法）
 * - R3: 批内引用白名单 {new_entity, new_term, new_fact, event} + depends_on 声明 + 类型一致 + event.produced_diffs 校验
 * - R8: 基于 normalizeMemoryText 的证据子串定位与多处命中消歧（零信任模型偏移）
 * - R9: 章纲未登记专名合规检测（复用 P4-1 entity_aliases + detectUnregisteredTerms）
 * - R11: 后端联级拒绝传递闭包（防前端绕过 UI 提交悬空依赖）
 * - R13: 拓扑排序写入 + 动态 local_id -> UUID 替换
 * - R14: 新埋伏笔独立通道（planted 禁带 hook_id、非 planted 必带既有 hook_id、新埋伏笔不进白名单）
 */
import type { DatabaseSync } from "node:sqlite";
import type { MemoryEvidencePosition, MemoryRiskLevel } from "@/lib/types";
import { detectUnregisteredTerms, syncEntityAliasesFromEntities } from "./aliases";
import { locateEvidenceQuote } from "./normalize";

export type ExtractionBatchItemKind =
  | "new_entity"
  | "new_term"
  | "new_fact"
  | "state_diff"
  | "event"
  | "knowledge_edge"
  | "hook_op";

/** 允许进入批内引用白名单的类型（R3 & R14：明确排除 hook_op） */
const INTRA_BATCH_WHITELIST_KINDS = new Set<ExtractionBatchItemKind>([
  "new_entity",
  "new_term",
  "new_fact",
  "event",
]);

/** R13 同层固定写入次序 */
const TOPO_KIND_ORDER: Record<ExtractionBatchItemKind, number> = {
  new_entity: 0,
  new_term: 1,
  new_fact: 2,
  state_diff: 3,
  event: 4,
  knowledge_edge: 5,
  hook_op: 6,
};

export class ExtractionGuardError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "ExtractionGuardError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface BatchReferenceSpec {
  field: string;
  refId: string;
  expectedKind: "entity" | "fact" | "event" | "state_diff" | "hook";
  expectedEntityType?: string;
}

export interface GuardedBatchItem {
  local_id: string;
  kind: ExtractionBatchItemKind;
  depends_on: string[];
  entity_type?: string;
  confidence?: number;
  risk?: MemoryRiskLevel;
  evidence?: {
    quote: string;
    paragraph_index?: number;
    context_before?: string;
  };
  /** 本条引用的外部或批内 ID 列表（供 R3 统一校验） */
  references?: BatchReferenceSpec[];
  /** 仅 event 类型使用：关联的同批 state_diff local_id 列表 */
  produced_diffs?: string[];
  /** 仅 hook_op 使用 */
  hookOp?: {
    op: "plant" | "trigger" | "close" | "abandon";
    hook_id?: string;
    description?: string;
  };
  /** 仅 new_entity / new_term 使用的名称（供 R9 豁免） */
  declaredName?: string;
  /** 原始 payload 透传 */
  payload?: Record<string, unknown>;
}

export interface GuardWarning {
  code:
    | "R8_QUOTE_NOT_FOUND"
    | "EVIDENCE_AMBIGUOUS"
    | "R3_DANGLING_REFERENCE"
    | "R11_CASCADE_REJECTED"
    | "R14_INVALID_HOOK_OP"
    | "R9_UNREGISTERED_SUMMARY_TERMS";
  localId?: string;
  message: string;
  candidateCount?: number;
  terms?: string[];
}

export interface GuardedBatchItemResult {
  local_id: string;
  kind: ExtractionBatchItemKind;
  accepted: boolean;
  rejectReason?: string;
  risk: MemoryRiskLevel;
  confidence: number;
  evidenceStart?: number;
  evidenceEnd?: number;
  candidateOffsets?: MemoryEvidencePosition[];
  ambiguous?: boolean;
}

export interface ValidateBatchResult {
  items: GuardedBatchItemResult[];
  acceptedIds: string[];
  rejectedIds: string[];
  topologicalOrder: string[];
  warnings: GuardWarning[];
}

/**
 * 风险分级规则：
 * - 所有 knowledge_edge 强制 high；
 * - 角色死亡（alive=false / 死亡状态）、核心归属/阵营/关系突变强制 high；
 * - 其余常规状态变更按 medium / low 分级。
 */
export function classifyItemRisk(
  kind: ExtractionBatchItemKind,
  payload?: Record<string, unknown>,
): MemoryRiskLevel {
  if (kind === "knowledge_edge") return "high";
  if (kind === "state_diff") {
    const field = String(payload?.field ?? "").toLowerCase();
    const newVal = payload?.new_value ?? payload?.new;
    const newStr = typeof newVal === "string" ? newVal : JSON.stringify(newVal ?? "");
    if (field === "alive" && (newVal === false || newStr === "false")) return "high";
    if (/死亡|身亡|阵亡|殒命|已故|dead|deceased/i.test(newStr)) return "high";
    if (["owner", "faction", "allegiance", "relationship", "status", "identity"].includes(field)) {
      return "high";
    }
    if (["location", "inventory", "condition"].includes(field)) return "medium";
    return "low";
  }
  if (kind === "new_fact") {
    return payload?.is_secret === true ? "medium" : "low";
  }
  if (kind === "event" || kind === "hook_op") return "medium";
  return "low";
}

/**
 * R1 + R2: 检查批内 local_id 唯一性、depends_on 存在性与 DAG 无环（Kahn 算法）。
 * 存在重复 ID 或依赖环时直接抛出 422 ExtractionGuardError。
 */
export function assertUniqueIdsAndAcyclicDag(items: readonly GuardedBatchItem[]): string[] {
  const byId = new Map<string, GuardedBatchItem>();
  for (const item of items) {
    if (!item.local_id || !item.local_id.trim()) {
      throw new ExtractionGuardError(422, "EXTRACTION_INVALID_LOCAL_ID", "抽取项缺少有效 local_id");
    }
    if (byId.has(item.local_id)) {
      throw new ExtractionGuardError(
        422,
        "EXTRACTION_DUPLICATE_LOCAL_ID",
        `批内存在重复的 local_id：${item.local_id}`,
        { localId: item.local_id },
      );
    }
    byId.set(item.local_id, item);
  }

  // 构建邻接表与入度（dep -> item）
  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const item of items) {
    inDegree.set(item.local_id, 0);
    dependents.set(item.local_id, []);
  }

  for (const item of items) {
    const uniqueDeps = [...new Set(item.depends_on ?? [])];
    for (const dep of uniqueDeps) {
      if (!byId.has(dep)) {
        throw new ExtractionGuardError(
          422,
          "EXTRACTION_MISSING_DEPENDENCY",
          `条目 ${item.local_id} 的 depends_on 引用了不存在的 local_id：${dep}`,
          { localId: item.local_id, missingDep: dep },
        );
      }
      if (dep === item.local_id) {
        throw new ExtractionGuardError(
          422,
          "EXTRACTION_CYCLE_DETECTED",
          `条目 ${item.local_id} 存在自环依赖`,
          { cycleNodes: [item.local_id] },
        );
      }
      dependents.get(dep)!.push(item.local_id);
      inDegree.set(item.local_id, (inDegree.get(item.local_id) ?? 0) + 1);
    }
  }

  // Kahn 拓扑排序（同层按 TOPO_KIND_ORDER 再按 local_id 字典序固定）
  const cmp = (a: string, b: string) => {
    const ka = TOPO_KIND_ORDER[byId.get(a)!.kind];
    const kb = TOPO_KIND_ORDER[byId.get(b)!.kind];
    if (ka !== kb) return ka - kb;
    return a.localeCompare(b);
  };

  const queue = [...inDegree.entries()]
    .filter(([, deg]) => deg === 0)
    .map(([id]) => id)
    .sort(cmp);
  const order: string[] = [];

  while (queue.length > 0) {
    const cur = queue.shift()!;
    order.push(cur);
    for (const next of dependents.get(cur) ?? []) {
      const nextDeg = (inDegree.get(next) ?? 1) - 1;
      inDegree.set(next, nextDeg);
      if (nextDeg === 0) {
        queue.push(next);
        queue.sort(cmp);
      }
    }
  }

  if (order.length !== items.length) {
    const cycleNodes = [...inDegree.entries()].filter(([, deg]) => deg > 0).map(([id]) => id);
    throw new ExtractionGuardError(
      422,
      "EXTRACTION_CYCLE_DETECTED",
      `抽取依赖图存在环：${cycleNodes.join(" -> ")}`,
      { cycleNodes },
    );
  }

  return order;
}

/**
 * R11: 计算传递依赖拒绝闭包（任意前置项被拒或取消勾选，所有直接/间接依赖它的子项全部 cascade_rejected）。
 */
export function computeCascadeRejected(
  items: readonly Pick<GuardedBatchItem, "local_id" | "depends_on">[],
  initiallyRejectedIds: ReadonlySet<string>,
): Set<string> {
  const rejected = new Set<string>(initiallyRejectedIds);
  let changed = true;
  while (changed) {
    changed = false;
    for (const item of items) {
      if (rejected.has(item.local_id)) continue;
      if ((item.depends_on ?? []).some((dep) => rejected.has(dep))) {
        rejected.add(item.local_id);
        changed = true;
      }
    }
  }
  return rejected;
}

/**
 * R11 确认入账防绕过校验：若调用方提交了已勾选子项但其依赖父项未勾选，抛 422 DANGLING_DEPENDENCY。
 */
export function assertConfirmDependencies(
  acceptedIds: ReadonlySet<string>,
  items: readonly Pick<GuardedBatchItem, "local_id" | "depends_on">[],
): void {
  const conflicts: Array<{ localId: string; missingParent: string }> = [];
  for (const item of items) {
    if (!acceptedIds.has(item.local_id)) continue;
    for (const dep of item.depends_on ?? []) {
      if (!acceptedIds.has(dep)) {
        conflicts.push({ localId: item.local_id, missingParent: dep });
      }
    }
  }
  if (conflicts.length > 0) {
    throw new ExtractionGuardError(
      422,
      "DANGLING_DEPENDENCY",
      `存在依赖未勾选项的子条目：${conflicts.map((c) => `${c.localId} -> ${c.missingParent}`).join(", ")}`,
      { conflicts },
    );
  }
}

/**
 * R9: 检查章纲中是否出现既未登记于 entity_aliases/entities、也未在本批 new_entity/new_term 声明的疑似专名。
 */
export function checkSummaryUnregisteredTerms(
  db: DatabaseSync,
  summaryText: string,
  batchDeclaredNames: readonly string[] = [],
): string[] {
  if (!summaryText.trim()) return [];
  syncEntityAliasesFromEntities(db);
  const aliasRows = db.prepare("SELECT alias_text FROM entity_aliases").all() as Array<{ alias_text: string }>;
  const entityRows = db.prepare("SELECT name FROM entities WHERE is_archived = 0").all() as Array<{ name: string }>;
  const known = new Set<string>([
    ...aliasRows.map((r) => String(r.alias_text)),
    ...entityRows.map((r) => String(r.name)),
    ...batchDeclaredNames.map((n) => n.trim()).filter(Boolean),
  ]);
  // 章纲通常为单段，将其按句号/分号拆分为逻辑段以复用 detectUnregisteredTerms，并检测带「」『』《》的未登记专名
  const sentenceLines = summaryText
    .split(/[。！？；\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const quotedTerms: string[] = [];
  for (const m of summaryText.matchAll(/[「『《“"【]([\u4e00-\u9fa5]{2,4})[」』》”"】]/g)) {
    const term = m[1];
    if (term && !known.has(term) && !quotedTerms.includes(term)) {
      quotedTerms.push(term);
    }
  }
  const multiSentenceTerms = detectUnregisteredTerms(sentenceLines.join("\n"), known);
  return [...new Set([...quotedTerms, ...multiSentenceTerms])].slice(0, 10);
}

/**
 * 完整执行 R1 / R2 / R3 / R8 / R11 / R13 / R14 语义校验并返回拓扑序与逐项定位结果。
 */
export function validateAndFilterExtractionBatch(
  db: DatabaseSync,
  chapterBodyText: string,
  items: readonly GuardedBatchItem[],
): ValidateBatchResult {
  // R1 + R2: 唯一 ID + 无环 DAG 拓扑序（违例直接抛 422）
  const topologicalOrder = assertUniqueIdsAndAcyclicDag(items);
  const byId = new Map(items.map((item) => [item.local_id, item]));

  // 加载库内现有白名单
  const dbEntities = new Map<string, string>(
    (db.prepare("SELECT id, type FROM entities").all() as Array<{ id: string; type: string }>).map((r) => [
      String(r.id),
      String(r.type),
    ]),
  );
  const dbFacts = new Set<string>(
    (db.prepare("SELECT id FROM facts WHERE status = 'active'").all() as Array<{ id: string }>).map((r) =>
      String(r.id),
    ),
  );
  const dbHooks = new Set<string>(
    (db.prepare("SELECT id FROM hooks").all() as Array<{ id: string }>).map((r) => String(r.id)),
  );

  const warnings: GuardWarning[] = [];
  const rejectedMap = new Map<string, string>();
  const evidenceMeta = new Map<
    string,
    { start?: number; end?: number; candidateOffsets?: MemoryEvidencePosition[]; ambiguous?: boolean }
  >();

  for (const localId of topologicalOrder) {
    const item = byId.get(localId)!;
    const depsSet = new Set(item.depends_on ?? []);

    // R8: 证据定位与防幻觉校验
    if (item.evidence?.quote !== undefined) {
      const loc = locateEvidenceQuote(chapterBodyText, item.evidence);
      if (!loc.found) {
        rejectedMap.set(localId, "R8_QUOTE_NOT_FOUND");
        warnings.push({
          code: "R8_QUOTE_NOT_FOUND",
          localId,
          message: `条目 ${localId} 的证据引文在归一化正文中不存在，已拦截防幻觉`,
        });
        continue;
      }
      evidenceMeta.set(localId, {
        start: loc.start,
        end: loc.end,
        candidateOffsets: loc.positions,
        ambiguous: loc.ambiguous,
      });
      if (loc.ambiguous) {
        warnings.push({
          code: "EVIDENCE_AMBIGUOUS",
          localId,
          candidateCount: loc.positions.length,
          message: `条目 ${localId} 的证据引文在正文出现 ${loc.positions.length} 处，已取首处并保留候选位置`,
        });
      }
    }

    // R14: 新埋伏笔独立落库通道校验
    if (item.kind === "hook_op" && item.hookOp) {
      const { op, hook_id, description } = item.hookOp;
      if (op === "plant") {
        if (hook_id) {
          rejectedMap.set(localId, "R14_PLANT_FORBIDS_HOOK_ID");
          warnings.push({
            code: "R14_INVALID_HOOK_OP",
            localId,
            message: `新埋伏笔 ${localId} (plant) 禁止携带既有 hook_id`,
          });
          continue;
        }
        if (!description || !description.trim()) {
          rejectedMap.set(localId, "R14_PLANT_REQUIRES_DESCRIPTION");
          warnings.push({
            code: "R14_INVALID_HOOK_OP",
            localId,
            message: `新埋伏笔 ${localId} (plant) 必须提供非空 description`,
          });
          continue;
        }
      } else {
        if (!hook_id || !dbHooks.has(hook_id)) {
          rejectedMap.set(localId, "R14_HOOK_NOT_FOUND");
          warnings.push({
            code: "R14_INVALID_HOOK_OP",
            localId,
            message: `伏笔操作 ${localId} (${op}) 必须指向已存在的 hook_id`,
          });
          continue;
        }
      }
    }

    // R3: 批内引用白名单 + depends_on 显式声明 + 类型一致性校验
    let r3Failed = false;
    for (const ref of item.references ?? []) {
      const targetInBatch = byId.get(ref.refId);
      if (targetInBatch) {
        // R14 & R3: 仅白名单类型允许批内引用（禁止引用 hook_op 等）
        if (!INTRA_BATCH_WHITELIST_KINDS.has(targetInBatch.kind)) {
          r3Failed = true;
          rejectedMap.set(localId, "dangling_reference");
          warnings.push({
            code: "R3_DANGLING_REFERENCE",
            localId,
            message: `条目 ${localId} 试图引用非白名单批内项 ${ref.refId} (${targetInBatch.kind})`,
          });
          break;
        }
        // 必须在 depends_on 显式声明
        if (!depsSet.has(ref.refId)) {
          r3Failed = true;
          rejectedMap.set(localId, "dangling_reference");
          warnings.push({
            code: "R3_DANGLING_REFERENCE",
            localId,
            message: `条目 ${localId} 引用了批内项 ${ref.refId} 但未在 depends_on 中声明`,
          });
          break;
        }
        // 类型一致性校验
        const kindMatches =
          (ref.expectedKind === "fact" && targetInBatch.kind === "new_fact") ||
          (ref.expectedKind === "entity" && (targetInBatch.kind === "new_entity" || targetInBatch.kind === "new_term")) ||
          (ref.expectedKind === "event" && targetInBatch.kind === "event");
        const entityTypeMatches =
          !ref.expectedEntityType || !targetInBatch.entity_type || ref.expectedEntityType === targetInBatch.entity_type;
        if (!kindMatches || !entityTypeMatches) {
          r3Failed = true;
          rejectedMap.set(localId, "dangling_reference");
          warnings.push({
            code: "R3_DANGLING_REFERENCE",
            localId,
            message: `条目 ${localId} 引用的批内项 ${ref.refId} 类型不匹配`,
          });
          break;
        }
      } else {
        // 检查库内既有记录
        let existsInDb = false;
        if (ref.expectedKind === "entity") {
          const dbType = dbEntities.get(ref.refId);
          existsInDb = Boolean(dbType) && (!ref.expectedEntityType || dbType === ref.expectedEntityType);
        } else if (ref.expectedKind === "fact") {
          existsInDb = dbFacts.has(ref.refId);
        } else if (ref.expectedKind === "hook") {
          existsInDb = dbHooks.has(ref.refId);
        }
        if (!existsInDb) {
          r3Failed = true;
          rejectedMap.set(localId, "dangling_reference");
          warnings.push({
            code: "R3_DANGLING_REFERENCE",
            localId,
            message: `条目 ${localId} 的字段 ${ref.field} 引用了不存在的 ${ref.expectedKind}: ${ref.refId}`,
          });
          break;
        }
      }
    }
    if (r3Failed) continue;

    // R3: event.produced_diffs 必须全部是同批 state_diff 且在 depends_on 中声明
    if (item.kind === "event" && item.produced_diffs?.length) {
      for (const diffLocalId of item.produced_diffs) {
        const diffTarget = byId.get(diffLocalId);
        if (!diffTarget || diffTarget.kind !== "state_diff" || !depsSet.has(diffLocalId)) {
          rejectedMap.set(localId, "dangling_reference");
          warnings.push({
            code: "R3_DANGLING_REFERENCE",
            localId,
            message: `事件 ${localId} 的 produced_diffs 包含非法或未在 depends_on 声明的项：${diffLocalId}`,
          });
          break;
        }
      }
    }
  }

  // R11: 传递依赖联级拒绝闭包
  const cascadeRejected = computeCascadeRejected(items, new Set(rejectedMap.keys()));
  for (const id of cascadeRejected) {
    if (!rejectedMap.has(id)) {
      rejectedMap.set(id, "cascade_rejected");
      warnings.push({
        code: "R11_CASCADE_REJECTED",
        localId: id,
        message: `条目 ${id} 因依赖项被拒绝，已联级拒绝`,
      });
    }
  }

  const results: GuardedBatchItemResult[] = topologicalOrder.map((localId) => {
    const item = byId.get(localId)!;
    const rejectReason = rejectedMap.get(localId);
    const ev = evidenceMeta.get(localId);
    const risk = item.kind === "knowledge_edge" ? "high" : (item.risk ?? classifyItemRisk(item.kind, item.payload));
    const confidence =
      typeof item.confidence === "number" && Number.isFinite(item.confidence)
        ? Math.max(0, Math.min(1, item.confidence))
        : 0.85;
    return {
      local_id: localId,
      kind: item.kind,
      accepted: !rejectReason,
      ...(rejectReason ? { rejectReason } : {}),
      risk,
      confidence,
      ...(ev?.start !== undefined ? { evidenceStart: ev.start, evidenceEnd: ev.end } : {}),
      ...(ev?.candidateOffsets ? { candidateOffsets: ev.candidateOffsets } : {}),
      ...(ev?.ambiguous !== undefined ? { ambiguous: ev.ambiguous } : {}),
    };
  });

  return {
    items: results,
    acceptedIds: results.filter((r) => r.accepted).map((r) => r.local_id),
    rejectedIds: results.filter((r) => !r.accepted).map((r) => r.local_id),
    topologicalOrder,
    warnings,
  };
}
