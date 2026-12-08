/**
 * 拆壳留核转译的共享类型与结构化解析（纯函数，前后端共用）。
 *
 * 解析必须健壮：模型可能包裹 Markdown 围栏、前后带解释文字、或给出不足 2 个替代方案。
 * 结构不达标时返回 null，由调用方走 fallback，绝不把残缺结构当成功结果展示给作者。
 */
export interface MemeTranslateAlternative {
  phrase: string
  tone: string
  note: string
}

export interface MemeTranslateResult {
  core: string
  alternatives: MemeTranslateAlternative[]
  firstSeed: string
  source: "model" | "fallback"
  /** 仅 fallback 时给出原因，供前端提示。 */
  reason?: string
}

export const MEME_TRANSLATE_MIN_ALTERNATIVES = 2
export const MEME_TRANSLATE_MAX_ALTERNATIVES = 3

export function pickTranslateString(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : ""
}

/** 从模型输出里稳健提取第一个 JSON 对象并校验结构；不达标返回 null。 */
export function parseTranslateJson(
  raw: string,
): { core: string; alternatives: MemeTranslateAlternative[]; firstSeed: string } | null {
  const start = raw.indexOf("{")
  const end = raw.lastIndexOf("}")
  if (start < 0 || end <= start) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const record = parsed as Record<string, unknown>;
  const core = pickTranslateString(record.core, 400);
  const firstSeed = pickTranslateString(record.firstSeed, 600);
  const rawAlternatives = Array.isArray(record.alternatives) ? record.alternatives : [];
  const alternatives: MemeTranslateAlternative[] = rawAlternatives
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      const entry = item as Record<string, unknown>;
      const phrase = pickTranslateString(entry.phrase, 40);
      if (!phrase) return null;
      return { phrase, tone: pickTranslateString(entry.tone, 40), note: pickTranslateString(entry.note, 200) };
    })
    .filter((item): item is MemeTranslateAlternative => Boolean(item))
    .slice(0, MEME_TRANSLATE_MAX_ALTERNATIVES);
  if (!core || !firstSeed || alternatives.length < MEME_TRANSLATE_MIN_ALTERNATIVES) return null;
  return { core, alternatives, firstSeed };
}

/** 兜底结果：结构完整但不含任何编造词条。 */
export function fallbackTranslateResult(reason: string): MemeTranslateResult {
  return { core: "", alternatives: [], firstSeed: "", source: "fallback", reason };
}
