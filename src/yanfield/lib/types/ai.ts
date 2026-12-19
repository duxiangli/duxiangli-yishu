/**
 * 智能体、AI 对话、模型供应商、提示词与沙盒/擂台领域类型。
 * 仅包含类型声明和 `import type`，可在浏览器与 Node 端共享。
 */
import type { ID, Identifiable, Timestamped } from "./novel";
import type { AuditReport } from "./workspace";

/* ------------------------------ 智能体 ------------------------------ */

/**
 * 智能体标识。内置仅保留 supervisor / writer / setting，
 * 其余历史 id 用于兼容旧会话，UI 会回落到主编。
 */
export type AgentId =
  | "supervisor"
  | "blueprint"
  | "writer"
  | "archivist"
  | "critic"
  | "setting"
  | "consistency"
  | "structure"
  | "custom";

export interface AgentDef {
  id: AgentId;
  englishName: string;
  name: string;
  role: string;
  skills: string[];
  tint: "accent" | "jade" | "gold" | "ink";
  modelRole: "chat" | "prose";
  description: string;
  greeting: string;
  quickActions: { label: string; prompt: string }[];
  /**
   * 来自设置分组的附加要求，不写入内置 AGENTS。
   * 装配系统提示词时附在角色设定末尾。
   */
  instructions?: string;
}

/**
 * 设置中的智能体人设覆盖。字段均为字符串，空白或未提供则沿用内置值。
 * 内置智能体写入 AppSettings.agentOverrides[agentId]；
 * 自定义智能体的展示字段仍在 customAgent，仅 instructions 存放在 agentOverrides.custom。
 */
export interface AgentPersonaOverride {
  instructions?: string;
  greeting?: string;
  role?: string;
  description?: string;
  name?: string;
}

export type AiFeature =
  | "chat"
  | "continue"
  | "expand"
  | "polish"
  | "rewrite"
  | "deai"
  | "diagnose"
  | "outline-novel"
  | "outline-volume"
  | "outline-chapter"
  | "character-card"
  | "world-card"
  | "foreshadow-card"
  | "archive-extract"
  | "chapter-summary"
  | "imitate"
  | "titles"
  | "synopsis"
  | "consistency-check"
  | "pacing"
  | "custom";

export interface AiUsage {
  latencyMs: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  reasoningTokens?: number;
  estimatedTokens?: boolean;
  cachedInputTokens?: number;
  cacheReportedInputTokens?: number;
  reportedCost?: { amount: number; currency: "USD" | "CNY"; complete: boolean };
}

export type RagStatus = "ok" | "degraded" | "unavailable";

export interface RagWarning {
  message: string;
  code: string;
}

export type AiStreamEvent =
  | { type: "agent"; run: import("@/lib/ai/agent/types").AgentRun }
  | { text: string; runId: string; type: "agent-preview" }
  | { phase: "start" | "delta" | "end"; thought: import("@/lib/ai/agent/types").AgentThought; type: "agent-thinking" }
  | { model: string; provider: string; feature: AiFeature; runId: string; type: "meta" }
  | { text: string; type: "delta" }
  | { text: string; type: "reasoning" }
  | { skill: import("@/lib/ai/agent/v2/types").AgentSkillId; maxSteps: number; step: number; type: "agent_step_start" }
  | { parallelGroupId?: string; argsSummary: string; name: string; step: number; id: string; type: "tool_call_start" }
  | {
      type: "tool_call_result";
      durationMs: number;
      summary: string;
      ok: boolean;
      name: string;
      step: number;
      id: string;
      errorCode?: string;
      parallelGroupId?: string;
    }
  | { plan: import("@/lib/ai/agent/v2/types").BeatPlanPayload; type: "beat_plan" }
  | {
      status: "running" | "done" | "aborted";
      totalBeats: number;
      beatIndex: number;
      tier1IssuesCount: number;
      type: "beat_progress";
    }
  | { proposal: import("@/lib/ai/agent/v2/types").TextPatchProposal; type: "text_patch" }
  | { proposal: import("@/lib/ai/agent/v2/types").MemoryPatchProposal; type: "memory_patch_proposal" }
  | { report: import("@/lib/ai/agent/v2/types").CriticReport; type: "critic_report" }
  | { update: import("@/lib/ai/agent/v2/types").ChiefEditorStageUpdate; type: "stage_update" }
  | { action: AiAction; type: "action" }
  | { truncated?: boolean; finishReason?: string; messageId?: ID; usage: AiUsage; type: "done" }
  | { code?: string; message: string; type: "error" };

/* ------------------------------ 对比 / 审计 ------------------------------ */

export interface CompareTargetInput {
  model: string;
  providerId: string;
  slotId: string;
}

export interface CompareTargetInfo extends CompareTargetInput {
  providerName: string;
}

export type CompareStreamEvent =
  | { ragWarning?: RagWarning; ragStatus?: RagStatus; targets: CompareTargetInfo[]; runId: string; type: "compare-start" }
  | { slotId: string; type: "target-start" }
  | { text: string; slotId: string; type: "target-delta" }
  | { text: string; slotId: string; type: "target-reasoning" }
  | { error?: string; usage: AiUsage; status: "complete" | "error" | "aborted" | "timeout"; slotId: string; type: "target-end" }
  | { usage: AiUsage; status: "complete" | "partial" | "aborted"; type: "compare-done" }
  | { code?: string; message: string; type: "error" };

export interface CompareRequest {
  targets: CompareTargetInput[];
  message: string;
  novelId: string;
  chapterId?: string | null;
  context?: Partial<ContextConfig>;
  selection?: string;
  mentions?: Array<{ type: "character" | "world" | "location" | "chapter" | "archive" | "foreshadow"; id: string; label: string }>;
  locale?: "zh" | "en";
}

export interface AiAuditRequest {
  mode: "model" | "hybrid";
  novelId: string;
  chapterId?: string | null;
  locale?: "zh" | "en";
}

export type AiAuditStreamEvent =
  | { reportId: string; type: "audit-start" }
  | { text: string; type: "audit-progress" }
  | { report: AuditReport; type: "audit-done" }
  | { code?: string; message: string; type: "error" };

/* ------------------------------ 动作 / 上下文 ------------------------------ */

export type AiActionType =
  | "agent-run"
  | "selection-reference"
  | "insert"
  | "append"
  | "replace-selection"
  | "replace-chapter"
  | "save-archive"
  | "save-outline"
  | "save-entity"
  | "save-blueprint";

export interface AiAction {
  id: string;
  type: AiActionType;
  payload: unknown;
  label: string;
  applied: boolean;
  appliedAt?: string;
}

export interface ContextConfig {
  /** 单次输出上限（token）；0 表示采用模型默认值。 */
  maxTokens: number;
  /**
   * 上下文 token 预算。超出时按优先级先丢弃低优先级块，再截断最长块。
   * 0 表示不限制，但需自行注意模型窗口。
   */
  contextBudget: number;
  customInstruction: string;
  includeSelection: boolean;
  includeStyleGuide: boolean;
  includeForeshadows: boolean;
  includeWorld: boolean;
  characterDetail: "brief" | "standard" | "full";
  includeCharacters: boolean;
  archiveDepth: number;
  includeArchives: boolean;
  chapterSummaryMode: "summary" | "tail";
  includeChapterSummaries: number;
  includeChapterBlueprint: boolean;
  includeVolumeOutline: boolean;
  includeNovelOutline: boolean;
}

/* ------------------------------ 会话 / 消息 ------------------------------ */

export interface ChatSession extends Identifiable, Timestamped {
  chapterId: ID | null;
  agentId: AgentId;
  mode: "chat" | "collaborate";
  title: string;
  novelId: ID;
}

export interface ChatMessage extends Identifiable {
  role: "user" | "assistant";
  status: "complete" | "streaming" | "error" | "aborted";
  content: string;
  actions: AiAction[];
  provider: string;
  model: string;
  usage: AiUsage | null;
  error: string;
  createdAt: string;
  sessionId: ID;
}

/* ------------------------------ 模型 / 提示词 / 日志 ------------------------------ */

export type ProviderKind = "deepseek" | "demo" | "harness";

export type ThinkingEffort = "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "ultra";

export interface ModelThinkingCapability {
  supported: boolean;
  format?: "deepseek";
  canDisable?: boolean;
  defaultLevel?: ThinkingEffort;
  /** 仅记录接口明确声明的档位，缺失不代表不支持。 */
  levels?: ThinkingEffort[];
}

export interface ModelRuntimeCapabilities {
  checkedAt?: string;
  streaming: boolean | null;
  /** null 未知；false 表示探测后确认不支持。 */
  tools: boolean | null;
}

export interface ModelOption {
  label: string;
  id: string;
  /** 上下文窗口 token 数，UI 用来提示预算。 */
  contextWindow?: number;
  maxOutputTokens?: number;
  supportedParameters?: string[];
  thinking?: ModelThinkingCapability;
  /** 本地 OpenAI 兼容服务的运行时探测结果。 */
  capabilities?: ModelRuntimeCapabilities;
}

export interface ProviderConfig extends Identifiable, Timestamped {
  baseUrl: string;
  kind: ProviderKind;
  enabled: boolean;
  name: string;
  /** API Key 仅本地保存；读取接口负责掩码。 */
  apiKey: string;
  models: ModelOption[];
  /** 列出供应商时附带的宿主路由状态。 */
  available?: boolean;
  unavailableReason?: string;
}

export interface ModelSetting {
  /** 正文写作通道。 */
  prose: { providerId: ID | null; model: string };
  /** 对话与大纲通道。 */
  chat: { providerId: ID | null; model: string };
}

export interface PromptPreset extends Identifiable {
  updatedAt: string;
  enabled: boolean;
  isBuiltin: boolean;
  modelRole: "chat" | "prose";
  temperature: number;
  userTemplate: string;
  systemPrompt: string;
  name: string;
  feature: AiFeature;
  novelId: ID | null;
}

export type AiLogStatus = "ok" | "error" | "aborted";

/* ------------------------------ 请求载荷 ------------------------------ */

export interface AiChatRequest {
  novelId: ID;
  chapterId?: ID | null;
  sessionId?: ID | null;
  agentId?: AgentId;
  /** 用户输入。 */
  message: string;
  /** 普通对话或多智能体协作。 */
  mode?: "chat" | "collaborate";
  context?: Partial<ContextConfig>;
  /** 选中的正文片段，供润色/改写引用。 */
  selection?: string;
  presetId?: ID | null;
  /** 界面语言，决定内置预设提示词语言。 */
  locale?: "zh" | "en";
  /** @ 引用的角色、设定或章节。 */
  mentions?: { type: "character" | "world" | "location" | "chapter" | "archive" | "foreshadow"; id: ID; label: string }[];
}

export interface AiTaskRequest {
  instruction?: string;
  targetWords?: number;
  locale?: "zh" | "en";
  presetId?: ID | null;
  context?: Partial<ContextConfig>;
  selection?: string;
  /** 额外要求。 */
  message?: string;
  feature: AiFeature;
  chapterId?: ID | null;
  novelId: ID;
}

export interface AiLog {
  createdAt: string;
  responsePreview: string;
  promptPreview: string;
  error: string;
  status: AiLogStatus;
  latencyMs: number;
  completionTokens: number;
  promptTokens: number;
  model: string;
  provider: string;
  feature: AiFeature;
  chapterId: ID | null;
  novelId: ID | null;
  id: ID;
  cacheReportedInputTokens?: number;
  cachedInputTokens?: number;
}

export interface RagConfig {
  topK: number;
  model: string;
  providerId: string | null;
  enabled: boolean;
}

/* ------------------------------ 沙盒 / 擂台 / MCP ------------------------------ */

export interface StorySandbox extends Timestamped {
  contextSnapshot: string;
  inputFingerprint: string;
  error: string;
  status: "draft" | "running" | "complete" | "failed" | "aborted";
  prompt: string;
  title: string;
  chapterId: string | null;
  novelId: string;
  id: string;
}

export interface SandboxBranch extends Timestamped {
  inputFingerprint: string;
  source: "roundtable" | "model" | "manual";
  status: "active" | "selected" | "discarded";
  recommendation: string;
  consequences: string[];
  premise: string;
  label: string;
  parentId: string | null;
  sandboxId: string;
  novelId: string;
  id: string;
}

export interface RoundtableVoice {
  prompt: string;
  label: string;
  id: string;
}

export interface RoundtableResult {
  status: "complete" | "error" | "aborted" | "timeout";
  content: string;
  label: string;
  id: string;
  error?: string;
}

export interface StyleArenaResult {
  status: "complete" | "error" | "aborted" | "timeout";
  content: string;
  style: string;
  label: string;
  id: string;
  provider: string;
  model: string;
  usage: AiUsage;
  error?: string;
}

export type StyleArenaStreamEvent =
  | { runId: string; type: "arena-start" }
  | { id: string; type: "lane-start" }
  | { text: string; id: string; type: "lane-delta" }
  | { result: StyleArenaResult; type: "lane-end" }
  | { results: StyleArenaResult[]; type: "arena-done" }
  | { message: string; type: "error" };

export interface McpServerConfig {
  maxOutputBytes: number;
  timeoutMs: number;
  allowedTools: string[];
  allowManuscript: boolean;
  trusted: boolean;
  enabled: boolean;
  args: string[];
  command: string;
  transport: "stdio";
  name: string;
  id: string;
}

export interface McpServerStatus {
  error?: string;
  tools: McpToolInfo[];
  state: "disabled" | "untrusted" | "stopped" | "starting" | "ready" | "error";
  id: string;
}

export interface McpToolInfo {
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; openWorldHint?: boolean };
  inputSchema: Record<string, unknown>;
  description: string;
  name: string;
}

export interface SandboxFailedParticipant {
  retryable: boolean;
  errorCode: string;
  error: string;
  status: "failed" | "aborted";
  role: string;
}

export type SandboxStreamEvent =
  | { sandboxId: string; type: "sandbox-start" }
  | { text: string; type: "sandbox-progress" }
  | {
      failedParticipants: SandboxFailedParticipant[];
      succeededCount: number;
      totalParticipants: number;
      branches: SandboxBranch[];
      sandbox: StorySandbox;
      type: "sandbox-done";
    }
  | { message: string; type: "error" };

export interface McpCallResult {
  durationMs: number;
  truncated: boolean;
  isError: boolean;
  content: string;
  toolName: string;
  serverId: string;
}
