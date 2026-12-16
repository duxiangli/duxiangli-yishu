"use client";

import { textToInsertHtml } from "@/lib/editor/bridge";
import { localizedAgentName } from "@/lib/ai/agent-display";
import { AGENTS, CUSTOM_AGENT, DEFAULT_CONTEXT_CONFIG, applyAgentOverride, type AgentDef, type AgentId, type AiAction, type AppSettings, type ChatMessage, type ContextConfig } from "@/lib/types";
import type { ContextPreview, ContextSection, MentionRef, PanelMode, UIMessage } from "./types";

export interface AgentTintStyle { avatar: string; soft: string; text: string; border: string; ring: string; }

export const AGENT_TINT_CLASS: Record<AgentDef["tint"], AgentTintStyle> = {
  accent: { avatar: 'border-accent/25 border text-accent bg-accent-soft', soft: 'text-accent bg-accent-soft', text: "text-accent", border: "border-accent/30", ring: "ring-accent/20" },
  jade: { avatar: 'border-jade/25 border text-jade bg-jade-soft', soft: 'text-jade bg-jade-soft', text: "text-jade", border: "border-jade/30", ring: "ring-jade/20" },
  gold: { avatar: 'border-gold/25 border text-gold bg-gold-soft', soft: 'text-gold bg-gold-soft', text: "text-gold", border: "border-gold/30", ring: "ring-gold/20" },
  ink: { avatar: 'border-line border text-ink-2 bg-surface-2', soft: 'text-ink-2 bg-surface-2', text: "text-ink-2", border: "border-line-strong", ring: "ring-ink-4/20" },
};

export function agentInitial(agent: AgentDef): string {
  const label = localizedAgentName(agent).trim();
  if (!label) return "AI";
  const head = label.charAt(0);
  return /[a-z]/.test(head) ? head.toUpperCase() : head;
}

export function hasCustomAgent(settings?: AppSettings | null): boolean {
  const draft = settings?.customAgent;
  if (!draft) return false;
  return [draft.name, draft.role, draft.greeting, draft.persona].some((field) => Boolean(field?.trim()));
}

function overlayCustom(custom: NonNullable<AppSettings["customAgent"]> | undefined, settings?: AppSettings | null): AgentDef {
  const extra = settings?.agentOverrides?.custom?.instructions?.trim();
  const merged: AgentDef = {
    ...CUSTOM_AGENT,
    name: custom?.name?.trim() || CUSTOM_AGENT.name,
    role: custom?.role?.trim() || CUSTOM_AGENT.role,
    greeting: custom?.greeting?.trim() || CUSTOM_AGENT.greeting,
    description: custom?.persona?.trim() || CUSTOM_AGENT.description,
  };
  return extra ? { ...merged, instructions: extra } : merged;
}

export function resolveAgent(agentId: AgentId, settings?: AppSettings | null): AgentDef {
  const preset = AGENTS.find((agent) => agent.id === agentId);
  if (preset) return applyAgentOverride(preset, settings?.agentOverrides?.[preset.id]);
  if (agentId === "custom" && hasCustomAgent(settings)) return overlayCustom(settings?.customAgent, settings);
  const chief = AGENTS.find((agent) => agent.id === "supervisor");
  if (chief) return applyAgentOverride(chief, settings?.agentOverrides?.supervisor);
  throw new Error("AGENTS 配置缺失：至少需要保留主编（supervisor）");
}

export function listAgents(settings?: AppSettings | null): AgentDef[] {
  const builtinList = AGENTS.map((agent) => applyAgentOverride(agent, settings?.agentOverrides?.[agent.id]));
  return hasCustomAgent(settings) ? [...builtinList, resolveAgent("custom", settings)] : builtinList;
}

export function createContextConfig(settings?: AppSettings | null): ContextConfig {
  return { ...DEFAULT_CONTEXT_CONFIG, ...(settings?.defaultContext ?? {}) };
}

export interface ContextToggleSpec {
  get: (config: ContextConfig) => boolean;
  set: (config: ContextConfig, enabled: boolean) => Partial<ContextConfig>;
  hint?: string;
}

const SUMMARY_DEFAULT = 3;

export const CHAPTER_SUMMARY_TOGGLE: ContextToggleSpec = {
  get: (config) => config.includeChapterSummaries > 0,
  set: (config, enabled) => ({
    includeChapterSummaries: enabled ? (config.includeChapterSummaries > 0 ? config.includeChapterSummaries : SUMMARY_DEFAULT) : 0,
  }),
  hint: "关闭后不再携带前情摘要；启用后可选择最近 1–10 章",
};

function booleanSpec(key: keyof ContextConfig): ContextToggleSpec {
  return {
    get: (config) => Boolean(config[key]),
    set: (_config, enabled) => ({ [key]: enabled }) as Partial<ContextConfig>,
  };
}

const ALIASES_BY_KEY: ReadonlyArray<readonly [keyof ContextConfig, readonly string[]]> = [
  ["includeSelection", ["选中内容", "选中文本", "selection"]],
  ["includeStyleGuide", ["文风指南", "文风", "style", "styleGuide"]],
  ["includeForeshadows", ["伏笔", "foreshadow", "foreshadows"]],
  ["includeWorld", ["世界观", "设定", "worldsettings", "worldSettings", "world"]],
  ["includeCharacters", ["角色表", "角色", "character", "characters"]],
  ["includeArchives", ["档案", "故事档案", "storyArchives", "archive", "archives"]],
  ["includeChapterBlueprint", ["本章章纲", "章纲", "blueprint", "chapter-blueprint", "chapterBlueprint"]],
  ["includeVolumeOutline", ["卷纲", "volume_outline", "volume-outline", "volumeOutline"]],
  ["includeNovelOutline", ["全书大纲", "总纲", "outline", "novel_outline", "novel-outline", "novelOutline"]],
];

const normalizeKey = (raw: unknown): string | null => {
  if (typeof raw !== "string") return null;
  const cleaned = raw.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]/g, "");
  return cleaned.length > 0 ? cleaned : null;
};

const TOGGLE_BY_ALIAS: ReadonlyMap<string, ContextToggleSpec> = (() => {
  const registry = new Map<string, ContextToggleSpec>();
  for (const [field, aliases] of ALIASES_BY_KEY) {
    const spec = booleanSpec(field);
    for (const alias of aliases) {
      const key = normalizeKey(alias);
      if (key) registry.set(key, spec);
    }
  }
  return registry;
})();

export function resolveContextToggle(key: unknown, label?: unknown): ContextToggleSpec | null {
  const primary = normalizeKey(key);
  const direct = primary ? TOGGLE_BY_ALIAS.get(primary) : undefined;
  if (direct) return direct;
  const secondary = normalizeKey(label);
  return secondary ? TOGGLE_BY_ALIAS.get(secondary) ?? null : null;
}

const nonEmptyString = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;

const finiteNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

function collectArray<T>(input: unknown): T[] {
  if (!Array.isArray(input)) return [];
  return input as T[];
}

function countSectionTokens(list: ContextSection[]): number {
  let total = 0;
  for (const block of list) total += block.tokens;
  return total;
}

function textEntries(list: unknown[]): string[] {
  const kept: string[] = [];
  for (const candidate of list) {
    if (typeof candidate === "string") kept.push(candidate);
  }
  return kept;
}

function sectionFromRaw(input: unknown, position: number): ContextSection | null {
  if (!input || typeof input !== "object") return null;
  const row = input as Record<string, unknown>;
  const idCandidate = row.id ?? row.key ?? row.label;
  const id = nonEmptyString(idCandidate) ? idCandidate.trim() : `section-${position + 1}`;
  const label = nonEmptyString(row.label) ? row.label.trim() : id;
  const tokens = finiteNumber(row.tokens) ? row.tokens : 0;
  const rawText = typeof row.text === "string" ? row.text : row.content;
  const text = nonEmptyString(rawText) ? rawText : undefined;
  const included = typeof row.included === "boolean" ? row.included : true;
  const truncated = typeof row.truncated === "boolean" ? row.truncated : undefined;
  const priority = finiteNumber(row.priority) ? row.priority : undefined;
  const rawMode = row.mode;
  const mode = nonEmptyString(rawMode) ? rawMode.trim() : truncated ? "已截断" : undefined;
  return { id, label, tokens, included, text, truncated, priority, mode };
}

export function normalizeContextPreview(raw: unknown): ContextPreview {
  const root = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const rawSections = collectArray<unknown>(root.sections);
  const sections = rawSections
    .map((entry, position) => sectionFromRaw(entry, position))
    .filter((section): section is ContextSection => section !== null);
  const rawTotal = typeof root.tokens === "number" && Number.isFinite(root.tokens)
    ? root.tokens
    : typeof root.totalTokens === "number" && Number.isFinite(root.totalTokens)
      ? root.totalTokens
      : countSectionTokens(sections);
  const budget = typeof root.budget === "number" && Number.isFinite(root.budget) && root.budget >= 0 ? root.budget : 0;
  const dropped = Array.isArray(root.dropped) ? textEntries(root.dropped) : undefined;
  const memoryContext = root.memoryContext && typeof root.memoryContext === "object"
    ? (root.memoryContext as ContextPreview["memoryContext"])
    : null;
  return { sections, totalTokens: rawTotal, budget, dropped, memoryContext };
}

export function modeToRequestMode(mode: PanelMode): "chat" | "collaborate" {
  return mode === "skill" ? "collaborate" : "chat";
}

export function composeChatMessage(text: string, mode: PanelMode): string {
  if (mode !== "draft") return text;
  return `【起草模式】请直接输出可用的正文内容，不要输出解释、寒暄或写作建议。\n\n${text}`;
}

export function toRequestMentions(refs: MentionRef[]): MentionRef[] {
  const output: MentionRef[] = [];
  for (const { label, id, type } of refs) output.push({ type, id, label });
  return output;
}

export const ACTION_LABEL: Record<AiAction["type"], string> = {
  "save-blueprint": "保存章纲", "save-entity": "保存设定", "save-outline": "保存大纲", "save-archive": "保存档案",
  "replace-chapter": "替换整章", "replace-selection": "替换选中", append: "追加到末尾", insert: "插入正文",
  "selection-reference": "引用正文", "agent-run": "任务与改动",
};

const BODY_ACTION_TYPES: ReadonlySet<AiAction["type"]> = new Set(["insert", "append", "replace-selection", "replace-chapter"]);

export function isBodyAction(action: AiAction): boolean {
  return BODY_ACTION_TYPES.has(action.type);
}

const PAYLOAD_TEXT_KEYS = ["html", "content", "text", "markdown", "after", "body"] as const;

export function extractActionText(action: AiAction): string {
  const payload = action.payload;
  if (typeof payload === "string") return payload.trim();
  if (!payload || typeof payload !== "object") return "";
  const bag = payload as Record<string, unknown>;
  for (const field of PAYLOAD_TEXT_KEYS) {
    const text = bag[field];
    if (typeof text === "string" && text.trim().length > 0) return text.trim();
  }
  return "";
}

export function actionToHtml(text: string): string {
  return textToInsertHtml(text);
}

export function toUiMessage(message: ChatMessage): UIMessage {
  return {
    id: message.id,
    role: message.role,
    content: message.content ?? "",
    actions: Array.isArray(message.actions) ? message.actions : [],
    status: message.status ?? "complete",
    provider: message.provider ?? "",
    model: message.model ?? "",
    usage: message.usage ?? null,
    error: message.error ?? "",
    createdAt: message.createdAt ?? new Date().toISOString(),
  };
}

export function formatTokens(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0";
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 10_000) return `${Math.round(value / 1000)}k`;
  if (value >= 1000) return `${(value / 1000).toFixed(1)}k`;
  return String(Math.round(value));
}

export const MENTION_TYPE_LABEL: Record<MentionRef["type"], string> = {
  chapter: "章节", character: "角色", world: "世界观", location: "地点", foreshadow: "伏笔", archive: "档案",
};

export const MENTION_TYPE_ORDER: MentionRef["type"][] = ["chapter", "character", "location", "world", "foreshadow", "archive"];

export function isAbortError(error: unknown): boolean {
  if (!error) return false;
  if (typeof DOMException !== "undefined" && error instanceof DOMException) return error.name === "AbortError";
  return typeof error === "object" && (error as { name?: unknown }).name === "AbortError";
}
