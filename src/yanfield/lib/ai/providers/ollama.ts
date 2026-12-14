/**
 * Ollama 本地推理协议适配器（/api/chat NDJSON 流 + /api/tags 本地模型发现）
 */
import { assertSafeProviderUrl, formatProviderConnectionError, ProviderGatewayError, sanitizeProviderError } from "./security";
import { createGatewayWatchdog, readWithWatchdog, releaseReaderSafely, gatewayTimeoutProviderError, nonStreamingTimeoutSignal } from "./gateway-timeouts";
import type {
  ProviderAdapter,
  ProviderModelInfo,
  ProviderTestResult,
  ResolvedProfileCredentials,
  UnifiedCompletionRequest,
  UnifiedStreamEvent,
} from "./types";

function normalizeOllamaBase(raw: string): string {
  const trimmed = (raw || "http://127.0.0.1:11434").trim().replace(/\/+$/, "");
  return trimmed.replace(/\/api\/chat$/i, "").replace(/\/api\/tags$/i, "");
}

export const ollamaAdapter: ProviderAdapter = {
  protocol: "ollama",

  async *streamCompletion(
    creds: ResolvedProfileCredentials,
    request: UnifiedCompletionRequest,
  ): AsyncGenerator<UnifiedStreamEvent> {
    const base = normalizeOllamaBase(creds.profile.baseUrl);
    const endpoint = `${base}/api/chat`;
    await assertSafeProviderUrl(endpoint, {
      protocol: "ollama",
      allowLocalhost: true,
    });

    const messages: Array<{ role: string; content: string }> = [];
    if (request.systemStaticPrefix?.trim()) {
      messages.push({ role: "system", content: request.systemStaticPrefix });
    }
    if (request.systemDynamicSuffix?.trim()) {
      messages.push({ role: "system", content: request.systemDynamicSuffix });
    }
    for (const m of request.messages) {
      messages.push({ role: m.role, content: m.content });
    }

    const options: Record<string, unknown> = {
      num_ctx: creds.profile.contextWindow,
      num_predict: request.maxOutputTokens ?? creds.profile.maxOutputTokens,
    };
    const temp = request.temperature ?? creds.profile.temperature;
    if (typeof temp === "number" && Number.isFinite(temp)) options.temperature = temp;

    const body: Record<string, unknown> = {
      model: creds.profile.model,
      messages,
      stream: true,
      options,
    };
    if (request.responseFormat?.type === "json_schema" && request.responseFormat.jsonSchema) {
      body.format = request.responseFormat.jsonSchema;
    } else if (request.responseFormat?.type === "json_object") {
      body.format = "json";
    }

    if (request.tools?.length && request.toolChoice !== "none") {
      body.tools = request.tools.map((t) => ({
        type: "function",
        function: {
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        },
      }));
    }

    // 总时限 + 建连/首帧 + 流式空闲；与调用方 AbortSignal 联动，防止上游挂住导致 run 永久 running。
    const watchdog = createGatewayWatchdog(request.signal, request.timeouts);
    let res: Response;
    try {
      res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: watchdog.signal,
        redirect: "error",
      });
    } catch (error) {
      watchdog.cleanup();
      if (watchdog.signal.aborted) throw watchdog.signal.reason ?? error;
      throw error;
    }

    if (!res.ok) {
      const errText = sanitizeProviderError(await res.text().catch(() => ""), creds.apiKey);
      watchdog.cleanup();
      throw new ProviderGatewayError(
        res.status === 400 ? "UPSTREAM_BAD_REQUEST" : `UPSTREAM_HTTP_${res.status}`,
        `Ollama 返回 ${res.status}: ${errText || res.statusText}`,
        res.status,
        { retryable: res.status >= 500 },
      );
    }

    const reader = res.body?.getReader();
    if (!reader) {
      watchdog.cleanup();
      yield { type: "done" };
      return;
    }
    const decoder = new TextDecoder();
    let buffer = "";
    let finishReason: string | undefined;

    try {
      while (true) {
        const { value, done } = await readWithWatchdog(reader, watchdog);
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          let chunk: Record<string, unknown>;
          try {
            chunk = JSON.parse(trimmed) as Record<string, unknown>;
          } catch {
            continue;
          }
          const msg = chunk.message as Record<string, unknown> | undefined;
          if (msg) {
            if (typeof msg.thinking === "string" && msg.thinking) {
              yield { type: "reasoning_delta", text: msg.thinking };
            }
            if (typeof msg.content === "string" && msg.content) {
              yield { type: "text_delta", text: msg.content };
            }
            if (Array.isArray(msg.tool_calls)) {
              for (const rawTc of msg.tool_calls as Array<Record<string, unknown>>) {
                const fn = rawTc.function as Record<string, unknown> | undefined;
                if (typeof fn?.name === "string" && fn.name) {
                  yield {
                    type: "tool_call",
                    id: `ollama_call_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
                    name: fn.name,
                    arguments:
                      fn.arguments && typeof fn.arguments === "object" && !Array.isArray(fn.arguments)
                        ? (fn.arguments as Record<string, unknown>)
                        : {},
                  };
                }
              }
            }
          }
          if (chunk.done === true) {
            finishReason = typeof chunk.done_reason === "string" ? chunk.done_reason : "stop";
            yield {
              type: "usage",
              inputTokens: typeof chunk.prompt_eval_count === "number" ? chunk.prompt_eval_count : undefined,
              outputTokens: typeof chunk.eval_count === "number" ? chunk.eval_count : undefined,
            };
          }
        }
      }
      if (buffer.trim()) {
        try {
          const chunk = JSON.parse(buffer.trim()) as Record<string, unknown>;
          const msg = chunk.message as Record<string, unknown> | undefined;
          if (msg && typeof msg.thinking === "string" && msg.thinking) {
            yield { type: "reasoning_delta", text: msg.thinking };
          }
          if (msg && typeof msg.content === "string" && msg.content) {
            yield { type: "text_delta", text: msg.content };
          }
          if (chunk.done === true) {
            finishReason = typeof chunk.done_reason === "string" ? chunk.done_reason : "stop";
            yield {
              type: "usage",
              inputTokens: typeof chunk.prompt_eval_count === "number" ? chunk.prompt_eval_count : undefined,
              outputTokens: typeof chunk.eval_count === "number" ? chunk.eval_count : undefined,
            };
          }
        } catch {
          /* ignore trailing incomplete fragment */
        }
      }
    } finally {
      await releaseReaderSafely(reader);
      watchdog.cleanup();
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
      const models = await this.listModels!(creds, signal);
      return {
        ok: true,
        latencyMs: Date.now() - started,
        protocol: "ollama",
        model: creds.profile.model,
        detectedCapabilities: {
          streaming: true,
          structuredOutput: "json_schema",
        },
        ...(models.length === 0 ? { error: "本机 Ollama 已连通，但尚未拉取任何模型" } : {}),
      };
    } catch (error) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        protocol: "ollama",
        model: creds.profile.model,
        detectedCapabilities: {},
        error: formatProviderConnectionError(error, undefined, creds.profile.baseUrl),
      };
    }
  },

  async listModels(creds, signal): Promise<ProviderModelInfo[]> {
    const base = normalizeOllamaBase(creds.profile.baseUrl);
    const endpoint = `${base}/api/tags`;
    await assertSafeProviderUrl(endpoint, {
      protocol: "ollama",
      allowLocalhost: true,
    });
    // 非流式请求同样必须有超时：本机 Ollama 挂住会让「拉取本地模型」永远转圈。
    const fetchSignal = nonStreamingTimeoutSignal(signal);
    let res: Response;
    try {
      res = await fetch(endpoint, { method: "GET", cache: "no-store", signal: fetchSignal, redirect: "error" });
    } catch (error) {
      const timeout = gatewayTimeoutProviderError(fetchSignal, "获取 Ollama 本地模型超时");
      if (timeout) throw timeout;
      throw error;
    }
    if (!res.ok) {
      const errText = sanitizeProviderError(await res.text().catch(() => ""));
      throw new ProviderGatewayError(`UPSTREAM_HTTP_${res.status}`, `获取 Ollama 本地模型失败 (${res.status}): ${errText}`, res.status);
    }
    const json = (await res.json()) as { models?: Array<{ name?: string; model?: string }> };
    const list = Array.isArray(json.models) ? json.models : [];
    return list
      .map((m) => String(m.name || m.model || "").trim())
      .filter(Boolean)
      .map((id) => ({ id, label: id }));
  },
};
