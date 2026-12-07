/**
 * OpenAI Chat Completions 协议适配器（兼容 DeepSeek / OpenAI / Qwen / Kimi / GLM / OpenRouter / 自定义）
 */
import { assertSafeProviderUrl, ProviderGatewayError, sanitizeProviderError } from "./security";
import type {
  ProviderAdapter,
  ProviderModelInfo,
  ProviderTestResult,
  ResolvedProfileCredentials,
  UnifiedCompletionRequest,
  UnifiedStreamEvent,
} from "./types";

function normalizeOpenAiBase(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (/\/chat\/completions$/i.test(trimmed)) return trimmed.replace(/\/chat\/completions$/i, "");
  if (/\/v\d+(?:alpha|beta)?$/i.test(trimmed) || /\/compatible-mode\/v\d+$/i.test(trimmed) || /\/paas\/v\d+$/i.test(trimmed)) {
    return trimmed;
  }
  return `${trimmed}/v1`;
}

function buildMessages(req: UnifiedCompletionRequest): Array<{ role: string; content: string }> {
  const out: Array<{ role: string; content: string }> = [];
  if (req.systemStaticPrefix?.trim()) {
    out.push({ role: "system", content: req.systemStaticPrefix });
  }
  if (req.systemDynamicSuffix?.trim()) {
    out.push({ role: "system", content: req.systemDynamicSuffix });
  }
  for (const m of req.messages) {
    out.push({ role: m.role, content: m.content });
  }
  return out;
}

async function* readSseJson(
  response: Response,
  signal?: AbortSignal,
): AsyncGenerator<Record<string, unknown>> {
  const body = response.body;
  if (!body) return;
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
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
        if (!trimmed || trimmed.startsWith(":")) continue;
        if (!trimmed.startsWith("data:")) continue;
        const payload = trimmed.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;
        try {
          const parsed = JSON.parse(payload) as unknown;
          if (parsed && typeof parsed === "object") yield parsed as Record<string, unknown>;
        } catch {
          /* ignore partial or non-json keepalive */
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}

export const openAiChatAdapter: ProviderAdapter = {
  protocol: "openai_chat",

  async *streamCompletion(
    creds: ResolvedProfileCredentials,
    request: UnifiedCompletionRequest,
  ): AsyncGenerator<UnifiedStreamEvent> {
    const base = normalizeOpenAiBase(creds.profile.baseUrl);
    const endpoint = `${base}/chat/completions`;
    await assertSafeProviderUrl(endpoint, {
      protocol: creds.profile.protocol,
      allowLocalhost: creds.profile.allowLocalhost,
    });

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
    };
    if (creds.apiKey.trim()) headers.Authorization = `Bearer ${creds.apiKey.trim()}`;

    const body: Record<string, unknown> = {
      model: creds.profile.model,
      messages: buildMessages(request),
      stream: true,
      stream_options: { include_usage: true },
      max_tokens: request.maxOutputTokens ?? creds.profile.maxOutputTokens,
    };
    const temp = request.temperature ?? creds.profile.temperature;
    if (typeof temp === "number" && Number.isFinite(temp)) body.temperature = temp;

    const effort = request.reasoningEffort ?? creds.profile.reasoningEffort;
    if (effort && effort !== "off" && creds.profile.capabilities.reasoning) {
      body.reasoning_effort = effort;
    }

    if (request.responseFormat?.type === "json_schema" && request.responseFormat.jsonSchema) {
      body.response_format = {
        type: "json_schema",
        json_schema: {
          name: request.responseFormat.schemaName || "structured_output",
          strict: true,
          schema: request.responseFormat.jsonSchema,
        },
      };
    } else if (request.responseFormat?.type === "json_object") {
      body.response_format = { type: "json_object" };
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
        `OpenAI Chat 上游返回 ${res.status}: ${errText || res.statusText}`,
        res.status,
        { retryable: res.status >= 500 || res.status === 429 },
      );
    }

    let finishReason: string | undefined;
    for await (const chunk of readSseJson(res, request.signal)) {
      const choices = Array.isArray(chunk.choices) ? (chunk.choices as Array<Record<string, unknown>>) : [];
      for (const choice of choices) {
        if (typeof choice.finish_reason === "string" && choice.finish_reason) {
          finishReason = choice.finish_reason;
        }
        const delta = choice.delta as Record<string, unknown> | undefined;
        if (!delta) continue;
        const reasoning =
          typeof delta.reasoning_content === "string"
            ? delta.reasoning_content
            : typeof delta.reasoning === "string"
              ? delta.reasoning
              : "";
        if (reasoning) yield { type: "reasoning_delta", text: reasoning };
        if (typeof delta.content === "string" && delta.content) {
          yield { type: "text_delta", text: delta.content };
        }
      }

      const usage = chunk.usage as Record<string, unknown> | undefined;
      if (usage && typeof usage === "object") {
        const promptDetails = usage.prompt_tokens_details as Record<string, unknown> | undefined;
        const compDetails = usage.completion_tokens_details as Record<string, unknown> | undefined;
        const cached =
          typeof promptDetails?.cached_tokens === "number"
            ? promptDetails.cached_tokens
            : typeof usage.prompt_cache_hit_tokens === "number"
              ? usage.prompt_cache_hit_tokens
              : undefined;
        yield {
          type: "usage",
          inputTokens: typeof usage.prompt_tokens === "number" ? usage.prompt_tokens : undefined,
          outputTokens: typeof usage.completion_tokens === "number" ? usage.completion_tokens : undefined,
          cacheReadTokens: cached,
          reasoningTokens:
            typeof compDetails?.reasoning_tokens === "number" ? compDetails.reasoning_tokens : undefined,
        };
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
      let sawReasoning = false;
      let sawCache = false;
      for await (const ev of this.streamCompletion(creds, {
        messages: [{ role: "user", content: "Reply with OK" }],
        maxOutputTokens: 16,
        temperature: 0,
        signal,
      })) {
        if (ev.type === "reasoning_delta") sawReasoning = true;
        if (ev.type === "usage" && (ev.cacheReadTokens ?? 0) > 0) sawCache = true;
      }
      return {
        ok: true,
        latencyMs: Date.now() - started,
        protocol: "openai_chat",
        model: creds.profile.model,
        detectedCapabilities: {
          streaming: true,
          ...(sawReasoning ? { reasoning: true } : {}),
          ...(sawCache ? { promptCaching: "implicit_prefix" } : {}),
        },
      };
    } catch (error) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        protocol: "openai_chat",
        model: creds.profile.model,
        detectedCapabilities: {},
        error: sanitizeProviderError(error instanceof Error ? error.message : String(error), creds.apiKey),
      };
    }
  },

  async listModels(creds, signal): Promise<ProviderModelInfo[]> {
    const base = normalizeOpenAiBase(creds.profile.baseUrl);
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
