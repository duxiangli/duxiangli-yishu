/**
 * 云端会话解锁状态机（纯逻辑，零 React / DOM 依赖）。
 *
 * - 只对接阶段 1 的 /api/auth/status、/api/auth/login、/api/auth/logout；
 * - fetch 与 URL 解析都可注入，单测可逐条断言 401 / 429 / 离线三种失败；
 * - 令牌只放进请求体：不写存储、不打日志、不进 URL。
 */
import { AUTH_LOGIN_PATH, AUTH_LOGOUT_PATH, AUTH_STATUS_PATH } from "./paths";
import { resolveApiUrl, resolveAuthHeaders } from "@/lib/mobile/hub-connection";

export interface AuthStatus {
  authRequired: boolean;
  authenticated: boolean;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface AuthDeps {
  fetch?: FetchLike;
  url?: (path: string) => string;
  now?: () => number;
}

export type UnlockFailureCode = "invalid" | "locked" | "offline" | "unknown";

export interface UnlockFailure {
  code: UnlockFailureCode;
  /** 服务端原样返回的中文说明（可为空，界面按 code 兜底）。 */
  message: string;
  /** 仅 429 有值：距离解除锁定的剩余毫秒。 */
  retryAfterMs: number;
}

export type UnlockResult = { ok: true; status: AuthStatus } | { ok: false; failure: UnlockFailure };

function resolve(deps: AuthDeps, path: string): string {
  return (deps.url ?? resolveApiUrl)(path);
}

function fetcher(deps: AuthDeps): FetchLike {
  if (deps.fetch) return deps.fetch;
  // 移动端远程中枢态：默认请求自动带上 Bearer（调用方显式给的 Authorization 不覆盖）。
  return (input, init) => {
    const headers = new Headers(init?.headers ?? {});
    for (const [name, value] of Object.entries(resolveAuthHeaders())) {
      if (!headers.has(name)) headers.set(name, value);
    }
    return fetch(input, { ...init, headers });
  };
}

/**
 * 归一化 /api/auth/status 响应。
 * 免鉴权部署下服务端只保证 authRequired === false；此时一律视为已放行，
 * 绝不能因为字段缺失把本机回环模式误锁在门禁页。
 */
export function normalizeAuthStatus(raw: unknown): AuthStatus {
  const value = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const authRequired = value.authRequired === true;
  return { authRequired, authenticated: authRequired ? value.authenticated === true : true };
}

export async function fetchAuthStatus(deps: AuthDeps = {}): Promise<AuthStatus> {
  const res = await fetcher(deps)(resolve(deps, AUTH_STATUS_PATH), {
    cache: "no-store",
    credentials: "include",
  });
  if (res.status === 401) {
    // 云端模式下状态接口是公开路径，永远不会 401；会 401 只可能是本机回环模式：
    // 那里 /api/* 整体受一次性会话令牌保护。此时绝不能判成「需要解锁」——
    // 必须透明直通，让各页面照常请求自己的接口（门禁由服务端逐个接口把关）。
    return { authRequired: false, authenticated: true };
  }
  if (!res.ok) throw new Error(`auth status ${res.status}`);
  return normalizeAuthStatus(await res.json());
}

async function readFailureBody(res: Response): Promise<{ message: string; retryAfterMs: number }> {
  let message = "";
  let retryAfterMs = 0;
  let parsed: unknown = null;
  try {
    const text = await res.text();
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  if (parsed && typeof parsed === "object") {
    const body = parsed as { error?: unknown; details?: unknown };
    if (typeof body.error === "string") message = body.error;
    else if (body.error && typeof body.error === "object") {
      const inner = (body.error as { message?: unknown }).message;
      if (typeof inner === "string") message = inner;
    }
    const details = body.details as { retryAfterMs?: unknown } | undefined;
    if (details && typeof details.retryAfterMs === "number" && Number.isFinite(details.retryAfterMs)) {
      retryAfterMs = Math.max(0, Math.round(details.retryAfterMs));
    }
  }
  if (!retryAfterMs) {
    const header = Number(res.headers?.get?.("retry-after") ?? "");
    if (Number.isFinite(header) && header > 0) retryAfterMs = Math.round(header * 1000);
  }
  return { message, retryAfterMs };
}

function failure(code: UnlockFailureCode, message = "", retryAfterMs = 0): UnlockResult {
  return { ok: false, failure: { code, message, retryAfterMs } };
}

/** 用访问令牌换取会话 Cookie。口令错误 401、限频锁定 429、网络不可达分别归类。 */
export async function loginWithToken(token: string, deps: AuthDeps = {}): Promise<UnlockResult> {
  const trimmed = token.trim();
  if (!trimmed) return failure("invalid");
  let res: Response;
  try {
    res = await fetcher(deps)(resolve(deps, AUTH_LOGIN_PATH), {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: trimmed }),
    });
  } catch {
    return failure("offline");
  }
  if (res.ok) {
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    return { ok: true, status: normalizeAuthStatus(body) };
  }
  const { message, retryAfterMs } = await readFailureBody(res);
  if (res.status === 401) return failure("invalid", message);
  if (res.status === 429) return failure("locked", message, retryAfterMs);
  return failure("unknown", message);
}

export async function logoutSession(deps: AuthDeps = {}): Promise<boolean> {
  try {
    const res = await fetcher(deps)(resolve(deps, AUTH_LOGOUT_PATH), {
      method: "POST",
      credentials: "include",
    });
    return res.ok;
  } catch {
    return false;
  }
}

/* ============================== 门禁状态机 ============================== */

export type AuthPhase = "checking" | "open" | "locked" | "unreachable";

export interface AuthSessionState {
  phase: AuthPhase;
  authRequired: boolean;
  authenticated: boolean;
  submitting: boolean;
  failure: UnlockFailureCode | null;
  failureMessage: string;
  /** 限频锁定的解除时间戳（毫秒）；0 表示无冷却。 */
  cooldownUntil: number;
}

export const initialAuthSessionState: AuthSessionState = {
  phase: "checking",
  authRequired: false,
  authenticated: false,
  submitting: false,
  failure: null,
  failureMessage: "",
  cooldownUntil: 0,
};

export type AuthSessionAction =
  | { type: "check-start" }
  | { type: "status"; status: AuthStatus }
  | { type: "check-failed"; message: string }
  | { type: "login-start" }
  | { type: "login-ok"; status: AuthStatus }
  | { type: "login-failed"; failure: UnlockFailure; now: number }
  | { type: "logout" }
  | { type: "unauthorized" }
  | { type: "cooldown-elapsed" };

function phaseOf(status: AuthStatus): AuthPhase {
  return status.authRequired && !status.authenticated ? "locked" : "open";
}

export function authSessionReducer(state: AuthSessionState, action: AuthSessionAction): AuthSessionState {
  switch (action.type) {
    case "check-start":
      return { ...state, phase: "checking", failure: null, failureMessage: "" };
    case "status":
      return {
        ...state,
        phase: phaseOf(action.status),
        authRequired: action.status.authRequired,
        authenticated: action.status.authenticated,
        submitting: false,
        failure: null,
        failureMessage: "",
      };
    case "check-failed":
      // 状态接口都连不上时不能假装已解锁：停在门禁页并给出重试入口。
      return { ...state, phase: "unreachable", submitting: false, failureMessage: action.message };
    case "login-start":
      return { ...state, submitting: true, failure: null, failureMessage: "" };
    case "login-ok":
      return {
        ...state,
        phase: phaseOf(action.status),
        authRequired: action.status.authRequired,
        authenticated: action.status.authenticated,
        submitting: false,
        failure: null,
        failureMessage: "",
        cooldownUntil: 0,
      };
    case "login-failed":
      return {
        ...state,
        submitting: false,
        failure: action.failure.code,
        failureMessage: action.failure.message,
        cooldownUntil:
          action.failure.code === "locked" && action.failure.retryAfterMs > 0
            ? action.now + action.failure.retryAfterMs
            : state.cooldownUntil,
      };
    case "logout":
      return {
        ...state,
        phase: state.authRequired ? "locked" : "open",
        authenticated: false,
        submitting: false,
        failure: null,
        failureMessage: "",
      };
    case "unauthorized":
      // 只在确实启用了鉴权时退回解锁页；免鉴权部署的 401 属于业务错误，不接管。
      if (!state.authRequired) return state;
      return { ...state, phase: "locked", authenticated: false, submitting: false };
    case "cooldown-elapsed":
      return state.cooldownUntil === 0 ? state : { ...state, cooldownUntil: 0 };
    default:
      return state;
  }
}

/** 是否需要渲染解锁门禁（checking 期间不渲染，避免闪一下登录页）。 */
export function shouldRenderGate(state: AuthSessionState): boolean {
  return state.phase === "locked" || state.phase === "unreachable";
}

export function remainingCooldownMs(state: AuthSessionState, now: number): number {
  if (state.phase !== "locked" || state.cooldownUntil <= 0) return 0;
  return Math.max(0, state.cooldownUntil - now);
}

/** 把剩余冷却折算成展示用的数值与单位；无冷却返回 null。 */
export function cooldownParts(ms: number): { unit: "minute" | "second"; value: number } | null {
  if (!Number.isFinite(ms) || ms <= 0) return null;
  if (ms >= 60_000) return { unit: "minute", value: Math.ceil(ms / 60_000) };
  return { unit: "second", value: Math.ceil(ms / 1000) };
}
