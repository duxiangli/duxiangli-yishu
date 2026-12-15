/**
 * 设置 PATCH 的深度合并与数值收敛。
 *
 * `repo.saveSettings` 只做浅合并，所以这里按「标量调参器 / 枚举表 / 分区合并器」
 * 三层声明式结构，把入参合并到现有设置上，避免重复模板与漏合并。
 */
import { ApiError } from "@/lib/api-utils";
import { MAX_CONTEXT_BUDGET, MAX_OUTPUT_TOKENS } from "@/lib/types";
import { unifyModelSettings } from "@/lib/model-settings";
import type {
  AgentId,
  AgentPersonaOverride,
  AiPricing,
  AppSettings,
  ContextConfig,
  GoldenSnippet,
  MemeConfig,
  RagConfig,
  StyleDnaConfig,
} from "@/lib/types";
import { AGENT_IDS, isObject, pickEnum, pickFields, type FieldSpec, type Json } from "./http";

type Models = AppSettings["models"];
type CustomAgent = AppSettings["customAgent"];
type AgentOverrides = AppSettings["agentOverrides"];

const fail = (message: string): never => {
  throw new ApiError(message, 400);
};

const objectOrFail = (value: unknown, message: string): Json => {
  if (!isObject(value)) fail(message);
  return value as Json;
};

const integerRange = (value: number, low: number, high: number): number =>
  Math.min(high, Math.max(low, Math.round(value)));

const decimalRange = (value: number, low: number, high: number): number =>
  Math.min(high, Math.max(low, Math.round(value * 100) / 100));

const round4 = (value: number): number => Math.round(value * 10000) / 10000;

const WEIGHT_CHOICES = [300, 400, 500, 600] as const;
const closestWeight = (value: number): number =>
  WEIGHT_CHOICES.reduce((best, weight) => (Math.abs(weight - value) < Math.abs(best - value) ? weight : best));

/* ------------------------------ 标量字段 ------------------------------ */

const SCALAR_SPEC = Object.fromEntries(
  [
    ["editorFontSize", "num"],
    ["editorLineHeight", "num"],
    ["editorFontWeight", "num"],
    ["editorLetterSpacing", "num"],
    ["paragraphSpacing", "num"],
    ["pagePaddingX", "num"],
    ["pagePaddingY", "num"],
    ["maxContentWidth", "num"],
    ["firstLineIndent", "bool"],
    ["autoSave", "bool"],
    ["autoSaveDelayMs", "num"],
    ["typewriterMode", "bool"],
    ["focusMode", "bool"],
    ["showStatusBar", "bool"],
    ["showInlineHints", "bool"],
    ["motionEnabled", "bool"],
    ["dailyWordGoal", "num"],
    ["standaloneSetupCompleted", "bool"],
    ["memoryAutoExtractOnLeave", "bool"],
    ["memoryAutoExtractMinCharDelta", "num"],
  ] as const,
) as FieldSpec;

const SCALAR_TUNERS: Readonly<Record<string, (value: number) => number>> = {
  editorFontSize: (value) => integerRange(value, 12, 36),
  editorLineHeight: (value) => decimalRange(value, 1.2, 3),
  editorFontWeight: closestWeight,
  editorLetterSpacing: (value) => decimalRange(value, 0, 0.1),
  paragraphSpacing: (value) => integerRange(value, 0, 40),
  pagePaddingX: (value) => integerRange(value, 16, 160),
  pagePaddingY: (value) => integerRange(value, 16, 160),
  maxContentWidth: (value) => {
    const width = integerRange(value, 0, 1100);
    return width === 0 ? 0 : Math.max(620, width);
  },
  autoSaveDelayMs: (value) => integerRange(value, 200, 10000),
  dailyWordGoal: (value) => integerRange(value, 0, 100000),
  memoryAutoExtractMinCharDelta: (value) => integerRange(value, 50, 2000),
};

const ENUM_FIELDS = [
  ["theme", ["light", "dark", "system"], "主题"],
  ["proseFont", ["serif", "sans"], "正文字体"],
  ["uiFont", ["standard", "large", "xlarge"], "界面字号"],
] as const;

/* ------------------------------ 分区合并器 ------------------------------ */

const CONTEXT_FLAGS = [
  "includeNovelOutline",
  "includeVolumeOutline",
  "includeChapterBlueprint",
  "includeArchives",
  "includeCharacters",
  "includeWorld",
  "includeForeshadows",
  "includeStyleGuide",
  "includeSelection",
] as const;
const CONTEXT_NUMBERS = ["includeChapterSummaries", "archiveDepth", "contextBudget", "maxTokens"] as const;
const SUMMARY_MODES = ["summary", "tail"] as const;
const CHARACTER_DETAILS = ["brief", "standard", "full"] as const;

function readContext(base: ContextConfig, incoming: unknown): ContextConfig {
  const source = objectOrFail(incoming, "defaultContext 必须是对象");
  const merged: Record<string, unknown> = { ...base };
  for (const flag of CONTEXT_FLAGS) {
    const value = source[flag];
    if (value === undefined) continue;
    if (typeof value !== "boolean") fail(`defaultContext.${flag} 必须是布尔值`);
    merged[flag] = value;
  }
  for (const field of CONTEXT_NUMBERS) {
    const raw = source[field];
    if (raw === undefined) continue;
    const amount = Number(raw);
    if (!Number.isFinite(amount) || amount < 0) fail(`defaultContext.${field} 必须是非负数字`);
    if (field === "contextBudget" && amount > MAX_CONTEXT_BUDGET) {
      fail(`上下文预算最多 ${MAX_CONTEXT_BUDGET} tokens`);
    }
    if (field === "maxTokens" && amount > MAX_OUTPUT_TOKENS) {
      fail(`单次输出上限最多 ${MAX_OUTPUT_TOKENS} tokens`);
    }
    merged[field] = Math.floor(amount);
  }
  if (source.customInstruction !== undefined) {
    if (typeof source.customInstruction !== "string") fail("defaultContext.customInstruction 必须是字符串");
    merged.customInstruction = source.customInstruction;
  }
  const summaryMode = pickEnum(source, "chapterSummaryMode", SUMMARY_MODES, "defaultContext.chapterSummaryMode");
  if (summaryMode !== undefined) merged.chapterSummaryMode = summaryMode;
  const detail = pickEnum(source, "characterDetail", CHARACTER_DETAILS, "defaultContext.characterDetail");
  if (detail !== undefined) merged.characterDetail = detail;
  return merged as unknown as ContextConfig;
}

function readModels(base: Models, incoming: unknown): Models {
  const source = objectOrFail(incoming, "models 必须是对象");
  const merged: Models = { chat: { ...base.chat }, prose: { ...base.prose } };
  for (const slot of ["chat", "prose"] as const) {
    const slotValue = source[slot];
    if (slotValue === undefined) continue;
    if (!isObject(slotValue)) fail(`models.${slot} 必须是对象`);
    const slotObject = slotValue as Json;
    if (slotObject.providerId !== undefined) {
      const providerId = slotObject.providerId;
      if (providerId !== null && typeof providerId !== "string") {
        fail(`models.${slot}.providerId 必须是字符串或 null`);
      }
      merged[slot].providerId = providerId as string | null;
    }
    if (slotObject.model !== undefined) {
      if (typeof slotObject.model !== "string") fail(`models.${slot}.model 必须是字符串`);
      merged[slot].model = (slotObject.model as string).trim();
    }
  }
  if (source.chat !== undefined) return unifyModelSettings({ ...merged, prose: merged.chat });
  if (source.prose !== undefined) return unifyModelSettings({ ...merged, chat: merged.prose });
  return unifyModelSettings(merged);
}

const CUSTOM_AGENT_KEYS = ["name", "role", "persona", "greeting"] as const;

function readCustomAgent(base: CustomAgent, incoming: unknown): CustomAgent {
  const source = objectOrFail(incoming, "customAgent 必须是对象");
  const merged: Record<string, string> = { ...base };
  for (const key of CUSTOM_AGENT_KEYS) {
    const value = source[key];
    if (value === undefined) continue;
    if (typeof value !== "string") fail(`customAgent.${key} 必须是字符串`);
    merged[key] = value as string;
  }
  return merged as CustomAgent;
}

const OVERRIDE_FIELDS = ["name", "role", "description", "greeting", "instructions"] as const;
const OVERRIDE_LIMIT = 500;

function readOneOverride(current: AgentPersonaOverride, source: Json, agentId: AgentId): AgentPersonaOverride {
  const next: Record<string, unknown> = { ...current };
  for (const key of OVERRIDE_FIELDS) {
    const value = source[key];
    if (value === undefined) continue;
    if (typeof value !== "string") fail(`agentOverrides.${agentId}.${key} 必须是字符串`);
    const normalized = (value as string).trim().slice(0, OVERRIDE_LIMIT);
    if (normalized) next[key] = normalized;
    else delete next[key];
  }
  return next as AgentPersonaOverride;
}

function readOverrides(base: AgentOverrides, incoming: unknown): AgentOverrides {
  const source = objectOrFail(incoming, "agentOverrides 必须是对象");
  const merged: AgentOverrides = { ...base };
  for (const [rawId, entry] of Object.entries(source)) {
    if (!AGENT_IDS.includes(rawId as AgentId)) fail(`agentOverrides.${rawId} 不是有效的智能体 id`);
    if (!isObject(entry)) fail(`agentOverrides.${rawId} 必须是对象`);
    const id = rawId as AgentId;
    const combined = readOneOverride(merged[id] ?? {}, entry as Json, id);
    if (Object.keys(combined).length > 0) merged[id] = combined;
    else delete merged[id];
  }
  return merged;
}

const PRICING_FIELDS = ["inputPerMillion", "outputPerMillion", "cachedInputPerMillion"] as const;

function readPricing(base: AiPricing, incoming: unknown): AiPricing {
  const source = objectOrFail(incoming, "aiPricing 必须是对象");
  const merged: Record<string, unknown> = { ...base };
  for (const key of PRICING_FIELDS) {
    const raw = source[key];
    if (raw === undefined) continue;
    if (key === "cachedInputPerMillion" && raw === null) {
      delete merged.cachedInputPerMillion;
      continue;
    }
    const amount = Number(raw);
    if (!Number.isFinite(amount) || amount < 0 || amount > 100000) {
      fail(`aiPricing.${key} 必须是 0 到 100000 之间的数字`);
    }
    merged[key] = round4(amount);
  }
  return merged as unknown as AiPricing;
}

function readRag(base: RagConfig, incoming: unknown): RagConfig {
  const source = objectOrFail(incoming, "rag 必须是对象");
  const merged: RagConfig = { ...base };
  if (source.enabled !== undefined) {
    if (typeof source.enabled !== "boolean") fail("rag.enabled 必须是布尔值");
    merged.enabled = source.enabled as boolean;
  }
  if (source.providerId !== undefined) {
    if (source.providerId !== null && typeof source.providerId !== "string") {
      fail("rag.providerId 必须是字符串或 null");
    }
    merged.providerId = source.providerId as string | null;
  }
  if (source.model !== undefined) {
    if (typeof source.model !== "string") fail("rag.model 必须是字符串");
    merged.model = (source.model as string).trim().slice(0, 200);
  }
  if (source.topK !== undefined) {
    const value = Number(source.topK);
    if (!Number.isInteger(value) || value < 1 || value > 20) fail("rag.topK 必须是 1 至 20");
    merged.topK = value;
  }
  return merged;
}

function readStyleDna(base: StyleDnaConfig, incoming: unknown): StyleDnaConfig {
  const source = objectOrFail(incoming, "styleDna 必须是对象");
  const merged: StyleDnaConfig = { ...base };
  if (source.summary !== undefined) {
    if (typeof source.summary !== "string") fail("styleDna.summary 必须是字符串");
    merged.summary = (source.summary as string).trim().slice(0, 4000);
  }
  if (source.forbiddenWords !== undefined) {
    const words = source.forbiddenWords;
    if (!Array.isArray(words) || words.length > 200 || words.some((word) => typeof word !== "string")) {
      fail("styleDna.forbiddenWords 格式不正确");
    }
    merged.forbiddenWords = [
      ...new Set((words as string[]).map((word) => word.trim().slice(0, 100)).filter((word) => word.length > 0)),
    ];
  }
  return merged;
}

const MEME_INTENSITIES = ["light", "medium", "heavy"] as const;
const MEME_ADAPTATIONS = ["auto", "direct", "adapted"] as const;

function readMemes(base: MemeConfig, incoming: unknown): MemeConfig {
  const source = objectOrFail(incoming, "memes 必须是对象");
  const merged: MemeConfig = { ...base };
  if (source.enabled !== undefined) {
    if (typeof source.enabled !== "boolean") fail("memes.enabled 必须是布尔值");
    merged.enabled = source.enabled as boolean;
  }
  if (source.defaultIntensity !== undefined) {
    if (!MEME_INTENSITIES.includes(source.defaultIntensity as (typeof MEME_INTENSITIES)[number])) {
      fail("memes.defaultIntensity 无效");
    }
    merged.defaultIntensity = source.defaultIntensity as MemeConfig["defaultIntensity"];
  }
  if (source.defaultAdaptation !== undefined) {
    if (!MEME_ADAPTATIONS.includes(source.defaultAdaptation as (typeof MEME_ADAPTATIONS)[number])) {
      fail("memes.defaultAdaptation 无效");
    }
    merged.defaultAdaptation = source.defaultAdaptation as MemeConfig["defaultAdaptation"];
  }
  if (source.autoSelect !== undefined) {
    if (typeof source.autoSelect !== "boolean") fail("memes.autoSelect 必须是布尔值");
    merged.autoSelect = source.autoSelect as boolean;
  }
  if (source.cooldownDays !== undefined) {
    const value = Number(source.cooldownDays);
    if (!Number.isInteger(value) || value < 0 || value > 365) {
      fail("memes.cooldownDays 必须是 0–365 的整数");
    }
    merged.cooldownDays = value;
  }
  if (source.promptBudget !== undefined) {
    const value = Number(source.promptBudget);
    if (!Number.isInteger(value) || value < 400 || value > 8000) {
      fail("memes.promptBudget 必须是 400–8000 的整数");
    }
    merged.promptBudget = value;
  }
  return merged;
}

function readGoldenSnippets(incoming: unknown): GoldenSnippet[] {
  const malformed =
    !Array.isArray(incoming) ||
    incoming.length > 200 ||
    incoming.some(
      (entry) =>
        !isObject(entry) ||
        typeof entry.id !== "string" ||
        typeof entry.tag !== "string" ||
        typeof entry.text !== "string",
    );
  if (malformed) fail("goldenSnippets 格式不正确");
  return (incoming as Array<{ id: string; tag: string; text: string; createdAt?: unknown }>)
    .map((entry) => ({
      id: entry.id.slice(0, 200),
      tag: entry.tag.trim().slice(0, 100),
      text: entry.text.trim().slice(0, 4000),
      createdAt: typeof entry.createdAt === "string" ? entry.createdAt : new Date().toISOString(),
    }))
    .filter((entry) => entry.id && entry.text);
}

const THINKING_LEVELS = ["default", "off", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"] as const;

function readThinking(base: AppSettings["modelThinking"], incoming: unknown): NonNullable<AppSettings["modelThinking"]> {
  if (!isObject(incoming) || Object.keys(incoming).length > 200) fail("modelThinking 必须是模型档位映射");
  const merged: Record<string, string> = { ...(base ?? {}) };
  for (const [key, value] of Object.entries(incoming as Json)) {
    if (
      !key ||
      key.length > 512 ||
      typeof value !== "string" ||
      !(THINKING_LEVELS as readonly string[]).includes(value)
    ) {
      fail("思考档位无效");
    }
    merged[key] = value as string;
  }
  return merged as NonNullable<AppSettings["modelThinking"]>;
}

type SectionReader = (current: AppSettings, raw: unknown) => Partial<AppSettings>;

const SECTION_READERS: ReadonlyArray<readonly [string, SectionReader]> = [
  ["defaultContext", (current, raw) => ({ defaultContext: readContext(current.defaultContext, raw) })],
  ["modelThinking", (current, raw) => ({ modelThinking: readThinking(current.modelThinking, raw) })],
  ["models", (current, raw) => ({ models: readModels(current.models, raw) })],
  ["customAgent", (current, raw) => ({ customAgent: readCustomAgent(current.customAgent, raw) })],
  ["agentOverrides", (current, raw) => ({ agentOverrides: readOverrides(current.agentOverrides, raw) })],
  ["aiPricing", (current, raw) => ({ aiPricing: readPricing(current.aiPricing, raw) })],
  ["rag", (current, raw) => ({ rag: readRag(current.rag, raw) })],
  ["styleDna", (current, raw) => ({ styleDna: readStyleDna(current.styleDna, raw) })],
  ["memes", (current, raw) => ({ memes: readMemes(current.memes, raw) })],
  ["goldenSnippets", (_current, raw) => ({ goldenSnippets: readGoldenSnippets(raw) })],
];

export function buildSettingsPatch(current: AppSettings, body: Json): Partial<AppSettings> {
  const patch = pickFields<AppSettings>(body, SCALAR_SPEC);
  const fields = patch as Record<string, unknown>;
  for (const [key, tune] of Object.entries(SCALAR_TUNERS)) {
    const raw = fields[key];
    if (typeof raw === "number") fields[key] = tune(raw);
  }
  for (const [key, options, label] of ENUM_FIELDS) {
    const selected = pickEnum(body, key, options, label);
    if (selected !== undefined) fields[key] = selected;
  }
  for (const [key, read] of SECTION_READERS) {
    if (body[key] === undefined) continue;
    Object.assign(patch, read(current, body[key]));
  }
  return patch;
}
