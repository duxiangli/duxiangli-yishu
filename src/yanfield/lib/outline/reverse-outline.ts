/**
 * 「从已有正文与记忆档案反推总纲」的上下文打包与 9 栏结构化解析（纯函数）。
 *
 * 目标：书籍已有正文或记忆档案时，必须把真实材料（章节摘要、开篇/最新章节片段、
 * 人物/地点/伏笔/规则档案）打包注入提示词，基于已写内容归纳反推，严禁白纸瞎编。
 */
import type { CharacterArcItem } from "./character-arcs";

export const REVERSE_OUTLINE_MARKER = "[EXISTING MANUSCRIPT & MEMORY — DERIVE FROM THIS]";

export interface ReverseOutlineSource {
  title?: string | null;
  synopsis?: string | null;
  /** 章节摘要（按章节顺序） */
  chapterSummaries?: ReadonlyArray<{ title: string; summary: string }> | null;
  /** 开篇章节片段 */
  openingExcerpt?: string | null;
  /** 最新章节片段 */
  latestExcerpt?: string | null;
  characters?: ReadonlyArray<{ name: string; identity?: string | null; role?: string | null }> | null;
  locations?: readonly string[] | null;
  foreshadows?: readonly string[] | null;
  worldRules?: readonly string[] | null;
  /** 总纲已有内容，用于「仅补空栏」与防覆盖提示 */
  existingOutline?: {
    premise?: string | null;
    theme?: string | null;
    tone?: string | null;
    mainPlot?: string | null;
    ending?: string | null;
    subplots?: readonly string[] | null;
    characterArcs?: readonly CharacterArcItem[] | null;
    worldRules?: readonly string[] | null;
  } | null;
}

function clip(text: string | null | undefined, max: number): string {
  const value = (text ?? "").trim();
  if (!value) return "";
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

/** 是否存在可用于反推的真实材料。 */
export function hasReverseSource(source: ReverseOutlineSource | null | undefined): boolean {
  if (!source) return false;
  if (source.chapterSummaries?.some((item) => clip(item.summary, 20))) return true;
  if (clip(source.openingExcerpt, 20) || clip(source.latestExcerpt, 20)) return true;
  if (source.characters?.length) return true;
  if (source.locations?.length || source.foreshadows?.length || source.worldRules?.length) return true;
  return false;
}

/** 总纲是否已有非空内容（用于「仅补空栏 / 覆盖重生成」提示）。 */
export function hasExistingOutlineContent(source: ReverseOutlineSource | null | undefined): boolean {
  const outline = source?.existingOutline;
  if (!outline) return false;
  if (clip(outline.premise, 1) || clip(outline.theme, 1) || clip(outline.tone, 1)) return true;
  if (clip(outline.mainPlot, 1) || clip(outline.ending, 1)) return true;
  if (outline.subplots?.length || outline.characterArcs?.length || outline.worldRules?.length) return true;
  return false;
}

/** 打包真实材料；无材料时返回空串（调用方据此决定是否展示反推入口）。 */
export function buildReverseOutlineContext(source: ReverseOutlineSource | null | undefined): string {
  if (!hasReverseSource(source) || !source) return "";
  const lines: string[] = [
    REVERSE_OUTLINE_MARKER,
    "以下是本书已经写出的真实材料，请严格基于这些内容归纳反推总纲，不得脱离已写内容白纸瞎编。",
  ];
  if (clip(source.title, 120)) lines.push(`书名：${clip(source.title, 120)}`);
  if (clip(source.synopsis, 400)) lines.push(`简介：${clip(source.synopsis, 400)}`);

  const summaries = (source.chapterSummaries ?? []).filter((item) => clip(item.summary, 1));
  if (summaries.length) {
    lines.push("【章节摘要】");
    summaries.slice(0, 30).forEach((item, index) => {
      lines.push(`${index + 1}. ${clip(item.title, 40)}：${clip(item.summary, 240)}`);
    });
  }
  if (clip(source.openingExcerpt, 600)) lines.push(`【开篇片段】\n${clip(source.openingExcerpt, 600)}`);
  if (clip(source.latestExcerpt, 600)) lines.push(`【最新章节片段】\n${clip(source.latestExcerpt, 600)}`);
  if (source.characters?.length) {
    lines.push(
      `【人物档案】${source.characters
        .slice(0, 20)
        .map((item) => `${item.name}${item.identity ? `（${item.identity}）` : ""}${item.role ? `·${item.role}` : ""}`)
        .join("；")}`,
    );
  }
  if (source.locations?.length) lines.push(`【地点档案】${source.locations.slice(0, 20).join("；")}`);
  if (source.foreshadows?.length) lines.push(`【伏笔档案】${source.foreshadows.slice(0, 20).join("；")}`);
  if (source.worldRules?.length) lines.push(`【既有世界规则】${source.worldRules.slice(0, 20).join("；")}`);
  return lines.join("\n");
}

export interface ReverseOutlineDraft {
  premise?: string;
  theme?: string;
  tone?: string;
  mainPlot?: string;
  ending?: string;
  subplots?: string[];
  characterArcs?: CharacterArcItem[];
  worldRules?: string[];
}

const FIELD_ALIASES: Array<{ key: keyof ReverseOutlineDraft; names: string[] }> = [
  { key: "premise", names: ["一句话故事", "故事一句话", "premise", "logline"] },
  { key: "theme", names: ["主题", "theme"] },
  { key: "tone", names: ["基调", "tone"] },
  { key: "mainPlot", names: ["主线", "main plot", "mainplot"] },
  { key: "ending", names: ["结局方向", "结局", "ending"] },
  { key: "subplots", names: ["支线", "subplots", "subplot"] },
  { key: "characterArcs", names: ["人物弧光", "角色弧光", "character arcs", "characterarcs"] },
  { key: "worldRules", names: ["世界硬规则", "世界规则", "world rules", "worldrules"] },
];

function splitList(value: string): string[] {
  return value
    .split(/\r?\n|；|;/)
    .map((item) => item.replace(/^\s*(?:[\d]+[.)、]|[-*•·])\s*/, "").trim())
    .filter(Boolean);
}

/**
 * 解析模型返回的 9 栏总纲；支持「字段：内容」分段与 Markdown 标题。
 * 未识别到的栏位保持 undefined，由调用方按「仅补空栏 / 覆盖」策略决定是否写入。
 */
export function parseReverseOutline(raw: string): ReverseOutlineDraft {
  const text = (raw ?? "").trim();
  if (!text) return {};
  const sections = new Map<keyof ReverseOutlineDraft, string[]>();
  let current: keyof ReverseOutlineDraft | null = null;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/^#{1,6}\s*/, "").replace(/^\s*[-*•]\s*/, "").trim();
    if (!line) continue;
    const colon = line.match(/^([^：:]{1,16})\s*[：:]\s*(.*)$/);
    if (colon) {
      const label = colon[1].trim().toLowerCase().replace(/\s+/g, "");
      const hit = FIELD_ALIASES.find((alias) => alias.names.some((name) => name.toLowerCase().replace(/\s+/g, "") === label));
      if (hit) {
        current = hit.key;
        const bucket = sections.get(current) ?? [];
        if (colon[2].trim()) bucket.push(colon[2].trim());
        sections.set(current, bucket);
        continue;
      }
    }
    if (current) {
      const bucket = sections.get(current) ?? [];
      bucket.push(line);
      sections.set(current, bucket);
    }
  }

  const draft: ReverseOutlineDraft = {};
  for (const [key, lines] of sections) {
    const joined = lines.join("\n").trim();
    if (!joined) continue;
    if (key === "subplots" || key === "worldRules") {
      draft[key] = splitList(joined);
    } else if (key === "characterArcs") {
      const arcs: CharacterArcItem[] = [];
      for (const item of splitList(joined)) {
        const sep = ["→", "->", "：", ":", "—", "-"].find((s) => item.indexOf(s) > 0);
        if (!sep) continue;
        const index = item.indexOf(sep);
        const character = item.slice(0, index).trim();
        const arc = item.slice(index + sep.length).trim();
        if (character && arc) arcs.push({ character, arc });
      }
      if (arcs.length) draft.characterArcs = arcs;
    } else {
      draft[key] = joined;
    }
  }
  return draft;
}

/** 仅补空栏：已有非空值一律保留，绝不覆盖作者手写设定。 */
export function mergeReverseOutline(
  existing: ReverseOutlineDraft,
  incoming: ReverseOutlineDraft,
): { draft: ReverseOutlineDraft; filled: string[]; skipped: string[] } {
  const draft: ReverseOutlineDraft = { ...existing };
  const filled: string[] = [];
  const skipped: string[] = [];
  const isEmpty = (value: unknown): boolean => {
    if (value === undefined || value === null) return true;
    if (typeof value === "string") return !value.trim();
    if (Array.isArray(value)) return value.length === 0;
    return false;
  };

  for (const alias of FIELD_ALIASES) {
    const key = alias.key;
    const next = incoming[key];
    if (next === undefined) continue;
    if (!isEmpty(existing[key])) {
      skipped.push(alias.names[0]);
      continue;
    }
    (draft as Record<string, unknown>)[key] = next;
    filled.push(alias.names[0]);
  }
  return { draft, filled, skipped };
}
