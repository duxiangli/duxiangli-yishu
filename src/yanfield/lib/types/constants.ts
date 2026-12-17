/**
 * 共享领域常量：标签查找表、内置智能体、默认设置与相关纯函数。
 * 无任何 Node 运行时依赖，可被浏览器与服务端同时引用。
 */
import type { AgentDef, AgentId, AgentPersonaOverride, AiFeature, ContextConfig } from "./ai";
import type { BlueprintTension, ChapterStatus, NovelStatus } from "./novel";
import type { AppSettings } from "./settings";
import type {
  ArchiveStatus,
  CharacterRole,
  ForeshadowStatus,
  LocationKind,
  WorldCategory,
  WorldImportance,
} from "./story";
import type { MemeConfig } from "./workspace";

/** 由有序键值对表构造标签映射，保留条目声明顺序。 */
const labelTable = <K extends string>(entries: readonly (readonly [K, string])[]): Record<K, string> =>
  Object.fromEntries(entries) as Record<K, string>;

const quickAction = (label: string, prompt: string): { label: string; prompt: string } => ({ label, prompt });

interface AgentSpec {
  id: AgentId;
  name: string;
  englishName: string;
  role: string;
  description: string;
  skills: string[];
  tint: AgentDef["tint"];
  modelRole: AgentDef["modelRole"];
  greeting: string;
  quickActions: AgentDef["quickActions"];
}

/** 统一装配 AgentDef，保证输出字段顺序稳定。 */
const makeAgent = (spec: AgentSpec): AgentDef => ({
  id: spec.id,
  name: spec.name,
  englishName: spec.englishName,
  role: spec.role,
  description: spec.description,
  skills: spec.skills,
  tint: spec.tint,
  modelRole: spec.modelRole,
  greeting: spec.greeting,
  quickActions: spec.quickActions,
});

const cover = (from: string, to: string, ink: string, label: string) => ({ from, to, ink, label });

/* ------------------------------------------------------------------ *
 * 枚举展示标签
 * ------------------------------------------------------------------ */

export const NOVEL_STATUS_LABEL = labelTable<NovelStatus>([
  ["draft", "草稿"],
  ["serializing", "连载中"],
  ["completed", "已完结"],
  ["archived", "已归档"],
]);

export const CHAPTER_STATUS_LABEL = labelTable<ChapterStatus>([
  ["draft", "草稿"],
  ["revising", "修改中"],
  ["done", "定稿"],
]);

export const CHARACTER_ROLE_LABEL = labelTable<CharacterRole>([
  ["protagonist", "主角"],
  ["antagonist", "反派"],
  ["supporting", "配角"],
  ["mentor", "导师"],
  ["ensemble", "群像"],
  ["other", "其他"],
]);

export const WORLD_CATEGORY_LABEL = labelTable<WorldCategory>([
  ["power", "力量体系"],
  ["faction", "势力"],
  ["item", "物品"],
  ["rule", "规则"],
  ["history", "历史"],
  ["custom", "自定义"],
]);

export const BLUEPRINT_TENSIONS: BlueprintTension[] = ["low", "medium", "high"];

export const BLUEPRINT_TENSION_LABEL = labelTable<BlueprintTension>([
  ["low", "弱"],
  ["medium", "中"],
  ["high", "强"],
]);

export const WORLD_IMPORTANCE_LABEL = labelTable<WorldImportance>([
  ["high", "高"],
  ["medium", "中"],
  ["low", "低"],
]);

export const LOCATION_KINDS: LocationKind[] = [
  "continent",
  "country",
  "region",
  "city",
  "town",
  "village",
  "building",
  "interior",
  "route",
  "wild",
  "other",
];

export const LOCATION_KIND_LABEL = labelTable<LocationKind>([
  ["continent", "大洲"],
  ["country", "国家"],
  ["region", "地区"],
  ["city", "城市"],
  ["town", "城镇"],
  ["village", "村庄"],
  ["building", "建筑"],
  ["interior", "室内"],
  ["route", "道路"],
  ["wild", "野外"],
  ["other", "其他"],
]);

export const FORESHADOW_STATUS_LABEL = labelTable<ForeshadowStatus>([
  ["planted", "已埋设"],
  ["advanced", "推进中"],
  ["paid", "已回收"],
  ["dropped", "已放弃"],
]);

export const GENRES = [
  "玄幻",
  "仙侠",
  "都市",
  "科幻",
  "悬疑",
  "历史",
  "奇幻",
  "言情",
  "游戏",
  "武侠",
  "轻小说",
  "其他",
] as const;

export const COVER_KEYS = [
  "ink",
  "cinnabar",
  "jade",
  "gold",
  "night",
  "mist",
  "bamboo",
  "azure",
] as const;

export const AI_FEATURE_LABEL = labelTable<AiFeature>([
  ["chat", "智能体对话"],
  ["continue", "AI 续写"],
  ["expand", "扩写"],
  ["polish", "润色"],
  ["rewrite", "改写"],
  ["deai", "去 AI 味"],
  ["diagnose", "章节体检"],
  ["outline-novel", "生成总纲"],
  ["outline-volume", "生成卷纲"],
  ["outline-chapter", "生成章纲"],
  ["character-card", "角色卡补全"],
  ["world-card", "设定卡补全"],
  ["foreshadow-card", "伏笔卡补全"],
  ["archive-extract", "提取故事档案"],
  ["chapter-summary", "本章摘要"],
  ["imitate", "爆款仿写"],
  ["titles", "起名"],
  ["synopsis", "简介"],
  ["consistency-check", "一致性检查"],
  ["pacing", "节奏分析"],
  ["custom", "自定义任务"],
]);

export const ARCHIVE_STATUS_LABEL = labelTable<ArchiveStatus>([
  ["fresh", "最新"],
  ["stale", "已过期"],
  ["pending", "待确认"],
]);

/* ------------------------------------------------------------------ *
 * 内置智能体
 * ------------------------------------------------------------------ */

export const AGENTS: AgentDef[] = [
  makeAgent({
    englishName: "Supervisor",
    id: "supervisor",
    name: "主编",
    role: "通用助手：续写、改设定、理章纲、查档案都能干",
    greeting: "我是你的主编，这本书里的活都能交给我——续写正文、改设定卡、理章纲、查档案，" + "直接说要做什么就行。",
    description:
      "默认的通用智能体：续写正文、修改设定卡、整理章纲、查档案都能直接动手；" +
      "正文改动会先给你确认，保存类操作会提示你去对应页签。",
    skills: ["续写正文", "修改设定", "整理章纲", "查档案"],
    tint: "accent",
    modelRole: "chat",
    quickActions: [
      quickAction(
        "续写本章",
        "请接着本章最后一段续写 800 字左右，保持当前视角、文风与节奏，结尾留一个钩子。",
      ),
      quickAction(
        "检查设定冲突",
        "请对照现有大纲、设定卡与已写正文，检查最近两章有没有前后矛盾的地方，列成待确认清单。",
      ),
      quickAction(
        "整理接下来三章章纲",
        "请根据现有大纲与已写内容，整理接下来三章的章纲：目标、核心冲突、分场与章末钩子。",
      ),
    ],
  }),
  makeAgent({
    englishName: "Writer",
    id: "writer",
    name: "写作",
    role: "正文创作与续写",
    greeting: "我是写作智能体。你可以选中正文片段让我接着写、扩写或润色；" + "也可以直接说「续写下一段」。",
    description: "接住前情与设定，直接产出可用的正文。支持续写、扩写、润色、改写，并保持你的叙述视角与文风。",
    skills: ["续写正文", "扩写润色", "对话打磨", "文风模仿"],
    tint: "accent",
    modelRole: "prose",
    quickActions: [
      quickAction("续写下一段", "请接着正文最后一段继续写 600 字左右，保持当前视角与节奏，结尾留一个小钩子。"),
      quickAction("润色选中内容", "请润色选中的段落：修掉重复和口头禅，让动作与心理更具体，保持原意与篇幅。"),
      quickAction("写一段对话戏", "请根据当前场景写一段人物对话，体现两人关系张力，减少说明性台词。"),
    ],
  }),
  makeAgent({
    englishName: "Codex",
    id: "setting",
    name: "设定",
    role: "世界观与角色资料补全",
    greeting:
      "我是设定智能体。直接把整段设定、角色或伏笔材料贴进来，我会拆成可勾选的卡片清单；" +
      "清单出来后也可以继续说「某条先别建」来改。",
    description:
      "把整段设定材料拆成可勾选的新建/修改卡片清单，确认后写入；" +
      "也能补全现有卡片、整理正文里出现过的设定。",
    skills: ["角色卡", "力量体系", "势力关系", "设定树"],
    tint: "jade",
    modelRole: "chat",
    quickActions: [
      quickAction(
        "补全角色卡",
        "请根据正文里出现的信息，补全当前主要角色的资料卡，缺失字段请用「待确认」标注，不要编造。",
      ),
      quickAction(
        "设计力量体系",
        "请为本书设计一套有代价、有上限的力量体系，包含等级、晋升条件、常见战斗形态和叙事限制。",
      ),
      quickAction("梳理势力关系", "请梳理目前出现的势力及其关系，指出矛盾点与可开发的冲突。"),
    ],
  }),
];

export const CUSTOM_AGENT: AgentDef = makeAgent({
  englishName: "Custom Agent",
  id: "custom",
  name: "自定义",
  role: "按你的设定扮演专属编辑",
  greeting: "请先在设置里定义我的人设与职责，然后我们就可以开始了。",
  description: "自定义人设、职责与说话方式，适合固定分工的写作流程。",
  skills: ["自定义人设", "固定职责", "专属语气"],
  tint: "ink",
  modelRole: "chat",
  quickActions: [],
});

const OVERRIDE_FIELDS = ["name", "role", "description", "greeting"] as const;

/**
 * 将设置中的覆盖项合并到智能体定义。
 * 空白字段视为未提供；若四个展示字段与额外要求都未变化，直接返回原对象。
 */
export function applyAgentOverride(agent: AgentDef, override?: AgentPersonaOverride | null): AgentDef {
  if (!override) return agent;
  const trimText = (raw: unknown): string | undefined => {
    if (typeof raw !== "string") return undefined;
    const cleaned = raw.trim();
    return cleaned ? cleaned : undefined;
  };
  const patch: Partial<Pick<AgentDef, (typeof OVERRIDE_FIELDS)[number]>> = {};
  let changed = false;
  for (const field of OVERRIDE_FIELDS) {
    const nextValue = trimText(override[field]);
    if (nextValue !== undefined && nextValue !== agent[field]) {
      patch[field] = nextValue;
      changed = true;
    }
  }
  const extra = trimText(override.instructions);
  if (extra !== agent.instructions) changed = true;
  if (!changed) return agent;
  const next: AgentDef = { ...agent, ...patch };
  if (extra !== undefined) next.instructions = extra;
  return next;
}

export const MAX_CONTEXT_BUDGET = 2_000_000;
export const MAX_OUTPUT_TOKENS = 64_000;

/* ------------------------------------------------------------------ *
 * 默认配置
 * ------------------------------------------------------------------ */

export const DEFAULT_MEME_CONFIG: MemeConfig = {
  enabled: false,
  defaultIntensity: "medium",
  defaultAdaptation: "auto",
  autoSelect: true,
  cooldownDays: 14,
  promptBudget: 2400,
};

const CONTEXT_INCLUDES = {
  includeNovelOutline: true,
  includeVolumeOutline: true,
  includeChapterBlueprint: true,
  includeChapterSummaries: 3,
  chapterSummaryMode: "summary",
  includeArchives: true,
  archiveDepth: 3,
  includeCharacters: true,
  characterDetail: "standard",
  includeWorld: true,
  includeForeshadows: true,
  includeStyleGuide: true,
  includeSelection: true,
  customInstruction: "",
} satisfies Omit<ContextConfig, "contextBudget" | "maxTokens">;

export const DEFAULT_CONTEXT_CONFIG: ContextConfig = {
  ...CONTEXT_INCLUDES,
  // 0 表示不设上限；实际护栏放在宿主侧按模型窗口计算（见 agent/run.ts）。
  contextBudget: 0,
  maxTokens: 0,
};

const BASE_PREFERENCES = {
  theme: "light",
  uiFont: "standard",
  editorFontSize: 18,
  editorLineHeight: 1.95,
  proseFont: "serif",
  firstLineIndent: true,
  autoSave: true,
  autoSaveDelayMs: 1200,
} satisfies Pick<
  AppSettings,
  | "theme"
  | "uiFont"
  | "editorFontSize"
  | "editorLineHeight"
  | "proseFont"
  | "firstLineIndent"
  | "autoSave"
  | "autoSaveDelayMs"
>;

const MODE_FLAGS = {
  typewriterMode: false,
  focusMode: false,
  showStatusBar: true,
  showInlineHints: true,
  motionEnabled: true,
} satisfies Pick<AppSettings, "typewriterMode" | "focusMode" | "showStatusBar" | "showInlineHints" | "motionEnabled">;

const EDITOR_DIMENSIONS = {
  editorFontWeight: 400,
  editorLetterSpacing: 0.02,
  paragraphSpacing: 12,
  pagePaddingX: 64,
  pagePaddingY: 48,
  maxContentWidth: 720,
} satisfies Pick<
  AppSettings,
  | "editorFontWeight"
  | "editorLetterSpacing"
  | "paragraphSpacing"
  | "pagePaddingX"
  | "pagePaddingY"
  | "maxContentWidth"
>;

export const DEFAULT_APP_SETTINGS: AppSettings = {
  ...BASE_PREFERENCES,
  ...MODE_FLAGS,
  ...EDITOR_DIMENSIONS,
  defaultContext: DEFAULT_CONTEXT_CONFIG,
  dailyWordGoal: 3000,
  models: {
    chat: { providerId: null, model: "" },
    prose: { providerId: null, model: "" },
  },
  customAgent: {
    name: "专属编辑",
    role: "按作者设定扮演固定分工的编辑",
    persona: "你是一位熟悉本书题材与作者文风的编辑，说话直接，只给具体可执行的建议。",
    greeting: "我已按你的设定就位。今天想让我做什么？",
  },
  agentOverrides: {},
  aiPricing: {
    inputPerMillion: 0,
    outputPerMillion: 0,
  },
  standaloneSetupCompleted: false,
  rag: { enabled: false, providerId: null, model: "", topK: 6 },
  styleDna: { summary: "", forbiddenWords: [] },
  goldenSnippets: [],
  memes: DEFAULT_MEME_CONFIG,
  memoryAutoExtractOnLeave: false,
  memoryAutoExtractMinCharDelta: 150,
};

/** 预设封面渐变（纯 CSS，不依赖图片资源） */
export const COVER_STYLES: Record<string, { from: string; to: string; ink: string; label: string }> = {
  ink: cover("#2e3338", "#15181b", "#e8e3d8", "墨夜"),
  cinnabar: cover("#8f3123", "#4a1c15", "#f3e2dc", "朱砂"),
  jade: cover("#2f5d62", "#173236", "#dfeae8", "黛青"),
  gold: cover("#8a6520", "#3f2e0e", "#f6ead0", "鎏金"),
  night: cover("#1f2a4a", "#0d1220", "#dde3f2", "夜航"),
  mist: cover("#8e958f", "#4c524e", "#f2f4f1", "远山"),
  bamboo: cover("#4a6b45", "#22331f", "#e6efe1", "青竹"),
  azure: cover("#3a5f8a", "#1b2c44", "#e3ecf6", "天青"),
};
