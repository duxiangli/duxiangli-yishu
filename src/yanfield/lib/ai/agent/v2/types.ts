/**
 * A-2 / A-3 写作 Agent 2.0 & 3.0 共享领域类型（前后端安全共享，零服务端依赖）
 */
import type { ModelTaskRole } from "@/lib/ai/providers/types";

export type AgentSkillId =
  | "chief_editor"
  | "scene_writer"
  | "continuity_auditor"
  | "character_polish"
  | "plot_architect"
  | "research_qa";

export type TextPatchOrigin = "logic_fix" | "rewrite" | "polish";

export type ChiefEditorPreset = "auto" | "full_refine" | "deep_audit" | "rewrite_polish";

export type ChiefEditorStageId =
  | "plan"
  | "audit"
  | "critic"
  | "logic_fix"
  | "rewrite"
  | "polish"
  | "memory_sync"
  | "self_verify";

export type ChiefEditorStageStatus = "pending" | "running" | "done" | "skipped" | "paused" | "failed";

export interface ChiefEditorStageUpdate {
  stage: ChiefEditorStageId;
  status: ChiefEditorStageStatus;
  role?: ModelTaskRole;
  modelLabel?: string;
  summary?: string;
  filteredFalsePositives?: number;
  retryCount?: number;
  rejectedPatches?: number;
}

export interface ChiefEditorPausedState {
  auditReport: string;
  verifiedProseDefects: string[];
  majorForks: string[];
  plannedStages: ChiefEditorStageId[];
  preset: ChiefEditorPreset;
}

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
  /** 可选：1-based 段落序号（对应正文中的 [P1] / [P2] 标注），用于精准定位 */
  paragraphIndex?: number;
  anchorQuote: string;
  replacementText: string;
  reason: string;
  /** 可选：全能主编多阶段编排的补丁来源标记（逻辑修复 / 改写 / 文风润色） */
  origin?: TextPatchOrigin;
  lockConflict: boolean;
  conflictingLocks?: Array<{ id: string; text: string }>;
}

export type MemoryPatchType =
  | "add_alias"
  | "add_hook"
  | "flag_secret_fact"
  | "note_correction";

export interface MemoryPatchProposal {
  id: string;
  patchType: MemoryPatchType;
  payload: Record<string, unknown>;
  reason: string;
}

export type BookPovRule = "unlimited" | "limited_third" | "first_person";

export interface BookAgentPlaybook {
  version: number;
  povRule: BookPovRule;
  activePovGuard: boolean;
  styleDos: string[];
  styleDonts: string[];
  forbiddenTerms: string[];
  pinnedDecisions: string[];
  updatedAt: string;
}

export type CriticIssueType =
  | "epistemic_leak"
  | "state_contradiction"
  | "lock_conflict"
  | "ooc"
  | "pacing"
  | "anachronism_term"
  | "pov_violation"
  | "information_source_gap"
  | "ooc_voice_drift"
  | "motivation_gap"
  | "pacing_redundancy";

export interface CriticIssue {
  type: CriticIssueType;
  severity: "high" | "medium" | "low";
  quote?: string;
  reason: string;
  fixHint: string;
}

export interface CriticReport {
  tier?: "rule_only" | "hybrid";
  passed: boolean;
  score: number;
  issues: CriticIssue[];
  usedModelReview?: boolean;
}

export interface BeatProgressState {
  beatIndex: number;
  totalBeats: number;
  status: "running" | "done" | "aborted";
  tier1IssuesCount: number;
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
  parallelGroupId?: string;
}

export interface AgentV2ToolDescriptor {
  name: string;
  description: string;
  permission: AgentToolPermission;
  source: "builtin" | "mcp";
  serverId?: string;
  requiresConfirmation?: boolean;
}
