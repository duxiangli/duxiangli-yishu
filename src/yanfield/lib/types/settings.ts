/**
 * 应用设置、总览统计与单书写作统计类型。
 * 字段顺序按可读性分组，形状与历史版本保持兼容。
 */
import type { AgentId, AgentPersonaOverride, ContextConfig, ModelSetting, RagConfig, ThinkingEffort } from "./ai";
import type { Novel } from "./novel";
import type { AiPricing, GoldenSnippet, MemeConfig, StyleDnaConfig } from "./workspace";

export interface AppSettings {
  theme: "light" | "dark" | "system";
  editorFontSize: number;
  autoSave: boolean;
  /** 正文字重：300 / 400 / 500 / 600。 */
  editorFontWeight: number;
  /** 界面字号档位，与正文字号分开。 */
  uiFont: "standard" | "large" | "xlarge";
  editorLineHeight: number;
  dailyWordGoal: number;
  /** 正文字间距（em）。 */
  editorLetterSpacing: number;
  autoSaveDelayMs: number;
  paragraphSpacing: number;
  proseFont: "serif" | "sans";
  typewriterMode: boolean;
  pagePaddingX: number;
  focusMode: boolean;
  pagePaddingY: number;
  firstLineIndent: boolean;
  /** 编辑区底部状态栏。 */
  showStatusBar: boolean;
  maxContentWidth: number;
  /** 正文内联提示（AI 建议、字数/节奏提示等）。 */
  showInlineHints: boolean;
  models: ModelSetting;
  /** 关闭后减少界面过渡与动画。 */
  motionEnabled: boolean;
  defaultContext: ContextConfig;
  modelThinking?: Record<string, "default" | "off" | ThinkingEffort>;
  /** 本地语义检索配置。 */
  rag: RagConfig;
  /** id 为 custom 的自定义智能体人设。 */
  customAgent: { name: string; role: string; persona: string; greeting: string };
  /** 独立版/桌面版首次向导完成标记；插件模式不使用。 */
  standaloneSetupCompleted: boolean;
  /** 内置智能体人设覆盖；空白字段沿用内置值，自定义智能体只在此保存 instructions。 */
  agentOverrides: Partial<Record<AgentId, AgentPersonaOverride>>;
  /** 全局文风 DNA。 */
  styleDna: StyleDnaConfig;
  /** 费用单价，单位人民币 / 百万 tokens；缺少缓存单价表示未知。 */
  aiPricing: AiPricing;
  goldenSnippets: GoldenSnippet[];
  /** 热梗模块，默认关闭。 */
  memes: MemeConfig;
  /** 离章自动抽取记忆开关，默认关闭。 */
  memoryAutoExtractOnLeave?: boolean;
  /** 自动抽取最小净改动字符阈值（默认 150，范围 50..2000）。 */
  memoryAutoExtractMinCharDelta?: number;
}

export interface DashboardStats {
  totalWords: number;
  weekWords: number;
  doneChapters: number;
  aiTokens: number;
  todayWords: number;
  chapterCount: number;
  aiPromptTokens: number;
  aiCompletionTokens: number;
  streakDays: number;
  novelCount: number;
  aiCachedInputTokens?: number;
  aiCacheReportedInputTokens?: number;
  aiCalls: number;
  todayAiCalls: number;
  todayPromptTokens: number;
  todayCompletionTokens: number;
  todayCachedInputTokens?: number;
  todayCacheReportedInputTokens?: number;
  daily: { date: string; words: number; aiTokens: number }[];
  /** 随统计下发单价，避免客户端未加载设置时无法估算费用。 */
  aiPricing: AiPricing;
  recentNovels: Pick<Novel, "id" | "title" | "genre" | "coverKey" | "updatedAt" | "wordGoal">[];
}

export interface NovelWritingStats {
  novelId: string;
  generatedAt: string;
  totalWords: number;
  range: { days: number; endDay: string };
  timeZone: "UTC";
  monthWords: number;
  todayWords: number;
  currentStreak: number;
  weekWords: number;
  recordedWords: number;
  summary: {
    activeDays: number;
    totalWords: number;
    longestStreak: number;
    averagePerActiveDay: number;
    bestDay: { date: string; words: number } | null;
    averagePerCalendarDay: number;
  };
  daily: { date: string; words: number }[];
  distribution: {
    count: number;
    medianWords: number;
    totalWords: number;
    minWords: number;
    averageWords: number;
    maxWords: number;
    statusCounts: Record<string, number>;
    shortCount: number;
    longCount: number;
  };
  chapters: Array<{ id: string; title: string; volumeTitle: string; order: number; wordCount: number; status: string }>;
  goal: {
    targetWords: number;
    remainingWords: number;
    dailyTargetWords: number;
    dailyPercent: number;
    estimatedDaysRemaining: number | null;
    todayWords: number;
    totalPercent: number;
    estimatedCompletionDate: string | null;
  };
  weekly: { start: string; end: string; words: number; activeDays: number }[];
}
