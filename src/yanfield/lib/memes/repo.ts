/** 热梗库数据访问层；纯函数在 lib/memes/{phrase,cooldown,pack,prompt}.ts。 */

import { all, get, nowIso, run, tx, type Row } from "@/lib/db";
import { uid } from "@/lib/ui/cn";
import type { Meme, MemeAdaptation, MemeFermentationStage, MemeInjection, MemeIntensity, MemeSubscription, MemeUsage } from "@/lib/types";
import type { AgentRun } from "@/lib/ai/agent/types";
import { memeScopeKey, normalizeMemePhrase } from "./phrase";
import { listChapters } from "@/lib/repo";
import { MEME_TAXONOMY_DEFAULTS, normalizeMemeTaxonomy, parseEnumOrNull, parseStringList, type MemeTaxonomyValues } from "./taxonomy";
import { MEME_FERMENTATION_STAGES, canAdvanceFermentation, nextFermentationStage, type MemeOccurrence } from "./fermentation";
import {
  mergeMemePack,
  parseMemePack,
  serializeMemePack,
  type MemePack,
  type MemePackItem,
  type MemePackMergeStrategy,
} from "./pack";

const INTENSITIES: MemeIntensity[] = ["light", "medium", "heavy"];
const ADAPTATIONS: MemeAdaptation[] = ["auto", "direct", "adapted"];
const URL_LIKE = /(?:[a-z][a-z0-9+.-]*:\/\/|^www\.)/i;

function memeFromRow(row: Row): Meme {
  return {
    id: String(row.id),
    novelId: row.novel_id == null ? null : String(row.novel_id),
    phrase: String(row.phrase ?? ""),
    normalizedPhrase: String(row.normalized_phrase ?? ""),
    category: String(row.category ?? "通用"),
    tags: safeJsonArray(row.tags),
    tone: String(row.tone ?? ""),
    intensity: INTENSITIES.includes(row.intensity as MemeIntensity) ? row.intensity as MemeIntensity : "medium",
    adaptation: ADAPTATIONS.includes(row.adaptation as MemeAdaptation) ? row.adaptation as MemeAdaptation : "auto",
    cooldownDays: Number(row.cooldown_days ?? 14),
    enabled: Number(row.enabled ?? 1) === 1,
    source: String(row.source ?? ""),
    deletedAt: row.deleted_at == null ? null : String(row.deleted_at),
    createdAt: String(row.created_at ?? ""),
    updatedAt: String(row.updated_at ?? ""),
    lastUsedAt: row.last_used_at == null ? null : String(row.last_used_at),
    usageCount: row.usage_count == null ? 0 : Number(row.usage_count),
    // v19 四维坐标与发酵字段：旧库/备份 scratch 库缺列时统一回落安全默认值（fermentationStage 保持 null）
    ...normalizeMemeTaxonomy({
      sourceKind: row.source_kind,
      vitalityTier: row.vitality_tier,
      triggerMechanisms: row.trigger_mechanisms,
      carrierForm: row.carrier_form,
      audienceLayer: row.audience_layer,
      originEngine: row.origin_engine,
      allowedFactions: row.allowed_factions,
      forbiddenFactions: row.forbidden_factions,
      propagationPath: row.propagation_path,
      fermentationStage: row.fermentation_stage,
      literalTransparency: row.literal_transparency,
      shellSwapReady: Number(row.shell_swap_ready ?? 0) === 1,
    } as Partial<MemeTaxonomyValues>),
  };
}

function safeJsonArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string");
  if (typeof value !== "string") return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function cleanSource(value: unknown): string {
  const source = typeof value === "string" ? value.trim().slice(0, 200) : "";
  if (URL_LIKE.test(source)) throw new Error("热梗来源只能是纯文本，不能是 URL");
  return source;
}

function cleanTags(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((item): item is string => typeof item === "string")
    .map((item) => item.trim().slice(0, 24)).filter(Boolean))].slice(0, 10);
}

function cleanCategory(value: unknown): string {
  const category = typeof value === "string" ? value.trim().slice(0, 40) : "";
  return category || "通用";
}

function cleanPhrase(value: unknown): { phrase: string; normalized: string } {
  const phrase = typeof value === "string" ? value.trim().slice(0, 120) : "";
  const normalized = normalizeMemePhrase(phrase);
  if (!phrase || !normalized) throw new Error("热梗短语不能为空");
  return { phrase, normalized };
}

function assertNovel(novelId: string | null): void {
  if (novelId && !get("SELECT 1 FROM novels WHERE id = ?", [novelId])) throw new Error("作品不存在");
}

function usageStats(novelId: string | null): Map<string, { lastUsedAt: string | null; usageCount: number }> {
  const rows = novelId
    ? all<Row>("SELECT meme_id, MAX(created_at) AS last_used_at, COUNT(*) AS usage_count FROM meme_usages WHERE novel_id = ? GROUP BY meme_id", [novelId])
    : all<Row>("SELECT meme_id, MAX(created_at) AS last_used_at, COUNT(*) AS usage_count FROM meme_usages GROUP BY meme_id");
  return new Map(rows.map((row) => [String(row.meme_id), {
    lastUsedAt: row.last_used_at == null ? null : String(row.last_used_at),
    usageCount: Number(row.usage_count ?? 0),
  }]));
}

export function listMemes(input: { novelId?: string | null; category?: string; query?: string } = {}): Meme[] {
  const novelId = input.novelId ?? null;
  const where = ["m.deleted_at IS NULL"];
  const params: unknown[] = [];
  if (novelId) {
    where.push("(m.novel_id IS NULL OR m.novel_id = ?)");
    params.push(novelId);
  } else {
    where.push("m.novel_id IS NULL");
  }
  if (input.category) {
    where.push("m.category = ?");
    params.push(cleanCategory(input.category));
  }
  const keyword = normalizeMemePhrase(input.query ?? "");
  if (keyword) {
    where.push("(m.normalized_phrase LIKE ? OR m.phrase LIKE ? OR m.tags LIKE ?)");
    const like = `%${keyword}%`;
    params.push(like, like, like);
  }
  const rows = all<Row>(`SELECT m.* FROM memes m WHERE ${where.join(" AND ")} ORDER BY (m.novel_id IS NOT NULL) DESC, m.category, m.updated_at DESC LIMIT 1000`, params);
  const stats = usageStats(novelId);
  return rows.map((row) => {
    const stat = stats.get(String(row.id));
    return { ...memeFromRow(row), lastUsedAt: stat?.lastUsedAt ?? null, usageCount: stat?.usageCount ?? 0 };
  });
}

export function getMeme(id: string): Meme | undefined {
  const row = get<Row>("SELECT * FROM memes WHERE id = ? AND deleted_at IS NULL", [id]);
  return row ? memeFromRow(row) : undefined;
}

export function createMeme(input: {
  novelId?: string | null;
  phrase: string;
  category?: string;
  tags?: unknown;
  tone?: string;
  intensity?: unknown;
  adaptation?: unknown;
  cooldownDays?: unknown;
  source?: unknown;
  enabled?: boolean;
  /** v19 四维坐标与发酵字段；缺省回落安全默认值（fermentationStage = null）。 */
  taxonomy?: Partial<MemeTaxonomyValues>;
}): Meme {
  const novelId = input.novelId ?? null;
  assertNovel(novelId);
  const { phrase, normalized } = cleanPhrase(input.phrase);
  const category = cleanCategory(input.category);
  const existing = get<Row>(
    "SELECT * FROM memes WHERE deleted_at IS NULL AND COALESCE(novel_id, '') = COALESCE(?, '') AND normalized_phrase = ?",
    [novelId, normalized],
  );
  if (existing) return getMeme(String(existing.id))!;
  const intensity = INTENSITIES.includes(input.intensity as MemeIntensity) ? input.intensity as MemeIntensity : "medium";
  const adaptation = ADAPTATIONS.includes(input.adaptation as MemeAdaptation) ? input.adaptation as MemeAdaptation : "auto";
  const cooldownDays = Math.max(0, Math.min(365, Number(input.cooldownDays ?? 14) || 0));
  const tax = normalizeMemeTaxonomy(input.taxonomy);
  const now = nowIso();
  const id = uid("meme");
  run(
    `INSERT INTO memes (id,novel_id,phrase,normalized_phrase,category,tags,tone,intensity,adaptation,cooldown_days,enabled,source,deleted_at,created_at,updated_at,
       source_kind,vitality_tier,trigger_mechanisms,carrier_form,audience_layer,origin_engine,allowed_factions,forbidden_factions,propagation_path,fermentation_stage,literal_transparency,shell_swap_ready)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [id, novelId, phrase, normalized, category, JSON.stringify(cleanTags(input.tags)), String(input.tone ?? "").trim().slice(0, 40),
      intensity, adaptation, Math.round(cooldownDays), input.enabled === false ? 0 : 1, cleanSource(input.source), null, now, now,
      tax.sourceKind, tax.vitalityTier, JSON.stringify(tax.triggerMechanisms), tax.carrierForm, tax.audienceLayer, tax.originEngine,
      JSON.stringify(tax.allowedFactions), JSON.stringify(tax.forbiddenFactions), tax.propagationPath, tax.fermentationStage,
      tax.literalTransparency, tax.shellSwapReady ? 1 : 0],
  );
  return getMeme(id)!;
}

export function updateMeme(id: string, input: Partial<{
  phrase: string;
  category: string;
  tags: unknown;
  tone: string;
  intensity: unknown;
  adaptation: unknown;
  cooldownDays: unknown;
  source: unknown;
  enabled: boolean;
  /** v19 四维坐标与发酵字段；未提供时保持原值。 */
  taxonomy: Partial<MemeTaxonomyValues>;
}>): Meme {
  const current = getMeme(id);
  if (!current) throw new Error("热梗不存在");
  const nextPhrase = input.phrase === undefined ? { phrase: current.phrase, normalized: current.normalizedPhrase } : cleanPhrase(input.phrase);
  const conflict = get<Row>(
    "SELECT id FROM memes WHERE deleted_at IS NULL AND id <> ? AND COALESCE(novel_id, '') = COALESCE(?, '') AND normalized_phrase = ?",
    [id, current.novelId, nextPhrase.normalized],
  );
  if (conflict) throw new Error("同一范围已有相同热梗");
  const intensity = input.intensity === undefined ? current.intensity : INTENSITIES.includes(input.intensity as MemeIntensity) ? input.intensity as MemeIntensity : current.intensity;
  const adaptation = input.adaptation === undefined ? current.adaptation : ADAPTATIONS.includes(input.adaptation as MemeAdaptation) ? input.adaptation as MemeAdaptation : current.adaptation;
  const tax = input.taxonomy === undefined
    ? normalizeMemeTaxonomy({
        sourceKind: current.sourceKind,
        vitalityTier: current.vitalityTier,
        triggerMechanisms: current.triggerMechanisms,
        carrierForm: current.carrierForm,
        audienceLayer: current.audienceLayer,
        originEngine: current.originEngine,
        allowedFactions: current.allowedFactions,
        forbiddenFactions: current.forbiddenFactions,
        propagationPath: current.propagationPath,
        fermentationStage: current.fermentationStage,
        literalTransparency: current.literalTransparency,
        shellSwapReady: current.shellSwapReady,
      })
    : normalizeMemeTaxonomy({ ...current, ...input.taxonomy } as Partial<MemeTaxonomyValues>);
  run(
    `UPDATE memes SET phrase=?, normalized_phrase=?, category=?, tags=?, tone=?, intensity=?, adaptation=?, cooldown_days=?, enabled=?, source=?, updated_at=?,
       source_kind=?, vitality_tier=?, trigger_mechanisms=?, carrier_form=?, audience_layer=?, origin_engine=?, allowed_factions=?, forbidden_factions=?,
       propagation_path=?, fermentation_stage=?, literal_transparency=?, shell_swap_ready=?
     WHERE id=?`,
    [nextPhrase.phrase, nextPhrase.normalized,
      input.category === undefined ? current.category : cleanCategory(input.category),
      input.tags === undefined ? JSON.stringify(current.tags) : JSON.stringify(cleanTags(input.tags)),
      input.tone === undefined ? current.tone : String(input.tone).trim().slice(0, 40),
      intensity, adaptation,
      input.cooldownDays === undefined ? current.cooldownDays : Math.max(0, Math.min(365, Number(input.cooldownDays) || 0)),
      input.enabled === undefined ? (current.enabled ? 1 : 0) : input.enabled ? 1 : 0,
      input.source === undefined ? current.source : cleanSource(input.source),
      nowIso(),
      tax.sourceKind, tax.vitalityTier, JSON.stringify(tax.triggerMechanisms), tax.carrierForm, tax.audienceLayer, tax.originEngine,
      JSON.stringify(tax.allowedFactions), JSON.stringify(tax.forbiddenFactions), tax.propagationPath, tax.fermentationStage,
      tax.literalTransparency, tax.shellSwapReady ? 1 : 0,
      id],
  );
  return getMeme(id)!;
}

export function softDeleteMeme(id: string): void {
  if (!getMeme(id)) throw new Error("热梗不存在");
  run("UPDATE memes SET deleted_at=?, updated_at=? WHERE id=?", [nowIso(), nowIso(), id]);
}

export function listSubscriptions(novelId: string): MemeSubscription[] {
  return all<Row>("SELECT * FROM meme_subscriptions WHERE novel_id = ? ORDER BY category", [novelId]).map((row) => ({
    novelId: String(row.novel_id),
    category: String(row.category),
    enabled: Number(row.enabled ?? 1) === 1,
    updatedAt: String(row.updated_at ?? ""),
  }));
}

export function setSubscription(novelId: string, category: string, enabled: boolean): MemeSubscription {
  assertNovel(novelId);
  const clean = cleanCategory(category);
  const now = nowIso();
  run(
    "INSERT INTO meme_subscriptions (novel_id,category,enabled,updated_at) VALUES (?,?,?,?) ON CONFLICT(novel_id,category) DO UPDATE SET enabled=excluded.enabled, updated_at=excluded.updated_at",
    [novelId, clean, enabled ? 1 : 0, now],
  );
  return { novelId, category: clean, enabled, updatedAt: now };
}

export function categorySubscribed(novelId: string, category: string, subscriptions: MemeSubscription[]): boolean {
  if (!subscriptions.length) return true;
  return subscriptions.some((item) => item.category === cleanCategory(category) && item.enabled);
}

export function listMemeCategories(novelId: string): string[] {
  return all<{ category: string }>(
    "SELECT DISTINCT category FROM memes WHERE deleted_at IS NULL AND (novel_id IS NULL OR novel_id = ?) ORDER BY category",
    [novelId],
  ).map((row) => row.category);
}

export function getMemeCandidatesForInjection(input: { ids: string[]; novelId: string }): Meme[] {
  if (!input.ids.length) return [];
  const memes = listMemes({ novelId: input.novelId });
  const byId = new Map(memes.map((meme) => [meme.id, meme]));
  return input.ids.map((id) => byId.get(id)).filter((meme): meme is Meme => Boolean(meme));
}

function chapterNumber(novelId: string, chapterId: string): number {
  const index = listChapters(novelId).findIndex((chapter) => chapter.id === chapterId);
  return index >= 0 ? index + 1 : 0;
}

function insertUsage(input: {
  novelId: string;
  chapterId: string | null;
  chapterNum: number;
  memeId: string;
  source: "manual" | "ai";
  mode: "direct" | "adapted";
  phraseUsed: string;
  runId: string | null;
  changeId: string | null;
}): void {
  run(
    `INSERT OR IGNORE INTO meme_usages (id,novel_id,chapter_id,chapter_num,meme_id,source,mode,phrase_used,run_id,change_id,created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    [uid("meme_usage"), input.novelId, input.chapterId, input.chapterNum, input.memeId, input.source, input.mode, input.phraseUsed, input.runId, input.changeId, nowIso()],
  );
}

export function recordManualMemeUsage(input: { memeId: string; novelId: string; chapterId?: string | null }): MemeUsage {
  const meme = getMeme(input.memeId);
  if (!meme || (meme.novelId && meme.novelId !== input.novelId)) throw new Error("热梗不属于该作品");
  let chapterId: string | null = input.chapterId ?? null;
  if (chapterId) {
    const chapter = get<Row>("SELECT id, novel_id FROM chapters WHERE id = ?", [chapterId]);
    if (!chapter || String(chapter.novel_id) !== input.novelId) throw new Error("章节不属于该作品");
  } else {
    chapterId = null;
  }
  insertUsage({
    novelId: input.novelId,
    chapterId,
    chapterNum: chapterId ? chapterNumber(input.novelId, chapterId) : 0,
    memeId: meme.id,
    source: "manual",
    mode: "direct",
    phraseUsed: meme.phrase,
    runId: null,
    changeId: null,
  });
  return all<Row>("SELECT * FROM meme_usages WHERE novel_id = ? AND meme_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1", [input.novelId, meme.id])
    .map(usageFromRow)[0]!;
}

function usageFromRow(row: Row): MemeUsage {
  return {
    id: String(row.id),
    novelId: String(row.novel_id),
    chapterId: row.chapter_id == null ? null : String(row.chapter_id),
    chapterNum: Number(row.chapter_num ?? 0),
    memeId: String(row.meme_id),
    source: row.source === "ai" ? "ai" : "manual",
    mode: row.mode === "adapted" ? "adapted" : "direct",
    phraseUsed: String(row.phrase_used ?? ""),
    runId: row.run_id == null ? null : String(row.run_id),
    changeId: row.change_id == null ? null : String(row.change_id),
    createdAt: String(row.created_at ?? ""),
    // v19 出场轨迹扩展列：旧记录为 NULL，原样兼容
    fermentationStage: parseEnumOrNull(row.fermentation_stage, MEME_FERMENTATION_STAGES),
    sceneSummary: row.scene_summary == null ? null : String(row.scene_summary),
    characters: row.characters == null ? null : parseStringList(row.characters),
    anchorDetail: row.anchor_detail == null ? null : String(row.anchor_detail),
  };
}

/** AI 改动只有通过 applyChanges 的锁金句终审后才会调用。 */
export function recordRunMemeUsages(runRecord: AgentRun, changeId: string, chapterId: string, chapterNum: number): void {
  const injection = runRecord.requestContext?.memes;
  if (!injection?.ids.length) return;
  const memes = getMemeCandidatesForInjection({ ids: injection.ids, novelId: runRecord.novelId });
  for (const meme of memes) {
    const mode = injection.adaptation === "direct"
      ? "direct"
      : injection.adaptation === "adapted"
        ? "adapted"
        : meme.adaptation === "direct" ? "direct" : "adapted";
    insertUsage({
      novelId: runRecord.novelId,
      chapterId,
      chapterNum,
      memeId: meme.id,
      source: "ai",
      mode,
      phraseUsed: meme.phrase,
      runId: runRecord.id,
      changeId,
    });
  }
}

export function deleteRunMemeUsages(runId: string, changeId: string): void {
  run("DELETE FROM meme_usages WHERE run_id = ? AND change_id = ?", [runId, changeId]);
}

export function exportMemePack(input: { novelId?: string | null; scope: "library" | "book" }): MemePack {
  const novelId = input.scope === "book" ? input.novelId ?? null : null;
  if (input.scope === "book" && !novelId) throw new Error("导出单书梗包需要 novelId");
  const rows = all<Row>(
    input.scope === "book"
      ? "SELECT * FROM memes WHERE deleted_at IS NULL AND novel_id = ? ORDER BY category, updated_at DESC"
      : "SELECT * FROM memes WHERE deleted_at IS NULL AND novel_id IS NULL ORDER BY category, updated_at DESC",
    novelId ? [novelId] : [],
  );
  return serializeMemePack({
    scope: input.scope,
    novelId,
    memes: rows.map(memeFromRow).map((meme) => ({
      phrase: meme.phrase,
      category: meme.category,
      tags: meme.tags,
      tone: meme.tone,
      intensity: meme.intensity,
      adaptation: meme.adaptation,
      cooldownDays: meme.cooldownDays,
      source: meme.source,
    })),
  });
}

export function importMemePack(input: {
  novelId: string | null;
  pack: unknown;
  strategy: MemePackMergeStrategy;
}): { created: number; updated: number; deleted: number } {
  const parsed = parseMemePack(input.pack);
  if (!parsed.pack) throw new Error(parsed.errors.join("；"));
  const pack = parsed.pack;
  if (pack.scope === "book" && (!input.novelId || (pack.novelId && pack.novelId !== input.novelId))) {
    throw new Error("单书梗包与目标作品不匹配");
  }
  if (pack.scope === "library") assertNovel(null);
  const targetNovelId = pack.scope === "book" ? input.novelId : null;
  const existing = all<Row>(
    "SELECT id, novel_id, normalized_phrase, deleted_at FROM memes WHERE deleted_at IS NULL AND COALESCE(novel_id, '') = COALESCE(?, '')",
    [targetNovelId],
  ).map((row) => ({
    id: String(row.id),
    novelId: row.novel_id == null ? null : String(row.novel_id),
    normalizedPhrase: String(row.normalized_phrase ?? ""),
    deletedAt: row.deleted_at == null ? null : String(row.deleted_at),
  }));
  const plan = mergeMemePack({ existing, pack, novelId: targetNovelId, strategy: input.strategy });
  return tx(() => {
    for (const item of plan.create) insertPackItem(targetNovelId, item);
    for (const entry of plan.update) updateMemeFields(entry.id, entry.item);
    for (const id of plan.deleteIds) softDeleteMeme(id);
    return { created: plan.create.length, updated: plan.update.length, deleted: plan.deleteIds.length };
  });
}

function insertPackItem(novelId: string | null, item: MemePackItem): void {
  const { phrase, normalized } = cleanPhrase(item.phrase);
  const now = nowIso();
  run(
    `INSERT INTO memes (id,novel_id,phrase,normalized_phrase,category,tags,tone,intensity,adaptation,cooldown_days,enabled,source,deleted_at,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [uid("meme"), novelId, phrase, normalized, cleanCategory(item.category), JSON.stringify(cleanTags(item.tags)), String(item.tone ?? "").trim().slice(0, 40),
      INTENSITIES.includes(item.intensity as MemeIntensity) ? item.intensity : "medium",
      ADAPTATIONS.includes(item.adaptation as MemeAdaptation) ? item.adaptation : "auto",
      Math.max(0, Math.min(365, Number(item.cooldownDays ?? 14) || 0)), 1, cleanSource(item.source), null, now, now],
  );
}

function updateMemeFields(id: string, item: MemePackItem): void {
  updateMeme(id, {
    phrase: item.phrase,
    category: item.category,
    tags: item.tags,
    tone: item.tone,
    intensity: item.intensity,
    adaptation: item.adaptation,
    cooldownDays: item.cooldownDays,
    source: item.source,
  });
}

/* ============================== v19 出场轨迹与发酵 ============================== */

/** 出场轨迹：复用 meme_usages（单一事实源），扩展列全部可空。 */
export function listMemeOccurrences(input: { memeId: string; novelId: string }): MemeUsage[] {
  return all<Row>(
    "SELECT * FROM meme_usages WHERE novel_id = ? AND meme_id = ? ORDER BY chapter_num ASC, created_at ASC",
    [input.novelId, input.memeId],
  ).map(usageFromRow);
}

/** 记录一次出场（回调）：可附带当次发酵阶段、场景摘要、关联角色与物理/动作锚点。 */
export function recordMemeOccurrence(input: {
  memeId: string;
  novelId: string;
  chapterId?: string | null;
  fermentationStage?: MemeFermentationStage | null;
  sceneSummary?: string;
  characters?: string[];
  anchorDetail?: string;
  source?: "manual" | "ai";
  mode?: "direct" | "adapted";
  phraseUsed?: string;
}): MemeUsage {
  const meme = getMeme(input.memeId);
  if (!meme || (meme.novelId && meme.novelId !== input.novelId)) throw new Error("热梗不属于该作品");
  let chapterId: string | null = input.chapterId ?? null;
  if (chapterId) {
    const chapter = get<Row>("SELECT id, novel_id FROM chapters WHERE id = ?", [chapterId]);
    if (!chapter || String(chapter.novel_id) !== input.novelId) throw new Error("章节不属于该作品");
  }
  const stage = input.fermentationStage === undefined ? meme.fermentationStage ?? null : input.fermentationStage;
  run(
    `INSERT INTO meme_usages (id,novel_id,chapter_id,chapter_num,meme_id,source,mode,phrase_used,run_id,change_id,created_at,fermentation_stage,scene_summary,characters,anchor_detail)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      uid("meme_usage"), input.novelId, chapterId, chapterId ? chapterNumber(input.novelId, chapterId) : 0, meme.id,
      input.source === "ai" ? "ai" : "manual", input.mode === "adapted" ? "adapted" : "direct",
      input.phraseUsed ?? meme.phrase, null, null, nowIso(), stage,
      input.sceneSummary ? input.sceneSummary.trim().slice(0, 400) : null,
      input.characters?.length ? JSON.stringify(parseStringList(input.characters)) : null,
      input.anchorDetail ? input.anchorDetail.trim().slice(0, 200) : null,
    ],
  );
  return all<Row>(
    "SELECT * FROM meme_usages WHERE novel_id = ? AND meme_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1",
    [input.novelId, meme.id],
  ).map(usageFromRow)[0]!;
}

/**
 * 手动指定发酵阶段：允许跳级与回退（作者手滑校正、删改章节、补录前文老梗都需要），
 * 只返回 `stepwise` 供 UI 给温和提示，绝不阻断写入。null = 回到入库待埋。
 */
export function setMemeFermentationStage(
  memeId: string,
  stage: MemeFermentationStage | null,
): { meme: Meme; stepwise: boolean } {
  const current = getMeme(memeId);
  if (!current) throw new Error("热梗不存在");
  const meme = updateMeme(memeId, { taxonomy: { fermentationStage: stage } });
  return { meme, stepwise: stage !== null && canAdvanceFermentation(current.fermentationStage, stage) };
}

/** 推荐下一阶段（严格逐级）；已到末阶段或未埋设时按状态机返回。 */
export function nextMemeFermentationStage(memeId: string): MemeFermentationStage | null {
  const current = getMeme(memeId);
  if (!current) throw new Error("热梗不存在");
  return nextFermentationStage(current.fermentationStage);
}

/** 防雷规则引擎所需聚合：每条梗的出场轨迹 + 其最近一次 seeded 所在章节的 seeded 词条数。 */
export function listMemeGuardrailContext(novelId: string): {
  occurrencesByMemeId: Map<string, MemeOccurrence[]>;
  seededCountByMemeId: Map<string, number>;
} {
  const rows = all<Row>(
    "SELECT meme_id, chapter_num, fermentation_stage FROM meme_usages WHERE novel_id = ? ORDER BY chapter_num ASC, created_at ASC",
    [novelId],
  );
  const occurrencesByMemeId = new Map<string, MemeOccurrence[]>();
  const seededByChapter = new Map<number, Set<string>>();
  const lastSeededChapterByMeme = new Map<string, number>();
  for (const row of rows) {
    const memeId = String(row.meme_id);
    const chapterNum = Number(row.chapter_num ?? 0);
    const stage = parseEnumOrNull(row.fermentation_stage, MEME_FERMENTATION_STAGES);
    const list = occurrencesByMemeId.get(memeId) ?? [];
    list.push({ chapterNum, fermentationStage: stage });
    occurrencesByMemeId.set(memeId, list);
    if (stage === "seeded" && chapterNum > 0) {
      const set = seededByChapter.get(chapterNum) ?? new Set<string>();
      set.add(memeId);
      seededByChapter.set(chapterNum, set);
      lastSeededChapterByMeme.set(memeId, chapterNum);
    }
  }
  const seededCountByMemeId = new Map<string, number>();
  for (const [memeId, chapterNum] of lastSeededChapterByMeme) {
    seededCountByMemeId.set(memeId, seededByChapter.get(chapterNum)?.size ?? 0);
  }
  return { occurrencesByMemeId, seededCountByMemeId };
}

/** 章节序号（与 meme_usages.chapter_num 同源：listChapters 顺序，1 起）；找不到返回 0。 */
export function getMemeChapterNumber(novelId: string, chapterId: string): number {
  return chapterNumber(novelId, chapterId);
}

/** 一次查询取回整本书的出场轨迹（含场景摘要与物理锚点），供 AI 上下文注入与只读诊断复用。 */
export function listMemeOccurrencesByNovel(novelId: string): Map<string, MemeUsage[]> {
  const rows = all<Row>(
    "SELECT * FROM meme_usages WHERE novel_id = ? ORDER BY chapter_num ASC, created_at ASC",
    [novelId],
  ).map(usageFromRow);
  const byMemeId = new Map<string, MemeUsage[]>();
  for (const usage of rows) {
    const list = byMemeId.get(usage.memeId);
    if (list) list.push(usage);
    else byMemeId.set(usage.memeId, [usage]);
  }
  return byMemeId;
}
