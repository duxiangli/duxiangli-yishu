/**
 * 新网关统一超时护栏（服务端专用）：总时限 + 建连/首帧 + 流式空闲，与外部 AbortSignal 联动。
 *
 * 背景：旧实现只把调用方的 signal 透给 fetch，上游一旦「挂住不返回」就永远停在 running，
 * 而后台 run 停在 running 会把整库恢复/回滚通道锁死。这里统一补三层超时，并保证
 * 流式读取被中止时一定会 `reader.cancel()`，不留下半开连接。
 */
import { aiTimeoutError, type AiTimeoutCode } from "../async-timeouts";
import { ProviderGatewayError } from "./security";

export interface GatewayTimeoutOverrides {
  /** 本次请求总时限（默认 300s）。 */
  totalMs?: number;
  /** 建连 + 首帧时限（默认 60s）。 */
  connectMs?: number;
  /** 流式空闲时限（默认 120s，两次字节之间的最大间隔）。 */
  idleMs?: number;
}

export const DEFAULT_GATEWAY_TOTAL_MS = 300_000;
export const DEFAULT_GATEWAY_CONNECT_MS = 60_000;
export const DEFAULT_GATEWAY_IDLE_MS = 120_000;

export interface GatewayWatchdog {
  /** 传给 fetch 与流式读取的派生信号（超时或父信号中止都会 abort）。 */
  signal: AbortSignal;
  /** 每次读到新字节/事件时调用：首帧后由「建连超时」切换为「空闲超时」。 */
  touch: () => void;
  /** 等待中止的 Promise：与 reader.read() 竞速，保证超时能真正打断挂住的读取。 */
  abort: Promise<never>;
  cleanup: () => void;
}

function positiveInt(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : fallback;
}

export function createGatewayWatchdog(
  parent?: AbortSignal,
  overrides?: GatewayTimeoutOverrides,
): GatewayWatchdog {
  const totalMs = positiveInt(overrides?.totalMs, DEFAULT_GATEWAY_TOTAL_MS);
  const connectMs = positiveInt(overrides?.connectMs, DEFAULT_GATEWAY_CONNECT_MS);
  const idleMs = positiveInt(overrides?.idleMs, DEFAULT_GATEWAY_IDLE_MS);

  const controller = new AbortController();
  let settled = false;
  let rejectAbort: (error: Error) => void = () => {};
  const abort = new Promise<never>((_resolve, reject) => { rejectAbort = reject; });
  // 无人竞速时不要产生 unhandledRejection（不影响真正竞速的那个分支）
  abort.catch(() => undefined);

  const fail = (code: AiTimeoutCode, message: string) => {
    if (settled) return;
    settled = true;
    const error = aiTimeoutError(code, message);
    controller.abort(error);
    rejectAbort(error);
  };

  const onParentAbort = () => {
    if (settled) return;
    settled = true;
    const reason = parent?.reason;
    controller.abort(reason);
    rejectAbort(reason instanceof Error ? reason : new DOMException("已停止", "AbortError"));
  };
  if (parent?.aborted) onParentAbort();
  else parent?.addEventListener("abort", onParentAbort, { once: true });

  let phase: "connect" | "stream" = "connect";
  const connectTimer = setTimeout(() => fail("AI_CONNECT_TIMEOUT", "等待模型首帧超时"), connectMs);
  const totalTimer = setTimeout(() => fail("AI_RUN_DEADLINE_EXCEEDED", "AI 任务总时限已到"), totalMs);
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  const scheduleIdle = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => fail("AI_IDLE_TIMEOUT", "模型流长时间没有新内容"), idleMs);
  };

  return {
    signal: controller.signal,
    touch: () => {
      if (settled) return;
      if (phase === "connect") {
        phase = "stream";
        clearTimeout(connectTimer);
      }
      scheduleIdle();
    },
    abort,
    cleanup: () => {
      settled = true;
      clearTimeout(connectTimer);
      clearTimeout(totalTimer);
      if (idleTimer) clearTimeout(idleTimer);
      parent?.removeEventListener("abort", onParentAbort);
    },
  };
}

/**
 * 读取下一块并与看门狗的中止信号竞速：超时/父信号中止时立刻抛出，
 * 调用方在 finally 里 `releaseReaderSafely` 触发 reader.cancel()。
 */
export async function readWithWatchdog<T>(
  reader: ReadableStreamDefaultReader<T>,
  watchdog: GatewayWatchdog,
): Promise<ReadableStreamReadResult<T>> {
  watchdog.signal.throwIfAborted();
  const result = await Promise.race([reader.read(), watchdog.abort]);
  watchdog.touch();
  return result;
}

/** 释放读取器前必须先 cancel：否则半开的上游连接会一直占着 socket 与后台 run。 */
export async function releaseReaderSafely(reader: ReadableStreamDefaultReader<unknown>): Promise<void> {
  await reader.cancel().catch(() => undefined);
  reader.releaseLock();
}

/** 非流式请求（模型列表 / 连通性探测）的默认总时限。 */
export const DEFAULT_GATEWAY_LIST_MODELS_MS = 15_000;

/**
 * 非流式请求的超时信号：与调用方 AbortSignal 联动，默认 15s。
 * 用 `AbortSignal.timeout` + `AbortSignal.any` 组合，计时器由运行时托管（unref），
 * 因此调用方无需显式 cleanup。
 */
export function nonStreamingTimeoutSignal(
  parent?: AbortSignal,
  totalMs: number = DEFAULT_GATEWAY_LIST_MODELS_MS,
): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(Math.max(1, Math.round(totalMs)));
  return parent ? AbortSignal.any([parent, timeoutSignal]) : timeoutSignal;
}

/** 组合信号是否因网关超时而中止（用于把超时从普通网络错误里区分出来）。 */
export function abortedWithGatewayTimeout(signal: AbortSignal): boolean {
  if (!signal.aborted) return false;
  const reason = signal.reason as { code?: unknown } | undefined;
  return Boolean(reason && typeof reason === "object" && /^AI_/.test(String(reason.code ?? "")));
}

/**
 * 5 个适配器的非流式请求在超时口径上必须完全一致：捕获到超时 AbortError 时统一包装成
 * `ProviderGatewayError("AI_RUN_DEADLINE_EXCEEDED", …)`，而不是把裸 AbortError / TypeError 冒给上层。
 * 非超时的错误一律返回 null，由调用方保持原有处理不变。
 */
export function gatewayTimeoutProviderError(
  signal: AbortSignal,
  fallbackMessage: string,
): ProviderGatewayError | null {
  if (!abortedWithGatewayTimeout(signal)) return null;
  const reason = signal.reason as Error | undefined;
  return new ProviderGatewayError(
    "AI_RUN_DEADLINE_EXCEEDED",
    reason?.message || fallbackMessage,
    504,
    { retryable: true },
  );
}
