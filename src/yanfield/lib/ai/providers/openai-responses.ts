/**
 * OpenAI Responses API 协议适配器（/v1/responses）
 */
import { assertSafeProviderUrl, formatProviderConnectionError, ProviderGatewayError, sanitizeProviderError } from "./security";
import type {
  ProviderAdapter,
  ProviderModelInfo,
  ProviderTestResult,
  ResolvedProfileCredentials,
  UnifiedCompletionRequest,
  UnifiedStreamEvent,
} from "./types";

function normalizeResponsesBase(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (/\/responses$/i.test(trimmed)) return trimmed.replace(/\/responses$/i, "");
  if (/\/v\d+(?:alpha|beta)?$/i.test(trimmed)) return trimmed;
  return `${trimmed}/v1`;
}

async function* readNamedSse(
  response: Response,
  signal?: AbortSignal,
): AsyncGenerator<{ event: string; data: Record<string, unknown> }> {
  const body = response.body;
  if (!body) return;
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let currentEvent = "";
  try {
    while (true) {
      signal?.throwIfAborted();
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) {
          currentEvent = "";
          continue;
        }
        if (trimmed.startsWith("event:")) {
          currentEvent = trimmed.slice(6).trim();
          continue;
        }
        if (!trimmed.startsWith("data:")) continue;
        const payload = trimmed.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;
        try {
          const parsed = JSON.parse(payload) as Record<string, unknown>;
          const evName = currentEvent || (typeof parsed.type === "string" ? parsed.type : "");
          yield { event: evName, data: parsed };
        } catch {
          /* ignore non-json SSE data */
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}

export const openAiResponsesAdapter: ProviderAdapter = {
  protocol: "openai_responses",

  async *streamCompletion(
    creds: ResolvedProfileCredentials,
    request: UnifiedCompletionRequest,
  ): AsyncGenerator<UnifiedStreamEvent> {
    const base = normalizeResponsesBase(creds.profile.baseUrl);
    const endpoint = `${base}/responses`;
    await assertSafeProviderUrl(endpoint, {
      protocol: creds.profile.protocol,
      allowLocalhost: creds.profile.allowLocalhost,
    });

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
    };
    if (creds.apiKey.trim()) headers.Authorization = `Bearer ${creds.apiKey.trim()}`;

    const inputItems: Array<Record<string, unknown>> = [];
    if (request.systemDynamicSuffix?.trim()) {
      inputItems.push({ role: "developer", content: request.systemDynamicSuffix });
    }
    for (const m of request.messages) {
      if (m.role === "tool") {
        inputItems.push({
          type: "function_call_output",
          call_id: m.toolCallId || "call_0",
          output: m.content,
        });
      } else {
        inputItems.push({ role: m.role === "system" ? "developer" : m.role, content: m.content });
      }
    }

    const body: Record<string, unknown> = {
      model: creds.profile.model,
      input: inputItems,
      stream: true,
      max_output_tokens: request.maxOutputTokens ?? creds.profile.maxOutputTokens,
    };
    if (request.systemStaticPrefix?.trim()) {
      body.instructions = request.systemStaticPrefix;
    }

    const effort = request.reasoningEffort ?? creds.profile.reasoningEffort;
    if (effort && effort !== "off" && creds.profile.capabilities.reasoning) {
      body.reasoning = { effort };
    } else {
      const temp = request.temperature ?? creds.profile.temperature;
      if (typeof temp === "number" && Number.isFinite(temp)) body.temperature = temp;
    }

    if (request.responseFormat?.type === "json_schema" && request.responseFormat.jsonSchema) {
      body.text = {
        format: {
          type: "json_schema",
          name: request.responseFormat.schemaName || "structured_output",
          strict: true,
          schema: request.responseFormat.jsonSchema,
        },
      };
    } else if (request.responseFormat?.type === "json_object") {
      body.text = { format: { type: "json_object" } };
    }

    if (request.tools?.length && request.toolChoice !== "none") {
      body.tools = request.tools.map((t) => ({
        type: "function",
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      }));
      body.tool_choice =
        request.toolChoice && typeof request.toolChoice === "object"
          ? { type: "function", name: request.toolChoice.name }
          : (request.toolChoice ?? "auto");
    }

    const res = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: request.signal,
      redirect: "error",
    });

    if (!res.ok) {
      const errText = sanitizeProviderError(await res.text().catch(() => ""), creds.apiKey);
      throw new ProviderGatewayError(
        res.status === 400 ? "UPSTREAM_BAD_REQUEST" : `UPSTREAM_HTTP_${res.status}`,
        `OpenAI Responses 上游返回 ${res.status}: ${errText || res.statusText}`,
        res.status,
        { retryable: res.status >= 500 || res.status === 429 },
      );
    }

    let finishReason: string | undefined;
    for await (const { event, data } of readNamedSse(res, request.signal)) {
      if (event === "response.output_text.delta" && typeof data.delta === "string" && data.delta) {
        yield { type: "text_delta", text: data.delta };
      } else if (
        (event === "response.reasoning_summary_text.delta" || event === "response.reasoning_text.delta")
        && typeof data.delta === "string"
        && data.delta
      ) {
        yield { type: "reasoning_delta", text: data.delta };
      } else if (event === "response.output_item.done") {
        const item = data.item as Record<string, unknown> | undefined;
        if (item?.type === "function_call" && typeof item.name === "string") {
          let args: Record<string, unknown> = {};
          try {
            const obj = JSON.parse(typeof item.arguments === "string" ? item.arguments : "{}");
            if (obj && typeof obj === "object" && !Array.isArray(obj)) args = obj as Record<string, unknown>;
          } catch {
            /* ignore */
          }
          yield {
            type: "tool_call",
            id: typeof item.call_id === "string" ? item.call_id : `resp_call_${Date.now()}`,
            name: item.name,
            arguments: args,
          };
        }
      } else if (event === "response.completed") {
        const resp = (data.response ?? data) as Record<string, unknown>;
        finishReason = typeof resp.status === "string" ? resp.status : "completed";
        const usage = resp.usage as Record<string, unknown> | undefined;
        if (usage && typeof usage === "object") {
          const inDetails = usage.input_tokens_details as Record<string, unknown> | undefined;
          const outDetails = usage.output_tokens_details as Record<string, unknown> | undefined;
          yield {
            type: "usage",
            inputTokens: typeof usage.input_tokens === "number" ? usage.input_tokens : undefined,
            outputTokens: typeof usage.output_tokens === "number" ? usage.output_tokens : undefined,
            cacheReadTokens:
              typeof inDetails?.cached_tokens === "number" ? inDetails.cached_tokens : undefined,
            reasoningTokens:
              typeof outDetails?.reasoning_tokens === "number" ? outDetails.reasoning_tokens : undefined,
          };
        }
      }
    }

    yield { type: "done", finishReason };
  },

  async completeJson(creds, request) {
    let text = "";
    let reasoning = "";
    let usage: Extract<UnifiedStreamEvent, { type: "usage" }> | undefined;
    for await (const ev of this.streamCompletion(creds, request)) {
      if (ev.type === "text_delta") text += ev.text;
      else if (ev.type === "reasoning_delta") reasoning += ev.text;
      else if (ev.type === "usage") usage = ev;
    }
    return { text, reasoning, usage };
  },

  async testConnection(creds, signal): Promise<ProviderTestResult> {
    const started = Date.now();
    try {
      for await (const _ev of this.streamCompletion(creds, {
        messages: [{ role: "user", content: "Reply with OK" }],
        maxOutputTokens: 16,
        signal,
      })) {
        /* consume */
      }
      return {
        ok: true,
        latencyMs: Date.now() - started,
        protocol: "openai_responses",
        model: creds.profile.model,
        detectedCapabilities: { streaming: true },
      };
    } catch (error) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        protocol: "openai_responses",
        model: creds.profile.model,
        detectedCapabilities: {},
        error: formatProviderConnectionError(error, creds.apiKey, creds.profile.baseUrl),
      };
    }
  },

  async listModels(creds, signal): Promise<ProviderModelInfo[]> {
    const base = normalizeResponsesBase(creds.profile.baseUrl);
    const endpoint = `${base}/models`;
    await assertSafeProviderUrl(endpoint, {
      protocol: creds.profile.protocol,
      allowLocalhost: creds.profile.allowLocalhost,
    });
    const headers: Record<string, string> = { Accept: "application/json" };
    if (creds.apiKey.trim()) headers.Authorization = `Bearer ${creds.apiKey.trim()}`;
    const res = await fetch(endpoint, { method: "GET", headers, signal, redirect: "error" });
    if (!res.ok) {
      const errText = sanitizeProviderError(await res.text().catch(() => ""), creds.apiKey);
      throw new ProviderGatewayError(`UPSTREAM_HTTP_${res.status}`, `获取模型列表失败 (${res.status}): ${errText}`, res.status);
    }
    const json = (await res.json()) as { data?: Array<{ id?: string; context_length?: number }> };
    const list = Array.isArray(json.data) ? json.data : [];
    return list
      .filter((m) => typeof m.id === "string" && m.id.trim().length > 0)
      .map((m) => ({
        id: String(m.id).trim(),
        label: String(m.id).trim(),
        ...(typeof m.context_length === "number" ? { contextWindow: m.context_length } : {}),
      }));
  },
};
