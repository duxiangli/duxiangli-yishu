/**
 * 桌面端云端中枢连接配置与安全辅助。
 *
 * 纯逻辑模块：不 import electron / node，只负责中枢地址校验、连接预检、
 * 严格限源令牌注入判定与令牌落盘编解码，便于单测。
 *
 * 安全约束：任何函数都不得把令牌明文写进返回值里的日志字段、错误信息或控制台。
 */
import { buildHubApiUrl, hasAmbiguousLegacyHubUrl, normalizeHubUrl } from "../src/yanfield/lib/hub-url";

export { hasAmbiguousLegacyHubUrl, normalizeHubUrl };

export type DesktopConnectionMode = "local" | "cloud";

export const DEFAULT_MIRROR_KEEP_COUNT = 14;
export const MIN_MIRROR_KEEP_COUNT = 1;
export const MAX_MIRROR_KEEP_COUNT = 60;
export const CLOUD_TOKEN_ENC_PREFIX = "yf-cloud-token:v1:";
export const DEFAULT_PREFLIGHT_TIMEOUT_MS = 8_000;

export interface DesktopCloudPreferences {
  mode: DesktopConnectionMode;
  hubUrl: string;
  autoMirrorOnStartup: boolean;
  mirrorKeepCount: number;
}

/** 默认本机离线模式：未配置云端时桌面端行为与原版 100% 一致。 */
export const DEFAULT_DESKTOP_CLOUD_PREFERENCES: DesktopCloudPreferences = {
  mode: "local",
  hubUrl: "",
  autoMirrorOnStartup: true,
  mirrorKeepCount: DEFAULT_MIRROR_KEEP_COUNT,
};

/** 令牌落盘形态：系统凭据库密文 / 显式降级明文 / 未配置。 */
export type CloudTokenStorage = "none" | "os-keychain" | "plaintext-fallback";

export interface CloudTokenCodec {
  /** 对应 Electron safeStorage.isEncryptionAvailable()。 */
  available: boolean;
  /** 返回 base64 密文。 */
  encrypt(value: string): string;
  /** 解密失败必须返回空串，不得抛出带明文的错误。 */
  decrypt(ciphertext: string): string;
}

export interface DesktopCloudSettings extends DesktopCloudPreferences {
  tokenStorage: CloudTokenStorage;
  encryptedToken?: string;
  /** 仅在系统不支持 safeStorage 时出现（显式降级，会在设置页标注）。 */
  token?: string;
  /** 运行期标记：原始配置含歧义历史地址（尾部 /yanfield）。仅内存态，不落盘、不含敏感信息。 */
  legacyHubUrlAmbiguous?: boolean;
}

/* ------------------------------ 地址校验 ------------------------------ */

export function hubOrigin(hubUrl: string): string | null {
  const normalized = normalizeHubUrl(hubUrl);
  if (!normalized) return null;
  try {
    return new URL(normalized).origin;
  } catch {
    return null;
  }
}

/**
 * 严格限源：只有请求 origin 与 new URL(hubUrl).origin 完全相等时才允许附加令牌。
 * 子域、同主机不同端口、http/https 混用一律不匹配。
 */
export function shouldAttachCloudToken(input: { hubUrl: string; requestUrl: string }): boolean {
  const origin = hubOrigin(input.hubUrl);
  if (!origin) return false;
  if (typeof input.requestUrl !== "string" || !input.requestUrl) return false;
  let requestOrigin: string;
  try {
    requestOrigin = new URL(input.requestUrl).origin;
  } catch {
    return false;
  }
  return requestOrigin === origin;
}

/** 为匹配 origin 的请求覆盖 Authorization 头；其他请求原样返回。 */
export function injectCloudAuthHeader(input: {
  hubUrl: string;
  token: string;
  requestUrl: string;
  requestHeaders: Record<string, string>;
}): Record<string, string> {
  const headers: Record<string, string> = { ...input.requestHeaders };
  const token = typeof input.token === "string" ? input.token.trim() : "";
  if (!token || !shouldAttachCloudToken({ hubUrl: input.hubUrl, requestUrl: input.requestUrl })) return headers;
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === "authorization") delete headers[key];
  }
  headers.Authorization = `Bearer ${token}`;
  return headers;
}

/* ------------------------------ 令牌落盘 ------------------------------ */

export function encodeCloudToken(
  value: string,
  codec: CloudTokenCodec,
): Pick<DesktopCloudSettings, "tokenStorage" | "encryptedToken" | "token"> {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!trimmed) return { tokenStorage: "none" };
  if (codec.available) {
    try {
      const ciphertext = codec.encrypt(trimmed);
      if (ciphertext) return { tokenStorage: "os-keychain", encryptedToken: CLOUD_TOKEN_ENC_PREFIX + ciphertext };
    } catch {
      /* 加密失败时落到显式降级，绝不静默丢令牌 */
    }
  }
  return { tokenStorage: "plaintext-fallback", token: trimmed };
}

export function decodeCloudToken(
  settings: Pick<DesktopCloudSettings, "tokenStorage" | "encryptedToken" | "token">,
  codec: CloudTokenCodec,
): string {
  if (settings.tokenStorage === "os-keychain" && typeof settings.encryptedToken === "string") {
    const raw = settings.encryptedToken.startsWith(CLOUD_TOKEN_ENC_PREFIX)
      ? settings.encryptedToken.slice(CLOUD_TOKEN_ENC_PREFIX.length)
      : "";
    if (!raw) return "";
    try {
      return codec.decrypt(raw).trim();
    } catch {
      return "";
    }
  }
  if (settings.tokenStorage === "plaintext-fallback" && typeof settings.token === "string") {
    return settings.token.trim();
  }
  return "";
}

export function describeTokenStorage(storage: CloudTokenStorage): string {
  if (storage === "os-keychain") return "访问令牌由系统凭据库加密保存";
  if (storage === "plaintext-fallback") return "当前系统不支持系统凭据库，访问令牌以明文保存在本机偏好文件";
  return "尚未保存访问令牌";
}

/* ------------------------------ 配置解析 ------------------------------ */

export function parseDesktopCloudSettings(value: unknown): DesktopCloudSettings {
  const base: DesktopCloudSettings = { ...DEFAULT_DESKTOP_CLOUD_PREFERENCES, tokenStorage: "none" };
  if (!value || typeof value !== "object" || Array.isArray(value)) return base;
  const candidate = value as Record<string, unknown>;

  const ambiguousLegacy = hasAmbiguousLegacyHubUrl(candidate.hubUrl);
  const hubUrl = normalizeHubUrl(candidate.hubUrl) ?? "";

  const rawKeep = typeof candidate.mirrorKeepCount === "number" && Number.isFinite(candidate.mirrorKeepCount)
    ? Math.floor(candidate.mirrorKeepCount)
    : DEFAULT_MIRROR_KEEP_COUNT;
  const mirrorKeepCount = Math.min(MAX_MIRROR_KEEP_COUNT, Math.max(MIN_MIRROR_KEEP_COUNT, rawKeep));
  const autoMirrorOnStartup = candidate.autoMirrorOnStartup !== false;

  // 历史配置带 /yanfield 后缀存在歧义：强制回落本机模式并丢弃旧凭据，禁止静默迁移。
  // 保留运行期歧义标记，供状态提示与凭据校验消费；serialize 不写该标记，故不会落盘。
  if (ambiguousLegacy) {
    return { mode: "local", hubUrl, autoMirrorOnStartup, mirrorKeepCount, tokenStorage: "none", legacyHubUrlAmbiguous: true };
  }
  // 地址不合法时强制回落本机模式，绝不带着坏地址进入云端模式。
  const mode: DesktopConnectionMode = candidate.mode === "cloud" && hubUrl ? "cloud" : "local";

  const tokenStorage: CloudTokenStorage =
    candidate.tokenStorage === "os-keychain" || candidate.tokenStorage === "plaintext-fallback"
      ? candidate.tokenStorage
      : "none";

  const settings: DesktopCloudSettings = {
    mode,
    hubUrl,
    autoMirrorOnStartup,
    mirrorKeepCount,
    tokenStorage,
  };
  if (tokenStorage === "os-keychain" && typeof candidate.encryptedToken === "string" && candidate.encryptedToken) {
    settings.encryptedToken = candidate.encryptedToken;
  }
  if (tokenStorage === "plaintext-fallback" && typeof candidate.token === "string" && candidate.token) {
    settings.token = candidate.token;
  }
  return settings;
}

export function serializeDesktopCloudSettings(settings: DesktopCloudSettings): Record<string, unknown> {
  const out: Record<string, unknown> = {
    mode: settings.mode,
    hubUrl: settings.hubUrl,
    autoMirrorOnStartup: settings.autoMirrorOnStartup,
    mirrorKeepCount: settings.mirrorKeepCount,
    tokenStorage: settings.tokenStorage,
  };
  if (settings.tokenStorage === "os-keychain" && settings.encryptedToken) out.encryptedToken = settings.encryptedToken;
  if (settings.tokenStorage === "plaintext-fallback" && settings.token) out.token = settings.token;
  return out;
}

/* ------------------------------ 连接预检 ------------------------------ */

export type CloudConnectionStatus =
  | "ok"
  | "invalid-url"
  | "missing-token"
  | "unreachable"
  | "tls-error"
  | "unauthorized"
  | "rate-limited"
  | "unexpected";

export interface CloudConnectionResult {
  status: CloudConnectionStatus;
  ok: boolean;
  /** 中文状态说明，可直接展示。 */
  message: string;
  detail?: string;
  httpStatus?: number;
  schemaVersion?: number;
  authRequired?: boolean;
}

const TLS_ERROR_CODES = new Set([
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "CERT_HAS_EXPIRED",
  "CERT_NOT_YET_VALID",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "ERR_SSL_WRONG_VERSION_NUMBER",
]);

function errorChain(error: unknown): { codes: string[]; messages: string[] } {
  const codes: string[] = [];
  const messages: string[] = [];
  let current: unknown = error;
  for (let depth = 0; current !== undefined && current !== null && depth < 8; depth += 1) {
    if (typeof current === "object") {
      const record = current as { code?: unknown; message?: unknown; cause?: unknown };
      if (typeof record.code === "string") codes.push(record.code);
      if (typeof record.message === "string") messages.push(record.message);
      current = record.cause;
    } else {
      if (typeof current === "string") messages.push(current);
      current = undefined;
    }
  }
  return { codes, messages };
}

/** 错误详情里绝不保留任何形如 Bearer 的凭据片段。 */
function describeError(error: unknown): string {
  const { messages } = errorChain(error);
  const text = messages[0] ?? "未知错误";
  return text.replace(/Bearer\s+\S+/gi, "Bearer ***").slice(0, 200);
}

export function classifyNetworkError(error: unknown): "tls-error" | "unreachable" {
  const { codes, messages } = errorChain(error);
  if (codes.some((code) => TLS_ERROR_CODES.has(code) || code.startsWith("ERR_TLS_"))) return "tls-error";
  const text = messages.join(" ").toLowerCase();
  if (text.includes("certificate") || text.includes("self-signed") || text.includes("self signed")) return "tls-error";
  if (/\btls\b/.test(text) || /\bssl\b/.test(text)) return "tls-error";
  return "unreachable";
}

async function requestWithTimeout(
  url: string,
  headers: Record<string, string>,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { method: "GET", headers, signal: controller.signal, cache: "no-store" });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 切换到云端模式前的连接预检：先打 /yanfield/api/health，再打 /yanfield/api/auth/status，
 * 两者都带 Authorization: Bearer <token>，并把结果分成可读的中文状态。
 */
export async function testCloudConnection(input: {
  hubUrl: string;
  token: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<CloudConnectionResult> {
  const hubUrl = normalizeHubUrl(input.hubUrl);
  if (!hubUrl) {
    return { status: "invalid-url", ok: false, message: "中枢地址不合法：仅支持 http:// 或 https:// 地址" };
  }
  const token = typeof input.token === "string" ? input.token.trim() : "";
  if (!token) {
    return { status: "missing-token", ok: false, message: "尚未填写访问令牌" };
  }
  const fetchImpl = input.fetchImpl ?? fetch;
  const timeoutMs = input.timeoutMs ?? DEFAULT_PREFLIGHT_TIMEOUT_MS;
  const headers = { authorization: `Bearer ${token}`, accept: "application/json" };
  const healthUrl = buildHubApiUrl(hubUrl, "/api/health");
  const authUrl = buildHubApiUrl(hubUrl, "/api/auth/status");
  if (!healthUrl || !authUrl) {
    return { status: "invalid-url", ok: false, message: "中枢地址不合法：仅支持 http:// 或 https:// 地址" };
  }

  let health: Response;
  try {
    health = await requestWithTimeout(healthUrl, headers, fetchImpl, timeoutMs);
  } catch (error) {
    return classifyNetworkError(error) === "tls-error"
      ? { status: "tls-error", ok: false, message: "TLS 错误：证书校验失败，请检查云端中枢的 HTTPS 证书", detail: describeError(error) }
      : { status: "unreachable", ok: false, message: "地址不可达：无法连接云端中枢，请检查地址、网络与防火墙", detail: describeError(error) };
  }
  if (health.status === 429) {
    return { status: "rate-limited", ok: false, message: "限频锁定：云端中枢暂时拒绝请求，请稍后再试", httpStatus: 429 };
  }
  if (health.status === 401 || health.status === 403) {
    return { status: "unauthorized", ok: false, message: "口令错误：访问令牌无效或已被拒绝", httpStatus: health.status };
  }
  if (!health.ok) {
    return { status: "unexpected", ok: false, message: `连接异常：健康检查返回 ${health.status}`, httpStatus: health.status };
  }
  let schemaVersion: number | undefined;
  try {
    const body = (await health.json()) as { schemaVersion?: unknown } | null;
    if (typeof body?.schemaVersion === "number") schemaVersion = body.schemaVersion;
  } catch {
    /* 健康检查响应体不是 JSON 时忽略 schema 版本 */
  }

  let authStatus: Response;
  try {
    authStatus = await requestWithTimeout(authUrl, headers, fetchImpl, timeoutMs);
  } catch (error) {
    return classifyNetworkError(error) === "tls-error"
      ? { status: "tls-error", ok: false, message: "TLS 错误：证书校验失败，请检查云端中枢的 HTTPS 证书", detail: describeError(error) }
      : { status: "unreachable", ok: false, message: "地址不可达：鉴权状态接口没有响应", detail: describeError(error) };
  }
  if (authStatus.status === 429) {
    return { status: "rate-limited", ok: false, message: "限频锁定：连续失败次数过多，云端中枢已临时锁定，请稍后再试", httpStatus: 429 };
  }
  if (authStatus.status === 401 || authStatus.status === 403) {
    return { status: "unauthorized", ok: false, message: "口令错误：访问令牌无效（401）", httpStatus: authStatus.status };
  }
  if (!authStatus.ok) {
    return { status: "unexpected", ok: false, message: `连接异常：鉴权状态接口返回 ${authStatus.status}`, httpStatus: authStatus.status };
  }

  let authRequired = false;
  let authenticated = true;
  try {
    const body = (await authStatus.json()) as { authRequired?: unknown; authenticated?: unknown } | null;
    authRequired = body?.authRequired === true;
    authenticated = body?.authenticated === true;
  } catch {
    return {
      status: "unexpected",
      ok: false,
      message: "连接异常：鉴权状态接口返回了无法解析的内容",
      httpStatus: authStatus.status,
    };
  }
  if (authRequired && !authenticated) {
    return { status: "unauthorized", ok: false, message: "口令错误：访问令牌无效（401）", httpStatus: 401, authRequired };
  }
  return {
    status: "ok",
    ok: true,
    message: "连接成功：云端中枢可访问，访问令牌有效",
    httpStatus: authStatus.status,
    schemaVersion,
    authRequired,
  };
}
