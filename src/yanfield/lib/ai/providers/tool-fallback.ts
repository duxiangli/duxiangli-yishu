/**
 * A-2 非原生 Tool Calling 提示词降级通道（服务端专用，纳入 FORBIDDEN_BROWSER_FILES）：
 * - 当 ModelCapabilities.toolCalling === "prompt_fallback" 或上游返回 HTTP 400 不支持 tools 参数时，
 *   将工具清单追加到 systemDynamicSuffix（绝不改动 Zone A systemStaticPrefix），
 *   并透明解析模型输出中的 <tool_call>{"name":...,"arguments":...}</tool_call> 块为统一 tool_call 事件。
 */
import { randomUUID } from "node:crypto";
import { ProviderGatewayError } from "./security";
import type {
  ProviderAdapter,
  ResolvedProfileCredentials,
  ToolCallingMode,
  UnifiedCompletionRequest,
  UnifiedMessage,
  UnifiedStreamEvent,
  UnifiedToolCall,
  UnifiedToolDefinition,
} from "./types";

export function inferToolCallingMode(creds: ResolvedProfileCredentials): ToolCallingMode {
  if (creds.profile.capabilities.toolCalling) return creds.profile.capabilities.toolCalling;
  return "native";
}

export function buildPromptToolsInstruction(tools: UnifiedToolDefinition[]): string {
  const specs = tools.map((t) => ({
    name: t.name,
    description: t.description,
    parameters: t.parameters,
  }));
  return [
    "【工具调用协议（结构化标签模式）】",
    "如需查证或调用工具，请输出如下格式（可一次输出多个），不要附加多余解释：",
    '<tool_call>{"name":"工具名","arguments":{...}}</tool_call>',
    "若已掌握足够信息可直接回复作者，则不要输出 <tool_call> 标签。",
    `可用工具清单：${JSON.stringify(specs)}`,
  ].join("\n");
}

export function parsePromptToolCalls(rawText: string): {
  toolCalls: UnifiedToolCall[];
  cleanText: string;
} {
  const toolCalls: UnifiedToolCall[] = [];
  const cleanText = rawText
    .replace(/<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/gi, (_match, inner: string) => {
      try {
        const parsed = JSON.parse(inner.trim()) as {
          name?: unknown;
          arguments?: unknown;
        };
        if (typeof parsed.name === "string" && parsed.name.trim()) {
          const args =
            parsed.arguments && typeof parsed.arguments === "object" && !Array.isArray(parsed.arguments)
              ? (parsed.arguments as Record<string, unknown>)
              : {};
          toolCalls.push({
            id: `ptc_${randomUUID().replace(/-/g, "").slice(0, 12)}`,
            name: parsed.name.trim(),
            arguments: args,
          });
          return "";
        }
      } catch {
        /* malformed tool_call tag -> leave untouched or drop silently */
      }
      return "";
    })
    .trim();

  return { toolCalls, cleanText };
}

function flattenMessagesForPromptFallback(messages: UnifiedMessage[]): UnifiedMessage[] {
  return messages.map((m) => {
    if (m.role === "tool") {
      return {
        role: "user",
        content: `[工具结果 ${m.toolName ?? "tool"}]\n${m.content}`,
      };
    }
    if (m.role === "assistant" && m.toolCalls?.length) {
      const callsText = m.toolCalls
        .map((c) => `<tool_call>${JSON.stringify({ name: c.name, arguments: c.arguments })}</tool_call>`)
        .join("\n");
      return {
        role: "assistant",
        content: [m.content, callsText].filter(Boolean).join("\n"),
      };
    }
    return { role: m.role, content: m.content };
  });
}

async function* runPromptFallback(
  adapter: ProviderAdapter,
  creds: ResolvedProfileCredentials,
  request: UnifiedCompletionRequest,
): AsyncGenerator<UnifiedStreamEvent> {
  const tools = request.tools ?? [];
  const instruction = buildPromptToolsInstruction(tools);
  const dynamicSuffix = [request.systemDynamicSuffix, instruction].filter(Boolean).join("\n\n");
  const fallbackRequest: UnifiedCompletionRequest = {
    ...request,
    systemDynamicSuffix: dynamicSuffix,
    messages: flattenMessagesForPromptFallback(request.messages),
    tools: undefined,
    toolChoice: undefined,
  };

  let buffered = "";
  let doneEvent: UnifiedStreamEvent | null = null;

  for await (const ev of adapter.streamCompletion(creds, fallbackRequest)) {
    if (ev.type === "text_delta") {
      buffered += ev.text;
    } else if (ev.type === "reasoning_delta" || ev.type === "usage" || ev.type === "error") {
      yield ev;
    } else if (ev.type === "done") {
      doneEvent = ev;
    }
  }

  const { toolCalls, cleanText } = parsePromptToolCalls(buffered);
  if (cleanText) {
    yield { type: "text_delta", text: cleanText };
  }
  for (const call of toolCalls) {
    yield { type: "tool_call", id: call.id, name: call.name, arguments: call.arguments };
  }
  yield doneEvent ?? { type: "done", finishReason: toolCalls.length > 0 ? "tool_calls" : "stop" };
}

export async function* streamWithToolFallback(
  adapter: ProviderAdapter,
  creds: ResolvedProfileCredentials,
  request: UnifiedCompletionRequest,
): AsyncGenerator<UnifiedStreamEvent> {
  const hasTools = Boolean(request.tools && request.tools.length > 0 && request.toolChoice !== "none");
  if (!hasTools) {
    yield* adapter.streamCompletion(creds, {
      ...request,
      tools: undefined,
      toolChoice: undefined,
    });
    return;
  }

  const mode = inferToolCallingMode(creds);
  if (mode === "none") {
    yield* adapter.streamCompletion(creds, {
      ...request,
      tools: undefined,
      toolChoice: undefined,
    });
    return;
  }
  if (mode === "prompt_fallback") {
    yield* runPromptFallback(adapter, creds, request);
    return;
  }

  // Native mode with automatic HTTP 400 fallback to prompt_fallback
  let emittedAny = false;
  try {
    for await (const ev of adapter.streamCompletion(creds, request)) {
      emittedAny = true;
      yield ev;
    }
  } catch (err) {
    const isHttp400 =
      err instanceof ProviderGatewayError &&
      (err.status === 400 || err.code === "UPSTREAM_HTTP_400");
    if (!emittedAny && isHttp400) {
      yield* runPromptFallback(adapter, creds, request);
      return;
    }
    throw err;
  }
}
