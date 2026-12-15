import type { ModelOption, ModelThinkingCapability, ThinkingEffort } from "@/lib/types";
import { THINKING_EFFORTS } from "./thinking";

type UnknownRecord = Record<string, unknown>;

const asRecord = (value: unknown): UnknownRecord =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as UnknownRecord) : {};

const asPositiveInt = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;

const isEffort = (value: unknown): value is ThinkingEffort =>
  typeof value === "string" && (THINKING_EFFORTS as readonly string[]).includes(value);

function effortList(value: unknown): ThinkingEffort[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return [...new Set(value.filter(isEffort))];
}

function effortValue(value: unknown): ThinkingEffort | undefined {
  return isEffort(value) ? value : undefined;
}

function normalizeSupportedParameters(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((entry): entry is string => typeof entry === "string" && entry.length < 128).slice(0, 100);
}

function firstPositive(...candidates: unknown[]): number | undefined {
  for (const candidate of candidates) {
    const parsed = asPositiveInt(candidate);
    if (parsed !== undefined) return parsed;
  }
  return undefined;
}

function thinkingOf(row: UnknownRecord, supportedParameters: string[] | undefined): ModelThinkingCapability | undefined {
  const control = asRecord(row.effort);
  const reasoning = asRecord(row.reasoning);
  if (Array.isArray(control.supported_levels)) {
    // DeepSeek 官方 /models 返回 effort.supported_levels；思考模式可用 thinking.type 开关。
    return {
      supported: true,
      format: "deepseek",
      levels: effortList(control.supported_levels),
      defaultLevel: effortValue(control.default_level),
      canDisable: true,
    };
  }
  if (Array.isArray(reasoning.supported_efforts)) {
    const capability: ModelThinkingCapability = {
      supported: true,
      format: "deepseek",
      levels: effortList(reasoning.supported_efforts),
      defaultLevel: effortValue(reasoning.default_effort),
    };
    if (typeof reasoning.mandatory === "boolean") capability.canDisable = !reasoning.mandatory;
    return capability;
  }
  if (supportedParameters?.includes("reasoning")) return { supported: true };
  return undefined;
}

/**
 * Normalize documented DeepSeek / OpenAI-compatible discovery fields,
 * preserving the difference between "unknown" and "explicitly unsupported".
 */
export function discoverModelCapabilities(raw: unknown): Partial<ModelOption> {
  const row = asRecord(raw);
  const result: Partial<ModelOption> = {};
  const contextWindow = firstPositive(row.context_window, row.context_length, row.max_input_tokens);
  if (contextWindow !== undefined) result.contextWindow = contextWindow;
  const maxOutputTokens = firstPositive(row.max_output_tokens, row.max_tokens);
  if (maxOutputTokens !== undefined) result.maxOutputTokens = maxOutputTokens;
  const supportedParameters = normalizeSupportedParameters(row.supported_parameters);
  if (supportedParameters !== undefined) result.supportedParameters = supportedParameters;
  const thinking = thinkingOf(row, supportedParameters);
  if (thinking !== undefined) result.thinking = thinking;
  return result;
}
