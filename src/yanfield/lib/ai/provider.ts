import { getHarnessBridge } from "./harness-bridge";
import { discoverModelCapabilities } from "./model-capabilities";
import { thinkingProfile, thinkingParameters, type ThinkingLevel } from "./thinking";
import { openAiCachedTokens } from "./cache-usage";
import { estimateTokens } from "@/lib/ui/cn";
import { redactSecrets } from "@/lib/security/redact";
/**
 * Provider 适配层（服务端专用）
 * 支持：DeepSeek（OpenAI 兼容协议）/ 离线演示（demo）
 * 统一输出 ProviderChunk 流，由 engine 组装成 AiStreamEvent。
 */
import type { ModelOption, ProviderConfig } from "@/lib/types";
import { createRunDeadline, isAiTimeoutError, withStreamTimeouts } from "./async-timeouts";
import { classifyProviderNetworkError, providerEndpointScope, providerTransportIssue } from "./endpoint-policy";
import { ProviderError } from "./provider-error";
import { assertSafeProviderUrl, isRemoteHubMode, ProviderGatewayError } from "./providers/security";
import { parseSseLine } from "./stream-protocol";

export { ProviderError };

export function redactProviderEndpoint(endpoint: string): string {
  return redactSecrets(endpoint);
}

export function redactProviderErrorText(text: string, provider: ProviderConfig): string {
  return redactSecrets(text, [provider.apiKey, provider.baseUrl]);
}

export interface NativeToolCall { id: string; name: string; input: string }

export interface AiMessage {
  role: "system" | "user" | "assistant" | "tool";
  toolCalls?: NativeToolCall[];
  toolCallId?: string;
  toolError?: boolean;
  content: string;
  reasoning_content?: string;
}

export interface CompletionRequest {
  provider: ProviderConfig;
  model: string;
  messages: AiMessage[];
  temperature?: number;
  maxTokens?: number;
  purpose?: "connection-test";
  /** Structured planner output only; prose generation must remain plain text. */
  outputFormat?: "json";
  /** Agent follow-up turns may legitimately end with no new text after tool calls. */
  allowEmpty?: boolean;
  disableThinking?: boolean;
  thinkingLevel?: ThinkingLevel;
  tools?: {name:string;description:string;parameters:Record<string,unknown>}[];
  signal?: AbortSignal;
}

export function assertCompletionWithinWindow(request: CompletionRequest): void {
  if (request.purpose === "connection-test") return;
  const model = request.provider.models?.find((item) => item.id === request.model);
  const contextWindow = model?.contextWindow;
  if (!contextWindow || contextWindow <= 0) return;

  const inputTokens = request.messages.reduce(
    (sum, message) => sum + estimateTokens(message.content) + estimateTokens(message.reasoning_content ?? "") +
      (message.toolCalls?.reduce((size, call) => size + estimateTokens(call.name + call.input), 0) ?? 0) + 4,
    0,
  ) + (request.tools?.length ? estimateTokens(JSON.stringify(request.tools)) : 0);
  const outputReserve = request.maxTokens && request.maxTokens > 0
    ? request.maxTokens
    : model.maxOutputTokens ?? 4096;
  const requiredTokens = inputTokens + outputReserve;

  if (requiredTokens > contextWindow) {
    throw new ProviderError(
      `本次请求预计需要约 ${requiredTokens.toLocaleString()} tokens（输入约 ${inputTokens.toLocaleString()}，为输出预留 ${outputReserve.toLocaleString()}），超过模型「${model.label || model.id}」的 ${contextWindow.toLocaleString()} token 上下文窗口。请减少作品上下文或聊天历史、降低单次输出上限，或选择更大窗口的模型。`,
      413,
    );
  }
}

export type ProviderChunk =
  | { type: "delta"; text: string }
  | { type: "reasoning"; text: string }
  | { type: "usage"; promptTokens: number; completionTokens: number; cachedInputTokens?:number; cost?:{amount:number;currency:"USD"|"CNY"} }
  | { type: "tool-calls"; calls: NativeToolCall[] }
  | { type: "done" };

const OUTPUT_LIMIT_MESSAGE="模型输出因长度限制被截断，内容尚未完成。输出设为 0 时使用服务商默认额度，仍可能达到限制；无需为测试连接修改此设置。长篇写作可在聊天上下文或设置中提高「单次输出上限」，并检查模型的输出与上下文容量；长篇也可分章生成。已接收的内容仍保留在预览中。";

export function isOutputLimitError(error: unknown): boolean {
  return error instanceof ProviderError && error.message === OUTPUT_LIMIT_MESSAGE;
}

export function isInvalidToolInputError(error: unknown): boolean {
  return error instanceof ProviderError && /tool input is invalid JSON/i.test(error.message);
}

const DEFAULT_BASE: Record<ProviderConfig["kind"], string> = {
  deepseek: "https://api.deepseek.com",
  demo: "",
  harness: "",
};

function trimUrl(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

export function resolveBaseUrl(provider: ProviderConfig): string {
  return trimUrl(provider.baseUrl || DEFAULT_BASE[provider.kind]);
}

function joinPath(base: string, path: string): string {
  return `${trimUrl(base)}/${path.replace(/^\/+/, "")}`;
}

function authHeaders(provider: ProviderConfig): Record<string, string> {
  const key = provider.apiKey?.trim();
  return key ? { Authorization: `Bearer ${key}` } : {};
}

/* ------------------------------ 工具函数 ------------------------------ */

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function get(value: unknown, ...path: string[]): unknown {
  let current: unknown = value;
  for (const key of path) {
    if (Array.isArray(current)) {
      const index = Number(key);
      current = Number.isInteger(index) ? current[index] : undefined;
      continue;
    }
    const record = asRecord(current);
    if (!record) return undefined;
    current = record[key];
  }
  return current;
}

function pickString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function pickNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/** Never guess a currency: only a cost explicitly reported by the provider is trusted. */
export function reportedUsageCost(usage:Record<string,unknown>):{amount:number;currency:"USD"|"CNY"}|undefined {
  const amount=usage.cost;
  if(typeof amount!=="number"||!Number.isFinite(amount)||amount<0)return;
  const currency=usage.cost_currency??usage.currency;
  if(currency!=="USD"&&currency!=="CNY")return;
  return {amount,currency};
}

function safeJson(payload: string): unknown {
  try {
    return JSON.parse(payload) as unknown;
  } catch {
    return null;
  }
}

async function safeErrorText(response: Response): Promise<string> {
  try {
    const text = await response.text();
    const json = safeJson(text);
    const message = get(json, "error", "message") ?? get(json, "message") ?? get(json, "error");
    return pickString(message) || text.slice(0, 300) || `HTTP ${response.status}`;
  } catch {
    return `HTTP ${response.status}`;
  }
}

/** 把服务商的 HTTP 错误翻译成作者能看懂的中文提示 */
function friendlyHttpMessage(status: number, raw: string, providerName: string): string {
  const detail = raw ? `（${raw.slice(0, 180)}）` : "";
  if (status === 401 || status === 403) {
    return `${providerName} 鉴权失败（HTTP ${status}）：API Key 无效、已过期或没有该模型权限。请到「设置 → 模型服务」重新检查 Key。${detail}`;
  }
  if (status === 404) {
    return `${providerName} 返回 404：接口地址或模型 id 不存在。请检查 Base URL 是否以 /v1 结尾、模型 id 是否正确。${detail}`;
  }
  if (status === 429) {
    return `${providerName} 触发限流或额度不足（HTTP 429）：请稍后再试、降低频率，或检查账户余额。${detail}`;
  }
  if (status >= 500) {
    return `${providerName} 服务端暂时不可用（HTTP ${status}）：可以稍后重试，或换一个模型服务。${detail}`;
  }
  return `${providerName} 请求失败（HTTP ${status}）${detail}`;
}

async function httpError(response: Response, provider: ProviderConfig): Promise<ProviderError> {
  const raw = redactProviderErrorText(await safeErrorText(response), provider);
  return new ProviderError(friendlyHttpMessage(response.status, raw, provider.name || provider.kind), response.status);
}

export function assertProviderTransport(provider: ProviderConfig): void {
  const issue = providerTransportIssue(provider.baseUrl, provider.apiKey);
  // 必须抛 ProviderError：调用方（如 lib/ai/rag.ts）靠 instanceof 把传输策略错误归类为 400，
  // 抛普通 Error 会让它退化成 500。
  if (issue) throw new ProviderError(issue.message, 400, { code: issue.code, childCode: issue.childCode });
}

/**
 * 旧 Provider 通道的 SSRF 护栏：fetch 前必须过 DNS 解析级校验。
 * 本地模式允许本机回环（兼容本机 Ollama 与单测 mock）；Cloud Hub 远程模式一律禁止回环/内网/元数据。
 */
async function assertProviderUrlSafe(provider: ProviderConfig): Promise<void> {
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

function protocolError(message: string, childCode: string): ProviderError {
  return new ProviderError(message, 502, { code: "AI_UPSTREAM_PROTOCOL_ERROR", childCode });
}

function streamError(message: string, code: string): ProviderError {
  return new ProviderError(message, 502, { code, childCode: code });
}

function networkProviderError(error: unknown, provider: ProviderConfig): ProviderError | null {
  const classified = classifyProviderNetworkError(error, providerEndpointScope(provider.baseUrl || (provider.kind === "deepseek" ? "https://api.deepseek.com" : "")));
  return classified ? new ProviderError(classified.message, 503, { code: classified.code, childCode: classified.code }) : null;
}

function connectBudget(signal: AbortSignal | undefined, timeoutMs: number): {
  signal: AbortSignal;
  timedOut: () => boolean;
  cleanup: () => void;
} {
  const controller = new AbortController();
  let timedOut = false;
  const abort = () => controller.abort(signal?.reason);
  if (signal?.aborted) abort();
  else signal?.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, Math.max(1, timeoutMs));
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    },
  };
}

/** 推理型模型通常不接受 temperature / max_tokens 参数，直接省略避免 400 */
function isReasoningModel(model: string): boolean {
  return /^deepseek-(?:reasoner|r1)/i.test(model);
}

async function* readSse(response: Response): AsyncGenerator<string> {
  const body = response.body;
  if (!body) throw streamError("模型服务返回了空响应体", "AI_STREAM_TRUNCATED");
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let sawData = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/, "");
        buffer = buffer.slice(newline + 1);
        const parsed = parseSseLine(line);
        if (parsed.kind === "malformed") throw streamError("模型流式响应格式无效", "AI_STREAM_MALFORMED");
        if (parsed.kind === "data" && parsed.payload) {
          sawData = true;
          yield parsed.payload;
        }
        newline = buffer.indexOf("\n");
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) {
      const parsed = parseSseLine(buffer);
      if (parsed.kind === "malformed") throw streamError("模型流式响应格式无效", "AI_STREAM_MALFORMED");
      if (parsed.kind === "data" && parsed.payload) {
        sawData = true;
        yield parsed.payload;
      }
    }
    if (!sawData) throw streamError("模型流式响应没有有效数据", "AI_STREAM_MALFORMED");
  } finally {
    try { await reader.cancel(); } catch { /* already closed */ }
    reader.releaseLock();
  }
}

/* ------------------------------ OpenAI 兼容 ------------------------------ */

export function openAiEndpointUrl(provider: ProviderConfig, suffix: string): string {
  const base = resolveBaseUrl(provider);
  const cleanSuffix = suffix.replace(/^\/+/, "");
  if (base.endsWith(`/${cleanSuffix}`)) return base;
  if (/\/v\d+(?:beta)?$/.test(base)) return joinPath(base, cleanSuffix);
  return joinPath(base, `v1/${cleanSuffix}`);
}

function openAiChatUrl(provider: ProviderConfig): string {
  return openAiEndpointUrl(provider, "chat/completions");
}

function isTransientHttpStatus(status: number): boolean {
  return status === 429 || status === 503;
}

function isTransientSocketError(error: unknown): boolean {
  const stack: unknown[] = [error];
  for (let i = 0; i < stack.length && i < 6; i += 1) {
    const item = stack[i];
    if (!item || typeof item !== "object") continue;
    const record = item as { code?: unknown; cause?: unknown };
    if (typeof record.code === "string" && (record.code === "ECONNRESET" || record.code === "ETIMEDOUT")) return true;
    if (record.cause) stack.push(record.cause);
  }
  return false;
}

function retryDelayMs(attempt: number, response?: Response): number {
  const raw = response?.headers.get("retry-after")?.trim();
  if (raw && /^\d+(?:\.\d+)?$/.test(raw)) {
    return Math.min(5000, Math.max(0, Math.round(Number(raw) * 1000)));
  }
  const cap = Math.min(3000, 300 * (2 ** attempt));
  return Math.floor(Math.random() * (cap + 1));
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(signal.reason ?? new DOMException("已取消", "AbortError"));
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException("已取消", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function* streamOpenAiCompatible(request: CompletionRequest): AsyncGenerator<ProviderChunk> {
  const { provider, model, messages, temperature, maxTokens, signal } = request;
  assertProviderTransport(provider);
  await assertProviderUrlSafe(provider);
  const connectTimeoutMs = providerEndpointScope(provider.baseUrl) === "local" ? 60_000 : 30_000;
  const reasoning = isReasoningModel(model);
  const params=thinkingParameters(provider,model,request.thinkingLevel);
  const profile=thinkingProfile(provider,model);
  const payload = {
    model,
    messages: messages.map(({ role, content, reasoning_content, toolCalls, toolCallId }) => ({
      role, content, reasoning_content, tool_call_id: toolCallId,
      tool_calls: toolCalls?.map(call => ({
        id: call.id, type: "function", function: { name: call.name, arguments: call.input },
      })),
    })),
    stream: true,
    stream_options: { include_usage: true },
    ...(request.disableThinking&&!reasoning&&profile.adapter==="deepseek"&&!request.thinkingLevel?{thinking:{type:"disabled"}}:{}),
    ...(request.tools?{
      tools:request.tools.map(tool=>({type:"function",function:tool})),
      tool_choice:"auto",
      ...(profile.adapter==="deepseek"&&!request.thinkingLevel?{thinking:{type:"disabled"}}:{})
    }:request.outputFormat === "json" ? {response_format:{type:"json_object"}} : {}),
    ...params,
    ...(reasoning
      ? {}
      : {
          temperature: temperature ?? 0.8,
          max_tokens: maxTokens && maxTokens > 0 ? maxTokens : undefined,
        }),
  };
  const send = async (body: Record<string, unknown>) => {
    const budget = connectBudget(signal, connectTimeoutMs);
    try {
      return await fetch(openAiChatUrl(provider), {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders(provider) },
        body: JSON.stringify(body),
        redirect: "error",
        signal: budget.signal,
      });
    } catch (error) {
      if (budget.timedOut()) throw new ProviderError("连接模型服务超时，请检查网络或服务状态", 504, { code: "AI_TIMEOUT", childCode: "AI_CONNECT_TIMEOUT" });
      if (signal?.aborted) throw error;
      const network = networkProviderError(error, provider);
      if (network) throw network;
      throw error;
    } finally {
      budget.cleanup();
    }
  };
  let nonStreaming = false;
  let response: Response;
  const maxAttempts = request.purpose === "connection-test" ? 1 : 3;
  for (let attempt = 0; ; attempt += 1) {
    try {
      response = await send(payload);
    } catch (error) {
      if (attempt + 1 < maxAttempts && !signal?.aborted && isTransientSocketError(error)) {
        await sleepAbortable(retryDelayMs(attempt), signal);
        continue;
      }
      throw error;
    }
    if (!response.ok && attempt + 1 < maxAttempts && isTransientHttpStatus(response.status)) {
      await response.body?.cancel().catch(() => undefined);
      await sleepAbortable(retryDelayMs(attempt, response), signal);
      continue;
    }
    break;
  }
  if (!response.ok && payload.stream) {
    const detail = await response.clone().text();
    if (/stream.*(?:not|unsupported|support)|unsupported.*stream/i.test(detail)) {
      const fallback: Record<string, unknown> = { ...payload, stream: false };
      delete fallback.stream_options;
      response = await send(fallback);
      nonStreaming = true;
    }
  }
  if (!response.ok) throw await httpError(response, provider);

  // Some local servers implement only non-streaming chat completions.
  if (nonStreaming) {
    const json = safeJson(await response.text());
    const errorMessage = pickString(get(json, "error", "message"));
    if (errorMessage) throw new ProviderError(redactProviderErrorText(errorMessage, provider));
    const choice = asRecord(get(json, "choices", "0"));
    if (get(choice, "finish_reason") === "length" && request.purpose !== "connection-test") throw new ProviderError(OUTPUT_LIMIT_MESSAGE);
    const message = asRecord(choice?.message);
    const reasoningText = pickString(message?.reasoning_content) || pickString(message?.reasoning);
    if (reasoningText) yield { type: "reasoning", text: reasoningText };
    const text = pickString(message?.content);
    if (text) yield { type: "delta", text };
    if (request.tools && Array.isArray(message?.tool_calls)) {
      const calls = new Map<number, { id: string; name: string; arguments: string }>();
      message.tool_calls.forEach((raw, index) => {
        const item = asRecord(raw), fn = asRecord(item?.function);
        if (!item || !fn) return;
        calls.set(index, {
          id: pickString(item.id) || `call_${index}`,
          name: pickString(fn.name),
          arguments: pickString(fn.arguments),
        });
      });
      if (calls.size) yield { type: "tool-calls", calls: completeToolCalls(calls) };
    }
    const usage = asRecord(get(json, "usage"));
    if (usage) {
      yield {
        type: "usage",
        promptTokens: pickNumber(usage.prompt_tokens),
        completionTokens: pickNumber(usage.completion_tokens),
        ...(openAiCachedTokens(usage)!==undefined?{cachedInputTokens:openAiCachedTokens(usage)}:{}),
        ...(reportedUsageCost(usage)?{cost:reportedUsageCost(usage)}:{}),
      };
    }
    return;
  }

  let outputLimited = false;
  const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
  if (!contentType.includes("text/event-stream")) {
    const text = await response.clone().text();
    const json = safeJson(text);
    const upstreamMessage = pickString(get(json, "error", "message")) || pickString(get(json, "message")) || pickString(get(json, "error"));
    if (upstreamMessage) {
      throw protocolError(redactProviderErrorText(upstreamMessage, provider).slice(0, 200), "AI_HTTP_200_JSON_ERROR");
    }
    if (contentType.includes("application/json") || /^\s*\{/.test(text)) {
      throw protocolError("模型服务返回了 JSON 而不是流式响应", "AI_HTTP_200_JSON_ERROR");
    }
  }
  const functionCalls=new Map<number,{id:string;name:string;arguments:string}>();
  let sawDone = false;
  let sawFinish = false;
  let emitted = false;
  try {
    for await (const payload of withStreamTimeouts(readSse(response), {
      connectTimeoutMs: 45_000,
      idleTimeoutMs: 45_000,
      signal,
      onTimeout: () => undefined,
    })) {
      if (payload === "[DONE]") { sawDone = true; break; }
      const json = safeJson(payload);
      if (!json) throw streamError("模型流式数据格式无效", "AI_STREAM_MALFORMED");
      const errorMessage = pickString(get(json, "error", "message"));
      if (errorMessage) throw new ProviderError(redactProviderErrorText(errorMessage, provider));

      const choice = get(json, "choices", "0");
      const finishReason = pickString(get(choice, "finish_reason"));
      if (finishReason) sawFinish = true;
      if(finishReason==="length") outputLimited=true;
      const delta = asRecord(get(choice, "delta"));
      if (delta) {
        const reasoning = pickString(delta.reasoning_content) || pickString(delta.reasoning);
        if (reasoning) { emitted = true; yield { type: "reasoning", text: reasoning }; }
        const text = pickString(delta.content);
        if (text) { emitted = true; yield { type: "delta", text }; }
        if (request.tools && Array.isArray(delta.tool_calls)) {
          if (delta.tool_calls.length) emitted = true;
          for (const item of delta.tool_calls) {
            const entry=asRecord(item),fn=asRecord(entry?.function);
            if(!entry||!fn)continue;
            const index=typeof entry.index==="number"?entry.index:0;
            const call=functionCalls.get(index)||{id:"",name:"",arguments:""};
            call.id ||= pickString(entry.id);call.name+=pickString(fn.name);call.arguments+=pickString(fn.arguments);functionCalls.set(index,call);
          }
        }
      }
      const usage = asRecord(get(json, "usage"));
      if (usage) {
        yield {
          type: "usage",
          promptTokens: pickNumber(usage.prompt_tokens),
          completionTokens: pickNumber(usage.completion_tokens),
          ...(openAiCachedTokens(usage)!==undefined?{cachedInputTokens:openAiCachedTokens(usage)}:{}),
          ...(reportedUsageCost(usage)?{cost:reportedUsageCost(usage)}:{}),
        };
      }
    }
  } catch (error) {
    if (isAiTimeoutError(error)) {
      throw new ProviderError(error.message, 504, { code: "AI_TIMEOUT", childCode: error.code });
    }
    throw error;
  }
  if(outputLimited && request.purpose!=="connection-test") throw new ProviderError(OUTPUT_LIMIT_MESSAGE);
  if (!sawDone && !sawFinish) throw streamError("模型流在完成前中断，请重试", "AI_STREAM_TRUNCATED");
  if (!request.allowEmpty && !emitted && !functionCalls.size) throw streamError("模型返回了空内容，请重试", "AI_STREAM_EMPTY_RESPONSE");
  if (functionCalls.size) yield { type: "tool-calls", calls: completeToolCalls(functionCalls) };
}

/* ------------------------------ 离线演示 Provider ------------------------------ */

const DEMO_PROSE_BANK: string[] = [
  "涨潮比账本上记的晚了半刻。周晚把油布账本夹在腋下，沿着湿石阶往下走，数到第三级时停住了。",
  "石阶上又多了一封信。封皮是干的，字却像刚从水里捞出来。收件人栏空着，只有一个模糊的「晚」字。",
  "「这封别登。」陈伯在跳板那头说，声音被江风削得很短，「登了，税关就有数。」",
  "周晚没应。他把信翻过来，背面没有落款，只有一道折痕，像被人折过又抚平。",
  "对岸的旧码头没有灯。小满站在船桩旁边，手里那只纸船被风掀起一角，她没有按住。",
  "他这才看清，纸船用的不是白纸，是一页从账本上裁下来的空白页。",
  "「你怕登记。」小满说。",
  "「我怕登完就送不出去。」周晚把信递到纸船边上，又收回来半寸，「涨潮之前，名字会淡。」",
  "江面上浮着几片碎桨。",
  "上游传来马蹄，一下，两下，停在税关的石堤上。他没有回头，只把账本又往里夹紧了些。",
  "风过石阶的时候，那封信的「晚」字淡了一点。",
  "再等下去，收件人就只剩一个空栏。",
];

function demoIsProse(messages: AiMessage[]): boolean {
  const joined = messages.map((m) => m.content).join("\n");
  return /职业作者|续写要求|扩写要求|润色要求|改写要求|去\s*AI\s*味|只输出正文|正文只/.test(joined);
}

function demoHash(text: string): number {
  let hash = 0;
  for (let index = 0; index < text.length; index += 1) {
    hash = (hash * 31 + text.charCodeAt(index)) >>> 0;
  }
  return hash;
}

function demoProse(messages: AiMessage[]): string {
  const lastUser = [...messages].reverse().find((m) => m.role === "user");
  const source = pickString(get(lastUser, "content"));
  const seed = demoHash(source || "yantian");
  const start = seed % DEMO_PROSE_BANK.length;
  const count = 3 + (seed % 3);
  const paragraphs: string[] = [];
  // 取连续段落，保证演示输出读起来是一段连贯的场景（而不是随机拼贴）
  for (let i = 0; i < count; i += 1) {
    paragraphs.push(DEMO_PROSE_BANK[(start + i) % DEMO_PROSE_BANK.length]);
  }
  return paragraphs.join("\n\n");
}

function demoChat(messages: AiMessage[]): string {
  const joined = messages.map((m) => m.content).join("\n");
  const lastUser = [...messages].reverse().find((m) => m.role === "user");
  const raw = pickString(get(lastUser, "content"));
  // 上下文装配会把【作品】【简介】【当前章节】等块拼进同一条 user 消息，
  // 取最后一段「不像上下文标题」的文字作为真正的问题，避免把整段上下文回显给用户。
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const question = ([...lines].reverse().find((line) => !line.startsWith("【") && !line.startsWith(">")) || "")
    .replace(/^[-*\d.\s]+/, "")
    .slice(0, 80);
  const novelTitle = joined.match(/【作品】([^\n（(]{1,24})/)?.[1]?.trim() ?? "";
  const chapterMatch = joined.match(/【当前章节】[^\n]*?《([^》]{1,30})》/)?.[1]?.trim() ?? "";
  const heading = novelTitle
    ? `我先看了《${novelTitle}》${chapterMatch ? `的「${chapterMatch}」` : ""}这一章。`
    : "我先按你描述的这一章来看。";
  return [
    heading,
    "",
    `关于「${question || "这一章该怎么写"}」，我的建议分三步：`,
    "",
    "1. **先确定本章的「信息增量」**：这一章结束时，读者必须比开头多知道一件改变局势的事实。列出它，再倒推场景。",
    "2. **把冲突压到一个具体动作上**：不要写「两人气氛紧张」，写一个人把茶盏往桌上一放，水溅出来。动作比形容词更有戏剧性。",
    "3. **留钩子**：章末最后一句话最好是一个问题、一个反常的动作，或者一句没说完的话。",
    "",
    "按这个思路，你现在的开篇其实只差一个「不对劲」的细节——不用大改结构，把主角进门的第一个异常写得具体一点，读者就会跟下去。",
    "",
    "要不要我直接给这章续 600 字，或者先做一次「AI 味」诊断？",
  ].join("\n");
}

function demoCardFill(user: string): string {
  const title = user.match(/标题：\s*\n?([^\n]+)/)?.[1]?.trim() || "这条设定";
  const summary = user.match(/摘要：\s*\n?([^\n]+)/)?.[1]?.trim();
  return JSON.stringify({
    summary: summary || `${title}只写它自己的事实。`,
    content: `${title}只属于这张卡。不向作者提问，也不把其他地方展开成完整条目。`,
  });
}

function demoCodex(user: string): string {
  if (user.includes("澜国")) {
    return JSON.stringify({
      message: "建成澜国。临波州和青阳城记成地点，临波州挂澜国，青阳挂临波州。朔国记相邻，陆衡进角色。",
      items: [
        { ref: "lan", op: "create", kind: "location", title: "澜国", placeKind: "country", summary: "西面临海的国家", content: "西面临海，北面是天山。", relation: "" },
        { ref: "linbo", op: "create", kind: "location", parentRef: "lan", title: "临波州", placeKind: "region", summary: "西部沿海", content: "京城周边的近海腹地。咸风能吹到城外。", relation: "" },
        { ref: "qingyang", op: "create", kind: "location", parentRef: "linbo", title: "青阳城", placeKind: "city", summary: "京城", content: "西距海三百里。夜里城门关死。", relation: "位于" },
        { ref: "shuo", op: "create", kind: "location", title: "朔国", placeKind: "country", summary: "南邻", content: "出关后的国家。", relation: "相邻" },
        { ref: "luheng", op: "create", kind: "character", name: "陆衡", role: "supporting", identity: "生长在白石镇。", personality: "" },
      ],
    });
  }
  const title = user.match(/【作者这次说】\s*\n?([^\n]{1,16})/)?.[1]?.trim() || "新设定";
  return JSON.stringify({
    message: "演示模型只建一条。换上真实模型后，会按文中的地名和人名拆开。",
    items: [{ ref: "one", op: "create", kind: "world", title, category: "custom", summary: "演示条目", content: title, relation: "" }],
  });
}

function demoCharacterFill(user: string): string {
  const name = user.match(/姓名：\s*\n?([^\n]+)/)?.[1]?.trim() || "这个人";
  return JSON.stringify({
    identity: `${name}只写这张卡上已有的身份。`,
    personality: `${name}的行事从已有选择里看，不另编经历。`,
  });
}

function demoForeshadowFill(user: string): string {
  const title = user.match(/标题：\s*\n?([^\n]+)/)?.[1]?.trim() || "这条伏笔";
  return JSON.stringify({
    description: `${title}只写它自己埋了什么、以后怎么收。`,
    notes: "不把别的线索写进这张卡。",
  });
}

function demoCompletion(messages: AiMessage[]): string {
  const system = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n");
  const user = messages.filter((m) => m.role === "user").map((m) => m.content).join("\n");
  if (user.includes("这是资料整理")) return demoCodex(user);
  if (user.includes("这是补全当前角色卡")) return demoCharacterFill(user);
  if (user.includes("这是补全当前伏笔")) return demoForeshadowFill(user);
  if (user.includes("这是补全当前卡片")) return demoCardFill(user);
  if (/故事档案员/.test(system) && /只输出 JSON|严格 JSON|返回 JSON|JSON Schema/i.test(system)) {
    return JSON.stringify({
      chapterSummary: "本章推进了主线冲突，主角获得了新的线索，但也付出了代价。",
      characterStates: [{ name: "主角", state: "处于追踪与犹豫之间", changes: "主动迈出一步" }],
      settingStates: [{ title: "核心设定", state: "本章首次给出使用限制" }],
      ledger: [{ name: "关键资源", delta: "-1", balance: "剩余有限", note: "本章消耗一次" }],
      timeline: [{ storyTime: "当夜", event: "冲突发生，主角做出选择" }],
      foreshadows: [{ title: "旧信", status: "advanced", note: "首次被提及" }],
      conflicts: [],
    });
  }
  if (demoIsProse(messages)) return demoProse(messages);
  return demoChat(messages);
}

async function* streamDemo(request: CompletionRequest): AsyncGenerator<ProviderChunk> {
  const text = demoCompletion(request.messages);
  const chunkSize = 6;
  for (let index = 0; index < text.length; index += chunkSize) {
    if (request.signal?.aborted) return;
    yield { type: "delta", text: text.slice(index, index + chunkSize) };
    await new Promise((resolve) => setTimeout(resolve, 8));
  }
  const promptChars = request.messages.reduce((total, message) => total + message.content.length, 0);
  yield { type: "usage", promptTokens: Math.ceil(promptChars / 2), completionTokens: Math.ceil(text.length / 2) };
}

/* ------------------------------ Harness 模型 ------------------------------ */

function harnessRoute(provider: ProviderConfig): string {
  const base = provider.baseUrl?.trim() ?? "";
  if (base.startsWith("harness:")) return base.slice("harness:".length) || "deepseek";
  return getHarnessBridge()?.providerRoute() || "deepseek";
}

function harnessMessages(messages: AiMessage[]): unknown[] {
  return messages.map(message => ({
    id: randomId(),
    role: message.role,
    content: [
      ...(message.content ? [{ type: "text", text: message.content }] : []),
      ...(message.toolCalls ?? []).map(call => ({
        type: "tool-call", id: call.id, name: call.name, arguments: call.input,
      })),
    ],
    source: message.role === "tool" ? { kind: "tool", callId: message.toolCallId }
      : { kind: message.role === "system" ? "system-prompt" : message.role === "assistant" ? "model" : "user" },
    ...(message.role === "tool" ? { toolCallId: message.toolCallId, isError: message.toolError } : {}),
  }));
}

function completeToolCalls(fragments: Map<number, { id: string; name: string; arguments: string }>): NativeToolCall[] {
  return [...fragments.entries()].sort(([a], [b]) => a - b).map(([, call]) => ({
    id: call.id || randomId(),
    name: call.name,
    input: call.arguments,
  }))
}

function randomId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `msg-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function harnessEffort(level: ThinkingLevel | undefined): string | undefined {
  // 明确「关闭思考」时要真的发 off：否则宿主会按默认 high 思考，多花一大截输出费用。
  if (level === "off") return "off";
  if (!level || level === "default") return undefined;
  if (level === "xhigh" || level === "ultra") return "max";
  return level;
}

function numberField(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

async function* streamHarness(request: CompletionRequest): AsyncGenerator<ProviderChunk> {
  assertProviderTransport(request.provider);
  const bridge = getHarnessBridge();
  if (!bridge) throw new ProviderError("DeepSeek Harness 的模型服务还没有就绪", 503);
  const tools = request.tools?.map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
  }));
  const input = {
    provider: harnessRoute(request.provider),
    model: request.model,
    messages: harnessMessages(request.messages),
    maxTokens: request.maxTokens,
    temperature: request.temperature,
    reasoningEffort: harnessEffort(request.thinkingLevel),
    tools,
    signal: request.signal,
  };
  let outputLimited = false;
  let emitted = false;
  const functionCalls = new Map<number, { id: string; name: string; arguments: string }>();
  try {
    const connectTimeoutMs = providerEndpointScope(request.provider.baseUrl) === "local" ? 60_000 : 30_000;
    for await (const raw of withStreamTimeouts(bridge.stream(input), {
      connectTimeoutMs,
      idleTimeoutMs: 45_000,
      signal: request.signal,
      onTimeout: () => undefined,
    })) {
      const chunk = raw && typeof raw === "object" ? raw as Record<string, unknown> : null;
      if (!chunk || typeof chunk.type !== "string") continue;
      if (chunk.type === "text-delta" && typeof chunk.text === "string") {
        emitted = true;
        yield { type: "delta", text: chunk.text };
      } else if (chunk.type === "reasoning-delta" && typeof chunk.text === "string") {
        emitted = true;
        yield { type: "reasoning", text: chunk.text };
      } else if (chunk.type === "tool-call-delta") {
        emitted = true;
        const index = typeof chunk.index === "number" ? chunk.index : 0;
        const call = functionCalls.get(index) || { id: "", name: "", arguments: "" };
        if (typeof chunk.id === "string") call.id ||= chunk.id;
        // Harness sends the complete name as metadata, including on repeated deltas.
        if (typeof chunk.name === "string" && chunk.name) call.name = chunk.name;
        if (typeof chunk.argumentsDelta === "string") call.arguments += chunk.argumentsDelta;
        functionCalls.set(index, call);
      } else if (chunk.type === "block-end" && typeof chunk.index === "number") {
        const block = asRecord(chunk.block);
        if (block?.type === "tool-call" && typeof block.id === "string" &&
            typeof block.name === "string" && typeof block.arguments === "string") {
          functionCalls.set(chunk.index, { id: block.id, name: block.name, arguments: block.arguments });
        }
      } else if (chunk.type === "usage" && chunk.usage && typeof chunk.usage === "object") {
        const usage = chunk.usage as Record<string, unknown>;
        const inputTokens = numberField(usage, "inputTokens") ?? numberField(usage, "uncachedInputTokens") ?? numberField(usage, "promptTokens") ?? 0;
        const cached = numberField(usage, "cacheReadTokens") ?? numberField(usage, "cachedInputTokens") ?? 0;
        const outputTokens = numberField(usage, "outputTokens") ?? numberField(usage, "completionTokens") ?? 0;
        yield {
          type: "usage",
          promptTokens: inputTokens + cached,
          completionTokens: outputTokens,
          ...(cached > 0 ? { cachedInputTokens: cached } : {}),
        };
      } else if (chunk.type === "finish") {
        const reason = chunk.reason && typeof chunk.reason === "object" ? chunk.reason as Record<string, unknown> : null;
        if (reason?.kind === "max-tokens") outputLimited = true;
        if (reason?.kind === "error" || reason?.kind === "aborted") {
          const failure = reason.failure && typeof reason.failure === "object" ? reason.failure as Record<string, unknown> : null;
          const message = typeof failure?.message === "string" ? failure.message : "模型调用失败";
          if (reason.kind === "aborted") throw new DOMException("已停止", "AbortError");
          throw new ProviderError(redactProviderErrorText(message, request.provider));
        }
      }
    }
  } catch (error) {
    if (isAiTimeoutError(error)) {
      throw new ProviderError(error.message, 504, { code: "AI_TIMEOUT", childCode: error.code });
    }
    if (error instanceof ProviderError || (error instanceof Error && error.name === "AbortError")) throw error;
    const network = networkProviderError(error, request.provider);
    if (network) throw network;
    const message = error instanceof Error ? error.message : "模型调用失败";
    if (input.reasoningEffort && /UNSUPPORTED_REASONING_EFFORT/i.test(message)) {
      yield* streamHarness({ ...request, thinkingLevel: "default" });
      return;
    }
    throw new ProviderError(redactProviderErrorText(message, request.provider));
  }
  if (outputLimited && request.purpose !== "connection-test") throw new ProviderError(OUTPUT_LIMIT_MESSAGE);
  if (!emitted && !functionCalls.size && !request.allowEmpty) throw streamError("模型返回了空内容，请重试", "AI_STREAM_EMPTY_RESPONSE");
  if (functionCalls.size) yield { type: "tool-calls", calls: completeToolCalls(functionCalls) };
}

/* ------------------------------ 统一入口 ------------------------------ */

export async function* streamCompletion(request: CompletionRequest): AsyncGenerator<ProviderChunk> {
  assertCompletionWithinWindow(request);
  const deadline = createRunDeadline(request.signal, 300_000);
  const timedRequest = { ...request, signal: deadline.signal };
  try {
    switch (request.provider.kind) {
      case "demo":
        yield* streamDemo(timedRequest);
        break;
      case "harness":
        yield* streamHarness(timedRequest);
        break;
      case "deepseek":
      default:
        yield* streamOpenAiCompatible(timedRequest);
        break;
    }
  } catch (error) {
    if (deadline.timedOut()) {
      throw new ProviderError("AI 任务总时限已到，请缩小任务范围后重试", 504, { code: "AI_TIMEOUT", childCode: "AI_RUN_DEADLINE_EXCEEDED" });
    }
    throw error;
  } finally {
    deadline.cleanup();
  }
  yield { type: "done" };
}

/** 设置页「测试连接」：发起一次极短的补全请求 */
export async function testProvider(provider: ProviderConfig, model?: string): Promise<{ ok: boolean; latencyMs: number; message: string }> {
  const started = Date.now();
  const targetModel = model || provider.models[0]?.id || "";
  if (!targetModel) return { ok: false, latencyMs: 0, message: "未配置模型：请先填写至少一个模型 id" };
  const officialDeepSeek = /^https?:\/\/api\.deepseek\.com(?:\/|$)/i.test(provider.baseUrl.trim());
  if (provider.kind !== "demo" && provider.kind !== "harness" && officialDeepSeek && !provider.apiKey?.trim()) {
    return { ok: false, latencyMs: 0, message: "未填写 API Key" };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    let received = "", responded=false;
    for await (const chunk of streamCompletion({
      provider,
      model: targetModel,
      messages: [{ role: "user", content: "ping" }],
      maxTokens: 8,
      purpose: "connection-test",
      signal: controller.signal,
    })) {
      if (chunk.type === "delta") received += chunk.text;
      if((chunk.type==="delta"||chunk.type==="reasoning")&&chunk.text.trim() || chunk.type==="usage"&&(chunk.promptTokens>0||chunk.completionTokens>0))responded=true;
      if (received.length > 40) break;
    }
    const latencyMs = Date.now() - started;
    if(!responded)return {ok:false,latencyMs,message:"接口未返回可识别的模型响应，请检查模型和兼容协议"};
    return { ok: true, latencyMs, message: `${targetModel} 连接成功（${latencyMs}ms${received.trim() ? "，已收到返回" : ""}）` };
  } catch (error) {
    const latencyMs = Date.now() - started;
    const raw = redactProviderErrorText(error instanceof Error ? error.message : "连接失败", provider);
    const message = /aborted|abort/i.test(raw) ? "连接超时（20 秒）：检查 Base URL 与本机网络/代理" : raw;
    return { ok: false, latencyMs, message };
  } finally {
    clearTimeout(timer);
  }
}

/* ------------------------------ 模型列表 ------------------------------ */

function uniqModels(list: ModelOption[]): ModelOption[] {
  const seen = new Set<string>();
  const output: ModelOption[] = [];
  for (const item of list) {
    const id = (item.id ?? "").trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    output.push({ ...item, id });
  }
  return output;
}

/** 从 DeepSeek（OpenAI 兼容 /models）拉取真实模型列表 */
export async function listProviderModels(
  provider: ProviderConfig,
): Promise<{ models: ModelOption[]; endpoint: string }> {
  if (provider.kind === "demo") {
    return {
      endpoint: "demo",
      models: [
        { id: "yanfield-demo", label: "易书演示模型（离线，无需 Key）", contextWindow: 32000 },
        { id: "yanfield-demo-prose", label: "易书演示模型 · 正文", contextWindow: 32000 },
      ],
    };
  }
  if (provider.kind === "harness") {
    const bridge = getHarnessBridge();
    const route = harnessRoute(provider);
    const discovered = await bridge?.discoverModels(route);
    return {
      endpoint: `harness:${route}`,
      models: discovered?.length ? discovered : provider.models,
    };
  }
  assertProviderTransport(provider);
  await assertProviderUrlSafe(provider);
  const scope = providerEndpointScope(provider.baseUrl);
  const key = provider.apiKey?.trim() ?? "";
  if (!key && scope !== "local") {
    throw new ProviderError("未填写 API Key，无法拉取模型列表", 400);
  }
  const url = openAiEndpointUrl(provider, "models");
  const headers: Record<string, string> = { ...authHeaders(provider) };
  const budget = connectBudget(undefined, 25_000);
  try {
    const response = await fetch(url, { headers, redirect: "error", signal: budget.signal });
    if (!response.ok) throw await httpError(response, provider);
    const payload = safeJson(await response.text());
    const models: ModelOption[] = [];

    const data = get(payload, "data");
    if (Array.isArray(data)) {
      for (const entry of data) {
        const id = pickString(get(entry, "id"));
        if (!id) continue;
        const label = pickString(get(entry, "display_name")) || pickString(get(entry, "name")) || id;
        models.push({ id, label, ...discoverModelCapabilities(entry) });
      }
    }
    const unique = uniqModels(models);
    if (!unique.length) {
      throw new ProviderError(
        "服务商返回了空模型列表：请确认 Base URL / API Key 是否正确，或手动添加模型 id",
        400,
      );
    }
    return { models: unique, endpoint: url };
  } catch (error) {
    if (budget.timedOut()) throw new ProviderError("拉取模型列表超时（25 秒）：检查 Base URL 与本机网络/代理", 502, { code: "AI_TIMEOUT", childCode: "AI_CONNECT_TIMEOUT" });
    if (error instanceof ProviderError || (error instanceof Error && error.name === "AbortError")) throw error;
    const network = networkProviderError(error, provider);
    if (network) throw network;
    const raw = redactProviderErrorText(error instanceof Error ? error.message : "拉取模型列表失败", provider);
    throw new ProviderError(raw, 502);
  } finally {
    budget.cleanup();
  }
}
