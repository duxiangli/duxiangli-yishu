/**
 * 总纲「世界硬规则 / 核心设定」注入块（纯函数）。
 *
 * 背景：v2 链路（continuity_auditor 逻辑诊断、patchOnly 按诊断改稿、scene_writer /
 * character_polish / deai 正文改写与去 AI 味）用的是 memory context-builder，
 * 它不含总纲；只有旧通路 lib/ai/context.ts 才读总纲。导致诊断与改稿拿不到世界硬规则。
 * 本模块把总纲核心设定与硬规则打成一段高优先级约束，供 v2 动态上下文注入。
 */
import type { NovelOutline } from "@/lib/types";

export const OUTLINE_CONSTRAINT_MARKER = "[OUTLINE & WORLD RULES — MUST OBEY]";

export interface OutlineConstraintInput {
  premise?: string | null;
  theme?: string | null;
  tone?: string | null;
  mainPlot?: string | null;
  ending?: string | null;
  subplots?: readonly string[] | null;
  characterArcs?: ReadonlyArray<{ character: string; arc: string }> | null;
  worldRules?: readonly string[] | null;
}

/** 把总纲压缩成一段「不可违背」的约束文本；总纲为空时返回空串（零注入）。 */
export function buildOutlineConstraintBlock(outline: OutlineConstraintInput | null | undefined): string {
  if (!outline) return "";
  const lines: string[] = [];
  const push = (label: string, value?: string | null) => {
    const text = (value ?? "").trim();
    if (text) lines.push(`${label}：${text}`);
  };
  push("一句话故事", outline.premise);
  push("主题", outline.theme);
  push("基调", outline.tone);
  push("主线", outline.mainPlot);
  push("结局方向", outline.ending);
  if (outline.subplots?.length) lines.push(`支线：${outline.subplots.join("；")}`);
  if (outline.characterArcs?.length) {
    lines.push(`人物弧光：${outline.characterArcs.map((item) => `${item.character}→${item.arc}`).join("；")}`);
  }
  const worldRules = (outline.worldRules ?? []).map((rule) => rule.trim()).filter(Boolean);
  if (!lines.length && !worldRules.length) return "";

  const header = [
    OUTLINE_CONSTRAINT_MARKER,
    "以下是作者写定的总纲与世界硬规则，属于最高优先级设定：诊断与改稿都不得违背，也不得自行编造与之冲突的设定。",
    worldRules.length
      ? "【世界硬规则】任何情节、对白或补丁只要违背下列硬规则，一律视为硬伤："
      : "【世界硬规则】当前未写定硬规则；若正文与总纲其它设定冲突，按总纲为准。",
  ];
  const rules = worldRules.map((rule, index) => `${index + 1}. ${rule}`);
  const tail = worldRules.length
    ? "逻辑审计必须把违背世界硬规则的情节判为硬伤并写明【定位】与【改法】；改稿补丁不得为了顺应当前段落而破坏硬规则。"
    : "";
  return [...header, ...rules, ...lines, tail].filter(Boolean).join("\n");
}

/** 从仓储读到的总纲行构造注入入参（保持字段可空，兼容旧数据）。 */
export function toOutlineConstraintInput(
  outline: Pick<NovelOutline, "premise" | "theme" | "tone" | "mainPlot" | "ending" | "subplots" | "characterArcs" | "worldRules"> | null | undefined,
): OutlineConstraintInput | null {
  if (!outline) return null;
  return {
    premise: outline.premise,
    theme: outline.theme,
    tone: outline.tone,
    mainPlot: outline.mainPlot,
    ending: outline.ending,
    subplots: outline.subplots ?? [],
    characterArcs: outline.characterArcs ?? [],
    worldRules: outline.worldRules ?? [],
  };
}
