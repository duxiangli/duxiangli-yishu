import { diffBlocks, splitBlocks } from "@/lib/diff/blocks";
import { isChapterOperation, type AgentChange, type AgentRun } from "@/lib/ai/agent/types";

/** 打开审阅时的定位信息：patchIndex 指向 run.textPatches 的下标。 */
export interface AgentReviewFocus { patchIndex?: number }
export interface AgentReviewState { run: AgentRun; changeId: string; focus?: AgentReviewFocus }

/** 把一条章节候选展开为「改动前 / 改动后」对照段；不可审阅的候选返回空数组。 */
export function chapterReviewSections(change: AgentChange) {
  if (change.kind !== "chapter") return [];
  if (change.chapterBatch) {
    const rows: Array<{ chapterId: string; title: string; before: string; after: string }> = [];
    change.chapterBatch.entries.forEach((entry) => {
      const applied = change.state === "applied" ? entry.saved?.content : undefined;
      const nextContent = applied ?? entry.after.content;
      if (nextContent === undefined || nextContent === entry.before.content) return;
      rows.push({
        chapterId: entry.before.id,
        title: entry.after.title ?? entry.before.title,
        before: entry.before.content,
        after: nextContent,
      });
    });
    return rows;
  }
  if (isChapterOperation(change)) return [];
  const applied = change.state === "applied" ? change.saved?.content : undefined;
  const nextContent = applied ?? change.after.content;
  if (typeof nextContent !== "string") return [];
  return [{
    title: change.title,
    chapterId: change.appliedId ?? change.targetId,
    after: nextContent,
    before: String(change.before?.content ?? ""),
  }];
}

/** 一个审阅候选的稳定标识：`${runId}:${changeId}`。 */
export function reviewKey(runId: string, changeId: string): string {
  return [runId, changeId].join(":");
}

/**
 * 无点击时自动打开审阅的待处理章节候选：
 * 仅 ready 的 run 参与；seen 中已看过的候选不再弹出；
 * 多个待处理候选时优先当前打开章节，否则取最早一个。
 */
export function autoReviewChange(
  run: AgentRun,
  seen: ReadonlySet<string>,
  currentChapterId?: string | null,
): AgentChange | null {
  if (run.status !== "ready") return null;
  const isVisibleCandidate = (change: AgentChange): boolean =>
    change.kind === "chapter" &&
    change.state === "pending" &&
    !isChapterOperation(change) &&
    !seen.has([run.id, change.id].join(":"));

  let earliest: AgentChange | null = null;
  for (const change of run.changes) {
    if (!isVisibleCandidate(change)) continue;
    if (earliest === null) earliest = change;
    if (currentChapterId && (change.appliedId || change.targetId) === currentChapterId) {
      return change;
    }
  }
  return earliest;
}

/** 待处理审阅在提交或丢弃后关闭；历史记录仍留在抽屉中。 */
export function updateAgentReview(
  current: AgentReviewState | null,
  run: AgentRun,
): AgentReviewState | null {
  if (current === null || current.run.id !== run.id) return current;
  if (current.run.updatedAt > run.updatedAt) return current;
  const previous = current.run.changes.find((item) => item.id === current.changeId);
  const latest = run.changes.find((item) => item.id === current.changeId);
  if (previous?.state === "pending" && latest?.state !== "pending") return null;
  return Object.assign({}, current, { run });
}

/** 空章 / 新章合并为一个审阅单元；常规定稿保留原始 diff id。 */
export function reviewUnits(before: string, after: string) {
  const changes = diffBlocks(before, after);
  const beforeHasProse = splitBlocks(before).some((block) => block.text.trim() !== "");
  if (!beforeHasProse && changes.items.length > 0) {
    const combined = splitBlocks(after).map((block) => block.text).join("\n\n");
    return [{
      anchorId: null,
      afterText: combined,
      id: "new-content",
      type: "added" as const,
      ids: changes.items.map((item) => item.id),
    }];
  }
  return changes.items.map((item) => Object.assign({}, item, { ids: [item.id] }));
}
