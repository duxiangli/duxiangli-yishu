"use client";
import {t} from "@/lib/i18n/core";
import type {AgentRun} from "./types";
import type {EditorBridge} from "@/lib/editor/bridge";
import type {Chapter} from "@/lib/types";
import {apiPost, notifyDataChanged} from "@/lib/client/api";

const EVENT_NAMESPACE = "yanfield:agent";
export const AGENT_UPDATED = `${EVENT_NAMESPACE}-updated`;
export const AGENT_REVIEW_READY = `${EVENT_NAMESPACE}-review-ready`;
export const AGENT_COMMIT_CHANGED = `${EVENT_NAMESPACE}-commit-changed`;
const inFlight = new Set<string>();

function emit(name: string, detail: unknown): void {
  window.dispatchEvent(new CustomEvent(name, { detail }));
}

export function isAgentCommitting(id: string): boolean {
  return inFlight.has(id);
}

export function broadcastRun(run: AgentRun): void {
  emit(AGENT_UPDATED, run);
}

export const requestAutoReview = (run: AgentRun): void => emit(AGENT_REVIEW_READY, run);

/** 打开审阅时的定位信息：patchIndex 指向 run.textPatches 的下标，用于滚动到该补丁对应的改动块 */
export interface AgentReviewFocus {
  patchIndex?: number;
}

export function openAgentReview(run: AgentRun, changeId: string, focus?: AgentReviewFocus): void {
  emit("yanfield:agent-review", { run, changeId, focus });
}

function touchedCurrentChapter(run: AgentRun, chapterId: string | null | undefined): boolean {
  if (chapterId === undefined || chapterId === null) return false;
  return run.changes.some((change) => {
    if (change.kind !== "chapter") return false;
    if (change.state !== "applied" && change.state !== "reverted") return false;
    if (change.state === "reverted" && !change.before) return false;
    return (
      change.appliedId === chapterId ||
      change.chapterPair?.second.id === chapterId ||
      Boolean(change.chapterBatch?.entries.some((entry) => entry.before.id === chapterId))
    );
  });
}

async function refreshSavedChapter(bridge: EditorBridge | null, chapterId: string | null | undefined): Promise<void> {
  if (chapterId === undefined || chapterId === null) return;
  const { apiGet } = await import("@/lib/client/api");
  const chapter = await apiGet<Chapter>(`/api/chapters/${chapterId}`).catch(() => undefined);
  if (!chapter) return;
  bridge?.syncSaved?.(chapter);
}

function setInputLocked(bridge: EditorBridge | null, locked: boolean): void {
  bridge?.setReadOnly?.(locked);
}

export async function commitAgent(
  run: Pick<AgentRun, "id" | "novelId">,
  body: Record<string, unknown>,
  bridge: EditorBridge | null,
): Promise<AgentRun> {
  if (inFlight.has(run.id)) throw new Error(t("正在保存本轮改动"));
  inFlight.add(run.id);
  emit(AGENT_COMMIT_CHANGED, run.id);
  const release = (): void => {
    inFlight.delete(run.id);
    emit(AGENT_COMMIT_CHANGED, run.id);
    setInputLocked(bridge, false);
  };
  try {
    // 提交前先冻结输入，避免键盘输入与保存并发把内容覆盖。
    setInputLocked(bridge, true);
    await bridge?.flush?.();
    const result = await apiPost<AgentRun>(`/api/ai/agent/${run.id}/apply`, { ...body, novelId: run.novelId });
    broadcastRun(result);
    notifyDataChanged("agent");
    const current = bridge?.getChapterId?.();
    if (touchedCurrentChapter(result, current)) await refreshSavedChapter(bridge, current);
    return result;
  } finally {
    release();
  }
}
