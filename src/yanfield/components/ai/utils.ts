"use client";

import { localizedAgentName } from "@/lib/ai/agent-display";
import { textToInsertHtml } from "@/lib/editor/bridge";
import {
  AGENTS,
  CUSTOM_AGENT,
  DEFAULT_CONTEXT_CONFIG,
  applyAgentOverride,
  type AgentDef,
  type AgentId,
  type AiAction,
  type AppSettings,
  type ChatMessage,
  type ContextConfig,
} from "@/lib/types";
import type { ContextPreview, ContextSection, MentionRef, PanelMode, UIMessage } from "./types";

/* ------------------------------ 智能体外观与解析 ------------------------------ */

export interface AgentTintStyle { ring: string; border: string; text: string; soft: string; avatar: string; }

const makeTint = (avatar: string, soft: string, text: string, border: string, ring: string): AgentTintStyle => ({
  avatar, soft, text, border, ring,
});

export const AGENT_TINT_CLASS: Record<AgentDef["tint"], AgentTintStyle> = {
  ink: makeTint("border-line border text-ink-2 bg-surface-2", "text-ink-2 bg-surface-2", "text-ink-2", "border-line-strong", "ring-ink-4/20"),
  gold: makeTint("border-gold/25 border text-gold bg-gold-soft", "text-gold bg-gold-soft", "text-gold", "border-gold/30", "ring-gold/20"),
  jade: makeTint("border-jade/25 border text-jade bg-jade-soft", "text-jade bg-jade-soft", "text-jade", "border-jade/30", "ring-jade/20"),
  accent: makeTint("border-accent/25 border text-accent bg-accent-soft", "text-accent bg-accent-soft", "text-accent", "border-accent/30", "ring-accent/20"),
};

export function agentInitial(profile: AgentDef): string {
  const label = localizedAgentName(profile).trim();
  if (!label) return "AI";
  const head = label.charAt(0);
  const code = label.charCodeAt(0);
  return code >= 97 && code <= 122 ? String.fromCharCode(code - 32) : head;
}

export function hasCustomAgent(preferences?: AppSettings | null): boolean {
  const { customAgent } = preferences ?? {};
  if (!customAgent) return false;
  const probes = [customAgent.name, customAgent.role, customAgent.greeting, customAgent.persona];
  return probes.some((probe) => typeof probe === "string" && probe.trim().length > 0);
}

function overlayCustom(custom: NonNullable<AppSettings["customAgent"]> | undefined, preferences?: AppSettings | null): AgentDef {
  const extra = preferences?.agentOverrides?.custom?.instructions;
  const instruction = typeof extra === "string" ? extra.trim() : "";
  const choose = (candidate: string | undefined, fallback: string) => (candidate && candidate.trim() ? candidate.trim() : fallback);
  const merged: AgentDef = {
    ...CUSTOM_AGENT,
    description: choose(custom?.persona, CUSTOM_AGENT.description),
    greeting: choose(custom?.greeting, CUSTOM_AGENT.greeting),
    role: choose(custom?.role, CUSTOM_AGENT.role),
    name: choose(custom?.name, CUSTOM_AGENT.name),
  };
  return instruction ? { ...merged, instructions: instruction } : merged;
}

export function resolveAgent(target: AgentId, preferences?: AppSettings | null): AgentDef {
  const saved = preferences?.agentOverrides;
  const known = target === "custom" ? undefined : AGENTS.find((entry) => entry.id === target);
  if (known) return applyAgentOverride(known, saved?.[known.id]);
  if (target === "custom" && hasCustomAgent(preferences)) return overlayCustom(preferences?.customAgent, preferences);
  const lead = AGENTS.find((entry) => entry.id === "supervisor");
  if (!lead) throw new Error("内置智能体缺少主编（supervisor）配置");
  return applyAgentOverride(lead, saved?.supervisor);
}

export function listAgents(preferences?: AppSettings | null): AgentDef[] {
  const saved = preferences?.agentOverrides;
  const roster = AGENTS.map((entry) => applyAgentOverride(entry, saved?.[entry.id]));
  if (!hasCustomAgent(preferences)) return roster;
  roster.push(resolveAgent("custom", preferences));
  return roster;
}

/* ------------------------------ 上下文开关与配置 ------------------------------ */

export function createContextConfig(preferences?: AppSettings | null): ContextConfig {
  const preset = preferences?.defaultContext;
  return preset ? { ...DEFAULT_CONTEXT_CONFIG, ...preset } : { ...DEFAULT_CONTEXT_CONFIG };
}

export interface ContextToggleSpec {
  hint?: string;
  set: (config: ContextConfig, enabled: boolean) => Partial<ContextConfig>;
  get: (config: ContextConfig) => boolean;
}

const SUMMARY_DEFAULT = 3;

function summaryLimit(state: ContextConfig): number {
  const current = state.includeChapterSummaries;
  return current > 0 ? current : SUMMARY_DEFAULT;
}

export const CHAPTER_SUMMARY_TOGGLE: ContextToggleSpec = {
  hint: "关闭后不再携带前情摘要；启用后可选择最近 1–10 章",
  set: (config, enabled) => ({ includeChapterSummaries: enabled ? summaryLimit(config) : 0 }),
  get: (config) => config.includeChapterSummaries > 0,
};

function flagSpec(field: keyof ContextConfig): ContextToggleSpec {
  return {
    set: (_previous, next) => ({ [field]: next }) as Partial<ContextConfig>,
    get: (state) => Boolean(state[field]),
  };
}

const CONTEXT_ALIAS_GROUPS: ReadonlyArray<{ field: keyof ContextConfig; words: readonly string[] }> = [
  { field: "includeNovelOutline", words: ["全书大纲", "总纲", "outline", "novel_outline", "novel-outline", "novelOutline"] },
  { field: "includeVolumeOutline", words: ["卷纲", "volume_outline", "volume-outline", "volumeOutline"] },
  { field: "includeChapterBlueprint", words: ["本章章纲", "章纲", "blueprint", "chapter-blueprint", "chapterBlueprint"] },
  { field: "includeSelection", words: ["选中内容", "选中文本", "selection"] },
  { field: "includeStyleGuide", words: ["文风指南", "文风", "style", "styleGuide"] },
  { field: "includeForeshadows", words: ["伏笔", "foreshadow", "foreshadows"] },
  { field: "includeWorld", words: ["世界观", "设定", "worldsettings", "worldSettings", "world"] },
  { field: "includeCharacters", words: ["角色表", "角色", "character", "characters"] },
  { field: "includeArchives", words: ["档案", "故事档案", "storyArchives", "archive", "archives"] },
];

function normalizeKey(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const stripped = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "");
  return stripped.length === 0 ? null : stripped;
}

function buildToggleRegistry(): Map<string, ContextToggleSpec> {
  const registry = new Map<string, ContextToggleSpec>();
  for (const group of CONTEXT_ALIAS_GROUPS) {
    const spec = flagSpec(group.field);
    for (const word of group.words) {
      const alias = normalizeKey(word);
      if (alias !== null) registry.set(alias, spec);
    }
  }
  return registry;
}

const TOGGLE_REGISTRY = buildToggleRegistry();

export function resolveContextToggle(inputKey: unknown, inputLabel?: unknown): ContextToggleSpec | null {
  const candidates: unknown[] = [inputKey, inputLabel];
  for (const raw of candidates) {
    const alias = normalizeKey(raw);
    if (!alias) continue;
    const spec = TOGGLE_REGISTRY.get(alias);
    if (spec) return spec;
  }
  return null;
}

/* ------------------------------ 上下文预览归一化 ------------------------------ */

const isFilledText = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const isFiniteNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const booleanOr = (value: unknown, fallback: boolean): boolean => (typeof value === "boolean" ? value : fallback);

function readSection(entry: unknown, position: number): ContextSection | null {
  if (entry === null || typeof entry !== "object") return null;
  const record = entry as Record<string, unknown>;
  const idSeed = record.id ?? record.key ?? record.label;
  const id = isFilledText(idSeed) ? idSeed.trim() : `section-${position + 1}`;
  const label = isFilledText(record.label) ? record.label.trim() : id;
  const tokens = isFiniteNumber(record.tokens) ? record.tokens : 0;
  const textSeed = typeof record.text === "string" ? record.text : record.content;
  const text = isFilledText(textSeed) ? textSeed : undefined;
  const included = booleanOr(record.included, true);
  const truncated = typeof record.truncated === "boolean" ? record.truncated : undefined;
  const priority = isFiniteNumber(record.priority) ? record.priority : undefined;
  const mode = isFilledText(record.mode) ? record.mode.trim() : (truncated ? "已截断" : undefined);
  return { mode, priority, truncated, text, included, tokens, label, id };
}

export function normalizeContextPreview(input: unknown): ContextPreview {
  const root = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const rows = Array.isArray(root.sections) ? root.sections : [];
  const sections: ContextSection[] = [];
  rows.forEach((entry, position) => {
    const parsed = readSection(entry, position);
    if (parsed !== null) sections.push(parsed);
  });
  let totalTokens = 0;
  for (const block of sections) totalTokens += block.tokens;
  if (isFiniteNumber(root.tokens)) totalTokens = root.tokens;
  else if (isFiniteNumber(root.totalTokens)) totalTokens = root.totalTokens;
  const rawBudget = root.budget;
  const budget = isFiniteNumber(rawBudget) && rawBudget >= 0 ? rawBudget : 0;
  const rawDropped = root.dropped;
  const dropped = Array.isArray(rawDropped)
    ? rawDropped.filter((entry): entry is string => typeof entry === "string")
    : undefined;
  const memory = root.memoryContext;
  const memoryContext = memory && typeof memory === "object" ? (memory as ContextPreview["memoryContext"]) : null;
  return { memoryContext, dropped, budget, totalTokens, sections };
}

/* ------------------------------ 请求拼装与消息转换 ------------------------------ */

const DRAFT_PREFIX = "【起草模式】请直接输出可用的正文内容，" + "不要输出解释、寒暄或写作建议。";

const REQUEST_MODES: Record<PanelMode, "chat" | "collaborate"> = {
  chat: "chat",
  draft: "chat",
  skill: "collaborate",
};

export function modeToRequestMode(mode: PanelMode): "chat" | "collaborate" {
  return REQUEST_MODES[mode] ?? "chat";
}

export function composeChatMessage(text: string, mode: PanelMode): string {
  return mode === "draft" ? `${DRAFT_PREFIX}\n\n${text}` : text;
}

export function toRequestMentions(refs: MentionRef[]): MentionRef[] {
  const normalized: MentionRef[] = [];
  refs.forEach((entry) => normalized.push({ label: entry.label, id: entry.id, type: entry.type }));
  return normalized;
}

const ACTION_ENTRIES: ReadonlyArray<readonly [AiAction["type"], string]> = [
  ["insert", "插入正文"],
  ["append", "追加到末尾"],
  ["replace-chapter", "替换整章"],
  ["replace-selection", "替换选中"],
  ["save-blueprint", "保存章纲"],
  ["save-entity", "保存设定"],
  ["save-outline", "保存大纲"],
  ["save-archive", "保存档案"],
  ["selection-reference", "引用正文"],
  ["agent-run", "任务与改动"],
];

export const ACTION_LABEL = Object.fromEntries(ACTION_ENTRIES) as Record<AiAction["type"], string>;

const BODY_ACTION_TYPES: ReadonlySet<AiAction["type"]> = new Set<AiAction["type"]>([
  "append", "replace-selection", "insert", "replace-chapter",
]);

export function isBodyAction(action: AiAction): boolean {
  return BODY_ACTION_TYPES.has(action.type);
}

const PAYLOAD_TEXT_KEYS: ReadonlyArray<string> = ["markdown", "body", "html", "content", "text", "after"];

export function extractActionText(action: AiAction): string {
  const source = action.payload;
  if (typeof source === "string") return source.trim();
  if (!source || typeof source !== "object") return "";
  const fields = source as Record<string, unknown>;
  for (const key of PAYLOAD_TEXT_KEYS) {
    const value = fields[key];
    if (typeof value !== "string") continue;
    const clean = value.trim();
    if (clean !== "") return clean;
  }
  return "";
}

export const actionToHtml = (text: string): string => textToInsertHtml(text);

export function toUiMessage(input: ChatMessage): UIMessage {
  const {
    createdAt, role, content, actions, status, provider, model, usage, error, id,
  } = input;
  return {
    content: content ?? "",
    status: status ?? "complete",
    actions: Array.isArray(actions) ? actions : [],
    provider: provider ?? "",
    model: model ?? "",
    usage: usage ?? null,
    error: error ?? "",
    createdAt: createdAt ?? new Date().toISOString(),
    role,
    id,
  };
}

const TOKEN_UNITS: ReadonlyArray<{ floor: number; show: (value: number) => string }> = [
  { floor: 1_000_000, show: (amount) => `${(amount / 1_000_000).toFixed(1)}M` },
  { floor: 10_000, show: (amount) => `${Math.round(amount / 1_000)}k` },
  { floor: 1_000, show: (amount) => `${(amount / 1_000).toFixed(1)}k` },
];

export const formatTokens = (value: number): string => {
  if (value <= 0 || !Number.isFinite(value)) return "0";
  const unit = TOKEN_UNITS.find((entry) => value >= entry.floor);
  return unit ? unit.show(value) : String(Math.round(value));
};

const MENTION_ENTRIES: ReadonlyArray<readonly [MentionRef["type"], string]> = [
  ["archive", "档案"],
  ["foreshadow", "伏笔"],
  ["location", "地点"],
  ["world", "世界观"],
  ["character", "角色"],
  ["chapter", "章节"],
];

export const MENTION_TYPE_LABEL = Object.fromEntries(MENTION_ENTRIES) as Record<MentionRef["type"], string>;

const MENTION_ORDER_SEED: MentionRef["type"][] = ["chapter", "character"];
export const MENTION_TYPE_ORDER: MentionRef["type"][] = MENTION_ORDER_SEED.concat(["location", "world", "foreshadow", "archive"]);

export function isAbortError(cause: unknown): boolean {
  if (!cause) return false;
  const label = (cause as { name?: unknown }).name;
  const isAbort = label === "AbortError";
  if (typeof DOMException !== "undefined" && cause instanceof DOMException) return isAbort;
  return typeof cause === "object" && isAbort;
}
