/**
 * Anthropic Messages API 协议适配器（/v1/messages）
 * - 原生 Zone A 缓存映射：仅对 systemStaticPrefix 附加 cache_control: { type: "ephemeral" }；
 * - 合并相邻同角色消息，确保满足 user/assistant 严格交替约束；
 * - 解析 content_block_delta (text_delta / thinking_delta) 与 cache_read/creation_input_tokens。
 */
import { assertSafeProviderUrl, formatProviderConnectionError, ProviderGatewayError, sanitizeProviderError } from "./security";
import { createGatewayWatchdog, readWithWatchdog, releaseReaderSafely, gatewayTimeoutProviderError, nonStreamingTimeoutSignal } from "./gateway-timeouts";
import type {
  ProviderAdapter,
  ProviderModelInfo,
  ProviderTestResult,
  ReasoningEffort,
  ResolvedProfileCredentials,
  UnifiedCompletionRequest,
  UnifiedStreamEvent,
} from "./types";

function normalizeAnthropicBase(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (/\/messages$/i.test(trimmed)) return trimmed.replace(/\/messages$/i, "");
  if (/\/v\d+$/i.test(trimmed)) return trimmed;
  return `${trimmed}/v1`;
}

function mergeAnthropicMessages(
  messages: UnifiedCompletionRequest["messages"],
): Array<{ role: "user" | "assistant"; content: string | Array<Record<string, unknown>> }> {
  const out: Array<{ role: "user" | "assistant"; content: Array<Record<string, unknown>> }> = [];
  for (const m of messages) {
    if (m.role === "system") continue;
    const role: "user" | "assistant" = m.role === "assistant" ? "assistant" : "user";
    const blocks: Array<Record<string, unknown>> = [];
    if (m.role === "tool") {
      blocks.push({
        type: "tool_result",
        tool_use_id: m.toolCallId || "toolu_0",
        content: m.content,
      });
    } else if (m.role === "assistant" && m.toolCalls?.length) {
      if (m.content.trim()) blocks.push({ type: "text", text: m.content });
      for (const c of m.toolCalls) {
        blocks.push({
          type: "tool_use",
          id: c.id,
          name: c.name,
          input: c.arguments ?? {},
        });
      }
    } else {
      blocks.push({ type: "text", text: m.content });
    }
    const prev = out[out.length - 1];
    if (prev && prev.role === role) {
      prev.content.push(...blocks);
    } else {
      out.push({ role, content: blocks });
    }
  }
  if (out.length === 0 || out[0].role !== "user") {
    out.unshift({ role: "user", content: [{ type: "text", text: "请继续。" }] });
  }
  return out.map((entry) =>
    entry.content.length === 1 && entry.content[0].type === "text"
      ? { role: entry.role, content: String(entry.content[0].text ?? "") }
      : entry,
  );
}

function thinkingBudgetForEffort(effort: ReasoningEffort, maxTokens: number): number {
  const raw = effort === "low" ? 2048 : effort === "high" ? 8192 : 4096;
  return Math.max(1024, Math.min(raw, Math.max(1024, maxTokens - 512)));
}

export const anthropicAdapter: ProviderAdapter = {
  protocol: "anthropic",

  async *streamCompletion(
    creds: ResolvedProfileCredentials,
    request: UnifiedCompletionRequest,
  ): AsyncGenerator<UnifiedStreamEvent> {
    const base = normalizeAnthropicBase(creds.profile.baseUrl);
    const endpoint = `${base}/messages`;
    await assertSafeProviderUrl(endpoint, {
      protocol: creds.profile.protocol,
      allowLocalhost: creds.profile.allowLocalhost,
    });

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
      "anthropic-version": "2023-06-01",
    };
    if (creds.apiKey.trim()) headers["x-api-key"] = creds.apiKey.trim();

    const systemBlocks: Array<Record<string, unknown>> = [];
    if (request.systemStaticPrefix?.trim()) {
      const staticBlock: Record<string, unknown> = {
        type: "text",
        text: request.systemStaticPrefix,
      };
      if (creds.profile.capabilities.promptCaching === "anthropic_ephemeral") {
        staticBlock.cache_control = { type: "ephemeral" };
      }
      systemBlocks.push(staticBlock);
    }
    // 动态后缀（Zone B/C/D）绝不附加 cache_control
    const extraSystem = [
      request.systemDynamicSuffix?.trim(),
      ...request.messages.filter((m) => m.role === "system").map((m) => m.content.trim()),
    ]
      .filter(Boolean)
      .join("\n\n");
    if (extraSystem) {
      systemBlocks.push({ type: "text", text: extraSystem });
    }

    const maxTokens = Math.max(16, request.maxOutputTokens ?? creds.profile.maxOutputTokens);
    const effort = request.reasoningEffort ?? creds.profile.reasoningEffort;
    const enableThinking = Boolean(
      effort && effort !== "off" && creds.profile.capabilities.reasoning && maxTokens >= 2048,
    );

    const body: Record<string, unknown> = {
      model: creds.profile.model,
      max_tokens: maxTokens,
      messages: mergeAnthropicMessages(request.messages),
      stream: true,
    };
    if (systemBlocks.length > 0) body.system = systemBlocks;

    if (enableThinking && effort) {
      body.thinking = {
        type: "enabled",
        budget_tokens: thinkingBudgetForEffort(effort, maxTokens),
      };
      // Anthropic 启用 thinking 时要求 temperature = 1（或不传非 1 值）
      body.temperature = 1;
    } else {
      const temp = request.temperature ?? creds.profile.temperature;
      if (typeof temp === "number" && Number.isFinite(temp)) body.temperature = temp;
    }

    if (request.tools?.length && request.toolChoice !== "none") {
      body.tools = request.tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.parameters,
      }));
      if (request.toolChoice && typeof request.toolChoice === "object") {
        body.tool_choice = { type: "tool", name: request.toolChoice.name };
      } else {
        body.tool_choice = { type: "auto" };
      }
    }

    // 总时限 + 建连/首帧 + 流式空闲；与调用方 AbortSignal 联动，防止上游挂住导致 run 永久 running。
    const watchdog = createGatewayWatchdog(request.signal, request.timeouts);
    let res: Response;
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
      throw error;
    }

    if (!res.ok) {
      const errText = sanitizeProviderError(await res.text().catch(() => ""), creds.apiKey);
      watchdog.cleanup();
      throw new ProviderGatewayError(
        res.status === 400 ? "UPSTREAM_BAD_REQUEST" : `UPSTREAM_HTTP_${res.status}`,
        `Anthropic 上游返回 ${res.status}: ${errText || res.statusText}`,
        res.status,
        { retryable: res.status >= 500 || res.status === 429 },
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
    let inputTokens: number | undefined;
    let outputTokens: number | undefined;
    let reasoningTokens: number | undefined;
    let cacheReadTokens: number | undefined;
    let cacheWriteTokens: number | undefined;
    let finishReason: string | undefined;
    const activeToolBlocks = new Map<number, { id: string; name: string; jsonBuf: string }>();

    try {
      while (true) {
        const { value, done } = await readWithWatchdog(reader, watchdog);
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
          const evType = typeof parsed.type === "string" ? parsed.type : "";
          if (evType === "message_start") {
            const msg = parsed.message as Record<string, unknown> | undefined;
            const u = msg?.usage as Record<string, unknown> | undefined;
            if (u) {
              if (typeof u.input_tokens === "number") inputTokens = u.input_tokens;
              if (typeof u.cache_read_input_tokens === "number") cacheReadTokens = u.cache_read_input_tokens;
              if (typeof u.cache_creation_input_tokens === "number") cacheWriteTokens = u.cache_creation_input_tokens;
            }
          } else if (evType === "content_block_start") {
            const idx = typeof parsed.index === "number" ? parsed.index : 0;
            const cb = parsed.content_block as Record<string, unknown> | undefined;
            if (cb?.type === "tool_use" && typeof cb.name === "string") {
              activeToolBlocks.set(idx, {
                id: typeof cb.id === "string" ? cb.id : `toolu_${idx}`,
                name: cb.name,
                jsonBuf: "",
              });
            }
          } else if (evType === "content_block_delta") {
            const idx = typeof parsed.index === "number" ? parsed.index : 0;
            const delta = parsed.delta as Record<string, unknown> | undefined;
            if (!delta) continue;
            if (delta.type === "text_delta" && typeof delta.text === "string" && delta.text) {
              yield { type: "text_delta", text: delta.text };
            } else if (delta.type === "thinking_delta" && typeof delta.thinking === "string" && delta.thinking) {
              yield { type: "reasoning_delta", text: delta.thinking };
            } else if (delta.type === "input_json_delta" && typeof delta.partial_json === "string") {
              const blk = activeToolBlocks.get(idx);
              if (blk) blk.jsonBuf += delta.partial_json;
            }
          } else if (evType === "content_block_stop") {
            const idx = typeof parsed.index === "number" ? parsed.index : 0;
            const blk = activeToolBlocks.get(idx);
            if (blk) {
              activeToolBlocks.delete(idx);
              let args: Record<string, unknown> = {};
              try {
                const obj = JSON.parse(blk.jsonBuf || "{}");
                if (obj && typeof obj === "object" && !Array.isArray(obj)) args = obj as Record<string, unknown>;
              } catch {
                /* ignore */
              }
              yield { type: "tool_call", id: blk.id, name: blk.name, arguments: args };
            }
          } else if (evType === "message_delta") {
            const delta = parsed.delta as Record<string, unknown> | undefined;
            if (typeof delta?.stop_reason === "string") finishReason = delta.stop_reason;
            const u = parsed.usage as Record<string, unknown> | undefined;
            if (u && typeof u.output_tokens === "number") outputTokens = u.output_tokens;
            if (u && typeof u.thinking_tokens === "number") reasoningTokens = u.thinking_tokens;
            else if (u && typeof u.reasoning_tokens === "number") reasoningTokens = u.reasoning_tokens;
          }
        }
      }
    } finally {
      await releaseReaderSafely(reader);
      watchdog.cleanup();
    }

    if (
      inputTokens !== undefined
      || outputTokens !== undefined
      || cacheReadTokens !== undefined
      || cacheWriteTokens !== undefined
    ) {
      yield {
        type: "usage",
        inputTokens,
        outputTokens,
        ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
        cacheReadTokens,
        cacheWriteTokens,
      };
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
        reasoningEffort: "off",
        signal,
      })) {
        /* consume */
      }
      return {
        ok: true,
        latencyMs: Date.now() - started,
        protocol: "anthropic",
        model: creds.profile.model,
        detectedCapabilities: {
          streaming: true,
          promptCaching: "anthropic_ephemeral",
        },
      };
    } catch (error) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        protocol: "anthropic",
        model: creds.profile.model,
        detectedCapabilities: {},
        error: formatProviderConnectionError(error, creds.apiKey, creds.profile.baseUrl),
      };
    }
  },

  async listModels(creds, signal): Promise<ProviderModelInfo[]> {
    const base = normalizeAnthropicBase(creds.profile.baseUrl);
    const endpoint = `${base}/models`;
    await assertSafeProviderUrl(endpoint, {
      protocol: creds.profile.protocol,
      allowLocalhost: creds.profile.allowLocalhost,
    });
    const headers: Record<string, string> = {
      Accept: "application/json",
      "anthropic-version": "2023-06-01",
    };
    if (creds.apiKey.trim()) headers["x-api-key"] = creds.apiKey.trim();
    // 非流式请求同样必须有超时：模型列表接口挂住会让「拉取最新模型」永远转圈。
    const fetchSignal = nonStreamingTimeoutSignal(signal);
    let res: Response;
    try {
      res = await fetch(endpoint, { method: "GET", cache: "no-store", headers, signal: fetchSignal, redirect: "error" });
    } catch (error) {
      const timeout = gatewayTimeoutProviderError(fetchSignal, "获取模型列表超时");
      if (timeout) throw timeout;
      throw error;
    }
    if (!res.ok) {
      const errText = sanitizeProviderError(await res.text().catch(() => ""), creds.apiKey);
      throw new ProviderGatewayError(`UPSTREAM_HTTP_${res.status}`, `获取模型列表失败 (${res.status}): ${errText}`, res.status);
    }
    const json = (await res.json()) as { data?: Array<{ id?: string; display_name?: string }> };
    const list = Array.isArray(json.data) ? json.data : [];
    return list
      .filter((m) => typeof m.id === "string" && m.id.trim().length > 0)
      .map((m) => ({
        id: String(m.id).trim(),
        label: m.display_name ? `${String(m.id).trim()} (${m.display_name})` : String(m.id).trim(),
      }));
  },
};
