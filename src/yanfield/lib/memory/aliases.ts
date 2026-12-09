/**
 * P4-1 中文实体别名控噪检索服务（Per-Book memory.db `entity_aliases`）
 *
 * 职责：
 * 1. 从 entities.name / aliases_json 平滑种子同步到 entity_aliases（绝不覆盖作者手工调整的 4 个控制位）；
 * 2. 提供别名 CRUD（均在写后立即原子刷盘 ledger/aliases.json）；
 * 3. 四控制位确定性匹配：
 *    - is_stopword = 1 永不触发；
 *    - char_len < min_trigger_len 不触发；
 *    - is_generic = 1 || require_cooccurrence = 1 必须与同自然段内至少一条非泛称已命中别名共现；
 *    - char_len <= 2 走 idx_alias_short 短词精确扫描回退，char_len >= 3 走标准别名匹配；
 * 4. 未登记专有名词启发式检测（detectUnregisteredTerms，上限 10 条，防噪声）。
 */
import type { DatabaseSync } from "node:sqlite";
import type {
  MemoryAliasEntityType,
  MemoryAliasRecord,
  MemoryRetrievalTraceEntry,
} from "@/lib/types";
import { uid } from "@/lib/ui/cn";
import { getNovel } from "@/lib/repo/manuscript";
import { getBookMemoryDb, hasBookWorkspace, memoryNowIso, memoryTx } from "./db";
import { flushBookLedgerFromDb } from "./disk-writer";

export class AliasApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "AliasApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function isAliasNovelExists(novelId: string): boolean {
  return Boolean(getNovel(novelId)) || hasBookWorkspace(novelId);
}

const VALID_ALIAS_ENTITY_TYPES = new Set<MemoryAliasEntityType>([
  "character",
  "location",
  "item",
  "faction",
  "concept",
  "setting",
]);

/** 常见中文停用词/虚词/高频非专名，防止 detectUnregisteredTerms 产生噪声 */
const COMMON_CJK_STOPWORDS = new Set([
  "我们", "你们", "他们", "她们", "它们", "自己", "什么", "怎么", "为什么", "因为", "所以", "但是", "可是", "不过",
  "然而", "如果", "虽然", "已经", "还是", "或者", "以及", "而且", "并且", "于是", "接着", "随后", "然后", "此时",
  "这时", "那时", "这里", "那里", "现在", "刚才", "之前", "之后", "时候", "地方", "东西", "事情", "问题", "办法",
  "可能", "应该", "必须", "需要", "可以", "能够", "不能", "没有", "不是", "就是", "只是", "还是", "一直", "一样",
  "一些", "一点", "一下", "一个", "一起", "所有", "一切", "大家", "别人", "其他人", "知道", "觉得", "认为", "以为",
  "看见", "听见", "发现", "明白", "理解", "说道", "问道", "答道", "笑道", "冷笑", "低声", "缓缓", "轻轻", "慢慢",
  "突然", "忽然", "立刻", "马上", "很快", "终于", "果然", "竟然", "居然", "其实", "原本", "本来", "似乎", "好像",
  "仿佛", "大概", "或许", "肯定", "一定", "绝对", "完全", "非常", "十分", "格外", "极其", "有些", "有点", "多少",
  "今天", "明天", "昨天", "今晚", "今夜", "次日", "清晨", "午后", "傍晚", "深夜", "夜里", "天亮", "片刻", "良久",
  "大堂", "房间", "门外", "窗外", "院子", "走廊", "书房", "客栈", "码头", "仓库", "官仓", "街道", "巷子", "门口",
  "目光", "眼神", "神色", "脸色", "眉头", "嘴角", "声音", "语气", "脚步", "身影", "背影", "双手", "手指", "手中",
  "心里", "心中", "脑海", "念头", "心思", "想法", "消息", "线索", "证据", "真相", "秘密", "事情", "情况", "结果",
  "抬头", "低头", "转身", "起身", "坐下", "走近", "离开", "推门", "关门", "点头", "摇头", "沉默", "开口", "问道",
]);

function rowToAliasRecord(row: Record<string, unknown>): MemoryAliasRecord {
  return {
    id: String(row.id),
    entityType: row.entity_type as MemoryAliasEntityType,
    entityId: String(row.entity_id),
    aliasText: String(row.alias_text),
    charLen: Number(row.char_len),
    isPrimary: Number(row.is_primary) === 1,
    isGeneric: Number(row.is_generic) === 1,
    isStopword: Number(row.is_stopword) === 1,
    requireCooccurrence: Number(row.require_cooccurrence) === 1,
    minTriggerLen: Number(row.min_trigger_len),
    weight: Number(row.weight),
    createdAt: String(row.created_at),
  };
}

export function assertValidAliasEntityType(raw: unknown): MemoryAliasEntityType {
  if (typeof raw !== "string" || !VALID_ALIAS_ENTITY_TYPES.has(raw as MemoryAliasEntityType)) {
    throw new AliasApiError(400, "INVALID_ALIAS_ENTITY_TYPE", `无效的实体类型：${String(raw)}`);
  }
  return raw as MemoryAliasEntityType;
}

/**
 * 平滑种子同步：将 entities.name（is_primary=1）与 aliases_json 同步至 entity_aliases。
 * 使用 INSERT OR IGNORE，绝不覆盖作者已手工调整的 is_generic / is_stopword / require_cooccurrence。
 */
export function syncEntityAliasesFromEntities(db: DatabaseSync): number {
  const entities = db.prepare(`
    SELECT id, type, name, aliases_json, created_at
    FROM entities
    WHERE is_archived = 0
    ORDER BY id ASC
  `).all() as Array<Record<string, unknown>>;

  // 先一次性加载已有 (entity_id, alias_text)，避免稳态下对数百条别名重复执行写路径 INSERT OR IGNORE
  const existingRows = db.prepare("SELECT entity_id, alias_text FROM entity_aliases").all() as Array<{
    entity_id: string;
    alias_text: string;
  }>;
  const existingPairs = new Set<string>();
  for (const row of existingRows) {
    existingPairs.add(`${row.entity_id}\0${row.alias_text}`);
  }

  const pending: Array<[string, string, string, number, number, number, number, string]> = [];
  for (const ent of entities) {
    const entityId = String(ent.id);
    const entityType = String(ent.type);
    const name = String(ent.name ?? "").trim();
    const createdAt = String(ent.created_at ?? memoryNowIso());
    if (name.length > 0 && !existingPairs.has(`${entityId}\0${name}`)) {
      existingPairs.add(`${entityId}\0${name}`);
      pending.push([entityType, entityId, name, name.length, 1, Math.min(2, name.length), 1.0, createdAt]);
    }

    let aliases: string[] = [];
    try {
      const parsed = JSON.parse(String(ent.aliases_json ?? "[]"));
      if (Array.isArray(parsed)) {
        aliases = parsed
          .filter((item): item is string => typeof item === "string")
          .map((item) => item.trim())
          .filter((item) => item.length > 0 && item !== name);
      }
    } catch {
      aliases = [];
    }

    for (const aliasText of aliases) {
      if (existingPairs.has(`${entityId}\0${aliasText}`)) continue;
      existingPairs.add(`${entityId}\0${aliasText}`);
      pending.push([entityType, entityId, aliasText, aliasText.length, 0, Math.min(2, aliasText.length), 0.85, createdAt]);
    }
  }

  if (pending.length === 0) return 0;

  return memoryTx(db, () => {
    const insertStmt = db.prepare(`
      INSERT OR IGNORE INTO entity_aliases (
        id, entity_type, entity_id, alias_text, char_len,
        is_primary, is_generic, is_stopword, require_cooccurrence, min_trigger_len, weight, created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0, ?, ?, ?)
    `);
    let inserted = 0;
    for (const row of pending) {
      const res = insertStmt.run(uid("alias"), row[0], row[1], row[2], row[3], row[4], row[5], row[6], row[7]);
      if (Number(res.changes) > 0) inserted += 1;
    }
    return inserted;
  });
}

export function listEntityAliasesFromDb(
  db: DatabaseSync,
  filters?: { entityId?: string; entityType?: MemoryAliasEntityType },
): MemoryAliasRecord[] {
  syncEntityAliasesFromEntities(db);
  const clauses: string[] = [];
  const params: Array<string> = [];
  if (filters?.entityId) {
    clauses.push("entity_id = ?");
    params.push(filters.entityId);
  }
  if (filters?.entityType) {
    clauses.push("entity_type = ?");
    params.push(filters.entityType);
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  const rows = db.prepare(`
    SELECT * FROM entity_aliases
    ${where}
    ORDER BY entity_type ASC, is_primary DESC, weight DESC, alias_text ASC
  `).all(...params) as Array<Record<string, unknown>>;
  return rows.map(rowToAliasRecord);
}

export function listEntityAliases(
  novelId: string,
  filters?: { entityId?: string; entityType?: MemoryAliasEntityType },
): MemoryAliasRecord[] {
  if (!isAliasNovelExists(novelId)) {
    throw new AliasApiError(404, "NOVEL_NOT_FOUND", `作品 ${novelId} 不存在`);
  }
  const db = getBookMemoryDb(novelId);
  return listEntityAliasesFromDb(db, filters);
}

export interface CreateEntityAliasInput {
  entityType: MemoryAliasEntityType;
  entityId: string;
  aliasText: string;
  isPrimary?: boolean;
  isGeneric?: boolean;
  isStopword?: boolean;
  requireCooccurrence?: boolean;
  minTriggerLen?: number;
  weight?: number;
}

export function createEntityAlias(novelId: string, input: CreateEntityAliasInput): MemoryAliasRecord {
  if (!isAliasNovelExists(novelId)) {
    throw new AliasApiError(404, "NOVEL_NOT_FOUND", `作品 ${novelId} 不存在`);
  }
  const entityType = assertValidAliasEntityType(input.entityType);
  const entityId = String(input.entityId ?? "").trim();
  const aliasText = String(input.aliasText ?? "").trim();
  if (!entityId) throw new AliasApiError(400, "INVALID_ENTITY_ID", "缺少 entityId");
  if (!aliasText || aliasText.length > 64) {
    throw new AliasApiError(400, "INVALID_ALIAS_TEXT", "别名长度需在 1–64 字符之间");
  }

  const isGeneric = Boolean(input.isGeneric);
  const requireCooccurrence = isGeneric ? true : Boolean(input.requireCooccurrence);
  const isStopword = Boolean(input.isStopword);
  const isPrimary = Boolean(input.isPrimary);
  const minTriggerLen =
    typeof input.minTriggerLen === "number" && Number.isInteger(input.minTriggerLen) && input.minTriggerLen >= 1
      ? input.minTriggerLen
      : Math.min(2, aliasText.length);
  const weight =
    typeof input.weight === "number" && Number.isFinite(input.weight) && input.weight > 0
      ? Math.min(5.0, Math.max(0.1, input.weight))
      : 1.0;

  const db = getBookMemoryDb(novelId);
  const created = memoryTx(db, () => {
    const id = uid("alias");
    const now = memoryNowIso();
    try {
      db.prepare(`
        INSERT INTO entity_aliases (
          id, entity_type, entity_id, alias_text, char_len,
          is_primary, is_generic, is_stopword, require_cooccurrence, min_trigger_len, weight, created_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id,
        entityType,
        entityId,
        aliasText,
        aliasText.length,
        isPrimary ? 1 : 0,
        isGeneric ? 1 : 0,
        isStopword ? 1 : 0,
        requireCooccurrence ? 1 : 0,
        minTriggerLen,
        weight,
        now,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/UNIQUE/i.test(msg)) {
        throw new AliasApiError(409, "ALIAS_ALREADY_EXISTS", `该类型下已存在别名「${aliasText}」`);
      }
      throw new AliasApiError(400, "ALIAS_CREATE_FAILED", msg);
    }
    const row = db.prepare("SELECT * FROM entity_aliases WHERE id = ?").get(id) as Record<string, unknown>;
    return rowToAliasRecord(row);
  });

  flushBookLedgerFromDb(novelId, db);
  return created;
}

export interface UpdateEntityAliasPatch {
  aliasText?: string;
  isPrimary?: boolean;
  isGeneric?: boolean;
  isStopword?: boolean;
  requireCooccurrence?: boolean;
  minTriggerLen?: number;
  weight?: number;
}

export function updateEntityAlias(
  novelId: string,
  id: string,
  patch: UpdateEntityAliasPatch,
): MemoryAliasRecord {
  if (!isAliasNovelExists(novelId)) {
    throw new AliasApiError(404, "NOVEL_NOT_FOUND", `作品 ${novelId} 不存在`);
  }
  const db = getBookMemoryDb(novelId);
  const updated = memoryTx(db, () => {
    const existingRow = db.prepare("SELECT * FROM entity_aliases WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    if (!existingRow) {
      throw new AliasApiError(404, "ALIAS_NOT_FOUND", `别名记录 ${id} 不存在`);
    }
    const current = rowToAliasRecord(existingRow);
    const nextAliasText = patch.aliasText !== undefined ? patch.aliasText.trim() : current.aliasText;
    if (!nextAliasText || nextAliasText.length > 64) {
      throw new AliasApiError(400, "INVALID_ALIAS_TEXT", "别名长度需在 1–64 字符之间");
    }
    const nextIsGeneric = patch.isGeneric !== undefined ? Boolean(patch.isGeneric) : current.isGeneric;
    let nextRequireCooccurrence =
      patch.requireCooccurrence !== undefined ? Boolean(patch.requireCooccurrence) : current.requireCooccurrence;
    if (nextIsGeneric && !nextRequireCooccurrence) {
      if (patch.requireCooccurrence === false) {
        throw new AliasApiError(422, "GENERIC_REQUIRES_COOCCURRENCE", "泛称别名（is_generic=1）必须开启同段共现约束（require_cooccurrence=1）");
      }
      nextRequireCooccurrence = true;
    }
    const nextIsStopword = patch.isStopword !== undefined ? Boolean(patch.isStopword) : current.isStopword;
    const nextIsPrimary = patch.isPrimary !== undefined ? Boolean(patch.isPrimary) : current.isPrimary;
    const nextMinTriggerLen =
      patch.minTriggerLen !== undefined && Number.isInteger(patch.minTriggerLen) && patch.minTriggerLen >= 1
        ? patch.minTriggerLen
        : current.minTriggerLen;
    const nextWeight =
      patch.weight !== undefined && Number.isFinite(patch.weight) && patch.weight > 0
        ? Math.min(5.0, Math.max(0.1, patch.weight))
        : current.weight;

    try {
      db.prepare(`
        UPDATE entity_aliases
        SET alias_text = ?,
            char_len = ?,
            is_primary = ?,
            is_generic = ?,
            is_stopword = ?,
            require_cooccurrence = ?,
            min_trigger_len = ?,
            weight = ?
        WHERE id = ?
      `).run(
        nextAliasText,
        nextAliasText.length,
        nextIsPrimary ? 1 : 0,
        nextIsGeneric ? 1 : 0,
        nextIsStopword ? 1 : 0,
        nextRequireCooccurrence ? 1 : 0,
        nextMinTriggerLen,
        nextWeight,
        id,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/UNIQUE/i.test(msg)) {
        throw new AliasApiError(409, "ALIAS_ALREADY_EXISTS", `该类型下已存在别名「${nextAliasText}」`);
      }
      throw new AliasApiError(400, "ALIAS_UPDATE_FAILED", msg);
    }
    const row = db.prepare("SELECT * FROM entity_aliases WHERE id = ?").get(id) as Record<string, unknown>;
    return rowToAliasRecord(row);
  });

  flushBookLedgerFromDb(novelId, db);
  return updated;
}

export function deleteEntityAlias(novelId: string, id: string): boolean {
  if (!isAliasNovelExists(novelId)) {
    throw new AliasApiError(404, "NOVEL_NOT_FOUND", `作品 ${novelId} 不存在`);
  }
  const db = getBookMemoryDb(novelId);
  const deleted = memoryTx(db, () => {
    const res = db.prepare("DELETE FROM entity_aliases WHERE id = ?").run(id);
    return Number(res.changes) > 0;
  });
  if (!deleted) {
    throw new AliasApiError(404, "ALIAS_NOT_FOUND", `别名记录 ${id} 不存在`);
  }
  flushBookLedgerFromDb(novelId, db);
  return true;
}

function buildKnownSubstrings2To4(knownAliasTexts: ReadonlySet<string>): Set<string> {
  const subs = new Set<string>();
  for (const known of knownAliasTexts) {
    const n = known.length;
    for (let len = 2; len <= 4 && len <= n; len += 1) {
      for (let i = 0; i + len <= n; i += 1) {
        subs.add(known.slice(i, i + len));
      }
    }
  }
  return subs;
}

const QUOTED_TERM_RE = /[「『《“"【]([\u4e00-\u9fa5]{2,4})[」』》”"】]/g;
const SPLIT_TERM_RE = /[^\u4e00-\u9fa5]+|[的了着过是在和与及把将被给向往从到把对为之而不也都有又还再已正要会能可让使说问答笑看听见来去上下前后左右大小男女老少这那哪谁什么怎么]+/g;

/**
 * 启发式检测未登记专有名词：
 * 从目标文本的多个自然段中提取未命中任何已知别名的 2–4 字中文候选词，
 * 仅保留在 >=2 个不同自然段重复出现且不在通用停用词表中的候选（上限 10 条）。
 */
export function detectUnregisteredTerms(
  text: string,
  knownAliasTexts: ReadonlySet<string>,
  precomputedSubstrings?: ReadonlySet<string>,
  precomputedParagraphs?: readonly string[],
): string[] {
  const paragraphs = precomputedParagraphs ?? text
    .split(/\r?\n+/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  if (paragraphs.length < 2) return [];

  // 优先检测带书名号/引号的专名，或被标点/虚词切分后的 2–4 字高频 CJK 词团
  const paraFreq = new Map<string, number>();

  for (const para of paragraphs) {
    const seenInPara = new Set<string>();
    QUOTED_TERM_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = QUOTED_TERM_RE.exec(para)) !== null) {
      const term = m[1];
      if (term && !knownAliasTexts.has(term) && !COMMON_CJK_STOPWORDS.has(term)) {
        seenInPara.add(term);
      }
    }
    const chunks = para.split(SPLIT_TERM_RE);
    for (const chunk of chunks) {
      if (chunk.length >= 2 && chunk.length <= 4) {
        if (!knownAliasTexts.has(chunk) && !COMMON_CJK_STOPWORDS.has(chunk)) {
          seenInPara.add(chunk);
        }
      }
    }
    for (const term of seenInPara) {
      paraFreq.set(term, (paraFreq.get(term) ?? 0) + 1);
    }
  }

  const knownSubstrings = precomputedSubstrings ?? buildKnownSubstrings2To4(knownAliasTexts);

  return [...paraFreq.entries()]
    .filter(([term, count]) => count >= 2 && !knownSubstrings.has(term))
    .sort((a, b) => (b[1] !== a[1] ? b[1] - a[1] : a[0].localeCompare(b[0])))
    .slice(0, 10)
    .map(([term]) => term);
}

interface AliasTrieNode {
  children: Map<number, AliasTrieNode>;
  aliasIndices?: number[];
}

interface AliasDbSnapshot {
  versionKey: string;
  entityNameById: Map<string, { name: string; type: MemoryAliasEntityType }>;
  allActiveAliases: MemoryAliasRecord[];
  trie: AliasTrieNode;
  knownAliasTexts: Set<string>;
  knownSubstrings2To4: Set<string>;
}

const aliasSnapshotCache = new WeakMap<DatabaseSync, AliasDbSnapshot>();

function getDbVersionKey(db: DatabaseSync): string {
  const tc = (db.prepare("SELECT total_changes() AS tc").get() as { tc?: number } | undefined)?.tc ?? 0;
  const dv = (db.prepare("PRAGMA data_version").get() as { data_version?: number } | undefined)?.data_version ?? 0;
  return `${dv}:${tc}`;
}

function buildAliasTrie(aliases: readonly MemoryAliasRecord[]): AliasTrieNode {
  const root: AliasTrieNode = { children: new Map() };
  for (let idx = 0; idx < aliases.length; idx += 1) {
    const text = aliases[idx].aliasText;
    if (!text) continue;
    let node = root;
    for (let i = 0; i < text.length; i += 1) {
      const code = text.charCodeAt(i);
      let next = node.children.get(code);
      if (!next) {
        next = { children: new Map() };
        node.children.set(code, next);
      }
      node = next;
    }
    if (!node.aliasIndices) node.aliasIndices = [idx];
    else node.aliasIndices.push(idx);
  }
  return root;
}

function scanTextWithAliasTrie(text: string, trie: AliasTrieNode): number[] {
  const hitSet = new Set<number>();
  const rootChildren = trie.children;
  const len = text.length;
  for (let i = 0; i < len; i += 1) {
    let node = rootChildren.get(text.charCodeAt(i));
    if (!node) continue;
    let j = i;
    while (node) {
      if (node.aliasIndices) {
        for (let k = 0; k < node.aliasIndices.length; k += 1) {
          hitSet.add(node.aliasIndices[k]);
        }
      }
      j += 1;
      if (j >= len) break;
      node = node.children.get(text.charCodeAt(j));
    }
  }
  if (hitSet.size <= 1) return [...hitSet];
  return [...hitSet].sort((a, b) => a - b);
}

function getAliasDbSnapshot(db: DatabaseSync): AliasDbSnapshot {
  const beforeKey = getDbVersionKey(db);
  const cached = aliasSnapshotCache.get(db);
  if (cached && cached.versionKey === beforeKey) {
    return cached;
  }

  syncEntityAliasesFromEntities(db);

  const entityNameById = new Map<string, { name: string; type: MemoryAliasEntityType }>();
  const entRows = db.prepare("SELECT id, type, name FROM entities WHERE is_archived = 0").all() as Array<Record<string, unknown>>;
  for (const row of entRows) {
    entityNameById.set(String(row.id), {
      name: String(row.name),
      type: row.type as MemoryAliasEntityType,
    });
  }

  const shortRows = db.prepare(`
    SELECT * FROM entity_aliases
    WHERE char_len <= 2 AND is_stopword = 0
    ORDER BY weight DESC, alias_text ASC
  `).all() as Array<Record<string, unknown>>;
  const longRows = db.prepare(`
    SELECT * FROM entity_aliases
    WHERE char_len >= 3 AND is_stopword = 0
    ORDER BY weight DESC, alias_text ASC
  `).all() as Array<Record<string, unknown>>;

  const shortAliases = shortRows.map(rowToAliasRecord);
  const longAliases = longRows.map(rowToAliasRecord);
  const allActiveAliases = [...longAliases, ...shortAliases].filter(
    (alias) => !alias.isStopword && alias.charLen >= alias.minTriggerLen,
  );

  const allKnownRows = db.prepare("SELECT alias_text FROM entity_aliases").all() as Array<Record<string, unknown>>;
  const knownAliasTexts = new Set(allKnownRows.map((r) => String(r.alias_text)));
  const knownSubstrings2To4 = buildKnownSubstrings2To4(knownAliasTexts);
  const trie = buildAliasTrie(allActiveAliases);

  const snapshot: AliasDbSnapshot = {
    versionKey: getDbVersionKey(db),
    entityNameById,
    allActiveAliases,
    trie,
    knownAliasTexts,
    knownSubstrings2To4,
  };
  aliasSnapshotCache.set(db, snapshot);
  return snapshot;
}

export interface AliasMatchResult {
  matchedEntityIds: string[];
  scoreByEntityId: Map<string, number>;
  trace: MemoryRetrievalTraceEntry[];
  unregisteredTerms: string[];
}

/**
 * 确定性四控制位别名检索 + 同自然段共现判定 + 短词回退扫描（char_len <= 2 走 idx_alias_short）
 */
export function matchAliasesInText(
  db: DatabaseSync,
  text: string,
  explicitEntityIds: readonly string[] = [],
): AliasMatchResult {
  const { entityNameById, allActiveAliases, trie, knownAliasTexts, knownSubstrings2To4 } = getAliasDbSnapshot(db);

  // 先用前缀 Trie 单趟扫描整段文本，筛选出实际出现过的别名（严格保持原排序），
  // 避免段落数 × 全书别名数的 O(P * A * L) 二次扫描
  const presentIndices = allActiveAliases.length > 0 && text.length > 0 ? scanTextWithAliasTrie(text, trie) : [];
  const presentAliases = presentIndices.map((idx) => allActiveAliases[idx]);

  const allParagraphs = text
    .split(/\r?\n+/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  const paragraphs = presentAliases.length > 0 ? allParagraphs : [];

  const bestTraceByEntity = new Map<string, MemoryRetrievalTraceEntry>();

  for (const para of paragraphs) {
    // 第一轮：找出本段内所有命中的非泛称别名（is_generic === 0 && require_cooccurrence === 0）
    const nonGenericHits: Array<{ alias: MemoryAliasRecord; matchedBy: "alias" | "short_alias_fallback" }> = [];
    const genericOrCooccurCandidates: Array<{ alias: MemoryAliasRecord; matchedBy: "alias" | "short_alias_fallback" }> = [];

    for (const alias of presentAliases) {
      if (!para.includes(alias.aliasText)) continue;
      const matchedBy: "alias" | "short_alias_fallback" = alias.charLen <= 2 ? "short_alias_fallback" : "alias";
      if (alias.isGeneric || alias.requireCooccurrence) {
        genericOrCooccurCandidates.push({ alias, matchedBy });
      } else {
        nonGenericHits.push({ alias, matchedBy });
      }
    }

    // 锚定本段内是否有非泛称命中
    const anchorHit = nonGenericHits[0] ?? null;

    // 记入所有非泛称命中
    for (const { alias, matchedBy } of nonGenericHits) {
      const cooccurred = nonGenericHits.some((other) => other.alias.entityId !== alias.entityId);
      const score = Number((alias.weight * (cooccurred ? 1.0 : 0.5)).toFixed(4));
      const entInfo = entityNameById.get(alias.entityId);
      const entry: MemoryRetrievalTraceEntry = {
        entityType: alias.entityType,
        entityId: alias.entityId,
        entityName: entInfo?.name ?? alias.aliasText,
        matchedBy,
        aliasText: alias.aliasText,
        cooccurrenceWith: cooccurred
          ? nonGenericHits.find((other) => other.alias.entityId !== alias.entityId)?.alias.aliasText ?? null
          : null,
        score,
        zone: "C",
      };
      const prev = bestTraceByEntity.get(alias.entityId);
      if (!prev || entry.score > prev.score) {
        bestTraceByEntity.set(alias.entityId, entry);
      }
    }

    // 泛称 / 强制共现别名：仅当本段存在非泛称命中时才触发
    if (anchorHit) {
      for (const { alias, matchedBy } of genericOrCooccurCandidates) {
        // 找一条同段非泛称别名作为共现锚点（优先非同一实体，若同实体也允许例如「沈砚」+「大人」）
        const anchor =
          nonGenericHits.find((h) => h.alias.entityId !== alias.entityId) ?? anchorHit;
        const score = Number((alias.weight * 1.0).toFixed(4));
        const entInfo = entityNameById.get(alias.entityId);
        const entry: MemoryRetrievalTraceEntry = {
          entityType: alias.entityType,
          entityId: alias.entityId,
          entityName: entInfo?.name ?? alias.aliasText,
          matchedBy,
          aliasText: alias.aliasText,
          cooccurrenceWith: anchor.alias.aliasText,
          score,
          zone: "C",
        };
        const prev = bestTraceByEntity.get(alias.entityId);
        if (!prev || entry.score > prev.score) {
          bestTraceByEntity.set(alias.entityId, entry);
        }
      }
    }
  }

  // 合并显式引用实体
  for (const eid of explicitEntityIds) {
    if (bestTraceByEntity.has(eid)) continue;
    const entInfo = entityNameById.get(eid);
    if (!entInfo) continue;
    bestTraceByEntity.set(eid, {
      entityType: entInfo.type,
      entityId: eid,
      entityName: entInfo.name,
      matchedBy: "explicit_ref",
      aliasText: entInfo.name,
      cooccurrenceWith: null,
      score: 1.0,
      zone: "C",
    });
  }

  const trace = [...bestTraceByEntity.values()].sort((a, b) =>
    b.score !== a.score ? b.score - a.score : a.entityId.localeCompare(b.entityId),
  );
  const scoreByEntityId = new Map<string, number>();
  for (const entry of trace) {
    scoreByEntityId.set(entry.entityId, entry.score);
  }
  const matchedEntityIds = trace.map((t) => t.entityId);
  const unregisteredTerms = detectUnregisteredTerms(text, knownAliasTexts, knownSubstrings2To4, allParagraphs);

  return {
    matchedEntityIds,
    scoreByEntityId,
    trace,
    unregisteredTerms,
  };
}
