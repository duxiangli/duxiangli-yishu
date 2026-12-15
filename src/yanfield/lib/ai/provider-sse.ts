import { providerEndpointScope } from "./endpoint-policy";
import { isAiTimeoutError, withStreamTimeouts } from "./async-timeouts";
import { ProviderError } from "./provider-error";
import { parseSseLine } from "./stream-protocol";
import { thinkingParameters, thinkingProfile } from "./thinking";
import {
  OUTPUT_LIMIT_MESSAGE,
  asRecord,
  assertProviderTransport,
  assertProviderUrlSafe,
  authHeaders,
  completeToolCalls,
  connectBudget,
  getPath,
  httpError,
  isReasoningModel,
  isTransientHttpStatus,
  isTransientSocketError,
  makeUsageChunk,
  networkProviderError,
  openAiEndpointUrl,
  pickString,
  protocolError,
  redactProviderErrorText,
  retryDelayMs,
  safeJson,
  sleepAbortable,
  streamError,
} from "./provider-core";
import type { AiMessage, CompletionRequest, ProviderChunk, ToolCallFragment } from "./provider-types";

/* ------------------------------ SSE 行读取 ------------------------------ */

async function* ssePayloads(response: Response): AsyncGenerator<string> {
  const body = response.body;
  if (!body) throw streamError("模型服务返回了空响应体", "AI_STREAM_TRUNCATED");
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let receivedData = false;
  const inspect = (rawLine: string): string | null => {
    const parsed = parseSseLine(rawLine);
    if (parsed.kind === "malformed") throw streamError("模型流式响应格式无效", "AI_STREAM_MALFORMED");
    if (parsed.kind === "data" && parsed.payload) {
      receivedData = true;
      return parsed.payload;
    }
    return null;
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let lineEnd = buffer.indexOf("\n");
      while (lineEnd >= 0) {
        const line = buffer.slice(0, lineEnd).replace(/\r$/, "");
        buffer = buffer.slice(lineEnd + 1);
        const payload = inspect(line);
        if (payload) yield payload;
        lineEnd = buffer.indexOf("\n");
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) {
      const payload = inspect(buffer);
      if (payload) yield payload;
    }
    if (!receivedData) throw streamError("模型流式响应没有有效数据", "AI_STREAM_MALFORMED");
  } finally {
    try {
      await reader.cancel();
    } catch {
      /* already closed */
    }
    reader.releaseLock();
  }
}

/* ------------------------------ 请求体与发送 ------------------------------ */

function serializeMessages(messages: AiMessage[]): Record<string, unknown>[] {
  return messages.map((message) => ({
    role: message.role,
    content: message.content,
    reasoning_content: message.reasoning_content,
    tool_call_id: message.toolCallId,
    tool_calls: message.toolCalls?.map((call) => ({
      id: call.id,
      type: "function",
      function: { name: call.name, arguments: call.input },
    })),
  }));
}

function buildChatPayload(
  request: CompletionRequest,
  reasoningModel: boolean,
  profile: ReturnType<typeof thinkingProfile>,
  thinking: Record<string, unknown>,
): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    model: request.model,
    messages: serializeMessages(request.messages),
    stream: true,
    stream_options: { include_usage: true },
  };
  if (request.disableThinking && !reasoningModel && profile.adapter === "deepseek" && !request.thinkingLevel) {
    payload.thinking = { type: "disabled" };
  }
  if (request.tools) {
    payload.tools = request.tools.map((tool) => ({ type: "function", function: tool }));
    payload.tool_choice = "auto";
    if (profile.adapter === "deepseek" && !request.thinkingLevel) payload.thinking = { type: "disabled" };
  } else if (request.outputFormat === "json") {
    payload.response_format = { type: "json_object" };
  }
  Object.assign(payload, thinking);
  if (!reasoningModel) {
    payload.temperature = request.temperature ?? 0.8;
    payload.max_tokens = request.maxTokens && request.maxTokens > 0 ? request.maxTokens : undefined;
  }
  return payload;
}

async function postChat(
  provider: CompletionRequest["provider"],
  body: Record<string, unknown>,
  signal: AbortSignal | undefined,
  timeoutMs: number,
): Promise<Response> {
  const budget = connectBudget(signal, timeoutMs);
  try {
    return await fetch(openAiEndpointUrl(provider, "chat/completions"), {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders(provider) },
      body: JSON.stringify(body),
      redirect: "error",
      signal: budget.signal,
    });
  } catch (error) {
    if (budget.timedOut()) {
      throw new ProviderError("连接模型服务超时，请检查网络或服务状态", 504, { code: "AI_TIMEOUT", childCode: "AI_CONNECT_TIMEOUT" });
    }
    if (signal?.aborted) throw error;
    const network = networkProviderError(error, provider);
    if (network) throw network;
    throw error;
  } finally {
    budget.cleanup();
  }
}

/* ------------------------------ OpenAI 兼容流 ------------------------------ */

function toolCallFragmentsFromNonStream(message: Record<string, unknown> | null): Map<number, ToolCallFragment> {
  const fragments = new Map<number, ToolCallFragment>();
  if (!Array.isArray(message?.tool_calls)) return fragments;
  message.tool_calls.forEach((raw, index) => {
    const entry = asRecord(raw);
    const fn = asRecord(entry?.function);
    if (!entry || !fn) return;
    fragments.set(index, {
      id: pickString(entry.id) || `call_${index}`,
      name: pickString(fn.name),
      arguments: pickString(fn.arguments),
    });
  });
  return fragments;
}

async function* nonStreamingChunks(response: Response, request: CompletionRequest, provider: CompletionRequest["provider"]): AsyncGenerator<ProviderChunk> {
  const json = safeJson(await response.text());
  const errorMessage = pickString(getPath(json, "error", "message"));
  if (errorMessage) throw new ProviderError(redactProviderErrorText(errorMessage, provider));
  const choice = asRecord(getPath(json, "choices", "0"));
  if (getPath(choice, "finish_reason") === "length" && request.purpose !== "connection-test") {
    throw new ProviderError(OUTPUT_LIMIT_MESSAGE);
  }
  const message = asRecord(choice?.message);
  const reasoningText = pickString(message?.reasoning_content) || pickString(message?.reasoning);
  if (reasoningText) yield { type: "reasoning", text: reasoningText };
  const text = pickString(message?.content);
  if (text) yield { type: "delta", text };
  if (request.tools) {
    const calls = toolCallFragmentsFromNonStream(message);
    if (calls.size) yield { type: "tool-calls", calls: completeToolCalls(calls) };
  }
  const usage = asRecord(getPath(json, "usage"));
  if (usage) yield makeUsageChunk(usage);
}

function mergeToolCallDelta(
  fragments: Map<number, ToolCallFragment>,
  entry: Record<string, unknown>,
  fn: Record<string, unknown>,
): void {
  const index = typeof entry.index === "number" ? entry.index : 0;
  const fragment = fragments.get(index) ?? { id: "", name: "", arguments: "" };
  fragment.id ||= pickString(entry.id);
  fragment.name += pickString(fn.name);
  fragment.arguments += pickString(fn.arguments);
  fragments.set(index, fragment);
}

export async function* streamOpenAiCompatible(request: CompletionRequest): AsyncGenerator<ProviderChunk> {
  const { provider, model, signal } = request;
  assertProviderTransport(provider);
  await assertProviderUrlSafe(provider);
  const connectTimeoutMs = providerEndpointScope(provider.baseUrl) === "local" ? 60_000 : 30_000;
  const reasoningModel = isReasoningModel(model);
  const thinking = thinkingParameters(provider, model, request.thinkingLevel);
  const profile = thinkingProfile(provider, model);
  const payload = buildChatPayload(request, reasoningModel, profile, thinking);

  let response: Response;
  const maxAttempts = request.purpose === "connection-test" ? 1 : 3;
  for (let attempt = 0; ; attempt += 1) {
    try {
      response = await postChat(provider, payload, signal, connectTimeoutMs);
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

  let nonStreaming = false;
  if (!response.ok) {
    const detail = await response.clone().text();
    if (/stream.*(?:not|unsupported|support)|unsupported.*stream/i.test(detail)) {
      const fallback: Record<string, unknown> = { ...payload, stream: false };
      delete fallback.stream_options;
      response = await postChat(provider, fallback, signal, connectTimeoutMs);
      nonStreaming = true;
    }
  }
  if (!response.ok) throw await httpError(response, provider);
  if (nonStreaming) {
    yield* nonStreamingChunks(response, request, provider);
    return;
  }

  const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
  if (!contentType.includes("text/event-stream")) {
    const rawText = await response.clone().text();
    const parsed = safeJson(rawText);
    const upstreamMessage =
      pickString(getPath(parsed, "error", "message")) ||
      pickString(getPath(parsed, "message")) ||
      pickString(getPath(parsed, "error"));
    if (upstreamMessage) {
      throw protocolError(redactProviderErrorText(upstreamMessage, provider).slice(0, 200), "AI_HTTP_200_JSON_ERROR");
    }
    if (contentType.includes("application/json") || /^\s*\{/.test(rawText)) {
      throw protocolError("模型服务返回了 JSON 而不是流式响应", "AI_HTTP_200_JSON_ERROR");
    }
  }

  let outputLimited = false;
  let sawDone = false;
  let sawFinish = false;
  let emitted = false;
  const functionCalls = new Map<number, ToolCallFragment>();
  try {
    for await (const eventData of withStreamTimeouts(ssePayloads(response), {
      connectTimeoutMs: 45_000,
      idleTimeoutMs: 45_000,
      signal,
      onTimeout: () => undefined,
    })) {
      if (eventData === "[DONE]") {
        sawDone = true;
        break;
      }
      const parsed = safeJson(eventData);
      if (!parsed) throw streamError("模型流式数据格式无效", "AI_STREAM_MALFORMED");
      const errorMessage = pickString(getPath(parsed, "error", "message"));
      if (errorMessage) throw new ProviderError(redactProviderErrorText(errorMessage, provider));

      const choice = getPath(parsed, "choices", "0");
      const finishReason = pickString(getPath(choice, "finish_reason"));
      if (finishReason) sawFinish = true;
      if (finishReason === "length") outputLimited = true;
      const delta = asRecord(getPath(choice, "delta"));
      if (delta) {
        const reasoning = pickString(delta.reasoning_content) || pickString(delta.reasoning);
        if (reasoning) {
          emitted = true;
          yield { type: "reasoning", text: reasoning };
        }
        const text = pickString(delta.content);
        if (text) {
          emitted = true;
          yield { type: "delta", text };
        }
        if (request.tools && Array.isArray(delta.tool_calls)) {
          if (delta.tool_calls.length) emitted = true;
          for (const rawCall of delta.tool_calls) {
            const entry = asRecord(rawCall);
            const fn = asRecord(entry?.function);
            if (!entry || !fn) continue;
            mergeToolCallDelta(functionCalls, entry, fn);
          }
        }
      }
      const usage = asRecord(getPath(parsed, "usage"));
      if (usage) yield makeUsageChunk(usage);
    }
  } catch (error) {
    if (isAiTimeoutError(error)) {
      throw new ProviderError(error.message, 504, { code: "AI_TIMEOUT", childCode: error.code });
    }
    throw error;
  }
  if (outputLimited && request.purpose !== "connection-test") throw new ProviderError(OUTPUT_LIMIT_MESSAGE);
  if (!sawDone && !sawFinish) throw streamError("模型流在完成前中断，请重试", "AI_STREAM_TRUNCATED");
  if (!request.allowEmpty && !emitted && !functionCalls.size) {
    throw streamError("模型返回了空内容，请重试", "AI_STREAM_EMPTY_RESPONSE");
  }
  if (functionCalls.size) yield { type: "tool-calls", calls: completeToolCalls(functionCalls) };
}
