/**
 * M2 三方决策矩阵（纯函数，零 Node 依赖，可浏览器/单测直跑）。
 *
 * base/local/remote 以 hash+struct 判等（updatedAt 不参与）：
 * - remote==base && local!=base → push；
 * - local==base && remote!=base → pull（fast-forward）；
 * - 双方都==base → noop；双方都!=base 且 local==remote → converge；
 * - 双方都!=base 且相异 → conflict（M2 只标记不合并，diff3 留给 M3）；
 * - 清单缺席 + 基线存在 = 对端删除；与本地变更冲突 → conflict-delete。
 */
import type { BaselineEntry, SyncDecision, SyncEntitySnapshot } from "./types";

type Version = Pick<SyncEntitySnapshot, "hash" | "struct">;

export function sameEntity(a: Version | undefined | null, b: Version | undefined | null): boolean {
  if (!a || !b) return false;
  return a.hash === b.hash && a.struct === b.struct;
}

export function decideEntity(input: {
  base?: BaselineEntry;
  local?: SyncEntitySnapshot;
  remote?: SyncEntitySnapshot;
}): SyncDecision {
  const { base, local, remote } = input;
  if (!base) {
    if (local && !remote) return "create-remote";
    if (!local && remote) return "create-local";
    if (local && remote) return sameEntity(local, remote) ? "converge" : "conflict";
    return "noop";
  }
  if (local && !remote) return sameEntity(local, base) ? "delete-local" : "conflict-delete";
  if (!local && remote) return sameEntity(remote, base) ? "delete-remote" : "conflict-delete";
  if (!local && !remote) return "delete-converge";
  const localChanged = !sameEntity(local, base);
  const remoteChanged = !sameEntity(remote, base);
  if (!localChanged && !remoteChanged) return "noop";
  if (localChanged && !remoteChanged) return "push";
  if (!localChanged && remoteChanged) return "pull";
  return sameEntity(local, remote) ? "converge" : "conflict";
}
