/**
 * 客户端数据访问层。所有页面/组件只经由这里访问服务端，便于统一错误口径与刷新策略。
 *
 * 分层（自上而下，互不跨层）：
 *   1. 地址与传输配置   apiUrl / 401 广播 / Cloud Hub 与移动壳适配
 *   2. JSON 执行器      parseResponse / requestJson，统一错误体归类
 *   3. SSE 读取器       SseFrameDecoder 增量分帧 + consumeSse 收尾校验
 *   4. 业务封装         各 AI 流式接口与写操作
 *   5. 刷新总线与 hooks notifyDataChanged / useApi
 *
 * 仅浏览器环境可用（hooks 与 window 事件依赖）。
 */
"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { CodexItem, CodexTurn } from "@/lib/ai/codex";
import type { AiChatRequest, AiStreamEvent, AiTaskRequest, CompareRequest, CompareStreamEvent } from "@/lib/types";
import { getYanfieldLocale, t } from "@/lib/i18n/core";
import { isTerminalClientEvent } from "@/lib/ai/stream-protocol";
import { hubFetch, isLocalModeActive, isMobileShell, resolveApiUrl } from "@/lib/mobile/hub-connection";
import {
  cacheReadResponse,
  classifyReadCacheUrl,
  isNetworkFailure,
  noteCacheFallback,
  noteLiveFetch,
  readCachedResponse,
} from "@/lib/mobile/read-cache";
import { notifyAuthRequired } from "@/lib/auth/unauthorized";

export class ApiError extends Error {
  status: number;
  /** 服务端结构化错误详情（如锁金句违约清单）。 */
  details?: unknown;
  constructor(message: string, status: number, details?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.details = details;
  }
}

/* ------------------------------------------------------------------ *
 * 1. 地址与传输配置
 * ------------------------------------------------------------------ */

/** 插件把接口挂在 Harness 的 /yanfield 前缀下；独立易书与中枢模式由 resolveApiUrl 决定。 */
export function apiUrl(url: string): string {
  return resolveApiUrl(url);
}

/** 会话失效一律交给解锁门禁，别让页面静默卡死。 */
function reportIfUnauthorized(res: Response, url: string): void {
  if (res.status === 401) notifyAuthRequired(url);
}

/* ------------------------------------------------------------------ *
 * 2. JSON 执行器
 * ------------------------------------------------------------------ */

interface ErrorPayload {
  message?: string;
  details?: unknown;
}

/**
 * 错误体有两种历史形态：
 *  - `{ error: "中文文案", details?: … }`
 *  - `{ error: { message, code, errors: [...] } }`（结构化阻断项，整体进 details）
 * 没有 `error` 但有 `details` 时只取详情，文案回落到带状态码的通用文案。
 */
function readErrorPayload(data: unknown): ErrorPayload | null {
  if (!data || typeof data !== "object") return null;
  const raw = (data as { error?: unknown }).error;
  const details = "details" in data ? (data as { details: unknown }).details : undefined;
  if (raw && typeof raw === "object" && "message" in raw) {
    return { message: String((raw as { message: unknown }).message), details: raw };
  }
  if (typeof raw === "string") return { message: raw, details };
  return details === undefined ? null : { details };
}

export async function parseResponse<T>(res: Response): Promise<T> {
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    const payload = readErrorPayload(data);
    const message = payload?.message
      ? t(payload.message)
      : t("请求失败（{status}）", { status: res.status });
    throw new ApiError(message, res.status, payload?.details);
  }
  return data as T;
}

async function requestJson<T>(url: string, init: RequestInit): Promise<T> {
  const res = await hubFetch(url, init);
  reportIfUnauthorized(res, url);
  return parseResponse<T>(res);
}

/**
 * 移动壳：书架 / 目录 / 正文三类只读 GET 自动镜像；
 * 断网时回退本地缓存，避免空书架直接报错。
 */
function readCacheTarget(url: string): ReturnType<typeof classifyReadCacheUrl> {
  if (!isMobileShell() || isLocalModeActive()) return null;
  return classifyReadCacheUrl(url);
}

export async function apiGet<T>(url: string, init?: RequestInit): Promise<T> {
  const cacheTarget = readCacheTarget(url);
  try {
    const data = await requestJson<T>(url, {
      ...init,
      headers: { ...(init?.headers ?? {}) },
      cache: "no-store",
    });
    if (cacheTarget) {
      void cacheReadResponse(cacheTarget.kind, cacheTarget.id, data);
      noteLiveFetch();
    }
    return data;
  } catch (error) {
    if (cacheTarget && isNetworkFailure(error)) {
      const cached = await readCachedResponse<T>(cacheTarget.kind, cacheTarget.id);
      if (cached !== null) {
        noteCacheFallback();
        return cached;
      }
    }
    throw error;
  }
}

export async function apiSend<T>(
  url: string,
  method: "POST" | "PUT" | "PATCH" | "DELETE",
  body?: unknown,
  init?: RequestInit,
): Promise<T> {
  const headers: Record<string, string> = { ...((init?.headers ?? {}) as Record<string, string>) };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  return requestJson<T>(url, {
    ...init,
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

export const apiPost = <T>(url: string, body?: unknown, init?: RequestInit) => apiSend<T>(url, "POST", body, init);
export const apiPatch = <T>(url: string, body?: unknown, init?: RequestInit) => apiSend<T>(url, "PATCH", body, init);
export const apiPut = <T>(url: string, body?: unknown, init?: RequestInit) => apiSend<T>(url, "PUT", body, init);
export const apiDelete = <T = { ok: true }>(url: string, body?: unknown, init?: RequestInit) =>
  apiSend<T>(url, "DELETE", body, init);

/* ------------------------------------------------------------------ *
 * 3. SSE 读取器
 * ------------------------------------------------------------------ */

export interface StreamHandlers<T = AiStreamEvent> {
  onEvent: (event: T) => void;
  signal?: AbortSignal;
}

const FRAME_SEPARATOR = /\r?\n\r?\n/;

function protocolError(code: string, path: string, message: string, errorMessage: string): ApiError {
  return new ApiError(errorMessage, 502, { code, errors: [{ code, path, message }] });
}

/**
 * 增量 SSE 分帧：chunk 边界可能落在任意字节处，帧内也可能有多条 data:。
 * 只负责切帧取 `data:` 负载，不解析 JSON、不判终态。
 */
class SseFrameDecoder {
  private buffer = "";
  private readonly decoder = new TextDecoder();

  push(chunk: Uint8Array): string[] {
    this.buffer += this.decoder.decode(chunk, { stream: true });
    return this.drain();
  }

  /** 流结束后把残留的不完整帧也交出去（服务端可能不再补空行）。 */
  flush(): string[] {
    this.buffer += this.decoder.decode();
    const rest = this.buffer.trim() ? [this.buffer] : [];
    this.buffer = "";
    return rest;
  }

  private drain(): string[] {
    const frames: string[] = [];
    let separator = FRAME_SEPARATOR.exec(this.buffer);
    while (separator) {
      frames.push(this.buffer.slice(0, separator.index));
      this.buffer = this.buffer.slice(separator.index + separator[0].length);
      separator = FRAME_SEPARATOR.exec(this.buffer);
    }
    return frames;
  }
}

function payloadsOf(frame: string): string[] {
  const payloads: string[] = [];
  for (const line of frame.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) continue;
    const payload = trimmed.slice(5).trim();
    if (payload) payloads.push(payload);
  }
  return payloads;
}

async function consumeSse<T = AiStreamEvent>(res: Response, handlers: StreamHandlers<T>): Promise<void> {
  if (!res.ok) {
    // 流式接口全部受鉴权保护（登录 / 状态等公开路径不走 SSE），401 一律交给解锁门禁。
    reportIfUnauthorized(res, res.url || "/api/ai/stream");
    let message = t("AI 请求失败（{status}）", { status: res.status });
    try {
      const data = (await res.json()) as { error?: string };
      if (data?.error) message = t(data.error);
    } catch {
      /* 错误体不是 JSON 时沿用状态码文案 */
    }
    throw new ApiError(message, res.status);
  }
  if (!res.body) throw new ApiError(t("服务端没有返回流式响应"), 500);
  const contentType = res.headers.get("content-type")?.toLowerCase() ?? "";
  if (!contentType.includes("text/event-stream")) {
    throw new ApiError(t("服务端没有返回流式响应"), 502, {
      code: "AI_UPSTREAM_PROTOCOL_ERROR",
      errors: [{ code: "AI_HTTP_200_JSON_ERROR", path: "response.contentType", message: "expected text/event-stream" }],
    });
  }

  const reader = res.body.getReader();
  const decoder = new SseFrameDecoder();
  let terminalSeen = false;
  let completed = false;

  const emit = (frame: string) => {
    for (const payload of payloadsOf(frame)) {
      if (payload === "[DONE]") {
        terminalSeen = true;
        continue;
      }
      let event: T;
      try {
        event = JSON.parse(payload) as T;
      } catch {
        throw protocolError(
          "AI_STREAM_MALFORMED",
          "response.event",
          "malformed SSE data",
          t("AI 流式响应格式无效"),
        );
      }
      if (isTerminalClientEvent(event)) terminalSeen = true;
      handlers.onEvent(event);
    }
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        completed = true;
        break;
      }
      for (const frame of decoder.push(value)) emit(frame);
    }
    for (const frame of decoder.flush()) emit(frame);
    if (!terminalSeen && !handlers.signal?.aborted) {
      throw protocolError(
        "AI_STREAM_TRUNCATED",
        "response.terminal",
        "stream ended without a terminal event",
        t("AI 流在完成前中断，请重试"),
      );
    }
  } finally {
    if (!completed) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/* ------------------------------------------------------------------ *
 * 4. 业务封装
 * ------------------------------------------------------------------ */

function postStream<T>(url: string, payload: unknown, handlers: StreamHandlers<T>): Promise<void> {
  return hubFetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: handlers.signal,
  }).then((res) => consumeSse(res, handlers));
}

export function streamAiChat(req: AiChatRequest, handlers: StreamHandlers): Promise<void> {
  return postStream("/api/ai/chat", { ...req, locale: getYanfieldLocale() }, handlers);
}

export function streamAiAgent(
  req: import("@/lib/ai/agent/types").AgentRequest,
  handlers: StreamHandlers,
): Promise<void> {
  return postStream("/api/ai/agent", { ...req, locale: getYanfieldLocale() }, handlers);
}

export function cancelStyleArenaLane(runId: string, laneId: string, init?: RequestInit): Promise<{ ok: true }> {
  return apiSend(`/api/ai/style-arena/${encodeURIComponent(runId)}/cancel`, "POST", { laneId }, init);
}

export function streamStyleArena(
  req: {
    novelId: string;
    chapterId?: string | null;
    prompt: string;
    styles: Array<{ id: string; label: string; instructions: string }>;
    locale?: "zh" | "en";
  },
  handlers: StreamHandlers<import("@/lib/types").StyleArenaStreamEvent>,
): Promise<void> {
  return postStream("/api/ai/style-arena", req, handlers);
}

export function streamSandbox(
  req: {
    novelId: string;
    sandboxId: string;
    mode: "model" | "roundtable";
    locale?: "zh" | "en";
    expectedUpdatedAt?: string;
    roles?: string[];
  },
  handlers: StreamHandlers<import("@/lib/types").SandboxStreamEvent>,
): Promise<void> {
  return postStream(`/api/sandboxes/${encodeURIComponent(req.sandboxId)}/generate`, req, handlers);
}

export function streamAiAudit(
  req: import("@/lib/types").AiAuditRequest,
  handlers: StreamHandlers<import("@/lib/types").AiAuditStreamEvent>,
): Promise<void> {
  return postStream("/api/ai/audit", req, handlers);
}

export function streamAiCompare(req: CompareRequest, handlers: StreamHandlers<CompareStreamEvent>): Promise<void> {
  return postStream("/api/ai/compare", { ...req, locale: getYanfieldLocale() }, handlers);
}

export function streamAiCodex(
  req: { novelId: string; message: string; history?: CodexTurn[]; draft?: CodexItem[]; contextText?: string },
  handlers: StreamHandlers,
): Promise<void> {
  return postStream("/api/ai/codex", req, handlers);
}

export function streamAiTask(req: AiTaskRequest, handlers: StreamHandlers): Promise<void> {
  return postStream("/api/ai/task", { ...req, locale: getYanfieldLocale() }, handlers);
}

/* ------------------------------------------------------------------ *
 * 5. 刷新总线与 hooks
 * ------------------------------------------------------------------ */

export const DATA_CHANGED_EVENT = "yanfield:data-changed";
export const BACKUP_RESTORED_EVENT = "yanfield:backup-restored";

export function notifyBackupRestored(): void {
  window.dispatchEvent(new Event(BACKUP_RESTORED_EVENT));
  try {
    window.localStorage.setItem(BACKUP_RESTORED_EVENT, String(Date.now()));
  } catch {
    /* 当前面板仍会自行重载；存储不可用时只丢跨面板同步 */
  }
}

/** 数据变更后广播，页面可监听刷新。 */
export function notifyDataChanged(topic?: string): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(DATA_CHANGED_EVENT, { detail: { topic, at: Date.now() } }));
}

/** 监听数据变更事件；给了 topics 就只在该主题（或无主题广播）时触发。 */
export function useDataChanged(handler: () => void, topics?: string[]): void {
  useEffect(() => {
    const listener = (event: Event) => {
      const detail = (event as CustomEvent<{ topic?: string }>).detail;
      if (!topics || !detail?.topic || topics.includes(detail.topic)) handler();
    };
    window.addEventListener(DATA_CHANGED_EVENT, listener);
    return () => window.removeEventListener(DATA_CHANGED_EVENT, listener);
  }, [handler, topics]);
}

export interface UseApiState<T> {
  data: T | undefined;
  error: string | null;
  loading: boolean;
  refresh: () => Promise<void>;
  setData: (updater: T | ((prev: T | undefined) => T)) => void;
}

/**
 * 简单的 GET 数据 hook：url 变化自动重取；refresh 手动重取。
 * 组件卸载或 url 变更后，迟到的响应一律丢弃（version 票号）。
 */
export function useApi<T>(url: string | null, deps: unknown[] = []): UseApiState<T> {
  const [data, setData] = useState<T | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(Boolean(url));
  const mounted = useRef(true);
  const ticket = useRef(0);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    if (!url) {
      setData(undefined);
      setLoading(false);
      return;
    }
    const issued = (ticket.current += 1);
    const isCurrent = () => mounted.current && issued === ticket.current;
    setLoading(true);
    try {
      const result = await apiGet<T>(url);
      if (!isCurrent()) return;
      setData(result);
      setError(null);
    } catch (cause) {
      if (!isCurrent()) return;
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [url]);

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load, ...deps]);

  const setDataFromCaller = useCallback((updater: T | ((prev: T | undefined) => T)) => {
    setData((prev) => (typeof updater === "function" ? (updater as (value: T | undefined) => T)(prev) : updater));
  }, []);

  return { data, error, loading, refresh: load, setData: setDataFromCaller };
}
