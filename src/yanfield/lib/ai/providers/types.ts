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
  /** 公共载荷脱敏掩码（sk-****abcd）；绝不回传明文密钥。 */
  apiKeyMasked?: string;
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

/** 面板级或会话级模型覆盖（支持同服务商下精确指定某个套餐模型）。 */
export interface ModelOverrideSelection {
  profileId: string;
  model?: string;
}

/** 将模型覆盖编码为下拉框取值：`profileId` 或 `profileId::model`。 */
export function encodeModelSelection(profileId: string, model?: string | null): string {
  const id = profileId.trim();
  if (!id) return "";
  const m = typeof model === "string" ? model.trim() : "";
  return m ? `${id}::${m}` : id;
}

/** 解码下拉框或请求里的模型覆盖字符串（空串返回 null；兼容纯 profileId 与 profileId::model）。 */
export function decodeModelSelection(value: string | null | undefined): ModelOverrideSelection | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const sep = trimmed.indexOf("::");
  if (sep < 0) return { profileId: trimmed };
  const profileId = trimmed.slice(0, sep).trim();
  const model = trimmed.slice(sep + 2).trim();
  if (!profileId) return null;
  return model ? { profileId, model } : { profileId };
}

export interface GroupedModelOptionGroup {
  profileId: string;
  profileName: string;
  defaultModel: string;
  options: Array<{
    value: string;
    profileId: string;
    model: string;
    label: string;
    isDefault: boolean;
  }>;
}

/**
 * 将已启用服务商档位整理为按服务商分组的模型选项，支持同服务商套餐多模型（profileId::model）。
 */
export function buildGroupedModelOptions(profiles: ModelProfile[]): GroupedModelOptionGroup[] {
  const groups: GroupedModelOptionGroup[] = [];
  for (const profile of profiles) {
    if (!profile.enabled) continue;
    const primary = profile.model.trim();
    const seen = new Set<string>();
    const modelIds: string[] = [];
    for (const candidate of [primary, ...(profile.models ?? [])]) {
      const m = typeof candidate === "string" ? candidate.trim() : "";
      if (!m || seen.has(m)) continue;
      seen.add(m);
      modelIds.push(m);
    }
    if (modelIds.length === 0) continue;
    groups.push({
      profileId: profile.id,
      profileName: profile.name,
      defaultModel: primary || modelIds[0],
      options: modelIds.map((model, index) => ({
        value: encodeModelSelection(profile.id, model),
        profileId: profile.id,
        model,
        label: `${profile.name} / ${model}`,
        isDefault: index === 0 && Boolean(primary),
      })),
    });
  }
  return groups;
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
  /** 可选超时覆盖（单测注入较短超时；不传则用 gateway-timeouts.ts 的默认值）。 */
  timeouts?: import("./gateway-timeouts").GatewayTimeoutOverrides;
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
  /** 上游 /models 的 created 时间戳（秒或毫秒），用于「较新在前」排序；缺失时保持上游顺序。 */
  created?: number;
}

/**
 * 模型目录拉取结果：显式区分「上游实时拉取」与「回退参考」，禁止静默伪装成功。
 * - source=live：models 为上游 /models 的实时结果（已去重，可能为空数组）；
 * - source=fallback：上游不可达/不支持自动枚举/鉴权失败，models 恒为空，
 *   upstream 携带脱敏后的 HTTP 状态与原因，前端必须如实提示并引导手填模型 ID。
 */
export interface ModelCatalogResult {
  models: ProviderModelInfo[];
  source: "live" | "fallback";
  upstream?: { status?: number; reason?: string };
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
