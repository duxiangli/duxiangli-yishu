/**
 * 离线草稿状态广播（纯内存事件仓）。
 *
 * 编辑器保存链路与移动壳之间只通过这里通信：胶囊显示「离线暂存中（已保本地）」，
 * 冲突卡片由移动壳订阅后弹出，避免把草稿引擎塞进 React 状态树。
 */
import type { OfflineDraft } from "./offline-drafts";

export interface DraftStatus {
  /** 本地待同步草稿数量。 */
  pending: number;
  /** 最近一次保存是否因断网降级为本地暂存。 */
  offline: boolean;
  /** 待用户处理的冲突草稿（同一时刻只保留一个，按先进先出）。 */
  conflicts: OfflineDraft[];
  /** 最近一次只读 GET 是否回退到了本地离线镜像。 */
  cacheFallback: boolean;
}

export const OFFLINE_DRAFT_EVENT = "yanfield:offline-draft-status";

const status: DraftStatus = { pending: 0, offline: false, conflicts: [], cacheFallback: false };
const listeners = new Set<(value: DraftStatus) => void>();

function emit(): void {
  const snapshot: DraftStatus = { pending: status.pending, offline: status.offline, conflicts: [...status.conflicts], cacheFallback: status.cacheFallback };
  for (const listener of listeners) listener(snapshot);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(OFFLINE_DRAFT_EVENT, { detail: snapshot }));
  }
}

export function getDraftStatus(): DraftStatus {
  return { pending: status.pending, offline: status.offline, conflicts: [...status.conflicts], cacheFallback: status.cacheFallback };
}

export function subscribeDraftStatus(listener: (value: DraftStatus) => void): () => void {
  listeners.add(listener);
  listener(getDraftStatus());
  return () => {
    listeners.delete(listener);
  };
}

export function setDraftPending(pending: number, offline: boolean): void {
  status.pending = Math.max(0, pending);
  status.offline = offline;
  emit();
}

/** 只读镜像回退标识：断网读缓存时置真，任一在线拉取成功即清除。 */
export function setCacheFallback(value: boolean): void {
  if (status.cacheFallback === value) return;
  status.cacheFallback = value;
  emit();
}

/** 记录一次「断网降级为本地暂存」。 */
export function markOfflineStashed(): void {
  status.offline = true;
  emit();
}

export function pushDraftConflict(draft: OfflineDraft): void {
  if (status.conflicts.some((item) => item.key === draft.key)) return;
  status.conflicts = [...status.conflicts, draft];
  emit();
}

export function removeDraftConflict(key: string): void {
  status.conflicts = status.conflicts.filter((item) => item.key !== key);
  emit();
}

export function resetDraftStatus(): void {
  status.pending = 0;
  status.offline = false;
  status.conflicts = [];
  status.cacheFallback = false;
  emit();
}
