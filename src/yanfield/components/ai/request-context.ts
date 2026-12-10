"use client";

import type { AgentId, AiAction, ContextConfig, MemeInjection } from "@/lib/types";
import type { AgentRequestContext, MentionRef, UIMessage } from "./types";

export const EMPTY_MENTIONS: MentionRef[] = [];

export const KNOWN_AGENT_IDS: AgentId[] = [
  "supervisor",
  "blueprint",
  "writer",
  "archivist",
  "critic",
  "setting",
  "consistency",
  "structure",
  "custom",
];

export interface DiffState {
  beforeHtml: string;
  afterHtml: string;
  action: AiAction;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function isContextConfig(value: unknown): value is ContextConfig {
  if (!isRecord(value)) return false;
  return typeof value.includeNovelOutline === "boolean"
    && typeof value.includeVolumeOutline === "boolean"
    && typeof value.includeChapterBlueprint === "boolean"
    && typeof value.includeChapterSummaries === "number"
    && (value.chapterSummaryMode === "summary" || value.chapterSummaryMode === "tail")
    && typeof value.includeArchives === "boolean"
    && typeof value.archiveDepth === "number"
    && typeof value.includeCharacters === "boolean"
    && (value.characterDetail === "brief" || value.characterDetail === "standard" || value.characterDetail === "full")
    && typeof value.includeWorld === "boolean"
    && typeof value.includeForeshadows === "boolean"
    && typeof value.includeStyleGuide === "boolean"
    && typeof value.includeSelection === "boolean"
    && typeof value.customInstruction === "string"
    && typeof value.contextBudget === "number"
    && typeof value.maxTokens === "number";
}

export function readMemeInjection(value: unknown): MemeInjection | undefined {
  if (!isRecord(value) || !Array.isArray(value.ids)) return undefined;
  const ids = value.ids.filter((id): id is string => typeof id === "string" && id.length > 0).slice(0, 20);
  if (!ids.length) return undefined;
  const intensity = value.intensity === "light" || value.intensity === "medium" || value.intensity === "heavy" ? value.intensity : undefined;
  const adaptation = value.adaptation === "auto" || value.adaptation === "direct" || value.adaptation === "adapted" ? value.adaptation : undefined;
  return {
    ids,
    intensity,
    adaptation,
    characterId: typeof value.characterId === "string" ? value.characterId : value.characterId === null ? null : undefined,
  };
}

export function readAgentRequestContext(message: UIMessage): AgentRequestContext | undefined {
  const action = message.actions.find((item) => item.type === "agent-run");
  if (!action || !isRecord(action.payload) || !isRecord(action.payload.requestContext)) return undefined;
  const value = action.payload.requestContext;
  if (
    typeof value.agentId !== "string"
    || !KNOWN_AGENT_IDS.includes(value.agentId as AgentId)
    || !(typeof value.chapterId === "string" || value.chapterId === null)
    || !isContextConfig(value.context)
    || !Array.isArray(value.mentions)
  ) return undefined;
  const mentions = value.mentions.filter((item): item is MentionRef => isRecord(item)
    && ["character", "world", "location", "chapter", "archive", "foreshadow"].includes(String(item.type))
    && typeof item.id === "string"
    && typeof item.label === "string");
  const snapshotValue = value.snapshot;
  let snapshot: AgentRequestContext["snapshot"];
  if (
    isRecord(snapshotValue)
    && ["world", "character", "location", "foreshadow"].includes(String(snapshotValue.kind))
    && (typeof snapshotValue.id === "string" || snapshotValue.id === null)
    && isRecord(snapshotValue.fields)
  ) {
    snapshot = {
      kind: snapshotValue.kind as NonNullable<AgentRequestContext["snapshot"]>["kind"],
      id: snapshotValue.id,
      fields: snapshotValue.fields,
    };
  }
  return {
    agentId: value.agentId as AgentId,
    chapterId: value.chapterId,
    context: value.context,
    mentions,
    selection: typeof value.selection === "string" ? value.selection : undefined,
    scenePackText: typeof value.scenePackText === "string" ? value.scenePackText : undefined,
    memes: readMemeInjection(value.memes),
    patchOnly: value.patchOnly === true ? true : undefined,
    skipReadTools: value.skipReadTools === true ? true : undefined,
    snapshot,
  };
}
