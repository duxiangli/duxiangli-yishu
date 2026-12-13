/**
 * 离线草稿运行时胶水：存储单例、章节同步依赖与断网判定。
 *
 * 只有移动壳（isMobileShell）才启用；桌面端与网页端 getDraftStorage() 恒为 null，
 * 保存链路完全走原逻辑。
 */
import { apiGet, apiPatch } from "@/lib/client/api";
import type { Chapter } from "@/lib/types";
import { getActiveHubConnection, hubOrigin, isMobileShell } from "./hub-connection";
import {
  createIndexedDbDraftStorage,
  createMemoryDraftStorage,
  listPendingDrafts,
  type DraftStorage,
  type DraftSyncDeps,
} from "./offline-drafts";
import { setDraftPending } from "./draft-status";

let storage: DraftStorage | null = null;

export function getDraftStorage(): DraftStorage | null {
  if (!isMobileShell()) return null;
  if (!storage) storage = createIndexedDbDraftStorage() ?? createMemoryDraftStorage();
  return storage;
}

/** 断网判定：fetch 失败（TypeError / 网络类报错）或系统明确离线。 */
export function isNetworkError(error: unknown): boolean {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true;
  if (error instanceof TypeError) return true;
  return error instanceof Error && /network|fetch failed|failed to fetch/i.test(error.message);
}

/** 草稿同步用的章节读写（走统一 API 出口，远程中枢态自动带 Bearer）。 */
export function createChapterSyncDeps(): DraftSyncDeps {
  return {
    async fetchServerChapter(chapterId) {
      const chapter = await apiGet<Chapter>(`/api/chapters/${encodeURIComponent(chapterId)}`);
      return {
        updatedAt: chapter.updatedAt,
        title: chapter.title,
        content: chapter.content,
        summary: chapter.summary,
        notes: chapter.notes,
        status: chapter.status,
        orderIndex: chapter.orderIndex,
        volumeId: chapter.volumeId,
      };
    },
    async pushDraft(draft, expectedUpdatedAt) {
      const updated = await apiPatch<Chapter>(`/api/chapters/${encodeURIComponent(draft.chapterId)}`, {
        title: draft.title,
        content: draft.content,
        expectedUpdatedAt,
      });
      return { updatedAt: updated.updatedAt };
    },
  };
}

/** 重新统计待同步草稿数量并广播给状态胶囊。 */
export async function refreshPendingCount(): Promise<void> {
  const store = getDraftStorage();
  if (!store) return;
  const connection = getActiveHubConnection();
  const pending = await listPendingDrafts(store, connection ? hubOrigin(connection.hubUrl) : undefined);
  setDraftPending(pending.length, pending.length > 0);
}
