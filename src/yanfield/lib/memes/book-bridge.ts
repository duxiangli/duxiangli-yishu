/**
 * 梗库双向使用通道纯函数（词典/技法 → 拉入本书；本书/技法/词典 → 带入写作 / 插入正文）。
 *
 * 无 Node / SQL 依赖，可安全进入浏览器包并直接用于离线单元/集成测试。
 */
import type { HandOffDetail } from "@/lib/editor/hand-off";
import type { Meme, MemeTaxonomySource } from "@/lib/types";
import { normalizeMemePhrase } from "./phrase";
import type { MemeTaxonomyValues } from "./taxonomy";

/** 本地词典浏览条目的最小结构（与 /api/memes/dict/local 对齐）。 */
export interface LocalDictMemeEntry {
  id: string;
  sourceId: string;
  sourceName: string;
  phrase: string;
  meaning: string;
  origin?: string;
  examples?: string[];
  tags?: string[];
  category?: string;
  year?: string;
  profanity?: boolean;
  offense?: boolean;
  alreadyImported?: boolean;
  inBook?: boolean;
}

export type PullableMemeSource =
  | { kind: "technique"; meme: Meme }
  | { kind: "dict"; item: LocalDictMemeEntry };

export type WritableMemeSource =
  | { kind: "book" | "technique"; meme: Meme }
  | { kind: "dict"; item: LocalDictMemeEntry };

export interface PullToBookPayload {
  novelId: string;
  phrase: string;
  category: string;
  tags: string[];
  tone: string;
  intensity: Meme["intensity"];
  adaptation: Meme["adaptation"];
  cooldownDays: number;
  source: string;
  enabled: boolean;
  taxonomy: Partial<MemeTaxonomyValues>;
}

function dedupeTags(values: Array<string | undefined | null>, max = 10): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of values) {
    const clean = (raw ?? "").trim().slice(0, 24);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= max) break;
  }
  return out;
}

/** 构造词典条目的释义/出处/例句摘要（落入现有 propagationPath 列，≤ 400 字符，不改 Schema）。 */
export function formatDictMeaningNote(item: Pick<LocalDictMemeEntry, "meaning" | "origin" | "examples">): string {
  const parts: string[] = [];
  const meaning = (item.meaning ?? "").trim();
  const origin = (item.origin ?? "").trim();
  const example = (item.examples ?? []).map((s) => s.trim()).find(Boolean) ?? "";
  if (meaning) parts.push(`释义：${meaning}`);
  if (origin) parts.push(`出处：${origin}`);
  if (example) parts.push(`例句：${example}`);
  return parts.join("\n").slice(0, 400);
}

/**
 * 判断候选词条是否已在当前书中（按归一化词条标题或源 ID 去重）。
 * 只认绑定到当前书（novelId !== null）或显式传入的本书集合。
 */
export function isMemeInBook(
  candidate: { phrase: string; sourceEntryId?: string | null },
  bookMemes: ReadonlyArray<Pick<Meme, "id" | "novelId" | "phrase" | "normalizedPhrase" | "tags">>,
  novelId?: string | null,
): boolean {
  const targetNorm = normalizeMemePhrase(candidate.phrase);
  if (!targetNorm) return false;
  const sourceId = (candidate.sourceEntryId ?? "").trim();
  for (const meme of bookMemes) {
    if (novelId && meme.novelId !== novelId) continue;
    const existingNorm = meme.normalizedPhrase || normalizeMemePhrase(meme.phrase);
    if (existingNorm === targetNorm) return true;
    if (sourceId && meme.id === sourceId) return true;
  }
  return false;
}

/** 构造「词典 / 技法 → 拉入本书」的 POST /api/memes 请求体：绑定 novelId，默认状态为入库待埋（fermentationStage: null）。 */
export function buildPullToBookPayload(source: PullableMemeSource, novelId: string): PullToBookPayload {
  const targetNovelId = novelId.trim();
  if (!targetNovelId) throw new Error("novelId 不能为空");

  if (source.kind === "technique") {
    const { meme } = source;
    const sourceLabel = meme.source?.trim() || "内置写作技法库";
    return {
      novelId: targetNovelId,
      phrase: meme.phrase.trim(),
      category: meme.category?.trim() || "写作技法",
      tags: dedupeTags([...(meme.tags ?? []), sourceLabel]),
      tone: meme.tone ?? "",
      intensity: meme.intensity ?? "medium",
      adaptation: meme.adaptation ?? "adapted",
      cooldownDays: meme.cooldownDays ?? 0,
      source: sourceLabel,
      enabled: true,
      taxonomy: {
        sourceKind: (meme.sourceKind ?? "allusion") as MemeTaxonomySource,
        vitalityTier: meme.vitalityTier ?? null,
        triggerMechanisms: [...(meme.triggerMechanisms ?? [])],
        carrierForm: meme.carrierForm ?? "construction",
        audienceLayer: meme.audienceLayer ?? null,
        originEngine: meme.originEngine ?? null,
        allowedFactions: [...(meme.allowedFactions ?? [])],
        forbiddenFactions: [...(meme.forbiddenFactions ?? [])],
        propagationPath: meme.propagationPath ?? "",
        // 拉入本书默认固定为「入库待埋」（NULL），等正文首次埋设后再推进发酵
        fermentationStage: null,
        literalTransparency: meme.literalTransparency ?? "medium",
        shellSwapReady: meme.shellSwapReady ?? false,
      },
    };
  }

  const { item } = source;
  const sourceLabel = item.sourceName?.trim() || "本地词典";
  const category = item.category?.trim() || sourceLabel;
  return {
    novelId: targetNovelId,
    phrase: item.phrase.trim(),
    category,
    tags: dedupeTags([...(item.tags ?? []), sourceLabel, item.year ? `${item.year}` : null]),
    tone: "",
    intensity: "medium",
    adaptation: "adapted",
    cooldownDays: 14,
    source: sourceLabel,
    enabled: true,
    taxonomy: {
      sourceKind: "meme",
      vitalityTier: "T3",
      carrierForm: "construction",
      propagationPath: formatDictMeaningNote(item),
      // 拉入本书默认固定为「入库待埋」（NULL）
      fermentationStage: null,
      literalTransparency: "medium",
      shellSwapReady: false,
    },
  };
}

function summarizeSourceForWriting(source: WritableMemeSource): {
  idKey: string;
  phrase: string;
  originLabel: string;
  definition: string;
  extraNotes: string[];
  dbMeme: Meme | null;
} {
  if (source.kind === "dict") {
    const { item } = source;
    const extra: string[] = [];
    if (item.origin?.trim()) extra.push(`出处：${item.origin.trim()}`);
    if (item.examples?.length) extra.push(`例句：${item.examples.slice(0, 2).join(" / ")}`);
    if (item.tags?.length) extra.push(`标签：${item.tags.join("、")}`);
    return {
      idKey: item.id || item.phrase,
      phrase: item.phrase.trim(),
      originLabel: [item.sourceName, item.category].filter(Boolean).join(" · ") || "本地词典",
      definition: item.meaning?.trim() || "参考该词条语感与反差效果",
      extraNotes: extra,
      dbMeme: null,
    };
  }

  const { meme } = source;
  const extra: string[] = [];
  if (meme.tone?.trim()) extra.push(`语气：${meme.tone.trim()}`);
  if (meme.tags?.length) extra.push(`标签：${meme.tags.join("、")}`);
  if (meme.allowedFactions?.length) extra.push(`允许阵营：${meme.allowedFactions.join("、")}`);
  if (meme.forbiddenFactions?.length) extra.push(`禁止阵营：${meme.forbiddenFactions.join("、")}`);
  if (meme.vitalityTier || meme.audienceLayer) {
    extra.push(`分级：${meme.vitalityTier ?? "未分级"} / ${meme.audienceLayer ?? "未分级"}${meme.shellSwapReady ? "（已拆壳）" : ""}`);
  }
  const definition = meme.propagationPath?.trim()
    || [meme.category, meme.source].filter(Boolean).join(" · ")
    || "结合剧情语境自然化用";
  return {
    idKey: meme.id,
    phrase: meme.phrase.trim(),
    originLabel: [meme.source || (source.kind === "technique" ? "通用技法库" : "本书梗库"), meme.category].filter(Boolean).join(" · "),
    definition,
    extraNotes: extra,
    dbMeme: meme,
  };
}

/**
 * 构造「带入写作」交接载荷：打开/聚焦右侧 AI 助手，预填附件徽标 + 参考上下文 + 可编辑提示词，
 * 严格设置 autoSend = false，绝不自动发送。
 */
export function buildMemeWritingHandOff(
  source: WritableMemeSource,
  options?: { chapterId?: string | null },
): HandOffDetail {
  const info = summarizeSourceForWriting(source);
  const compactDef = info.definition.replace(/\s+/g, " ").slice(0, 120);
  const scenePackLines = [
    `【参考梗上下文】`,
    `词条：${info.phrase}`,
    `来源与分类：${info.originLabel}`,
    `核心定义与用法：${info.definition}`,
    ...info.extraNotes,
    `写作使用要求：请结合当前章节剧情与人物身份自然融入或拆壳转译，不要生硬解释梗义，也不要让不该知晓该词的角色脱口而出。`,
  ];

  return {
    reference: options?.chapterId ? { type: "chapter", id: options.chapterId, label: "当前章节" } : null,
    taskId: `meme-writing:${info.idKey}`,
    taskLabel: `参考梗 · ${info.phrase}`,
    skillId: "scene_writer",
    autoSend: false,
    patchOnly: false,
    hint: `${compactDef}（仅预填不自动发送，可补充要埋在哪一段或转译要求后再发；点 × 可移除）`,
    prompt: `请参考附带的梗「${info.phrase}」，帮我构思或改写一段自然融入（或拆壳转译）的正文：`,
    scenePackText: scenePackLines.join("\n"),
    ...(info.dbMeme
      ? {
          memes: {
            ids: [info.dbMeme.id],
            intensity: info.dbMeme.intensity,
            adaptation: info.dbMeme.adaptation,
          },
        }
      : {}),
  };
}

/** 构造「插入正文」的简明行内备注文本（只做行内插入，不破坏段落结构，不覆盖选区）。 */
export function buildMemeInsertSnippet(source: WritableMemeSource): string {
  const info = summarizeSourceForWriting(source);
  const firstLine = info.definition
    .split(/\r?\n/)
    .map((line) => line.replace(/^(?:释义|传播路径|写法要领)：/, "").trim())
    .find(Boolean) ?? "";
  const shortNote = firstLine.length > 36 ? `${firstLine.slice(0, 36)}…` : firstLine;
  return shortNote ? `【梗：${info.phrase}｜${shortNote}】` : `【梗：${info.phrase}】`;
}
