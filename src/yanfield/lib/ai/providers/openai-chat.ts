/**
 * OpenAI Chat Completions 协议适配器（兼容 DeepSeek / OpenAI / Qwen / Kimi / GLM / OpenRouter / 自定义）
 */
import { assertSafeProviderUrl, formatProviderConnectionError, ProviderGatewayError, sanitizeProviderError } from "./security";
import { createGatewayWatchdog, readWithWatchdog, releaseReaderSafely, gatewayTimeoutProviderError, nonStreamingTimeoutSignal, type GatewayWatchdog } from "./gateway-timeouts";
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
  // 用户常直接粘贴「模型列表」整条地址（如 .../compatible-mode/v1/models），不剥离会拼成 /models/v1/models
  if (/\/models$/i.test(trimmed)) return trimmed.replace(/\/models$/i, "");
  if (/\/v\d+(?:alpha|beta)?$/i.test(trimmed) || /\/compatible-mode\/v\d+$/i.test(trimmed) || /\/paas\/v\d+$/i.test(trimmed)) {
    return trimmed;
  }
  // 阿里云 MaaS / Token Plan 域名的正确前缀是 /compatible-mode/v1，裸域名直接补 /v1 会打到错误路径
  if (/^https?:\/\/[^/]*maas\.aliyuncs\.com$/i.test(trimmed)) {
    return `${trimmed}/compatible-mode/v1`;
  }
  return `${trimmed}/v1`;
}

function buildMessages(req: UnifiedCompletionRequest): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  if (req.systemStaticPrefix?.trim()) {
    out.push({ role: "system", content: req.systemStaticPrefix });
  }
  if (req.systemDynamicSuffix?.trim()) {
    out.push({ role: "system", content: req.systemDynamicSuffix });
  }
  for (const m of req.messages) {
    if (m.role === "tool") {
      out.push({
        role: "tool",
        tool_call_id: m.toolCallId || "call_0",
        content: m.content,
      });
    } else if (m.role === "assistant" && m.toolCalls?.length) {
      out.push({
        role: "assistant",
        content: m.content || null,
        tool_calls: m.toolCalls.map((c) => ({
          id: c.id,
          type: "function",
          function: {
            name: c.name,
            arguments: JSON.stringify(c.arguments ?? {}),
          },
        })),
      });
    } else {
      out.push({ role: m.role, content: m.content });
    }
  }
  return out;
}

async function* readSseJson(
  response: Response,
  watchdog: GatewayWatchdog,
): AsyncGenerator<Record<string, unknown>> {
  const body = response.body;
  if (!body) return;
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { value, done } = await readWithWatchdog(reader, watchdog);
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
    await releaseReaderSafely(reader);
  }
}

/** 上游是否在抱怨 reasoning_effort 取值不在允许枚举内。 */
export function isReasoningEffortEnumError(text: string): boolean {
  return /reasoning_effort/i.test(text) && /must be one of|is not one of|invalid.*value|unsupported/i.test(text);
}

/** 从上游报错里提取允许的枚举值，例如 `must be one of: 'low', 'high', 'max'`。 */
export function extractAllowedReasoningEfforts(text: string): string[] {
  const match = text.match(/must be one of\s*:?\s*((?:['"`][a-z0-9_.-]+['"`]\s*,?\s*)+)/i);
  if (!match) return [];
  const values = [...match[1].matchAll(/['"`]([a-z0-9_.-]+)['"`]/gi)].map((m) => m[1].toLowerCase());
  return [...new Set(values)];
}

/**
 * 把当前档位的 effort 映射到上游允许值：优先保守降级（向低找最近值），
 * 没有更低值时再向上找；allowed 为空或无法映射时返回 null（调用方省略该参数兜底）。
 */
export function mapReasoningEffort(current: string, allowed: readonly string[]): string | null {
  if (!allowed.length) return null;
  const normalized = current.toLowerCase();
  if (allowed.includes(normalized)) return normalized;
  const order = ["off", "minimal", "low", "medium", "high", "max"];
  const currentIndex = order.indexOf(normalized);
  if (currentIndex < 0) return allowed[0] ?? null;
  for (let index = currentIndex - 1; index >= 0; index -= 1) {
    if (allowed.includes(order[index])) return order[index];
  }
  for (let index = currentIndex + 1; index < order.length; index += 1) {
    if (allowed.includes(order[index])) return order[index];
  }
  return allowed[0] ?? null;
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

    const baseEffort = request.reasoningEffort ?? creds.profile.reasoningEffort;
    const effortCapable = Boolean(baseEffort && baseEffort !== "off" && creds.profile.capabilities.reasoning);
    // undefined = 用档位默认值；string = 覆盖为映射后的合法值；null = 省略该参数兜底
    let effortOverride: string | null | undefined = undefined;
    let res!: Response;
    let errText = "";
    // 总时限 + 建连/首帧 + 流式空闲；与调用方 AbortSignal 联动，防止上游挂住导致 run 永久 running。
    const watchdog = createGatewayWatchdog(request.signal, request.timeouts);

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const body: Record<string, unknown> = {
        model: creds.profile.model,
        messages: buildMessages(request),
        stream: true,
        stream_options: { include_usage: true },
        max_tokens: request.maxOutputTokens ?? creds.profile.maxOutputTokens,
      };
      const temp = request.temperature ?? creds.profile.temperature;
      if (typeof temp === "number" && Number.isFinite(temp)) body.temperature = temp;

      if (effortCapable) {
        const effort = effortOverride === undefined ? baseEffort : effortOverride;
        if (effort && effort !== "off") body.reasoning_effort = effort;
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

      if (request.tools?.length && request.toolChoice !== "none") {
        body.tools = request.tools.map((t) => ({
          type: "function",
          function: {
            name: t.name,
            description: t.description,
            parameters: t.parameters,
          },
        }));
        if (request.toolChoice && typeof request.toolChoice === "object") {
          body.tool_choice = { type: "function", function: { name: request.toolChoice.name } };
        } else {
          body.tool_choice = request.toolChoice ?? "auto";
        }
      }

      try {
        res = await fetch(endpoint, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
          signal: watchdog.signal,
          redirect: "error",
        });
      } catch (error) {
        watchdog.cleanup();
        if (watchdog.signal.aborted) throw watchdog.signal.reason ?? error;
        throw new ProviderGatewayError(
          "UPSTREAM_NETWORK_ERROR",
          formatProviderConnectionError(error, creds.apiKey, endpoint),
          502,
          { retryable: true },
        );
      }

      if (res.ok) break;

      errText = sanitizeProviderError(await res.text().catch(() => ""), creds.apiKey);
      const sentEffort = body.reasoning_effort;
      // 上游拒绝 reasoning_effort 枚举：先按报错里的允许值映射重发一次，仍被拒则省略该参数兜底
      if (res.status === 400 && typeof sentEffort === "string" && isReasoningEffortEnumError(errText)) {
        if (attempt === 0) {
          effortOverride = mapReasoningEffort(sentEffort, extractAllowedReasoningEfforts(errText));
          continue;
        }
        effortOverride = null;
        continue;
      }

      watchdog.cleanup();
      throw new ProviderGatewayError(
        res.status === 400 ? "UPSTREAM_BAD_REQUEST" : `UPSTREAM_HTTP_${res.status}`,
        `OpenAI Chat 上游返回 ${res.status}: ${errText || res.statusText}`,
        res.status,
        { retryable: res.status >= 500 || res.status === 429 },
      );
    }

    let finishReason: string | undefined;
    const toolAcc = new Map<number, { id: string; name: string; argsRaw: string }>();
    try {
      for await (const chunk of readSseJson(res, watchdog)) {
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
          if (Array.isArray(delta.tool_calls)) {
            for (const rawTc of delta.tool_calls as Array<Record<string, unknown>>) {
              const idx = typeof rawTc.index === "number" ? rawTc.index : 0;
              const cur = toolAcc.get(idx) ?? { id: `call_${idx}`, name: "", argsRaw: "" };
              if (typeof rawTc.id === "string" && rawTc.id) cur.id = rawTc.id;
              const fn = rawTc.function as Record<string, unknown> | undefined;
              if (fn) {
                if (typeof fn.name === "string" && fn.name) cur.name += fn.name;
                if (typeof fn.arguments === "string") cur.argsRaw += fn.arguments;
              }
              toolAcc.set(idx, cur);
            }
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
    } finally {
      watchdog.cleanup();
    }

    for (const tc of [...toolAcc.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1])) {
      if (!tc.name) continue;
      let parsedArgs: Record<string, unknown> = {};
      try {
        const obj = JSON.parse(tc.argsRaw || "{}");
        if (obj && typeof obj === "object" && !Array.isArray(obj)) parsedArgs = obj as Record<string, unknown>;
      } catch {
        /* fallback empty args */
      }
      yield { type: "tool_call", id: tc.id, name: tc.name, arguments: parsedArgs };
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
        error: formatProviderConnectionError(error, creds.apiKey, creds.profile.baseUrl),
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
    // 非流式请求同样必须有超时：模型列表接口挂住会让「拉取最新模型」永远转圈。
    const fetchSignal = nonStreamingTimeoutSignal(signal);
    let res: Response;
    try {
      // 实时无缓存：模型目录会随套餐/上游更新变化，任何中间层缓存都会让「拉取最新模型」失真。
      res = await fetch(endpoint, { method: "GET", headers, signal: fetchSignal, redirect: "error", cache: "no-store" });
    } catch (error) {
      const timeout = gatewayTimeoutProviderError(fetchSignal, "获取模型列表超时");
      if (timeout) throw timeout;
      throw new ProviderGatewayError(
        "UPSTREAM_NETWORK_ERROR",
        formatProviderConnectionError(error, creds.apiKey, endpoint),
        502,
        { retryable: true },
      );
    }
    if (!res.ok) {
      const errText = sanitizeProviderError(await res.text().catch(() => ""), creds.apiKey);
      throw new ProviderGatewayError(`UPSTREAM_HTTP_${res.status}`, `获取模型列表失败 (${res.status}): ${errText}`, res.status);
    }
    type RawModel = { id?: string; context_length?: number; created?: number };
    type ModelsPage = { data?: RawModel[]; has_more?: boolean; last_id?: string | null };
    let page = (await res.json()) as ModelsPage;
    const collected: RawModel[] = Array.isArray(page.data) ? [...page.data] : [];
    const seenIds = new Set(collected.map((m) => (typeof m.id === "string" ? m.id.trim() : "")).filter(Boolean));
    // 有界分页跟随：阿里云 MaaS / Token Plan 的 /models 会带 has_more + last_id，
    // 只读第一页会漏掉更新/更多的模型。最多追 5 页，且以「没有新 id」为硬停止条件，避免无界循环。
    let cursor = page.last_id ?? null;
    for (let pageIndex = 0; pageIndex < 5 && page.has_more === true && cursor; pageIndex += 1) {
      const nextEndpoint = `${endpoint}${endpoint.includes("?") ? "&" : "?"}after=${encodeURIComponent(cursor)}`;
      const nextRes = await fetch(nextEndpoint, { method: "GET", cache: "no-store", headers, signal: fetchSignal, redirect: "error" });
      if (!nextRes.ok) break;
      page = (await nextRes.json()) as ModelsPage;
      const fresh = (Array.isArray(page.data) ? page.data : []).filter((m) => {
        const id = typeof m.id === "string" ? m.id.trim() : "";
        return Boolean(id) && !seenIds.has(id);
      });
      if (fresh.length === 0) break;
      for (const m of fresh) seenIds.add(String(m.id).trim());
      collected.push(...fresh);
      const nextCursor = page.last_id ?? null;
      if (!nextCursor || nextCursor === cursor) break;
      cursor = nextCursor;
    }
    const list = collected;
    // 只剔除无 id 的脏项，绝不做白名单/前缀过滤或条数截断：上游新增模型必须原样透传。
    return list
      .filter((m) => typeof m.id === "string" && m.id.trim().length > 0)
      .map((m) => ({
        id: String(m.id).trim(),
        label: String(m.id).trim(),
        ...(typeof m.context_length === "number" ? { contextWindow: m.context_length } : {}),
        ...(typeof m.created === "number" ? { created: m.created } : {}),
      }));
  },
};
