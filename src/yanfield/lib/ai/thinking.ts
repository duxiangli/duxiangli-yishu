import type { AppSettings, ModelOption, ModelThinkingCapability, ProviderConfig, ThinkingEffort } from "@/lib/types";
import { harnessRouteOf } from "./harness-bridge";

export const THINKING_EFFORTS = ["minimal", "low", "medium", "high", "xhigh", "max", "ultra"] as const;
export type ThinkingLevel = "default" | "off" | ThinkingEffort;

const LEVEL_LABELS: ReadonlyArray<readonly [ThinkingLevel, string]> = [
  ["default", "默认"],
  ["off", "关闭"],
  ["minimal", "极简"],
  ["low", "轻量"],
  ["medium", "标准"],
  ["high", "深入"],
  ["xhigh", "更深入"],
  ["max", "尽力"],
  ["ultra", "极致"],
];

export const THINKING_OPTIONS: { value: ThinkingLevel; label: string }[] = LEVEL_LABELS.map(([value, label]) => ({
  value,
  label,
}));

export const thinkingKey = (providerId: string, model: string) => `${providerId}:${model}`;

type ThinkingProvider = Pick<ProviderConfig, "kind"> & { baseUrl?: string; models?: ModelOption[] };

const DEEPSEEK_HOST = "api.deepseek.com";
const DEEPSEEK_ROUTES = new Set(["deepseek", "deepseek-account", "deepseek-official"]);
const FALLBACK_LEVELS: ThinkingEffort[] = ["low", "high", "max"];

function hostOf(provider: ThinkingProvider): string {
  try {
    return new URL(provider.baseUrl || "").hostname;
  } catch {
    return "";
  }
}

function usesDeepSeek(provider: ThinkingProvider): boolean {
  if (provider.kind === "deepseek") return true;
  if (hostOf(provider) === DEEPSEEK_HOST) return true;
  if (provider.kind !== "harness") return false;
  const route = harnessRouteOf(provider.baseUrl);
  return route !== null && DEEPSEEK_ROUTES.has(route);
}

/** Missing metadata stays unknown; DeepSeek providers fall back to its documented levels. */
export function thinkingProfile(provider: ThinkingProvider, model: string) {
  const declared = provider.models?.find((item) => item.id === model)?.thinking;
  const onDeepSeek = usesDeepSeek(provider);
  const capability: ModelThinkingCapability | undefined =
    declared ??
    (onDeepSeek
      ? { supported: true, levels: [...FALLBACK_LEVELS], canDisable: true, format: "deepseek" as const }
      : undefined);
  const adapter = capability?.supported && (onDeepSeek || capability.format === "deepseek") ? ("deepseek" as const) : undefined;
  const levels = Array.isArray(capability?.levels) ? capability.levels.filter((level) => THINKING_EFFORTS.includes(level)) : [];
  const allowed = new Set<ThinkingLevel>(["default"]);
  if (adapter && capability?.canDisable) allowed.add("off");
  if (adapter) {
    for (const level of levels) allowed.add(level);
  }
  const options = THINKING_OPTIONS.filter((option) => allowed.has(option.value));
  return { capability, adapter, options };
}

export function supportsThinking(provider: ThinkingProvider, model: string): boolean {
  return thinkingProfile(provider, model).options.length > 1;
}

export function modelThinking(
  settings: Pick<AppSettings, "modelThinking">,
  provider: ThinkingProvider & { id: string },
  model: string,
): ThinkingLevel | undefined {
  const profile = thinkingProfile(provider, model);
  if (!profile.adapter) return undefined;
  const stored = settings.modelThinking?.[thinkingKey(provider.id, model)];
  const usable = stored && profile.options.some((option) => option.value === stored);
  return usable ? stored : "default";
}

/** Only an explicit supported setting emits parameters; default never forces an API default. */
export function thinkingParameters(provider: ThinkingProvider, model: string, level?: ThinkingLevel): Record<string, unknown> {
  const { adapter, options } = thinkingProfile(provider, model);
  const active = level !== undefined && level !== "default" && options.some((option) => option.value === level);
  if (!active || adapter !== "deepseek") return {};
  if (level === "off") return { thinking: { type: "disabled" } };
  return { thinking: { type: "enabled" }, reasoning_effort: level };
}
