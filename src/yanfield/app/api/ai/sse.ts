import type { AiStreamEvent } from "@/lib/types";
import { redactSecrets } from "@/lib/security/redact";
import { ApiError } from "@/lib/api-utils";
import { isWorkspaceMutationLocked } from "@/lib/workspace/mutation-lock";
import { hasActiveBackgroundRuns, type BackgroundRunEntry } from "@/lib/ai/agent/background";

let activeStreams = 0;

export function hasActiveAiStreams(): boolean {
  return activeStreams > 0 || hasActiveBackgroundRuns();
}

const SSE_HEADERS = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
  Connection: "keep-alive",
  "X-Accel-Buffering": "no",
} as const;

function workspaceBusy(): ApiError {
  return new ApiError("工作区正在恢复或回滚，暂时不能发起 AI 任务", 409, {
    code: "WORKSPACE_BUSY",
    errors: [{ code: "WORKSPACE_MUTATION_IN_PROGRESS", path: "runtime.workspaceLock", message: "workspace mutation is in progress" }],
  });
}

/**
 * 把 AiStreamEvent 异步生成器包装成 SSE Response。
 * 客户端断开会 abort 生成器，从而取消上游模型请求。
 */
export function sseResponse<T = AiStreamEvent>(run: (signal: AbortSignal) => AsyncGenerator<T>): Response {
  if (isWorkspaceMutationLocked()) throw workspaceBusy();
  const encoder = new TextEncoder();
  const controllerRef = new AbortController();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      activeStreams++;
      const send = (event: T) => {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
      };
      try {
        for await (const event of run(controllerRef.signal)) send(event);
      } catch (error) {
        send({
          type: "error",
          message: redactSecrets(error instanceof Error ? error.message : "生成失败"),
          code: "server",
        } as T);
      } finally {
        activeStreams--;
        try {
          controller.close();
        } catch {
          /* 已关闭 */
        }
      }
    },
    cancel() {
      controllerRef.abort();
    },
  });

  return new Response(stream, { headers: { ...SSE_HEADERS } });
}

/**
 * 后台续跑 SSE：客户端断流只退订，绝不中断后台 run。
 * 只有 POST /api/ai/agent/runs/:runId/cancel 才会中断生成器。
 */
export function backgroundSseResponse(entry: BackgroundRunEntry): Response {
  if (isWorkspaceMutationLocked()) throw workspaceBusy();
  const encoder = new TextEncoder();
  let cleanup = () => undefined as void;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      activeStreams++;
      let closed = false;
      // INVARIANT: unsubscribe() 与 activeStreams-- 在任意断流/抛错路径下严格只执行一次。
      // 旧实现把 send() 的 catch 写成 closed = true，而 cleanup() 开头又 `if (closed) return`，
      // 于是 enqueue 抛错后永远不退订、不扣减，hasActiveAiStreams() 永久为 true，整库恢复/回滚永久 409。
      let released = false;
      let unsubscribe: (() => void) | null = null;
      const release = () => {
        if (released) return;
        released = true;
        closed = true;
        try {
          unsubscribe?.();
        } finally {
          activeStreams--;
        }
      };
      cleanup = release;
      const send = (event: AiStreamEvent) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        } catch {
          // 控制器已关闭/断流：必须走统一释放，绝不能只标记 closed
          release();
        }
      };
      const unsub = entry.subscribe(send, { replay: true });
      unsubscribe = unsub;
      // replay 期间若已断流，cleanup 早已执行但退订句柄此刻才到手：立即补退订，避免后台 run 继续持有死监听器
      if (released) unsub();
      void entry.whenFinished.then(() => {
        try {
          controller.close();
        } catch {
          /* 已关闭 */
        }
        release();
      });
    },
    cancel() {
      // 客户端断流：只退订，后台 run 继续完成并保留进度与提案
      cleanup();
    },
  });

  return new Response(stream, { headers: { ...SSE_HEADERS } });
}

export function linkedSignal(request: Request, fallback: AbortSignal): AbortSignal {
  const anySignal = (AbortSignal as unknown as { any?: (signals: AbortSignal[]) => AbortSignal }).any;
  if (typeof anySignal === "function") return anySignal([request.signal, fallback]);
  return fallback;
}
