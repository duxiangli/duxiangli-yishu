/**
 * 全局 401 拦截信号（零依赖）。
 *
 * 受保护接口返回 401（会话 Cookie 过期、服务端轮换了访问令牌）时，
 * 客户端 API 层广播一次事件，由云端解锁门禁平滑接管，避免白屏或静默卡死。
 * 登录 / 登出 / 状态 / 健康检查本身就会返回 401 或无需鉴权，绝不能触发退回。
 */

export const AUTH_REQUIRED_EVENT = "yanfield:auth-required";

const BYPASS_PATHS = ["/api/auth/login", "/api/auth/status", "/api/auth/logout", "/api/health"];

/** 归一化请求路径：去掉查询串、/yanfield 前缀与结尾斜杠。 */
export function normalizeAuthPath(url: string): string {
  const withoutQuery = url.split("?")[0] ?? "";
  const withoutPrefix = withoutQuery.replace(/^\/yanfield(?=\/)/, "");
  const trimmed = withoutPrefix.replace(/\/+$/, "");
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

export function isAuthBypassUrl(url: string): boolean {
  return BYPASS_PATHS.includes(normalizeAuthPath(url));
}

export interface AuthRequiredDetail {
  url: string;
  at: number;
}

/** 广播「需要重新解锁」。返回 true 表示确实发出了事件。 */
export function notifyAuthRequired(url: string): boolean {
  if (typeof window === "undefined") return false;
  if (isAuthBypassUrl(url)) return false;
  window.dispatchEvent(
    new CustomEvent<AuthRequiredDetail>(AUTH_REQUIRED_EVENT, { detail: { url, at: Date.now() } }),
  );
  return true;
}
