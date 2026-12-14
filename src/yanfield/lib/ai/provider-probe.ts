/**
 * Runtime capability probe for OpenAI-compatible providers.
 *
 * Local servers vary a lot: some accept SSE but not native tool calls, some
 * only implement non-streaming chat completions. The probe asks the server
 * directly and never logs credentials or author content.
 */
import type { ModelOption, ModelRuntimeCapabilities, ProviderConfig } from "@/lib/types";
import { discoverModelCapabilities } from "./model-capabilities";
import { assertProviderTransport, openAiEndpointUrl, testProvider } from "./provider";
import { assertSafeProviderUrl, isRemoteHubMode } from "./providers/security";

export interface ProviderProbeResult {
  ok: boolean;
  latencyMs: number;
  streaming: boolean | null;
  tools: boolean | null;
  contextWindow?: number;
  message: string;
  capabilities?: ModelRuntimeCapabilities;
}

function headers(provider: ProviderConfig): Record<string, string> {
  return {
    "content-type": "application/json",
    ...(provider.apiKey?.trim() ? { authorization: `Bearer ${provider.apiKey.trim()}` } : {}),
  };
}

function chatUrl(provider: ProviderConfig): string {
  return openAiEndpointUrl(provider, "chat/completions");
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs = 15000): Promise<Response> {
  return fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(timeoutMs) });
}

function errorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  return /abort|timeout/i.test(raw) ? "能力探测超时（15 秒）" : raw.slice(0, 240)
}

async function probeStreaming(provider: ProviderConfig, model: string): Promise<boolean | null> {
  try {
    const response = await fetchWithTimeout(chatUrl(provider), {
      method: "POST",
      headers: headers(provider),
      body: JSON.stringify({ model, messages: [{ role: "user", content: "ping" }], stream: true, max_tokens: 8 }),
    })
    if (response.ok) {
      const type = response.headers.get("content-type") ?? ""
      if (type.includes("text/event-stream")) {
        // Consume a small prefix so a broken stream is not reported as supported.
        const reader = response.body?.getReader()
        if (reader) {
          const first = await reader.read()
          reader.cancel().catch(() => undefined)
          if (first.value && first.value.length > 0) return true
        }
        return null
      }
      return false
    }
    const detail = await response.clone().text()
    if (/stream.*(?:not|unsupported|support)|unsupported.*stream/i.test(detail)) return false
    return null
  } catch {
    return null
  }
}

async function probeTools(provider: ProviderConfig, model: string): Promise<boolean | null> {
  const tool = {
    type: "function",
    function: {
      name: "ping",
      description: "Return pong. Used only to test native tool calling.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
  }
  for (const choice of ["required", "auto"] as const) {
    try {
      const response = await fetchWithTimeout(chatUrl(provider), {
        method: "POST",
        headers: headers(provider),
        body: JSON.stringify({
          model,
          messages: [{ role: "user", content: "Call the ping tool." }],
          tools: [tool],
          tool_choice: choice,
          stream: false,
          max_tokens: 64,
        }),
      })
      if (!response.ok) {
        const detail = await response.clone().text()
        if (choice === "required" && /tool_choice|required/i.test(detail)) continue
        if (/tool|function/i.test(detail) && /not|unsupported|support/i.test(detail)) return false
        return null
      }
      const json = await response.json() as { choices?: Array<{ message?: { tool_calls?: Array<{ function?: { name?: string } }> }; finish_reason?: string }> }
      const calls = json.choices?.[0]?.message?.tool_calls
      return Boolean(calls?.some((call) => call.function?.name === "ping"))
    } catch {
      return null
    }
  }
  return null
}

async function discoverContext(provider: ProviderConfig, model: string): Promise<number | undefined> {
  const known = provider.models.find((item) => item.id === model)?.contextWindow
  if (known) return known
  try {
    const response = await fetchWithTimeout(openAiEndpointUrl(provider, "models"), { headers: headers(provider) })
    if (!response.ok) return undefined
    const json = await response.json() as { data?: Array<{ id?: string }> }
    const row = json.data?.find((item) => item.id === model)
    return row ? discoverModelCapabilities(row).contextWindow : undefined
  } catch {
    return undefined
  }
}

export async function probeProvider(provider: ProviderConfig, model: string): Promise<ProviderProbeResult> {
  const started = Date.now()
  if (provider.kind === "demo") {
    return {
      ok: true, latencyMs: 0, streaming: true, tools: false,
      message: "离线演示模式：可体验界面与流程，不能执行多步 AI 任务。",
      capabilities: { tools: false, streaming: true, checkedAt: new Date().toISOString() },
    }
  }
  if (provider.kind === "harness") {
    return {
      ok: true, latencyMs: 0, streaming: null, tools: null,
      message: "DSH 宿主路由：能力由宿主模型服务决定。",
    }
  }

  try {
    assertProviderTransport(provider)
    // 能力探测会直接 fetch chat/completions 与 /models：必须先过 DNS 解析级 SSRF 护栏
    await assertSafeProviderUrl(provider.baseUrl, { protocol: "openai_chat", allowLocalhost: !isRemoteHubMode() })
  } catch (error) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      streaming: null,
      tools: null,
      message: error instanceof Error ? error.message : String(error),
    }
  }

  const connection = await testProvider(provider, model)
  if (!connection.ok) {
    return { ok: false, latencyMs: connection.latencyMs, streaming: null, tools: null, message: connection.message }
  }
  const [streaming, tools, contextWindow] = await Promise.all([
    probeStreaming(provider, model),
    probeTools(provider, model),
    discoverContext(provider, model),
  ])
  const checkedAt = new Date().toISOString()
  const capabilities: ModelRuntimeCapabilities = { tools, streaming, checkedAt }
  const parts = [
    streaming === true ? "支持流式输出" : streaming === false ? "仅支持非流式输出" : "流式能力未知",
    tools === true ? "支持原生工具调用" : tools === false ? "不支持工具调用（将降级为单轮对话）" : "工具调用能力未知",
  ]
  return {
    ok: true,
    latencyMs: Date.now() - started,
    streaming,
    tools,
    contextWindow,
    capabilities,
    message: parts.join("；"),
  }
}

/** Merge probe results into a model list without discarding user-entered metadata. */
export function withProbedModel(models: ModelOption[], model: string, result: ProviderProbeResult): ModelOption[] {
  return models.map((item) => item.id === model ? {
    ...item,
    ...(result.contextWindow ? { contextWindow: result.contextWindow } : {}),
    ...(result.capabilities ? { capabilities: result.capabilities } : {}),
  } : item)
}
