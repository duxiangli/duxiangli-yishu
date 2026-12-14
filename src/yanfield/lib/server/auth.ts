/**
 * 24 小时云端中枢：远程访问鉴权与 Fail-Closed 安全基座（服务端专用模块）。
 *
 * - 环境变量：YANFIELD_HOST / YANFIELD_PORT / YANFIELD_ACCESS_TOKEN / YANFIELD_CORS_ORIGINS / YANFIELD_TRUST_PROXY
 * - Fail-Closed：监听地址不是本机回环时，必须配置 >= 16 位访问令牌，否则拒绝启动
 * - Cookie + Bearer 双通道：Authorization: Bearer <token> 或签名 HttpOnly 会话 Cookie
 * - 登录限频：同 IP 连续失败 5 次锁定 15 分钟（429）
 * - CORS：配置 YANFIELD_CORS_ORIGINS 时按白名单放行；未配置但已启用访问令牌（云端模式）时
 *   仍默认放行 Capacitor 原生壳来源，其余外站一律不发 CORS 头（浏览器拒绝读取）；本机回环免登模式不变
 *
 * 本模块不依赖数据库与文件系统，可被 standalone 入口与 /api/auth/* 路由共同使用。
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const MIN_ACCESS_TOKEN_LENGTH = 16;
export const LOGIN_FAILURE_LIMIT = 5;
export const LOGIN_LOCK_MS = 15 * 60 * 1000;
/** 失败计数表容量上限：超出后按 LRU 驱逐，防止攻击者用海量伪造 IP 把内存撑爆。 */
export const MAX_TRACKED_IPS = 2048;
export const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;
export const SESSION_COOKIE = "yf_auth";
/** 由服务端覆盖写入的客户端 IP（不可由客户端伪造）。 */
export const CLIENT_IP_HEADER = "x-yanfield-client-ip";
export const PUBLIC_API_PATHS = ["/api/health", "/api/auth/status", "/api/auth/login"] as const;
export const NATIVE_ORIGINS = ["capacitor://localhost", "https://localhost", "http://localhost"] as const;

export interface AuthConfig {
  host: string;
  port: number;
  accessToken: string;
  corsOrigins: string[];
  trustProxy: boolean;
}

export type HeaderLike = Headers | Record<string, string | string[] | undefined>;

export type LoginResult =
  | { status: 200; cookie: string }
  | { status: 401; message: string }
  /** 限频锁定：retryAfterMs 是距离解除锁定的剩余毫秒，供门禁页展示倒计时。 */
  | { status: 429; message: string; retryAfterMs: number };

export interface AuthGuard {
  readonly config: AuthConfig;
  /** 是否启用了访问令牌鉴权（未启用时保持本机回环免登兼容）。 */
  readonly authRequired: boolean;
  isPublicPath(pathname: string): boolean;
  authenticate(headers: HeaderLike): boolean;
  /** 返回 null 表示放行，否则返回要拒绝的 HTTP 状态码。 */
  authorize(input: { headers: HeaderLike; pathname?: string }): number | null;
  login(input: { headers: HeaderLike; token: string }): LoginResult;
  logoutCookie(headers: HeaderLike): string;
  isOriginAllowed(origin: string): boolean;
  corsHeaders(origin: string): Record<string, string> | null;
  clientIp(headers: HeaderLike): string;
}

function readHeader(headers: HeaderLike, name: string): string {
  const fetchHeaders = headers as Headers;
  if (typeof fetchHeaders.get === "function") return fetchHeaders.get(name) ?? "";
  const bag = headers as Record<string, string | string[] | undefined>;
  const raw = bag[name] ?? bag[name.toLowerCase()];
  return Array.isArray(raw) ? raw[0] ?? "" : raw ?? "";
}

function safeEqual(candidate: string, expected: string): boolean {
  if (!candidate || !expected) return false;
  const left = Buffer.from(candidate, "utf8");
  const right = Buffer.from(expected, "utf8");
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

interface FailureRecord {
  failures: number;
  lockedUntil: number;
}

/**
 * 进程内共享的 IP 失败计数 + 锁定表。
 * login() / authenticate() / authorize() 必须共用同一张表：否则攻击者可以
 * 绕开登录接口，直接用错误 Bearer 打受保护路由或 /api/auth/status 无限次试口令。
 */
class FailureTracker {
  private readonly records = new Map<string, FailureRecord>();

  constructor(
    private readonly limit = LOGIN_FAILURE_LIMIT,
    private readonly lockMs = LOGIN_LOCK_MS,
    private readonly capacity = MAX_TRACKED_IPS,
  ) {}

  /** 先清过期锁定，再按插入序（LRU）裁剪到容量上限。 */
  private evict(now: number): void {
    for (const [ip, record] of this.records) {
      if (record.lockedUntil > 0 && record.lockedUntil <= now) this.records.delete(ip);
    }
    while (this.records.size > this.capacity) {
      const oldest = this.records.keys().next();
      if (oldest.done) break;
      this.records.delete(oldest.value);
    }
  }

  /** 返回距离解除锁定的剩余毫秒；未锁定返回 0。 */
  lockedFor(ip: string, now = Date.now()): number {
    const record = this.records.get(ip);
    return record && record.lockedUntil > now ? record.lockedUntil - now : 0;
  }

  recordFailure(ip: string, now = Date.now()): void {
    this.evict(now);
    const failures = (this.records.get(ip)?.failures ?? 0) + 1;
    // 删除再写入：把最新活跃 IP 挪到 Map 尾部，维持 LRU 顺序
    this.records.delete(ip);
    this.records.set(ip, { failures, lockedUntil: failures >= this.limit ? now + this.lockMs : 0 });
  }

  clear(ip: string): void {
    this.records.delete(ip);
  }
}

function bearerToken(headers: HeaderLike): string {
  const auth = readHeader(headers, "authorization").trim();
  return auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
}

function cookieValue(headers: HeaderLike, name: string): string {
  const raw = readHeader(headers, "cookie");
  if (!raw) return "";
  for (const part of raw.split(";")) {
    const index = part.indexOf("=");
    if (index <= 0) continue;
    if (part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return "";
}

export function isLoopbackHost(host: string): boolean {
  const value = host.trim().toLowerCase().replace(/^[/, "").replace(/]$/, "");
  return value === "127.0.0.1" || value === "::1" || value === "localhost";
}

/** 归一化请求路径：去掉查询串、/yanfield 前缀与结尾斜杠。 */
export function normalizeApiPath(pathname: string): string {
  const withoutQuery = pathname.split("?")[0] ?? "";
  const withoutPrefix = withoutQuery.replace(/^\/yanfield(?=\/)/, "");
  const trimmed = withoutPrefix.replace(/\/+$/, "");
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

export function readAuthConfig(env: NodeJS.ProcessEnv = process.env): AuthConfig {
  const host = (env.YANFIELD_HOST ?? "").trim() || "127.0.0.1";
  const rawPort = Number(env.YANFIELD_PORT ?? "4780");
  const port = Number.isInteger(rawPort) && rawPort >= 0 && rawPort <= 65535 ? rawPort : 4780;
  const accessToken = (env.YANFIELD_ACCESS_TOKEN ?? "").trim();
  const corsOrigins = (env.YANFIELD_CORS_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim().replace(/\/+$/, ""))
    .filter(Boolean);
  const trustProxy = /^(1|true|yes|on)$/i.test((env.YANFIELD_TRUST_PROXY ?? "").trim());
  return { host, port, accessToken, corsOrigins, trustProxy };
}

/** Fail-Closed 启动门禁：对外监听必须带足够强度的访问令牌。 */
export function assertFailClosed(config: AuthConfig): void {
  // 只要配置了访问令牌，无论是否只监听本机回环，都必须达到最小长度：
  // 否则「回环 + 短令牌」会把一个可被轻易猜中/暴力破解的口令暴露在整条鉴权链路上。
  if (config.accessToken && config.accessToken.length < MIN_ACCESS_TOKEN_LENGTH) {
    throw new Error(
      `拒绝启动：YANFIELD_ACCESS_TOKEN 长度不足 ${MIN_ACCESS_TOKEN_LENGTH} 位（当前 ${config.accessToken.length} 位）。` +
        (isLoopbackHost(config.host)
          ? "即使只监听本机回环，启用访问令牌后也必须配置足够强度的令牌。"
          : "远程暴露必须配置足够强度的访问令牌。"),
    );
  }
  if (isLoopbackHost(config.host)) return;
  if (!config.accessToken) {
    throw new Error(
      `拒绝启动：YANFIELD_HOST=${config.host} 不是本机回环地址，但未设置 YANFIELD_ACCESS_TOKEN。远程暴露必须配置至少 ${MIN_ACCESS_TOKEN_LENGTH} 位的访问令牌。`,
    );
  }
}

export function createAuthGuard(config: AuthConfig): AuthGuard {
  const authRequired = config.accessToken.length > 0;
  const secret = createHmac("sha256", "yanfield-cloud-hub-session")
    .update(config.accessToken || "disabled")
    .digest();
  const attempts = new FailureTracker();
  const allowedOrigins = new Set<string>([...config.corsOrigins, ...NATIVE_ORIGINS]);

  const sign = (nonce: string, expiresAt: number): string =>
    createHmac("sha256", secret).update(`${nonce}.${expiresAt}`).digest("base64url");

  const issueSession = (): string => {
    const nonce = randomBytes(16).toString("base64url");
    const expiresAt = Date.now() + SESSION_TTL_SECONDS * 1000;
    return `${nonce}.${expiresAt}.${sign(nonce, expiresAt)}`;
  };

  const verifySession = (value: string): boolean => {
    const parts = value.split(".");
    if (parts.length !== 3) return false;
    const [nonce, expiresRaw, signature] = parts;
    const expiresAt = Number(expiresRaw);
    if (!nonce || !signature || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) return false;
    return safeEqual(signature, sign(nonce, expiresAt));
  };

  const shouldSecure = (headers: HeaderLike): boolean =>
    config.trustProxy || readHeader(headers, "x-forwarded-proto").trim().toLowerCase() === "https";

  const buildCookie = (value: string, headers: HeaderLike, maxAge: number): string => {
    const parts = [`${SESSION_COOKIE}=${value}`, "HttpOnly", "SameSite=Lax", "Path=/", `Max-Age=${maxAge}`];
    if (shouldSecure(headers)) parts.push("Secure");
    return parts.join("; ");
  };

  const clientIp = (headers: HeaderLike): string => readHeader(headers, CLIENT_IP_HEADER).trim() || "unknown";

  const authenticate = (headers: HeaderLike): boolean => {
    if (!authRequired) return true;
    const ip = clientIp(headers);
    // 锁定期内一律不再比对凭据：既堵住暴力破解，也消除「锁定/未锁定」本身的时间差预言机
    if (attempts.lockedFor(ip) > 0) return false;
    const bearer = bearerToken(headers);
    if (safeEqual(bearer, config.accessToken) || verifySession(cookieValue(headers, SESSION_COOKIE))) {
      attempts.clear(ip);
      return true;
    }
    // 携带了非空 Bearer 却验证失败：与登录失败共用同一张计数表，
    // 否则攻击者可以绕开 /api/auth/login 直接拿错误 Bearer 无限次打 API 试口令。
    if (bearer) attempts.recordFailure(ip);
    return false;
  };

  const isPublicPath = (pathname: string): boolean =>
    (PUBLIC_API_PATHS as readonly string[]).includes(normalizeApiPath(pathname));

  const isOriginAllowed = (origin: string): boolean =>
    allowedOrigins.has(origin.trim().replace(/\/+$/, ""));

  /** Capacitor 原生壳来源（capacitor://localhost / https://localhost / http://localhost）。 */
  const isNativeOrigin = (origin: string): boolean =>
    (NATIVE_ORIGINS as readonly string[]).includes(origin.trim().replace(/\/+$/, ""));

  const authorize = ({ headers, pathname }: { headers: HeaderLike; pathname?: string }): number | null => {
    if (!authRequired) return null;
    if (pathname && isPublicPath(pathname)) return null;
    const origin = readHeader(headers, "origin").trim();
    if (origin && config.corsOrigins.length > 0 && !isOriginAllowed(origin)) return 403;
    if (attempts.lockedFor(clientIp(headers)) > 0) return 429;
    return authenticate(headers) ? null : 401;
  };

  const login = ({ headers, token }: { headers: HeaderLike; token: string }): LoginResult => {
    const ip = clientIp(headers);
    const now = Date.now();
    const locked = attempts.lockedFor(ip, now);
    if (locked > 0) {
      return {
        status: 429,
        message: `登录失败次数过多，请在 ${Math.ceil(locked / 60000)} 分钟后再试`,
        retryAfterMs: locked,
      };
    }
    if (!safeEqual(token, config.accessToken)) {
      attempts.recordFailure(ip, now);
      return { status: 401, message: "访问令牌不正确" };
    }
    attempts.clear(ip);
    return { status: 200, cookie: buildCookie(issueSession(), headers, SESSION_TTL_SECONDS) };
  };

  return {
    config,
    authRequired,
    isPublicPath,
    authenticate,
    authorize,
    login,
    logoutCookie: (headers: HeaderLike) => buildCookie("", headers, 0),
    isOriginAllowed,
    corsHeaders: (origin: string) => {
      const value = origin.trim().replace(/\/+$/, "");
      if (!value) return null;
      // 配置了白名单：只放行白名单 + 原生壳来源。
      // 未配置白名单但已启用访问令牌（云端模式）：仍默认放行原生壳来源，否则手机壳
      // （origin https://localhost）连预检都过不去；其余外站一律不发 CORS 头，浏览器拒绝读取。
      // 本机回环免登模式保持原行为：不发任何 CORS 头。
      const allowed = config.corsOrigins.length > 0
        ? isOriginAllowed(value)
        : authRequired && isNativeOrigin(value);
      if (!allowed) return null;
      return {
        "access-control-allow-origin": value,
        "access-control-allow-credentials": "true",
        vary: "Origin",
      };
    },
    clientIp,
  };
}

let activeGuard: AuthGuard | undefined;

/** 由 standalone / 云端中枢入口在启动时初始化；DSH 插件模式下保持未初始化。 */
export function initAuthGuard(config: AuthConfig): AuthGuard {
  activeGuard = createAuthGuard(config);
  return activeGuard;
}

export function getAuthGuard(): AuthGuard | undefined {
  return activeGuard;
}

export function resetAuthGuard(): void {
  activeGuard = undefined;
}
