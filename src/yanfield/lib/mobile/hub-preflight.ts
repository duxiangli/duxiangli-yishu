/**
 * 接入预检（纯逻辑）：先探健康检查确认「这确实是一个砚田中枢」，再带 Bearer 探鉴权状态。
 *
 * 只返回机器可判的 code 与冷却毫秒，中文文案由界面按 code 映射（便于 i18n 扫描）。
 */
import { AUTH_STATUS_PATH } from "@/lib/auth/paths";
import { hubApiUrl, hubAuthHeaders, type HubConnection } from "./hub-connection";

export const HEALTH_PATH = "/api/health";

export type PreflightCode = "unreachable" | "not-yanfield" | "invalid-token" | "locked" | "unknown";

export interface PreflightOk {
  ok: true;
  schemaVersion: number | null;
  authRequired: boolean;
  authenticated: boolean;
  /** 往返耗时（毫秒），界面拿来做「一键测速」。 */
  latencyMs: number;
}

export interface PreflightFailure {
  ok: false;
  code: PreflightCode;
  /** 仅 429 有值：距离解除锁定的剩余毫秒。 */
  retryAfterMs: number;
  /** 仅 unreachable 有值：脱敏并截断后的网络异常摘要，便于定位（如混合内容被拦时只有 Failed to fetch）。 */
  detail?: string;
}

export type PreflightResult = PreflightOk | PreflightFailure;

export interface PreflightDeps {
  fetch?: (input: string, init?: RequestInit) => Promise<Response>;
  now?: () => number;
}

function failure(code: PreflightCode, retryAfterMs = 0, detail?: string): PreflightFailure {
  return detail ? { ok: false, code, retryAfterMs, detail } : { ok: false, code, retryAfterMs };
}

/** 网络异常摘要：抹掉任何令牌形态的片段并截断，绝不把凭据带进界面或日志。 */
function describeNetworkError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const text = message.replace(/Bearer\s+\S+/gi, "Bearer ***").replace(/[a-f0-9]{32,}/gi, "***").slice(0, 160);
  return text || "unknown";
}

function readRetryAfterMs(res: Response): number {
  const header = Number(res.headers?.get?.("retry-after") ?? "");
  if (Number.isFinite(header) && header > 0) return Math.round(header * 1000);
  return 0;
}

async function readJson(res: Response): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = await res.json();
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** 预检：健康检查（公开）+ 鉴权状态（带 Bearer）。任何网络异常都归为 unreachable。 */
export async function preflightHub(connection: HubConnection, deps: PreflightDeps = {}): Promise<PreflightResult> {
  const doFetch = deps.fetch ?? ((input, init) => fetch(input, init));
  const now = deps.now ?? (() => Date.now());
  const startedAt = now();

  let health: Response;
  try {
    health = await doFetch(hubApiUrl(HEALTH_PATH, connection), { cache: "no-store" });
  } catch (error) {
    return failure("unreachable", 0, describeNetworkError(error));
  }
  if (!health.ok) return failure("not-yanfield");
  const healthBody = await readJson(health);
  const looksLikeHub = Boolean(healthBody && (healthBody.ok === true || healthBody.status === "ok"));
  if (!looksLikeHub) return failure("not-yanfield");
  const schemaVersion =
    healthBody && typeof healthBody.schemaVersion === "number" && Number.isFinite(healthBody.schemaVersion)
      ? healthBody.schemaVersion
      : null;

  let status: Response;
  try {
    status = await doFetch(hubApiUrl(AUTH_STATUS_PATH, connection), {
      cache: "no-store",
      headers: hubAuthHeaders(connection),
    });
  } catch (error) {
    return failure("unreachable", 0, describeNetworkError(error));
  }
  if (status.status === 401) return failure("invalid-token");
  if (status.status === 429) return failure("locked", readRetryAfterMs(status));
  if (!status.ok) return failure("unknown");

  const statusBody = await readJson(status);
  const authRequired = statusBody?.authRequired === true;
  const authenticated = authRequired ? statusBody?.authenticated === true : true;
  if (!authenticated) return failure("invalid-token");

  return { ok: true, schemaVersion, authRequired, authenticated, latencyMs: Math.max(0, now() - startedAt) };
}
