import type { AgentRun } from "@/lib/ai/agent/types"
import type { AiAction } from "@/lib/types"
import { uid } from "@/lib/ui/cn"
import { assetRelativePath } from "@/lib/universe/asset-policy"
import { invalidBackup } from "./backup-file"
import { GLOBAL_TABLES, TABLES, type Row, type Rows, type Table } from "./backup-tables"
import { remapId, restoreActions, restoreAgentRun, restoreRelations, restoreUniverseDetails, restoreReviewFindings } from "./backup-references"

/**
 * 导入侧的搬运：把「备份里的那本书」变成「目标库里的另一本书」。
 *
 * 两个动作：
 *   1. 裁剪：单书导入只保留这本书及其附属行（含它用到的全局梗）；
 *   2. 重分配：所有主键换成新 ID，行内引用按 ID 映射同步改写。
 *
 * 全局梗按 `(scope, normalized_phrase)` 去重复用——同一条短语不该因为导入多出一份。
 */

type IdMap = Map<string, string>

/** 行里直接存 ID 的列；其余引用都藏在 JSON 字段里，交给 backup-references。 */
const ROW_ID_COLUMNS = [
  "id", "novel_id", "volume_id", "chapter_id", "chunk_id", "parent_id", "session_id", "planted_chapter_id",
  "payoff_chapter_id", "universe_id", "source_novel_id", "source_entity_id", "source_location_id",
  "source_world_id", "character_id", "item_id", "version_id", "actor_character_id", "holder_character_id",
  "from_location_id", "to_location_id", "moodboard_id", "asset_id", "sandbox_id", "meme_id", "run_id", "change_id",
] as const

/* ------------------------------------------------------------------ *
 * 裁剪
 * ------------------------------------------------------------------ */

/** 单书导入的子集：全局表清空，其余按「属于这本书」的维度过滤。 */
export function selectRows(rows: Rows, selected: Set<string>): Rows {
  const sessions = new Set(rows.chat_sessions.filter((row) => selected.has(String(row.novel_id))).map((row) => row.id))
  const universes = new Set(
    rows.universe_members.filter((row) => selected.has(String(row.novel_id))).map((row) => String(row.universe_id)),
  )
  const keepers: Partial<Record<Table, (row: Row) => boolean>> = {
    chat_messages: (row) => sessions.has(String(row.session_id)),
    novels: (row) => selected.has(String(row.id)),
    // 全局梗只有在被本次导入的书写用过时才带过来（否则会污染目标机的梗库）。
    memes: (row) =>
      row.novel_id == null
        ? rows.meme_usages.some(
            (usage) => selected.has(String(usage.novel_id)) && String(usage.meme_id) === String(row.id),
          )
        : selected.has(String(row.novel_id)),
    universes: (row) => universes.has(String(row.id)),
    universe_members: (row) => selected.has(String(row.novel_id)),
    universe_entities: (row) => universes.has(String(row.universe_id)),
    map_locations: (row) => selected.has(String(row.novel_id)) || universes.has(String(row.universe_id)),
  }
  const picked = {} as Rows
  for (const table of TABLES) {
    if (GLOBAL_TABLES.has(table)) {
      picked[table] = []
      continue
    }
    const keep = keepers[table] ?? ((row: Row) => selected.has(String(row.novel_id)))
    picked[table] = rows[table].filter(keep)
  }
  return picked
}

/**
 * 全局梗去重：目标库已有同 scope + 同短语的梗时，改用它而不是再插一份。
 * 返回「被复用到已有 ID」的映射，后面统一并进 ID 表。
 */
export function dedupeGlobalMemes(rows: Rows, existing: Row[]): Map<string, string> {
  const byKey = new Map(
    existing.map((row) => [`${row.novel_id ?? ""}\u0000${String(row.normalized_phrase ?? "")}`, String(row.id)]),
  )
  const aliases = new Map<string, string>()
  rows.memes = rows.memes.filter((row) => {
    const match = byKey.get(`${row.novel_id ?? ""}\u0000${String(row.normalized_phrase ?? "")}`)
    if (!match) return true
    aliases.set(String(row.id), match)
    return false
  })
  return aliases
}

/* ------------------------------------------------------------------ *
 * ID 重分配
 * ------------------------------------------------------------------ */

/** 老备份可能没有前缀：有就保留，保证既有 UI 链接的外观一致。 */
function allocate(prefix: string): string {
  return uid(prefix)
}

/**
 * 为本次导入的每一行准备新 ID。
 * agent_runs 的变更里可能残留「已删除但可恢复」的章节 / 合并目标，也要一并分配。
 */
export function buildIdMap(rows: Rows): IdMap {
  const ids: IdMap = new Map()
  const remember = (id: string) => {
    if (ids.has(id)) return
    ids.set(id, allocate(/^([a-z]+)_/i.exec(id)?.[1] ?? "import"))
  }
  for (const table of TABLES) {
    for (const row of rows[table]) if (typeof row.id === "string") remember(row.id)
  }
  for (const row of rows.agent_runs) {
    const run = JSON.parse(String(row.data)) as AgentRun
    for (const change of run.changes) {
      remember(change.id)
      if (change.chapterDirectory?.kind === "delete" && change.state === "applied" && change.appliedId) {
        remember(change.appliedId)
      }
      if (change.chapterPair?.kind === "merge" && change.state === "applied") remember(change.chapterPair.second.id)
    }
  }
  return ids
}

/* ------------------------------------------------------------------ *
 * 行级重写
 * ------------------------------------------------------------------ */

/** 表专属的行内 JSON 修复器；`source` 是重映射前的原始行（判断引用是否随行迁入要用它）。 */
type RowProcessor = (row: Row, ids: IdMap, source: Row) => void

const ROW_PROCESSORS: Partial<Record<Table, RowProcessor>> = {
  characters: (row, ids) => {
    if (ids.size) row.relations = JSON.stringify(restoreRelations(JSON.parse(String(row.relations)), ids))
  },
  codex_order: (row, ids) => {
    if (!ids.size) return
    row.ids = JSON.stringify((JSON.parse(String(row.ids)) as string[]).map((id) => remapId(id, ids)))
  },
  universe_entities: (row, ids, source) => {
    if (!ids.size) return
    // 判断依据必须是「原始行」的来源 id 是否随本次导入一起迁入；
    // 用重映射后的值去查 ID 表永远是 false，会把有效的来源无脑断开。
    const sourceMigrated = typeof source.source_novel_id === "string" && ids.has(source.source_novel_id)
    if (!sourceMigrated) {
      row.source_novel_id = null
      row.source_entity_id = null
    }
    row.details = JSON.stringify(restoreUniverseDetails(JSON.parse(String(row.details)), ids))
  },
  audit_reports: (row, ids) => {
    if (ids.size) row.findings = JSON.stringify(restoreReviewFindings(JSON.parse(String(row.findings)), ids))
  },
  asset_files: (row, ids) => {
    if (!ids.size) return
    const relativePath = assetRelativePath(String(row.id), String(row.mime), String(row.sha256))
    if (!relativePath) throw invalidBackup()
    row.relative_path = relativePath
  },
  agent_runs: (row, ids) => {
    const run = JSON.parse(String(row.data)) as AgentRun
    if (ids.size || run.status === "running") row.data = JSON.stringify(restoreAgentRun(run, ids))
  },
  chat_messages: (row, ids) => {
    if (ids.size) row.actions = JSON.stringify(restoreActions(JSON.parse(String(row.actions)) as AiAction[], ids))
    // 流式中的消息在目标机没有正在写的连接，落成 aborted 才不会一直转圈。
    if (row.status === "streaming") row.status = "aborted"
  },
  story_sandboxes: (row) => {
    if (row.status !== "running") return
    row.status = "aborted"
    row.error = "生成中断"
  },
}

/** 生成目标库要写入的一行：先换 ID 列，再交给表专属修复器。 */
export function prepareRow(table: Table, source: Row, ids: IdMap): Row {
  const row: Row = { ...source }
  for (const column of ROW_ID_COLUMNS) {
    const value = row[column]
    if (typeof value === "string") row[column] = remapId(value, ids)
  }
  ROW_PROCESSORS[table]?.(row, ids, source)
  return row
}
