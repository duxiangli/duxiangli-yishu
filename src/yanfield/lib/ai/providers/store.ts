/**
 * A-1 多模型档位持久化、老版单模型配置平滑迁移与密钥隔离存储（服务端专用）
 * - 档位元数据存储在 <dataDir>/ai-profiles.json（严禁写入任何 API Key）；
 * - API Key 严格隔离存储于 secrets/store.ts（ai_profile:<id>），绝不返回前端明文、绝不打入 .yanfield 备份；
 * - 保持 yanfield.db SCHEMA_VERSION = 18 零改动。
 */
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { getDbPath } from "@/lib/db/path";
import { getSettings, listProviders } from "@/lib/repo";
import {
  deleteProviderSecret,
  getProviderSecret,
  setProviderSecret,
} from "@/lib/secrets/store";
import { uid } from "@/lib/ui/cn";
import { findProviderPreset } from "./presets";
import { assertSafeProviderUrl, ProviderGatewayError } from "./security";
import type {
  AiProfilesStatePublic,
  ModelCapabilities,
  ModelProfile,
  ModelProtocol,
  ModelTaskRole,
  ReasoningEffort,
  ResolvedProfileCredentials,
  RoleAssignments,
} from "./types";

interface StoredProfilesFile {
  version: 1;
  profiles: ModelProfile[];
  defaultProfileId: string | null;
  roleAssignments: RoleAssignments;
}

function profilesFilePath(): string {
  return path.join(path.dirname(getDbPath()), "ai-profiles.json");
}

function secretKeyForProfile(profileId: string): string {
  return `ai_profile:${profileId}`;
}

/** 端点等价归一化：协议 + host + 去尾斜杠 pathname；无法解析时退化为去尾斜杠的原串。 */
function normalizeEndpointKey(raw: string): string {
  const trimmed = raw.trim();
  try {
    const url = new URL(trimmed);
    if (url.protocol === "http:" || url.protocol === "https:") {
      return `${url.protocol}//${url.host.toLowerCase()}${url.pathname.replace(/\/+$/, "")}`;
    }
  } catch {
    /* 非 URL 写法按原串比较 */
  }
  return trimmed.replace(/\/+$/, "");
}

export function readProfileApiKey(profile: ModelProfile): string {
  try {
    const direct = getProviderSecret(secretKeyForProfile(profile.id));
    if (direct && direct.trim()) return direct.trim();
  } catch {
    /* ignore unreadable secret here; caller surfaces auth error if needed */
  }
  if (profile.legacyProviderId) {
    try {
      const legacy = getProviderSecret(profile.legacyProviderId);
      if (legacy && legacy.trim()) return legacy.trim();
    } catch {
      /* ignore */
    }
    try {
      const legacyRow = listProviders().find((p) => p.id === profile.legacyProviderId);
      if (legacyRow?.apiKey?.trim()) return legacyRow.apiKey.trim();
    } catch {
      /* ignore */
    }
  }
  return "";
}

function writeStoredFile(state: StoredProfilesFile): void {
  const file = profilesFilePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // 再次确保绝不落盘 hasApiKey 或任何敏感字段
  const sanitized: StoredProfilesFile = {
    version: 1,
    defaultProfileId: state.defaultProfileId,
    roleAssignments: state.roleAssignments,
    profiles: state.profiles.map((p) => {
      const copy = { ...p };
      delete copy.hasApiKey;
      return copy;
    }),
  };
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(sanitized, null, 2)}\n`, "utf8");
  fs.renameSync(tmp, file);
}

function migrateFromLegacyProviders(): StoredProfilesFile {
  const profiles: ModelProfile[] = [];
  let defaultProfileId: string | null = null;
  try {
    const settings = getSettings();
    const legacyProviders = listProviders().filter(
      (p) => p.kind !== "demo" && p.kind !== "harness",
    );
    const wantedProviderId = settings.models?.chat?.providerId;
    const wantedModel = settings.models?.chat?.model;

    for (const p of legacyProviders) {
      const isDeepSeek = p.kind === "deepseek";
      const preset = findProviderPreset(isDeepSeek ? "deepseek" : "custom");
      const firstModel = p.models?.[0];
      const chosenModel =
        p.id === wantedProviderId && wantedModel
          ? wantedModel
          : firstModel?.id || preset?.defaultModel || "deepseek-chat";
      const modelMeta = p.models?.find((m) => m.id === chosenModel) ?? firstModel;
      const profileId = `prof_${p.id}`;
      profiles.push({
        id: profileId,
        name: p.name || (isDeepSeek ? "DeepSeek" : "自定义模型"),
        preset: isDeepSeek ? "deepseek" : "custom",
        protocol: "openai_chat",
        baseUrl: p.baseUrl?.trim() || preset?.baseUrl || "https://api.deepseek.com",
        model: chosenModel,
        contextWindow: modelMeta?.contextWindow && modelMeta.contextWindow > 0 ? modelMeta.contextWindow : 128_000,
        maxOutputTokens: modelMeta?.maxOutputTokens && modelMeta.maxOutputTokens > 0 ? modelMeta.maxOutputTokens : 8_192,
        reasoningEffort: "off",
        capabilities: preset?.capabilities ?? {
          streaming: true,
          structuredOutput: "json_object",
          promptCaching: "implicit_prefix",
          reasoning: isDeepSeek,
          vision: false,
        },
        allowLocalhost: /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])/i.test(p.baseUrl || ""),
        enabled: p.enabled,
        legacyProviderId: p.id,
      });
      if (p.id === wantedProviderId) defaultProfileId = profileId;
    }

    if (!defaultProfileId) {
      defaultProfileId = profiles.find((p) => p.enabled)?.id ?? profiles[0]?.id ?? null;
    }
  } catch {
    /* DB not initialized or empty */
  }

  return {
    version: 1,
    profiles,
    defaultProfileId,
    roleAssignments: {},
  };
}

function readStoredFile(): StoredProfilesFile {
  const file = profilesFilePath();
  if (!fs.existsSync(file)) {
    const migrated = migrateFromLegacyProviders();
    if (migrated.profiles.length > 0) {
      try {
        writeStoredFile(migrated);
      } catch {
        /* read-only or temp env */
      }
    }
    return migrated;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<StoredProfilesFile>;
    const profiles = Array.isArray(parsed.profiles) ? (parsed.profiles as ModelProfile[]) : [];
    const roleAssignments =
      parsed.roleAssignments && typeof parsed.roleAssignments === "object"
        ? (parsed.roleAssignments as RoleAssignments)
        : {};
    return {
      version: 1,
      profiles,
      defaultProfileId: typeof parsed.defaultProfileId === "string" ? parsed.defaultProfileId : null,
      roleAssignments,
    };
  } catch {
    return { version: 1, profiles: [], defaultProfileId: null, roleAssignments: {} };
  }
}

/** 与 legacy maskApiKey 同约定：sk-****abcd；短 key 只给 ****；空 key 空串。 */
function maskProfileApiKey(key: string): string {
  if (!key) return "";
  if (key.length <= 12) return "****";
  return `${key.slice(0, 3)}****${key.slice(-4)}`;
}

function toPublicProfile(profile: ModelProfile): ModelProfile {
  const key = readProfileApiKey(profile);
  return {
    ...profile,
    hasApiKey: key.length > 0,
    apiKeyMasked: maskProfileApiKey(key),
  };
}

export function getAiProfilesState(): AiProfilesStatePublic {
  const state = readStoredFile();
  return {
    profiles: state.profiles.map(toPublicProfile),
    defaultProfileId: state.defaultProfileId,
    roleAssignments: { ...state.roleAssignments },
  };
}

export function getProfileCredentials(profileId: string): ResolvedProfileCredentials | null {
  const state = readStoredFile();
  const profile = state.profiles.find((p) => p.id === profileId);
  if (!profile) return null;
  return {
    profile: toPublicProfile(profile),
    apiKey: readProfileApiKey(profile),
  };
}

export interface UpsertProfileInput {
  id?: string;
  name: string;
  preset?: string;
  protocol: ModelProtocol;
  baseUrl: string;
  model: string;
  models?: string[];
  contextWindow: number;
  maxOutputTokens: number;
  temperature?: number;
  reasoningEffort?: ReasoningEffort;
  capabilities: ModelCapabilities;
  allowLocalhost?: boolean;
  enabled?: boolean;
  apiKey?: string;
  clearApiKey?: boolean;
  setAsDefault?: boolean;
}

function normalizeModelList(primary: string, rawList?: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (val?: string) => {
    const trimmed = typeof val === "string" ? val.trim() : "";
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    out.push(trimmed);
  };
  push(primary);
  if (Array.isArray(rawList)) {
    for (const item of rawList) {
      push(item);
      if (out.length >= 50) break;
    }
  }
  return out;
}

export async function createAiProfile(input: UpsertProfileInput): Promise<AiProfilesStatePublic> {
  const allowLocalhost = input.protocol === "ollama" ? true : Boolean(input.allowLocalhost);
  await assertSafeProviderUrl(input.baseUrl, { protocol: input.protocol, allowLocalhost });

  const state = readStoredFile();
  const id = input.id?.trim() || uid("prof");
  if (state.profiles.some((p) => p.id === id)) {
    throw new ProviderGatewayError("PROFILE_ALREADY_EXISTS", `模型档位 ${id} 已存在`, 409);
  }

  const profile: ModelProfile = {
    id,
    name: input.name.trim(),
    preset: input.preset?.trim() || undefined,
    protocol: input.protocol,
    baseUrl: input.baseUrl.trim(),
    model: input.model.trim(),
    models: normalizeModelList(input.model.trim(), input.models),
    contextWindow: Math.max(1024, Math.round(input.contextWindow)),
    maxOutputTokens: Math.max(64, Math.round(input.maxOutputTokens)),
    ...(typeof input.temperature === "number" && Number.isFinite(input.temperature)
      ? { temperature: input.temperature }
      : {}),
    reasoningEffort: input.reasoningEffort ?? "off",
    capabilities: { ...input.capabilities },
    allowLocalhost,
    enabled: input.enabled !== false,
  };

  if (input.apiKey && input.apiKey.trim()) {
    setProviderSecret(secretKeyForProfile(id), input.apiKey.trim());
  }

  state.profiles.push(profile);
  if (input.setAsDefault || !state.defaultProfileId) {
    state.defaultProfileId = id;
  }
  writeStoredFile(state);
  return getAiProfilesState();
}

export interface PatchProfilesInput {
  profile?: Partial<UpsertProfileInput> & { id: string };
  defaultProfileId?: string | null;
  roleAssignments?: RoleAssignments;
}

export async function patchAiProfiles(input: PatchProfilesInput): Promise<AiProfilesStatePublic> {
  const state = readStoredFile();

  if (input.profile) {
    const idx = state.profiles.findIndex((p) => p.id === input.profile!.id);
    if (idx < 0) {
      throw new ProviderGatewayError("PROFILE_NOT_FOUND", `模型档位 ${input.profile.id} 不存在`, 404);
    }
    const prev = state.profiles[idx];
    const nextProtocol = input.profile.protocol ?? prev.protocol;
    const nextBaseUrl = input.profile.baseUrl !== undefined ? input.profile.baseUrl.trim() : prev.baseUrl;
    const nextAllowLocalhost =
      nextProtocol === "ollama"
        ? true
        : input.profile.allowLocalhost !== undefined
          ? Boolean(input.profile.allowLocalhost)
          : prev.allowLocalhost;

    await assertSafeProviderUrl(nextBaseUrl, {
      protocol: nextProtocol,
      allowLocalhost: nextAllowLocalhost,
    });

    const nextModel = input.profile.model !== undefined ? input.profile.model.trim() : prev.model;
    const nextModels =
      input.profile.models !== undefined
        ? normalizeModelList(nextModel, input.profile.models)
        : prev.models
          ? normalizeModelList(nextModel, prev.models)
          : [nextModel];

    const updated: ModelProfile = {
      ...prev,
      ...(input.profile.name !== undefined ? { name: input.profile.name.trim() } : {}),
      ...(input.profile.preset !== undefined ? { preset: input.profile.preset?.trim() || undefined } : {}),
      protocol: nextProtocol,
      baseUrl: nextBaseUrl,
      model: nextModel,
      models: nextModels,
      ...(input.profile.contextWindow !== undefined
        ? { contextWindow: Math.max(1024, Math.round(input.profile.contextWindow)) }
        : {}),
      ...(input.profile.maxOutputTokens !== undefined
        ? { maxOutputTokens: Math.max(64, Math.round(input.profile.maxOutputTokens)) }
        : {}),
      ...(input.profile.temperature !== undefined ? { temperature: input.profile.temperature } : {}),
      ...(input.profile.reasoningEffort !== undefined ? { reasoningEffort: input.profile.reasoningEffort } : {}),
      ...(input.profile.capabilities !== undefined ? { capabilities: { ...input.profile.capabilities } } : {}),
      allowLocalhost: nextAllowLocalhost,
      ...(input.profile.enabled !== undefined ? { enabled: Boolean(input.profile.enabled) } : {}),
    };
    state.profiles[idx] = updated;

    if (input.profile.clearApiKey) {
      deleteProviderSecret(secretKeyForProfile(updated.id));
    } else if (typeof input.profile.apiKey === "string" && input.profile.apiKey.trim()) {
      setProviderSecret(secretKeyForProfile(updated.id), input.profile.apiKey.trim());
    } else if (normalizeEndpointKey(nextBaseUrl) !== normalizeEndpointKey(prev.baseUrl)) {
      // 换了接口地址却没重填 Key：旧密钥不得跟着新地址发出去（定向窃取），
      // 宁可让该档位暂时无密钥，也不把已存密钥送到未经确认的新目标。
      deleteProviderSecret(secretKeyForProfile(updated.id));
    }
  }

  if (input.defaultProfileId !== undefined) {
    if (input.defaultProfileId !== null && !state.profiles.some((p) => p.id === input.defaultProfileId)) {
      throw new ProviderGatewayError("PROFILE_NOT_FOUND", `默认档位 ${input.defaultProfileId} 不存在`, 404);
    }
    state.defaultProfileId = input.defaultProfileId;
  }

  if (input.roleAssignments !== undefined) {
    const roles: ModelTaskRole[] = ["writing", "extraction", "rewrite", "utility", "audit"];
    for (const role of roles) {
      if (!(role in input.roleAssignments)) continue;
      const val = input.roleAssignments[role];
      if (val === null || val === undefined || val === "") {
        state.roleAssignments[role] = null;
        continue;
      }
      // 兼容旧版纯 profileId 字符串与新版 { profileId, model? } 对象
      const profileId = typeof val === "string" ? val : val.profileId;
      const model = typeof val === "string" ? null : (val.model ?? null);
      const profile = state.profiles.find((p) => p.id === profileId);
      if (!profile) {
        throw new ProviderGatewayError("PROFILE_NOT_FOUND", `任务 ${role} 指定的档位 ${profileId} 不存在`, 404);
      }
      if (model && !(profile.models ?? []).includes(model) && profile.model !== model) {
        throw new ProviderGatewayError("MODEL_NOT_FOUND", `档位 ${profileId} 下不存在模型 ${model}`, 404);
      }
      state.roleAssignments[role] = model ? { profileId, model } : profileId;
    }
  }

  writeStoredFile(state);
  return getAiProfilesState();
}

export function deleteAiProfile(profileId: string): AiProfilesStatePublic {
  const state = readStoredFile();
  const idx = state.profiles.findIndex((p) => p.id === profileId);
  if (idx < 0) {
    throw new ProviderGatewayError("PROFILE_NOT_FOUND", `模型档位 ${profileId} 不存在`, 404);
  }
  state.profiles.splice(idx, 1);
  try {
    deleteProviderSecret(secretKeyForProfile(profileId));
  } catch {
    /* ignore */
  }
  if (state.defaultProfileId === profileId) {
    state.defaultProfileId = state.profiles.find((p) => p.enabled)?.id ?? state.profiles[0]?.id ?? null;
  }
  for (const role of Object.keys(state.roleAssignments) as ModelTaskRole[]) {
    const assigned = state.roleAssignments[role];
    const assignedProfileId = typeof assigned === "string" ? assigned : assigned?.profileId;
    if (assignedProfileId === profileId) {
      state.roleAssignments[role] = null;
    }
  }
  writeStoredFile(state);
  return getAiProfilesState();
}
