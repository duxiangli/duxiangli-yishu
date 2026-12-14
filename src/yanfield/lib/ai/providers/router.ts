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
  ModelCatalogResult,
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
    if (!isUsableCredentials(creds)) {
      // 用户手动指定的档位不可用（不存在 / 未启用 / 缺可用密钥）时**绝不静默回落到其他厂商**：
      // 那会让作者以为在用 A 家模型，实际内容却被送到 B 家（隐私与计费双重事故）。直接抛可读错误。
      if (decodedExplicit && candidate.id === decodedExplicit.profileId) {
        throw new ProviderGatewayError(
          "EXPLICIT_PROFILE_UNUSABLE",
          "手动指定的模型档位不可用（不存在、未启用或缺少可用密钥），已拒绝静默切换到其他服务商",
          400,
        );
      }
      continue;
    }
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
 * 端点等价判定：协议 + host（含端口）+ 去尾斜杠的 pathname 必须完全一致。
 * 用于「复用 Vault 里已存密钥」前的强校验，防止表单把密钥定向送到攻击者地址。
 */
export function sameProviderEndpoint(a: string, b: string): boolean {
  const normalize = (raw: string): string | null => {
    try {
      const url = new URL(raw.trim());
      if (url.protocol !== "http:" && url.protocol !== "https:") return null;
      return `${url.protocol}//${url.host.toLowerCase()}${url.pathname.replace(/\/+$/, "")}`;
    } catch {
      return null;
    }
  };
  const left = normalize(a);
  const right = normalize(b);
  return left !== null && left === right;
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
    if (saved) {
      // 复用 Vault 密钥前必须确认目标地址就是该档位保存的地址：
      // 否则任何人只要知道 profileId，就能把已存 API Key 定向发到自己的服务器。
      if (!sameProviderEndpoint(input.baseUrl, saved.profile.baseUrl)) {
        throw new ProviderGatewayError(
          "PROFILE_BASE_URL_MISMATCH",
          "接口地址与已保存档位不一致，拒绝复用已保存的密钥",
          400,
        );
      }
      effectiveKey = saved.apiKey;
    }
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

/* ------------------------------ 模型目录（实时 vs 回退） ------------------------------ */

/** 去重（按 id）并按 created 降序（较新在前）；无 created 时保持上游原始顺序。 */
export function normalizeModelList(models: ProviderModelInfo[]): ProviderModelInfo[] {
  const seen = new Set<string>();
  const out: ProviderModelInfo[] = [];
  for (const item of Array.isArray(models) ? models : []) {
    const id = typeof item?.id === "string" ? item.id.trim() : "";
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({ ...item, id, label: item.label ?? id });
  }
  if (out.some((m) => typeof m.created === "number")) {
    out.sort((a, b) => Number(b.created ?? 0) - Number(a.created ?? 0) || a.id.localeCompare(b.id));
  }
  return out;
}

/** 适配器抛出的错误信息已在上游脱敏（不含 Key），这里只做长度裁剪与状态提取。 */
function describeUpstream(error: unknown): { status?: number; reason: string } {
  const shaped = error as { status?: unknown; message?: unknown };
  const status = typeof shaped?.status === "number" ? shaped.status : undefined;
  const reason = typeof shaped?.message === "string" ? shaped.message : String(error);
  return { ...(status !== undefined ? { status } : {}), reason: reason.replace(/\s+/g, " ").slice(0, 300) };
}

/**
 * 表单草稿态模型目录：上游成功 → source="live" 且原样透传（去重/按 created 排序）；
 * 任何失败（401/404/网络/不支持枚举）→ source="fallback"，models 为空并带脱敏原因，
 * 绝不把预设列表伪装成「在线拉取结果」。
 */
export async function listAdhocModelCatalog(
  input: {
    protocol: ModelProtocol;
    baseUrl: string;
    apiKey?: string;
    profileId?: string;
    allowLocalhost?: boolean;
  },
  signal?: AbortSignal,
): Promise<ModelCatalogResult> {
  try {
    const models = await listAdhocModels(input, signal);
    return { models: normalizeModelList(models), source: "live" };
  } catch (error) {
    // 「地址与已存档位不一致」是拒绝复用密钥的安全裁决，必须原样抛给路由层返回 400，
    // 绝不能被降级成 fallback 目录（否则前端只看到「拉取失败」而不知道密钥已被拒绝复用）。
    if (error instanceof ProviderGatewayError && error.code === "PROFILE_BASE_URL_MISMATCH") throw error;
    return { models: [], source: "fallback", upstream: describeUpstream(error) };
  }
}

/** 已保存档位的模型目录，契约与 listAdhocModelCatalog 一致。 */
export async function listProfileModelCatalog(
  profileId: string,
  signal?: AbortSignal,
): Promise<ModelCatalogResult> {
  try {
    const models = await listProfileModels(profileId, signal);
    return { models: normalizeModelList(models), source: "live" };
  } catch (error) {
    return { models: [], source: "fallback", upstream: describeUpstream(error) };
  }
}
