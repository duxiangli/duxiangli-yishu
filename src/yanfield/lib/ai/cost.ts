import { inputBreakdown, type CacheUsage } from "./cache-usage";

/** 按用户填写的单价估算费用。单价为 0 时返回 null，表示只统计 token、不显示金额。 */
export interface TokenPrice { cachedInputPerMillion?: number | null; inputPerMillion: number; outputPerMillion: number; }

const PER_MILLION = 1_000_000;
const ROUND_GRID = 100_000_000;
const ZERO_TEXT = "¥0";
const SUB_MICRO_TEXT = "¥<0.000001";

const DECIMAL_BANDS: ReadonlyArray<{ readonly below: number; readonly digits: number }> = [
  { below: 0.0001, digits: 6 },
  { below: 0.01, digits: 4 },
  { below: 1, digits: 3 },
];

function billableRate(value: number | null | undefined, filterNegative = false): number | null {
  const rate = Number(value);
  if (!Number.isFinite(rate)) return null;
  if (filterNegative && rate < 0) return null;
  return Math.max(0, rate);
}

export function estimateAiCost(
  promptTokens: number,
  completionTokens: number,
  price: TokenPrice,
  cache: CacheUsage = {},
): number | null {
  const inputRate = billableRate(price.inputPerMillion);
  const outputRate = billableRate(price.outputPerMillion);
  if (inputRate === null || outputRate === null) return null;
  const cacheRate = price.cachedInputPerMillion === undefined || price.cachedInputPerMillion === null
    ? null
    : billableRate(price.cachedInputPerMillion, true);
  const anyPriced = inputRate > 0 || outputRate > 0 || cacheRate !== null && cacheRate > 0;
  if (!anyPriced) return null;
  const promptTotal = Math.max(0, promptTokens);
  const completionTotal = Math.max(0, completionTokens);
  const { cached } = inputBreakdown(promptTotal, cache);
  if (cached > 0 && cacheRate === null) return null;
  const cost =
    ((promptTotal - cached) / PER_MILLION) * inputRate +
    (cached / PER_MILLION) * (cacheRate ?? 0) +
    (completionTotal / PER_MILLION) * outputRate;
  return Math.round(cost * ROUND_GRID) / ROUND_GRID;
}

export function formatCny(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return ZERO_TEXT;
  if (amount < 0.000001) return SUB_MICRO_TEXT;
  const band = DECIMAL_BANDS.find((entry) => amount < entry.below);
  return `¥${amount.toFixed(band ? band.digits : 2)}`;
}
