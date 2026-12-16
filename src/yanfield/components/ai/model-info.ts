"use client";

import { DEFAULT_CONTEXT_CONFIG, type AppSettings, type ContextConfig, type ModelOption, type ProviderConfig } from "@/lib/types";
import { formatTokens } from "./utils";

/**
 * 模型与上下文预算相关的纯工具（不依赖 React，方便面板 / 任务条 / 抽屉共用）。
 * 预算语义与服务端 lib/ai/context.ts 一致：contextBudget（token），0 = 不限制。
 */

export const DEFAULT_CONTEXT_BUDGET: number = DEFAULT_CONTEXT_CONFIG.contextBudget;

export interface BudgetOption {
  label: string;
  value: number;
}

const BUDGET_PAIRS: ReadonlyArray<[number, string]> = [
  [0, "不限"],
  [96000, "96k"],
  [128000, "128k"],
  [256000, "256k"],
  [512000, "512k"],
];

/** 上下文预算分段：不限（0）/ 96k / 128k / 256k / 512k */
export const BUDGET_OPTIONS: BudgetOption[] = BUDGET_PAIRS.map(([value, label]) => ({ value, label }));

const LABEL_BY_BUDGET: ReadonlyMap<number, string> = new Map(BUDGET_PAIRS);

export function budgetLabel(raw: number | null | undefined): string {
  if (raw == null || raw <= 0) return "不限";
  const preset = LABEL_BY_BUDGET.get(raw);
  return preset ?? formatTokens(raw);
}

export function readConfiguredBudget(appSettings?: AppSettings | null): number | null {
  const raw = appSettings?.defaultContext?.contextBudget;
  if (typeof raw !== "number" || Number.isNaN(raw) || !Number.isFinite(raw) || raw < 0) return null;
  return Math.round(raw);
}

export function withContextBudget(base: ContextConfig, amount: number): ContextConfig {
  const rounded = Math.max(0, Math.round(amount));
  return { ...base, contextBudget: rounded };
}

export interface ModelTargetInfo {
  ready: boolean;
  model: string;
  modelLabel: string;
  providerId: string;
  providerName: string;
  providerKind: ProviderConfig["kind"];
  contextWindow: number | null;
  maxOutputTokens: number | null;
}

const roundPositive = (input: unknown): number | null => {
  if (typeof input !== "number" || !Number.isFinite(input) || input <= 0) return null;
  return Math.round(input);
};

function demoFallback(provider: ProviderConfig): ModelOption | undefined {
  if (provider.models.length > 0) return provider.models[0];
  if (provider.kind !== "demo") return undefined;
  return { id: "yanfield-demo", label: "离线演示模型" };
}

function buildTarget(provider: ProviderConfig, selected: ModelOption | undefined): ModelTargetInfo {
  const identity = { providerId: provider.id, providerName: provider.name, providerKind: provider.kind };
  if (selected === undefined) {
    return { ready: false, model: "", modelLabel: "", contextWindow: null, maxOutputTokens: null, ...identity };
  }
  return {
    ready: provider.available !== false,
    model: selected.id,
    modelLabel: selected.label ? selected.label : selected.id,
    contextWindow: roundPositive(selected.contextWindow),
    maxOutputTokens: roundPositive(selected.maxOutputTokens),
    ...identity,
  };
}

export function describeModelTarget(
  appSettings: AppSettings | null | undefined,
  providerRows: ProviderConfig[] | null | undefined,
  _role: "chat" | "prose" = "chat",
): ModelTargetInfo | null {
  if (!appSettings) return null;
  const chatChoice = appSettings.models.chat;
  const active = (providerRows ?? []).filter((entry) => entry.enabled);
  const named = chatChoice.providerId ? active.find((entry) => entry.id === chatChoice.providerId) : undefined;
  const demo = active.find((entry) => entry.kind === "demo");
  const chosenProvider = named ?? demo ?? active[0];
  if (!chosenProvider) return null;
  const matchedModel = chatChoice.model
    ? chosenProvider.models.find((entry) => entry.id === chatChoice.model)
    : undefined;
  return buildTarget(chosenProvider, matchedModel ?? demoFallback(chosenProvider));
}

export function recommendedContextBudget(
  contextWindow: number | null | undefined,
  maxOutputTokens: number | null | undefined,
): number | null {
  if (typeof contextWindow !== "number" || !Number.isFinite(contextWindow) || contextWindow <= 0) {
    return null;
  }
  const hasExplicitOutput = typeof maxOutputTokens === "number" && maxOutputTokens > 0;
  const reserve = hasExplicitOutput ? Math.min(maxOutputTokens, contextWindow) : Math.min(4096, Math.floor(contextWindow * 0.25));
  const usable = (contextWindow - reserve) * 0.4;
  return Math.max(1000, Math.floor(usable));
}

/** 顶部展示用的模型标识，如「DeepSeek / deepseek-chat」 */
export function formatModelTarget(info: ModelTargetInfo | null): string {
  if (!info || !info.providerName) return "";
  if (!info.model) return info.providerName;
  return `${info.providerName} / ${info.model}`;
}
