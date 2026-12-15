import type { AiStreamEvent } from "@/lib/types";
import { redactSecrets } from "@/lib/security/redact";
import { ApiError } from "@/lib/api-utils";
import { isWorkspaceMutationLocked } from "@/lib/workspace/mutation-lock";
import { hasActiveBackgroundRuns, type BackgroundRunEntry } from "@/lib/ai/agent/background";

export function linkedSignal(request: Request, fallback: AbortSignal): AbortSignal {
  const anyFactory = (AbortSignal as unknown as { any?: (signals: AbortSignal[]) => AbortSignal }).any;
  return typeof anyFactory === "function"
    ? anyFactory([request.signal, fallback])
    : fallback;
}

let liveStreamCount = 0;

export function hasActiveAiStreams(): boolean {
  return liveStreamCount > 0 || hasActiveBackgroundRuns();
}

const STREAM_HEADERS: Readonly<Record<string, string>> = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
  Connection: "keep-alive",
  "X-Accel-Buffering": "no",
};

const encoder = new TextEncoder();

function encodeEvent(payload: unknown): Uint8Array {
  return encoder.encode(`data: ${JSON.stringify(payload)}\n\n`);
}

function workspaceBusyError(): ApiError {
  return new ApiError("工作区正在恢复或回滚，暂时不能发起 AI 任务", 409, {
    code: "WORKSPACE_BUSY",
    errors: [
      {
        code: "WORKSPACE_MUTATION_IN_PROGRESS",
        path: "runtime.workspaceLock",
        message: "workspace mutation is in progress",
      },
    ],
  });
}

function assertWorkspaceWritable(): void {
  if (isWorkspaceMutationLocked()) throw workspaceBusyError();
}

function closeStream(controller: ReadableStreamDefaultController<Uint8Array>): void {
  try {
    controller.close();
  } catch {
    /* 已关闭 */
  }
}

/**
 * 把 AiStreamEvent 异步生成器包装成 SSE Response。
 * 客户端断开会 abort 生成器，从而取消上游模型请求。
 */
export function sseResponse<T = AiStreamEvent>(
  run: (signal: AbortSignal) => AsyncGenerator<T>,
): Response {
  assertWorkspaceWritable();
  const abortController = new AbortController();

  const body = new ReadableStream<Uint8Array>({
    async start(sink) {
      liveStreamCount += 1;
      try {
        for await (const event of run(abortController.signal)) {
          sink.enqueue(encodeEvent(event));
        }
      } catch (failure) {
        const message = redactSecrets(failure instanceof Error ? failure.message : "生成失败");
        try {
          sink.enqueue(encodeEvent({ type: "error", message, code: "server" }));
        } catch {
          /* 客户端已断开，无法再发送错误事件 */
        }
      } finally {
        liveStreamCount -= 1;
        closeStream(sink);
      }
    },
    cancel() {
      abortController.abort();
    },
  });

  return new Response(body, { headers: { ...STREAM_HEADERS } });
}

/**
 * 后台续跑 SSE：客户端断流只退订，绝不中断后台 run。
 * 只有 POST /api/ai/agent/runs/:runId/cancel 才会中断生成器。
 */
export function backgroundSseResponse(entry: BackgroundRunEntry): Response {
  assertWorkspaceWritable();
  let detach = () => undefined as void;

  const body = new ReadableStream<Uint8Array>({
    start(sink) {
      liveStreamCount += 1;
      let closed = false;
      let released = false;
      let unsubscribe: (() => void) | null = null;

      const release = () => {
        if (released) return;
        released = true;
        closed = true;
        try {
          unsubscribe?.();
        } finally {
          liveStreamCount -= 1;
        }
      };
      detach = release;

      const deliver = (event: AiStreamEvent) => {
        if (closed) return;
        try {
          sink.enqueue(encodeEvent(event));
        } catch {
          release();
        }
      };

      const stop = entry.subscribe(deliver, { replay: true });
      unsubscribe = stop;
      // replay 期间若已释放，退订句柄到手后必须立即补调，避免后台继续持有死监听
      if (released) stop();

      void entry.whenFinished.then(() => {
        closeStream(sink);
        release();
      });
    },
    cancel() {
      detach();
    },
  });

  return new Response(body, { headers: { ...STREAM_HEADERS } });
}
