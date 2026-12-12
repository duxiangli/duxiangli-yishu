/**
 * 全能主编 / Agent 断线自动续接的恢复槽与轮询退避（纯逻辑，零 React / DOM 依赖）。
 *
 * - 拿到 runId 立刻写槽；运行终态或用户确认处理后清槽；
 * - SSE 意外中断、切回前台、刷新重载时读槽决定是否续接；
 * - 快照类型按结构声明：前端绝不能 import 服务端的 background.ts（它会拉进 node:sqlite）。
 */
import type { AgentRun } from "./types";

export const RESUME_SLOT_KEY = "yanfield:agent-resume-slot:v1";
/** 超过这个时长的槽视为过期（例如换了设备或隔了几天），不再自动续接。 */
export const RESUME_MAX_AGE_MS = 6 * 60 * 60 * 1000;
export const RESUME_BASE_DELAY_MS = 1000;
export const RESUME_MAX_DELAY_MS = 15000;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface ResumeSlot {
  runId: string;
  novelId: string;
  chapterId: string | null;
  /** 写入时间戳（毫秒）。 */
  at: number;
  /** 发起轮次的会话页签与气泡 id，用于把进度接回原来的气泡。 */
  tabKey?: string;
  assistantId?: string;
}

export function readResumeSlot(
  storage: StorageLike | null | undefined,
  now: number = Date.now(),
  /** 清槽护栏要读「当前槽是谁」，那时不能因为过期就当它不存在。 */
  options?: { allowExpired?: boolean },
): ResumeSlot | null {
  if (!storage) return null;
  let raw: string | null = null;
  try {
    raw = storage.getItem(RESUME_SLOT_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const value = parsed as Record<string, unknown>;
  const runId = typeof value.runId === "string" ? value.runId.trim() : "";
  const novelId = typeof value.novelId === "string" ? value.novelId.trim() : "";
  const at = typeof value.at === "number" && Number.isFinite(value.at) ? value.at : 0;
  if (!runId || !novelId || !at) return null;
  if (!options?.allowExpired && now - at > RESUME_MAX_AGE_MS) return null;
  return {
    runId,
    novelId,
    chapterId: typeof value.chapterId === "string" ? value.chapterId : null,
    at,
    ...(typeof value.tabKey === "string" ? { tabKey: value.tabKey } : {}),
    ...(typeof value.assistantId === "string" ? { assistantId: value.assistantId } : {}),
  };
}

export function writeResumeSlot(storage: StorageLike | null | undefined, slot: ResumeSlot): boolean {
  if (!storage) return false;
  try {
    storage.setItem(RESUME_SLOT_KEY, JSON.stringify(slot));
    return true;
  } catch {
    return false;
  }
}

/** 清槽；传了 runId 时只清自己这一轮，避免误删别的轮次。 */
export function clearResumeSlot(storage: StorageLike | null | undefined, runId?: string): void {
  if (!storage) return;
  try {
    if (runId) {
      const current = readResumeSlot(storage, 0, { allowExpired: true });
      if (current && current.runId !== runId) return;
    }
    storage.removeItem(RESUME_SLOT_KEY);
  } catch {
    /* 存储被禁用时静默忽略 */
  }
}

export function isResumable(slot: ResumeSlot | null, now: number = Date.now()): boolean {
  return Boolean(slot && slot.runId && now - slot.at <= RESUME_MAX_AGE_MS);
}

/** 指数退避：1s → 2s → 4s → 8s → 15s 封顶。 */
export function nextResumeDelayMs(attempt: number): number {
  const safe = Number.isFinite(attempt) ? Math.max(0, Math.floor(attempt)) : 0;
  return Math.min(RESUME_MAX_DELAY_MS, RESUME_BASE_DELAY_MS * 2 ** safe);
}

export function isTerminalRunStatus(status: string): boolean {
  return status !== "running" && status !== "starting";
}

/** 服务端 GET /api/ai/agent/runs/:runId 的响应结构（按结构声明，不 import 服务端模块）。 */
export interface AgentRunSnapshotLike {
  runId: string;
  status: string;
  novelId: string | null;
  chapterId: string | null;
  summary: string;
  error: string;
  finalText: string;
  chiefEditorStages: unknown[];
  chiefEditorPaused: unknown | null;
  changes: AgentRun["changes"];
  textPatches: NonNullable<AgentRun["textPatches"]>;
  memoryPatches: unknown[];
  usage: AgentRun["usage"] | null;
  updatedAt: string;
  finished: boolean;
  cancelable: boolean;
}

export function isTerminalSnapshot(snapshot: Pick<AgentRunSnapshotLike, "finished" | "status">): boolean {
  return snapshot.finished || isTerminalRunStatus(snapshot.status);
}

function normalizeRunStatus(status: string): AgentRun["status"] {
  if (status === "ready" || status === "complete" || status === "aborted" || status === "error") return status;
  return "running";
}

const EMPTY_USAGE: AgentRun["usage"] = {
  promptTokens: 0,
  completionTokens: 0,
  totalTokens: 0,
  latencyMs: 0,
};

/**
 * 把服务端快照折算回气泡可渲染的 AgentRun。
 * 已有 run 时保留 steps / thoughts / references 等快照里没有的字段，只覆盖进度相关部分。
 */
export function mergeSnapshotIntoRun(
  run: AgentRun | undefined,
  snapshot: AgentRunSnapshotLike,
  fallback: { novelId: string; chapterId: string | null },
): AgentRun {
  const status = normalizeRunStatus(snapshot.status);
  const base: AgentRun = run ?? {
    id: snapshot.runId,
    novelId: snapshot.novelId ?? fallback.novelId,
    chapterId: snapshot.chapterId ?? fallback.chapterId,
    request: "",
    status,
    summary: "",
    error: "",
    steps: [],
    changes: [],
    references: [],
    usage: snapshot.usage ?? EMPTY_USAGE,
    model: "",
    provider: "",
    preview: "",
    createdAt: snapshot.updatedAt,
    updatedAt: snapshot.updatedAt,
  };
  return {
    ...base,
    id: snapshot.runId,
    novelId: snapshot.novelId ?? base.novelId,
    chapterId: snapshot.chapterId ?? base.chapterId,
    status,
    summary: snapshot.summary || base.summary,
    error: snapshot.error || "",
    changes: snapshot.changes.length ? snapshot.changes : base.changes,
    ...(snapshot.textPatches.length ? { textPatches: snapshot.textPatches } : {}),
    ...(snapshot.chiefEditorStages.length
      ? { chiefEditorStages: snapshot.chiefEditorStages as AgentRun["chiefEditorStages"] }
      : {}),
    ...(snapshot.chiefEditorPaused
      ? { chiefEditorPaused: snapshot.chiefEditorPaused as AgentRun["chiefEditorPaused"] }
      : {}),
    usage: snapshot.usage ?? base.usage,
    updatedAt: snapshot.updatedAt,
  };
}
