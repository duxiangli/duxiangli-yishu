import { createHash } from "node:crypto"
import { ApiError } from "@/lib/api-utils"
import type { BackupPreferences } from "@/lib/backup-format"
import { sanitizeBackupPreferences } from "@/lib/backup-preferences"
import { decodeSecret } from "@/lib/secrets"
import { hashManifest } from "@/lib/provenance/hash"
import { preflightBackup, type BackupDiagnostics, type BackupIssue } from "@/lib/backup/preflight"
import { validAssetMetadata } from "@/lib/universe/asset-policy"
import { validAssetBytes } from "@/lib/universe/assets"
import type { AssetFile, BackupMemoryBookPayload, ProvenanceManifestData } from "@/lib/types"
import { validateMemoryBookBackups } from "@/lib/memory/ledger"
import { applySchemaMigrations, openBackupDatabase, SCHEMA_VERSION, type DB } from "./index"
import { invalidBackup } from "./backup-file"
import { GLOBAL_TABLES, TABLES, readRows, writeRows, type Row, type Rows, type Table } from "./backup-tables"

/**
 * 备份内容的校验闸门：任何一条不满足都整体拒绝，绝不「尽量导入」。
 *
 * 分三层：
 *   1. 表级：行写入的类型/列名校验（`writeRows`），外键与同书归属（`LINK_CHECKS`）；
 *   2. 字段级：JSON 形状与领域规则（`ROW_RULES`：审计 findings、存证哈希链、沙盒、批注、资产）；
 *   3. 资产级：base64 长度、元数据与真实字节的一致性。
 *
 * 校验手法统一是「先写进内存 scratch 库再查」——比在 JS 里重建关系网更可靠。
 */

export interface BackupAssetPayload {
  id: string
  dataBase64: string
}

export interface Snapshot {
  version: 1
  schema: number
  /** 文件自身的 Schema 版本；`schema` 是读入后升级到的目标版本。 */
  sourceSchema: number
  scope: "all" | "books"
  createdAt: string
  includesKeys: boolean
  preferences: BackupPreferences
  diagnostics: BackupDiagnostics
  rows: Rows
  assets: BackupAssetPayload[]
  memoryBooks?: BackupMemoryBookPayload[]
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value))
}

/** 把 preflight 的 issue 列表翻译成对外的 HTTP 语义。 */
export function backupValidationError(issues: BackupIssue[]): ApiError {
  const codes = new Set(issues.map((issue) => issue.code))
  if (codes.has("BACKUP_ARRAY_LIMIT_EXCEEDED")) {
    return new ApiError("备份内容超出安全上限", 422, { code: "BACKUP_LIMIT_EXCEEDED", errors: issues })
  }
  if (codes.has("BACKUP_FUTURE_SCHEMA")) {
    return new ApiError("此备份版本不受支持，请升级易书后重试", 409, { code: "BACKUP_UNSUPPORTED_SCHEMA", errors: issues })
  }
  return new ApiError("备份校验未通过", 400, { code: "BACKUP_INVALID", errors: issues })
}

/* ------------------------------------------------------------------ *
 * 第一层：表级关系
 * ------------------------------------------------------------------ */

/** 必须与主表同属一本书的 (子表, 外键, 主表) 组合。 */
const SAME_BOOK_LINKS: ReadonlyArray<readonly [Table, string, Table]> = [
  ["chapters", "volume_id", "volumes"],
  ["chapter_locks", "chapter_id", "chapters"],
  ["rag_chunks", "chapter_id", "chapters"],
  ["rag_vectors", "chunk_id", "rag_chunks"],
  ["volume_outlines", "volume_id", "volumes"],
  ["chapter_blueprints", "chapter_id", "chapters"],
  ["chapter_versions", "chapter_id", "chapters"],
  ["world_settings", "parent_id", "world_settings"],
  ["locations", "parent_id", "locations"],
  ["story_archives", "chapter_id", "chapters"],
  ["chat_sessions", "chapter_id", "chapters"],
  ["spark_notes", "chapter_id", "chapters"],
  ["migration_events", "character_id", "characters"],
  ["migration_events", "chapter_id", "chapters"],
  ["item_ledger_entries", "item_id", "story_items"],
  ["item_ledger_entries", "chapter_id", "chapters"],
  ["item_ledger_entries", "actor_character_id", "characters"],
  ["item_ledger_entries", "holder_character_id", "characters"],
  ["moodboard_cards", "moodboard_id", "moodboards"],
  ["moodboard_cards", "asset_id", "asset_files"],
  ["audit_reports", "chapter_id", "chapters"],
  ["provenance_manifests", "chapter_id", "chapters"],
  ["provenance_manifests", "version_id", "chapter_versions"],
  ["reader_comments", "chapter_id", "chapters"],
  ["story_sandboxes", "chapter_id", "chapters"],
  ["meme_usages", "chapter_id", "chapters"],
]

/** 单条 SQL 就能判定的关系规则；命中任意一行即拒绝。 */
const RELATION_CHECKS: ReadonlyArray<readonly [string, string]> = [
  [
    "universe 实体来源必须成对且指向同书实体",
    `SELECT 1 FROM universe_entities AS e WHERE
      (e.source_novel_id IS NULL) <> (e.source_entity_id IS NULL)
      OR (e.source_novel_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM universe_members AS m WHERE m.universe_id = e.universe_id AND m.novel_id = e.source_novel_id))
      OR (e.source_novel_id IS NOT NULL AND (
        (e.kind = 'character' AND NOT EXISTS (SELECT 1 FROM characters AS c WHERE c.id = e.source_entity_id AND c.novel_id = e.source_novel_id))
        OR (e.kind = 'location' AND NOT EXISTS (SELECT 1 FROM locations AS l WHERE l.id = e.source_entity_id AND l.novel_id = e.source_novel_id))
        OR (e.kind = 'world' AND NOT EXISTS (SELECT 1 FROM world_settings AS w WHERE w.id = e.source_entity_id AND w.novel_id = e.source_novel_id))
        OR (e.kind = 'item' AND NOT EXISTS (SELECT 1 FROM story_items AS i WHERE i.id = e.source_entity_id AND i.novel_id = e.source_novel_id))
        OR (e.kind = 'event' AND e.source_entity_id IS NOT NULL)
      )) LIMIT 1`,
  ],
  [
    "全局梗的使用记录不得跨书引用",
    `SELECT 1 FROM meme_usages AS usage JOIN memes AS meme ON meme.id = usage.meme_id
      WHERE meme.novel_id IS NOT NULL AND meme.novel_id <> usage.novel_id LIMIT 1`,
  ],
  ["闪念挂章时必须属于某本书", "SELECT 1 FROM spark_notes WHERE chapter_id IS NOT NULL AND novel_id IS NULL LIMIT 1"],
  [
    "迁徙事件的地点必须同书或同宇宙",
    `SELECT 1 FROM migration_events AS e JOIN map_locations AS l ON l.id = e.from_location_id OR l.id = e.to_location_id WHERE
      (l.novel_id IS NOT NULL AND l.novel_id <> e.novel_id)
      OR (l.universe_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM universe_members AS m WHERE m.universe_id = l.universe_id AND m.novel_id = e.novel_id))
      LIMIT 1`,
  ],
  [
    "道具的世界来源必须是同书的 item 类设定",
    `SELECT 1 FROM story_items AS i LEFT JOIN world_settings AS w ON w.id = i.source_world_id
      WHERE i.source_world_id IS NOT NULL AND (w.id IS NULL OR w.novel_id <> i.novel_id OR w.category <> 'item') LIMIT 1`,
  ],
  [
    "批注父子必须同书同章",
    `SELECT 1 FROM reader_comments AS child JOIN reader_comments AS parent ON child.parent_id = parent.id
      WHERE child.novel_id <> parent.novel_id OR child.chapter_id <> parent.chapter_id LIMIT 1`,
  ],
  [
    "沙盘分支父子必须同书同沙盘",
    `SELECT 1 FROM sandbox_branches AS child JOIN sandbox_branches AS parent ON child.parent_id = parent.id
      WHERE child.novel_id <> parent.novel_id OR child.sandbox_id <> parent.sandbox_id LIMIT 1`,
  ],
]

/** 沿 parent_id 往上走，遇到环即拒绝（地图与沙盘分支共用）。 */
function assertAcyclic(links: Map<string, string | null>): void {
  for (const start of links.keys()) {
    const seen = new Set<string>()
    let current: string | null = start
    while (current) {
      if (seen.has(current)) throw invalidBackup()
      seen.add(current)
      current = links.get(current) ?? null
    }
  }
}

function verifyMapLocations(db: DB): void {
  const maps = db.prepare("SELECT id,parent_id,novel_id,universe_id,source_location_id FROM map_locations").all() as Row[]
  const byId = new Map(maps.map((row) => [String(row.id), row]))
  const links = new Map<string, string | null>()
  for (const row of maps) {
    links.set(String(row.id), row.parent_id ? String(row.parent_id) : null)
    if (row.parent_id) {
      const parent = byId.get(String(row.parent_id))
      const sameOwner =
        parent &&
        String(row.novel_id ?? "") === String(parent.novel_id ?? "") &&
        String(row.universe_id ?? "") === String(parent.universe_id ?? "")
      if (!sameOwner) throw invalidBackup()
    }
    if (row.source_location_id) {
      const owned =
        row.novel_id &&
        db.prepare("SELECT 1 FROM locations WHERE id = ? AND novel_id = ?").get(row.source_location_id, row.novel_id) !== undefined
      if (!owned) throw invalidBackup()
    }
  }
  assertAcyclic(links)
}

function verifySandboxBranches(db: DB): void {
  const branches = db.prepare("SELECT id,parent_id FROM sandbox_branches").all() as Row[]
  assertAcyclic(new Map(branches.map((row) => [String(row.id), row.parent_id ? String(row.parent_id) : null])))
}

function verifyLinks(db: DB): void {
  if (db.prepare("PRAGMA foreign_key_check").get()) throw invalidBackup()
  // 同书归属：子表外键指向的主表行必须属于同一本书。
  for (const [table, field, target] of SAME_BOOK_LINKS) {
    const stray = db
      .prepare(
        `SELECT 1 FROM ${table} AS source JOIN ${target} AS target
         ON source.${field} = target.id WHERE source.novel_id <> target.novel_id LIMIT 1`,
      )
      .get()
    if (stray) throw invalidBackup()
  }
  for (const [, sql] of RELATION_CHECKS) if (db.prepare(sql).get()) throw invalidBackup()
  verifyMapLocations(db)
  verifySandboxBranches(db)
}

/* ------------------------------------------------------------------ *
 * 第二层：字段级规则
 * ------------------------------------------------------------------ */

/** 必须解析成数组的 JSON 列。 */
const JSON_ARRAY_FIELDS: ReadonlyArray<readonly [Table, readonly string[]]> = [
  ["novels", ["tags", "forbidden_words"]],
  ["universes", ["rules"]],
  ["audit_reports", ["findings"]],
  ["sandbox_branches", ["consequences"]],
  ["story_items", ["tags"]],
  ["moodboard_cards", ["tags"]],
  ["memes", ["tags"]],
  ["novel_outlines", ["subplots", "character_arcs", "world_rules", "hooks"]],
  ["volume_outlines", ["key_events", "foreshadow_plan"]],
  ["chapter_blueprints", ["scenes", "plot_points", "hooks"]],
  ["characters", ["aliases", "tags", "relations"]],
  ["locations", ["aliases", "tags"]],
  ["world_settings", ["tags"]],
  ["story_archives", ["character_states", "setting_states", "ledger", "timeline", "foreshadows", "conflicts"]],
  ["chat_messages", ["actions"]],
  ["codex_order", ["ids"]],
  ["providers", ["models"]],
]

const UUID_HASH = /^[a-f0-9]{64}$/
const HEX_HASH = /^[a-f0-9]{64}$/

function assertJsonArrays(rows: Rows): void {
  for (const [table, fields] of JSON_ARRAY_FIELDS) {
    for (const row of rows[table]) {
      for (const field of fields) if (!Array.isArray(JSON.parse(String(row[field])))) throw invalidBackup()
    }
  }
}

function assertUniverseDetails(rows: Rows): void {
  for (const row of rows.universe_entities) {
    if (!isRecord(JSON.parse(String(row.details)))) throw invalidBackup()
  }
}

function assertAssets(rows: Rows): void {
  for (const row of rows.asset_files) {
    const asset = assetOf(row)
    const metadataOk = validAssetMetadata({
      id: asset.id,
      mime: asset.mime,
      size: asset.size,
      sha256: asset.sha256,
      relativePath: asset.relativePath,
    })
    if (!metadataOk) throw invalidBackup()
    const edgeOk = (value: number | null) => value === null || (Number.isInteger(value) && value > 0 && value <= 20000)
    if (!edgeOk(asset.width) || !edgeOk(asset.height)) throw invalidBackup()
  }
}

const FINDING_KINDS = new Set(["continuity", "timeline", "foreshadow", "spoiler", "setting", "character"])
const FINDING_SEVERITIES = new Set(["info", "warning", "critical"])
const FINDING_STATUSES = new Set(["open", "resolved", "dismissed"])

function isValidFinding(finding: unknown): boolean {
  if (!isRecord(finding)) return false
  if (typeof finding.id !== "string") return false
  if (!FINDING_KINDS.has(String(finding.kind)) || !FINDING_SEVERITIES.has(String(finding.severity))) return false
  if (!FINDING_STATUSES.has(String(finding.status))) return false
  if (!Number.isInteger(finding.confidence) || Number(finding.confidence) < 0 || Number(finding.confidence) > 100) return false
  if (typeof finding.title !== "string" || finding.title.length > 500) return false
  if (!Array.isArray(finding.evidence) || finding.evidence.length > 20) return false
  return finding.evidence.every(
    (evidence) =>
      isRecord(evidence) &&
      typeof evidence.sourceId === "string" &&
      typeof evidence.quote === "string" &&
      evidence.quote.length <= 4000,
  )
}

function assertAuditReports(rows: Rows): void {
  for (const row of rows.audit_reports) {
    const findings = JSON.parse(String(row.findings))
    if (!Array.isArray(findings) || findings.length > 500 || !findings.every(isValidFinding)) throw invalidBackup()
  }
}

/** 存证：内容哈希、清单哈希与链式前驱三者必须自洽。 */
function assertProvenance(rows: Rows): void {
  const chains = new Map<string, Row[]>()
  for (const row of rows.provenance_manifests) {
    const manifest = JSON.parse(String(row.manifest)) as ProvenanceManifestData
    const contentText = String(row.content_text ?? "")
    const selfConsistent =
      isRecord(manifest) &&
      manifest.canonicalization === "yanfield-text-v1" &&
      manifest.hashAlgorithm === "SHA-256" &&
      UUID_HASH.test(String(row.content_hash)) &&
      createHash("sha256").update(contentText).digest("hex") === row.content_hash &&
      manifest.contentHash === row.content_hash &&
      hashManifest(manifest) === row.manifest_hash
    if (!selfConsistent) throw invalidBackup()
    const chainKey = `${row.novel_id}:${row.chapter_id}`
    chains.set(chainKey, [...(chains.get(chainKey) ?? []), row])
  }
  for (const chain of chains.values()) {
    let previous: string | null = null
    let sequence = 1
    for (const row of chain.sort((left, right) => Number(left.sequence) - Number(right.sequence))) {
      const manifest = JSON.parse(String(row.manifest)) as ProvenanceManifestData
      const linked =
        Number(row.sequence) === sequence &&
        String(row.previous_hash ?? "") === String(previous ?? "") &&
        manifest.previousHash === previous
      if (!linked) throw invalidBackup()
      previous = String(row.manifest_hash)
      sequence += 1
    }
  }
}

const ANCHOR_STATES = new Set(["valid", "stale"])
const COMMENT_STATUSES = new Set(["open", "resolved"])
const EXTERNAL_ID = /^[A-Za-z0-9_-]{1,120}$/

function assertReaderComments(rows: Rows): void {
  for (const row of rows.reader_comments) {
    const offsetsOk =
      Number.isInteger(row.start_offset) && Number.isInteger(row.end_offset) &&
      Number(row.start_offset) >= 0 && Number(row.end_offset) > Number(row.start_offset)
    const bodyOk = typeof row.body === "string" && row.body.length > 0 && row.body.length <= 4000
    const authorOk = typeof row.author_name === "string" && row.author_name.length > 0 && row.author_name.length <= 80
    const externalOk = row.external_id === null || (typeof row.external_id === "string" && EXTERNAL_ID.test(row.external_id))
    if (!offsetsOk || !bodyOk || !authorOk || !externalOk) throw invalidBackup()
    if (!HEX_HASH.test(String(row.content_hash))) throw invalidBackup()
    if (!ANCHOR_STATES.has(String(row.anchor_state)) || !COMMENT_STATUSES.has(String(row.status))) throw invalidBackup()
  }
}

function assertWritingDaily(rows: Rows): void {
  for (const row of rows.writing_daily) {
    const dated = typeof row.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(row.date)
    const counted = typeof row.words === "number" && Number.isInteger(row.words) && row.words >= 0
    if (typeof row.novel_id !== "string" || !row.novel_id || !dated || !counted) throw invalidBackup()
    if (typeof row.created_at !== "string" || typeof row.updated_at !== "string") throw invalidBackup()
  }
}

const SANDBOX_STATUSES = new Set(["draft", "running", "complete", "failed", "aborted"])
const BRANCH_STATUSES = new Set(["active", "selected", "discarded"])
const BRANCH_SOURCES = new Set(["roundtable", "model", "manual"])

function optionalFingerprint(value: unknown): boolean {
  return typeof value === "string" && (value === "" || HEX_HASH.test(value))
}

function assertSandboxes(rows: Rows): void {
  for (const row of rows.story_sandboxes) {
    const shapeOk =
      SANDBOX_STATUSES.has(String(row.status)) &&
      typeof row.title === "string" && row.title.length > 0 && row.title.length <= 120 &&
      typeof row.prompt === "string" && row.prompt.length > 0 && row.prompt.length <= 12000 &&
      typeof row.error === "string" && row.error.length <= 500 &&
      typeof row.context_snapshot === "string" && row.context_snapshot.length <= 40000 &&
      optionalFingerprint(row.input_fingerprint)
    if (!shapeOk) throw invalidBackup()
  }
  const selected = new Set<string>()
  for (const row of rows.sandbox_branches) {
    const consequences = JSON.parse(String(row.consequences))
    const shapeOk =
      BRANCH_STATUSES.has(String(row.status)) &&
      BRANCH_SOURCES.has(String(row.source)) &&
      typeof row.label === "string" && row.label.length > 0 && row.label.length <= 120 &&
      typeof row.premise === "string" && row.premise.length <= 4000 &&
      typeof row.recommendation === "string" && row.recommendation.length <= 2000 &&
      Array.isArray(consequences) && consequences.length <= 50 &&
      consequences.every((item) => typeof item === "string" && item.length > 0 && item.length <= 4000) &&
      optionalFingerprint(row.input_fingerprint)
    if (!shapeOk) throw invalidBackup()
    if (row.status !== "selected") continue
    // 一个沙盘只能有一条 selected 分支。
    const sandboxId = String(row.sandbox_id)
    if (selected.has(sandboxId)) throw invalidBackup()
    selected.add(sandboxId)
  }
}

function assertAgentRuns(rows: Rows): void {
  for (const row of rows.agent_runs) {
    const run = JSON.parse(String(row.data))
    const shapeOk =
      isRecord(run) &&
      run.id === row.id &&
      run.novelId === row.novel_id &&
      Array.isArray(run.steps) &&
      Array.isArray(run.references) &&
      Array.isArray(run.changes) &&
      run.steps.every((step: unknown) => isRecord(step)) &&
      run.changes.every(
        (change: unknown) => isRecord(change) && typeof change.id === "string" && isRecord(change.after),
      )
    if (!shapeOk) throw invalidBackup()
  }
}

function assertSettings(rows: Rows): void {
  for (const row of rows.app_settings) {
    if (row.key === "app" && !isRecord(JSON.parse(String(row.value)))) throw invalidBackup()
  }
}

/** 字段级校验按表登记；新增表只加一条，不改调度逻辑。 */
const ROW_RULES: ReadonlyArray<(rows: Rows) => void> = [
  assertJsonArrays,
  assertUniverseDetails,
  assertAssets,
  assertAuditReports,
  assertProvenance,
  assertReaderComments,
  assertWritingDaily,
  assertSandboxes,
  assertAgentRuns,
  assertSettings,
]

function verifyJson(rows: Rows): void {
  for (const rule of ROW_RULES) rule(rows)
}

/* ------------------------------------------------------------------ *
 * 资产
 * ------------------------------------------------------------------ */

/** 资产行 → 领域对象（读取侧与校验侧共用同一套转换）。 */
export function assetOf(row: Row): AssetFile {
  return {
    id: String(row.id),
    novelId: String(row.novel_id),
    name: String(row.name ?? ""),
    relativePath: String(row.relative_path ?? ""),
    mime: String(row.mime ?? ""),
    size: Number(row.size),
    sha256: String(row.sha256 ?? ""),
    width: row.width == null ? null : Number(row.width),
    height: row.height == null ? null : Number(row.height),
    createdAt: String(row.created_at ?? ""),
  }
}

function readAssetPayloads(value: Record<string, unknown>, source: Record<string, unknown>): BackupAssetPayload[] {
  const assetRows = Array.isArray(source.asset_files) ? (source.asset_files as Row[]) : []
  if (value.assets === undefined) {
    if (assetRows.length > 0) throw invalidBackup()
    return []
  }
  if (!Array.isArray(value.assets) || value.assets.length !== assetRows.length) throw invalidBackup()

  const byId = new Map(assetRows.map((row) => [String(row.id), assetOf(row)]))
  const seen = new Set<string>()
  const payloads: BackupAssetPayload[] = []
  for (const item of value.assets) {
    if (!isRecord(item) || typeof item.id !== "string" || typeof item.dataBase64 !== "string") throw invalidBackup()
    if (seen.has(item.id)) throw invalidBackup()
    const asset = byId.get(item.id)
    if (!asset) throw invalidBackup()
    if (!validAssetMetadata({ id: asset.id, mime: asset.mime, size: asset.size, sha256: asset.sha256, relativePath: asset.relativePath })) {
      throw invalidBackup()
    }
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(item.dataBase64) || item.dataBase64.length > 7_000_000) throw invalidBackup()
    if (!validAssetBytes(asset, Buffer.from(item.dataBase64, "base64"))) throw invalidBackup()
    seen.add(item.id)
    payloads.push({ id: item.id, dataBase64: item.dataBase64 })
  }
  return payloads
}

/* ------------------------------------------------------------------ *
 * 入口：把磁盘上的 JSON 变成可信的 Snapshot
 * ------------------------------------------------------------------ */

/** 先在 scratch 库里把全部行写一遍，再跑关系与字段校验；能写进去才有资格谈内容。 */
function materialize(source: Rows, value: Record<string, unknown>): Rows {
  const older = Number(value.schema) < SCHEMA_VERSION
  const scratch = openBackupDatabase()
  try {
    scratch.exec("BEGIN; PRAGMA defer_foreign_keys = ON")
    for (const table of TABLES) {
      const rows = source[table] ?? (older ? [] : undefined)
      if (!Array.isArray(rows)) throw invalidBackup()
      const bookScopeViolation =
        value.scope === "books" &&
        ((GLOBAL_TABLES.has(table) && rows.length > 0) ||
          (table === "prompt_presets" && rows.some((row) => row?.novel_id == null)))
      if (bookScopeViolation) throw invalidBackup()
      if (table === "providers" && !value.includesKeys && rows.some((row) => row?.api_key)) throw invalidBackup()
      writeRows(scratch, table, rows, older)
    }
    if (older) applySchemaMigrations(scratch, Number(value.schema))
    verifyLinks(scratch)
    scratch.exec("COMMIT")
    return readRows(scratch, null, Boolean(value.includesKeys), false)
  } finally {
    scratch.close()
  }
}

export function readSnapshot(value: unknown, encrypted: boolean): Snapshot {
  if (!isRecord(value) || value.version !== 1) throw invalidBackup()
  if (typeof value.schema !== "number" || !Number.isInteger(value.schema) || value.schema < 1) throw invalidBackup()
  if (value.schema > SCHEMA_VERSION) {
    throw backupValidationError([
      {
        code: "BACKUP_FUTURE_SCHEMA",
        path: "meta.schema",
        message: "backup schema is newer than supported version",
        actual: String(value.schema),
        supportedMax: SCHEMA_VERSION,
      },
    ])
  }
  const metaOk =
    isRecord(value.rows) &&
    (value.scope === "all" || value.scope === "books") &&
    typeof value.createdAt === "string" &&
    Number.isFinite(Date.parse(value.createdAt)) &&
    typeof value.includesKeys === "boolean" &&
    // 带密钥只允许出现在「加密的整库备份」里。
    (!value.includesKeys || (encrypted && value.scope === "all"))
  if (!metaOk) throw invalidBackup()

  const preflight = preflightBackup(value, { targetSchema: SCHEMA_VERSION })
  if (preflight.blockingErrors.length) throw backupValidationError(preflight.blockingErrors)

  const declared = preflight.rows as Rows
  if (Object.keys(declared).some((name) => !(TABLES as readonly string[]).includes(name))) throw invalidBackup()

  const backupKeys = new Map<string, string>()
  if (value.includesKeys) {
    for (const row of declared.providers ?? []) {
      if (!isRecord(row) || typeof row.id !== "string") continue
      const key = decodeSecret(String(row.api_key ?? ""))
      if (key) backupKeys.set(row.id, key)
    }
  }

  const assets = readAssetPayloads(value, declared)
  let rows: Rows
  try {
    rows = materialize(declared, value)
  } catch {
    throw invalidBackup()
  }
  if (value.includesKeys) rows.providers = rows.providers.map((row) => ({ ...row, api_key: backupKeys.get(String(row.id)) ?? "" }))
  try {
    verifyJson(rows)
  } catch {
    // 字段级规则里的 JSON.parse 失败与「形状不对」对外都是同一个语义。
    throw invalidBackup()
  }
  if (value.scope === "books" && rows.novels.length === 0) throw invalidBackup()

  let memoryBooks: Snapshot["memoryBooks"]
  try {
    memoryBooks = validateMemoryBookBackups(value.memoryBooks, new Set(rows.novels.map((row) => String(row.id))))
  } catch {
    // 记忆库文件路径/形状不合法与内容损坏是同一类问题：整体拒绝。
    throw invalidBackup()
  }

  const novelIds = rows.novels.map((row) => String(row.id))
  return {
    version: 1,
    schema: SCHEMA_VERSION,
    sourceSchema: Number(value.schema),
    scope: value.scope as "all" | "books",
    createdAt: String(value.createdAt),
    includesKeys: Boolean(value.includesKeys),
    rows,
    assets,
    memoryBooks,
    diagnostics: {
      migrationSteps: preflight.migrationSteps,
      migratable: preflight.migratable,
      repairs: preflight.repairs,
      warnings: preflight.warnings,
    },
    preferences: sanitizeBackupPreferences(value.preferences, novelIds, value.scope === "all"),
  }
}
