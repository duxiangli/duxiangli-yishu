/**
 * 移动端远程中枢连接器（纯逻辑，零 React / DOM 依赖）。
 *
 * - 只在独立移动壳（globalThis.__YANFIELD_MOBILE__ === true）下启用；桌面端与网页同源
 *   默认没有任何激活连接，resolveApiUrl / resolveAuthHeaders 完全退化为阶段 3 的原逻辑；
 * - 远程态下所有 /yanfield/api/* 请求指向 `${hubUrl}/yanfield/api/*` 并附加
 *   `Authorization: Bearer <token>`，彻底绕开安卓 WebView 的跨域 Cookie 限制；
 * - 令牌只放进 Authorization 头与本地配置：不进 URL、不打日志、不写控制台。
 */
import { authApiUrl } from "@/lib/auth/paths";
import { getMobileMode } from "./local-mode";
import { localFetch } from "./local-api";

export const HUB_STORAGE_KEY = "yanfield:mobile-hub";
export const HUB_DISCONNECTED_EVENT = "yanfield:hub-disconnected";
/** 服务端 Fail-Closed 要求：非回环监听时访问令牌至少 16 位。 */
export const HUB_TOKEN_MIN_LENGTH = 16;

export interface HubConnection {
  /** 规范化后的中枢地址（协议 + 主机 + 可选子路径，不带结尾斜杠与 /yanfield 后缀）。 */
  hubUrl: string;
  token: string;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** 是否运行在独立移动壳里。浏览器里 globalThis === window。 */
export function isMobileShell(): boolean {
  return (globalThis as { __YANFIELD_MOBILE__?: boolean }).__YANFIELD_MOBILE__ === true;
}

/**
 * 校验并规范化中枢地址：只接受 http/https，拒绝带账号密码的地址，
 * 去掉结尾斜杠与多余的 /yanfield 后缀（接口前缀由 authApiUrl 统一补）。
 */
export function normalizeHubUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (!parsed.hostname || parsed.username || parsed.password) return null;
  const path = parsed.pathname.replace(/\/+$/, "").replace(/\/yanfield$/, "");
  return `${parsed.protocol}//${parsed.host}${path}`;
}

/** 草稿分桶用的中枢来源（协议 + 主机 + 端口）。 */
export function hubOrigin(hubUrl: string): string {
  try {
    return new URL(hubUrl).origin;
  } catch {
    return hubUrl;
  }
}

/**
 * 是否本机回环或内网 / Tailscale 网段：明文 HTTP 只允许这些地址。
 * 覆盖 127.0.0.0/8、10.0.0.0/8、172.16.0.0/12、192.168.0.0/16、100.64.0.0/10 与 localhost / ::1。
 */
export function isPrivateOrLoopbackHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host === "::1" || host === "0.0.0.0") return true;
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!ipv4) return false;
  const first = Number(ipv4[1]);
  const second = Number(ipv4[2]);
  if (first === 127) return true;
  if (first === 10) return true;
  if (first === 172 && second >= 16 && second <= 31) return true;
  if (first === 192 && second === 168) return true;
  if (first === 100 && second >= 64 && second <= 127) return true;
  return false;
}

/** 明文 HTTP 只允许本机与内网 / Tailscale；公网地址必须 HTTPS。 */
export function isCleartextHubAllowed(hubUrl: string): boolean {
  try {
    const parsed = new URL(hubUrl);
    if (parsed.protocol === "https:") return true;
    return isPrivateOrLoopbackHost(parsed.hostname);
  } catch {
    return false;
  }
}

export function isStrongHubToken(token: unknown): boolean {
  return typeof token === "string" && token.trim().length >= HUB_TOKEN_MIN_LENGTH;
}

/** 远程态下的完整接口地址：hubUrl + 既有的 /yanfield 前缀规则。 */
export function hubApiUrl(url: string, connection: HubConnection): string {
  return `${connection.hubUrl}${authApiUrl(url)}`;
}

export function hubAuthHeaders(connection: HubConnection): Record<string, string> {
  return { Authorization: `Bearer ${connection.token}` };
}

let active: HubConnection | null = null;

export function getActiveHubConnection(): HubConnection | null {
  return active;
}

/** 移动壳 local 态：壳内 + 模式 local + 无激活中枢连接。桌面与网页恒 false。 */
export function isLocalModeActive(): boolean {
  return isMobileShell() && !active && getMobileMode() === "local";
}

/** 激活远程中枢连接；非移动壳一律拒绝，保证桌面与网页行为 100% 不变。 */
export function activateHubConnection(connection: HubConnection): boolean {
  if (!isMobileShell()) return false;
  const hubUrl = normalizeHubUrl(connection.hubUrl);
  const token = typeof connection.token === "string" ? connection.token.trim() : "";
  if (!hubUrl || !token) return false;
  // 公网地址必须 HTTPS：与安卓 network_security_config 的策略保持一致。
  if (!isCleartextHubAllowed(hubUrl)) return false;
  active = { hubUrl, token };
  return true;
}

export function deactivateHubConnection(): void {
  active = null;
}

/** 解析接口地址：激活远程中枢时指向中枢，否则保持阶段 3 的同源前缀规则。 */
export function resolveApiUrl(url: string): string {
  return active ? hubApiUrl(url, active) : authApiUrl(url);
}

export function resolveAuthHeaders(): Record<string, string> {
  return active ? hubAuthHeaders(active) : {};
}

/** 统一请求出口：解析地址 + 注入 Bearer（调用方显式给的 Authorization 不覆盖）。 */
export async function hubFetch(url: string, init?: RequestInit): Promise<Response> {
  // local 态：全部读写落在本机 IndexedDB 适配器，返回同契约合成 Response（含 SSE）。
  if (isLocalModeActive()) return localFetch(url, init);
  const headers = new Headers(init?.headers ?? {});
  if (!headers.has("authorization")) {
    for (const [name, value] of Object.entries(resolveAuthHeaders())) headers.set(name, value);
  }
  return fetch(resolveApiUrl(url), { ...init, headers });
}

/* ============================== 本地持久化 ============================== */

export function readStoredHubConnection(storage: StorageLike | null): HubConnection | null {
  if (!storage) return null;
  let raw: string | null = null;
  try {
    raw = storage.getItem(HUB_STORAGE_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const candidate = parsed as { hubUrl?: unknown; token?: unknown };
  const hubUrl = normalizeHubUrl(candidate.hubUrl);
  const token = typeof candidate.token === "string" ? candidate.token.trim() : "";
  if (!hubUrl || !token) return null;
  return { hubUrl, token };
}

export function writeStoredHubConnection(storage: StorageLike | null, connection: HubConnection): boolean {
  if (!storage) return false;
  const hubUrl = normalizeHubUrl(connection.hubUrl);
  const token = typeof connection.token === "string" ? connection.token.trim() : "";
  if (!hubUrl || !token) return false;
  try {
    storage.setItem(HUB_STORAGE_KEY, JSON.stringify({ hubUrl, token }));
    return true;
  } catch {
    return false;
  }
}

export function clearStoredHubConnection(storage: StorageLike | null): void {
  if (!storage) return;
  try {
    storage.removeItem(HUB_STORAGE_KEY);
  } catch {
    /* 存储被禁用时本来就没有可清的令牌 */
  }
}

/** 广播「中枢已断开」，移动壳据此退回配对引导页。 */
export function notifyHubDisconnected(reason: string): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(HUB_DISCONNECTED_EVENT, { detail: { reason, at: Date.now() } }));
}

/** 彻底清除本地令牌与激活态（切换中枢 / 退出登录 / 令牌失效都走这里）。 */
export function disconnectHub(storage: StorageLike | null, reason: string): void {
  clearStoredHubConnection(storage);
  deactivateHubConnection();
  notifyHubDisconnected(reason);
}

/** 浏览器 / WebView 的本地存储；不可用时返回 null。 */
export function browserStorage(): StorageLike | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}
