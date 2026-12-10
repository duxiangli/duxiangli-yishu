/**
 * A-1 任务级模型路由器、结构化输出三级自动降级与思考流隔离门面（服务端专用）
 */
import { anthropicAdapter } from "./anthropic";
import { geminiAdapter } from "./gemini";
import { ollamaAdapter } from "./ollama";
import { openAiChatAdapter } from "./openai-chat";
import { openAiResponsesAdapter } from "./openai-responses";
import { ProviderGatewayError, stripThinkTags } from "./security";
import { getAiProfilesState, getProfileCredentials } from "./store";
import { streamWithToolFallback } from "./tool-fallback";
import { decodeModelSelection, parseRoleAssignment, type RoleAssignmentValue } from "./types";
import type {
  ModelProfile,
  ModelProtocol,
  ModelTaskRole,
  ProviderAdapter,
  ProviderModelInfo,
  ProviderTestResult,
  ResolvedProfileCredentials,
  StructuredOutputMode,
  UnifiedCompletionRequest,
  UnifiedStreamEvent,
} from "./types";

const ADAPTERS: Record<ModelProtocol, ProviderAdapter> = {
  openai_chat: openAiChatAdapter,
  openai_responses: openAiResponsesAdapter,
  anthropic: anthropicAdapter,
  gemini: geminiAdapter,
  ollama: ollamaAdapter,
};

export function getProviderAdapter(protocol: ModelProtocol): ProviderAdapter {
  const adapter = ADAPTERS[protocol];
  if (!adapter) {
    throw new ProviderGatewayError("UNSUPPORTED_PROTOCOL", `不支持的协议类型: ${protocol}`, 400);
  }
  return adapter;
}

function isUsableCredentials(creds: ResolvedProfileCredentials | null): creds is ResolvedProfileCredentials {
  if (!creds || !creds.profile.enabled) return false;
  if (creds.profile.protocol === "ollama" || creds.profile.allowLocalhost) return true;
  return creds.apiKey.trim().length > 0;
}

/** 角色级回退链：audit(逻辑审计/诊断) -> utility -> extraction；rewrite(局部改写/润色) -> writing。 */
const ROLE_FALLBACK_CHAIN: Partial<Record<ModelTaskRole, ModelTaskRole[]>> = {
  audit: ["utility", "extraction"],
  utility: ["extraction"],
  rewrite: ["writing"],
};

/** 解析路由赋值：兼容旧版纯 profileId 字符串与新版 { profileId, model? } 对象（实现见 types.ts，前后端共享）。 */
export { parseRoleAssignment } from "./types";

/**
 * 按任务角色解析目标模型档位：
 * explicitProfileId（手动选择，支持纯 profileId 或 profileId::model，或搭配 explicitModel，优先级最高）
 * -> roleAssignments[role] -> 角色回退链 -> defaultProfileId -> 首个可用启用档位。
 * 路由赋值或显式覆盖若带 model，则在命中档位上覆盖具体模型（同一服务商下按功能分流或临时切换不同套餐模型）。
 * 若无可用档位（例如未配置任何 Key 且未配 Ollama），返回 null 供调用方回退离线 Demo。
 */
export function resolveProfileForRole(
  role: ModelTaskRole,
  explicitProfileId?: string | null,
  explicitModel?: string | null,
): ResolvedProfileCredentials | null {
  const state = getAiProfilesState();
  const candidates: Array<{ id: string; model?: string }> = [];
  const decodedExplicit = decodeModelSelection(explicitProfileId);
  const cleanExplicitModel = typeof explicitModel === "string" && explicitModel.trim() ? explicitModel.trim() : undefined;
  if (decodedExplicit) {
    candidates.push({ id: decodedExplicit.profileId, model: cleanExplicitModel ?? decodedExplicit.model });
  }
  for (const target of [role, ...(ROLE_FALLBACK_CHAIN[role] ?? [])]) {
    const assigned = parseRoleAssignment(state.roleAssignments[target]);
    if (assigned) candidates.push({ id: assigned.profileId, model: assigned.model });
  }
  if (state.defaultProfileId) candidates.push({ id: state.defaultProfileId });
  for (const p of state.profiles) {
    if (p.enabled) candidates.push({ id: p.id });
  }

  const seen = new Set<string>();
  for (const candidate of candidates) {
    const key = `${candidate.id}::${candidate.model ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const creds = getProfileCredentials(candidate.id);
    if (!isUsableCredentials(creds)) continue;
    if (!candidate.model || candidate.model === creds.profile.model) return creds;
    return { ...creds, profile: { ...creds.profile, model: candidate.model } };
  }
  return null;
}

/**
 * 仅读取激活写作档位的上下文窗口元数据（不要求有网络调用，供 P4-1 双封顶预算使用）。
 */
export function getActiveWindowBudgetForRole(
  role: ModelTaskRole,
  explicitProfileId?: string | null,
  explicitModel?: string | null,
): { contextWindow: number; maxOutputTokens: number; profile: ModelProfile } | null {
  const creds = resolveProfileForRole(role, explicitProfileId, explicitModel);
  if (!creds) return null;
  return {
    contextWindow: creds.profile.contextWindow,
    maxOutputTokens: creds.profile.maxOutputTokens,
    profile: creds.profile,
  };
}

export async function* streamUnifiedCompletion(
  role: ModelTaskRole,
  request: UnifiedCompletionRequest,
  explicitProfileId?: string | null,
  explicitModel?: string | null,
): AsyncGenerator<UnifiedStreamEvent> {
  const creds = resolveProfileForRole(role, explicitProfileId, explicitModel);
  if (!creds) {
    throw new ProviderGatewayError(
      "NO_USABLE_PROFILE",
      `任务 ${role} 未找到可用的模型档位（请先配置 API Key 或启用本地 Ollama）`,
      400,
    );
  }
  const adapter = getProviderAdapter(creds.profile.protocol);
  yield* streamWithToolFallback(adapter, creds, request);
}

function buildFallbackOrder(requested: StructuredOutputMode, capability: StructuredOutputMode): StructuredOutputMode[] {
  const rank: Record<StructuredOutputMode, number> = {
    json_schema: 2,
    json_object: 1,
    prompt_only: 0,
  };
  const start = rank[requested] <= rank[capability] ? requested : capability;
  if (start === "json_schema") return ["json_schema", "json_object", "prompt_only"];
  if (start === "json_object") return ["json_object", "prompt_only"];
  return ["prompt_only"];
}

export interface UnifiedJsonResult {
  text: string;
  reasoning: string;
  usage?: Extract<UnifiedStreamEvent, { type: "usage" }>;
  profile: ModelProfile;
  usedMode: StructuredOutputMode;
  fallbackApplied: boolean;
}

/**
 * 统一结构化 JSON 提取调用：
 * 1) 思考流绝对隔离：仅收集 text_delta，自动忽略 reasoning_delta 并剥离正文中的 <think>...</think>；
 * 2) 结构化输出三级自动降级：json_schema -> json_object -> prompt_only（遇到上游 400 不支持参数时自动单次降级重试）。
 */
export async function completeUnifiedJson(
  role: ModelTaskRole,
  request: UnifiedCompletionRequest,
  explicitProfileId?: string | null,
  explicitModel?: string | null,
): Promise<UnifiedJsonResult> {
  const creds = resolveProfileForRole(role, explicitProfileId, explicitModel);
  if (!creds) {
    throw new ProviderGatewayError(
      "NO_USABLE_PROFILE",
      `任务 ${role} 未找到可用的模型档位`,
      400,
    );
  }
  const adapter = getProviderAdapter(creds.profile.protocol);
  const requestedMode: StructuredOutputMode =
    request.responseFormat?.type === "json_schema"
      ? "json_schema"
      : request.responseFormat?.type === "json_object"
        ? "json_object"
        : "prompt_only";

  const modes = buildFallbackOrder(requestedMode, creds.profile.capabilities.structuredOutput);
  let lastError: unknown;

  for (let i = 0; i < modes.length; i += 1) {
    const mode = modes[i];
    const reqForMode: UnifiedCompletionRequest = {
      ...request,
      responseFormat:
        mode === "json_schema"
          ? request.responseFormat
          : mode === "json_object"
            ? { type: "json_object" }
            : { type: "text" },
    };
    try {
      const res = await adapter.completeJson(creds, reqForMode);
      return {
        text: stripThinkTags(res.text),
        reasoning: res.reasoning,
        usage: res.usage,
        profile: creds.profile,
        usedMode: mode,
        fallbackApplied: i > 0,
      };
    } catch (error) {
      lastError = error;
      const isBadRequest =
        error instanceof ProviderGatewayError && (error.status === 400 || error.code === "UPSTREAM_BAD_REQUEST");
      if (isBadRequest && i + 1 < modes.length) {
        continue;
      }
      throw error;
    }
  }

  throw lastError;
}

export async function testProfileConnection(
  profileId: string,
  signal?: AbortSignal,
): Promise<ProviderTestResult> {
  const creds = getProfileCredentials(profileId);
  if (!creds) {
    throw new ProviderGatewayError("PROFILE_NOT_FOUND", `模型档位 ${profileId} 不存在`, 404);
  }
  const adapter = getProviderAdapter(creds.profile.protocol);
  return adapter.testConnection(creds, signal);
}

export async function listProfileModels(
  profileId: string,
  signal?: AbortSignal,
): Promise<ProviderModelInfo[]> {
  const creds = getProfileCredentials(profileId);
  if (!creds) {
    throw new ProviderGatewayError("PROFILE_NOT_FOUND", `模型档位 ${profileId} 不存在`, 404);
  }
  const adapter = getProviderAdapter(creds.profile.protocol);
  if (!adapter.listModels) {
    return [{ id: creds.profile.model, label: creds.profile.model, contextWindow: creds.profile.contextWindow }];
  }
  return adapter.listModels(creds, signal);
}

/**
 * 表单草稿态实时拉取模型列表（未保存档位也可直接探测最新可用模型；编辑态未重输 Key 时自动复用已安全存储的密钥）
 */
export async function listAdhocModels(
  input: {
    protocol: ModelProtocol;
    baseUrl: string;
    apiKey?: string;
    profileId?: string;
    allowLocalhost?: boolean;
  },
  signal?: AbortSignal,
): Promise<ProviderModelInfo[]> {
  let effectiveKey = typeof input.apiKey === "string" ? input.apiKey.trim() : "";
  if (!effectiveKey && input.profileId) {
    const saved = getProfileCredentials(input.profileId);
    if (saved) effectiveKey = saved.apiKey;
  }
  const adapter = getProviderAdapter(input.protocol);
  if (!adapter.listModels) {
    return [];
  }
  return adapter.listModels(
    {
      profile: {
        id: input.profileId || "draft",
        name: "draft",
        protocol: input.protocol,
        baseUrl: input.baseUrl.trim(),
        model: "",
        contextWindow: 128_000,
        maxOutputTokens: 8_192,
        capabilities: {
          streaming: true,
          structuredOutput: "json_object",
          promptCaching: "none",
          reasoning: false,
          vision: false,
        },
        allowLocalhost: input.protocol === "ollama" ? true : Boolean(input.allowLocalhost),
        enabled: true,
      },
      apiKey: effectiveKey,
    },
    signal,
  );
}
