/**
 * L1–L4 确定性上下文装配器、双封顶预算裁剪与三态认知隔离 System Prompt 渲染器（P1-1）
 * 严格遵循 L2（物理账本+认知边界，removable:false）→ L4（活跃伏笔）→ L3（滑动窗口）→ L1（静态设定卡）优先级。
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import type {
  AssembledMemoryContext,
  CharacterEpistemicView,
  MemoryContextCapsule,
  MemoryContextOverflowWarning,
  MemoryContextWarning,
  MemoryDroppedContextItem,
  MemoryEntityType,
  MemoryKnowledgeConfidence,
  MemoryKnowledgeSourceType,
  MemorySpilloverBudget,
  MemorySummaryRecord,
  MemoryZoneAssembly,
  MemoryZoneId,
  RelevantHookItem,
} from "@/lib/types";
import { estimateTokens } from "@/lib/ui/cn";
import { matchAliasesInText } from "./aliases";
import { bookMemoryDir, getBookMemoryDb } from "./db";
import { resolveWithinRoot } from "./fs-safe";
import { parseBibleMarkdown } from "./markdown";
import { queryCharacterEpistemic, queryRelevantHooks, replayWorldState } from "./replay";

export const DEFAULT_MEMORY_CONTEXT_WINDOW = 32_000;
export const MEMORY_HARD_CAP_MAX = 24_000;
export const MEMORY_HARD_CAP_CONFIGURABLE_MAX = 32_000;
export const LOCAL_REWRITE_HARD_CAP_MAX = 12_000;

export interface MemoryBudgetOptions {
  maxOutputTokens?: number;
  budgetRatioCap?: number;
  budgetAbsCap?: number;
}

export interface MemoryBudgetCalculation {
  contextWindow: number;
  maxOutputTokens: number;
  h1: number;
  h2: number;
  rawWindow20Percent: number;
  budgetRatioCap: number;
  budgetAbsCap: number;
  hardCapTokens: number;
}

/**
 * P4-1 双封顶预算公式（向后兼容 P1-1 默认值 ratio=0.20, absCap=24000，支持配置上限至 32000）：
 * h1 = Math.max(0, Math.floor(W - O - W * 0.05))
 * h2 = Math.min(Math.floor(W * budgetRatioCap), budgetAbsCap)
 * hardCapTokens = Math.min(h1, h2)
 */
export function computeMemoryBudget(
  contextWindow?: number,
  options?: MemoryBudgetOptions,
): MemoryBudgetCalculation {
  const safeWindow =
    typeof contextWindow === "number" && Number.isFinite(contextWindow) && contextWindow > 0
      ? Math.floor(contextWindow)
      : DEFAULT_MEMORY_CONTEXT_WINDOW;
  const maxOutputTokens =
    typeof options?.maxOutputTokens === "number" && Number.isFinite(options.maxOutputTokens) && options.maxOutputTokens >= 0
      ? Math.floor(options.maxOutputTokens)
      : Math.min(4_000, Math.floor(safeWindow * 0.15));
  const budgetRatioCap =
    typeof options?.budgetRatioCap === "number" && Number.isFinite(options.budgetRatioCap) && options.budgetRatioCap > 0 && options.budgetRatioCap <= 1
      ? options.budgetRatioCap
      : 0.2;
  const budgetAbsCap =
    typeof options?.budgetAbsCap === "number" && Number.isFinite(options.budgetAbsCap) && options.budgetAbsCap > 0
      ? Math.min(MEMORY_HARD_CAP_CONFIGURABLE_MAX, Math.floor(options.budgetAbsCap))
      : MEMORY_HARD_CAP_MAX;

  const h1 = Math.max(0, Math.floor(safeWindow - maxOutputTokens - safeWindow * 0.05));
  const rawWindow20Percent = Math.floor(safeWindow * 0.2);
  const h2 = Math.min(Math.floor(safeWindow * budgetRatioCap), budgetAbsCap);
  const hardCapTokens = Math.min(h1, h2);
  return {
    contextWindow: safeWindow,
    maxOutputTokens,
    h1,
    h2,
    rawWindow20Percent,
    budgetRatioCap,
    budgetAbsCap,
    hardCapTokens,
  };
}

export interface StaticZoneASpec {
  writingRules?: string;
  styleGuide?: string;
  worldConstitution?: string;
  outputFormat?: string;
  forbiddenWords?: readonly string[];
}

function canonicalStableJson(value: unknown): string {
  return JSON.stringify(value, (_key, item) => {
    if (item && typeof item === "object" && !Array.isArray(item)) {
      const obj = item as Record<string, unknown>;
      return Object.fromEntries(Object.keys(obj).sort().map((k) => [k, obj[k]]));
    }
    return item;
  });
}

/**
 * Zone A 静态前缀序列化器（cacheable: true）：
 * 严格字节级稳定——严禁包含时间戳、章节号、请求 ID、随机数或动态计数。
 */
export function serializeStaticZoneA(spec?: StaticZoneASpec): string {
  const normalized = {
    forbiddenWords: [...new Set((spec?.forbiddenWords ?? []).map((w) => w.trim()).filter(Boolean))].sort(),
    outputFormat: (spec?.outputFormat ?? "严格遵守角色认知隔离与客观物理账本，不编造冲突事实，正文仅输出叙事文本。").trim(),
    styleGuide: (spec?.styleGuide ?? "").trim(),
    worldConstitution: (spec?.worldConstitution ?? "").trim(),
    writingRules: (spec?.writingRules ?? "保持人物动作、空间位置、物品归属与时间线连续；绝不让角色流露其认知盲区。").trim(),
  };
  return `[ZONE_A_STATIC_RULES]\n${canonicalStableJson(normalized)}`;
}

/**
 * 计算 Zone A 哈希并维护 schema_meta.static_zone_version（仅在 Zone A 内容发生变化时递增 1）。
 */
export function resolveStaticZoneVersion(db: DatabaseSync, zoneAContent: string): number {
  const contentHash = createHash("sha256").update(zoneAContent, "utf8").digest("hex");
  const verRow = db.prepare("SELECT value FROM schema_meta WHERE key = 'static_zone_version'").get() as
    | { value: string }
    | undefined;
  const hashRow = db.prepare("SELECT value FROM schema_meta WHERE key = 'static_zone_hash'").get() as
    | { value: string }
    | undefined;

  let version = verRow ? Math.max(1, Number.parseInt(verRow.value, 10) || 1) : 1;
  const now = new Date().toISOString();

  if (!hashRow) {
    db.prepare(`
      INSERT INTO schema_meta (key, value, updated_at)
      VALUES ('static_zone_version', ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `).run(String(version), now);
    db.prepare(`
      INSERT INTO schema_meta (key, value, updated_at)
      VALUES ('static_zone_hash', ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `).run(contentHash, now);
    return version;
  }

  if (hashRow.value !== contentHash) {
    version += 1;
    db.prepare(`
      INSERT INTO schema_meta (key, value, updated_at)
      VALUES ('static_zone_version', ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `).run(String(version), now);
    db.prepare(`
      INSERT INTO schema_meta (key, value, updated_at)
      VALUES ('static_zone_hash', ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `).run(contentHash, now);
  }

  return version;
}

export interface ZoneElasticItem {
  id: string;
  zone: "B" | "C" | "D";
  priority: number;
  tokens: number;
  content: string;
}

export interface FourZoneSpilloverInput {
  budgetCalc: MemoryBudgetCalculation;
  zoneATokens: number;
  fixedTokens: number;
  reserveTokens: number;
  itemsB: readonly ZoneElasticItem[];
  itemsC: readonly ZoneElasticItem[];
  itemsD: readonly ZoneElasticItem[];
}

export interface FourZoneSpilloverResult {
  budget: MemorySpilloverBudget;
  keptB: ZoneElasticItem[];
  keptC: ZoneElasticItem[];
  keptD: ZoneElasticItem[];
  dropped: MemoryDroppedContextItem[];
  warnings: MemoryContextWarning[];
}

/**
 * P4-1 四区双封顶 + Spillover 溢出池确定性分配算法（纯条目边界裁剪，绝不在句中截断）
 */
export function allocateFourZoneSpillover(input: FourZoneSpilloverInput): FourZoneSpilloverResult {
  const { budgetCalc, zoneATokens, fixedTokens, reserveTokens } = input;
  const hardCapTokens = budgetCalc.hardCapTokens;
  const fixedTotal = zoneATokens + fixedTokens + reserveTokens;
  const poolAfterReserve = Math.max(0, hardCapTokens - fixedTotal);

  const bMin = Math.floor(poolAfterReserve * 0.25);
  const cMin = Math.floor(poolAfterReserve * 0.45);
  const dMin = poolAfterReserve - bMin - cMin;

  const keptB: ZoneElasticItem[] = [];
  const keptC: ZoneElasticItem[] = [];
  const keptD: ZoneElasticItem[] = [];
  const dropped: MemoryDroppedContextItem[] = [];
  const droppedByZone: Record<"B" | "C" | "D", number> = { B: 0, C: 0, D: 0 };

  let bUsed = 0;
  input.itemsB.forEach((item, idx) => {
    if (bUsed + item.tokens <= bMin) {
      bUsed += item.tokens;
      keptB.push(item);
    } else {
      droppedByZone.B += 1;
      dropped.push({
        itemId: item.id,
        zone: "B",
        priority: item.priority,
        tokens: item.tokens,
        reason: "zone_b_quota_exceeded",
        rankInZone: idx + 1,
      });
    }
  });

  let dUsed = 0;
  input.itemsD.forEach((item, idx) => {
    if (dUsed + item.tokens <= dMin) {
      dUsed += item.tokens;
      keptD.push(item);
    } else {
      droppedByZone.D += 1;
      dropped.push({
        itemId: item.id,
        zone: "D",
        priority: item.priority,
        tokens: item.tokens,
        reason: "zone_d_quota_exceeded",
        rankInZone: idx + 1,
      });
    }
  });

  const spilloverFromB = bMin - bUsed;
  const spilloverFromD = dMin - dUsed;
  const spilloverTotal = spilloverFromB + spilloverFromD;
  const cCap = cMin + spilloverTotal;

  let cUsed = 0;
  input.itemsC.forEach((item, idx) => {
    if (cUsed + item.tokens <= cCap) {
      cUsed += item.tokens;
      keptC.push(item);
    } else {
      droppedByZone.C += 1;
      dropped.push({
        itemId: item.id,
        zone: "C",
        priority: item.priority,
        tokens: item.tokens,
        reason: "zone_c_quota_exceeded",
        rankInZone: idx + 1,
      });
    }
  });

  const totalUsed = fixedTotal + bUsed + cUsed + dUsed;
  const headroomUnused = Math.max(0, hardCapTokens - totalUsed);

  const warnings: MemoryContextWarning[] = [];
  for (const z of ["B", "C", "D"] as const) {
    if (droppedByZone[z] > 0) {
      warnings.push({ code: "ZONE_QUOTA_TRUNCATED", zone: z, droppedCount: droppedByZone[z] });
    }
  }

  return {
    budget: {
      contextWindow: budgetCalc.contextWindow,
      maxOutputTokens: budgetCalc.maxOutputTokens,
      h1: budgetCalc.h1,
      h2: budgetCalc.h2,
      hardCapTokens,
      budgetRatioCap: budgetCalc.budgetRatioCap,
      budgetAbsCap: budgetCalc.budgetAbsCap,
      zoneATokens,
      fixedTokens,
      reserveTokens,
      poolAfterReserve,
      bMin,
      cMin,
      dMin,
      bUsed,
      cUsed,
      dUsed,
      spilloverFromB,
      spilloverFromD,
      spilloverTotal,
      cCap,
      totalUsed,
      headroomUnused,
    },
    keptB,
    keptC,
    keptD,
    dropped,
    warnings,
  };
}

const CONFIDENCE_LABEL: Record<MemoryKnowledgeConfidence, string> = {
  certain: "确知",
  suspected: "怀疑/存疑",
  misinformed: "被误导",
};

const SOURCE_TYPE_LABEL: Record<MemoryKnowledgeSourceType, string> = {
  initial: "初始已知",
  witnessed: "亲历",
  heard: "听闻",
  deduced: "推理",
  document: "文书/物证",
};

const L1_TYPE_PRIORITY: Record<MemoryEntityType, number> = {
  character: 0,
  location: 1,
  item: 1,
  faction: 2,
  concept: 2,
};

interface EntityRow {
  id: string;
  type: MemoryEntityType;
  name: string;
  aliases_json: string;
  l1_doc_path: string | null;
  base_state_json: string;
  is_archived: number;
}

interface ParsedEntity {
  id: string;
  type: MemoryEntityType;
  name: string;
  aliases: string[];
  l1DocPath: string | null;
  baseState: Record<string, unknown>;
}

export interface UnitSummaryContextResult {
  verifiedArcs: MemorySummaryRecord[];
  staleArcRanges: Array<{ startSeq: number; endSeq: number }>;
}

/**
 * 读取覆盖 1 .. targetSeq - 4 的 10 章单元归档（level='arc'）摘要（由近到远排序）。
 * 若某 10 章单元尚无 status='verified' 的 arc 摘要，记入 staleArcRanges，严禁回退塞入旧正文。
 */
export function getUnitSummariesForContext(
  db: DatabaseSync,
  targetSeq: number,
): UnitSummaryContextResult {
  const maxArcEnd = targetSeq - 4;
  if (maxArcEnd < 10) {
    return { verifiedArcs: [], staleArcRanges: [] };
  }

  const rows = db
    .prepare(`
      SELECT id, level, start_seq, end_seq, chapter_id, content, token_estimate, status, updated_at
      FROM summaries
      WHERE level = 'arc'
        AND status = 'verified'
        AND end_seq <= ?
      ORDER BY end_seq DESC, start_seq DESC
    `)
    .all(maxArcEnd) as Array<Record<string, unknown>>;

  const verifiedArcs: MemorySummaryRecord[] = rows.map((row) => ({
    id: String(row.id),
    level: "arc",
    startSeq: Number(row.start_seq),
    endSeq: Number(row.end_seq),
    chapterId: row.chapter_id == null ? null : String(row.chapter_id),
    content: String(row.content),
    tokenEstimate: Number(row.token_estimate),
    status: "verified",
    updatedAt: String(row.updated_at),
  }));

  const staleArcRanges: Array<{ startSeq: number; endSeq: number }> = [];
  for (let startSeq = 1; startSeq + 9 <= maxArcEnd; startSeq += 10) {
    const endSeq = startSeq + 9;
    const covered = verifiedArcs.some((arc) => arc.startSeq <= startSeq && arc.endSeq >= endSeq);
    if (!covered) {
      staleArcRanges.push({ startSeq, endSeq });
    }
  }

  return { verifiedArcs, staleArcRanges };
}

function stringifyFieldValue(value: unknown, fallback = "未知"): string {
  if (value === undefined || value === null || value === "") return fallback;
  if (Array.isArray(value)) {
    const items = value.map((item) => (typeof item === "string" ? item : JSON.stringify(item))).filter(Boolean);
    return items.length ? items.join("、") : fallback;
  }
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function formatPhysicalStateLine(entity: ParsedEntity, state: Record<string, unknown>): string {
  const location = stringifyFieldValue(state.location, "未登记");
  const conditionParts = [state.condition, state.injury, state.hp !== undefined ? `体力/生命:${state.hp}` : undefined, state.status]
    .filter((v) => v !== undefined && v !== null && v !== "");
  const condition = conditionParts.length ? conditionParts.map((v) => stringifyFieldValue(v, "")).join("；") : "正常";
  const inventory = stringifyFieldValue(state.inventory ?? state.items, "无");
  const reserved = new Set(["location", "condition", "injury", "hp", "status", "inventory", "items"]);
  const extraEntries = Object.entries(state)
    .filter(([k, v]) => !reserved.has(k) && v !== undefined && v !== null && v !== "")
    .map(([k, v]) => `${k}=${stringifyFieldValue(v, "")}`);
  const extra = extraEntries.length ? extraEntries.join("；") : "无";
  return `- 【${entity.name}】位置：${location}｜体况/伤势：${condition}｜随身关键物品：${inventory}｜其他状态：${extra}`;
}

function renderWorldLedgerSection(
  timeCursor: string | null,
  entities: ParsedEntity[],
  snapshotEntities: Record<string, Record<string, unknown>>,
): string {
  const lines = [
    "## 一、客观物理账本（不可违背的现实基准）",
    `- 当前书内时间：${timeCursor || "（沿用上一章末尾时间）"}`,
  ];
  for (const entity of entities) {
    lines.push(formatPhysicalStateLine(entity, snapshotEntities[entity.id] ?? entity.baseState ?? {}));
  }
  return lines.join("\n");
}

function renderEpistemicSection(
  castEntities: ParsedEntity[],
  epistemicById: Map<string, CharacterEpistemicView>,
): string {
  const lines = [
    "## 二、出场角色认知边界（严禁全知视角泄密）",
    "你必须严格区分“作者/读者知道的真相”与“单个角色此刻的视角认知”。对以下每位出场角色，必须同时遵守三条铁律：",
    "1. 角色只能基于【已知事实】和【当下场景新发生的信息】做判断、对话与心理活动；",
    "2. 对【被误导认知（misinformed）】，角色在主观上**相信该错误/片面信息**，在未获得当场实证推翻前，严禁让其无故看穿真相或流露出“其实知道真相”的语气；",
    "3. 对【绝对认知盲区（Blind Spots）】，严禁角色以任何形式提及、暗示、巧合猜中或在内心独白中触及该隐秘真相。",
  ];

  for (const character of castEntities) {
    const view = epistemicById.get(character.id);
    const knownFacts = view?.knownFacts ?? [];
    const misinformedFacts = view?.misinformedFacts ?? [];
    const blindSpots = view?.blindSpots ?? [];

    lines.push("", `### 角色：${character.name}`, "- 【已知事实（可正常调用）】");
    if (knownFacts.length > 0) {
      for (const fact of knownFacts) {
        const confidenceLabel = CONFIDENCE_LABEL[fact.confidence] ?? fact.confidence;
        const sourceTypeLabel = SOURCE_TYPE_LABEL[fact.sourceType] ?? fact.sourceType;
        lines.push(`  - [${confidenceLabel}｜来源：${sourceTypeLabel}｜第${fact.seqOrder}章] ${fact.summary}`);
      }
    } else {
      lines.push("  - （暂无特殊已登记前置情报）");
    }

    lines.push("", "- 【被误导认知 / 错误信念（角色信以为真，但实为假象或误判；切勿让其看穿）】");
    if (misinformedFacts.length > 0) {
      for (const fact of misinformedFacts) {
        const sourceTypeLabel = SOURCE_TYPE_LABEL[fact.sourceType] ?? fact.sourceType;
        const evidenceOrBelief = fact.evidenceExcerpt?.trim() || "（已登记为误信/假象，切勿让角色看穿）";
        lines.push(
          `  - [被误导｜来源：${sourceTypeLabel}｜第${fact.seqOrder}章] 角色误信：${evidenceOrBelief}（关联客观真相 ID=${fact.id}，该角色**不知晓**真实情况）`,
        );
      }
    } else {
      lines.push("  - （无）");
    }

    lines.push("", "- 【绝对认知盲区（严禁提及、暗示或凭空推理）】");
    if (blindSpots.length > 0) {
      for (const spot of blindSpots) {
        lines.push(`  - [严禁知晓｜ID=${spot.id}] ${spot.summary}`);
      }
    } else {
      lines.push("  - （无）");
    }
  }

  return lines.join("\n");
}

function renderSystemConstraintBlock(
  targetSeq: number,
  worldSection: string,
  epistemicSection: string,
): string {
  return [
    `<MEMORY_HARD_CONSTRAINTS target_chapter_seq="${targetSeq}">`,
    `你正在续写长篇小说的第 ${targetSeq} 章。以下内容是经过作者核验的确定性世界状态与叙事边界，具有最高优先级，严禁违背或自行编造冲突设定。`,
    "",
    worldSection,
    "",
    epistemicSection,
    "</MEMORY_HARD_CONSTRAINTS>",
  ].join("\n");
}

/**
 * 按自然段边界截取文本末尾，目标约 targetChars 字，极端紧预算下最低保底 minChars 字。
 */
export function sliceNaturalParagraphTail(
  bodyText: string,
  targetChars = 1000,
  minChars = 400,
): string {
  const clean = bodyText.replace(/\r\n/g, "\n").trim();
  if (!clean) return "";
  if (clean.length <= targetChars) return clean;

  const paragraphs = clean
    .split(/\n{2,}|\n/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);

  const selected: string[] = [];
  let charTotal = 0;
  for (let i = paragraphs.length - 1; i >= 0; i -= 1) {
    const p = paragraphs[i];
    if (selected.length > 0 && charTotal + p.length + 2 > targetChars) {
      break;
    }
    selected.unshift(p);
    charTotal += p.length + (selected.length > 1 ? 2 : 0);
    if (charTotal >= targetChars) break;
  }

  let joined = selected.join("\n\n");
  if (joined.length > targetChars) {
    joined = joined.slice(-targetChars);
  }
  if (joined.length < Math.min(minChars, clean.length)) {
    joined = clean.slice(-Math.min(Math.max(minChars, targetChars), clean.length));
  }
  return joined.trim();
}

function readEntityL1Markdown(novelId: string, entity: ParsedEntity): string {
  if (entity.l1DocPath) {
    try {
      const normalized = entity.l1DocPath.replace(/\\/g, "/");
      if (normalized.startsWith("bible/") && !normalized.includes("..")) {
        const full = resolveWithinRoot(bookMemoryDir(novelId), ...normalized.split("/"));
        if (fs.existsSync(full)) {
          const parsed = parseBibleMarkdown(fs.readFileSync(full, "utf8"), normalized);
          if (parsed.bodyMarkdown.trim()) {
            return parsed.bodyMarkdown.trim();
          }
        }
      }
    } catch {
      /* fallback to structured summary from entities row */
    }
  }
  const lines = [`### ${entity.name}（${entity.type}）`];
  if (entity.aliases.length > 0) lines.push(`- 别名：${entity.aliases.join("、")}`);
  const entries = Object.entries(entity.baseState);
  if (entries.length > 0) {
    lines.push(`- 初始设定：${entries.map(([k, v]) => `${k}=${stringifyFieldValue(v, "")}`).join("；")}`);
  }
  return lines.join("\n");
}

function formatHookBlock(hook: RelevantHookItem): string {
  const priorityLabel = hook.priority === "high" ? "高" : hook.priority === "low" ? "低" : "中";
  const payoff = hook.expectedPayoffSeq ? `｜预计回收：第${hook.expectedPayoffSeq}章` : "";
  return `- [${priorityLabel}优先｜${hook.state}${payoff}] ${hook.title}：${hook.description}`;
}

export interface BuildDeterministicMemoryContextInput {
  novelId: string;
  chapterId?: string | null;
  targetSeq?: number;
  contextWindow?: number;
  maxOutputTokens?: number;
  budgetRatioCap?: number;
  budgetAbsCap?: number;
  castEntityIds?: readonly string[];
  explicitMentionEntityIds?: readonly string[];
  excludedTagIds?: readonly string[];
  /** 可选：本章大纲/章纲纯文本，用于补充匹配 L1 关联实体 */
  outlineHintText?: string;
  /** 可选：场景输入文本，用于别名控噪检索与未登记专名检测 */
  sceneInputText?: string;
  /** 可选：Zone A 静态规则配置（字节级稳定可缓存前缀） */
  staticZoneSpec?: StaticZoneASpec;
}

/**
 * 确定性四区缓存安全分层 + Spillover 溢出池上下文装配主入口（P1-1 + P4-1）。
 */
export function buildDeterministicMemoryContext(
  input: BuildDeterministicMemoryContextInput,
): AssembledMemoryContext {
  const db = getBookMemoryDb(input.novelId);
  const budgetCalc = computeMemoryBudget(input.contextWindow, {
    maxOutputTokens: input.maxOutputTokens,
    budgetRatioCap: input.budgetRatioCap,
    budgetAbsCap: input.budgetAbsCap,
  });
  const { contextWindow, rawWindow20Percent, hardCapTokens } = budgetCalc;
  const excludedSet = new Set(input.excludedTagIds ?? []);

  // Zone A（静态可缓存前缀，严禁包含时间戳/章节号/请求ID/动态计数）
  const zoneAContent = serializeStaticZoneA(input.staticZoneSpec);
  const zoneATokens = estimateTokens(zoneAContent);
  const staticZoneVersion = resolveStaticZoneVersion(db, zoneAContent);

  // 确定目标章节号 targetSeq
  let targetSeq = input.targetSeq;
  let currentVolumeNo: number | null = null;
  if (input.chapterId) {
    const chap = db
      .prepare("SELECT seq_order, volume_no FROM chapters WHERE id = ?")
      .get(input.chapterId) as { seq_order: number; volume_no: number } | undefined;
    if (chap) {
      targetSeq = targetSeq ?? Number(chap.seq_order);
      currentVolumeNo = Number(chap.volume_no);
    }
  }
  if (!targetSeq || !Number.isInteger(targetSeq) || targetSeq < 1) {
    const maxRow = db.prepare("SELECT COALESCE(MAX(seq_order), 0) AS m FROM chapters").get() as { m: number };
    targetSeq = Number(maxRow.m) + 1;
  }

  // 加载活跃实体字典
  const rawEntities = db
    .prepare("SELECT id, type, name, aliases_json, l1_doc_path, base_state_json, is_archived FROM entities WHERE is_archived = 0 ORDER BY id ASC")
    .all() as unknown as EntityRow[];
  const allEntities: ParsedEntity[] = rawEntities.map((row) => ({
    id: row.id,
    type: row.type,
    name: row.name,
    aliases: JSON.parse(row.aliases_json || "[]") as string[],
    l1DocPath: row.l1_doc_path ?? null,
    baseState: JSON.parse(row.base_state_json || "{}") as Record<string, unknown>,
  }));
  const entityById = new Map(allEntities.map((e) => [e.id, e]));

  // 解析本章出场角色 castEntityIds
  const explicitCast = [...new Set((input.castEntityIds ?? []).filter((id) => entityById.has(id)))];
  const castIds =
    explicitCast.length > 0
      ? explicitCast
      : allEntities.filter((e) => e.type === "character").map((e) => e.id);
  const castIdSet = new Set(castIds);
  const castEntities = castIds.map((id) => entityById.get(id)!).filter(Boolean);
  const castCharacterEntities = castEntities.filter((e) => e.type === "character");
  const peripheralEntities = allEntities.filter((e) => !castIdSet.has(e.id));

  // ===================== 固定必选槽：L2 物理账本 + 认知边界（removable: false） =====================
  const worldSnapshot = replayWorldState(db, targetSeq);
  const epistemicById = new Map<string, CharacterEpistemicView>();
  for (const ch of castCharacterEntities) {
    epistemicById.set(ch.id, queryCharacterEpistemic(db, ch.id, targetSeq));
  }

  const wrapperPrefix = [
    `<MEMORY_HARD_CONSTRAINTS target_chapter_seq="${targetSeq}">`,
    `你正在续写长篇小说的第 ${targetSeq} 章。以下内容是经过作者核验的确定性世界状态与叙事边界，具有最高优先级，严禁违背或自行编造冲突设定。`,
    "</MEMORY_HARD_CONSTRAINTS>",
  ].join("\n");
  const wrapperOverhead = estimateTokens(wrapperPrefix);

  let includedWorldEntities = [...castEntities, ...peripheralEntities];
  let worldSection = renderWorldLedgerSection(worldSnapshot.timeCursor, includedWorldEntities, worldSnapshot.entities);
  const epistemicSection = renderEpistemicSection(castCharacterEntities, epistemicById);

  let worldTokens = estimateTokens(worldSection) + wrapperOverhead;
  const epistemicTokens = estimateTokens(epistemicSection);
  let peripheralTrimmed = false;

  if (zoneATokens + worldTokens + epistemicTokens > hardCapTokens && peripheralEntities.length > 0) {
    includedWorldEntities = [...castEntities];
    worldSection = renderWorldLedgerSection(worldSnapshot.timeCursor, includedWorldEntities, worldSnapshot.entities);
    worldTokens = estimateTokens(worldSection) + wrapperOverhead;
    peripheralTrimmed = true;
  }

  const systemConstraintBlock = renderSystemConstraintBlock(targetSeq, worldSection, epistemicSection);
  const l2UsedTokens = worldTokens + epistemicTokens;
  const overflowWarning: MemoryContextOverflowWarning | null =
    zoneATokens + l2UsedTokens > hardCapTokens
      ? {
          code: "L2_EXCEEDS_CAP",
          severity: "critical",
          usedTokens: zoneATokens + l2UsedTokens,
          hardCapTokens,
        }
      : null;

  const capsules: MemoryContextCapsule[] = [
    {
      id: "l2:world-ledger",
      layer: "L2",
      label: "L2 物理账本快照",
      tokens: worldTokens,
      removable: false,
      included: true,
      trimmed: peripheralTrimmed,
      excludedByUser: false,
      ...(peripheralTrimmed ? { reason: "peripheral_entities_trimmed" } : {}),
    },
    {
      id: "l2:epistemic",
      layer: "L2",
      label: "L2 出场角色认知边界",
      tokens: epistemicTokens,
      removable: false,
      included: true,
      trimmed: false,
      excludedByUser: false,
    },
  ];

  // ===================== 准备 Zone D 近景候选（并提取上一章末尾供别名检索） =====================
  const itemsD: ZoneElasticItem[] = [];
  const capsuleMetaById = new Map<string, { layer: "L1" | "L2" | "L3" | "L4"; label: string }>();
  let prevTailPlain = "";

  if (targetSeq > 1) {
    const prevRow = db
      .prepare(`
        SELECT c.title, cc.body_text
        FROM chapter_contents cc
        JOIN chapters c ON c.id = cc.chapter_id
        WHERE c.seq_order = ?
      `)
      .get(targetSeq - 1) as { title: string; body_text: string } | undefined;

    if (prevRow && prevRow.body_text.trim()) {
      prevTailPlain = sliceNaturalParagraphTail(prevRow.body_text, 1000, 400);
      const fullBlock = `## 上一章末尾原文（第${targetSeq - 1}章《${prevRow.title}》）\n${prevTailPlain}`;
      const fullTokens = estimateTokens(fullBlock);
      const capsuleId = "l3:prev-tail";
      const label = `上章末尾原文（第${targetSeq - 1}章）`;
      capsuleMetaById.set(capsuleId, { layer: "L3", label });

      if (excludedSet.has(capsuleId)) {
        capsules.push({
          id: capsuleId,
          layer: "L3",
          label,
          tokens: fullTokens,
          removable: true,
          included: false,
          trimmed: false,
          excludedByUser: true,
          reason: "excluded_by_user",
        });
      } else {
        itemsD.push({ id: capsuleId, zone: "D", priority: 100, tokens: fullTokens, content: fullBlock });
      }
    }

    const recentRows = db
      .prepare(`
        SELECT s.start_seq, s.content, c.title
        FROM summaries s
        LEFT JOIN chapters c ON c.id = s.chapter_id
        WHERE s.level = 'chapter'
          AND s.start_seq >= ?
          AND s.start_seq <= ?
          AND s.status IN ('verified', 'draft')
        ORDER BY s.start_seq DESC
      `)
      .all(Math.max(1, targetSeq - 3), targetSeq - 1) as Array<{
      start_seq: number;
      content: string;
      title: string | null;
    }>;

    if (recentRows.length > 0) {
      const allLines = recentRows.map(
        (r) => `- 第${r.start_seq}章${r.title ? `《${r.title}》` : ""}：${r.content.trim()}`,
      );
      const fullBlock = `## 近三章细纲（L3）\n${allLines.join("\n")}`;
      const fullTokens = estimateTokens(fullBlock);
      const capsuleId = "l3:recent-chapters";
      const label = "近三章细纲";
      capsuleMetaById.set(capsuleId, { layer: "L3", label });

      if (excludedSet.has(capsuleId)) {
        capsules.push({
          id: capsuleId,
          layer: "L3",
          label,
          tokens: fullTokens,
          removable: true,
          included: false,
          trimmed: false,
          excludedByUser: true,
          reason: "excluded_by_user",
        });
      } else {
        itemsD.push({ id: capsuleId, zone: "D", priority: 90, tokens: fullTokens, content: fullBlock });
      }
    }
  }

  // ===================== 准备 Zone B 半静态候选（L4 伏笔 + 卷纲 + 10章 Arc 归档） =====================
  const itemsB: ZoneElasticItem[] = [];
  const hooks = queryRelevantHooks(db, targetSeq, castIds);
  const hookById = new Map<string, RelevantHookItem>();

  hooks.forEach((hook, idx) => {
    hookById.set(hook.id, hook);
    const capsuleId = `l4:hook:${hook.id}`;
    const label = `伏笔：${hook.title}`;
    const text = formatHookBlock(hook);
    const tok = estimateTokens(text);
    capsuleMetaById.set(capsuleId, { layer: "L4", label });

    if (excludedSet.has(capsuleId)) {
      capsules.push({
        id: capsuleId,
        layer: "L4",
        label,
        tokens: tok,
        removable: true,
        included: false,
        trimmed: false,
        excludedByUser: true,
        reason: "excluded_by_user",
      });
    } else {
      itemsB.push({ id: capsuleId, zone: "B", priority: 100 - idx, tokens: tok, content: text });
    }
  });

  const volumeRow = db
    .prepare(`
      SELECT id, start_seq, end_seq, content
      FROM summaries
      WHERE level = 'volume'
        AND status = 'verified'
        AND start_seq <= ?
        AND end_seq >= ?
      ORDER BY end_seq DESC
      LIMIT 1
    `)
    .get(targetSeq, targetSeq) as { id: string; start_seq: number; end_seq: number; content: string } | undefined;

  if (volumeRow && volumeRow.content.trim()) {
    const capsuleId = "l3:volume";
    const label = "当前卷宏观卷纲";
    const block = `## 当前卷宏观卷纲（第${volumeRow.start_seq}–${volumeRow.end_seq}章${currentVolumeNo ? `·第${currentVolumeNo}卷` : ""}）\n${volumeRow.content.trim()}`;
    const tok = estimateTokens(block);
    capsuleMetaById.set(capsuleId, { layer: "L3", label });

    if (excludedSet.has(capsuleId)) {
      capsules.push({
        id: capsuleId,
        layer: "L3",
        label,
        tokens: tok,
        removable: true,
        included: false,
        trimmed: false,
        excludedByUser: true,
        reason: "excluded_by_user",
      });
    } else {
      itemsB.push({ id: capsuleId, zone: "B", priority: 80, tokens: tok, content: block });
    }
  }

  const { verifiedArcs, staleArcRanges } = getUnitSummariesForContext(db, targetSeq);
  if (verifiedArcs.length > 0) {
    const capsuleId = "l3:arcs";
    const label = "历史十章单元归档";
    const arcLines = verifiedArcs.map((arc) => `- 第${arc.startSeq}–${arc.endSeq}章归档：${arc.content.trim()}`);
    const fullBlock = `## 历史十章单元归档（L3）\n${arcLines.join("\n")}`;
    const fullTokens = estimateTokens(fullBlock);
    capsuleMetaById.set(capsuleId, { layer: "L3", label });

    if (excludedSet.has(capsuleId)) {
      capsules.push({
        id: capsuleId,
        layer: "L3",
        label,
        tokens: fullTokens,
        removable: true,
        included: false,
        trimmed: false,
        excludedByUser: true,
        reason: "excluded_by_user",
      });
    } else {
      itemsB.push({ id: capsuleId, zone: "B", priority: 70, tokens: fullTokens, content: fullBlock });
    }
  }

  // ===================== 中文别名控噪检索 + 准备 Zone C 动态命中候选（L1 实体卡） =====================
  const retrievalQueryText = [input.outlineHintText?.trim() ?? "", prevTailPlain, input.sceneInputText?.trim() ?? ""]
    .filter(Boolean)
    .join("\n\n");
  const explicitIds = [...new Set([...castIds, ...(input.explicitMentionEntityIds ?? [])])];
  const aliasMatch = matchAliasesInText(db, retrievalQueryText, explicitIds);

  const l1EntityIdSet = new Set<string>([...castIds, ...aliasMatch.matchedEntityIds]);
  if (hooks.length > 0) {
    const hookIds = hooks.map((h) => h.id);
    const marks = hookIds.map(() => "?").join(", ");
    const linkedRows = db
      .prepare(`SELECT DISTINCT entity_id FROM hook_entities WHERE hook_id IN (${marks})`)
      .all(...hookIds) as Array<{ entity_id: string }>;
    for (const row of linkedRows) {
      if (entityById.has(row.entity_id)) l1EntityIdSet.add(row.entity_id);
    }
  }

  const l1Candidates = [...l1EntityIdSet]
    .map((id) => entityById.get(id)!)
    .filter(Boolean)
    .sort((a, b) => {
      const scoreA = aliasMatch.scoreByEntityId.get(a.id) ?? 0;
      const scoreB = aliasMatch.scoreByEntityId.get(b.id) ?? 0;
      if (scoreB !== scoreA) return scoreB - scoreA;
      const diff = L1_TYPE_PRIORITY[a.type] - L1_TYPE_PRIORITY[b.type];
      if (diff !== 0) return diff;
      const aCast = castIdSet.has(a.id) ? 0 : 1;
      const bCast = castIdSet.has(b.id) ? 0 : 1;
      if (aCast !== bCast) return aCast - bCast;
      return a.id.localeCompare(b.id);
    });

  const itemsC: ZoneElasticItem[] = [];
  l1Candidates.forEach((ent, idx) => {
    const capsuleId = `l1:entity:${ent.id}`;
    const label = `设定卡：${ent.name}`;
    const cardText = readEntityL1Markdown(input.novelId, ent);
    const tok = estimateTokens(cardText);
    capsuleMetaById.set(capsuleId, { layer: "L1", label });

    if (excludedSet.has(capsuleId)) {
      capsules.push({
        id: capsuleId,
        layer: "L1",
        label,
        tokens: tok,
        removable: true,
        included: false,
        trimmed: false,
        excludedByUser: true,
        reason: "excluded_by_user",
      });
    } else {
      itemsC.push({ id: capsuleId, zone: "C", priority: 100 - idx, tokens: tok, content: cardText });
    }
  });

  // ===================== 执行四区双封顶 + Spillover 溢出池分配 =====================
  const spillover = allocateFourZoneSpillover({
    budgetCalc,
    zoneATokens,
    fixedTokens: l2UsedTokens,
    reserveTokens: 0,
    itemsB,
    itemsC,
    itemsD,
  });

  const keptIdSet = new Set([
    ...spillover.keptB.map((i) => i.id),
    ...spillover.keptC.map((i) => i.id),
    ...spillover.keptD.map((i) => i.id),
  ]);

  for (const item of [...itemsB, ...itemsD, ...itemsC]) {
    const meta = capsuleMetaById.get(item.id)!;
    const isIncluded = keptIdSet.has(item.id);
    capsules.push({
      id: item.id,
      layer: meta.layer,
      label: meta.label,
      tokens: item.tokens,
      removable: true,
      included: isIncluded,
      trimmed: !isIncluded,
      excludedByUser: false,
      ...(isIncluded ? {} : { reason: "budget_exceeded" }),
    });
  }

  // 组装各区文本与向后兼容 markdownSections
  const keptHookLines = spillover.keptB.filter((i) => i.id.startsWith("l4:hook:")).map((i) => i.content);
  const keptBNonHook = spillover.keptB.filter((i) => !i.id.startsWith("l4:hook:")).map((i) => i.content);
  const zoneBParts = [
    ...(keptHookLines.length > 0 ? [`## 关联活跃伏笔（L4）\n${keptHookLines.join("\n")}`] : []),
    ...keptBNonHook,
  ];
  const zoneBContent = zoneBParts.join("\n\n");

  const keptL1Blocks = spillover.keptC.map((i) => i.content);
  const zoneCL1Content = keptL1Blocks.length > 0 ? `## 本章相关静态设定卡（L1）\n${keptL1Blocks.join("\n\n")}` : "";
  const zoneCContent = [systemConstraintBlock, zoneCL1Content].filter(Boolean).join("\n\n");

  const zoneDContent = spillover.keptD.map((i) => i.content).join("\n\n");

  const zones: { A: MemoryZoneAssembly; B: MemoryZoneAssembly; C: MemoryZoneAssembly; D: MemoryZoneAssembly } = {
    A: {
      zone: "A",
      cacheable: true,
      tokens: zoneATokens,
      content: zoneAContent,
      itemIds: ["zone:a:static-rules"],
    },
    B: {
      zone: "B",
      cacheable: false,
      tokens: spillover.budget.bUsed,
      content: zoneBContent,
      itemIds: spillover.keptB.map((i) => i.id),
    },
    C: {
      zone: "C",
      cacheable: false,
      tokens: l2UsedTokens + spillover.budget.cUsed,
      content: zoneCContent,
      itemIds: ["l2:world-ledger", "l2:epistemic", ...spillover.keptC.map((i) => i.id)],
    },
    D: {
      zone: "D",
      cacheable: false,
      tokens: spillover.budget.dUsed,
      content: zoneDContent,
      itemIds: spillover.keptD.map((i) => i.id),
    },
  };

  const markdownSections = [zoneBContent, zoneDContent, zoneCL1Content].filter(Boolean);

  const warnings: MemoryContextWarning[] = [...spillover.warnings];
  if (aliasMatch.unregisteredTerms.length > 0) {
    warnings.push({ code: "UNREGISTERED_TERMS", terms: aliasMatch.unregisteredTerms });
  }
  if (overflowWarning) {
    warnings.push({
      code: "L2_EXCEEDS_CAP",
      usedTokens: overflowWarning.usedTokens,
      hardCapTokens: overflowWarning.hardCapTokens,
    });
  }

  const usedTokens = spillover.budget.totalUsed;
  const usagePercent = hardCapTokens > 0 ? Math.round((usedTokens / hardCapTokens) * 100) : 100;

  return {
    targetSeq,
    contextWindow,
    rawWindow20Percent,
    hardCapTokens,
    usedTokens,
    usagePercent,
    overflowWarning,
    staleArcRanges,
    capsules,
    systemConstraintBlock,
    contextBlocksMarkdown: markdownSections.join("\n\n"),
    mode: "chapter_write",
    staticZoneVersion,
    cachePrefixTokens: zoneATokens,
    zones,
    budget: spillover.budget,
    dropped: spillover.dropped,
    retrievalTrace: aliasMatch.trace,
    warnings,
  };
}

export interface BuildLocalRewriteMemoryContextInput {
  novelId: string;
  chapterId?: string | null;
  targetSeq?: number;
  contextWindow?: number;
  targetCharacterIds: readonly string[];
  selectionText: string;
  beforeContext?: string;
  afterContext?: string;
  instruction?: string;
  staticZoneSpec?: StaticZoneASpec;
}

/**
 * P4-1 `local_rewrite` 轻量局部改写装配器（供划词按角色认知重写等局部任务使用）：
 * - Zone A：完整复用（保持缓存命中，staticZoneVersion 一致）；
 * - Zone B：严格跳过（0 token，不注入卷纲、Arc 摘要、伏笔清单）；
 * - Zone C：仅目标 POV 角色 L2 物理状态与三态认知边界 + 选中文本直接命中实体极简状态；
 * - Zone D：选中文本 + 前后各 300 字上下文 + 局部改写硬约束指令；
 * - 独立预算硬上限：Math.min(hardCapTokens, 12000)。
 */
export function buildLocalRewriteMemoryContext(
  input: BuildLocalRewriteMemoryContextInput,
): AssembledMemoryContext {
  const db = getBookMemoryDb(input.novelId);
  const baseBudget = computeMemoryBudget(input.contextWindow);
  const localHardCap = Math.min(baseBudget.hardCapTokens, LOCAL_REWRITE_HARD_CAP_MAX);
  const budgetCalc: MemoryBudgetCalculation = {
    ...baseBudget,
    hardCapTokens: localHardCap,
  };

  // Zone A：与主通路完全字节一致
  const zoneAContent = serializeStaticZoneA(input.staticZoneSpec);
  const zoneATokens = estimateTokens(zoneAContent);
  const staticZoneVersion = resolveStaticZoneVersion(db, zoneAContent);

  let targetSeq = input.targetSeq;
  if (input.chapterId) {
    const chap = db.prepare("SELECT seq_order FROM chapters WHERE id = ?").get(input.chapterId) as
      | { seq_order: number }
      | undefined;
    if (chap) targetSeq = targetSeq ?? Number(chap.seq_order);
  }
  if (!targetSeq || !Number.isInteger(targetSeq) || targetSeq < 1) {
    const maxRow = db.prepare("SELECT COALESCE(MAX(seq_order), 0) AS m FROM chapters").get() as { m: number };
    targetSeq = Number(maxRow.m) + 1;
  }

  const rawEntities = db
    .prepare("SELECT id, type, name, aliases_json, l1_doc_path, base_state_json, is_archived FROM entities WHERE is_archived = 0 ORDER BY id ASC")
    .all() as unknown as EntityRow[];
  const allEntities: ParsedEntity[] = rawEntities.map((row) => ({
    id: row.id,
    type: row.type,
    name: row.name,
    aliases: JSON.parse(row.aliases_json || "[]") as string[],
    l1DocPath: row.l1_doc_path ?? null,
    baseState: JSON.parse(row.base_state_json || "{}") as Record<string, unknown>,
  }));
  const entityById = new Map(allEntities.map((e) => [e.id, e]));

  const targetIds = [...new Set(input.targetCharacterIds.filter((id) => entityById.has(id)))];
  const targetCharacters = targetIds
    .map((id) => entityById.get(id)!)
    .filter((e) => e.type === "character");

  // 仅检索选中文本中直接命中的实体
  const aliasMatch = matchAliasesInText(db, input.selectionText, targetIds);
  const selectionEntityIds = [...new Set([...targetIds, ...aliasMatch.matchedEntityIds])];
  const selectionEntities = selectionEntityIds.map((id) => entityById.get(id)!).filter(Boolean);

  const worldSnapshot = replayWorldState(db, targetSeq);
  const epistemicById = new Map<string, CharacterEpistemicView>();
  for (const ch of targetCharacters) {
    epistemicById.set(ch.id, queryCharacterEpistemic(db, ch.id, targetSeq));
  }

  const worldSection = renderWorldLedgerSection(worldSnapshot.timeCursor, selectionEntities, worldSnapshot.entities);
  const epistemicSection = renderEpistemicSection(targetCharacters, epistemicById);
  const localGuardRules = [
    "## 局部改写硬约束（local_rewrite 轻量模式）",
    "1. 严禁引入选中片段之外的新事实或未发生事件；",
    "2. 严禁改变目标角色当前的认知态（确知 / 存疑 / 被误导）；",
    "3. 严禁让目标角色在动作、心理或台词中流露对【绝对认知盲区】的知晓；",
    "4. 保持原文叙事视角、时态与相邻上下文的自然衔接。",
  ].join("\n");

  const systemConstraintBlock = `${renderSystemConstraintBlock(targetSeq, worldSection, epistemicSection)}\n\n${localGuardRules}`;
  const worldTokens = estimateTokens(worldSection);
  const epistemicTokens = estimateTokens(epistemicSection);
  const l2UsedTokens = estimateTokens(systemConstraintBlock);

  const before300 = (input.beforeContext ?? "").slice(-300).trim();
  const after300 = (input.afterContext ?? "").slice(0, 300).trim();
  const zoneDParts = [
    ...(before300 ? [`### 选区前文（300字内）\n${before300}`] : []),
    `### 待改写选中片段\n${input.selectionText.trim()}`,
    ...(after300 ? [`### 选区后文（300字内）\n${after300}`] : []),
    ...(input.instruction?.trim() ? [`### 局部改写指令\n${input.instruction.trim()}`] : []),
  ];
  const zoneDContent = zoneDParts.join("\n\n");
  const zoneDTokens = estimateTokens(zoneDContent);

  const totalUsed = zoneATokens + l2UsedTokens + zoneDTokens;
  const headroomUnused = Math.max(0, localHardCap - totalUsed);
  const overflowWarning: MemoryContextOverflowWarning | null =
    totalUsed > localHardCap
      ? {
          code: "L2_EXCEEDS_CAP",
          severity: "critical",
          usedTokens: totalUsed,
          hardCapTokens: localHardCap,
        }
      : null;

  const warnings: MemoryContextWarning[] = [];
  if (overflowWarning) {
    warnings.push({
      code: "L2_EXCEEDS_CAP",
      usedTokens: overflowWarning.usedTokens,
      hardCapTokens: overflowWarning.hardCapTokens,
    });
  }

  const zones: { A: MemoryZoneAssembly; B: MemoryZoneAssembly; C: MemoryZoneAssembly; D: MemoryZoneAssembly } = {
    A: {
      zone: "A",
      cacheable: true,
      tokens: zoneATokens,
      content: zoneAContent,
      itemIds: ["zone:a:static-rules"],
    },
    B: {
      zone: "B",
      cacheable: false,
      tokens: 0,
      content: "",
      itemIds: [],
    },
    C: {
      zone: "C",
      cacheable: false,
      tokens: l2UsedTokens,
      content: systemConstraintBlock,
      itemIds: ["l2:world-ledger", "l2:epistemic"],
    },
    D: {
      zone: "D",
      cacheable: false,
      tokens: zoneDTokens,
      content: zoneDContent,
      itemIds: ["local:selection-window"],
    },
  };

  const budget: MemorySpilloverBudget = {
    contextWindow: budgetCalc.contextWindow,
    maxOutputTokens: budgetCalc.maxOutputTokens,
    h1: budgetCalc.h1,
    h2: Math.min(budgetCalc.h2, LOCAL_REWRITE_HARD_CAP_MAX),
    hardCapTokens: localHardCap,
    budgetRatioCap: budgetCalc.budgetRatioCap,
    budgetAbsCap: Math.min(budgetCalc.budgetAbsCap, LOCAL_REWRITE_HARD_CAP_MAX),
    zoneATokens,
    fixedTokens: l2UsedTokens + zoneDTokens,
    reserveTokens: 0,
    poolAfterReserve: Math.max(0, localHardCap - zoneATokens - l2UsedTokens - zoneDTokens),
    bMin: 0,
    cMin: 0,
    dMin: 0,
    bUsed: 0,
    cUsed: 0,
    dUsed: 0,
    spilloverFromB: 0,
    spilloverFromD: 0,
    spilloverTotal: 0,
    cCap: 0,
    totalUsed,
    headroomUnused,
  };

  const capsules: MemoryContextCapsule[] = [
    {
      id: "l2:world-ledger",
      layer: "L2",
      label: "L2 选区相关物理状态",
      tokens: worldTokens,
      removable: false,
      included: true,
      trimmed: false,
      excludedByUser: false,
    },
    {
      id: "l2:epistemic",
      layer: "L2",
      label: "L2 目标角色认知边界",
      tokens: epistemicTokens,
      removable: false,
      included: true,
      trimmed: false,
      excludedByUser: false,
    },
  ];

  const usagePercent = localHardCap > 0 ? Math.round((totalUsed / localHardCap) * 100) : 100;

  return {
    targetSeq,
    contextWindow: budgetCalc.contextWindow,
    rawWindow20Percent: budgetCalc.rawWindow20Percent,
    hardCapTokens: localHardCap,
    usedTokens: totalUsed,
    usagePercent,
    overflowWarning,
    staleArcRanges: [],
    capsules,
    systemConstraintBlock,
    contextBlocksMarkdown: zoneDContent,
    mode: "local_rewrite",
    staticZoneVersion,
    cachePrefixTokens: zoneATokens,
    zones,
    budget,
    dropped: [],
    retrievalTrace: aliasMatch.trace,
    warnings,
  };
}
