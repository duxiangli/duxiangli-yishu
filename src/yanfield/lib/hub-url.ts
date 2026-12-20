/**
 * 中枢地址规范化与接口地址拼接（纯逻辑，桌面 / 移动 / 设置界面共用）。
 *
 * 规则：
 * - 只接受 http/https，拒绝内嵌凭据、查询串、哈希与超长地址；
 * - 去掉末尾斜杠与末尾的 /yanfield 接口前缀（支持重复后缀），使桌面与移动都只补一次前缀；
 * - 歧义历史配置（末尾含 /yanfield）由调用方决定是否拒绝迁移凭据，本模块只负责识别与规范化。
 */
import { authApiUrl } from "./auth/paths";

export const HUB_API_PREFIX = "/yanfield";

/** 统一地址规范化：输出 origin + 可选子路径，末尾不带斜杠与 /yanfield 后缀。 */
export function normalizeHubUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (!parsed.hostname) return null;
  if (parsed.username || parsed.password) return null;
  if (parsed.search || parsed.hash) return null;
  let pathname = parsed.pathname;
  for (;;) {
    pathname = pathname.replace(/\/+$/, "");
    if (pathname === HUB_API_PREFIX) {
      pathname = "";
      continue;
    }
    if (pathname.endsWith(HUB_API_PREFIX)) {
      pathname = pathname.slice(0, -HUB_API_PREFIX.length);
      continue;
    }
    break;
  }
  return `${parsed.protocol}//${parsed.host}${pathname}`;
}

/** 历史配置若以 /yanfield 结尾，无法判断用户本意是接口前缀还是真实子路径：禁止静默迁移旧凭据。 */
export function hasAmbiguousLegacyHubUrl(raw: unknown): boolean {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  if (parsed.username || parsed.password) return false;
  const pathname = parsed.pathname.replace(/\/+$/, "");
  return pathname === HUB_API_PREFIX || pathname.endsWith(HUB_API_PREFIX);
}

/** 生成真实 health/auth 等接口地址：规范化基地 + 单次 /yanfield 前缀。 */
export function buildHubApiUrl(rawHubUrl: unknown, apiPath: string): string | null {
  const base = normalizeHubUrl(rawHubUrl);
  if (!base) return null;
  return `${base}${authApiUrl(apiPath)}`;
}
