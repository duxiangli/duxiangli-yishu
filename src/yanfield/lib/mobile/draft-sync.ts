/**
 * 草稿回写云端后的收尾与待同步推送编排（纯逻辑，可注入存储与同步依赖）。
 *
 * 关键不变量：只要某一章的草稿成功回写云端（编辑器保存成功路径或 syncDrafts 推送成功路径），
 * 就必须同步清掉该章已有的冲突卡片条目；否则页面上会一直残留
 * 「云端这一章已被电脑端改过」，而用户已经没有任何东西需要处理了。
 */
import {
  listPendingDrafts,
  syncOfflineDraft,
  type DraftStorage,
  type DraftSyncDeps,
} from "./offline-drafts";
import { pushDraftConflict, removeDraftConflict } from "./draft-status";

/** 保存成功（云端已回写）后的收尾：删掉本地暂存草稿，并清掉该章的冲突卡片。 */
export async function settlePushedDraft(storage: DraftStorage, key: string): Promise<void> {
  await storage.remove(key).catch(() => undefined);
  removeDraftConflict(key);
}

/**
 * 推送全部待同步草稿：云端已改一律登记冲突卡片等用户选择；
 * 推送成功则清掉该章已有的冲突卡片（推送失败的草稿原样保留，下次再试）。
 */
export async function syncPendingDrafts(
  storage: DraftStorage,
  hubOrigin: string | undefined,
  deps: DraftSyncDeps,
): Promise<string[]> {
  const pending = await listPendingDrafts(storage, hubOrigin);
  const pushed: string[] = [];
  for (const draft of pending) {
    const outcome = await syncOfflineDraft(storage, draft, deps);
    if (outcome.status === "conflict") {
      pushDraftConflict(outcome.draft, {
        ...(outcome.mergePreview !== undefined ? { mergePreview: outcome.mergePreview } : {}),
        ...(outcome.mergeConflicts ? { mergeConflicts: outcome.mergeConflicts } : {}),
        ...(outcome.server?.content !== undefined ? { serverContent: outcome.server.content } : {}),
      });
    }
    else if (outcome.status === "pushed") {
      removeDraftConflict(draft.key);
      pushed.push(draft.chapterId);
    }
  }
  return pushed;
}
