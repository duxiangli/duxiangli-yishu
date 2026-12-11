import type { AiUsage, ContextConfig, MemeInjection, RagStatus, RagWarning } from "@/lib/types";

export type EntityKind = "chapter" | "blueprint" | "character" | "world" | "location" | "foreshadow" | "outline" | "volume-outline";
export type Fields = Record<string, unknown>;
export type ChapterPosition = { id: string; volumeId: string | null; orderIndex: number }
export interface ChapterSplit {
  title: string
  content: string
  existing?: import("@/lib/types").Chapter
  saved?: import("@/lib/types").Chapter
  orderBefore: ChapterPosition[]
  orderAfter?: ChapterPosition[]
}
export type ChapterDirectoryAction =
  | { kind: "move"; anchorId: string; anchorTitle: string; placement: "before" | "after"; volumeId: string | null; orderBefore: ChapterPosition[]; orderAfter?: ChapterPosition[] }
  | { kind: "rename" }
  | { kind: "delete"; orderBefore: ChapterPosition[]; orderAfter?: ChapterPosition[]; blockers: string[] }
export type ChapterPairAction = {
  second: import("@/lib/types").Chapter
  firstLinks: string[]
  moved: string
} & (
  | { kind: "merge"; blockers: string[]; orderBefore: ChapterPosition[]; orderAfter?: ChapterPosition[] }
  | { kind: "transfer"; nextContent: string; saved?: import("@/lib/types").Chapter }
)
export interface ChapterBatchAction {
  volumeId: string | null
  orderBefore: ChapterPosition[]
  orderAfter: ChapterPosition[]
  titles: Record<string, string>
  entries: {
    before: import("@/lib/types").Chapter
    after: { title?: string; summary?: string; content?: string }
    saved?: import("@/lib/types").Chapter
    duplicateIn?: import("@/lib/types").Chapter
    removedBlocks?: number
    removedText?: string
    transitions?: Partial<Record<"start" | "end", string>>
    proseBase?: string
  }[]
}
export interface AgentChange {
  id: string;
  kind: EntityKind;
  /** Omitted for create/update. Chapter deletion also records its directory position. */
  op?: "delete";
  chapterSplit?: ChapterSplit;
  chapterDirectory?: ChapterDirectoryAction;
  chapterPair?: ChapterPairAction;
  chapterBatch?: ChapterBatchAction;
  targetId: string | null;
  title: string;
  reason: string;
  evidence?: {field?:string;sourceId:string;title:string;quote:string;candidate:boolean}[];
  before: Fields | null;
  after: Fields;
  /** Full saved entity used for optimistic concurrency and safe undo. */
  saved?: Fields;
  appliedId?: string;
  state: "pending" | "applied" | "rejected" | "reverted";
}
export function isChapterOperation(change: AgentChange): boolean {
  return Boolean(change.chapterSplit || change.chapterDirectory || change.chapterPair || change.chapterBatch)
}
export interface AgentStep { id: string; label: string; detail: string; detailValues?: Record<string, string | number>; status: "running" | "complete" | "partial" | "error"; issues?: { title: string; message: string; fields?: { path: string; message: string }[] }[]; tool?:string; targets?: (AgentReference & {changeId?:string})[] }
export interface AgentReference { kind: EntityKind; id: string; title: string }
export interface AgentThought {
  id: string
  stepIndex: number
  withinStep?: boolean
  text: string
}
export interface AgentDiagnostic {
  code:"AGENT_JSON_INVALID"|"AGENT_SCHEMA_INVALID";
  stage:"decision";round:number;attempt:number;responseChars:number;
  issues:{path:string;code:string;message:string}[];
  responsePreview:string;responseTail?:string;createdAt:string;
}
export interface AgentRun {
  id: string; novelId: string; chapterId: string | null; request: string;
  sessionId?:string; messageId?:string;
  requestContext?: Pick<AgentRequest, "chapterId" | "agentId" | "context" | "mentions" | "selection" | "selectionReference" | "scenePackText" | "memes" | "snapshot" | "previousRunId" | "writingPreset" | "locale" | "patchOnly" | "skipReadTools">;
  status: "running" | "ready" | "complete" | "aborted" | "error";
  errorCode?:string; diagnostics?:AgentDiagnostic[]; reconciledAt?:string;
  ragStatus?:RagStatus; ragWarning?:RagWarning;
  progress?: {id:string;text:string;stepIndex:number}[];
  thoughts?: AgentThought[];
  linkTitles?: Record<string, string>;
  materialPolicy?: "auto" | "skip";
  summary: string; error: string; steps: AgentStep[]; changes: AgentChange[];
  recap?: boolean;
  incomplete?: number;
  stoppedOnValidation?: boolean;
  answering?: boolean;
  /** Agent 3.0 技能标识（用于区分正文写作与只读审计/规划报告） */
  skillId?: string;
  /** 是否为只读技能（审计/考据等，禁止直接覆盖正文） */
  readOnlySkill?: boolean;
  /** 本轮仅允许通过 propose_text_patch 产出补丁（按诊断修改）：严禁纯文本章末续写兜底 */
  patchOnly?: boolean;
  /** 本轮产出的正文补丁提案（与 textPatchMerged 下标一一对应），供左侧 AgentReview 显示每处改动的 reason */
  textPatches?: import("./v2/types").TextPatchProposal[];
  /** 每条补丁是否成功合入整章 pending 候选（false = 原文定位失败，右侧面板需标示「未能自动定位」） */
  textPatchMerged?: boolean[];
  /** 输出是否因达到长度上限（length / max_tokens）被截断 */
  truncated?: boolean;
  /** 上游流式结束原因（如 stop / length / max_tokens） */
  finishReason?: string;
  /** 全能主编多阶段流水线状态记录 */
  chiefEditorStages?: import("./v2/types").ChiefEditorStageUpdate[];
  /** 全能主编因重大分歧暂停时的断点状态（用于回复拍板后直接衔接阶段 3–5） */
  chiefEditorPaused?: import("./v2/types").ChiefEditorPausedState;
  references: AgentReference[]; usage: AiUsage; model: string; provider: string;
  preview: string; createdAt: string; updatedAt: string;
}
export interface AgentRequest {
  novelId: string; chapterId?: string | null; message: string;
  sessionId?:string; agentId?:import("@/lib/types").AgentId;
  context?: Partial<ContextConfig>;
  history?: { role: "user" | "assistant"; content: string }[];
  previousRunId?: string;
  retryRunId?: string;
  writingPreset?: "continue" | "expand" | "polish" | "deai";
  locale?: "zh" | "en";
  snapshot?:{kind:"world"|"character"|"location"|"foreshadow";id:string|null;fields:Fields};
  mentions?: { type: string; id: string; label: string }[];
  selection?: string;
  selectionReference?: import("@/lib/editor/selection-reference").SelectionReference;
  scenePackText?: string;
  /** 结构化热梗指令；模块关闭时 runAgent 会丢弃。 */
  memes?: MemeInjection;
  /** 记忆胶囊剔除列表（透传给 L1–L4 确定性上下文装配器；L2 核心不可剔除）。 */
  excludedTagIds?: string[];
  /** 可选：显式指定的本章出场角色实体 ID 列表。 */
  castEntityIds?: string[];
  /** 可选：划词局部改写模式（切换至 P4-1 local_rewrite 轻量装配通路）。 */
  mode?: "character_epistemic_rewrite" | "local_rewrite";
  /** 可选：显式放行未决冲突积压门禁（默认 false，未决冲突 > 5 时阻断新章生成）。 */
  allowConflictBacklogOverride?: boolean;
  /** 可选：指定本次写作/改写使用的多平台 ModelProfile ID（兼容 profileId::model）。 */
  profileId?: string;
  /** 可选：指定该档位下具体使用的套餐模型名。 */
  model?: string;
  /** A-2 / A-3 写作 Agent 2.0 & 3.0 技能、节拍规划、一致性终审、逐拍编排与工具循环参数（全可选，向后兼容）。 */
  skill?: import("./v2/types").AgentSkillId;
  /** 全能主编预设模式（auto / full_refine / deep_audit / rewrite_polish） */
  chiefEditorPreset?: import("./v2/types").ChiefEditorPreset;
  /** 全能主编遇重大分歧时先暂停征询作者拍板（默认 true） */
  pauseOnMajorFork?: boolean;
  /** 从全能主编暂停态续跑时指向原暂停 runId，直接衔接阶段 3–5 */
  resumeFromRunId?: string;
  /** 仅允许通过 propose_text_patch 产出正文补丁（按诊断修改）：严禁纯文本章末续写兜底 */
  patchOnly?: boolean;
  /** 跳过只读查证阶段，首步即进入专属补丁提交阶段（仅开放 propose_text_patch / propose_memory_patch） */
  skipReadTools?: boolean;
  enableBeatPlan?: boolean;
  approvedBeats?: import("./v2/types").BeatPlanItem[];
  composeMode?: "whole_chapter" | "beat_by_beat";
  enableCritic?: boolean;
  enableSemanticCritic?: boolean;
  povCharacterName?: string;
  maxSteps?: number;
  allowMcp?: boolean;
}
export const ENTITY_LABEL: Record<EntityKind, string> = {
  chapter: "正文", blueprint: "章纲", character: "角色", world: "设定", location: "地点", foreshadow: "伏笔", outline: "总纲", "volume-outline": "卷纲",
};
export const FIELD_LABEL: Record<string, string> = {
  title: "标题", name: "姓名", content: "正文", summary: "摘要", identity: "身份", appearance: "外貌",
  personality: "性格", goals: "目标", secrets: "秘密", arc: "人物弧光", speechStyle: "说话风格",
  currentState: "当前状态", gender: "性别", age: "年龄", role: "定位", aliases: "别名", tags: "标签",
  category: "分类", importance: "重要程度", parentId: "所属设定", description: "描述", notes: "备注", status: "状态",
  kind: "地点类型", sensory: "感官", layout: "空间", occupants: "常驻", rules: "此地规矩", storyRole: "叙事作用",
  goal: "章节目标", pov: "视角", conflict: "核心冲突", emotionalArc: "情绪曲线", scenes: "分场",
  suspense: "悬念强度", twist: "转折强度",
  plotPoints: "情节节点", hooks: "钩子", targetWords: "目标字数", premise: "一句话故事", theme: "主题",
  tone: "基调", mainPlot: "主线", subplots: "支线", characterArcs: "人物弧光", worldRules: "世界规则",
  ending: "结局", arcGoal: "卷目标", keyEvents: "关键事件", foreshadowPlan: "伏笔计划", volumeId: "所属卷", orderIndex: "排序",
};
