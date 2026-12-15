import type { SQLInputValue } from "node:sqlite"
import type { DB } from "./index"
import { decodeSecret } from "@/lib/secrets"
import { getProviderSecret } from "@/lib/secrets/store"
import { sanitizeMcpServersForBackup } from "@/lib/mcp/config"

/**
 * 备份的「可搬运行」抽象：表清单、列类型、按作品裁剪的过滤条件，以及写入时的类型校验。
 *
 * 表顺序有语义——父表在前、依赖表在后；整库恢复按正序插入、倒序删除，
 * 才能在开启 defer_foreign_keys 的前提下保持外键闭合。
 */

export type Cell = string | number | null
export type Row = Record<string, Cell>
export type Rows = Record<Table, Row[]>

export interface ColumnMeta {
  name: string
  type: "TEXT" | "INTEGER" | "REAL"
  pk: number
  notnull: number
}

export const TABLES = [
  "novels", "universes", "volumes", "chapters", "memes", "meme_subscriptions", "chapter_locks", "writing_daily",
  "story_sandboxes", "sandbox_branches", "reader_comments", "rag_chunks", "rag_vectors", "chapter_versions",
  "provenance_manifests", "novel_outlines", "volume_outlines", "chapter_blueprints",
  "characters", "world_settings", "locations", "foreshadows", "story_archives", "audit_reports",
  "universe_members", "universe_entities", "map_locations", "migration_events", "story_items", "item_ledger_entries",
  "moodboards", "asset_files", "moodboard_cards", "chat_sessions",
  "chat_messages", "spark_notes", "prompt_presets", "ai_logs", "agent_runs", "meme_usages", "codex_order",
  "providers", "app_settings", "word_snapshots",
] as const

export type Table = (typeof TABLES)[number]

/** 不属于任何一本书的全局表：单书备份一律不携带。 */
export const GLOBAL_TABLES: ReadonlySet<Table> = new Set<Table>(["providers", "app_settings", "word_snapshots"])

/**
 * 单书裁剪条件。默认按 `novel_id` 过滤；少数表要顺着别的维度走：
 * 对话消息跟会话、宇宙成员跟作品、全局梗跟使用记录。
 */
const SELECTED = "SELECT value FROM json_each(?)"
const SELECTED_UNIVERSES = `SELECT universe_id FROM universe_members WHERE novel_id IN (${SELECTED})`

const BOOK_SCOPE_FILTERS: Partial<Record<Table, string>> = {
  novels: `WHERE id IN (${SELECTED})`,
  universes: `WHERE id IN (${SELECTED_UNIVERSES})`,
  universe_entities: `WHERE universe_id IN (${SELECTED_UNIVERSES})`,
  map_locations: `WHERE novel_id IN (${SELECTED}) OR universe_id IN (${SELECTED_UNIVERSES})`,
  memes: `WHERE novel_id IN (${SELECTED}) OR (novel_id IS NULL AND id IN (SELECT meme_id FROM meme_usages WHERE novel_id IN (${SELECTED})))`,
  chat_messages: `WHERE session_id IN (SELECT id FROM chat_sessions WHERE novel_id IN (${SELECTED}))`,
}

const DEFAULT_BOOK_SCOPE_FILTER = `WHERE novel_id IN (${SELECTED})`

/** 需要按作品范围绑定两次参数的过滤条件。 */
const DOUBLE_BOUND: ReadonlySet<Table> = new Set<Table>(["map_locations", "memes"])

export function columnsOf(db: DB, table: Table): ColumnMeta[] {
  return db.prepare(`PRAGMA table_info(${table})`).all() as unknown as ColumnMeta[]
}

/**
 * 导出侧取数：整库直接全表；单书按 `BOOK_SCOPE_FILTERS` 裁剪。
 * 不带密钥时把 `providers.api_key` 投影成空串——备份里绝不留密文。
 */
export function readRows(db: DB, novelIds: string[] | null, includesKeys: boolean, readVault = true): Rows {
  const ids = novelIds === null ? [] : [JSON.stringify(novelIds)]
  const rows = {} as Rows
  for (const table of TABLES) {
    if (novelIds && GLOBAL_TABLES.has(table)) {
      rows[table] = []
      continue
    }
    const filter = novelIds === null ? "" : (BOOK_SCOPE_FILTERS[table] ?? DEFAULT_BOOK_SCOPE_FILTER)
    const projection =
      table === "providers" && !includesKeys
        ? columnsOf(db, table)
            .map(({ name }) => (name === "api_key" ? "'' AS api_key" : name))
            .join(",")
        : "*"
    const params = novelIds && DOUBLE_BOUND.has(table) ? [...ids, ...ids] : ids
    // rowid 保住「同一时间戳内的插入顺序」（聊天记录依赖这一点）。
    rows[table] = db.prepare(`SELECT ${projection} FROM ${table} ${filter} ORDER BY rowid`).all(...params) as Row[]
  }
  if (includesKeys) {
    // 备份携带的是可搬运的明文密钥，绝不是本机密文。
    rows.providers = rows.providers.map((row) => ({
      ...row,
      api_key: (readVault ? getProviderSecret(String(row.id)) : undefined) ?? decodeSecret(String(row.api_key ?? "")),
    }))
  }
  rows.app_settings = rows.app_settings.map((row) => {
    if (row.key !== "mcpServers") return row
    // 导出侧强制清洗：备份里的 enabled/trusted/allowedTools 一律不采信。
    try {
      return { ...row, value: JSON.stringify(sanitizeMcpServersForBackup(JSON.parse(String(row.value)))) }
    } catch {
      return { ...row, value: "[]" }
    }
  })
  return rows
}

/* ------------------------------------------------------------------ *
 * 写入侧
 * ------------------------------------------------------------------ */

/** 按列类型把 JSON 值转成可绑定的 SQL 值；类型不符即视为坏备份。 */
function coerceCell(column: ColumnMeta, value: Cell): SQLInputValue {
  if (value === null && !column.pk && !column.notnull) return null
  if (column.type === "TEXT" && typeof value === "string" && (!column.pk || value.length > 0)) return value
  if (column.type === "INTEGER" && typeof value === "number" && Number.isSafeInteger(value)) return value
  if (column.type === "REAL" && typeof value === "number" && Number.isFinite(value)) return value
  throw new TypeError(`column ${column.name} rejects ${typeof value}`)
}

/**
 * 批量写入一张表。
 * `allowDefaults` 供旧版本备份使用：老备份可能缺后来新增的列，交给 SQLite 默认值。
 */
export function writeRows(db: DB, table: Table, rows: Row[], allowDefaults = false): void {
  const definitions = columnsOf(db, table)
  const known = new Set(definitions.map((column) => column.name))
  const statements = new Map<string, ReturnType<DB["prepare"]>>()

  const prepared: Row[] =
    table === "providers" ? rows.map((row) => ({ ...row, api_key: "" })) : [...rows]
  for (const source of prepared) {
    if (!source || typeof source !== "object" || Object.keys(source).some((name) => !known.has(name))) {
      throw new TypeError(`row does not match ${table}`)
    }
    const present = definitions.filter((column) => Object.hasOwn(source, column.name))
    if (!allowDefaults && present.length !== definitions.length) throw new TypeError(`row is incomplete for ${table}`)
    const fields = present.map((column) => column.name).join(",")
    let statement = statements.get(fields)
    if (!statement) {
      statement = db.prepare(`INSERT INTO ${table} (${fields}) VALUES (${present.map(() => "?").join(",")})`)
      statements.set(fields, statement)
    }
    statement.run(...present.map((column) => coerceCell(column, source[column.name])))
  }
}
