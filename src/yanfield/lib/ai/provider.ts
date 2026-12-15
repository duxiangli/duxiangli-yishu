import type { ModelOption, ProviderConfig } from "@/lib/types";
import { createRunDeadline, isAiTimeoutError, withStreamTimeouts } from "./async-timeouts";
import { providerEndpointScope } from "./endpoint-policy";
import { getHarnessBridge } from "./harness-bridge";
import { discoverModelCapabilities } from "./model-capabilities";
import { ProviderError } from "./provider-error";
import { streamDemo } from "./provider-demo";
import { streamOpenAiCompatible } from "./provider-sse";
import type { ThinkingLevel } from "./thinking";
import {
  OUTPUT_LIMIT_MESSAGE,
  asRecord,
  assertCompletionWithinWindow,
  assertProviderTransport,
  assertProviderUrlSafe,
  authHeaders,
  completeToolCalls,
  connectBudget,
  getPath,
  httpError,
  networkProviderError,
  numberField,
  openAiEndpointUrl,
  pickString,
  randomId,
  redactProviderErrorText,
  safeJson,
  streamError,
} from "./provider-core";
import type { AiMessage, CompletionRequest, ProviderChunk, ToolCallFragment } from "./provider-types";

export { ProviderError };
export type { NativeToolCall, AiMessage, CompletionRequest, ProviderChunk } from "./provider-types";
export {
  redactProviderEndpoint,
  redactProviderErrorText,
  assertCompletionWithinWindow,
  isOutputLimitError,
  isInvalidToolInputError,
  reportedUsageCost,
  resolveBaseUrl,
  openAiEndpointUrl,
  assertProviderTransport,
} from "./provider-core";

/* ------------------------------ Harness 模型通道 ------------------------------ */

function harnessRoute(provider: ProviderConfig): string {
  const base = provider.baseUrl?.trim() ?? "";
  if (base.startsWith("harness:")) return base.slice("harness:".length) || "deepseek";
  return getHarnessBridge()?.providerRoute() || "deepseek";
}

function harnessMessage(message: AiMessage): Record<string, unknown> {
  const content: unknown[] = [];
  if (message.content) content.push({ type: "text", text: message.content });
  for (const call of message.toolCalls ?? []) {
    content.push({ type: "tool-call", id: call.id, name: call.name, arguments: call.input });
  }
  const source = message.role === "tool"
    ? { kind: "tool", callId: message.toolCallId }
    : { kind: message.role === "system" ? "system-prompt" : message.role === "assistant" ? "model" : "user" };
  const encoded: Record<string, unknown> = {
    id: randomId(),
    role: message.role,
    content,
    source,
  };
  if (message.role === "tool") {
    encoded.toolCallId = message.toolCallId;
    encoded.isError = message.toolError;
  }
  return encoded;
}

function harnessEffort(level: ThinkingLevel | undefined): string | undefined {
  // 明确「关闭思考」时要真的发 off：否则宿主会按默认 high 思考，多花一大截输出费用。
  if (level === "off") return "off";
  if (!level || level === "default") return undefined;
  if (level === "xhigh" || level === "ultra") return "max";
  return level;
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
    messages: request.messages.map(harnessMessage),
    maxTokens: request.maxTokens,
    temperature: request.temperature,
    reasoningEffort: harnessEffort(request.thinkingLevel),
    tools,
    signal: request.signal,
  };
  let outputLimited = false;
  let emitted = false;
  const functionCalls = new Map<number, ToolCallFragment>();
  try {
    const connectTimeoutMs = providerEndpointScope(request.provider.baseUrl) === "local" ? 60_000 : 30_000;
    for await (const raw of withStreamTimeouts(bridge.stream(input), {
      connectTimeoutMs,
      idleTimeoutMs: 45_000,
      signal: request.signal,
      onTimeout: () => undefined,
    })) {
      const chunk = asRecord(raw);
      if (!chunk || typeof chunk.type !== "string") continue;
      if (chunk.type === "text-delta" && typeof chunk.text === "string") {
        emitted = true;
        yield { type: "delta", text: chunk.text };
        continue;
      }
      if (chunk.type === "reasoning-delta" && typeof chunk.text === "string") {
        emitted = true;
        yield { type: "reasoning", text: chunk.text };
        continue;
      }
      if (chunk.type === "tool-call-delta") {
        emitted = true;
        const index = typeof chunk.index === "number" ? chunk.index : 0;
        const fragment = functionCalls.get(index) ?? { id: "", name: "", arguments: "" };
        if (typeof chunk.id === "string") fragment.id ||= chunk.id;
        // Harness 每次增量都会带完整 name 元数据，直接覆盖而不是拼接。
        if (typeof chunk.name === "string" && chunk.name) fragment.name = chunk.name;
        if (typeof chunk.argumentsDelta === "string") fragment.arguments += chunk.argumentsDelta;
        functionCalls.set(index, fragment);
        continue;
      }
      if (chunk.type === "block-end" && typeof chunk.index === "number") {
        const block = asRecord(chunk.block);
        if (
          block &&
          block.type === "tool-call" &&
          typeof block.id === "string" &&
          typeof block.name === "string" &&
          typeof block.arguments === "string"
        ) {
          functionCalls.set(chunk.index, { id: block.id, name: block.name, arguments: block.arguments });
        }
        continue;
      }
      if (chunk.type === "usage" && chunk.usage && typeof chunk.usage === "object") {
        const usage = chunk.usage as Record<string, unknown>;
        const uncached = numberField(usage, "inputTokens") ?? numberField(usage, "uncachedInputTokens") ?? numberField(usage, "promptTokens") ?? 0;
        const cached = numberField(usage, "cacheReadTokens") ?? numberField(usage, "cachedInputTokens") ?? 0;
        const output = numberField(usage, "outputTokens") ?? numberField(usage, "completionTokens") ?? 0;
        yield {
          type: "usage",
          promptTokens: uncached + cached,
          completionTokens: output,
          ...(cached > 0 ? { cachedInputTokens: cached } : {}),
        };
        continue;
      }
      if (chunk.type === "finish") {
        const reason = chunk.reason && typeof chunk.reason === "object" ? (chunk.reason as Record<string, unknown>) : null;
        if (reason?.kind === "max-tokens") outputLimited = true;
        if (reason?.kind === "error" || reason?.kind === "aborted") {
          const failure = reason.failure && typeof reason.failure === "object" ? (reason.failure as Record<string, unknown>) : null;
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
  if (!emitted && !functionCalls.size && !request.allowEmpty) {
    throw streamError("模型返回了空内容，请重试", "AI_STREAM_EMPTY_RESPONSE");
  }
  if (functionCalls.size) yield { type: "tool-calls", calls: completeToolCalls(functionCalls) };
}

/* ------------------------------ 统一入口与连接测试 ------------------------------ */

export async function* streamCompletion(request: CompletionRequest): AsyncGenerator<ProviderChunk> {
  assertCompletionWithinWindow(request);
  const deadline = createRunDeadline(request.signal, 300_000);
  const guardedRequest = { ...request, signal: deadline.signal };
  try {
    switch (request.provider.kind) {
      case "demo":
        yield* streamDemo(guardedRequest);
        break;
      case "harness":
        yield* streamHarness(guardedRequest);
        break;
      case "deepseek":
      default:
        yield* streamOpenAiCompatible(guardedRequest);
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
  const startedAt = Date.now();
  const targetModel = model || provider.models[0]?.id || "";
  if (!targetModel) return { ok: false, latencyMs: 0, message: "未配置模型：请先填写至少一个模型 id" };
  const officialDeepSeek = /^https?:\/\/api\.deepseek\.com(?:\/|$)/i.test(provider.baseUrl.trim());
  if (provider.kind !== "demo" && provider.kind !== "harness" && officialDeepSeek && !provider.apiKey?.trim()) {
    return { ok: false, latencyMs: 0, message: "未填写 API Key" };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    let received = "";
    let responded = false;
    for await (const chunk of streamCompletion({
      provider,
      model: targetModel,
      messages: [{ role: "user", content: "ping" }],
      maxTokens: 8,
      purpose: "connection-test",
      signal: controller.signal,
    })) {
      if (chunk.type === "delta") received += chunk.text;
      const hasText = (chunk.type === "delta" || chunk.type === "reasoning") && chunk.text.trim().length > 0;
      const hasUsage = chunk.type === "usage" && (chunk.promptTokens > 0 || chunk.completionTokens > 0);
      if (hasText || hasUsage) responded = true;
      if (received.length > 40) break;
    }
    const latencyMs = Date.now() - startedAt;
    if (!responded) return { ok: false, latencyMs, message: "接口未返回可识别的模型响应，请检查模型和兼容协议" };
    return { ok: true, latencyMs, message: `${targetModel} 连接成功（${latencyMs}ms${received.trim() ? "，已收到返回" : ""}）` };
  } catch (error) {
    const latencyMs = Date.now() - startedAt;
    const raw = redactProviderErrorText(error instanceof Error ? error.message : "连接失败", provider);
    const message = /aborted|abort/i.test(raw) ? "连接超时（20 秒）：检查 Base URL 与本机网络/代理" : raw;
    return { ok: false, latencyMs, message };
  } finally {
    clearTimeout(timer);
  }
}

/* ------------------------------ 模型列表 ------------------------------ */

function dedupeModels(models: ModelOption[]): ModelOption[] {
  const seenIds = new Set<string>();
  const unique: ModelOption[] = [];
  for (const entry of models) {
    const id = (entry.id ?? "").trim();
    if (!id || seenIds.has(id)) continue;
    seenIds.add(id);
    unique.push({ ...entry, id });
  }
  return unique;
}

function discoveredModelsFromPayload(payload: unknown): ModelOption[] {
  const data = getPath(payload, "data");
  if (!Array.isArray(data)) return [];
  const models: ModelOption[] = [];
  for (const entry of data) {
    const id = pickString(getPath(entry, "id"));
    if (!id) continue;
    const label = pickString(getPath(entry, "display_name")) || pickString(getPath(entry, "name")) || id;
    models.push({ id, label, ...discoverModelCapabilities(entry) });
  }
  return models;
}

/** 从 DeepSeek（OpenAI 兼容 /models）拉取真实模型列表 */
export async function listProviderModels(provider: ProviderConfig): Promise<{ models: ModelOption[]; endpoint: string }> {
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
  if (!key && scope !== "local") throw new ProviderError("未填写 API Key，无法拉取模型列表", 400);
  const url = openAiEndpointUrl(provider, "models");
  const headers: Record<string, string> = { ...authHeaders(provider) };
  const budget = connectBudget(undefined, 25_000);
  try {
    const response = await fetch(url, { headers, redirect: "error", signal: budget.signal });
    if (!response.ok) throw await httpError(response, provider);
    const payload = safeJson(await response.text());
    const unique = dedupeModels(discoveredModelsFromPayload(payload));
    if (!unique.length) {
      throw new ProviderError("服务商返回了空模型列表：请确认 Base URL / API Key 是否正确，或手动添加模型 id", 400);
    }
    return { models: unique, endpoint: url };
  } catch (error) {
    if (budget.timedOut()) {
      throw new ProviderError("拉取模型列表超时（25 秒）：检查 Base URL 与本机网络/代理", 502, { code: "AI_TIMEOUT", childCode: "AI_CONNECT_TIMEOUT" });
    }
    if (error instanceof ProviderError || (error instanceof Error && error.name === "AbortError")) throw error;
    const network = networkProviderError(error, provider);
    if (network) throw network;
    const raw = redactProviderErrorText(error instanceof Error ? error.message : "拉取模型列表失败", provider);
    throw new ProviderError(raw, 502);
  } finally {
    budget.cleanup();
  }
}
