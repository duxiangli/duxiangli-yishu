"use client";
import * as React from "react";
import {BookmarkCheck,ChevronDown,Compass,Eraser,Gauge,Layers,ListTree,PenLine,ShieldCheck,Sparkles,Wand2} from "lucide-react";
import {Button,Dropdown,type DropdownItem} from "@/components/ui/kit";
import type {AgentSkillId} from "@/lib/ai/agent/v2/types";
import {useEditorBridge} from "@/lib/editor/bridge";
import {buildChiefEditorShortcutHandOff,handToAssistant} from "@/lib/editor/hand-off";
import {useT} from "@/lib/i18n";
import type {AiFeature,ContextConfig} from "@/lib/types";
import {cn} from "@/lib/ui/cn";

interface TaskDef {
  key: string;
  feature: AiFeature;
  skillId: AgentSkillId;
  label: string;
  hint: string;
  icon: React.ReactNode;
  /** 有选区时优先处理选区，无选区时自动处理当前章 */
  supportsSelection?: boolean;
  targetWords?: number;
  buildPrompt: (selected: string) => string;
}

const TASKS: TaskDef[] = [
  {
    key: "continue",
    feature: "continue",
    skillId: "scene_writer",
    label: "续写",
    hint: "核查人物状态与认知盲区后承接续写约 600 字",
    icon: <PenLine className="size-3.5" />,
    targetWords: 600,
    buildPrompt: () =>
      "承接当前章末尾续写约 600 字，追加到本章，不新建下一章。动笔前先核查在场人物状态、认知盲区（严禁泄露未知信息）与未回收伏笔，保持叙事视角与口吻一致，结尾留出自然钩子。",
  },
  {
    key: "expand",
    feature: "expand",
    skillId: "scene_writer",
    label: "扩写",
    hint: "丰富动作、感官、心理与对话细节（支持选区或全章）",
    icon: <Layers className="size-3.5" />,
    supportsSelection: true,
    targetWords: 800,
    buildPrompt: (selected) =>
      selected
        ? "扩写当前选中的段落至约 800 字，补充具体的动作、感官细节与符合人物口吻的对话，严禁违背人物认知盲区与锁金句；输出可直接上下对照替换的完整修订稿。"
        : "找出当前章最单薄的场景段落进行扩写，补充具体动作、感官细节与人物互动，保持既有剧情事实、认知盲区与锁金句不变；输出可直接上下对照采纳的修订稿。",
  },
  {
    key: "polish",
    feature: "polish",
    skillId: "character_polish",
    label: "润色",
    hint: "对照语料与人物口吻精修文笔（支持选区或全章）",
    icon: <Sparkles className="size-3.5" />,
    supportsSelection: true,
    buildPrompt: (selected) =>
      selected
        ? "润色当前选中的段落：先核查出场人物口吻样本与认知盲区，遵循本书编审铁律，保留原意与所有锁金句，提升画面感与节奏；输出可直接上下对照采纳的修订稿。"
        : "通篇润色当前章节：先核查出场人物口吻样本与认知盲区，遵循本书编审铁律，保留剧情事实与所有锁金句，优化节奏与表达；输出可直接上下对照采纳的修订稿。",
  },
  {
    key: "deai",
    feature: "deai",
    skillId: "character_polish",
    label: "去 AI 味",
    hint: "清除总结腔、抽象套话与违禁词（支持选区或全章）",
    icon: <Eraser className="size-3.5" />,
    supportsSelection: true,
    buildPrompt: (selected) =>
      selected
        ? "对当前选中段落执行深度去 AI 味改写：严格对照本书编审手册禁用词与文风铁律，删去总结升华句、抽象抒情词与排比水字数，改为具体的动作、神态、感官与克制对话，绝不破坏锁金句；直接输出可上下对照替换的修订稿。"
        : "对当前章节执行深度去 AI 味改写：严格对照本书编审手册禁用词与文风铁律，清除总结腔、抽象抒情与套话排比，改为具体动作、感官与自然对话，保留剧情事实与锁金句；输出可直接上下对照采纳的完整修订稿。",
  },
  {
    key: "diagnose",
    feature: "diagnose",
    skillId: "continuity_auditor",
    label: "诊断",
    hint: "体检当前章节：钩子、节奏、冲突、人物一致性与伏笔",
    icon: <Gauge className="size-3.5" />,
    buildPrompt: () =>
      "对当前章节做全面诊断：从开头钩子、信息密度、冲突推进、人物口吻与认知一致性、伏笔衔接五个维度简洁打分，并列出 3–5 处最值得改的地方；每条建议必须完整写出【定位】与【改法】，行文精炼，不得在条目中间截断。",
  },
  {
    key: "audit",
    feature: "diagnose",
    skillId: "continuity_auditor",
    label: "逻辑审计",
    hint: "只读多跳核查时间线、人物在场、道具流转与认知盲区",
    icon: <ShieldCheck className="size-3.5" />,
    buildPrompt: () =>
      "请调用只读查库工具对当前章节执行多跳逻辑审计：交叉核验时间线顺序、人物生死与在场位置、关键道具归属、角色认知盲区（是否说漏未知信息）以及未回收伏笔，按严重级别（error / warn / info）列出带章号与原文引用的审计清单。",
  },
  {
    key: "foreshadow",
    feature: "custom",
    skillId: "plot_architect",
    label: "伏笔盘点",
    hint: "盘点未回收伏笔与待解冲突，排布最佳回收节点",
    icon: <BookmarkCheck className="size-3.5" />,
    buildPrompt: () =>
      "请调用伏笔与冲突查询工具，盘点全书至今尚未回收的伏笔与待解冲突，按紧急程度排序，并结合当前章进度给出未来 3–5 章的伏笔回收与新埋设建议。",
  },
  {
    key: "plot",
    feature: "custom",
    skillId: "plot_architect",
    label: "剧情推演",
    hint: "推演接下来 3–5 章的剧情走向与情绪曲线",
    icon: <Compass className="size-3.5" />,
    buildPrompt: () =>
      "请基于本书总纲、当前卷纲、本章章纲、人物档案与未回收伏笔，推演接下来 3–5 章的剧情走向。要求：每章给出核心冲突、关键转折、伏笔回收/埋设与情绪曲线；只输出规划，不要写正文散文。",
  },
  {
    key: "outline",
    feature: "outline-chapter",
    skillId: "plot_architect",
    label: "章纲",
    hint: "为当前章节生成或补全结构化章纲与节拍",
    icon: <ListTree className="size-3.5" />,
    buildPrompt: () =>
      "请结合卷纲、前章收尾与未解伏笔，为当前章节生成或补全结构化章纲（含开篇钩子、3–4 个核心场次节拍、人物目标冲突与章末悬念）。",
  },
];

export interface AiTaskBarProps {
  novelId:string;chapterId?:string|null;selection?:string;compact?:boolean;
  context?:Partial<ContextConfig>;className?:string;
}
/** All shortcuts use the same agent, proposal, and review workflow as the chat panel. */
export function AiTaskBar({chapterId,selection,className}:AiTaskBarProps) {
  const bridge=useEditorBridge();
  const tr=useT();
  const run=(task:TaskDef)=>{
    const selected=(selection??bridge?.getSelectionText()??"").trim();
    const useSelection = Boolean(task.supportsSelection && selected);
    const instruction = task.buildPrompt(useSelection ? selected : "");
    handToAssistant({
      reference:chapterId?{type:"chapter",id:chapterId,label:"当前章节"}:null,
      taskId:`shortcut-${task.key}`,
      taskLabel:task.label,
      skillId:task.skillId,
      prompt:instruction,
      selection:useSelection?selected:undefined,
      autoSend:true,
    });
  };
  const items: DropdownItem[] = [
    {
      label: tr("全能助手"),
      icon: <Wand2 className="size-3.5 text-accent" />,
      disabled: !chapterId,
      onSelect: () => {
        const selected = (selection ?? bridge?.getSelectionText() ?? "").trim();
        handToAssistant(buildChiefEditorShortcutHandOff({ chapterId, selection: selected }));
      },
    },
    { separator: true },
    ...TASKS.map((task) => ({
      label: tr(task.label),
      icon: task.icon,
      disabled: !chapterId,
      onSelect: () => run(task),
    })),
  ];
  return <Dropdown align="start" width={248} trigger={<Button className={cn("h-7 gap-1 px-1.5 text-accent",className)} size="sm" variant="ghost" aria-label={tr("AI 快捷任务")} title={tr("AI 快捷任务")} aria-haspopup="menu" disabled={!chapterId} icon={<Sparkles className="size-3.5"/>}><ChevronDown className="size-3" aria-hidden /></Button>} items={items}/>;
}
