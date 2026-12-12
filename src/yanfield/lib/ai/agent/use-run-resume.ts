"use client";

/**
 * 全能主编 / Agent 断线自动续接（前端）。
 *
 * - 拿到 runId 立刻写恢复槽；终态或用户确认后清槽；
 * - SSE 意外中断、切回前台、刷新重载时轮询 GET /api/ai/agent/runs/:runId，
 *   带指数退避并在终态停止；
 * - 「停止生成」时同步调用 POST .../cancel，真正中止服务端后台任务。
 *
 * 纯逻辑（读写槽、退避、终态判定、快照折算）都在 resume-slot.ts，这里只做定时器与网络。
 */
import * as React from "react";
import { apiGet, apiPost } from "@/lib/client/api";
import type { AgentRun } from "./types";
import {
  clearResumeSlot,
  isResumable,
  isTerminalSnapshot,
  mergeSnapshotIntoRun,
  nextResumeDelayMs,
  readResumeSlot,
  writeResumeSlot,
  type AgentRunSnapshotLike,
  type ResumeSlot,
  type StorageLike,
} from "./resume-slot";

/** 轮询彻底失败前最多重试多少次（1s→2s→4s… 累计约一分钟）。 */
const MAX_POLL_FAILURES = 8;

export interface AgentRunResumeHandlers {
  /** 每次轮询成功：snapshot 是服务端原文，run 是折算后的 AgentRun。 */
  onProgress: (input: { snapshot: AgentRunSnapshotLike; run: AgentRun; live: boolean }) => void;
  /** 终态：run 已补齐（steps / thoughts / references），恢复槽已清理。 */
  onSettled: (input: { run: AgentRun; live: boolean }) => void;
  /** 续接彻底失败（例如 runId 已不存在）。 */
  onFailed?: (message: string) => void;
}

export interface AgentRunResumeController {
  /** 拿到 runId 后写槽。 */
  track: (slot: Omit<ResumeSlot, "at">) => void;
  /** 流正常收尾或用户已确认处理：清槽。 */
  release: (runId?: string) => void;
  /** 开始续接；live=true 表示气泡还活着，可以直接回填。 */
  resume: (slot: ResumeSlot, live: boolean) => void;
  stop: () => void;
  /** 显式取消服务端后台 run，并清槽。 */
  cancelRemote: (runId: string) => Promise<void>;
  readSlot: () => ResumeSlot | null;
  isResuming: () => boolean;
}

function browserStorage(): StorageLike | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

export function useAgentRunResume(
  handlers: AgentRunResumeHandlers,
  fallback: { novelId: string; chapterId: string | null },
): AgentRunResumeController {
  const handlersRef = React.useRef(handlers);
  handlersRef.current = handlers;
  const fallbackRef = React.useRef(fallback);
  fallbackRef.current = fallback;

  const storage = React.useMemo(browserStorage, []);
  const timerRef = React.useRef<number | null>(null);
  const attemptRef = React.useRef(0);
  const activeRef = React.useRef<string | null>(null);
  const runRef = React.useRef<AgentRun | undefined>(undefined);
  const aliveRef = React.useRef(true);

  React.useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = null;
    };
  }, []);

  const stop = React.useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    attemptRef.current = 0;
    activeRef.current = null;
  }, []);

  const track = React.useCallback(
    (slot: Omit<ResumeSlot, "at">) => {
      writeResumeSlot(storage, { ...slot, at: Date.now() });
    },
    [storage],
  );

  const release = React.useCallback(
    (runId?: string) => {
      clearResumeSlot(storage, runId);
    },
    [storage],
  );

  const readSlot = React.useCallback(() => readResumeSlot(storage), [storage]);

  const isResuming = React.useCallback(() => activeRef.current !== null, []);

  const resume = React.useCallback(
    (slot: ResumeSlot, live: boolean) => {
      if (!isResumable(slot)) {
        clearResumeSlot(storage, slot.runId);
        return;
      }
      // 同一 runId 已经在续接：别叠第二条轮询。
      if (activeRef.current === slot.runId) return;
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      attemptRef.current = 0;
      activeRef.current = slot.runId;

      const poll = async () => {
        if (!aliveRef.current || activeRef.current !== slot.runId) return;
        let snapshot: AgentRunSnapshotLike;
        try {
          snapshot = await apiGet<AgentRunSnapshotLike>(`/api/ai/agent/runs/${encodeURIComponent(slot.runId)}`);
        } catch (error) {
          if (!aliveRef.current || activeRef.current !== slot.runId) return;
          attemptRef.current += 1;
          if (attemptRef.current > MAX_POLL_FAILURES) {
            stop();
            handlersRef.current.onFailed?.(error instanceof Error ? error.message : String(error));
            return;
          }
          timerRef.current = window.setTimeout(() => {
            void poll();
          }, nextResumeDelayMs(attemptRef.current));
          return;
        }
        if (!aliveRef.current || activeRef.current !== slot.runId) return;
        const merged = mergeSnapshotIntoRun(runRef.current, snapshot, fallbackRef.current);
        runRef.current = merged;
        handlersRef.current.onProgress({ snapshot, run: merged, live });
        if (!isTerminalSnapshot(snapshot)) {
          attemptRef.current += 1;
          timerRef.current = window.setTimeout(() => {
            void poll();
          }, nextResumeDelayMs(attemptRef.current));
          return;
        }
        // 终态：补一次完整 run（快照里没有 steps / thoughts / references），然后清槽停止。
        const full = await apiGet<AgentRun>(
          `/api/ai/agent/${encodeURIComponent(slot.runId)}?novelId=${encodeURIComponent(merged.novelId)}`,
        ).catch(() => null);
        const settled = full ?? merged;
        runRef.current = settled;
        clearResumeSlot(storage, slot.runId);
        stop();
        handlersRef.current.onSettled({ run: settled, live });
      };

      void poll();
    },
    [storage, stop],
  );

  const cancelRemote = React.useCallback(
    async (runId: string) => {
      stop();
      clearResumeSlot(storage, runId);
      try {
        await apiPost(`/api/ai/agent/runs/${encodeURIComponent(runId)}/cancel`, {});
      } catch {
        /* 取消请求失败不阻塞本地停止：最坏是后台多跑一会儿，下一次续接会如实同步终态。 */
      }
    },
    [storage, stop],
  );

  return React.useMemo(
    () => ({ track, release, resume, stop, cancelRemote, readSlot, isResuming }),
    [track, release, resume, stop, cancelRemote, readSlot, isResuming],
  );
}
