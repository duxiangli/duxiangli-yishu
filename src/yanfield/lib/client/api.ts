/**
 * 客户端数据访问封装：所有页面/组件统一走这里，便于统一错误处理与刷新策略。
 * 仅浏览器环境可用（useApi 依赖 React hooks）。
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

/** 插件把接口挂在 Harness 的 /yanfield 前缀下。独立砚田仍是 /api。 */
export function apiUrl(url: string): string {
  return resolveApiUrl(url);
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
    const rawError = data && typeof data === "object" && data !== null && "error" in data ? (data as { error: unknown }).error : null;
    const isStructuredError = rawError !== null && typeof rawError === "object" && "message" in rawError;
    const serverError = isStructuredError
      ? String((rawError as { message: unknown }).message)
      : typeof rawError === "string"
        ? rawError
        : "";
    const details = isStructuredError
      ? rawError
      : data && typeof data === "object" && data !== null && "details" in data
        ? (data as { details: unknown }).details
        : undefined;
    const message = serverError ? t(serverError) : t("请求失败（{status}）", { status: res.status });
    throw new ApiError(message, res.status, details);
  }
  return data as T;
}

export async function apiGet<T>(url: string, init?: RequestInit): Promise<T> {
  // 移动壳：书架 / 目录 / 正文三类只读 GET 自动镜像；断网时回退本地缓存，避免空书架报错。
  const cacheTarget = isMobileShell() && !isLocalModeActive() ? classifyReadCacheUrl(url) : null;
  try {
    const res = await hubFetch(url, { ...init, headers: { ...(init?.headers ?? {}) }, cache: "no-store" });
    // 会话 Cookie 过期或服务端轮换了访问令牌：广播给解锁门禁接管，而不是让页面静默卡死。
    if (res.status === 401) notifyAuthRequired(url);
    const data = await parseResponse<T>(res);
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
  const res = await hubFetch(url, {
    ...init,
    method,
    headers: { ...(init?.headers ?? {}), ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 401) notifyAuthRequired(url);
  return parseResponse<T>(res);
}

export const apiPost = <T>(url: string, body?: unknown, init?: RequestInit) => apiSend<T>(url, "POST", body, init);
export const apiPatch = <T>(url: string, body?: unknown, init?: RequestInit) => apiSend<T>(url, "PATCH", body, init);
export const apiPut = <T>(url: string, body?: unknown, init?: RequestInit) => apiSend<T>(url, "PUT", body, init);
export const apiDelete = <T = { ok: true }>(url: string, body?: unknown, init?: RequestInit) => apiSend<T>(url, "DELETE", body, init);

export interface UseApiState<T> {
  data: T | undefined;
  error: string | null;
  loading: boolean;
  refresh: () => Promise<void>;
  setData: (updater: T | ((prev: T | undefined) => T)) => void;
}

/** 简单的 GET 数据 hook：url 变化自动重取；refresh 手动重取 */
export function useApi<T>(url: string | null, deps: unknown[] = []): UseApiState<T> {
  const [data, setDataState] = useState<T | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(Boolean(url));
  const alive = useRef(true);
  const version = useRef(0);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    if (!url) {
      setDataState(undefined);
      setLoading(false);
      return;
    }
    const ticket = ++version.current;
    setLoading(true);
    try {
      const result = await apiGet<T>(url);
      if (alive.current && ticket === version.current) {
        setDataState(result);
        setError(null);
      }
    } catch (err) {
      if (alive.current && ticket === version.current) {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (alive.current && ticket === version.current) setLoading(false);
    }
  }, [url]);

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load, ...deps]);

  const setData = useCallback((updater: T | ((prev: T | undefined) => T)) => {
    setDataState((prev) => (typeof updater === "function" ? (updater as (p: T | undefined) => T)(prev) : updater));
  }, []);

  return { data, error, loading, refresh: load, setData };
}

/* ============================== AI 流式请求 ============================== */

export interface StreamHandlers<T = AiStreamEvent> {
  onEvent: (event: T) => void;
  signal?: AbortSignal;
}

async function consumeSse<T = AiStreamEvent>(res: Response, handlers: StreamHandlers<T>): Promise<void> {
  if (!res.ok) {
    // 流式接口全部受鉴权保护（登录 / 状态等公开路径不走 SSE），401 一律交给解锁门禁。
    if (res.status === 401) notifyAuthRequired(res.url || "/api/ai/stream");
    let message = t("AI 请求失败（{status}）", { status: res.status });
    try {
      const data = (await res.json()) as { error?: string };
      if (data?.error) message = t(data.error);
    } catch {
      /* ignore */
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
  const decoder = new TextDecoder();
  let buffer = "";
  let completed = false;
  let sawTerminal = false;
  const emit = (block: string) => {
    for (const line of block.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      const payload = trimmed.slice(5).trim();
      if (!payload) continue;
      if (payload === "[DONE]") { sawTerminal = true; continue; }
      let event: T;
      try { event = JSON.parse(payload) as T; } catch {
        throw new ApiError(t("AI 流式响应格式无效"), 502, {
          code: "AI_STREAM_MALFORMED",
          errors: [{ code: "AI_STREAM_MALFORMED", path: "response.event", message: "malformed SSE data" }],
        });
      }
      if (isTerminalClientEvent(event)) sawTerminal = true;
      handlers.onEvent(event);
    }
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) { completed = true; break }
      buffer += decoder.decode(value, { stream: true });
      let split = /\r?\n\r?\n/.exec(buffer);
      while (split) {
        emit(buffer.slice(0, split.index));
        buffer = buffer.slice(split.index + split[0].length);
        split = /\r?\n\r?\n/.exec(buffer);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) emit(buffer);
    if (!sawTerminal && !handlers.signal?.aborted) {
      throw new ApiError(t("AI 流在完成前中断，请重试"), 502, {
        code: "AI_STREAM_TRUNCATED",
        errors: [{ code: "CLIENT_EOF_WITHOUT_TERMINAL_EVENT", path: "response.terminal", message: "stream ended without a terminal event" }],
      });
    }
  } finally {
    if (!completed) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export function streamAiChat(req: AiChatRequest, handlers: StreamHandlers): Promise<void> {
  return hubFetch("/api/ai/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...req, locale: getYanfieldLocale() }),
    signal: handlers.signal,
  }).then((res) => consumeSse(res, handlers));
}

export function streamAiAgent(req: import("@/lib/ai/agent/types").AgentRequest, handlers: StreamHandlers): Promise<void> {
  return hubFetch("/api/ai/agent", {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({ ...req, locale: getYanfieldLocale() }),signal:handlers.signal}).then(res=>consumeSse(res,handlers));
}

export function cancelStyleArenaLane(runId: string, laneId: string, init?: RequestInit): Promise<{ ok: true }> {
  return apiSend(`/api/ai/style-arena/${encodeURIComponent(runId)}/cancel`, "POST", { laneId }, init);
}

export function streamStyleArena(req: { novelId: string; chapterId?: string | null; prompt: string; styles: Array<{ id: string; label: string; instructions: string }>; locale?: "zh" | "en" }, handlers: StreamHandlers<import("@/lib/types").StyleArenaStreamEvent>): Promise<void> {
  return hubFetch("/api/ai/style-arena", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(req), signal: handlers.signal }).then((res) => consumeSse(res, handlers));
}

export function streamSandbox(req: { novelId: string; sandboxId: string; mode: "model" | "roundtable"; locale?: "zh" | "en"; expectedUpdatedAt?: string; roles?: string[] }, handlers: StreamHandlers<import("@/lib/types").SandboxStreamEvent>): Promise<void> {
  return hubFetch(`/api/sandboxes/${encodeURIComponent(req.sandboxId)}/generate`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(req), signal: handlers.signal }).then((res) => consumeSse(res, handlers));
}

export function streamAiAudit(req: import("@/lib/types").AiAuditRequest, handlers: StreamHandlers<import("@/lib/types").AiAuditStreamEvent>): Promise<void> {
  return hubFetch("/api/ai/audit", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(req), signal: handlers.signal }).then((res) => consumeSse(res, handlers));
}

export function streamAiCompare(req: CompareRequest, handlers: StreamHandlers<CompareStreamEvent>): Promise<void> {
  return hubFetch("/api/ai/compare", {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({ ...req, locale: getYanfieldLocale() }),signal:handlers.signal}).then(res=>consumeSse(res,handlers));
}

export function streamAiCodex(
  req: { novelId: string; message: string; history?: CodexTurn[]; draft?: CodexItem[]; contextText?: string },
  handlers: StreamHandlers,
): Promise<void> {
  return hubFetch("/api/ai/codex", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req),
    signal: handlers.signal,
  }).then((res) => consumeSse(res, handlers));
}

export function streamAiTask(req: AiTaskRequest, handlers: StreamHandlers): Promise<void> {
  return hubFetch("/api/ai/task", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...req, locale: getYanfieldLocale() }),
    signal: handlers.signal,
  }).then((res) => consumeSse(res, handlers));
}

/* ============================== 全局刷新事件 ============================== */

export const DATA_CHANGED_EVENT = "yanfield:data-changed";
export const BACKUP_RESTORED_EVENT = "yanfield:backup-restored";

export function notifyBackupRestored(): void {
  window.dispatchEvent(new Event(BACKUP_RESTORED_EVENT));
  try {
    window.localStorage.setItem(BACKUP_RESTORED_EVENT, String(Date.now()));
  } catch {
    /* The current Yanfield panel still reloads if storage is disabled. */
  }
}

/** 数据变更后广播，页面可监听刷新 */
export function notifyDataChanged(topic?: string): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(DATA_CHANGED_EVENT, { detail: { topic, at: Date.now() } }));
}

/** 监听数据变更事件 */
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
