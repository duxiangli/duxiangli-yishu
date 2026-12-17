/**
 * 写作字数快照与 AI token 用量计量。
 */
import { get, nowIso, run, type Row } from "../db";
import type { ID } from "../types";
import { n } from "./shared";

function bumpWordSnapshot(delta: number, tokens = 0, novelId?: ID): void {
  const day = new Date().toISOString().slice(0, 10);
  run(
    `INSERT INTO word_snapshots (ai_tokens, date, words) VALUES (?, ?, ?)
     ON CONFLICT(date) DO UPDATE SET
       ai_tokens = ai_tokens + excluded.ai_tokens,
       words = MAX(0, words + excluded.words)`,
    [tokens, day, delta],
  );
  if (!novelId || !delta) return;
  const stamp = nowIso();
  run(
    `INSERT INTO writing_daily (date, novel_id, words, updated_at, created_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(novel_id, date) DO UPDATE SET
       updated_at = excluded.updated_at,
       words = MAX(0, words + excluded.words)`,
    [day, novelId, delta, stamp, stamp],
  );
}

export function localDayRange(now = new Date()): { start: string; end: string } {
  const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const nextDay = new Date(dayStart.getTime());
  nextDay.setDate(nextDay.getDate() + 1);
  return { start: dayStart.toISOString(), end: nextDay.toISOString() };
}

export function tokenBucket(
  where: string,
  params: unknown[] = [],
): {
  calls: number;
  promptTokens: number;
  completionTokens: number;
  cachedInputTokens: number;
  cacheReportedInputTokens: number;
} {
  const row = get<Row>(
    `SELECT COUNT(*) AS total_calls,
      COALESCE(SUM(cached_input_tokens), 0) AS cached_total,
      COALESCE(SUM(prompt_tokens), 0) AS prompt_total,
      COALESCE(SUM(completion_tokens), 0) AS completion_total,
      COALESCE(SUM(cache_reported_input_tokens), 0) AS reported_total
     FROM ai_logs ${where}`,
    params,
  );
  return {
    calls: n(row?.total_calls),
    promptTokens: n(row?.prompt_total),
    completionTokens: n(row?.completion_total),
    cachedInputTokens: n(row?.cached_total),
    cacheReportedInputTokens: n(row?.reported_total),
  };
}

export function recordWordDelta(delta: number, novelId?: ID): void {
  if (!delta) return;
  bumpWordSnapshot(delta, 0, novelId);
}

export function recordAiTokens(tokens: number): void {
  if (!tokens) return;
  bumpWordSnapshot(0, tokens);
}
