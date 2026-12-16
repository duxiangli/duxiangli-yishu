import type { ChapterDraft } from "./useChapterDraft";

type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const RECOVERY_PREFIX = "yanfield:editor:recovery:";
const ALLOWED_STATUS: unknown[] = ["draft", "revising", "done"];

function invalidDraftFormat(): never {
  throw new Error("临时草稿格式无效");
}

function looksLikeDraft(value: unknown, chapterId: string): value is ChapterDraft {
  if (typeof value !== "object" || value === null) return false;
  const row = value as Partial<Record<keyof ChapterDraft, unknown>>;
  if (row.chapterId !== chapterId) return false;
  if (row.expectedUpdatedAt !== undefined && row.expectedUpdatedAt !== null && typeof row.expectedUpdatedAt !== "string") {
    return false;
  }
  if (typeof row.title !== "string" || typeof row.content !== "string" || typeof row.summary !== "string") {
    return false;
  }
  if (!ALLOWED_STATUS.includes(row.status)) return false;
  return typeof row.wordCount === "number" && Number.isFinite(row.wordCount);
}

/** 比较两份草稿的用户可见内容是否一致（不含版本戳）。 */
export function sameChapterDraft(left: ChapterDraft, right: ChapterDraft): boolean {
  const checks: boolean[] = [
    left.chapterId === right.chapterId,
    left.title === right.title,
    left.content === right.content,
    left.summary === right.summary,
    left.status === right.status,
    left.wordCount === right.wordCount,
  ];
  return checks.every(Boolean);
}

/** 读取章节的浏览器临时草稿；不存在返回 null，损坏或结构非法则抛错。 */
export function readRecoveryDraft(storage: DraftStorage, chapterId: string): ChapterDraft | null {
  const serialized = storage.getItem(RECOVERY_PREFIX + chapterId);
  if (serialized === null) return null;
  const parsed: unknown = JSON.parse(serialized);
  if (typeof parsed !== "object" || parsed === null) invalidDraftFormat();
  const envelope = parsed as { version?: unknown; draft?: unknown };
  if (envelope.version !== 1) invalidDraftFormat();
  if (!looksLikeDraft(envelope.draft, chapterId)) invalidDraftFormat();
  return envelope.draft;
}

/** 写入章节的浏览器临时草稿（带版本信封）。 */
export function writeRecoveryDraft(storage: DraftStorage, draft: ChapterDraft): void {
  const envelope = { version: 1, draft };
  storage.setItem(RECOVERY_PREFIX + draft.chapterId, JSON.stringify(envelope));
}

/** 仅当存储中的草稿与给定草稿内容一致时才移除。 */
export function removeMatchingRecoveryDraft(storage: DraftStorage, draft: ChapterDraft): void {
  const stored = readRecoveryDraft(storage, draft.chapterId);
  if (stored !== null && sameChapterDraft(stored, draft)) {
    storage.removeItem(RECOVERY_PREFIX + draft.chapterId);
  }
}

/** 整库恢复后清除所有浏览器临时草稿。 */
export function clearRecoveryDrafts(storage: Pick<Storage, "length" | "key" | "removeItem">): void {
  const doomedKeys: string[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (typeof key === "string" && key.startsWith(RECOVERY_PREFIX)) doomedKeys.push(key);
  }
  doomedKeys.forEach((key) => storage.removeItem(key));
}
