/**
 * 设定资料、故事档案、叙事图谱、共享宇宙与项目资产类型。
 */
import type { ChapterStatus, ID, Identifiable, NovelOwned, ScenePlan, Timestamped } from "./novel";

/* ------------------------------ 角色 / 世界观 / 伏笔 ------------------------------ */

export type CharacterRole =
  | "protagonist"
  | "antagonist"
  | "supporting"
  | "mentor"
  | "ensemble"
  | "other";

export interface CharacterRelation {
  note: string;
  targetId: ID;
  relation: string;
}

export interface Character extends NovelOwned, Identifiable, Timestamped {
  name: string;
  role: CharacterRole;
  aliases: string[];
  identity: string;
  age: string;
  gender: string;
  appearance: string;
  /** 性格与行为逻辑。 */
  personality: string;
  goals: string;
  secrets: string;
  /** 角色成长弧线。 */
  arc: string;
  /** 说话方式与口头禅。 */
  speechStyle: string;
  /** 随剧情变化的当前状态，由故事档案更新。 */
  currentState: string;
  relations: CharacterRelation[];
  pinned: boolean;
  tags: string[];
  /** 是否允许进入 AI 上下文。 */
  aiVisible: boolean;
  /**
   * 从第几章开始视为已揭示；null 表示不标注。
   * 即使尚未揭示也对 AI 可见，仅用于提醒不要提前点破。
   */
  revealAtChapter: number | null;
}

export type WorldCategory =
  | "power"
  | "faction"
  | "item"
  | "rule"
  | "history"
  | "custom";

export type WorldImportance = "high" | "medium" | "low";

export interface WorldSetting extends NovelOwned, Identifiable, Timestamped {
  title: string;
  category: WorldCategory;
  /** 重要度：AI 组装上下文时优先保留高重要度内容。 */
  importance: WorldImportance;
  parentId: ID | null;
  summary: string;
  content: string;
  tags: string[];
  pinned: boolean;
  orderIndex: number;
  aiVisible: boolean;
  revealAtChapter: number | null;
}

/**
 * 地点层级从大洲逐级收窄到室内，另含道路、野外与其他。
 * 世界观卡承载规则与历史，地点卡只描述抵达现场时的空间与氛围。
 */
export type LocationKind =
  | "continent"
  | "country"
  | "region"
  | "city"
  | "town"
  | "village"
  | "building"
  | "interior"
  | "route"
  | "wild"
  | "other";

export interface Location extends NovelOwned, Identifiable, Timestamped {
  name: string;
  kind: LocationKind;
  /** 旧称、俗称与角色口中的叫法。 */
  aliases: string[];
  importance: WorldImportance;
  parentId: ID | null;
  /** 进入场景时最先看到的一两句印象。 */
  summary: string;
  /** 光线、声音、气味、温度与脚下触感。 */
  sensory: string;
  /** 入口、分区、动线与藏身之处。 */
  layout: string;
  /** 常驻者与掌控者，可以是尚未建卡的名字。 */
  occupants: string;
  /** 通行限制、禁忌与危险区域。 */
  rules: string;
  /** 该地点通常承担的叙事功能。 */
  storyRole: string;
  /** 当前状态：完好、被毁、被占、封锁或季节变化。 */
  currentState: string;
  pinned: boolean;
  tags: string[];
  aiVisible: boolean;
  revealAtChapter: number | null;
}

export type ForeshadowStatus = "planted" | "advanced" | "paid" | "dropped";

export interface Foreshadow extends NovelOwned, Identifiable, Timestamped {
  title: string;
  status: ForeshadowStatus;
  description: string;
  plantedChapterId: ID | null;
  payoffChapterId: ID | null;
  notes: string;
}

/* ------------------------------ 故事档案 ------------------------------ */

export type ArchiveStatus = "fresh" | "stale" | "pending";

export interface CharacterState {
  name: string;
  /** 本章发生的变化。 */
  changes: string;
  /** 本章结束时的位置、伤势、心态与关系。 */
  state: string;
}

export interface LedgerEntry {
  name: string;
  /** 当前结余，例如 7。 */
  balance: string;
  /** 本章增减量，例如 +2。 */
  delta: string;
  note: string;
}

export interface TimelineEntry {
  event: string;
  storyTime: string;
}

export interface ArchiveConflict {
  detail: string;
  topic: string;
  status: "pending";
}

export interface StoryArchive extends NovelOwned, Identifiable, Timestamped {
  chapterTitle: string;
  chapterId: ID | null;
  orderIndex: number;
  status: ArchiveStatus;
  /** 事实摘要。 */
  chapterSummary: string;
  sourceWordCount: number;
  generatedBy: "ai" | "manual";
  model: string;
  /** 待确认的冲突清单。 */
  conflicts: ArchiveConflict[];
  foreshadows: { title: string; status: string; note: string }[];
  timeline: TimelineEntry[];
  ledger: LedgerEntry[];
  settingStates: { title: string; state: string }[];
  characterStates: CharacterState[];
}

/* ------------------------------ 图谱 / 叙事 / 场景包 / 宇宙 ------------------------------ */

export interface GraphNode {
  label: string;
  entityId: string;
  kind: "character" | "world" | "location" | "foreshadow" | "chapter";
  id: string;
  subtitle?: string;
  status?: string;
  orderIndex?: number;
  chapterId?: string;
}

export interface GraphEdge {
  kind: "character-relation" | "world-parent" | "location-parent" | "foreshadow-planted" | "foreshadow-payoff";
  sourceId: string;
  targetId: string;
  id: string;
  note?: string;
  label?: string;
}

export interface GraphTimelineEntry {
  chapterTitle: string;
  archiveId: string;
  chapterId: string | null;
  id: string;
  event: string;
  storyTime: string;
  chapterOrder: number;
  archiveStatus: string;
}

export interface GraphIssue {
  message: string;
  code: "missing-target" | "orphan-archive" | "duplicate-archive";
  sourceTitle?: string;
  targetId?: string;
  sourceId?: string;
}

export interface NovelGraph {
  issues: GraphIssue[];
  timeline: GraphTimelineEntry[];
  edges: GraphEdge[];
  nodes: GraphNode[];
  novelId: string;
}

export type NarrativeIssueCode =
  | "missing-planted-chapter"
  | "missing-payoff-chapter"
  | "payoff-before-planted"
  | "paid-without-payoff"
  | "advanced-without-planted"
  | "orphan-archive"
  | "duplicate-archive";

export interface NarrativeIssue {
  title: string;
  code: NarrativeIssueCode;
  foreshadowId?: string;
  chapterId?: string;
}

export interface NarrativeChapter {
  id: string;
  volumeId: string | null;
  volumeTitle: string;
  title: string;
  status: ChapterStatus;
  orderIndex: number;
  targetWords: number;
  wordCount: number;
  goal: string;
  hasBlueprint: boolean;
  sceneCount: number;
  hasConflict: boolean;
  payoffCount: number;
  /** 强度估计（0–10）；没有作者章纲时为 null。 */
  intensity: number | null;
  plantedCount: number;
  suspense: "low" | "medium" | "high" | null;
  archiveStatus: ArchiveStatus | null;
  /** 档案连续性冲突数，而非章节内的戏剧冲突。 */
  conflictCount: number;
  twist: "low" | "medium" | "high" | null;
}

export interface NarrativeForeshadow extends Foreshadow {
  hasValidEndpoints: boolean;
  span: number | null;
  payoffTitle: string | null;
  plantedTitle: string | null;
  payoffOrder: number | null;
  plantedOrder: number | null;
}

export interface NarrativeOverview {
  foreshadows: NarrativeForeshadow[];
  issues: NarrativeIssue[];
  chapters: NarrativeChapter[];
  novelId: string;
}

export interface ScenePackEntry {
  title: string;
  summary: string;
  id: string;
  kind: "character" | "location" | "world" | "foreshadow" | "archive";
}

export interface ScenePack {
  unresolved: string[];
  entries: ScenePackEntry[];
  scenes: ScenePlan[];
  emotionalArc: string;
  conflict: string;
  goal: string;
  chapterTitle: string;
  chapterId: string;
  novelId: string;
}

export interface Universe extends Timestamped {
  id: string;
  name: string;
  rules: string[];
  description: string;
}

export interface UniverseMember extends Timestamped {
  id: string;
  note: string;
  novelId: string;
  universeId: string;
}

export type UniverseEntityKind = "character" | "location" | "world" | "item" | "event";

export interface UniverseEntity extends Timestamped {
  id: string;
  name: string;
  kind: UniverseEntityKind;
  universeId: string;
  summary: string;
  sourceNovelId: string | null;
  sourceEntityId: string | null;
  details: Record<string, unknown>;
}

export interface MapLocation extends Timestamped {
  id: string;
  name: string;
  summary: string;
  x: number;
  y: number;
  sourceLocationId: string | null;
  parentId: string | null;
  universeId: string | null;
  novelId: string | null;
}

export interface MigrationEvent extends Timestamped {
  id: string;
  characterId: string;
  novelId: string;
  note: string;
  storyTime: string;
  toLocationId: string | null;
  fromLocationId: string | null;
  chapterId: string | null;
}

export interface StoryItem extends Timestamped {
  id: string;
  name: string;
  tags: string[];
  description: string;
  sourceWorldId: string | null;
  novelId: string;
}

export type ItemLedgerAction = "acquired" | "transferred" | "lost" | "used" | "changed";

export interface ItemLedgerEntry extends Timestamped {
  id: string;
  itemId: string;
  novelId: string;
  action: ItemLedgerAction;
  holderCharacterId: string | null;
  actorCharacterId: string | null;
  chapterId: string | null;
  state: string;
  note: string;
  storyTime: string;
}

export interface Moodboard extends Timestamped {
  id: string;
  description: string;
  title: string;
  novelId: string;
}

export interface MoodboardCard extends Timestamped {
  id: string;
  title: string;
  assetId: string | null;
  moodboardId: string;
  novelId: string;
  note: string;
  tags: string[];
  width: number;
  height: number;
  y: number;
  x: number;
}

export interface AssetFile {
  name: string;
  id: string;
  relativePath: string;
  mime: string;
  width: number | null;
  height: number | null;
  size: number;
  sha256: string;
  createdAt: string;
  novelId: string;
}
