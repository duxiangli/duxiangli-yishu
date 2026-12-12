/**
 * 全能主编 / Agent 后台续跑与 runId 断线状态恢复（服务端专用）。
 *
 * - 客户端 SSE 断流不再中断后台 run：只有显式 cancel 才 abort AbortController
 * - 进行中的 run 持续把事件写进内存快照，供 GET /api/ai/agent/runs/:runId 恢复进度条与审阅卡片
 * - 进程重启后没有内存快照时回落到数据库里的 agent_runs 记录
 */
import { redactSecrets } from "@/lib/security/redact";
import type { AiStreamEvent, AiUsage } from "@/lib/types";
import { uid } from "@/lib/ui/cn";
import { runAgent } from "./run";
import { getRun, withAgentLinkTitles } from "./store";
import type { AgentChange, AgentRequest, AgentRun } from "./types";
import type {
  ChiefEditorPausedState,
  ChiefEditorStageUpdate,
  MemoryPatchProposal,
  TextPatchProposal,
} from "./v2/types";

const MAX_BUFFERED_EVENTS = 2000;
const MAX_RETAINED_RUNS = 50;

export interface AgentRunSnapshot {
  runId: string;
  status: AgentRun["status"] | "starting";
  novelId: string | null;
  chapterId: string | null;
  summary: string;
  error: string;
  /** 助手最终文本（流式 delta 累积；无流式时回落 run.summary）。 */
  finalText: string;
  chiefEditorStages: ChiefEditorStageUpdate[];
  chiefEditorPaused: ChiefEditorPausedState | null;
  /** 待审阅改动候选。 */
  changes: AgentChange[];
  textPatches: TextPatchProposal[];
  /** 记忆补丁建议（仅内存事件可得，数据库不落盘）。 */
  memoryPatches: MemoryPatchProposal[];
  usage: AiUsage | null;
  updatedAt: string;
  finished: boolean;
  cancelable: boolean;
}

export interface BackgroundRunEntry {
  key: string;
  runId: string | null;
  controller: AbortController;
  events: AiStreamEvent[];
  listeners: Set<(event: AiStreamEvent) => void>;
  snapshot: AgentRunSnapshot;
  finished: boolean;
  cancelRequested: boolean;
  whenFinished: Promise<void>;
  /** 订阅事件流；replay 默认重放已缓冲事件，便于重连恢复。 */
  subscribe(listener: (event: AiStreamEvent) => void, options?: { replay?: boolean }): () => void;
}

const entries = new Map<string, BackgroundRunEntry>();
const byRunId = new Map<string, BackgroundRunEntry>();
let activeRuns = 0;

function emptySnapshot(): AgentRunSnapshot {
  return {
    runId: "",
    status: "starting",
    novelId: null,
    chapterId: null,
    summary: "",
    error: "",
    finalText: "",
    chiefEditorStages: [],
    chiefEditorPaused: null,
    changes: [],
    textPatches: [],
    memoryPatches: [],
    usage: null,
    updatedAt: new Date().toISOString(),
    finished: false,
    cancelable: true,
  };
}

function applyToSnapshot(entry: BackgroundRunEntry, event: AiStreamEvent): void {
  const snapshot = entry.snapshot;
  snapshot.updatedAt = new Date().toISOString();
  if (event.type === "meta") {
    if (!entry.runId) {
      entry.runId = event.runId;
      snapshot.runId = event.runId;
      byRunId.set(event.runId, entry);
    }
    return;
  }
  if (event.type === "agent") {
    const run = event.run;
    snapshot.status = run.status;
    snapshot.novelId = run.novelId;
    snapshot.chapterId = run.chapterId;
    snapshot.summary = run.summary;
    snapshot.error = run.error;
    snapshot.changes = run.changes;
    snapshot.usage = run.usage;
    snapshot.chiefEditorStages = run.chiefEditorStages ?? [];
    snapshot.chiefEditorPaused = run.chiefEditorPaused ?? null;
    if (!snapshot.textPatches.length && run.textPatches?.length) snapshot.textPatches = [...run.textPatches];
    if (!snapshot.finalText) snapshot.finalText = run.summary;
    return;
  }
  if (event.type === "delta") {
    snapshot.finalText += event.text;
    return;
  }
  if (event.type === "text_patch") {
    snapshot.textPatches.push(event.proposal);
    return;
  }
  if (event.type === "memory_patch_proposal") {
    snapshot.memoryPatches.push(event.proposal);
    return;
  }
  if (event.type === "stage_update") {
    const stages = [...snapshot.chiefEditorStages];
    const index = stages.findIndex((stage) => stage.stage === event.update.stage);
    if (index >= 0) stages[index] = event.update;
    else stages.push(event.update);
    snapshot.chiefEditorStages = stages;
  }
}

function record(entry: BackgroundRunEntry, event: AiStreamEvent): void {
  entry.events.push(event);
  if (entry.events.length > MAX_BUFFERED_EVENTS) {
    entry.events.splice(0, entry.events.length - MAX_BUFFERED_EVENTS);
  }
  applyToSnapshot(entry, event);
  for (const listener of [...entry.listeners]) {
    try {
      listener(event);
    } catch {
      /* 订阅者异常绝不能影响后台 run */
    }
  }
}

function remove(entry: BackgroundRunEntry): void {
  entries.delete(entry.key);
  if (entry.runId && byRunId.get(entry.runId) === entry) byRunId.delete(entry.runId);
  entry.listeners.clear();
}

function prune(): void {
  const finished = [...entries.values()].filter((entry) => entry.finished);
  if (finished.length <= MAX_RETAINED_RUNS) return;
  finished.sort((a, b) => a.snapshot.updatedAt.localeCompare(b.snapshot.updatedAt));
  for (const entry of finished.slice(0, finished.length - MAX_RETAINED_RUNS)) remove(entry);
}

async function consume(entry: BackgroundRunEntry, request: AgentRequest, resolveFinished: () => void): Promise<void> {
  activeRuns += 1;
  try {
    for await (const event of runAgent(request, entry.controller.signal)) {
      record(entry, event);
    }
  } catch (error) {
    record(entry, {
      type: "error",
      message: redactSecrets(error instanceof Error ? error.message : "生成失败"),
      code: "server",
    });
  } finally {
    entry.finished = true;
    entry.snapshot.finished = true;
    entry.snapshot.cancelable = false;
    entry.snapshot.updatedAt = new Date().toISOString();
    activeRuns -= 1;
    resolveFinished();
    prune();
  }
}

/** 启动后台 run：立即返回，生成器在后台跑到完成，只有显式 cancel 才中断。 */
export function startBackgroundAgentRun(request: AgentRequest): BackgroundRunEntry {
  let resolveFinished: () => void = () => undefined;
  const whenFinished = new Promise<void>((resolve) => {
    resolveFinished = resolve;
  });
  const entry: BackgroundRunEntry = {
    key: uid("bgrun"),
    runId: null,
    controller: new AbortController(),
    events: [],
    listeners: new Set(),
    snapshot: emptySnapshot(),
    finished: false,
    cancelRequested: false,
    whenFinished,
    subscribe(listener, options) {
      if (options?.replay !== false) {
        for (const event of [...entry.events]) {
          try {
            listener(event);
          } catch {
            /* 忽略单个订阅者异常 */
          }
        }
      }
      if (entry.finished) return () => undefined;
      entry.listeners.add(listener);
      return () => {
        entry.listeners.delete(listener);
      };
    },
  };
  entries.set(entry.key, entry);
  void consume(entry, request, resolveFinished);
  return entry;
}

export function getBackgroundRun(runId: string): BackgroundRunEntry | undefined {
  return byRunId.get(runId);
}

/** 显式取消：这是唯一会中断后台 run 的入口。 */
export function cancelBackgroundRun(runId: string): boolean {
  const entry = byRunId.get(runId);
  if (!entry || entry.finished) return false;
  entry.cancelRequested = true;
  entry.controller.abort();
  return true;
}

export function hasActiveBackgroundRuns(): boolean {
  return activeRuns > 0;
}

function snapshotFromRun(run: AgentRun): AgentRunSnapshot {
  const value = withAgentLinkTitles(run);
  return {
    runId: value.id,
    status: value.status,
    novelId: value.novelId,
    chapterId: value.chapterId,
    summary: value.summary,
    error: value.error,
    finalText: value.summary,
    chiefEditorStages: value.chiefEditorStages ?? [],
    chiefEditorPaused: value.chiefEditorPaused ?? null,
    changes: value.changes,
    textPatches: value.textPatches ?? [],
    memoryPatches: [],
    usage: value.usage,
    updatedAt: value.updatedAt,
    finished: value.status !== "running",
    cancelable: false,
  };
}

/** 最新运行快照：优先内存（保留记忆补丁建议等未落盘信息），否则回落数据库。 */
export function getAgentRunSnapshot(runId: string): AgentRunSnapshot {
  const entry = byRunId.get(runId);
  if (!entry) return snapshotFromRun(getRun(runId));
  const snapshot = entry.snapshot;
  return {
    ...snapshot,
    chiefEditorStages: [...snapshot.chiefEditorStages],
    changes: [...snapshot.changes],
    textPatches: [...snapshot.textPatches],
    memoryPatches: [...snapshot.memoryPatches],
  };
}
