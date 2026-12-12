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
      const send = (event: AiStreamEvent) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        } catch {
          closed = true;
        }
      };
      const unsubscribe = entry.subscribe(send, { replay: true });
      cleanup = () => {
        if (closed) return;
        closed = true;
        unsubscribe();
        activeStreams--;
      };
      void entry.whenFinished.then(() => {
        try {
          controller.close();
        } catch {
          /* 已关闭 */
        }
        cleanup();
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
