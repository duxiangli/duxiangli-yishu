"use client";

/** 面板内「技能」定义（欢迎区与输入框 `/` 快捷菜单共用）。 */
import type { PromptPreset } from "@/lib/types";

export interface SkillCard {
  feature: PromptPreset["feature"];
  label: string; description: string; prompt: string;
}

const BLUEPRINTS: ReadonlyArray<readonly [PromptPreset["feature"], string, string, string]> = [
  ["imitate", "开书（融合仿写）", "参考样章的节拍与吸睛点，先打一版能用的开局", "请为本书起手：归纳目标样本的节奏公式，再按这套公式试写约 300 字的开篇。"],
  ["continue", "续写并同步", "沿本章收束处继续行文，并回传新发生的剧情事实", "请接住本章末尾继续展开约 300 字，延续既有口吻与叙事视角，收笔处抛个悬念；完成后把新发生的剧情事实列清单给我。"],
  ["deai", "去 AI 味", "清掉升华总结腔和虚词套话，让句子落地", "请对本章做机器味清理：圈出三处最生硬的表述，再替换为可感知的动作、五感细节或自然对白。"],
  ["diagnose", "章节诊断", "按开篇抓力、信息浓度、冲突递进、收尾牵引四项评分", "请评估本章四项指标——开篇抓力、信息浓度、冲突递进、收尾牵引，各给分值，并列出三条优先修改意见。"],
];

export const SKILL_CARDS: SkillCard[] = BLUEPRINTS.map(([feature, label, description, prompt]) => ({
  feature, label, description, prompt,
}));

/** 输入框 `/` 快捷菜单的选项（选中后填入 prompt，由作者确认发送） */
export interface SkillOption {
  label: string; prompt: string;
  hint?: string; chapterOperation?: boolean;
}

function chapterAction(label: string, hint: string): SkillOption {
  return { label, hint, prompt: label + "： ", chapterOperation: true };
}

const CHAPTER_ACTIONS: SkillOption[] = [
  chapterAction("拆章", "交代原章名与另起新章的分界段落"),
  chapterAction("移动章节", "指出待搬章节及插到哪章前后"),
  chapterAction("重命名章节", "提供旧章名和拟用的新标题"),
  chapterAction("删除章节", "写明待删章，待审阅确认再动手"),
  chapterAction("合并章节", "点出同卷里前后相连的两章"),
  chapterAction("跨章移动段落", "标明迁出章、所搬段落与落点"),
  chapterAction("批量整理章节", "集中处理编排、取名、梗概及拆章遗留尾段"),
];

export const SKILL_OPTIONS: SkillOption[] = [
  ...CHAPTER_ACTIONS,
  ...SKILL_CARDS.map(({ label, description, prompt }) => ({ label, hint: description, prompt })),
];
