/**
 * 智能体 / AI 对话 / 模型配置 / RAG / 沙盒 / MCP 领域类型
 */
import type { ID } from "./novel";
import type { AuditReport } from "./workspace";

/* ============================== 智能体 / AI ============================== */

/**
 * 智能体 id。
 * 内置智能体已精简为 3 个（supervisor / writer / setting）；blueprint / archivist / critic /
 * consistency / structure 只保留在类型里兼容历史会话数据，UI 侧由 resolveAgent 统一回落主编。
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
  name: string;
  englishName: string;
  /** 一句话职责 */
  role: string;
  description: string;
  /** 该智能体强项（用于 UI 展示） */
  skills: string[];
  /** 主题色关键字，供 UI 映射 */
  tint: "accent" | "jade" | "gold" | "ink";
  /** 默认使用的模型角色 */
  modelRole: "chat" | "prose";
  /** 建议开场白 */
  greeting: string;
  /**
   * 额外要求（来自设置「智能体」分组的覆盖，不写进 AGENTS 内置定义）。
   * 装配 system prompt 时作为「额外要求」附在人格前缀最后。
   */
  instructions?: string;
  /** 快捷指令 */
  quickActions: { label: string; prompt: string }[];
}

/**
 * 设置里对智能体人设的覆盖。
 * 只存字符串字段；空字符串或未提供表示沿用内置默认值。
 * 内置智能体写 AppSettings.agentOverrides[agentId]；自定义智能体的展示信息仍写 customAgent，
 * 只有额外要求（instructions）落在 agentOverrides.custom。
 */
export interface AgentPersonaOverride {
  name?: string;
  role?: string;
  description?: string;
  greeting?: string;
  instructions?: string;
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
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  latencyMs: number;
  estimatedTokens?: boolean;
  cachedInputTokens?: number;
  cacheReportedInputTokens?: number;
  reasoningTokens?: number;
  reportedCost?: { amount: number; currency: "USD" | "CNY"; complete: boolean };
}

export type RagStatus = "ok" | "degraded" | "unavailable";
export interface RagWarning {
  code: string;
  message: string;
}

export type AiStreamEvent =
  | { type: "agent"; run: import("@/lib/ai/agent/types").AgentRun }
  | { type: "agent-preview"; runId: string; text: string }
  | { type: "agent-thinking"; thought: import("@/lib/ai/agent/types").AgentThought; phase: "start" | "delta" | "end" }
  | { type: "meta"; runId: string; feature: AiFeature; provider: string; model: string }
  | { type: "delta"; text: string }
  | { type: "reasoning"; text: string }
  | { type: "agent_step_start"; step: number; maxSteps: number; skill: import("@/lib/ai/agent/v2/types").AgentSkillId }
  | { type: "tool_call_start"; id: string; step: number; name: string; argsSummary: string; parallelGroupId?: string }
  | {
      type: "tool_call_result";
      id: string;
      step: number;
      name: string;
      ok: boolean;
      summary: string;
      durationMs: number;
      errorCode?: string;
      parallelGroupId?: string;
    }
  | { type: "beat_plan"; plan: import("@/lib/ai/agent/v2/types").BeatPlanPayload }
  | {
      type: "beat_progress";
      beatIndex: number;
      totalBeats: number;
      status: "running" | "done" | "aborted";
      tier1IssuesCount: number;
    }
  | { type: "text_patch"; proposal: import("@/lib/ai/agent/v2/types").TextPatchProposal }
  | { type: "memory_patch_proposal"; proposal: import("@/lib/ai/agent/v2/types").MemoryPatchProposal }
  | { type: "critic_report"; report: import("@/lib/ai/agent/v2/types").CriticReport }
  | { type: "stage_update"; update: import("@/lib/ai/agent/v2/types").ChiefEditorStageUpdate }
  | { type: "action"; action: AiAction }
  | { type: "done"; usage: AiUsage; messageId?: ID; finishReason?: string; truncated?: boolean }
  | { type: "error"; message: string; code?: string };

export interface CompareTargetInput {
  slotId: string;
  providerId: string;
  model: string;
}

export interface CompareTargetInfo extends CompareTargetInput {
  providerName: string;
}

export type CompareStreamEvent =
  | { type: "compare-start"; runId: string; targets: CompareTargetInfo[]; ragStatus?: RagStatus; ragWarning?: RagWarning }
  | { type: "target-start"; slotId: string }
  | { type: "target-delta"; slotId: string; text: string }
  | { type: "target-reasoning"; slotId: string; text: string }
  | { type: "target-end"; slotId: string; status: "complete" | "error" | "aborted" | "timeout"; usage: AiUsage; error?: string }
  | { type: "compare-done"; status: "complete" | "partial" | "aborted"; usage: AiUsage }
  | { type: "error"; message: string; code?: string };

export interface CompareRequest {
  novelId: string;
  chapterId?: string | null;
  message: string;
  targets: CompareTargetInput[];
  context?: Partial<ContextConfig>;
  selection?: string;
  mentions?: Array<{ type: "character" | "world" | "location" | "chapter" | "archive" | "foreshadow"; id: string; label: string }>;
  locale?: "zh" | "en";
}

export interface AiAuditRequest {
  novelId: string;
  chapterId?: string | null;
  mode: "model" | "hybrid";
  locale?: "zh" | "en";
}

export type AiAuditStreamEvent =
  | { type: "audit-start"; reportId: string }
  | { type: "audit-progress"; text: string }
  | { type: "audit-done"; report: AuditReport }
  | { type: "error"; message: string; code?: string };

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
  /** 供 UI 展示的说明 */
  label: string;
  payload: unknown;
  applied: boolean;
  appliedAt?: string;
}

export interface ContextConfig {
  includeNovelOutline: boolean;
  includeVolumeOutline: boolean;
  includeChapterBlueprint: boolean;
  includeChapterSummaries: number;
  chapterSummaryMode: "summary" | "tail";
  includeArchives: boolean;
  archiveDepth: number;
  includeCharacters: boolean;
  characterDetail: "brief" | "standard" | "full";
  includeWorld: boolean;
  includeForeshadows: boolean;
  includeStyleGuide: boolean;
  includeSelection: boolean;
  customInstruction: string;
  /**
   * 上下文预算（token）。装配器会把大纲/档案/角色/设定等块按优先级塞进这个预算：
   * 超出时先丢弃低优先级块，再截断最长的块。0 = 不限制（小心模型上下文窗口）。
   */
  contextBudget: number;
  /** 单次输出上限（token），0 = 用模型默认值 */
  maxTokens: number;
}

export interface ChatSession {
  id: ID;
  novelId: ID;
  chapterId: ID | null;
  title: string;
  agentId: AgentId;
  mode: "chat" | "collaborate";
  createdAt: string;
  updatedAt: string;
}

export interface ChatMessage {
  id: ID;
  sessionId: ID;
  role: "user" | "assistant";
  content: string;
  actions: AiAction[];
  status: "complete" | "streaming" | "error" | "aborted";
  provider: string;
  model: string;
  usage: AiUsage | null;
  error: string;
  createdAt: string;
}

/* ============================== 模型 / 提示词 / 日志 ============================== */

export type ProviderKind = "deepseek" | "demo" | "harness";

export type ThinkingEffort = "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "ultra";
export interface ModelThinkingCapability {
  supported: boolean;
  /** 仅包含接口明确声明的档位；缺失不代表不支持。 */
  levels?: ThinkingEffort[];
  defaultLevel?: ThinkingEffort;
  canDisable?: boolean;
  /** 能力声明的格式，不代表所有兼容网关都接受相同请求参数。 */
  format?: "deepseek";
}
export interface ModelRuntimeCapabilities {
  /** null = unknown; false = probed and unsupported. */
  tools: boolean | null;
  streaming: boolean | null;
  checkedAt?: string;
}

export interface ModelOption {
  id: string;
  label: string;
  /** 模型上下文窗口（token），用于在 UI 里提示预算上限 */
  contextWindow?: number;
  maxOutputTokens?: number;
  supportedParameters?: string[];
  thinking?: ModelThinkingCapability;
  /** Runtime probe for OpenAI-compatible local servers. */
  capabilities?: ModelRuntimeCapabilities;
}

export interface ProviderConfig {
  id: ID;
  name: string;
  kind: ProviderKind;
  baseUrl: string;
  /** API Key（本地存储；读取接口做掩码） */
  apiKey: string;
  models: ModelOption[];
  enabled: boolean;
  /** Live DSH route status, attached when listing providers. */
  available?: boolean;
  unavailableReason?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ModelSetting {
  /** 对话/大纲用模型 */
  chat: { providerId: ID | null; model: string };
  /** 正文用模型 */
  prose: { providerId: ID | null; model: string };
}

export interface PromptPreset {
  id: ID;
  novelId: ID | null;
  feature: AiFeature;
  name: string;
  systemPrompt: string;
  userTemplate: string;
  temperature: number;
  modelRole: "chat" | "prose";
  isBuiltin: boolean;
  enabled: boolean;
  updatedAt: string;
}

export type AiLogStatus = "ok" | "error" | "aborted";

/* ============================== AI 请求载荷（前后端共享） ============================== */

export interface AiChatRequest {
  novelId: ID;
  chapterId?: ID | null;
  sessionId?: ID | null;
  agentId?: AgentId;
  /** 用户消息 */
  message: string;
  /** 会话模式：普通对话 / 多智能体协作 */
  mode?: "chat" | "collaborate";
  /** 覆盖默认上下文配置 */
  context?: Partial<ContextConfig>;
  /** 选中的正文片段（供改写/润色使用） */
  selection?: string;
  presetId?: ID | null;
  /** 界面语言（决定内置预设的提示词语言） */
  locale?: "zh" | "en";
  /** 引用资料（@ 到的角色/设定/章节） */
  mentions?: { type: "character" | "world" | "location" | "chapter" | "archive" | "foreshadow"; id: ID; label: string }[];
}

export interface AiTaskRequest {
  novelId: ID;
  chapterId?: ID | null;
  feature: AiFeature;
  /** 用户补充要求 */
  message?: string;
  /** 选中的正文片段 */
  selection?: string;
  context?: Partial<ContextConfig>;
  presetId?: ID | null;
  locale?: "zh" | "en";
  targetWords?: number;
  instruction?: string;
}

export interface AiLog {
  cachedInputTokens?: number;
  cacheReportedInputTokens?: number;
  id: ID;
  novelId: ID | null;
  chapterId: ID | null;
  feature: AiFeature;
  provider: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  latencyMs: number;
  status: AiLogStatus;
  error: string;
  promptPreview: string;
  responsePreview: string;
  createdAt: string;
}

export interface RagConfig {
  enabled: boolean;
  providerId: string | null;
  model: string;
  topK: number;
}

/* ============================== 沙盒 / 擂台 / MCP ============================== */

export interface StorySandbox {
  id: string;
  novelId: string;
  chapterId: string | null;
  title: string;
  prompt: string;
  status: "draft" | "running" | "complete" | "failed" | "aborted";
  error: string;
  inputFingerprint: string;
  contextSnapshot: string;
  createdAt: string;
  updatedAt: string;
}

export interface SandboxBranch {
  id: string;
  novelId: string;
  sandboxId: string;
  parentId: string | null;
  label: string;
  premise: string;
  consequences: string[];
  recommendation: string;
  status: "active" | "selected" | "discarded";
  source: "roundtable" | "model" | "manual";
  inputFingerprint: string;
  createdAt: string;
  updatedAt: string;
}

export interface RoundtableVoice {
  id: string;
  label: string;
  prompt: string;
}

export interface RoundtableResult {
  id: string;
  label: string;
  content: string;
  status: "complete" | "error" | "aborted" | "timeout";
  error?: string;
}

export interface StyleArenaResult {
  id: string;
  label: string;
  style: string;
  content: string;
  status: "complete" | "error" | "aborted" | "timeout";
  error?: string;
  provider: string;
  model: string;
  usage: AiUsage;
}

export type StyleArenaStreamEvent =
  | { type: "arena-start"; runId: string }
  | { type: "lane-start"; id: string }
  | { type: "lane-delta"; id: string; text: string }
  | { type: "lane-end"; result: StyleArenaResult }
  | { type: "arena-done"; results: StyleArenaResult[] }
  | { type: "error"; message: string };

export interface McpServerConfig {
  id: string;
  name: string;
  transport: "stdio";
  command: string;
  args: string[];
  enabled: boolean;
  trusted: boolean;
  allowManuscript: boolean;
  allowedTools: string[];
  timeoutMs: number;
  maxOutputBytes: number;
}

export interface McpServerStatus {
  id: string;
  state: "disabled" | "untrusted" | "stopped" | "starting" | "ready" | "error";
  tools: McpToolInfo[];
  error?: string;
}

export interface McpToolInfo {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; openWorldHint?: boolean };
}

export interface SandboxFailedParticipant {
  role: string;
  status: "failed" | "aborted";
  error: string;
  errorCode: string;
  retryable: boolean;
}

export type SandboxStreamEvent =
  | { type: "sandbox-start"; sandboxId: string }
  | { type: "sandbox-progress"; text: string }
  | {
      type: "sandbox-done";
      sandbox: StorySandbox;
      branches: SandboxBranch[];
      totalParticipants: number;
      succeededCount: number;
      failedParticipants: SandboxFailedParticipant[];
    }
  | { type: "error"; message: string };

export interface McpCallResult {
  serverId: string;
  toolName: string;
  content: string;
  isError: boolean;
  truncated: boolean;
  durationMs: number;
}
