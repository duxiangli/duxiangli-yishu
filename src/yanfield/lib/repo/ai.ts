/**
 * AI 侧仓储：对话会话与消息、模型服务、提示词预设、应用设置与 AI 日志。
 */
import { builtinAiPricing } from "../ai/deepseek-pricing";
import { normalizeProviderKind } from "../ai/provider-kind";
import { chatTitleFromMessage, isDefaultChatTitle } from "../chat-title";
import { all, get, nowIso, parseJson, run, toJson, tx, type Row } from "../db";
import { unifyModelSettings } from "../model-settings";
import { decodeSecret } from "../secrets";
import { forgetProviderApiKey, providerApiKey, rememberProviderApiKey } from "../secrets/provider-credentials";
import { redactSecrets } from "../security/redact";
import { DEFAULT_APP_SETTINGS, MAX_CONTEXT_BUDGET, MAX_OUTPUT_TOKENS } from "../types";
import type {
  AiFeature,
  AiLog,
  AiLogStatus,
  AiUsage,
  AppSettings,
  ChatMessage,
  ChatSession,
  ID,
  ModelOption,
  PromptPreset,
  ProviderConfig,
  ProviderKind,
} from "../types";
import { uid } from "../ui/cn";
import { makeTable, must, s } from "./shared";

/* ============================== 表描述 ============================== */

const sessions = makeTable<ChatSession>({
  table: "chat_sessions",
  fields: ["id", "novelId", "chapterId", "title", "agentId", "mode", "createdAt", "updatedAt"],
  writable: ["title", "agentId", "mode", "chapterId"],
  nullableText: ["chapterId"],
  fallbacks: { agentId: "supervisor", mode: "chat" },
  readers: {
    title: (raw, row) => {
      const stored = s(raw);
      return isDefaultChatTitle(stored)
        ? chatTitleFromMessage(s(row.first_user_content)) || "新对话"
        : stored;
    },
    mode: (raw) => (s(raw) === "collaborate" ? "collaborate" : "chat"),
  },
});

const messages = makeTable<ChatMessage>({
  table: "chat_messages",
  fields: [
    "id", "sessionId", "role", "content", "actions", "status", "provider", "model", "usage",
    "error", "createdAt",
  ],
  writable: ["content", "actions", "status", "usage", "error"],
  json: ["actions", "usage"],
  fallbacks: { status: "complete", usage: null },
  readers: {
    role: (raw) => (s(raw) === "assistant" ? "assistant" : "user"),
  },
  timestamps: false,
});

const providers = makeTable<ProviderConfig>({
  table: "providers",
  fields: ["id", "name", "kind", "baseUrl", "apiKey", "models", "enabled", "createdAt", "updatedAt"],
  writable: ["name", "kind", "baseUrl", "apiKey", "models", "enabled"],
  json: ["models"],
  flags: ["enabled"],
  readers: {
    kind: (raw) => normalizeProviderKind(raw),
    apiKey: (raw, row) =>
      providerApiKey(s(row.id), decodeSecret(s(raw)), {
        kind: normalizeProviderKind(row.kind),
        baseUrl: s(row.base_url),
      }),
  },
});

const presets = makeTable<PromptPreset>({
  table: "prompt_presets",
  fields: [
    "id", "novelId", "feature", "name", "systemPrompt", "userTemplate", "temperature",
    "modelRole", "isBuiltin", "enabled", "updatedAt",
  ],
  writable: ["name", "systemPrompt", "userTemplate", "temperature", "modelRole", "enabled", "novelId"],
  flags: ["isBuiltin", "enabled"],
  numbers: ["temperature"],
  nullableText: ["novelId"],
  fallbacks: { feature: "chat", modelRole: "chat", temperature: 0.8 },
  readers: {
    modelRole: (raw) => (s(raw, "chat") === "prose" ? "prose" : "chat"),
  },
});

const logs = makeTable<AiLog>({
  table: "ai_logs",
  fields: [
    "id", "novelId", "chapterId", "feature", "provider", "model", "promptTokens",
    "cachedInputTokens", "cacheReportedInputTokens", "completionTokens", "latencyMs", "status",
    "error", "promptPreview", "responsePreview", "createdAt",
  ],
  nullableText: ["novelId", "chapterId"],
  numbers: [
    "promptTokens", "cachedInputTokens", "cacheReportedInputTokens", "completionTokens", "latencyMs",
  ],
  fallbacks: { status: "ok" },
  timestamps: false,
});

/* ============================== 对话 ============================== */

function querySessions(whereSql: string, params: unknown[]): Row[] {
  return all<Row>(
    `WITH first_user AS (
       SELECT session_id, content FROM (
         SELECT session_id, content,
           ROW_NUMBER() OVER (PARTITION BY session_id ORDER BY created_at, rowid) AS rn
         FROM chat_messages
         WHERE role = 'user' AND trim(content) <> ''
       ) WHERE rn = 1
     )
     SELECT s.*, f.content AS first_user_content
     FROM chat_sessions s
     LEFT JOIN first_user f ON f.session_id = s.id
     ${whereSql}`,
    params,
  );
}

export function listChatSessions(novelId: ID): ChatSession[] {
  return sessions.decodeMany(querySessions("WHERE s.novel_id = ? ORDER BY s.updated_at DESC", [novelId]));
}

export function getChatSession(id: ID): ChatSession | undefined {
  const rows = querySessions("WHERE s.id = ? LIMIT 1", [id]);
  return rows.length > 0 ? sessions.decode(rows[0]) : undefined;
}

type ChatSessionDraft = {
  title?: string;
  mode?: ChatSession["mode"];
  chapterId?: ID | null;
  agentId?: ChatSession["agentId"];
};

export function createChatSession(novelId: ID, input: ChatSessionDraft = {}): ChatSession {
  const stamp = nowIso();
  const { agentId = "supervisor", mode = "chat", title = "新对话", chapterId = null } = input;
  const session: ChatSession = {
    id: uid("chat"),
    title,
    agentId,
    mode,
    chapterId,
    novelId,
    createdAt: stamp,
    updatedAt: stamp,
  };
  sessions.insert(session);
  return session;
}

export function updateChatSession(id: ID, data: Partial<ChatSession>): ChatSession {
  sessions.update(id, data);
  return must(getChatSession(id), `chat session not found: ${id}`);
}

export function deleteChatSession(id: ID): void {
  sessions.delete(id);
}

export function listMessages(sessionId: ID): ChatMessage[] {
  return messages.where("session_id = ?", [sessionId], "created_at, rowid");
}

type MessageCursorPage = { items: ChatMessage[]; hasMore: boolean; beforeId: ID | null };

export function listMessagesPage(
  sessionId: ID,
  beforeId: ID | null,
  limit: number,
): MessageCursorPage | null {
  const cursor = beforeId
    ? get<{ rid: number }>("SELECT rowid AS rid FROM chat_messages WHERE id = ? AND session_id = ?", [beforeId, sessionId])
    : undefined;
  if (beforeId && !cursor) return null;
  const take = limit + 1;
  const bound = cursor ? cursor.rid : Number.MAX_SAFE_INTEGER;
  const rows = all<Row>(
    "SELECT * FROM chat_messages WHERE rowid < ? AND session_id = ? ORDER BY rowid DESC LIMIT ?",
    [bound, sessionId, take],
  );
  const hasMore = rows.length > limit;
  const items = messages.decodeMany(rows.slice(0, limit)).reverse();
  return { items, hasMore, beforeId: items[0]?.id ?? null };
}

type MessageHistoryPage = { items: ChatMessage[]; hasMore: boolean };

export function listChatHistoryPage(sessionId: ID, limit: number): MessageHistoryPage {
  const rows = all<Row>(
    `SELECT * FROM chat_messages
     WHERE session_id = ? AND trim(content) <> '' AND status IN ('streaming', 'complete')
       AND role IN ('assistant', 'user')
     ORDER BY rowid DESC LIMIT ?`,
    [sessionId, limit + 1],
  );
  const hasMore = rows.length > limit;
  return { items: messages.decodeMany(rows.slice(0, limit)).reverse(), hasMore };
}

type ChatMessageDraft = {
  content?: string;
  role: "user" | "assistant";
  model?: string;
  provider?: string;
  usage?: AiUsage | null;
  error?: string;
  status?: ChatMessage["status"];
  actions?: ChatMessage["actions"];
};

export function addMessage(sessionId: ID, input: ChatMessageDraft): ChatMessage {
  const stamp = nowIso();
  const {
    role,
    content = "",
    actions = [],
    status = "complete",
    provider = "",
    model = "",
    usage = null,
    error = "",
  } = input;
  const message: ChatMessage = {
    id: uid("msg"),
    createdAt: stamp,
    sessionId,
    role,
    status,
    content,
    actions,
    provider,
    model,
    usage,
    error,
  };
  messages.insert(message);
  const generatedTitle = role === "user" ? chatTitleFromMessage(message.content) : "";
  const current = get<{ title: unknown }>("SELECT title FROM chat_sessions WHERE id = ?", [sessionId]);
  if (!current) return message;
  const storedTitle = s(current.title);
  const nextTitle = generatedTitle && isDefaultChatTitle(storedTitle) ? generatedTitle : storedTitle;
  sessions.update(sessionId, { title: nextTitle }, { touch: stamp });
  return message;
}

export function updateMessage(id: ID, data: Partial<ChatMessage>): ChatMessage {
  messages.update(id, data);
  return must(messages.byId(id), `message not found: ${id}`);
}

export function deleteMessage(sessionId: ID, id: ID): boolean {
  const existing = messages.byId(id);
  if (!existing || existing.sessionId !== sessionId) return false;
  messages.delete(id);
  return true;
}

/* ============================== 模型 Provider ============================== */

export function listProviders(): ProviderConfig[] {
  return providers.list("created_at");
}

export function getProvider(id: ID): ProviderConfig | undefined {
  return providers.byId(id);
}

type ProviderDraft = Partial<ProviderConfig> & { name: string; kind?: ProviderKind };

export function createProvider(input: ProviderDraft): ProviderConfig {
  const stamp = nowIso();
  const { name, kind, baseUrl = "", apiKey = "", models = [], enabled = true } = input;
  const provider: ProviderConfig = {
    id: uid("prov"),
    createdAt: stamp,
    updatedAt: stamp,
    name,
    kind: normalizeProviderKind(kind),
    baseUrl,
    apiKey,
    models,
    enabled,
  };
  if (provider.apiKey) rememberProviderApiKey(provider.id, provider.apiKey);
  try {
    providers.insert({ ...provider, apiKey: "" });
  } catch (error) {
    forgetProviderApiKey(provider.id);
    throw error;
  }
  return provider;
}

export function updateProvider(id: ID, data: Partial<ProviderConfig>): ProviderConfig {
  const payload = { ...data };
  // 空字符串表示保持原 Key 不变。
  if (payload.apiKey) {
    must(getProvider(id), `provider not found: ${id}`);
    rememberProviderApiKey(id, payload.apiKey);
    payload.apiKey = "";
  } else {
    delete payload.apiKey;
  }
  providers.update(id, payload);
  return must(getProvider(id), `provider not found: ${id}`);
}

export function deleteProvider(id: ID): void {
  providers.delete(id);
  forgetProviderApiKey(id);
}

/* ============================== 提示词预设 ============================== */

export function listPresets(novelId?: ID): PromptPreset[] {
  if (novelId) {
    return presets.where("novel_id IS NULL OR novel_id = ?", [novelId], "is_builtin DESC, name");
  }
  return presets.list("is_builtin DESC, name");
}

export function getPreset(id: ID): PromptPreset | undefined {
  return presets.byId(id);
}

type PresetDraft = Partial<PromptPreset> & { feature: AiFeature; name: string };

export function upsertPreset(input: PresetDraft): PromptPreset {
  const stamp = nowIso();
  const existing = input.id ? getPreset(input.id) : undefined;
  if (existing) {
    presets.update(existing.id, input);
    return getPreset(existing.id)!;
  }
  const preset: PromptPreset = {
    id: uid("preset"),
    updatedAt: stamp,
    isBuiltin: input.isBuiltin ?? false,
    enabled: input.enabled ?? true,
    modelRole: input.modelRole ?? "chat",
    temperature: input.temperature ?? 0.8,
    userTemplate: input.userTemplate ?? "",
    systemPrompt: input.systemPrompt ?? "",
    name: input.name,
    feature: input.feature,
    novelId: input.novelId ?? null,
  };
  presets.insert(preset);
  return preset;
}

export function deletePreset(id: ID): void {
  presets.deleteWhere("id = ? AND is_builtin = 0", [id]);
}

type BuiltinPresetSeed = Omit<PromptPreset, "id" | "updatedAt" | "novelId">;

const presetKey = (feature: string, name: string): string => `${feature}\u0000${name}`;

/** 把内置预设写入数据库；新增则插入，文案变更时同步（界面不可编辑内置预设）。 */
export function ensureBuiltinPresets(defs: BuiltinPresetSeed[]): void {
  const indexed = new Map<string, PromptPreset>();
  for (const item of listPresets()) {
    if (item.isBuiltin && item.novelId === null) indexed.set(presetKey(item.feature, item.name), item);
  }
  tx(() => {
    for (const def of defs) {
      const now = nowIso();
      const prior = indexed.get(presetKey(def.feature, def.name));
      if (!prior) {
        presets.insert({
          id: uid("preset"),
          updatedAt: now,
          enabled: def.enabled,
          isBuiltin: true,
          modelRole: def.modelRole,
          temperature: def.temperature,
          userTemplate: def.userTemplate,
          systemPrompt: def.systemPrompt,
          name: def.name,
          feature: def.feature,
          novelId: null,
        });
        continue;
      }
      const patch = {
        modelRole: def.modelRole,
        temperature: def.temperature,
        userTemplate: def.userTemplate,
        systemPrompt: def.systemPrompt,
      };
      const same =
        prior.modelRole === patch.modelRole &&
        prior.temperature === patch.temperature &&
        prior.userTemplate === patch.userTemplate &&
        prior.systemPrompt === patch.systemPrompt;
      if (same) continue;
      presets.updateWhere(patch, "is_builtin = 1 AND id = ?", [prior.id], { touch: now });
    }
  });
}

/* ============================== 设置 ============================== */

const SETTINGS_KEY = "app";

const overlay = <T extends object>(base: T, storedPart: unknown): T => ({
  ...base,
  ...(((storedPart as object | null | undefined) ?? {}) as Partial<T>),
});

const booleanOr = (value: unknown, fallback: boolean): boolean =>
  typeof value === "boolean" ? value : fallback;

const boundedInteger = (value: unknown, fallback: number, min: number, max: number): number =>
  typeof value === "number" && Number.isFinite(value)
    ? Math.min(max, Math.max(min, Math.round(value)))
    : fallback;

export function getSettings(): AppSettings {
  const row = get<{ value: string }>("SELECT value FROM app_settings WHERE key = ?", [SETTINGS_KEY]);
  const stored = row ? parseJson<Partial<AppSettings>>(row.value, {}) : {};
  const base = DEFAULT_APP_SETTINGS;
  const merged: AppSettings = {
    ...overlay(base, stored),
    defaultContext: overlay(base.defaultContext, stored.defaultContext),
    models: unifyModelSettings(stored.models ?? base.models),
    aiPricing: overlay(base.aiPricing, stored.aiPricing),
    rag: overlay(base.rag, stored.rag),
    styleDna: overlay(base.styleDna, stored.styleDna),
    memes: overlay(base.memes, stored.memes),
    goldenSnippets: Array.isArray(stored.goldenSnippets) ? stored.goldenSnippets : [],
    memoryAutoExtractOnLeave: booleanOr(stored.memoryAutoExtractOnLeave, false),
    memoryAutoExtractMinCharDelta: boundedInteger(stored.memoryAutoExtractMinCharDelta, 150, 50, 2000),
  };
  const context = merged.defaultContext;
  context.contextBudget = Math.min(context.contextBudget, MAX_CONTEXT_BUDGET);
  context.maxTokens = Math.min(context.maxTokens, MAX_OUTPUT_TOKENS);
  return merged;
}

/** 实际生效的 AI 单价：用户显式填写优先；全 0 时按内置提示价目表取当前时段价格。 */
export function getEffectiveAiPricing(settings: AppSettings = getSettings()): AppSettings["aiPricing"] {
  const pricing = settings.aiPricing;
  const { inputPerMillion, outputPerMillion } = pricing;
  const configured = inputPerMillion > 0 || outputPerMillion > 0 || (pricing.cachedInputPerMillion ?? 0) > 0;
  if (configured) return pricing;
  const slot = settings.models.chat;
  const provider = slot.providerId ? getProvider(slot.providerId) : undefined;
  if (!provider || !["deepseek", "harness"].includes(provider.kind)) return pricing;
  const modelId = slot.model || provider.models[0]?.id || "";
  return builtinAiPricing(modelId) ?? pricing;
}

export function saveSettings(patchIn: Partial<AppSettings>): AppSettings {
  const next: AppSettings = { ...getSettings(), ...patchIn };
  next.models = unifyModelSettings(next.models);
  run(
    "INSERT INTO app_settings (value, key, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET updated_at = excluded.updated_at, value = excluded.value",
    [toJson(next), SETTINGS_KEY, nowIso()],
  );
  return next;
}

/* ============================== AI 日志 ============================== */

type AiLogInput = {
  feature: AiFeature;
  provider: string;
  model: string;
  novelId?: ID | null;
  chapterId?: ID | null;
  latencyMs?: number;
  status?: AiLogStatus;
  error?: string;
  promptPreview?: string;
  responsePreview?: string;
  cachedInputTokens?: number;
  cacheReportedInputTokens?: number;
  promptTokens?: number;
  completionTokens?: number;
};

export function addAiLog(input: AiLogInput): void {
  const secrets = [process.env.DEEPSEEK_API_KEY];
  const stamp = nowIso();
  const {
    feature,
    provider,
    model,
    novelId = null,
    chapterId = null,
    latencyMs = 0,
    status = "ok",
    error = "",
    promptPreview = "",
    responsePreview = "",
    cachedInputTokens = 0,
    cacheReportedInputTokens = 0,
    promptTokens = 0,
    completionTokens = 0,
  } = input;
  logs.insert({
    id: uid("log"),
    createdAt: stamp,
    feature,
    provider,
    model,
    novelId,
    chapterId,
    responsePreview: redactSecrets(responsePreview, secrets).slice(0, 800),
    promptPreview: redactSecrets(promptPreview, secrets).slice(0, 800),
    error: redactSecrets(error, secrets),
    status,
    latencyMs,
    completionTokens,
    cacheReportedInputTokens,
    cachedInputTokens,
    promptTokens,
  });
}

export function listAiLogs(limit = 50): AiLog[] {
  return logs.list("created_at DESC", limit);
}
