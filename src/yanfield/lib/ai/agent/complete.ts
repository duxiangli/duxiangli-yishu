import { isOutputLimitError, streamCompletion, type AiMessage, type ProviderChunk } from "@/lib/ai/provider";
import type { resolveTarget } from "@/lib/ai/engine";
import { thinkingProfile } from "@/lib/ai/thinking";
import { withLanguageDirective } from "@/lib/ai/prompts";
import { estimateTokens } from "@/lib/ui/cn";
import type { ContextConfig } from "@/lib/types";
import type { AgentRequest, AgentRun } from "./types";
import type { agentTools } from "./tools";

const QUOTED_SPAN = /「[^」]*」|『[^』]*』|“[^”]*”|"[^"\n]*"|`[^`]*`/g;

export function messageTokens(message: AiMessage): number {
  const body = message.content + (message.reasoning_content ?? "");
  const toolCost =
    message.toolCalls?.reduce((total, call) => total + estimateTokens(call.name + call.input) + 8, 0) ?? 0;
  return estimateTokens(body) + 4 + toolCost;
}

function authorLanguageOf(message: string): "Chinese" | "English" | undefined {
  const bare = message.replace(QUOTED_SPAN, " ");
  const hanCount = bare.match(/\p{Script=Han}/gu)?.length ?? 0;
  const wordCount = bare.match(/[A-Za-z]{2,}/g)?.length ?? 0;
  if (hanCount >= 4 && hanCount >= wordCount) return "Chinese";
  if (wordCount >= 3 && wordCount > hanCount) return "English";
  return undefined;
}

function languageReminderFor(message: string): string {
  const language = authorLanguageOf(message);
  if (!language) return "";
  return `\nThe author's current instruction is in ${language}. Write all replies and new material in ${language}, unless the author explicitly asks for a different language. Preserve names and verbatim quotations.`;
}

function prepareMessages(messages: AiMessage[], locale: "zh" | "en", reminder: string): AiMessage[] {
  return messages.map((message) =>
    message.role === "system"
      ? { ...message, content: withLanguageDirective(message.content, locale) + reminder }
      : message,
  );
}

function tokenCostOf(chunk: ProviderChunk): number {
  if (chunk.type === "delta" || chunk.type === "reasoning") return estimateTokens(chunk.text);
  if (chunk.type === "tool-calls") return estimateTokens(JSON.stringify(chunk.calls));
  return 0;
}

interface UsageAccounting {
  calls: number;
  priced: number;
}

function applyUsage(
  run: AgentRun,
  input: AiMessage[],
  tools: typeof agentTools | undefined,
  toolTokens: number,
  usage: Extract<ProviderChunk, { type: "usage" }> | undefined,
  outputTokens: number,
  accounting: UsageAccounting,
): void {
  accounting.calls += 1;
  if (usage?.cost && (!run.usage.reportedCost || run.usage.reportedCost.currency === usage.cost.currency)) {
    accounting.priced += 1;
    const previousAmount = run.usage.reportedCost?.amount ?? 0;
    run.usage.reportedCost = { ...usage.cost, amount: previousAmount + usage.cost.amount, complete: false };
  }
  if (run.usage.reportedCost) run.usage.reportedCost.complete = accounting.priced === accounting.calls;
  run.usage.estimatedTokens = Boolean(run.usage.estimatedTokens || !usage);

  const estimatedPrompt = input.reduce((sum, message) => sum + messageTokens(message), 0) + (tools ? toolTokens : 0);
  run.usage.promptTokens += usage?.promptTokens ?? estimatedPrompt;
  run.usage.completionTokens += usage?.completionTokens ?? outputTokens;
  if (usage?.cachedInputTokens !== undefined) {
    run.usage.cachedInputTokens = (run.usage.cachedInputTokens ?? 0) + usage.cachedInputTokens;
    run.usage.cacheReportedInputTokens = (run.usage.cacheReportedInputTokens ?? 0) + usage.promptTokens;
  }
}

export function createCompletion(
  target: ReturnType<typeof resolveTarget>,
  config: ContextConfig,
  request: AgentRequest,
  run: AgentRun,
  checkpoint: () => void,
  availableTools: typeof agentTools,
  toolTokens: number,
  signal?: AbortSignal,
) {
  const accounting: UsageAccounting = { calls: 0, priced: 0 };
  const thinking = thinkingProfile(target.provider, target.model);
  const deepThinking = thinking.adapter === "deepseek" && target.thinkingLevel !== "off";
  const locale = request.locale ?? "zh";
  const reminder = languageReminderFor(request.message);
  const maxTokens = config.maxTokens || undefined;
  const canShorten = thinking.options.some((option) => option.value === "low");

  return async function* complete(
    messages: AiMessage[],
    options: { tools?: boolean; structured?: boolean; shortWrite?: boolean; temperature?: number } = {},
  ): AsyncGenerator<ProviderChunk> {
    const input = prepareMessages(messages, locale, reminder);
    const thinkingLevel = options.shortWrite && canShorten ? "low" : target.thinkingLevel;
    const tools = options.tools ? availableTools : undefined;
    let usage: Extract<ProviderChunk, { type: "usage" }> | undefined;
    let outputTokens = 0;
    try {
      const stream = streamCompletion({
        provider: target.provider,
        model: target.model,
        messages: input,
        maxTokens,
        signal,
        tools,
        temperature: options.temperature ?? 0.4,
        thinkingLevel,
        disableThinking: !deepThinking,
        outputFormat: options.structured && target.provider.kind === "deepseek" ? "json" : undefined,
        allowEmpty: true,
      });
      for await (const chunk of stream) {
        signal?.throwIfAborted();
        if (chunk.type === "usage") usage = chunk;
        outputTokens += tokenCostOf(chunk);
        if (chunk.type !== "reasoning" || deepThinking) yield chunk;
      }
      signal?.throwIfAborted();
    } catch (error) {
      if (isOutputLimitError(error) && maxTokens) outputTokens = maxTokens;
      throw error;
    } finally {
      applyUsage(run, input, tools, toolTokens, usage, outputTokens, accounting);
      checkpoint();
    }
  };
}

export type Complete = ReturnType<typeof createCompletion>;
