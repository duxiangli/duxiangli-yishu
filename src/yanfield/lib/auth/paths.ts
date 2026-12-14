/**
 * 云端会话接口路径与 API base 前缀规则（零依赖）。
 *
 * 单独成模块：client/api.ts 的 apiUrl 与这里的 authApiUrl 共用同一份实现，
 * 纯逻辑单测打包本模块时不必把 React 一起拉进来。
 */

export const AUTH_STATUS_PATH = "/api/auth/status";
export const AUTH_LOGIN_PATH = "/api/auth/login";
export const AUTH_LOGOUT_PATH = "/api/auth/logout";

/** 插件把接口挂在 Harness 的 /yanfield 前缀下；独立易书仍是 /api。 */
export function authApiUrl(url: string): string {
  if (url.startsWith("/yanfield/") || url === "/yanfield") return url;
  if (url.startsWith("/api/") || url === "/api") return `/yanfield${url}`;
  return url;
}
