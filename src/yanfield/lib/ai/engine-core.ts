import type { AiAction, AiActionType, AiFeature, AiUsage, ContextConfig, ProviderConfig } from "@/lib/types";
import type { CacheUsage } from "./cache-usage";
import { ApiError } from "@/lib/api-utils";
import { getAiProfilesState } from "@/lib/ai/providers/store";
import { resolveProfileForRole } from "@/lib/ai/providers/router";
import { getSettings, listProviders } from "@/lib/repo";
import { textToHtml } from "@/lib/ai/prompts";
import { ProviderError, streamCompletion, type AiMessage, type ProviderChunk } from "@/lib/ai/provider";
import { modelThinking, type ThinkingLevel } from "./thinking";
import { estimateTokens, uid } from "@/lib/ui/cn";

/* ------------------------------ 模型解析 ------------------------------ */

export interface ResolvedTarget {
  provider: ProviderConfig;
  model: string;
  role: "chat" | "prose";
  thinkingLevel?: ThinkingLevel;
}

type BridgeResult =
  | { target: ResolvedTarget }
  | { reason: "no-profile" }
  | { reason: "no-credentials"; profileName: string }
  | { reason: "unsupported-protocol"; profileName: string; protocol: string };

const BRIDGE_PROTOCOLS = new Set(["openai_chat", "openai_responses"]);

/**
 * 旧 Provider 列表为空时，桥接「设置 → 模型服务」的新档位体系（含按任务分流的 model 覆盖）。
 * 旧抽象只支持 OpenAI 兼容接口，因此仅桥接 openai_chat / openai_responses；
 * 其余情况返回明确原因，由调用方给出准确提示，不再一律误报「还没有可用的 AI 模型」。
 */
function bridgeFromProfiles(role: "chat" | "prose"): BridgeResult {
  const state = getAiProfilesState();
  const activeProfiles = state.profiles.filter((profile) => profile.enabled);
  if (activeProfiles.length === 0) return { reason: "no-profile" };
  const fallbackName = activeProfiles[0].name;

  let credentials: ReturnType<typeof resolveProfileForRole> = null;
  try {
    credentials = resolveProfileForRole("writing");
  } catch {
    return { reason: "no-credentials", profileName: fallbackName };
  }
  if (!credentials) return { reason: "no-credentials", profileName: fallbackName };

  const profile = credentials.profile;
  if (!BRIDGE_PROTOCOLS.has(profile.protocol)) {
    return { reason: "unsupported-protocol", profileName: profile.name, protocol: profile.protocol };
  }
  const modelIds = [...new Set([profile.model, ...(profile.models ?? [])].filter(Boolean))];
  if (modelIds.length === 0) return { reason: "no-credentials", profileName: profile.name };
  const stamp = new Date().toISOString();
  const provider: ProviderConfig = {
    id: profile.id,
    name: profile.name,
    kind: "deepseek",
    baseUrl: profile.baseUrl,
    apiKey: credentials.apiKey,
    models: modelIds.map((id) => ({
      id,
      label: id,
      contextWindow: profile.contextWindow,
      maxOutputTokens: profile.maxOutputTokens,
    })),
    enabled: true,
    createdAt: stamp,
    updatedAt: stamp,
  };
  return { target: { provider, model: profile.model, role } };
}

export function resolveTarget(role: "chat" | "prose"): ResolvedTarget {
  const settings = getSettings();
  const enabledProviders = listProviders().filter((provider) => provider.enabled);
  if (enabledProviders.length === 0) {
    const bridged = bridgeFromProfiles(role);
    if ("target" in bridged) return bridged.target;
    if (bridged.reason === "unsupported-protocol") {
      throw new ApiError(
        `模型档位「${bridged.profileName}」使用 ${bridged.protocol} 协议，旧版定点任务通道（大纲 / 续写 / 润色等）暂不支持该协议；请为这些任务改用 OpenAI 兼容接口的档位，或在写作助手中使用该档位。`,
        400,
      );
    }
    if (bridged.reason === "no-credentials") {
      throw new ApiError(
        `模型档位「${bridged.profileName}」已启用，但没有可用的 API Key（或当前无法解密已保存凭据）；请到「设置 → 模型服务」重新填入并保存。`,
        400,
      );
    }
    throw new ApiError("还没有可用的 AI 模型：请到「设置 → 模型服务」添加并启用模型档位，或启用离线演示模式。", 400);
  }
  // 对话和写作共用一个默认模型，存在 chat；prose 只是同一份拷贝。
  const preferred = settings.models.chat;
  let provider = preferred.providerId
    ? enabledProviders.find((item) => item.id === preferred.providerId)
    : undefined;
  if (!provider) provider = enabledProviders.find((item) => item.kind === "demo") ?? enabledProviders[0];
  if (!provider) throw new ApiError("Provider 配置异常，请在设置页检查。", 400);

  const candidateIds = provider.models.map((item) => item.id);
  let model = preferred.model && candidateIds.includes(preferred.model) ? preferred.model : "";
  if (!model) model = candidateIds[0] ?? (provider.kind === "demo" ? "yanfield-demo" : "");
  if (!model) throw new ApiError(`Provider「${provider.name}」还没有配置模型。`, 400);
  return { provider, model, role, thinkingLevel: modelThinking(settings, provider, model) };
}

export function mergeContextConfig(partial?: Partial<ContextConfig>): ContextConfig {
  const defaults = getSettings().defaultContext;
  return { ...defaults, ...(partial ?? {}) };
}

/* ------------------------------ 用量统计 ------------------------------ */

/** 服务商若在流末尾带回 usage，用它覆盖本地估算。同一条流里后来的数字覆盖先前的。 */
export type UsageBox = { prompt: number; completion: number; reportedCost?: AiUsage["reportedCost"] } & CacheUsage;

export function emptyUsageBox(): UsageBox {
  return { prompt: 0, completion: 0 };
}

export function absorbUsage(chunk: ProviderChunk, box: UsageBox): boolean {
  if (chunk.type !== "usage") return false;
  if (chunk.promptTokens > 0) box.prompt = chunk.promptTokens;
  if (chunk.completionTokens > 0) box.completion = chunk.completionTokens;
  if (chunk.cost) box.reportedCost = { ...chunk.cost, complete: true };
  box.cachedInputTokens = chunk.cachedInputTokens;
  box.cacheReportedInputTokens = chunk.cachedInputTokens === undefined ? undefined : chunk.promptTokens;
  return true;
}

export function settleUsage(
  estimatedPrompt: number,
  estimatedCompletion: number,
  reported: UsageBox,
  latencyMs: number,
): AiUsage {
  const promptTokens = reported.prompt > 0 ? reported.prompt : estimatedPrompt;
  const completionTokens = reported.completion > 0 ? reported.completion : estimatedCompletion;
  return {
    promptTokens,
    completionTokens,
    totalTokens: promptTokens + completionTokens,
    latencyMs,
    cachedInputTokens: reported.cachedInputTokens,
    cacheReportedInputTokens: reported.cacheReportedInputTokens,
    reportedCost: reported.reportedCost,
  };
}

export function contextTokens(messages: AiMessage[]): number {
  let total = 0;
  for (const message of messages) total += estimateMessageTokens(message);
  return total;
}

function estimateMessageTokens(message: AiMessage): number {
  return estimateTokens(message.content) + 4;
}


export async function collectCompletion(
  target: ResolvedTarget,
  messages: AiMessage[],
  signal: AbortSignal | undefined,
  maxTokens: number,
): Promise<{ text: string } & UsageBox> {
  const reported = emptyUsageBox();
  let text = "";
  for await (const chunk of streamCompletion({
    provider: target.provider,
    model: target.model,
    thinkingLevel: target.thinkingLevel,
    messages,
    temperature: 0.7,
    maxTokens,
    signal,
  })) {
    if (absorbUsage(chunk, reported)) continue;
    if (chunk.type === "delta") text += chunk.text;
  }
  return { text: text.trim(), ...reported };
}

/* ------------------------------ 动作与流事件 ------------------------------ */

export function makeAction(type: AiActionType, label: string, payload: unknown, applied = false): AiAction {
  return { id: uid("act"), type, label, payload, applied, appliedAt: applied ? new Date().toISOString() : undefined };
}

/** 文本类任务 → 可应用的正文动作 */
export function proseAction(feature: AiFeature, text: string, selection?: string): AiAction | null {
  const html = textToHtml(text);
  if (feature === "continue") {
    return makeAction("append", "在文末续写", { html, text });
  }
  if (feature === "expand" || feature === "polish" || feature === "rewrite" || feature === "deai") {
    const hasSelection = Boolean(selection?.trim());
    return makeAction(
      hasSelection ? "replace-selection" : "replace-chapter",
      hasSelection ? "替换选中片段" : "替换整章正文",
      { html, text, original: selection?.trim() ?? "" },
    );
  }
  return null;
}

export function handleChunk(chunk: ProviderChunk, onText: (text: string) => void): import("@/lib/types").AiStreamEvent | null {
  switch (chunk.type) {
    case "delta":
      onText(chunk.text);
      return { type: "delta", text: chunk.text };
    case "reasoning":
      return { type: "reasoning", text: chunk.text };
    case "usage":
    case "tool-calls":
    case "done":
      return null;
    default: {
      const exhaustive: never = chunk;
      return exhaustive;
    }
  }
}

export function errorMessage(error: unknown): string {
  if (error instanceof ProviderError) return error.message;
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) {
    if (error.name === "AbortError") return "已取消";
    return error.message;
  }
  return "未知错误";
}

export function errorCode(error: unknown): string {
  if (error instanceof ProviderError) return error.code ?? "provider";
  if (error instanceof ApiError) return "request";
  if (error instanceof Error && error.name === "AbortError") return "aborted";
  return "unknown";
}
