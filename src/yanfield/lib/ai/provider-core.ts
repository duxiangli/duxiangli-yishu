import type { ProviderConfig } from "@/lib/types";
import { openAiCachedTokens } from "./cache-usage";
import { estimateTokens } from "@/lib/ui/cn";
import { redactSecrets } from "@/lib/security/redact";
import { classifyProviderNetworkError, providerEndpointScope, providerTransportIssue } from "./endpoint-policy";
import { ProviderError } from "./provider-error";
import { assertSafeProviderUrl, isRemoteHubMode, ProviderGatewayError } from "./providers/security";
import type { CompletionRequest, NativeToolCall, ProviderChunk, ToolCallFragment } from "./provider-types";

/* ------------------------------ 公开辅助 ------------------------------ */

export function redactProviderEndpoint(endpoint: string): string {
  return redactSecrets(endpoint);
}

export function redactProviderErrorText(text: string, provider: ProviderConfig): string {
  const sensitive = [provider.apiKey, provider.baseUrl];
  return redactSecrets(text, sensitive);
}

const DEFAULT_ENDPOINT: Record<ProviderConfig["kind"], string> = {
  deepseek: "https://api.deepseek.com",
  demo: "",
  harness: "",
};

function stripTrailingSlashes(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

export function resolveBaseUrl(provider: ProviderConfig): string {
  const chosen = provider.baseUrl || DEFAULT_ENDPOINT[provider.kind];
  return stripTrailingSlashes(chosen);
}

function appendPath(base: string, suffix: string): string {
  return `${stripTrailingSlashes(base)}/${suffix.replace(/^\/+/, "")}`;
}

export function openAiEndpointUrl(provider: ProviderConfig, suffix: string): string {
  const base = resolveBaseUrl(provider);
  const cleanSuffix = suffix.replace(/^\/+/, "");
  if (base.endsWith(`/${cleanSuffix}`)) return base;
  if (/\/v\d+(?:beta)?$/.test(base)) return appendPath(base, cleanSuffix);
  return appendPath(base, `v1/${cleanSuffix}`);
}

export function assertCompletionWithinWindow(request: CompletionRequest): void {
  if (request.purpose === "connection-test") return;
  const declaredModel = request.provider.models?.find((item) => item.id === request.model);
  const windowSize = declaredModel?.contextWindow;
  if (!windowSize || windowSize <= 0) return;

  let inputTokens = 0;
  for (const message of request.messages) {
    const toolCost = message.toolCalls?.reduce((size, call) => size + estimateTokens(call.name + call.input), 0) ?? 0;
    inputTokens += estimateTokens(message.content) + estimateTokens(message.reasoning_content ?? "") + toolCost + 4;
  }
  if (request.tools?.length) inputTokens += estimateTokens(JSON.stringify(request.tools));
  const outputReserve = request.maxTokens && request.maxTokens > 0
    ? request.maxTokens
    : declaredModel.maxOutputTokens ?? 4096;
  const required = inputTokens + outputReserve;
  if (required <= windowSize) return;
  const modelLabel = declaredModel.label || declaredModel.id;
  throw new ProviderError(
    `本次请求预计需要约 ${required.toLocaleString()} tokens（输入约 ${inputTokens.toLocaleString()}，为输出预留 ${outputReserve.toLocaleString()}），超过模型「${modelLabel}」的 ${windowSize.toLocaleString()} token 上下文窗口。请减少作品上下文或聊天历史、降低单次输出上限，或选择更大窗口的模型。`,
    413,
  );
}

export const OUTPUT_LIMIT_MESSAGE =
  "模型输出因长度限制被截断，内容尚未完成。输出设为 0 时使用服务商默认额度，仍可能达到限制；无需为测试连接修改此设置。长篇写作可在聊天上下文或设置中提高「单次输出上限」，并检查模型的输出与上下文容量；长篇也可分章生成。已接收的内容仍保留在预览中。";

export function isOutputLimitError(error: unknown): boolean {
  return error instanceof ProviderError && error.message === OUTPUT_LIMIT_MESSAGE;
}

export function isInvalidToolInputError(error: unknown): boolean {
  return error instanceof ProviderError && /tool input is invalid JSON/i.test(error.message);
}

/** Never guess a currency: only a cost explicitly reported by the provider is trusted. */
export function reportedUsageCost(usage: Record<string, unknown>): { amount: number; currency: "USD" | "CNY" } | undefined {
  const amount = usage.cost;
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0) return undefined;
  const currency = usage.cost_currency ?? usage.currency;
  if (currency !== "USD" && currency !== "CNY") return undefined;
  return { amount, currency };
}

export function assertProviderTransport(provider: ProviderConfig): void {
  const issue = providerTransportIssue(provider.baseUrl, provider.apiKey);
  // 必须抛 ProviderError：调用方（如 lib/ai/rag.ts）靠 instanceof 把传输策略错误归类为 400。
  if (issue) throw new ProviderError(issue.message, 400, { code: issue.code, childCode: issue.childCode });
}

/* ------------------------------ 内部工具 ------------------------------ */

export function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

export function getPath(value: unknown, ...segments: string[]): unknown {
  let cursor: unknown = value;
  for (const segment of segments) {
    if (Array.isArray(cursor)) {
      const index = Number(segment);
      cursor = Number.isInteger(index) ? cursor[index] : undefined;
      continue;
    }
    const record = asRecord(cursor);
    if (!record) return undefined;
    cursor = record[segment];
  }
  return cursor;
}

export function pickString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function pickNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

export function safeJson(payload: string): unknown {
  try {
    return JSON.parse(payload) as unknown;
  } catch {
    return null;
  }
}

export function authHeaders(provider: ProviderConfig): Record<string, string> {
  const key = provider.apiKey?.trim();
  return key ? { Authorization: `Bearer ${key}` } : {};
}

export function protocolError(message: string, childCode: string): ProviderError {
  return new ProviderError(message, 502, { code: "AI_UPSTREAM_PROTOCOL_ERROR", childCode });
}

export function streamError(message: string, code: string): ProviderError {
  return new ProviderError(message, 502, { code, childCode: code });
}

export async function safeErrorText(response: Response): Promise<string> {
  try {
    const text = await response.text();
    const parsed = safeJson(text);
    const message = getPath(parsed, "error", "message") ?? getPath(parsed, "message") ?? getPath(parsed, "error");
    return pickString(message) || text.slice(0, 300) || `HTTP ${response.status}`;
  } catch {
    return `HTTP ${response.status}`;
  }
}

function explainHttpStatus(status: number, raw: string, providerName: string): string {
  const detail = raw ? `（${raw.slice(0, 180)}）` : "";
  switch (status) {
    case 401:
    case 403:
      return `${providerName} 鉴权失败（HTTP ${status}）：API Key 无效、已过期或没有该模型权限。请到「设置 → 模型服务」重新检查 Key。${detail}`;
    case 404:
      return `${providerName} 返回 404：接口地址或模型 id 不存在。请检查 Base URL 是否以 /v1 结尾、模型 id 是否正确。${detail}`;
    case 429:
      return `${providerName} 触发限流或额度不足（HTTP 429）：请稍后再试、降低频率，或检查账户余额。${detail}`;
    default:
      if (status >= 500) return `${providerName} 服务端暂时不可用（HTTP ${status}）：可以稍后重试，或换一个模型服务。${detail}`;
      return `${providerName} 请求失败（HTTP ${status}）${detail}`;
  }
}

export async function httpError(response: Response, provider: ProviderConfig): Promise<ProviderError> {
  const raw = redactProviderErrorText(await safeErrorText(response), provider);
  return new ProviderError(explainHttpStatus(response.status, raw, provider.name || provider.kind), response.status);
}

export function networkProviderError(error: unknown, provider: ProviderConfig): ProviderError | null {
  const fallbackUrl = provider.baseUrl || (provider.kind === "deepseek" ? "https://api.deepseek.com" : "");
  const classified = classifyProviderNetworkError(error, providerEndpointScope(fallbackUrl));
  if (!classified) return null;
  return new ProviderError(classified.message, 503, { code: classified.code, childCode: classified.code });
}

export async function assertProviderUrlSafe(provider: ProviderConfig): Promise<void> {
  if (provider.kind === "demo" || provider.kind === "harness") return;
  const base = resolveBaseUrl(provider);
  if (!base) return;
  try {
    await assertSafeProviderUrl(base, { protocol: "openai_chat", allowLocalhost: !isRemoteHubMode() });
  } catch (error) {
    if (error instanceof ProviderGatewayError) {
      throw new ProviderError(error.message, error.status, { code: error.code, childCode: error.code });
    }
    throw error;
  }
}

export function connectBudget(
  signal: AbortSignal | undefined,
  timeoutMs: number,
): { signal: AbortSignal; timedOut: () => boolean; cleanup: () => void } {
  const controller = new AbortController();
  let timedOut = false;
  const forwardAbort = (): void => controller.abort(signal?.reason);
  if (signal?.aborted) forwardAbort();
  else signal?.addEventListener("abort", forwardAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, Math.max(1, timeoutMs));
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", forwardAbort);
    },
  };
}

/** 推理型模型通常不接受 temperature / max_tokens 参数，直接省略避免 400 */
export function isReasoningModel(model: string): boolean {
  return /^deepseek-(?:reasoner|r1)/i.test(model);
}

export function isTransientHttpStatus(status: number): boolean {
  return status === 429 || status === 503;
}

export function isTransientSocketError(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current && typeof current === "object"; depth += 1) {
    const record = current as { code?: unknown; cause?: unknown };
    if (record.code === "ECONNRESET" || record.code === "ETIMEDOUT") return true;
    current = record.cause;
  }
  return false;
}

export function retryDelayMs(attempt: number, response?: Response): number {
  const header = response?.headers.get("retry-after")?.trim();
  if (header && /^\d+(?:\.\d+)?$/.test(header)) {
    return Math.min(5000, Math.max(0, Math.round(Number(header) * 1000)));
  }
  const ceiling = Math.min(3000, 300 * 2 ** attempt);
  return Math.floor(Math.random() * (ceiling + 1));
}

export function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(signal.reason ?? new DOMException("已取消", "AbortError"));
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const abortHandler = (): void => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException("已取消", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abortHandler);
      resolve();
    }, ms);
    signal?.addEventListener("abort", abortHandler, { once: true });
  });
}

export function completeToolCalls(fragments: Map<number, ToolCallFragment>): NativeToolCall[] {
  const ordered = [...fragments.entries()].sort(([left], [right]) => left - right);
  return ordered.map(([, fragment]) => ({
    id: fragment.id || randomId(),
    name: fragment.name,
    input: fragment.arguments,
  }));
}

export function randomId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `msg-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function numberField(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function makeUsageChunk(usage: Record<string, unknown>): ProviderChunk {
  const cached = openAiCachedTokens(usage);
  const cost = reportedUsageCost(usage);
  return {
    type: "usage",
    promptTokens: pickNumber(usage.prompt_tokens),
    completionTokens: pickNumber(usage.completion_tokens),
    ...(cached !== undefined ? { cachedInputTokens: cached } : {}),
    ...(cost ? { cost } : {}),
  };
}
