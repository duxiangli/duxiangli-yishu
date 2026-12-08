/**
 * Google Gemini API 协议适配器（/v1beta/models/<model>:streamGenerateContent?alt=sse）
 * - 强制通过 HTTP Header `x-goog-api-key` 传 Key，严禁把 API Key 拼在 URL query 中；
 * - 支持 systemInstruction（Zone A 居首）、assistant -> model 映射、part.thought 思考分轨与 cachedContentTokenCount。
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

function normalizeGeminiBase(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (/\/v1(?:beta)?$/i.test(trimmed)) return trimmed;
  return `${trimmed}/v1beta`;
}

function buildGeminiContents(
  messages: UnifiedCompletionRequest["messages"],
): Array<{ role: "user" | "model"; parts: Array<{ text: string }> }> {
  const out: Array<{ role: "user" | "model"; parts: Array<{ text: string }> }> = [];
  for (const m of messages) {
    if (m.role === "system") continue;
    const role: "user" | "model" = m.role === "assistant" ? "model" : "user";
    const prev = out[out.length - 1];
    if (prev && prev.role === role) {
      prev.parts.push({ text: m.content });
    } else {
      out.push({ role, parts: [{ text: m.content }] });
    }
  }
  if (out.length === 0) out.push({ role: "user", parts: [{ text: "请继续。" }] });
  return out;
}

export const geminiAdapter: ProviderAdapter = {
  protocol: "gemini",

  async *streamCompletion(
    creds: ResolvedProfileCredentials,
    request: UnifiedCompletionRequest,
  ): AsyncGenerator<UnifiedStreamEvent> {
    const base = normalizeGeminiBase(creds.profile.baseUrl);
    const modelPath = encodeURIComponent(creds.profile.model.replace(/^models\//, ""));
    // 严禁在 URL query 中拼接 key！仅放 ?alt=sse
    const endpoint = `${base}/models/${modelPath}:streamGenerateContent?alt=sse`;
    await assertSafeProviderUrl(endpoint, {
      protocol: creds.profile.protocol,
      allowLocalhost: creds.profile.allowLocalhost,
    });

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
    };
    if (creds.apiKey.trim()) headers["x-goog-api-key"] = creds.apiKey.trim();

    const sysParts: Array<{ text: string }> = [];
    if (request.systemStaticPrefix?.trim()) sysParts.push({ text: request.systemStaticPrefix });
    if (request.systemDynamicSuffix?.trim()) sysParts.push({ text: request.systemDynamicSuffix });
    for (const m of request.messages) {
      if (m.role === "system" && m.content.trim()) sysParts.push({ text: m.content });
    }

    const generationConfig: Record<string, unknown> = {
      maxOutputTokens: request.maxOutputTokens ?? creds.profile.maxOutputTokens,
    };
    const temp = request.temperature ?? creds.profile.temperature;
    if (typeof temp === "number" && Number.isFinite(temp)) generationConfig.temperature = temp;

    if (request.responseFormat?.type === "json_schema" && request.responseFormat.jsonSchema) {
      generationConfig.responseMimeType = "application/json";
      generationConfig.responseSchema = request.responseFormat.jsonSchema;
    } else if (request.responseFormat?.type === "json_object") {
      generationConfig.responseMimeType = "application/json";
    }

    const body: Record<string, unknown> = {
      contents: buildGeminiContents(request.messages),
      generationConfig,
    };
    if (sysParts.length > 0) {
      body.systemInstruction = { parts: sysParts };
    }

    if (request.tools?.length && request.toolChoice !== "none") {
      body.tools = [
        {
          functionDeclarations: request.tools.map((t) => ({
            name: t.name,
            description: t.description,
            parameters: t.parameters,
          })),
        },
      ];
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
        `Gemini 上游返回 ${res.status}: ${errText || res.statusText}`,
        res.status,
        { retryable: res.status >= 500 || res.status === 429 },
      );
    }

    const reader = res.body?.getReader();
    if (!reader) {
      yield { type: "done" };
      return;
    }
    const decoder = new TextDecoder();
    let buffer = "";
    let finishReason: string | undefined;

    try {
      while (true) {
        request.signal?.throwIfAborted();
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith("data:")) continue;
          const payload = trimmed.slice(5).trim();
          if (!payload || payload === "[DONE]") continue;
          let parsed: Record<string, unknown>;
          try {
            parsed = JSON.parse(payload) as Record<string, unknown>;
          } catch {
            continue;
          }
          const candidates = Array.isArray(parsed.candidates)
            ? (parsed.candidates as Array<Record<string, unknown>>)
            : [];
          for (const cand of candidates) {
            if (typeof cand.finishReason === "string") finishReason = cand.finishReason;
            const content = cand.content as Record<string, unknown> | undefined;
            const parts = Array.isArray(content?.parts) ? (content.parts as Array<Record<string, unknown>>) : [];
            for (const part of parts) {
              if (part.functionCall && typeof part.functionCall === "object") {
                const fc = part.functionCall as Record<string, unknown>;
                if (typeof fc.name === "string" && fc.name) {
                  yield {
                    type: "tool_call",
                    id: `gem_call_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
                    name: fc.name,
                    arguments:
                      fc.args && typeof fc.args === "object" && !Array.isArray(fc.args)
                        ? (fc.args as Record<string, unknown>)
                        : {},
                  };
                }
                continue;
              }
              if (typeof part.text !== "string" || !part.text) continue;
              if (part.thought === true) {
                yield { type: "reasoning_delta", text: part.text };
              } else {
                yield { type: "text_delta", text: part.text };
              }
            }
          }
          const usage = parsed.usageMetadata as Record<string, unknown> | undefined;
          if (usage && typeof usage === "object") {
            yield {
              type: "usage",
              inputTokens: typeof usage.promptTokenCount === "number" ? usage.promptTokenCount : undefined,
              outputTokens: typeof usage.candidatesTokenCount === "number" ? usage.candidatesTokenCount : undefined,
              cacheReadTokens:
                typeof usage.cachedContentTokenCount === "number" ? usage.cachedContentTokenCount : undefined,
              reasoningTokens:
                typeof usage.thoughtsTokenCount === "number" ? usage.thoughtsTokenCount : undefined,
            };
          }
        }
      }
    } finally {
      reader.releaseLock();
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
        protocol: "gemini",
        model: creds.profile.model,
        detectedCapabilities: { streaming: true, promptCaching: "implicit_prefix" },
      };
    } catch (error) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        protocol: "gemini",
        model: creds.profile.model,
        detectedCapabilities: {},
        error: formatProviderConnectionError(error, creds.apiKey, creds.profile.baseUrl),
      };
    }
  },

  async listModels(creds, signal): Promise<ProviderModelInfo[]> {
    const base = normalizeGeminiBase(creds.profile.baseUrl);
    const endpoint = `${base}/models`;
    await assertSafeProviderUrl(endpoint, {
      protocol: creds.profile.protocol,
      allowLocalhost: creds.profile.allowLocalhost,
    });
    const headers: Record<string, string> = { Accept: "application/json" };
    if (creds.apiKey.trim()) headers["x-goog-api-key"] = creds.apiKey.trim();
    const res = await fetch(endpoint, { method: "GET", headers, signal, redirect: "error" });
    if (!res.ok) {
      const errText = sanitizeProviderError(await res.text().catch(() => ""), creds.apiKey);
      throw new ProviderGatewayError(`UPSTREAM_HTTP_${res.status}`, `获取 Gemini 模型列表失败 (${res.status}): ${errText}`, res.status);
    }
    const json = (await res.json()) as {
      models?: Array<{ name?: string; displayName?: string; inputTokenLimit?: number }>;
    };
    const list = Array.isArray(json.models) ? json.models : [];
    return list
      .filter((m) => typeof m.name === "string" && m.name.trim().length > 0)
      .map((m) => {
        const id = String(m.name).replace(/^models\//, "");
        return {
          id,
          label: m.displayName || id,
          ...(typeof m.inputTokenLimit === "number" ? { contextWindow: m.inputTokenLimit } : {}),
        };
      });
  },
};
