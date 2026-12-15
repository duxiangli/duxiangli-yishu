export interface CacheUsage {
  cachedInputTokens?: number;
  cacheReportedInputTokens?: number;
}

const isTokenCount = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;

export function inputBreakdown(prompt: number, cache: CacheUsage = {}) {
  const total = Number.isFinite(prompt) ? Math.max(0, prompt) : 0;
  const reportedHint = isTokenCount(cache.cacheReportedInputTokens)
    ? cache.cacheReportedInputTokens
    : isTokenCount(cache.cachedInputTokens)
      ? total
      : 0;
  const reported = Math.min(total, reportedHint);
  const cachedHint = isTokenCount(cache.cachedInputTokens) ? cache.cachedInputTokens : 0;
  const cached = Math.min(reported, cachedHint);
  return { cached, uncached: reported - cached, unknown: total - reported, reported };
}

/** Missing/invalid cache metadata is unknown, not a zero hit. */
export function openAiCachedTokens(usage: Record<string, unknown>): number | undefined {
  const promptTotal = usage.prompt_tokens;
  if (!isTokenCount(promptTotal)) return undefined;
  const details = usage.prompt_tokens_details as { cached_tokens?: unknown } | undefined;
  const reportedHit = usage.prompt_cache_hit_tokens ?? details?.cached_tokens;
  const reportedMiss = usage.prompt_cache_miss_tokens;
  if (isTokenCount(reportedHit) && reportedHit <= promptTotal) {
    if (
      typeof reportedMiss === "number" &&
      (!Number.isFinite(reportedMiss) || reportedMiss < 0 || reportedHit + reportedMiss !== promptTotal)
    ) {
      return undefined;
    }
    return reportedHit;
  }
  if (reportedHit === undefined && isTokenCount(reportedMiss) && reportedMiss <= promptTotal) {
    return promptTotal - reportedMiss;
  }
  return undefined;
}
