import type { AgentRun } from "@/lib/ai/agent/types"
import type { AiAction } from "@/lib/types"

/**
 * 备份恢复到「新 ID 空间」时的引用重写。
 *
 * 关键约束：**只改结构化引用，不改文本**。书稿、对话、批注里出现与某个 ID 完全相同的
 * 字符串时，那是作者的内容，必须原样保留；因此这里不做任何全局字符串替换，
 * 而是按「字段名命中 → 改写值」「容器字段命中 → 递归」两张白名单走。
 */

type IdMap = ReadonlyMap<string, string>

/** 值就是 ID 的字段（snake_case 与 camelCase 两套都要覆盖）。 */
const ID_FIELDS = new Set([
  "id", "novelId", "volumeId", "chapterId", "parentId", "targetId", "plantedChapterId", "payoffChapterId",
  "sessionId", "messageId", "runId", "previousRunId", "retryRunId", "sourceId", "appliedId", "changeId", "anchorId",
  "universeId", "sourceNovelId", "sourceEntityId", "itemId", "actorCharacterId", "holderCharacterId", "versionId",
  "fromLocationId", "toLocationId", "moodboardId", "assetId", "locationId", "mapLocationId", "characterId",
])

/** 值是「可能含引用的结构」的字段：需要继续往下走，但自身不是 ID。 */
const CONTAINER_FIELDS = new Set([
  "requestContext", "snapshot", "fields", "mentions", "before", "after", "saved", "relations", "changes",
  "evidence", "references", "steps", "targets", "payload", "archive",
  "chapterSplit", "chapterDirectory", "chapterPair", "chapterBatch", "entries", "duplicateIn", "second",
  "existing", "orderBefore", "orderAfter",
])

/** 一次恢复的 ID 上下文：命中即映射，未命中保持原样。 */
export interface RemapContext {
  readonly ids: IdMap
  remap(value: string): string
  remapAll(values: readonly string[]): string[]
  readonly active: boolean
}

export function createRemapContext(ids: IdMap): RemapContext {
  const remap = (value: string) => ids.get(value) ?? value
  return {
    ids,
    remap,
    remapAll: (values) => values.map(remap),
    active: ids.size > 0,
  }
}

export function remapId(value: string, ids: IdMap): string {
  return ids.get(value) ?? value
}

/**
 * 递归重写一棵结构里的引用。
 * 数组按元素走；对象按字段白名单决定「改值」还是「继续下钻」；其余原样返回。
 */
function rewriteReferences(value: unknown, ids: IdMap): unknown {
  if (Array.isArray(value)) return value.map((item) => rewriteReferences(item, ids))
  if (!value || typeof value !== "object") return value
  const rewritten: Record<string, unknown> = {}
  for (const [key, field] of Object.entries(value as Record<string, unknown>)) {
    if (ID_FIELDS.has(key) && typeof field === "string") {
      rewritten[key] = remapId(field, ids)
      continue
    }
    rewritten[key] = CONTAINER_FIELDS.has(key) ? rewriteReferences(field, ids) : field
  }
  return rewritten
}

/* ------------------------------------------------------------------ *
 * Agent 运行记录的专用修补
 * ------------------------------------------------------------------ */

/** 章节批次的标题表以「章节 ID → 标题」为键，键本身也要跟着换。 */
function remapBatchTitles(run: AgentRun, ids: IdMap): void {
  for (const { chapterBatch } of run.changes) {
    if (!chapterBatch?.titles) continue
    chapterBatch.titles = Object.fromEntries(
      Object.entries(chapterBatch.titles).map(([id, title]) => [remapId(id, ids), title]),
    )
  }
}

/**
 * `linkTitles` 的键可能是 `type:id` 也可能是裸 id：
 * 只重写冒号之后的那段，保证 `chapter:` 之类的前缀不被吃掉。
 */
function remapLinkTitles(run: AgentRun, ids: IdMap): void {
  if (!run.linkTitles || ids.size === 0) return
  run.linkTitles = Object.fromEntries(
    Object.entries(run.linkTitles).map(([key, title]) => {
      const split = key.indexOf(":") + 1
      return [key.slice(0, split) + remapId(key.slice(split), ids), title]
    }),
  )
}

/** 落盘的检查点没有活的模型请求：运行中的状态必须降级，否则目标机永远等不到完成。 */
function degradeRunningState(run: AgentRun): void {
  if (run.status !== "running") return
  run.status = "aborted"
  run.steps = run.steps.map((step) => (step.status === "running" ? { ...step, status: "partial" } : step))
}

type RunFixup = (run: AgentRun, ids: IdMap) => void

const RUN_FIXUPS: readonly RunFixup[] = [remapBatchTitles, remapLinkTitles, (run) => degradeRunningState(run)]

export function restoreAgentRun(value: AgentRun, ids: IdMap): AgentRun {
  const run = rewriteReferences(value, ids) as AgentRun
  for (const fixup of RUN_FIXUPS) fixup(run, ids)
  return run
}

export function restoreActions(actions: AiAction[], ids: IdMap): AiAction[] {
  return rewriteReferences(actions, ids) as AiAction[]
}

export function restoreRelations(relations: unknown[], ids: IdMap): unknown[] {
  return rewriteReferences(relations, ids) as unknown[]
}

export function restoreUniverseDetails(details: unknown, ids: IdMap): unknown {
  return rewriteReferences(details, ids)
}

export function restoreReviewFindings(findings: unknown[], ids: IdMap): unknown[] {
  return rewriteReferences(findings, ids) as unknown[]
}
