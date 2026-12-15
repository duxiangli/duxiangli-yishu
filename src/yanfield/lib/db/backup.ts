import { existsSync, rmSync } from "node:fs"
import path from "node:path"
import { ApiError } from "@/lib/api-utils"
import type { BackupImportResult, BackupPreview } from "@/lib/backup-format"
import { remapBackupPreferences, sanitizeBackupPreferences } from "@/lib/backup-preferences"
import { decodeSecret } from "@/lib/secrets"
import { getProviderSecret, setProviderSecret } from "@/lib/secrets/store"
import { sanitizeMcpServersForBackup } from "@/lib/mcp/config"
import { assetBytesForBackup, removeAssetFiles, restoreAssetBytes } from "@/lib/universe/assets"
import { preflightBackup } from "@/lib/backup/preflight"
import { booksRootDir, closeAllBookMemoryDbs } from "@/lib/memory/db"
import {
  collectMemoryBookBackups,
  remapMemoryBookBackup,
  writeMemoryBookFilesAndRebuild,
} from "@/lib/memory/ledger"
import {
  activateRestoreAssets,
  compensateRestoreJournal,
  completeRestoreJournal,
  createRestoreJournal,
  moveDirectory,
  type RestoreAssetRow,
  type RestoreJournal,
} from "@/lib/backup/recovery-transaction"
import { bumpWorkspaceRevision, getDb, SCHEMA_VERSION, tx } from "./index"
import { GLOBAL_TABLES, TABLES, readRows, writeRows, type Row, type Table } from "./backup-tables"
import { assetOf, isRecord, readSnapshot, type BackupAssetPayload, type Snapshot } from "./backup-validate"
import { buildIdMap, dedupeGlobalMemes, prepareRow, selectRows } from "./backup-remap"

/**
 * 备份编排门面：导出（快照）、预检（预览）、导入（恢复）。
 *
 * 校验细节在 `backup-validate.ts`，搬运细节在 `backup-remap.ts`，本文件只负责顺序——
 * 而这里的顺序本身就是安全边界：
 *   · 资产先落盘（失败可整体清理），再开 SQLite 事务；
 *   · 表写入 + 工作区令牌换新必须在同一事务里；
 *   · 密钥写 Vault 必须在 COMMIT 之后（Vault 不在事务里，提前写会留下脏密钥）。
 */

export type { BackupAssetPayload, Snapshot } from "./backup-validate"
export { readSnapshot } from "./backup-validate"

/** 单书导出时校验作品选择：至少一本、string 且不超过 160 字符、去重。 */
export function selectBackupBooks(value: unknown): string[] {
  const valid =
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((id) => typeof id === "string" && id.length > 0 && id.length <= 160)
  if (!valid) throw new ApiError("请至少选择一部作品")
  return [...new Set(value as string[])]
}

/* ------------------------------------------------------------------ *
 * 导出
 * ------------------------------------------------------------------ */

export async function createSnapshot(
  novelIds: string[] | null,
  includesKeys: boolean,
  preferences: unknown,
): Promise<Snapshot> {
  const rows = tx(() => readRows(getDb(), novelIds, includesKeys))
  if (novelIds && rows.novels.length !== novelIds.length) throw new ApiError("部分作品已不存在，请刷新后重试", 404)

  const assets: BackupAssetPayload[] = []
  for (const row of rows.asset_files) {
    const dataBase64 = await assetBytesForBackup(assetOf(row))
    if (!dataBase64) throw new ApiError("资产文件缺失或损坏，无法生成备份", 500)
    assets.push({ id: String(row.id), dataBase64 })
  }

  const bookIds = rows.novels.map((row) => String(row.id))
  return {
    version: 1,
    schema: SCHEMA_VERSION,
    sourceSchema: SCHEMA_VERSION,
    scope: novelIds === null ? "all" : "books",
    createdAt: new Date().toISOString(),
    includesKeys,
    preferences: sanitizeBackupPreferences(preferences, bookIds, novelIds === null),
    diagnostics: { migrationSteps: 0, migratable: true, repairs: [], warnings: [] },
    rows,
    assets,
    memoryBooks: collectMemoryBookBackups(bookIds),
  }
}

/* ------------------------------------------------------------------ *
 * 预览
 * ------------------------------------------------------------------ */

export function previewDecodedBackup(value: unknown, _encrypted: boolean, fingerprint: string): BackupPreview {
  const preflight = preflightOf(value)
  const schema =
    isRecord(value) && typeof value.schema === "number" && Number.isInteger(value.schema) ? value.schema : 0
  const scope = isRecord(value) && value.scope === "books" ? "books" : "all"
  const createdAt =
    isRecord(value) && typeof value.createdAt === "string" && Number.isFinite(Date.parse(value.createdAt))
      ? value.createdAt
      : new Date().toISOString()
  const totalBytes = preflight.rows.asset_files?.reduce((sum, row) => sum + Number(row.size ?? 0), 0) ?? 0

  return {
    scope,
    createdAt,
    books: [],
    localBooks: countLocalBooks(),
    includesKeys: isRecord(value) && value.includesKeys === true,
    fingerprint,
    schema,
    targetSchema: SCHEMA_VERSION,
    migrationSteps: preflight.migrationSteps,
    migratable: preflight.migratable && preflight.blockingErrors.length === 0,
    repairs: preflight.repairs,
    warnings: preflight.warnings,
    blockingErrors: preflight.blockingErrors,
    assetSummary: {
      count: isRecord(value) && Array.isArray(value.assets) ? value.assets.length : 0,
      totalBytes,
      verified: preflight.blockingErrors.length === 0,
    },
  }
}

export function previewSnapshot(snapshot: Snapshot, fingerprint: string): BackupPreview {
  const localIds = new Set(selectLocalNovelIds())
  const perBook = new Map<string, BackupPreview["books"][number]>()
  for (const { id, title } of snapshot.rows.novels) {
    perBook.set(String(id), {
      id: String(id),
      title: String(title),
      chapters: 0,
      notes: 0,
      conversations: 0,
      existing: localIds.has(String(id)),
    })
  }
  const counters: ReadonlyArray<readonly [keyof BackupPreview["books"][number], readonly Table[]]> = [
    ["chapters", ["chapters"]],
    [
      "notes",
      [
        "novel_outlines",
        "volume_outlines",
        "chapter_blueprints",
        "characters",
        "world_settings",
        "locations",
        "foreshadows",
        "story_archives",
      ],
    ],
    ["conversations", ["chat_sessions"]],
  ]
  for (const [field, tables] of counters) {
    for (const table of tables) {
      for (const row of snapshot.rows[table]) {
        const book = perBook.get(String(row.novel_id))
        if (book) (book[field] as number) += 1
      }
    }
  }
  return {
    scope: snapshot.scope,
    createdAt: snapshot.createdAt,
    books: [...perBook.values()],
    localBooks: localIds.size,
    includesKeys: snapshot.includesKeys,
    fingerprint,
    schema: snapshot.sourceSchema,
    targetSchema: SCHEMA_VERSION,
    migrationSteps: snapshot.diagnostics.migrationSteps,
    migratable: snapshot.diagnostics.migratable,
    repairs: snapshot.diagnostics.repairs,
    warnings: snapshot.diagnostics.warnings,
    blockingErrors: [],
    assetSummary: {
      count: snapshot.assets.length,
      totalBytes: snapshot.rows.asset_files.reduce((sum, row) => sum + Number(row.size ?? 0), 0),
      verified: true,
    },
  }
}

function preflightOf(value: unknown) {
  return preflightBackup(value, { targetSchema: SCHEMA_VERSION })
}

function countLocalBooks(): number {
  return selectLocalNovelIds().length
}

function selectLocalNovelIds(): string[] {
  return (getDb().prepare("SELECT id FROM novels").all() as Array<{ id: string }>).map((row) => row.id)
}

/* ------------------------------------------------------------------ *
 * 导入
 * ------------------------------------------------------------------ */

interface ProviderKeyWrite {
  id: string
  key: string
}

/** 读目标库现有 Provider 的密钥：整库恢复「不带密钥」时用来把本机密钥接回同端点。 */
function destinationSecrets(db: ReturnType<typeof getDb>): {
  byId: Map<string, string>
  byEndpoint: Map<string, string>
} {
  const byId = new Map<string, string>()
  const byEndpoint = new Map<string, string>()
  for (const row of db.prepare("SELECT id,kind,base_url,api_key FROM providers").all() as Row[]) {
    const key = getProviderSecret(String(row.id)) ?? decodeSecret(String(row.api_key ?? ""))
    if (!key) continue
    byId.set(String(row.id), key)
    byEndpoint.set(`${String(row.kind)}:${String(row.base_url)}`, key)
  }
  return { byId, byEndpoint }
}

/**
 * 把快照行写进目标库（必须在调用方的事务里执行）。
 * providers 行永远不带明文密钥入库，密钥收集到 `keys`，由调用方在 COMMIT 后写 Vault。
 */
function writeSnapshotRows(
  db: ReturnType<typeof getDb>,
  rows: Snapshot["rows"],
  ids: Map<string, string>,
  options: {
    includesKeys: boolean
    destination: ReturnType<typeof destinationSecrets>
    keys: ProviderKeyWrite[]
  },
): void {
  for (const table of TABLES) {
    const prepared = rows[table].map((source) => {
      const row = prepareRow(table, source, ids)
      if (table === "providers") {
        const key = options.includesKeys
          ? decodeSecret(String(source.api_key ?? ""))
          : (options.destination.byId.get(String(row.id)) ??
            options.destination.byEndpoint.get(`${String(row.kind)}:${String(row.base_url)}`) ??
            "")
        if (key) options.keys.push({ id: String(row.id), key })
        row.api_key = ""
      }
      if (table === "app_settings" && row.key === "mcpServers") {
        // 导入侧同样强制清洗：备份里的 enabled/trusted/allowedTools 一律不采信，
        // 否则「打开一个 .yanfield 文件」就等于在作者机器上启用并信任任意 MCP 命令。
        try {
          row.value = JSON.stringify(sanitizeMcpServersForBackup(JSON.parse(String(row.value))))
        } catch {
          row.value = "[]"
        }
      }
      return row
    })
    writeRows(db, table, prepared)
  }
}

/** 整库恢复后重建 books/ 记忆库：先把旧目录挪进恢复日志，再按备份写回。 */
async function rebuildMemoryBooks(snapshot: Snapshot, journal: RestoreJournal | undefined): Promise<number> {
  closeAllBookMemoryDbs()
  const live = booksRootDir()
  if (existsSync(live)) {
    if (journal) await moveDirectory(live, path.join(journal.dir, "books"))
    else rmSync(live, { recursive: true, force: true })
  }
  let rebuilt = 0
  for (const book of snapshot.memoryBooks ?? []) {
    writeMemoryBookFilesAndRebuild(book)
    rebuilt += 1
  }
  return rebuilt
}

export async function importSnapshot(
  snapshot: Snapshot,
  selected: string[] | null,
  sourceBackupName = "backup.yanfield",
): Promise<BackupImportResult> {
  if (!selected && snapshot.scope !== "all") throw new ApiError("仅整库备份支持整库恢复")

  const rows = selected ? selectRows(snapshot.rows, new Set(selected)) : snapshot.rows
  if (selected && rows.novels.length !== selected.length) throw new ApiError("部分作品已不存在，请刷新后重试", 404)

  // 单书导入：全局梗先按 (scope, phrase) 与目标库对齐，避免同短语重复入库。
  const memeAliases = selected ? dedupeGlobalMemes(rows, selectExistingMemes()) : new Map<string, string>()
  const ids = selected ? buildIdMap(rows) : new Map<string, string>()
  for (const [oldId, existingId] of memeAliases) ids.set(oldId, existingId)

  const selectedAssetIds = new Set(rows.asset_files.map((row) => String(row.id)))
  const restoredAssets: Awaited<ReturnType<typeof assetOf>>[] = []
  let journal: RestoreJournal | undefined
  let workspaceRevision: string | undefined

  // 1) 资产先落地：单书直接写文件，整库走恢复日志（可整体回滚）。
  if (selected) {
    for (const payload of snapshot.assets.filter((asset) => selectedAssetIds.has(asset.id))) {
      const source = rows.asset_files.find((row) => String(row.id) === payload.id)
      if (!source) throw invalidPayload()
      const asset = assetOf(prepareRow("asset_files", source, ids))
      if (!(await restoreAssetBytes(asset, payload.dataBase64))) throw new ApiError("无法恢复图片资产", 500)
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

  // 2) 一个事务写完所有表 + 令牌换新；失败要连资产与日志一起回滚。
  const db = getDb()
  const keys: ProviderKeyWrite[] = []
  db.exec("BEGIN IMMEDIATE")
  try {
    db.exec("PRAGMA defer_foreign_keys = ON")
    const destination = !selected && !snapshot.includesKeys ? destinationSecrets(db) : { byId: new Map(), byEndpoint: new Map() }
    if (!selected) for (const table of [...TABLES].reverse()) db.exec(`DELETE FROM ${table}`)
    writeSnapshotRows(db, rows, ids, { includesKeys: snapshot.includesKeys, destination, keys })
    if (!selected) workspaceRevision = bumpWorkspaceRevision()
    db.exec("COMMIT")
  } catch (error) {
    try {
      db.exec("ROLLBACK")
    } catch {
      /* 已被 SQLite 回滚 */
    }
    if (journal) await compensateRestoreJournal(journal).catch(() => undefined)
    // 本次已落盘的图片必须一并清理，否则失败的导入会在资产目录留下无主文件。
    if (restoredAssets.length > 0) await removeAssetFiles(restoredAssets).catch(() => undefined)
    if (error instanceof ApiError) throw error
    throw new ApiError("无法写入备份，原有数据已保留", 500)
  }

  // 3) 密钥写 Vault：必须晚于 COMMIT（Vault 不参与 SQLite 事务）。
  for (const { id, key } of keys) setProviderSecret(id, key)

  // 4) 记忆库：整库整体重建，单书只重建被选中的那几本。
  let rebuiltMemoryBooks = 0
  if (!selected) {
    rebuiltMemoryBooks = await rebuildMemoryBooks(snapshot, journal)
  } else {
    const picked = new Set(selected)
    for (const book of snapshot.memoryBooks ?? []) {
      if (!picked.has(book.novelId)) continue
      writeMemoryBookFilesAndRebuild(remapMemoryBookBackup(book, ids))
      rebuiltMemoryBooks += 1
    }
  }
  if (journal) await completeRestoreJournal(journal)

  const bookIds = rows.novels.map((row) => String(row.id))
  return {
    books: rows.novels.length,
    ...(rebuiltMemoryBooks > 0 ? { rebuiltMemoryBooks } : {}),
    recoveryFile: journal ? `recovery/${journal.recoveryId}/db.sqlite` : undefined,
    recoveryId: journal?.recoveryId,
    assetSafe: journal ? true : undefined,
    assetStats: journal
      ? { movedOld: journal.manifest.assets.length, writtenNew: snapshot.assets.length }
      : undefined,
    workspaceRevision,
    schema: snapshot.sourceSchema,
    targetSchema: SCHEMA_VERSION,
    migrationSteps: snapshot.diagnostics.migrationSteps,
    repairs: snapshot.diagnostics.repairs,
    warnings: snapshot.diagnostics.warnings,
    preferences: remapBackupPreferences(snapshot.preferences, bookIds, ids, !selected),
  }
}

function selectExistingMemes(): Row[] {
  return getDb().prepare("SELECT id, novel_id, normalized_phrase FROM memes WHERE deleted_at IS NULL").all() as Row[]
}

function invalidPayload(): ApiError {
  return new ApiError("备份文件损坏或数据不完整", 400, {
    code: "BACKUP_INVALID",
    errors: [{ code: "BACKUP_CORRUPT_JSON", path: "$", message: "backup payload is not valid JSON" }],
  })
}

/** 单书导入用不到全局表；保留 GLOBAL_TABLES 引用以便未来裁剪策略扩展。 */
export const BACKUP_GLOBAL_TABLES = GLOBAL_TABLES
