import { ApiError } from "@/lib/api-utils"
import type { ChapterVersion, ChapterVersionSummary } from "@/lib/chapter-version"
import * as repo from "@/lib/repo"
import type { Chapter, ChapterLock } from "@/lib/types"
import { countWords, uid } from "@/lib/ui/cn"
import { listChapterLocks, reanchorChapterLocks, replaceChapterLocks } from "@/lib/locks/repo"
import { all, get, nowIso, run, tx } from "./index"

/**
 * 章节版本历史（手动快照 / 恢复 / 清理）。
 *
 * 三条硬约束：
 *  1. 恢复前先把「当前正文」存成 `before_restore` 快照——否则恢复就是不可撤销的覆盖；
 *  2. 所有写入口都带乐观锁（`expectedUpdatedAt`），库里已更新就 409，不猜谁对；
 *  3. 恢复正文后要重锚锁金句、把后续档案标脏，否则金句会指向旧偏移。
 *
 * 结构：库里存的是 snake_case 行，对外一律转成摘要/详情两种视图，
 * 因此「查询列 → 视图」的映射只有一处，列表与详情不会各自漂移。
 */

type SnapshotSource = ChapterVersionSummary["source"]
type SnapshotKind = "manual" | "before_restore"

/** 表结构原样的一行；字段名与列名一一对应。 */
interface VersionRecord {
  id: string
  chapter_title: string
  word_count: number
  source: SnapshotSource
  created_at: string
  content?: string
  locks?: string | null
}

const SUMMARY_COLUMNS = ["id", "chapter_title", "word_count", "source", "created_at"] as const;
const BODY_COLUMNS = [...SUMMARY_COLUMNS, "content", "locks"] as const;
const INSERT_COLUMNS = [
  "id",
  "novel_id",
  "chapter_id",
  "chapter_title",
  "content",
  "word_count",
  "locks",
  "source",
  "created_at",
] as const;
const PLACEHOLDERS = INSERT_COLUMNS.map(() => "?").join(", ");

function summaryOf(record: VersionRecord): ChapterVersionSummary {
  return {
    id: record.id,
    chapterTitle: record.chapter_title,
    wordCount: record.word_count,
    source: record.source,
    createdAt: record.created_at,
  }
}

function locksFrom(raw: string | null | undefined): ChapterLock[] | undefined {
  if (!raw) return undefined
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as ChapterLock[]) : undefined
  } catch {
    return undefined
  }
}

function chapterOr404(chapterId: string): Chapter {
  const chapter = repo.getChapter(chapterId)
  if (!chapter) throw new ApiError("章节不存在", 404)
  return chapter
}

/** 乐观锁：编辑端拿到的 updatedAt 与库里的不一致就拒绝写入。 */
function chapterAtRevision(chapterId: string, expectedUpdatedAt: string): Chapter {
  const chapter = chapterOr404(chapterId)
  if (chapter.updatedAt !== expectedUpdatedAt) {
    throw new ApiError("章节已有新修改，请重新打开后再操作", 409)
  }
  return chapter
}

/** 把章节此刻的正文连同锁金句落成一条快照。 */
function snapshotChapter(chapter: Chapter, kind: SnapshotKind): ChapterVersionSummary {
  const snapshot: ChapterVersionSummary = {
    id: uid("version"),
    chapterTitle: chapter.title,
    wordCount: chapter.wordCount,
    source: kind,
    createdAt: nowIso(),
  }
  run(
    `INSERT INTO chapter_versions (${INSERT_COLUMNS.join(", ")}) VALUES (${PLACEHOLDERS})`,
    [
      snapshot.id,
      chapter.novelId,
      chapter.id,
      snapshot.chapterTitle,
      chapter.content,
      snapshot.wordCount,
      JSON.stringify(listChapterLocks(chapter.id)),
      kind,
      snapshot.createdAt,
    ],
  )
  return snapshot
}

/** 把快照正文写回章节，并按快照状态处理锁金句与档案新鲜度。 */
function applySnapshot(chapter: Chapter, target: ChapterVersion): Chapter {
  const rewritten = repo.updateChapter(chapter.id, {
    content: target.content,
    wordCount: countWords(target.content),
  })
  if (target.locks !== undefined) replaceChapterLocks(chapter.id, target.locks)
  reanchorChapterLocks(chapter.id)
  repo.markArchiveStale(chapter.id)
  // 目录顺序可跨卷复用同一组局部章号，因此整本标记后续档案过期。
  repo.markArchivesStaleAfter(chapter.novelId, -1)
  return rewritten
}

export function hasChapterVersions(chapterId: string): boolean {
  return get("SELECT 1 FROM chapter_versions WHERE chapter_id = ? LIMIT 1", [chapterId]) !== undefined
}

export function listChapterVersions(chapterId: string): ChapterVersionSummary[] {
  chapterOr404(chapterId)
  const records = all<VersionRecord>(
    // created_at 相同的两条（同毫秒）用 rowid 兜底，保证「新在前」稳定。
    `SELECT ${SUMMARY_COLUMNS.join(", ")} FROM chapter_versions WHERE chapter_id = ? ORDER BY created_at DESC, rowid DESC`,
    [chapterId],
  )
  return records.map(summaryOf)
}

export function getChapterVersion(chapterId: string, versionId: string): ChapterVersion {
  const record = get<VersionRecord>(
    `SELECT ${BODY_COLUMNS.join(", ")} FROM chapter_versions WHERE chapter_id = ? AND id = ?`,
    [chapterId, versionId],
  )
  if (!record) throw new ApiError("章节版本不存在", 404)
  return { ...summaryOf(record), content: record.content ?? "", locks: locksFrom(record.locks) }
}

export function createChapterVersion(chapterId: string, expectedUpdatedAt: string): ChapterVersionSummary {
  return tx(() => snapshotChapter(chapterAtRevision(chapterId, expectedUpdatedAt), "manual"))
}

export function restoreChapterVersion(chapterId: string, versionId: string, expectedUpdatedAt: string): Chapter {
  return tx(() => {
    const current = chapterAtRevision(chapterId, expectedUpdatedAt)
    const target = getChapterVersion(chapterId, versionId)
    if (current.content === target.content) return current
    // 先把「恢复前」的正文留档，恢复才有回头路。
    snapshotChapter(current, "before_restore")
    return applySnapshot(current, target)
  })
}

export function deleteChapterVersion(chapterId: string, versionId: string): void {
  const result = run("DELETE FROM chapter_versions WHERE chapter_id = ? AND id = ?", [chapterId, versionId])
  if (!result.changes) throw new ApiError("章节版本不存在", 404)
}
