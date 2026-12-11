/** 设定卡把材料和任务交给写作台右侧的同一个助手。先填进输入框，不自动发送。 */

export const HAND_OFF_EVENT = "yanfield:hand-off";

export interface HandOffReference {
  type: "character" | "world" | "location" | "chapter" | "archive" | "foreshadow";
  id: string;
  label: string;
}

import type { AgentSkillId } from "@/lib/ai/agent/v2/types";
import type { ModelOverrideSelection } from "@/lib/ai/providers/types";
import type { MemeInjection } from "@/lib/types";

export interface HandOffDetail {
  reference: HandOffReference | null;
  taskId: string;
  taskLabel: string;
  /** 指定交接后自动切换到的 Agent 3.0 专精技能 */
  skillId?: AgentSkillId;
  /** 可选：将来源面板选定的模型覆盖同步到右侧 AI 助手当前会话 */
  modelOverride?: ModelOverrideSelection | null;
  mode?: "character_epistemic_rewrite";
  characterId?: string;
  characterName?: string;
  castEntityIds?: string[];
  range?: { from: number; to: number };
  selection?:string;
  autoSend?:boolean;
  /** 交接后本轮只允许产出 propose_text_patch 补丁（按诊断修改），禁止纯文本章末续写兜底 */
  patchOnly?: boolean;
  /** 任务徽标悬停提示（说明附带上下文与清除方式） */
  hint?: string;
  referenceOnly?:boolean;
  prompt: string;
  /** Structured reference material kept separate from the author's instruction. */
  scenePackText?: string;
  /** Structured meme selection; server ignores it while the module is off. */
  memes?: MemeInjection;
  snapshot?:{kind:"world"|"character"|"location"|"foreshadow";id:string|null;fields:Record<string,unknown>};
}

let pending: HandOffDetail | null = null;

export function handToAssistant(detail: HandOffDetail): void {
  pending = detail;
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(HAND_OFF_EVENT));
}

export function takeHandOff(): HandOffDetail | null {
  const detail = pending;
  pending = null;
  return detail;
}

export function referenceCardInAssistant(kind:"character"|"world"|"location"|"foreshadow",id:string|null,label:string,fields:Record<string,unknown>):void {
  handToAssistant({reference:id?{type:kind,id,label}:null,referenceOnly:true,taskId:"reference-card",taskLabel:`未保存资料 · ${label}`,prompt:"",snapshot:{kind,id,fields}});
}

/**
 * 构造编辑器顶栏「全能助手」快捷菜单的交接载荷：
 * - 切至 chief_editor，默认 autoSend: false（仅预填不盲发），由作者按需选工序或补要求后回车发送；
 * - 自动感知编辑器选区：有选区时挂载 selection 并预填局部精修提示，无选区时面向当前整章。
 */
export function buildChiefEditorShortcutHandOff(input: {
  chapterId?: string | null;
  selection?: string | null;
}): HandOffDetail {
  const selected = (input.selection ?? "").trim();
  const hasSelection = selected.length > 0;
  return {
    reference: input.chapterId ? { type: "chapter", id: input.chapterId, label: "当前章节" } : null,
    taskId: "shortcut-chief_editor",
    taskLabel: "全能助手",
    skillId: "chief_editor",
    prompt: hasSelection
      ? "对选中片段执行全面精修：核查逻辑漏洞、去 AI 味减法润色并做改后回检。"
      : "对当前章节执行全面精修：深度审计、修复逻辑漏洞、减法润色并做改后回检。",
    selection: hasSelection ? selected : undefined,
    autoSend: false,
    patchOnly: false,
  };
}

export const WORLD_HANDOFF_TASKS = [
  {
    id: "derive-world",
    label: "衍生相关设定",
    prompt:
      "围绕当前材料衍生数条具体、可挑选的相关设定。每条给出名称、类型、内容。州挂在国下，城挂在州下。邻国用相邻，不挂到本国下面。没有名字的人不建卡。",
  },
  {
    id: "fill-world",
    label: "完善当前设定",
    prompt: "只完善这张设定卡自己的摘要和正文，保留已写出的事实，不要把别的地点展开成新卡。",
  },
] as const;

export const CHARACTER_HANDOFF_TASKS = [
  {
    id: "derive-character",
    label: "衍生相关角色",
    prompt:
      "围绕当前角色，把文中其他有名字、有戏的人衍生出来。每个给出姓名、定位、身份、与当前角色的关系。没有名字的人不建卡。",
  },
  {
    id: "fill-character",
    label: "完善当前角色",
    prompt: "只完善这张角色卡自己的身份、性格、当前状态，保留已写出的事实，不要新增别的人。",
  },
] as const;

export const FORESHADOW_HANDOFF_TASKS = [
  {
    id: "derive-foreshadow",
    label: "衍生相关伏笔",
    prompt:
      "围绕当前伏笔，把文中其他能勾住读者的线索衍生出来。每条给出标题、埋了什么、打算怎么收。",
  },
  {
    id: "fill-foreshadow",
    label: "完善当前伏笔",
    prompt: "只完善这条伏笔自己的描述和备注，保留已写出的事实。",
  },
] as const;
