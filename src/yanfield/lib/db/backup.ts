import { createHash, randomUUID } from "node:crypto"
import { chmodSync, closeSync, existsSync, openSync, rmSync, unlinkSync } from "node:fs"
import path from "node:path"
import { DatabaseSync, type SQLInputValue } from "node:sqlite"
import { ApiError } from "@/lib/api-utils"
import type { BackupImportResult, BackupPreferences, BackupPreview } from "@/lib/backup-format"
import type { AgentRun } from "@/lib/ai/agent/types"
import type { AiAction } from "@/lib/types"
import { uid } from "@/lib/ui/cn"
import { applySchemaMigrations, bumpWorkspaceRevision, getDb, getDbPath, openBackupDatabase, SCHEMA_VERSION, tx, type DB } from "./index"
import { invalidBackup } from "./backup-file"
import { remapId, restoreActions, restoreAgentRun, restoreRelations, restoreReviewFindings, restoreUniverseDetails } from "./backup-references"
import { sanitizeBackupPreferences, remapBackupPreferences } from "@/lib/backup-preferences"
import { decodeSecret } from "@/lib/secrets"
import { getProviderSecret, setProviderSecret } from "@/lib/secrets/store"
import { assetRelativePath, validAssetMetadata } from "@/lib/universe/asset-policy"
import { assetBytesForBackup, removeAssetFiles, restoreAssetBytes, validAssetBytes } from "@/lib/universe/assets"
import { listAllAssets } from "@/lib/universe/repo"
import type { AssetFile, BackupMemoryBookPayload, ProvenanceManifestData } from "@/lib/types"
import { hashManifest } from "@/lib/provenance/hash"
import { preflightBackup, type BackupDiagnostics, type BackupIssue } from "@/lib/backup/preflight"
import { sanitizeMcpServersForBackup } from "@/lib/mcp/config"
import { activateRestoreAssets, compensateRestoreJournal, completeRestoreJournal, createRestoreJournal, moveDirectory, type RestoreAssetRow, type RestoreJournal } from "@/lib/backup/recovery-transaction"
import { booksRootDir, closeAllBookMemoryDbs } from "@/lib/memory/db"
import { collectMemoryBookBackups, remapMemoryBookBackup, validateMemoryBookBackups, writeMemoryBookFilesAndRebuild } from "@/lib/memory/ledger"

type Cell = string | number | null
type Row = Record<string, Cell>
type Rows = Record<Table, Row[]>
type Column = { name: string; type: "TEXT" | "INTEGER" | "REAL"; pk: number; notnull: number }

// Parent tables precede dependents. Book scope follows the owning novel even for chat messages.
const tables = [
  "novels", "universes", "volumes", "chapters", "memes", "meme_subscriptions", "chapter_locks", "writing_daily", "story_sandboxes", "sandbox_branches", "reader_comments", "rag_chunks", "rag_vectors", "chapter_versions", "provenance_manifests", "novel_outlines", "volume_outlines", "chapter_blueprints",
  "characters", "world_settings", "locations", "foreshadows", "story_archives", "audit_reports",
  "universe_members", "universe_entities", "map_locations", "migration_events", "story_items", "item_ledger_entries",
  "moodboards", "asset_files", "moodboard_cards", "chat_sessions",
  "chat_messages", "spark_notes", "prompt_presets", "ai_logs", "agent_runs", "meme_usages", "codex_order",
  "providers", "app_settings", "word_snapshots",
] as const
type Table = typeof tables[number]
const globalTables = new Set<Table>(["providers", "app_settings", "word_snapshots"])

export interface BackupAssetPayload {
  id: string
  dataBase64: string
}

interface Snapshot {
  version: 1
  schema: number
  /** 文件自身的 Schema 版本；schema 是读入后升级到的目标版本。 */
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

function object(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value))
}

function backupValidationError(issues: BackupIssue[]): ApiError {
  const codes = new Set(issues.map((item) => item.code))
  if (codes.has("BACKUP_ARRAY_LIMIT_EXCEEDED")) {
    return new ApiError("备份内容超出安全上限", 422, { code: "BACKUP_LIMIT_EXCEEDED", errors: issues })
  }
  if (codes.has("BACKUP_FUTURE_SCHEMA")) {
    return new ApiError("此备份版本不受支持，请升级易书后重试", 409, { code: "BACKUP_UNSUPPORTED_SCHEMA", errors: issues })
  }
  return new ApiError("备份校验未通过", 400, { code: "BACKUP_INVALID", errors: issues })
}

function columns(db: DB, table: Table): Column[] {
  return db.prepare(`PRAGMA table_info(${table})`).all() as unknown as Column[]
}

function collect(db: DB, novelIds: string[] | null, includesKeys: boolean, readVault = true): Rows {
  const ids = novelIds === null ? [] : [JSON.stringify(novelIds)]
  const selected = "SELECT value FROM json_each(?)"
  const rows = Object.fromEntries(tables.map(table => {
    if (novelIds && globalTables.has(table)) return [table, []]
    const selectedUniverses = `SELECT universe_id FROM universe_members WHERE novel_id IN (${selected})`
    const filter = novelIds === null ? "" : table === "novels" ? `WHERE id IN (${selected})` :
      table === "universes" ? `WHERE id IN (${selectedUniverses})` :
        table === "universe_entities" ? `WHERE universe_id IN (${selectedUniverses})` :
          table === "map_locations" ? `WHERE novel_id IN (${selected}) OR universe_id IN (${selectedUniverses})` :
            table === "memes" ? `WHERE novel_id IN (${selected}) OR (novel_id IS NULL AND id IN (SELECT meme_id FROM meme_usages WHERE novel_id IN (${selected})))` :
              table === "chat_messages" ? `WHERE session_id IN (SELECT id FROM chat_sessions WHERE novel_id IN (${selected}))` :
                `WHERE novel_id IN (${selected})`
    // rowid retains the insertion order of rows with equal timestamps (chat history, for example).
    const fields = table === "providers" && !includesKeys
      ? columns(db, table).map(({ name }) => name === "api_key" ? "'' AS api_key" : name).join(",")
      : "*"
    const params = novelIds && (table === "map_locations" || table === "memes") ? [...ids, ...ids] : ids
    return [table, db.prepare(`SELECT ${fields} FROM ${table} ${filter} ORDER BY rowid`).all(...params)]
  })) as Rows
  // Backups carry portable plaintext keys, never machine-bound ciphertext.
  if (includesKeys) {
    rows.providers = rows.providers.map(row => ({
      ...row,
      api_key: (readVault ? getProviderSecret(String(row.id)) : undefined) ?? decodeSecret(String(row.api_key ?? "")),
    }))
  }
  rows.app_settings = rows.app_settings.map((row) => {
    if (row.key !== "mcpServers") return row
    try {
      return { ...row, value: JSON.stringify(sanitizeMcpServersForBackup(JSON.parse(String(row.value)))) }
    } catch {
      return { ...row, value: "[]" }
    }
  })
  return rows
}

export function selectBackupBooks(value: unknown): string[] {
  if (!Array.isArray(value) || !value.length || value.some(id => typeof id !== "string" || !id || id.length > 160)) {
    throw new ApiError("请至少选择一部作品")
  }
  return [...new Set(value)]
}

function backupAsset(row: Row): AssetFile {
  return {
    id: String(row.id), novelId: String(row.novel_id), name: String(row.name ?? ""), relativePath: String(row.relative_path ?? ""),
    mime: String(row.mime ?? ""), size: Number(row.size), sha256: String(row.sha256 ?? ""),
    width: row.width == null ? null : Number(row.width), height: row.height == null ? null : Number(row.height), createdAt: String(row.created_at ?? ""),
  }
}

export async function createSnapshot(novelIds: string[] | null, includesKeys: boolean, preferences: unknown): Promise<Snapshot> {
  const rows = tx(() => collect(getDb(), novelIds, includesKeys))
  if (novelIds && rows.novels.length !== novelIds.length) throw new ApiError("部分作品已不存在，请刷新后重试", 404)
  const assets: BackupAssetPayload[] = []
  for (const row of rows.asset_files) {
    const dataBase64 = await assetBytesForBackup(backupAsset(row))
    if (!dataBase64) throw new ApiError("资产文件缺失或损坏，无法生成备份", 500)
    assets.push({ id: String(row.id), dataBase64 })
  }
  const memoryBooks = collectMemoryBookBackups(rows.novels.map(row => String(row.id)))
  return {
    version: 1,
    schema: SCHEMA_VERSION,
    sourceSchema: SCHEMA_VERSION,
    scope: novelIds === null ? "all" : "books",
    createdAt: new Date().toISOString(),
    includesKeys,
    preferences: sanitizeBackupPreferences(preferences, rows.novels.map(row => String(row.id)), novelIds === null),
    diagnostics: { migrationSteps: 0, migratable: true, repairs: [], warnings: [] },
    rows,
    assets,
    memoryBooks,
  }
}

function insertRows(db: DB, table: Table, rows: Row[], allowDefaults = false): void {
  if (table === "providers") {
    rows = rows.map(row => object(row) ? { ...row, api_key: "" } : row)
  }
  const definitions = columns(db, table)
  const names = new Set(definitions.map(column => column.name))
  const statements = new Map<string, ReturnType<DB["prepare"]>>()
  for (const row of rows) {
    if (!object(row) || Object.keys(row).some(name => !names.has(name))) throw invalidBackup()
    const present = definitions.filter(column => Object.hasOwn(row, column.name))
    if (!allowDefaults && present.length !== definitions.length) throw invalidBackup()
    const fields = present.map(column => column.name).join(",")
    let statement = statements.get(fields)
    if (!statement) {
      statement = db.prepare(`INSERT INTO ${table} (${fields}) VALUES (${present.map(() => "?").join(",")})`)
      statements.set(fields, statement)
    }
    const values: SQLInputValue[] = present.map(({ name, type, pk, notnull }) => {
      const value = row[name]
      if (value === null && !pk && !notnull) return value
      if (type === "TEXT" && typeof value === "string" && (!pk || value.length > 0)) return value
      if (type === "INTEGER" && typeof value === "number" && Number.isSafeInteger(value)) return value
      if (type === "REAL" && typeof value === "number" && Number.isFinite(value)) return value
      throw invalidBackup()
    })
    statement.run(...values)
  }
}

const scopedLinks = [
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
] as const

function verifyLinks(db: DB): void {
  if (db.prepare("PRAGMA foreign_key_check").get()) throw invalidBackup()
  for (const [table, field, target] of scopedLinks) {
    const invalid = db.prepare(`SELECT 1 FROM ${table} AS source JOIN ${target} AS target
      ON source.${field} = target.id WHERE source.novel_id <> target.novel_id LIMIT 1`).get()
    if (invalid) throw invalidBackup()
  }
  if (db.prepare(`SELECT 1 FROM meme_usages AS usage JOIN memes AS meme ON meme.id = usage.meme_id
    WHERE meme.novel_id IS NOT NULL AND meme.novel_id <> usage.novel_id LIMIT 1`).get()) throw invalidBackup()
  if (db.prepare("SELECT 1 FROM spark_notes WHERE chapter_id IS NOT NULL AND novel_id IS NULL LIMIT 1").get()) throw invalidBackup()
  const invalidEntitySource = db.prepare(`SELECT 1 FROM universe_entities AS e WHERE
    (e.source_novel_id IS NULL) <> (e.source_entity_id IS NULL)
    OR (e.source_novel_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM universe_members AS m WHERE m.universe_id = e.universe_id AND m.novel_id = e.source_novel_id))
    OR (e.source_novel_id IS NOT NULL AND (
      (e.kind = 'character' AND NOT EXISTS (SELECT 1 FROM characters AS c WHERE c.id = e.source_entity_id AND c.novel_id = e.source_novel_id))
      OR (e.kind = 'location' AND NOT EXISTS (SELECT 1 FROM locations AS l WHERE l.id = e.source_entity_id AND l.novel_id = e.source_novel_id))
      OR (e.kind = 'world' AND NOT EXISTS (SELECT 1 FROM world_settings AS w WHERE w.id = e.source_entity_id AND w.novel_id = e.source_novel_id))
      OR (e.kind = 'item' AND NOT EXISTS (SELECT 1 FROM story_items AS i WHERE i.id = e.source_entity_id AND i.novel_id = e.source_novel_id))
      OR (e.kind = 'event' AND e.source_entity_id IS NOT NULL)
    )) LIMIT 1`).get()
  if (invalidEntitySource) throw invalidBackup()
  const maps = db.prepare("SELECT id,parent_id,novel_id,universe_id,source_location_id FROM map_locations").all() as Row[]
  const mapById = new Map(maps.map(row => [String(row.id), row]))
  for (const row of maps) {
    if (row.parent_id) {
      const parent = mapById.get(String(row.parent_id))
      if (!parent || String(row.novel_id ?? "") !== String(parent.novel_id ?? "") || String(row.universe_id ?? "") !== String(parent.universe_id ?? "")) throw invalidBackup()
    }
    if (row.source_location_id && (!row.novel_id || db.prepare("SELECT 1 FROM locations WHERE id = ? AND novel_id = ?").get(row.source_location_id, row.novel_id) === undefined)) throw invalidBackup()
    const seen = new Set<string>()
    let current: string | null = String(row.id)
    while (current) {
      if (seen.has(current)) throw invalidBackup()
      seen.add(current)
      current = mapById.get(current)?.parent_id ? String(mapById.get(current)!.parent_id) : null
    }
  }
  const invalidMigrationMap = db.prepare(`SELECT 1 FROM migration_events AS e JOIN map_locations AS l ON l.id = e.from_location_id OR l.id = e.to_location_id WHERE
    (l.novel_id IS NOT NULL AND l.novel_id <> e.novel_id)
    OR (l.universe_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM universe_members AS m WHERE m.universe_id = l.universe_id AND m.novel_id = e.novel_id))
    LIMIT 1`).get()
  if (invalidMigrationMap) throw invalidBackup()
  if (db.prepare(`SELECT 1 FROM story_items AS i LEFT JOIN world_settings AS w ON w.id = i.source_world_id
    WHERE i.source_world_id IS NOT NULL AND (w.id IS NULL OR w.novel_id <> i.novel_id OR w.category <> 'item') LIMIT 1`).get()) throw invalidBackup()
  if (db.prepare(`SELECT 1 FROM reader_comments AS child JOIN reader_comments AS parent ON child.parent_id = parent.id
    WHERE child.novel_id <> parent.novel_id OR child.chapter_id <> parent.chapter_id LIMIT 1`).get()) throw invalidBackup()
  if (db.prepare(`SELECT 1 FROM sandbox_branches AS child JOIN sandbox_branches AS parent ON child.parent_id = parent.id
    WHERE child.novel_id <> parent.novel_id OR child.sandbox_id <> parent.sandbox_id LIMIT 1`).get()) throw invalidBackup()
  const branches = db.prepare("SELECT id,parent_id FROM sandbox_branches").all() as Row[]
  const branchParents = new Map(branches.map((row) => [String(row.id), row.parent_id ? String(row.parent_id) : null]))
  for (const branch of branches) {
    const seen = new Set<string>()
    let current: string | null = String(branch.id)
    while (current) {
      if (seen.has(current)) throw invalidBackup()
      seen.add(current)
      current = branchParents.get(current) ?? null
    }
  }
}

const jsonArrays: Partial<Record<Table, string[]>> = {
  novels: ["tags", "forbidden_words"],
  universes: ["rules"],
  audit_reports: ["findings"],
  sandbox_branches: ["consequences"],
  story_items: ["tags"],
  moodboard_cards: ["tags"],
  memes: ["tags"],
  novel_outlines: ["subplots", "character_arcs", "world_rules", "hooks"],
  volume_outlines: ["key_events", "foreshadow_plan"],
  chapter_blueprints: ["scenes", "plot_points", "hooks"],
  characters: ["aliases", "tags", "relations"],
  locations: ["aliases", "tags"],
  world_settings: ["tags"],
  story_archives: ["character_states", "setting_states", "ledger", "timeline", "foreshadows", "conflicts"],
  chat_messages: ["actions"],
  codex_order: ["ids"],
  providers: ["models"],
}

function verifyJson(rows: Rows): void {
  for (const [table, fields] of Object.entries(jsonArrays) as [Table, string[]][]) {
    for (const row of rows[table]) {
      for (const field of fields) if (!Array.isArray(JSON.parse(String(row[field])))) throw invalidBackup()
    }
  }
  for (const row of rows.universe_entities) {
    const details = JSON.parse(String(row.details))
    if (!object(details)) throw invalidBackup()
  }
  for (const row of rows.asset_files) {
    const asset = backupAsset(row)
    if (!validAssetMetadata({ id: asset.id, mime: asset.mime, size: asset.size, sha256: asset.sha256, relativePath: asset.relativePath })) throw invalidBackup()
    if ((asset.width !== null && (!Number.isInteger(asset.width) || asset.width <= 0 || asset.width > 20000))
      || (asset.height !== null && (!Number.isInteger(asset.height) || asset.height <= 0 || asset.height > 20000))) throw invalidBackup()
  }
  for (const row of rows.audit_reports) {
    const findings = JSON.parse(String(row.findings))
    if (!Array.isArray(findings) || findings.length > 500 || findings.some((finding) => !object(finding)
      || typeof finding.id !== "string" || !["continuity", "timeline", "foreshadow", "spoiler", "setting", "character"].includes(String(finding.kind))
      || !["info", "warning", "critical"].includes(String(finding.severity))
      || !["open", "resolved", "dismissed"].includes(String(finding.status))
      || !Number.isInteger(finding.confidence) || Number(finding.confidence) < 0 || Number(finding.confidence) > 100
      || typeof finding.title !== "string" || finding.title.length > 500
      || !Array.isArray(finding.evidence) || finding.evidence.length > 20
      || finding.evidence.some((evidence) => !object(evidence) || typeof evidence.sourceId !== "string" || typeof evidence.quote !== "string" || evidence.quote.length > 4000))) throw invalidBackup()
  }
  const provenanceChains = new Map<string, Row[]>()
  for (const row of rows.provenance_manifests) {
    const manifest = JSON.parse(String(row.manifest)) as ProvenanceManifestData
    const contentText = String(row.content_text ?? "")
    if (!object(manifest) || manifest.canonicalization !== "yanfield-text-v1" || manifest.hashAlgorithm !== "SHA-256"
      || !/^[a-f0-9]{64}$/.test(String(row.content_hash)) || createHash("sha256").update(contentText).digest("hex") !== row.content_hash
      || manifest.contentHash !== row.content_hash || hashManifest(manifest) !== row.manifest_hash) throw invalidBackup()
    const key = `${row.novel_id}:${row.chapter_id}`
    provenanceChains.set(key, [...(provenanceChains.get(key) ?? []), row])
  }
  for (const chain of provenanceChains.values()) {
    let previousHash: string | null = null
    let sequence = 1
    for (const row of chain.sort((a, b) => Number(a.sequence) - Number(b.sequence))) {
      const manifest = JSON.parse(String(row.manifest)) as ProvenanceManifestData
      if (Number(row.sequence) !== sequence || String(row.previous_hash ?? "") !== String(previousHash ?? "") || manifest.previousHash !== previousHash) throw invalidBackup()
      previousHash = String(row.manifest_hash)
      sequence += 1
    }
  }
  for (const row of rows.reader_comments) {
    if (!Number.isInteger(row.start_offset) || !Number.isInteger(row.end_offset) || Number(row.start_offset) < 0 || Number(row.end_offset) <= Number(row.start_offset)
      || typeof row.body !== "string" || !row.body || row.body.length > 4000
      || typeof row.author_name !== "string" || !row.author_name || row.author_name.length > 80
      || (row.external_id !== null && (typeof row.external_id !== "string" || !/^[A-Za-z0-9_-]{1,120}$/.test(row.external_id)))
      || !/^[a-f0-9]{64}$/.test(String(row.content_hash))
      || !["valid", "stale"].includes(String(row.anchor_state))
      || !["open", "resolved"].includes(String(row.status))) throw invalidBackup()
  }
  for (const row of rows.writing_daily) {
    if (typeof row.novel_id !== "string" || !row.novel_id || typeof row.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(row.date)
      || typeof row.words !== "number" || !Number.isInteger(row.words) || row.words < 0 || typeof row.created_at !== "string" || typeof row.updated_at !== "string") throw invalidBackup()
  }
  for (const row of rows.story_sandboxes) {
    if (!["draft", "running", "complete", "failed", "aborted"].includes(String(row.status))
      || typeof row.title !== "string" || !row.title || row.title.length > 120
      || typeof row.prompt !== "string" || !row.prompt || row.prompt.length > 12000
      || typeof row.error !== "string" || row.error.length > 500
      || typeof row.context_snapshot !== "string" || row.context_snapshot.length > 40000
      || typeof row.input_fingerprint !== "string" || (row.input_fingerprint && !/^[a-f0-9]{64}$/.test(row.input_fingerprint))) throw invalidBackup()
  }
  const selectedBranches = new Set<string>()
  for (const row of rows.sandbox_branches) {
    const consequences = JSON.parse(String(row.consequences))
    if (!["active", "selected", "discarded"].includes(String(row.status)) || !["roundtable", "model", "manual"].includes(String(row.source))
      || typeof row.label !== "string" || !row.label || row.label.length > 120
      || typeof row.premise !== "string" || row.premise.length > 4000
      || typeof row.recommendation !== "string" || row.recommendation.length > 2000
      || !Array.isArray(consequences) || consequences.length > 50 || consequences.some((item) => typeof item !== "string" || !item || item.length > 4000)
      || typeof row.input_fingerprint !== "string" || (row.input_fingerprint && !/^[a-f0-9]{64}$/.test(row.input_fingerprint))) throw invalidBackup()
    if (row.status === "selected") {
      const sandboxId = String(row.sandbox_id)
      if (selectedBranches.has(sandboxId)) throw invalidBackup()
      selectedBranches.add(sandboxId)
    }
  }
  for (const row of rows.agent_runs) {
    const run = JSON.parse(String(row.data))
    if (!object(run) || run.id !== row.id || run.novelId !== row.novel_id ||
      !Array.isArray(run.steps) || !Array.isArray(run.references) || !Array.isArray(run.changes) ||
      run.steps.some(step => !object(step)) ||
      run.changes.some(change => !object(change) || typeof change.id !== "string" || !object(change.after))) throw invalidBackup()
  }
  for (const row of rows.app_settings) {
    if (row.key === "app" && !object(JSON.parse(String(row.value)))) throw invalidBackup()
  }
}

function readAssetPayloads(value: Record<string, unknown>, source: Record<string, unknown>): BackupAssetPayload[] {
  const rows = Array.isArray(source.asset_files) ? source.asset_files as Row[] : []
  if (value.assets === undefined) {
    if (rows.length) throw invalidBackup()
    return []
  }
  if (!Array.isArray(value.assets) || value.assets.length !== rows.length) throw invalidBackup()
  const byId = new Map(rows.map(row => [String(row.id), backupAsset(row)]))
  const seen = new Set<string>()
  const assets: BackupAssetPayload[] = []
  for (const item of value.assets) {
    if (!object(item) || typeof item.id !== "string" || typeof item.dataBase64 !== "string" || seen.has(item.id)) throw invalidBackup()
    const asset = byId.get(item.id)
    if (!asset || !validAssetMetadata({ id: asset.id, mime: asset.mime, size: asset.size, sha256: asset.sha256, relativePath: asset.relativePath })) throw invalidBackup()
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(item.dataBase64) || item.dataBase64.length > 7_000_000) throw invalidBackup()
    const bytes = Buffer.from(item.dataBase64, "base64")
    if (!validAssetBytes(asset, bytes)) throw invalidBackup()
    seen.add(item.id)
    assets.push({ id: item.id, dataBase64: item.dataBase64 })
  }
  return assets
}

export function readSnapshot(value: unknown, encrypted: boolean): Snapshot {
  if (!object(value) || value.version !== 1 || typeof value.schema !== "number" || !Number.isInteger(value.schema) || value.schema < 1) {
    throw invalidBackup()
  }
  if (value.schema > SCHEMA_VERSION) {
    throw backupValidationError([{
      code: "BACKUP_FUTURE_SCHEMA",
      path: "meta.schema",
      message: "backup schema is newer than supported version",
      actual: String(value.schema),
      supportedMax: SCHEMA_VERSION,
    }])
  }
  if (!object(value.rows) || (value.scope !== "all" && value.scope !== "books") ||
    typeof value.createdAt !== "string" || !Number.isFinite(Date.parse(value.createdAt)) ||
    typeof value.includesKeys !== "boolean" || (value.includesKeys && (!encrypted || value.scope !== "all"))) {
    throw invalidBackup()
  }
  const preflight = preflightBackup(value, { targetSchema: SCHEMA_VERSION })
  if (preflight.blockingErrors.length) throw backupValidationError(preflight.blockingErrors)
  const source = preflight.rows as Rows
  const backupKeys = new Map<string, string>()
  if (value.includesKeys) {
    for (const row of source.providers ?? []) {
      if (!object(row) || typeof row.id !== "string") continue
      const key = decodeSecret(String(row.api_key ?? ""))
      if (key) backupKeys.set(row.id, key)
    }
  }
  const older = value.schema < SCHEMA_VERSION
  if (Object.keys(source).some(name => !tables.includes(name as Table))) throw invalidBackup()
  const assets = readAssetPayloads(value, source)
  const scratch = openBackupDatabase()
  try {
    scratch.exec("BEGIN; PRAGMA defer_foreign_keys = ON")
    for (const table of tables) {
      const rows = source[table] ?? (older ? [] : undefined)
      if (!Array.isArray(rows)) throw invalidBackup()
      if (value.scope === "books" && (globalTables.has(table) && rows.length || table === "prompt_presets" && rows.some(row => row?.novel_id == null))) {
        throw invalidBackup()
      }
      if (table === "providers" && !value.includesKeys && rows.some(row => row?.api_key)) throw invalidBackup()
      insertRows(scratch, table, rows, older)
    }
    if (older) applySchemaMigrations(scratch, value.schema)
    verifyLinks(scratch)
    scratch.exec("COMMIT")
    const rows = collect(scratch, null, value.includesKeys, false)
    if (value.includesKeys) {
      rows.providers = rows.providers.map(row => ({ ...row, api_key: backupKeys.get(String(row.id)) ?? "" }))
    }
    verifyJson(rows)
    if (value.scope === "books" && !rows.novels.length) throw invalidBackup()
    const memoryBooks = validateMemoryBookBackups(value.memoryBooks, new Set(rows.novels.map(row => String(row.id))))
    return {
      version: 1, schema: SCHEMA_VERSION, sourceSchema: value.schema, scope: value.scope, createdAt: value.createdAt,
      includesKeys: value.includesKeys, rows, assets, memoryBooks,
      diagnostics: {
        migrationSteps: preflight.migrationSteps,
        migratable: preflight.migratable,
        repairs: preflight.repairs,
        warnings: preflight.warnings,
      },
      preferences: sanitizeBackupPreferences(value.preferences, rows.novels.map(row => String(row.id)), value.scope === "all"),
    }
  } catch {
    throw invalidBackup()
  } finally {
    scratch.close()
  }
}

export function previewDecodedBackup(value: unknown, _encrypted: boolean, fingerprint: string): BackupPreview {
  const preflight = preflightBackup(value, { targetSchema: SCHEMA_VERSION })
  const schema = object(value) && typeof value.schema === "number" && Number.isInteger(value.schema) ? value.schema : 0
  const scope = object(value) && value.scope === "books" ? "books" : "all"
  const createdAt = object(value) && typeof value.createdAt === "string" && Number.isFinite(Date.parse(value.createdAt))
    ? value.createdAt
    : new Date().toISOString()
  const includesKeys = object(value) && value.includesKeys === true
  const totalBytes = preflight.rows.asset_files?.reduce((sum, row) => sum + Number(row.size ?? 0), 0) ?? 0
  return {
    scope,
    createdAt,
    books: [],
    localBooks: getDb().prepare("SELECT id FROM novels").all().length,
    includesKeys,
    fingerprint,
    schema,
    targetSchema: SCHEMA_VERSION,
    migrationSteps: preflight.migrationSteps,
    migratable: preflight.migratable && preflight.blockingErrors.length === 0,
    repairs: preflight.repairs,
    warnings: preflight.warnings,
    blockingErrors: preflight.blockingErrors,
    assetSummary: {
      count: object(value) && Array.isArray(value.assets) ? value.assets.length : 0,
      totalBytes,
      verified: preflight.blockingErrors.length === 0,
    },
  }
}

export function previewSnapshot(snapshot: Snapshot, fingerprint: string): BackupPreview {
  const local = getDb().prepare("SELECT id FROM novels").all()
  const currentIds = new Set(local.map(row => row.id))
  const counts = new Map<string, BackupPreview["books"][number]>()
  for (const { id, title } of snapshot.rows.novels) {
    counts.set(String(id), { id: String(id), title: String(title), chapters: 0, notes: 0, conversations: 0, existing: currentIds.has(id) })
  }
  for (const [field, groups] of [
    ["chapters", ["chapters"]],
    ["notes", ["novel_outlines", "volume_outlines", "chapter_blueprints", "characters", "world_settings", "locations", "foreshadows", "story_archives"]],
    ["conversations", ["chat_sessions"]],
  ] as const) {
    for (const group of groups) {
      for (const row of snapshot.rows[group]) {
        const book = counts.get(String(row.novel_id))
        if (book) book[field]++
      }
    }
  }
  const totalBytes = snapshot.rows.asset_files.reduce((sum, row) => sum + Number(row.size ?? 0), 0)
  return {
    scope: snapshot.scope, createdAt: snapshot.createdAt, books: [...counts.values()], localBooks: local.length,
    includesKeys: snapshot.includesKeys, fingerprint, schema: snapshot.sourceSchema, targetSchema: SCHEMA_VERSION,
    migrationSteps: snapshot.diagnostics.migrationSteps, migratable: snapshot.diagnostics.migratable,
    repairs: snapshot.diagnostics.repairs, warnings: snapshot.diagnostics.warnings,
    blockingErrors: [],
    assetSummary: { count: snapshot.assets.length, totalBytes, verified: true },
  }
}

function selectRows(rows: Rows, selected: Set<string>): Rows {
  const sessions = new Set(rows.chat_sessions.filter(row => selected.has(String(row.novel_id))).map(row => row.id))
  const universes = new Set(rows.universe_members.filter(row => selected.has(String(row.novel_id))).map(row => String(row.universe_id)))
  return Object.fromEntries(tables.map(table => [
    table, globalTables.has(table) ? [] : rows[table].filter(row => {
      if (table === "chat_messages") return sessions.has(row.session_id)
      if (table === "novels") return selected.has(String(row.id))
      if (table === "memes") return row.novel_id == null
        ? rows.meme_usages.some((usage) => selected.has(String(usage.novel_id)) && String(usage.meme_id) === String(row.id))
        : selected.has(String(row.novel_id))
      if (table === "universes") return universes.has(String(row.id))
      if (table === "universe_members") return selected.has(String(row.novel_id))
      if (table === "universe_entities") return universes.has(String(row.universe_id))
      if (table === "map_locations") return selected.has(String(row.novel_id)) || universes.has(String(row.universe_id))
      return selected.has(String(row.novel_id))
    }),
  ])) as Rows
}

const rowLinks = [
  "id", "novel_id", "volume_id", "chapter_id", "chunk_id", "parent_id", "session_id", "planted_chapter_id", "payoff_chapter_id",
  "universe_id", "source_novel_id", "source_entity_id", "source_location_id", "source_world_id", "character_id", "item_id", "version_id",
  "actor_character_id", "holder_character_id", "from_location_id", "to_location_id", "moodboard_id", "asset_id", "sandbox_id",
  "meme_id", "run_id", "change_id",
]

function copyIds(rows: Rows): Map<string, string> {
  const ids = new Map<string, string>()
  const add = (id: string) => {
    // Older backups can omit prefixes. Preserve them when present for existing UI links.
    if (!ids.has(id)) ids.set(id, uid(/^([a-z]+)_/i.exec(id)?.[1] ?? "import"))
  }
  for (const table of tables) {
    for (const row of rows[table]) if (typeof row.id === "string") add(row.id)
  }
  for (const row of rows.agent_runs) {
    const run = JSON.parse(String(row.data)) as AgentRun
    for (const change of run.changes) {
      add(change.id)
      // A deleted chapter is absent from the table but an applied proposal can restore it.
      if (change.chapterDirectory?.kind === "delete" && change.state === "applied" && change.appliedId) add(change.appliedId)
      if (change.chapterPair?.kind === "merge" && change.state === "applied") add(change.chapterPair.second.id)
    }
  }
  return ids
}

function prepareRow(table: Table, source: Row, ids: Map<string, string>): Row {
  const selectedEntitySource = typeof source.source_novel_id === "string" && ids.has(source.source_novel_id)
  const row = { ...source }
  for (const key of rowLinks) {
    const value = row[key]
    if (typeof value === "string") row[key] = remapId(value, ids)
  }
  if (ids.size && table === "characters") row.relations = JSON.stringify(restoreRelations(JSON.parse(String(row.relations)), ids))
  if (ids.size && table === "codex_order") {
    row.ids = JSON.stringify((JSON.parse(String(row.ids)) as string[]).map(id => remapId(id, ids)))
  }
  if (ids.size && table === "universe_entities") {
    if (!selectedEntitySource) {
      row.source_novel_id = null
      row.source_entity_id = null
    }
    row.details = JSON.stringify(restoreUniverseDetails(JSON.parse(String(row.details)), ids))
  }
  if (ids.size && table === "audit_reports") {
    row.findings = JSON.stringify(restoreReviewFindings(JSON.parse(String(row.findings)), ids))
  }
  if (table === "story_sandboxes" && row.status === "running") {
    row.status = "aborted"
    row.error = "生成中断"
  }
  if (ids.size && table === "asset_files") {
    const relativePath = assetRelativePath(String(row.id), String(row.mime), String(row.sha256))
    if (!relativePath) throw invalidBackup()
    row.relative_path = relativePath
  }
  if (table === "agent_runs") {
    const run = JSON.parse(String(row.data)) as AgentRun
    if (ids.size || run.status === "running") row.data = JSON.stringify(restoreAgentRun(run, ids))
  }
  if (table === "chat_messages") {
    if (ids.size) row.actions = JSON.stringify(restoreActions(JSON.parse(String(row.actions)) as AiAction[], ids))
    if (row.status === "streaming") row.status = "aborted"
  }
  return row
}

function recoverySnapshot(): string {
  const name = `yanfield-before-restore-${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID()}.db`
  const file = path.join(path.dirname(getDbPath()), name)
  const reader = new DatabaseSync(getDbPath(), { readOnly: true })
  let created = false
  try {
    closeSync(openSync(file, "wx", 0o600))
    created = true
    reader.prepare("VACUUM INTO ?").run(file)
    if (process.platform !== "win32") chmodSync(file, 0o600)
    return name
  } catch {
    if (created) {
      try { unlinkSync(file) } catch { /* best effort */ }
    }
    throw new ApiError("无法创建恢复前备份，恢复已停止", 500)
  } finally {
    reader.close()
  }
}

export async function importSnapshot(snapshot: Snapshot, selected: string[] | null, sourceBackupName = "backup.yanfield"): Promise<BackupImportResult> {
  if (!selected && snapshot.scope !== "all") throw new ApiError("仅整库备份支持整库恢复")
  const rows = selected ? selectRows(snapshot.rows, new Set(selected)) : snapshot.rows
  if (selected && rows.novels.length !== selected.length) throw new ApiError("部分作品已不存在，请刷新后重试", 404)
  // Global memes are shared across books: when importing a book backup, map
  // incoming global memes to the destination library by normalized phrase.
  const memeIdAliases = new Map<string, string>()
  if (selected) {
    const existingMemes = getDb().prepare(
      "SELECT id, novel_id, normalized_phrase FROM memes WHERE deleted_at IS NULL",
    ).all() as Row[]
    const byScopePhrase = new Map(existingMemes.map((row) =>
      [`${row.novel_id ?? ""}\u0000${String(row.normalized_phrase ?? "")}`, String(row.id)],
    ))
    rows.memes = rows.memes.filter((row) => {
      const existingId = byScopePhrase.get(`${row.novel_id ?? ""}\u0000${String(row.normalized_phrase ?? "")}`)
      if (!existingId) return true
      memeIdAliases.set(String(row.id), existingId)
      return false
    })
  }
  const ids = selected ? copyIds(rows) : new Map<string, string>()
  for (const [oldId, existingId] of memeIdAliases) ids.set(oldId, existingId)
  const selectedAssetIds = new Set(rows.asset_files.map(row => String(row.id)))
  const restoredAssets: AssetFile[] = []
  let journal: RestoreJournal | undefined
  let workspaceRevision: string | undefined

  if (selected) {
    for (const payload of snapshot.assets.filter(asset => selectedAssetIds.has(asset.id))) {
      const source = rows.asset_files.find(row => String(row.id) === payload.id)
      if (!source) throw invalidBackup()
      const asset = backupAsset(prepareRow("asset_files", source, ids))
      if (!await restoreAssetBytes(asset, payload.dataBase64)) throw new ApiError("无法恢复图片资产", 500)
      restoredAssets.push(asset)
    }
  } else {
    closeAllBookMemoryDbs()
    journal = await createRestoreJournal({
      sourceBackupName,
      assets: snapshot.assets,
      assetFiles: rows.asset_files as unknown as RestoreAssetRow[],
    })
    await activateRestoreAssets(journal)
  }

  const db = getDb()
  db.exec("BEGIN IMMEDIATE")
  const providerKeys: Array<{ id: string; key: string }> = []
  try {
    db.exec("PRAGMA defer_foreign_keys = ON")
    const destinationVaultKeys = new Map<string, string>()
    const destinationEndpointKeys = new Map<string, string>()
    if (!selected && !snapshot.includesKeys) {
      for (const row of db.prepare("SELECT id,kind,base_url,api_key FROM providers").all() as Row[]) {
        const key = getProviderSecret(String(row.id)) ?? decodeSecret(String(row.api_key ?? ""))
        if (key) {
          destinationVaultKeys.set(String(row.id), key)
          destinationEndpointKeys.set(`${String(row.kind)}:${String(row.base_url)}`, key)
        }
      }
    }
    if (!selected) for (const table of [...tables].reverse()) db.exec(`DELETE FROM ${table}`)
    for (const table of tables) {
      const prepared = rows[table].map(source => {
        const row = prepareRow(table, source, ids)
        if (table === "providers") {
          const id = String(row.id)
          const key = snapshot.includesKeys
            ? decodeSecret(String(source.api_key ?? ""))
            : destinationVaultKeys.get(id) ?? destinationEndpointKeys.get(`${String(row.kind)}:${String(row.base_url)}`) ?? ""
          if (key) providerKeys.push({ id, key })
          row.api_key = ""
        }
        if (table === "app_settings" && row.key === "mcpServers") {
          // 导入侧同样必须清洗：备份里的 enabled/trusted/allowedTools 一律不采信，
          // 否则「导入一个 .yanfield 备份」就能在作者机器上直接启用并信任任意 MCP 命令（本地 RCE）。
          try {
            row.value = JSON.stringify(sanitizeMcpServersForBackup(JSON.parse(String(row.value))))
          } catch {
            row.value = "[]"
          }
        }
        return row
      })
      insertRows(db, table, prepared)
    }
    if (!selected) workspaceRevision = bumpWorkspaceRevision()
    db.exec("COMMIT")
  } catch (error) {
    db.exec("ROLLBACK")
    if (journal) await compensateRestoreJournal(journal).catch(() => undefined)
    // 本次已落盘的图片资产必须一并清理，否则失败的导入会在资产目录留下无主文件
    if (restoredAssets.length > 0) await removeAssetFiles(restoredAssets).catch(() => undefined)
    if (error instanceof ApiError) throw error
    throw new ApiError("无法写入备份，原有数据已保留", 500)
  }
  // 密钥写入独立加密库（secrets.enc.json），不属于 SQLite 事务：
  // 必须放在 COMMIT 之后，否则提交失败时密钥已落盘而数据回滚，密钥与数据不一致。
  for (const { id, key } of providerKeys) setProviderSecret(id, key)

  let rebuiltMemoryBooks = 0
  if (!selected) {
    closeAllBookMemoryDbs()
    const liveBooks = booksRootDir()
    if (existsSync(liveBooks)) {
      if (journal) {
        await moveDirectory(liveBooks, path.join(journal.dir, "books"))
      } else {
        rmSync(liveBooks, { recursive: true, force: true })
      }
    }
    for (const book of snapshot.memoryBooks ?? []) {
      writeMemoryBookFilesAndRebuild(book)
      rebuiltMemoryBooks += 1
    }
  } else {
    const selectedNovelSet = new Set(selected)
    for (const book of snapshot.memoryBooks ?? []) {
      if (!selectedNovelSet.has(book.novelId)) continue
      writeMemoryBookFilesAndRebuild(remapMemoryBookBackup(book, ids))
      rebuiltMemoryBooks += 1
    }
  }

  if (journal) await completeRestoreJournal(journal)
  return {
    books: rows.novels.length,
    ...(rebuiltMemoryBooks > 0 ? { rebuiltMemoryBooks } : {}),
    recoveryFile: journal ? `recovery/${journal.recoveryId}/db.sqlite` : undefined,
    recoveryId: journal?.recoveryId,
    assetSafe: journal ? true : undefined,
    assetStats: journal ? { movedOld: journal.manifest.assets.length, writtenNew: snapshot.assets.length } : undefined,
    workspaceRevision,
    schema: snapshot.sourceSchema,
    targetSchema: SCHEMA_VERSION,
    migrationSteps: snapshot.diagnostics.migrationSteps,
    repairs: snapshot.diagnostics.repairs,
    warnings: snapshot.diagnostics.warnings,
    preferences: remapBackupPreferences(snapshot.preferences, rows.novels.map(row => String(row.id)), ids, !selected),
  }
}
