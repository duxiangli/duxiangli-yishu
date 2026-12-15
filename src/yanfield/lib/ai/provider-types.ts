import type { ThinkingLevel } from "./thinking";

export interface NativeToolCall {
  id: string;
  name: string;
  input: string;
}

export interface AiMessage {
  role: "system" | "user" | "assistant" | "tool";
  toolCalls?: NativeToolCall[];
  toolCallId?: string;
  toolError?: boolean;
  content: string;
  reasoning_content?: string;
}

export interface CompletionRequest {
  provider: import("@/lib/types").ProviderConfig;
  model: string;
  messages: AiMessage[];
  temperature?: number;
  maxTokens?: number;
  purpose?: "connection-test";
  /** Structured planner output only; prose generation must remain plain text. */
  outputFormat?: "json";
  /** Agent follow-up turns may legitimately end with no new text after tool calls. */
  allowEmpty?: boolean;
  disableThinking?: boolean;
  thinkingLevel?: ThinkingLevel;
  tools?: { name: string; description: string; parameters: Record<string, unknown> }[];
  signal?: AbortSignal;
}

export type ProviderChunk =
  | { type: "delta"; text: string }
  | { type: "reasoning"; text: string }
  | { type: "usage"; promptTokens: number; completionTokens: number; cachedInputTokens?: number; cost?: { amount: number; currency: "USD" | "CNY" } }
  | { type: "tool-calls"; calls: NativeToolCall[] }
  | { type: "done" };

export interface ToolCallFragment {
  id: string;
  name: string;
  arguments: string;
}
