/**
 * A-2 写作 Agent 2.0 共享领域类型（前后端安全共享，零服务端依赖）
 */
import type { ModelTaskRole } from "@/lib/ai/providers/types";

export type AgentSkillId =
  | "scene_writer"
  | "continuity_auditor"
  | "character_polish"
  | "plot_architect"
  | "research_qa";

export type AgentToolPermission = "read" | "propose";

export interface AgentSkillSpec {
  id: AgentSkillId;
  label: string;
  shortLabel: string;
  description: string;
  role: ModelTaskRole;
  allowedTools: readonly string[];
  allowMcpByDefault: boolean;
  defaultEnableBeatPlan: boolean;
  defaultEnableCritic: boolean;
  readOnly: boolean;
  systemInstruction: string;
}

export interface BeatPlanItem {
  order: number;
  goal: string;
  participants: string[];
  conflict: string;
  epistemicGuardrails: string[];
}

export interface BeatPlanPayload {
  beats: BeatPlanItem[];
  openHooksToTouch: string[];
}

export interface TextPatchProposal {
  chapterId: string | null;
  anchorQuote: string;
  replacementText: string;
  reason: string;
  lockConflict: boolean;
  conflictingLocks?: Array<{ id: string; text: string }>;
}

export type CriticIssueType =
  | "epistemic_leak"
  | "state_contradiction"
  | "lock_conflict"
  | "ooc"
  | "pacing";

export interface CriticIssue {
  type: CriticIssueType;
  severity: "high" | "medium" | "low";
  quote?: string;
  reason: string;
  fixHint: string;
}

export interface CriticReport {
  passed: boolean;
  score: number;
  issues: CriticIssue[];
  usedModelReview?: boolean;
}

export interface AgentTraceItem {
  id: string;
  step: number;
  toolName: string;
  argsSummary: string;
  resultSummary?: string;
  durationMs?: number;
  ok?: boolean;
  status: "running" | "done" | "error";
}

export interface AgentV2ToolDescriptor {
  name: string;
  description: string;
  permission: AgentToolPermission;
  source: "builtin" | "mcp";
  serverId?: string;
  requiresConfirmation?: boolean;
}
