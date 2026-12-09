/**
 * 存量热搜噪音的识别、预检与软删除（纯 SQL 条件 + 服务端仓储函数）。
 *
 * 安全边界（严禁误伤用户手建词条）：
 * - 仅命中「外部抓取噪音」：source 非空，且 source 含「热榜」/「多平台热榜」，或 category 含「热梗」；
 * - source 为空或为用户自定义文本（如「正文划词」、手写来源）一律保留；
 * - 只做软删除（deleted_at），可一键撤销恢复。
 */
import { all, nowIso, run } from "@/lib/db"

export interface MemeNoisePreview {
  /** 将被清理的条数 */
  noiseCount: number;
  /** 将被保留的条数（含用户手建与已绑定作品的条目） */
  keepCount: number;
  /** 抽样：将被清理的条目 */
  noiseSamples: Array<{ id: string; phrase: string; category: string; source: string; createdAt: string }>;
  /** 抽样：将被保留的条目（用于人工复核是否误伤） */
  keepSamples: Array<{ id: string; phrase: string; category: string; source: string; createdAt: string }>;
}

const NOISE_WHERE = `deleted_at IS NULL
  AND source IS NOT NULL AND TRIM(source) <> ''
  AND (source LIKE '%热榜%' OR category LIKE '%热梗')`;

function rowToSample(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    phrase: String(row.phrase ?? ""),
    category: String(row.category ?? ""),
    source: String(row.source ?? ""),
    createdAt: String(row.created_at ?? ""),
  };
}

/** 预检：只读统计与抽样，不改任何数据。 */
export function previewMemeNoise(sampleLimit = 5): MemeNoisePreview {
  const noiseCount = Number(
    all<{ c: number }>(`SELECT COUNT(*) AS c FROM memes WHERE ${NOISE_WHERE}`)[0]?.c ?? 0,
  );
  const keepCount = Number(
    all<{ c: number }>(
      `SELECT COUNT(*) AS c FROM memes WHERE deleted_at IS NULL AND NOT (${NOISE_WHERE.replace(/^deleted_at IS NULL\s+AND\s+/, "")})`,
    )[0]?.c ?? 0,
  );
  const noiseSamples = all<Record<string, unknown>>(
    `SELECT id, phrase, category, source, created_at FROM memes WHERE ${NOISE_WHERE} ORDER BY created_at DESC LIMIT ?`,
    [sampleLimit],
  ).map(rowToSample);
  const keepSamples = all<Record<string, unknown>>(
    `SELECT id, phrase, category, source, created_at FROM memes
     WHERE deleted_at IS NULL AND NOT (${NOISE_WHERE.replace(/^deleted_at IS NULL\s+AND\s+/, "")})
     ORDER BY created_at DESC LIMIT ?`,
    [sampleLimit],
  ).map(rowToSample);
  return { noiseCount, keepCount, noiseSamples, keepSamples };
}

/** 软删除全部命中噪音的条目，返回实际处理条数。 */
export function softDeleteMemeNoise(): number {
  const now = nowIso();
  const before = Number(all<{ c: number }>(`SELECT COUNT(*) AS c FROM memes WHERE ${NOISE_WHERE}`)[0]?.c ?? 0);
  if (!before) return 0;
  run(`UPDATE memes SET deleted_at = ?, updated_at = ? WHERE ${NOISE_WHERE}`, [now, now]);
  return before;
}

/** 撤销：恢复本轮被软删的噪音条目（按删除时间窗口定位），返回恢复条数。 */
export function restoreMemeNoise(sinceIso: string): number {
  const before = Number(
    all<{ c: number }>(
      `SELECT COUNT(*) AS c FROM memes WHERE deleted_at IS NOT NULL AND deleted_at >= ?
       AND source IS NOT NULL AND TRIM(source) <> ''
       AND (source LIKE '%热榜%' OR category LIKE '%热梗')`,
      [sinceIso],
    )[0]?.c ?? 0,
  );
  if (!before) return 0;
  const now = nowIso();
  run(
    `UPDATE memes SET deleted_at = NULL, updated_at = ?
     WHERE deleted_at IS NOT NULL AND deleted_at >= ?
       AND source IS NOT NULL AND TRIM(source) <> ''
       AND (source LIKE '%热榜%' OR category LIKE '%热梗')`,
    [now, sinceIso],
  );
  return before;
}
