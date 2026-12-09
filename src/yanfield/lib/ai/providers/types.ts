/**
 * A-1 多平台协议网关统一类型与能力矩阵定义（前后端安全共享，零服务端依赖）
 */

export type ModelProtocol =
  | "openai_chat"
  | "openai_responses"
  | "anthropic"
  | "gemini"
  | "ollama";

export type ModelTaskRole = "writing" | "extraction" | "rewrite" | "utility" | "audit";

export type ReasoningEffort = "off" | "low" | "medium" | "high";

export type StructuredOutputMode = "json_schema" | "json_object" | "prompt_only";

export type PromptCachingMode = "none" | "implicit_prefix" | "anthropic_ephemeral";

export type ToolCallingMode = "native" | "prompt_fallback" | "none";

export interface ModelCapabilities {
  streaming: boolean;
  structuredOutput: StructuredOutputMode;
  promptCaching: PromptCachingMode;
  reasoning: boolean;
  vision: boolean;
  customHeaders?: boolean;
  toolCalling?: ToolCallingMode;
}

export interface ModelProfile {
  id: string;
  name: string;
  preset?: string;
  protocol: ModelProtocol;
  baseUrl: string;
  model: string;
  /** 该套餐/档位下勾选的多个可选模型（共享同一接口地址与密钥，可一键切换当前生效模型） */
  models?: string[];
  contextWindow: number;
  maxOutputTokens: number;
  temperature?: number;
  reasoningEffort?: ReasoningEffort;
  capabilities: ModelCapabilities;
  allowLocalhost?: boolean;
  /** 前端只读态：绝不返回明文 API Key */
  hasApiKey?: boolean;
  enabled: boolean;
  /** 若由老版 Provider 平滑迁移而来，记录原 providerId 以兼容历史密钥读取 */
  legacyProviderId?: string;
}

/**
 * 路由目标：既兼容只绑服务商档位的旧配置（纯字符串 profileId），
 * 也支持额外指定该档位下的具体模型（同一服务商卡片可为不同任务指派不同套餐模型）。
 */
export interface RoleAssignmentTarget {
  profileId: string;
  /** 该套餐下的具体模型；缺省 = 使用档位当前生效模型。 */
  model?: string | null;
}

export type RoleAssignmentValue = string | RoleAssignmentTarget | null;

export type RoleAssignments = Partial<Record<ModelTaskRole, RoleAssignmentValue>>;

/**
 * 解析路由赋值：兼容旧版纯 profileId 字符串与新版 { profileId, model? } 对象。
 * 放在前后端共享的类型模块里，保证服务端与组件都走同一套解析，绝不把对象当字符串直接比对。
 */
export function parseRoleAssignment(
  value: RoleAssignmentValue | undefined,
): { profileId: string; model?: string } | null {
  if (!value) return null;
  if (typeof value === "string") return value ? { profileId: value } : null;
  if (typeof value === "object" && typeof value.profileId === "string" && value.profileId) {
    return { profileId: value.profileId, model: typeof value.model === "string" && value.model ? value.model : undefined };
  }
  return null;
}

export interface AiProfilesStatePublic {
  profiles: ModelProfile[];
  defaultProfileId: string | null;
  roleAssignments: RoleAssignments;
}

export interface UnifiedToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface UnifiedToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export type UnifiedToolChoice = "auto" | "none" | { name: string };

export interface UnifiedMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  toolCalls?: UnifiedToolCall[];
  toolCallId?: string;
  toolName?: string;
}

export interface UnifiedResponseFormat {
  type: "text" | "json_object" | "json_schema";
  schemaName?: string;
  jsonSchema?: Record<string, unknown>;
}

export interface UnifiedCompletionRequest {
  /** P4-1 Zone A 字节级稳定前缀（Anthropic 自动加 cache_control，OpenAI/Gemini 严格置首） */
  systemStaticPrefix?: string;
  /** 动态系统后缀（Zone B/C/D 等，绝不打 cache_control） */
  systemDynamicSuffix?: string;
  messages: UnifiedMessage[];
  temperature?: number;
  maxOutputTokens?: number;
  responseFormat?: UnifiedResponseFormat;
  reasoningEffort?: ReasoningEffort;
  tools?: UnifiedToolDefinition[];
  toolChoice?: UnifiedToolChoice;
  signal?: AbortSignal;
}

export type UnifiedStreamEvent =
  | { type: "text_delta"; text: string }
  | { type: "reasoning_delta"; text: string }
  | { type: "tool_call"; id: string; name: string; arguments: Record<string, unknown> }
  | {
      type: "usage";
      inputTokens?: number;
      outputTokens?: number;
      cacheReadTokens?: number;
      cacheWriteTokens?: number;
      reasoningTokens?: number;
    }
  | { type: "done"; finishReason?: string }
  | { type: "error"; code: string; message: string; retryable?: boolean };

export interface ProviderTestResult {
  ok: boolean;
  latencyMs: number;
  protocol: ModelProtocol;
  model: string;
  detectedCapabilities: Partial<ModelCapabilities>;
  error?: string;
}

export interface ProviderModelInfo {
  id: string;
  label?: string;
  contextWindow?: number;
}

export interface ProviderPlanEndpoint {
  id: string;
  label: string;
  protocol: ModelProtocol;
  baseUrl: string;
  defaultModel?: string;
  recommendedModels?: string[];
  note?: string;
}

export interface ProviderPreset {
  id: string;
  name: string;
  protocol: ModelProtocol;
  baseUrl: string;
  defaultModel: string;
  contextWindow: number;
  maxOutputTokens: number;
  allowLocalhost?: boolean;
  requiresApiKey: boolean;
  capabilities: ModelCapabilities;
  /** 厂商下的不同套餐/协议接口地址（如标准 API vs Coding Plan / Anthropic 兼容 / 国际站） */
  endpoints?: ProviderPlanEndpoint[];
  /** 未拉取远程列表前的内置推荐模型候选 */
  recommendedModels?: string[];
}

export interface ResolvedProfileCredentials {
  profile: ModelProfile;
  apiKey: string;
}

export interface ProviderAdapter {
  readonly protocol: ModelProtocol;
  streamCompletion(
    creds: ResolvedProfileCredentials,
    request: UnifiedCompletionRequest,
  ): AsyncGenerator<UnifiedStreamEvent>;
  completeJson(
    creds: ResolvedProfileCredentials,
    request: UnifiedCompletionRequest,
  ): Promise<{
    text: string;
    reasoning: string;
    usage?: Extract<UnifiedStreamEvent, { type: "usage" }>;
  }>;
  testConnection(
    creds: ResolvedProfileCredentials,
    signal?: AbortSignal,
  ): Promise<ProviderTestResult>;
  listModels?(
    creds: ResolvedProfileCredentials,
    signal?: AbortSignal,
  ): Promise<ProviderModelInfo[]>;
}
