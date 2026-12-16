/**
 * 设定卡把资料与任务交给写作台右侧的助手：只预填输入框，不自动发送。
 */

import type { AgentSkillId } from "@/lib/ai/agent/v2/types";
import type { ModelOverrideSelection } from "@/lib/ai/providers/types";
import type { MemeInjection } from "@/lib/types";

export const HAND_OFF_EVENT = "yanfield:hand-off";

export type HandOffReference = {
  label: string;
  id: string;
  type: "character" | "world" | "location" | "chapter" | "archive" | "foreshadow";
};

type SnapshotKind = "world" | "character" | "location" | "foreshadow";

export interface HandOffDetail {
  prompt: string;
  taskId: string;
  taskLabel: string;
  reference: HandOffReference | null;
  snapshot?: { kind: SnapshotKind; id: string | null; fields: Record<string, unknown> };
  /** 仅作为资料参考交给助手，不代表用户指令 */
  referenceOnly?: boolean;
  /** 任务徽标悬停提示（说明附带上下文与清除方式） */
  hint?: string;
  /** 本轮仅允许产出 propose_text_patch 补丁，禁止纯文本续写兜底 */
  patchOnly?: boolean;
  autoSend?: boolean;
  selection?: string;
  range?: { from: number; to: number };
  castEntityIds?: string[];
  characterName?: string;
  characterId?: string;
  mode?: "character_epistemic_rewrite";
  /** 可选：把来源面板选定的模型覆盖同步到右侧助手会话 */
  modelOverride?: ModelOverrideSelection | null;
  /** 交接后自动切换到的 Agent 3.0 专精技能 */
  skillId?: AgentSkillId;
  /** 与作者指令分离的结构化参考材料 */
  scenePackText?: string;
  /** 结构化梗库选择；模块关闭时服务端忽略 */
  memes?: MemeInjection;
}

let handOffSlot: HandOffDetail | null = null;

/** 把交接载荷放入待取槽位，并在浏览器端广播事件。 */
export function handToAssistant(detail: HandOffDetail): void {
  handOffSlot = detail;
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(HAND_OFF_EVENT));
}

/** 取出并清空待处理的交接载荷。 */
export function takeHandOff(): HandOffDetail | null {
  const payload = handOffSlot;
  handOffSlot = null;
  return payload;
}

/** 把资料卡快照（可能尚未保存）作为参考交给助手。 */
export function referenceCardInAssistant(
  kind: SnapshotKind,
  id: string | null,
  label: string,
  fields: Record<string, unknown>,
): void {
  const reference: HandOffReference | null = id === null
    ? null
    : { label, id, type: kind };
  handToAssistant({
    prompt: "",
    taskId: "reference-card",
    taskLabel: `未保存资料 · ${label}`,
    reference,
    referenceOnly: true,
    snapshot: { fields, id, kind },
  });
}

/**
 * 构造编辑器顶栏「全能助手」快捷菜单的交接载荷：
 * - 切至 chief_editor 且 autoSend 固定为 false，仅预填不直接发送；
 * - 有选区时携带 selection 并提示局部精修，否则面向当前整章。
 */
export function buildChiefEditorShortcutHandOff(input: {
  chapterId?: string | null;
  selection?: string | null;
}): HandOffDetail {
  const snippet = (input.selection ?? "").trim();
  const hasSnippet = snippet.length > 0;
  const chapterRef: HandOffReference | null = input.chapterId
    ? { label: "当前章节", id: input.chapterId, type: "chapter" }
    : null;
  const prompt = hasSnippet
    ? "对选中片段执行全面精修：核查逻辑漏洞、去 AI 味减法润色并做改后回检。"
    : "对当前章节执行全面精修：深度审计、修复逻辑漏洞、减法润色并做改后回检。";
  return {
    prompt,
    taskId: "shortcut-chief_editor",
    taskLabel: "全能助手",
    reference: chapterRef,
    selection: hasSnippet ? snippet : undefined,
    autoSend: false,
    patchOnly: false,
    skillId: "chief_editor",
  };
}

export const WORLD_HANDOFF_TASKS = [
  { id: "derive-world", label: "衍生相关设定", prompt: "围绕当前材料衍生数条具体、可挑选的相关设定。每条给出名称、类型、内容。州挂在国下，城挂在州下。邻国用相邻，不挂到本国下面。没有名字的人不建卡。" },
  { id: "fill-world", label: "完善当前设定", prompt: "只完善这张设定卡自己的摘要和正文，保留已写出的事实，不要把别的地点展开成新卡。" },
] as const;

export const CHARACTER_HANDOFF_TASKS = [
  { id: "derive-character", label: "衍生相关角色", prompt: "围绕当前角色，把文中其他有名字、有戏的人衍生出来。每个给出姓名、定位、身份、与当前角色的关系。没有名字的人不建卡。" },
  { id: "fill-character", label: "完善当前角色", prompt: "只完善这张角色卡自己的身份、性格、当前状态，保留已写出的事实，不要新增别的人。" },
] as const;

export const FORESHADOW_HANDOFF_TASKS = [
  { id: "derive-foreshadow", label: "衍生相关伏笔", prompt: "围绕当前伏笔，把文中其他能勾住读者的线索衍生出来。每条给出标题、埋了什么、打算怎么收。" },
  { id: "fill-foreshadow", label: "完善当前伏笔", prompt: "只完善这条伏笔自己的描述和备注，保留已写出的事实。" },
] as const;
