/**
 * 梗库四维分类与分级的纯函数：枚举、校验、序列化与多维组合筛选。
 * 无 SQL、无 node 依赖，可安全进入浏览器包（check-arch 允许）。
 */
import type {
  Meme,
  MemeAudienceLayer,
  MemeCarrierForm,
  MemeFermentationStage,
  MemeLiteralTransparency,
  MemeOriginEngine,
  MemeTaxonomySource,
  MemeTriggerMechanism,
  MemeVitalityTier,
} from "@/lib/types";

export const MEME_TAXONOMY_SOURCES: readonly MemeTaxonomySource[] = ["argot", "meme", "allusion", "trend_core"];
export const MEME_VITALITY_TIERS: readonly MemeVitalityTier[] = ["T0", "T1", "T2", "T3", "T4"];
export const MEME_TRIGGER_MECHANISMS: readonly MemeTriggerMechanism[] = [
  "phonetic",
  "irony",
  "double_entendre",
  "register_clash",
  "logic_break",
  "scale_imbalance",
  "intertextual",
];
export const MEME_CARRIER_FORMS: readonly MemeCarrierForm[] = [
  "trope",
  "construction",
  "inworld_argot",
  "allusion_easter",
  "character_dynamic",
  "action_motif",
];
export const MEME_AUDIENCE_LAYERS: readonly MemeAudienceLayer[] = ["L1", "L2", "L3", "L4"];
export const MEME_ORIGIN_ENGINES: readonly MemeOriginEngine[] = [
  "taboo_evasion",
  "work_compression",
  "class_friction",
  "trauma_humor",
];
export const MEME_LITERAL_TRANSPARENCIES: readonly MemeLiteralTransparency[] = ["high", "medium", "low"];

/** 安全默认值：旧数据迁移回填与缺省写入共用。fermentationStage 必须是 null（入库待埋），严禁默认 seeded；
 *  vitalityTier / audienceLayer 也保持 null（未分级），避免旧数据全库误报出戏红点。 */
export const MEME_TAXONOMY_DEFAULTS = {
  sourceKind: "meme" as MemeTaxonomySource,
  vitalityTier: null as MemeVitalityTier | null,
  triggerMechanisms: [] as MemeTriggerMechanism[],
  carrierForm: "construction" as MemeCarrierForm,
  audienceLayer: null as MemeAudienceLayer | null,
  originEngine: null as MemeOriginEngine | null,
  allowedFactions: [] as string[],
  forbiddenFactions: [] as string[],
  propagationPath: "",
  fermentationStage: null as MemeFermentationStage | null,
  literalTransparency: "medium" as MemeLiteralTransparency,
  shellSwapReady: false,
};

export type MemeTaxonomyValues = typeof MEME_TAXONOMY_DEFAULTS;

export function parseEnum<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

export function parseEnumOrNull<T extends string>(value: unknown, allowed: readonly T[]): T | null {
  return typeof value === "string" && (allowed as readonly string[]).includes(value) ? (value as T) : null;
}

export function parseStringList(value: unknown, maxItems = 12, maxLength = 24): string[] {
  const raw = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? (() => {
          try {
            const parsed = JSON.parse(value);
            return Array.isArray(parsed) ? parsed : [];
          } catch {
            return [];
          }
        })()
      : [];
  return [...new Set(raw.filter((item): item is string => typeof item === "string")
    .map((item) => item.trim().slice(0, maxLength)).filter(Boolean))].slice(0, maxItems);
}

export function parseMechanismList(value: unknown): MemeTriggerMechanism[] {
  return parseStringList(value, MEME_TRIGGER_MECHANISMS.length, 32)
    .filter((item): item is MemeTriggerMechanism => (MEME_TRIGGER_MECHANISMS as readonly string[]).includes(item));
}

export function serializeStringList(list: readonly string[]): string {
  return JSON.stringify([...list]);
}

/** 把任意输入收敛成合法四维坐标；未提供的字段回落安全默认值。 */
export function normalizeMemeTaxonomy(input: Partial<MemeTaxonomyValues> | undefined | null): MemeTaxonomyValues {
  const raw = input ?? {};
  return {
    sourceKind: parseEnum(raw.sourceKind, MEME_TAXONOMY_SOURCES, MEME_TAXONOMY_DEFAULTS.sourceKind),
    vitalityTier: parseEnumOrNull(raw.vitalityTier, MEME_VITALITY_TIERS),
    triggerMechanisms: parseMechanismList(raw.triggerMechanisms),
    carrierForm: parseEnum(raw.carrierForm, MEME_CARRIER_FORMS, MEME_TAXONOMY_DEFAULTS.carrierForm),
    audienceLayer: parseEnumOrNull(raw.audienceLayer, MEME_AUDIENCE_LAYERS),
    originEngine: parseEnumOrNull(raw.originEngine, MEME_ORIGIN_ENGINES),
    allowedFactions: parseStringList(raw.allowedFactions),
    forbiddenFactions: parseStringList(raw.forbiddenFactions),
    propagationPath: typeof raw.propagationPath === "string" ? raw.propagationPath.trim().slice(0, 400) : "",
    fermentationStage: parseEnumOrNull(raw.fermentationStage, ["seeded", "calibrated", "inverted", "recalled"]),
    literalTransparency: parseEnum(raw.literalTransparency, MEME_LITERAL_TRANSPARENCIES, MEME_TAXONOMY_DEFAULTS.literalTransparency),
    shellSwapReady: raw.shellSwapReady === true,
  };
}

export type MemeTaxonomyQuickFilter = "calibrate" | "recall" | "warning" | "unplaced";

export interface MemeTaxonomyFilter {
  sourceKind?: MemeTaxonomySource | null;
  /** "ungraded" = 未分级（NULL）。 */
  vitalityTier?: MemeVitalityTier | "ungraded" | null;
  triggerMechanism?: MemeTriggerMechanism | null;
  carrierForm?: MemeCarrierForm | null;
  /** "ungraded" = 未分级（NULL）。 */
  audienceLayer?: MemeAudienceLayer | "ungraded" | null;
  fermentationStage?: MemeFermentationStage | "unplaced" | null;
  quick?: MemeTaxonomyQuickFilter | null;
}

/** 单条是否命中多维组合筛选；`warningIds` 来自防雷规则引擎。 */
export function matchesMemeTaxonomy(
  meme: Meme,
  filter: MemeTaxonomyFilter,
  warningIds?: ReadonlySet<string>,
): boolean {
  if (filter.sourceKind && meme.sourceKind !== filter.sourceKind) return false;
  if (filter.vitalityTier) {
    if (filter.vitalityTier === "ungraded") {
      if (meme.vitalityTier) return false;
    } else if (meme.vitalityTier !== filter.vitalityTier) {
      return false;
    }
  }
  if (filter.carrierForm && meme.carrierForm !== filter.carrierForm) return false;
  if (filter.audienceLayer) {
    if (filter.audienceLayer === "ungraded") {
      if (meme.audienceLayer) return false;
    } else if (meme.audienceLayer !== filter.audienceLayer) {
      return false;
    }
  }
  if (filter.triggerMechanism && !(meme.triggerMechanisms ?? []).includes(filter.triggerMechanism)) return false;
  if (filter.fermentationStage) {
    if (filter.fermentationStage === "unplaced") {
      if (meme.fermentationStage) return false;
    } else if (meme.fermentationStage !== filter.fermentationStage) {
      return false;
    }
  }
  if (filter.quick) {
    if (filter.quick === "calibrate" && meme.fermentationStage !== "seeded") return false;
    if (filter.quick === "recall" && meme.fermentationStage !== "inverted") return false;
    if (filter.quick === "unplaced" && meme.fermentationStage) return false;
    if (filter.quick === "warning" && !(warningIds?.has(meme.id) ?? false)) return false;
  }
  return true;
}

export function filterMemesByTaxonomy(
  memes: readonly Meme[],
  filter: MemeTaxonomyFilter,
  warningIds?: ReadonlySet<string>,
): Meme[] {
  return memes.filter((meme) => matchesMemeTaxonomy(meme, filter, warningIds));
}
