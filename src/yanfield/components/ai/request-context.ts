"use client";

import { MAX_CONTEXT_BUDGET, MAX_OUTPUT_TOKENS, type AgentId, type AiAction, type ContextConfig, type MemeInjection } from "@/lib/types";
import type { AgentRequestContext, MentionRef, UIMessage } from "./types";

export const EMPTY_MENTIONS: MentionRef[] = [];

export const KNOWN_AGENT_IDS: AgentId[] = "supervisor blueprint writer archivist critic setting consistency structure custom".split(" ") as AgentId[];

export interface DiffState {
  beforeHtml: string;
  afterHtml: string;
  action: AiAction;
}

const MENTION_TYPES = new Set<string>(["chapter", "character", "location", "world", "foreshadow", "archive"]);
const SNAPSHOT_TYPES = new Set<string>(["character", "world", "location", "foreshadow"]);
const SUMMARY_MODES = new Set<unknown>(["summary", "tail"]);
const CHARACTER_DETAIL_MODES = new Set<unknown>(["brief", "standard", "full"]);
const MEME_INTENSITIES = new Set<unknown>(["light", "medium", "heavy"]);
const MEME_ADAPTATIONS = new Set<unknown>(["auto", "direct", "adapted"]);

const CONTEXT_BOOLEAN_FIELDS = [
  "includeNovelOutline",
  "includeVolumeOutline",
  "includeChapterBlueprint",
  "includeArchives",
  "includeCharacters",
  "includeWorld",
  "includeForeshadows",
  "includeStyleGuide",
  "includeSelection",
] as const;

const CONTEXT_NUMBER_FIELDS = [
  "includeChapterSummaries",
  "archiveDepth",
  "contextBudget",
  "maxTokens",
] as const;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isValidContextNumber(field: (typeof CONTEXT_NUMBER_FIELDS)[number], value: unknown): value is number {
  if (typeof value !== "number" || !Number.isFinite(value) || !Number.isInteger(value) || value < 0) return false;
  if (field === "contextBudget") return value <= MAX_CONTEXT_BUDGET;
  if (field === "maxTokens") return value <= MAX_OUTPUT_TOKENS;
  return true;
}

export function isContextConfig(value: unknown): value is ContextConfig {
  if (!isRecord(value)) return false;
  const flagsOk = CONTEXT_BOOLEAN_FIELDS.every((field) => typeof value[field] === "boolean");
  const numbersOk = CONTEXT_NUMBER_FIELDS.every((field) => isValidContextNumber(field, value[field]));
  return flagsOk
    && numbersOk
    && typeof value.customInstruction === "string"
    && SUMMARY_MODES.has(value.chapterSummaryMode)
    && CHARACTER_DETAIL_MODES.has(value.characterDetail);
}

export function readMemeInjection(value: unknown): MemeInjection | undefined {
  if (!isRecord(value) || !Array.isArray(value.ids)) return undefined;
  const ids = value.ids.filter((id): id is string => typeof id === "string" && id.length > 0);
  if (ids.length === 0) return undefined;
  const characterId = typeof value.characterId === "string"
    ? value.characterId
    : value.characterId === null
      ? null
      : undefined;
  return {
    ids: ids.slice(0, 20),
    intensity: MEME_INTENSITIES.has(value.intensity) ? value.intensity as MemeInjection["intensity"] : undefined,
    adaptation: MEME_ADAPTATIONS.has(value.adaptation) ? value.adaptation as MemeInjection["adaptation"] : undefined,
    characterId,
  };
}

function readMentionList(raw: unknown[]): MentionRef[] {
  return raw.filter((item): item is MentionRef => {
    if (!isRecord(item)) return false;
    return typeof item.id === "string"
      && typeof item.label === "string"
      && typeof item.type === "string"
      && MENTION_TYPES.has(item.type);
  });
}

function readSnapshot(raw: unknown): AgentRequestContext["snapshot"] {
  if (!isRecord(raw) || !isRecord(raw.fields)) return undefined;
  if (typeof raw.kind !== "string" || !SNAPSHOT_TYPES.has(raw.kind)) return undefined;
  if (typeof raw.id !== "string" && raw.id !== null) return undefined;
  return {
    kind: raw.kind as NonNullable<AgentRequestContext["snapshot"]>["kind"],
    id: raw.id,
    fields: raw.fields,
  };
}

export function readAgentRequestContext(message: UIMessage): AgentRequestContext | undefined {
  const runAction = message.actions.find((item) => item.type === "agent-run");
  const host = runAction && isRecord(runAction.payload) ? runAction.payload.requestContext : undefined;
  if (!isRecord(host)) return undefined;
  const agentId = typeof host.agentId === "string" ? host.agentId as AgentId : null;
  if (!agentId || !KNOWN_AGENT_IDS.includes(agentId)) return undefined;
  if (typeof host.chapterId !== "string" && host.chapterId !== null) return undefined;
  if (!Array.isArray(host.mentions) || !isContextConfig(host.context)) return undefined;
  return {
    chapterId: host.chapterId,
    agentId,
    context: host.context,
    mentions: readMentionList(host.mentions),
    selection: typeof host.selection === "string" ? host.selection : undefined,
    scenePackText: typeof host.scenePackText === "string" ? host.scenePackText : undefined,
    memes: readMemeInjection(host.memes),
    patchOnly: host.patchOnly === true ? true : undefined,
    skipReadTools: host.skipReadTools === true ? true : undefined,
    snapshot: readSnapshot(host.snapshot),
  };
}
