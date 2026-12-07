/**
 * A-1 多协议网关 URL 安全与 SSRF 护栏（服务端专用）
 * - 远端协议强制 https:（仅 YANFIELD_ALLOW_LOCAL_AI_FOR_TEST=1 时放行本地 HTTP 测试 Mock）；
 * - 拦截私网、链路本地、云元数据 169.254.169.254 与 IPv4 映射 IPv6（::ffff:127.0.0.1 等）；
 * - 仅当 protocol === 'ollama' 或显式 allowLocalhost === true 时放行本机回环（127.0.0.1 / localhost / ::1），
 *   仍严格拦截云元数据与非预期内网地址。
 */
import dns from "node:dns/promises";
import net from "node:net";
import type { ModelProtocol } from "./types";

export class ProviderGatewayError extends Error {
  readonly code: string;
  readonly status: number;
  readonly retryable: boolean;
  readonly details?: unknown;

  constructor(
    code: string,
    message: string,
    status = 400,
    options?: { retryable?: boolean; details?: unknown },
  ) {
    super(message);
    this.name = "ProviderGatewayError";
    this.code = code;
    this.status = status;
    this.retryable = Boolean(options?.retryable);
    this.details = options?.details;
  }
}

function isLocalTestAllowed(): boolean {
  return process.env.YANFIELD_ALLOW_LOCAL_AI_FOR_TEST === "1";
}

function stripBrackets(host: string): string {
  return host.trim().toLowerCase().replace(/^\[|\]$/g, "");
}

function isLoopbackHostOrIp(raw: string): boolean {
  const host = stripBrackets(raw);
  if (host === "localhost" || host === "::1") return true;
  if (net.isIPv4(host)) {
    return host.startsWith("127.");
  }
  return false;
}

function extractMappedIpv4(ip: string): string | null {
  const lower = stripBrackets(ip);
  const m = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (m?.[1] && net.isIPv4(m[1])) return m[1];
  const hexM = lower.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
  if (hexM) {
    const hi = parseInt(hexM[1], 16);
    const lo = parseInt(hexM[2], 16);
    if (Number.isFinite(hi) && Number.isFinite(lo)) {
      return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
    }
  }
  return null;
}

function isBlockedIpv4(ip: string, allowLoopback: boolean): boolean {
  const parts = ip.split(".").map((s) => Number(s));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 127) return !allowLoopback;
  if (a === 0) return true;
  if (a === 10) return true;
  if (a === 169 && b === 254) return true; // Cloud metadata / link-local
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a >= 224) return true;
  return false;
}

function isBlockedIp(rawIp: string, allowLoopback: boolean): boolean {
  const ip = stripBrackets(rawIp);
  if (net.isIPv4(ip)) return isBlockedIpv4(ip, allowLoopback);
  if (net.isIPv6(ip)) {
    const mapped = extractMappedIpv4(ip);
    if (mapped) {
      // 显式拒绝 IPv4-mapped IPv6（如 [::ffff:127.0.0.1] / [::ffff:169.254.169.254]）绕过
      return true;
    }
    if (ip === "::1") return !allowLoopback;
    if (ip === "::") return true;
    if (ip.startsWith("fc") || ip.startsWith("fd")) return true; // ULA fc00::/7
    if (/^fe[89ab]/i.test(ip)) return true; // link-local fe80::/10
    if (ip.startsWith("ff")) return true; // multicast
    return false;
  }
  return true;
}

export async function assertSafeProviderUrl(
  rawUrl: string,
  options: { protocol: ModelProtocol; allowLocalhost?: boolean },
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new ProviderGatewayError("INVALID_PROVIDER_URL", "模型接口地址不是合法 URL", 400);
  }

  if (parsed.username || parsed.password) {
    throw new ProviderGatewayError("INVALID_PROVIDER_URL", "禁止在接口 URL 中嵌入账号密码", 400);
  }

  const allowLoopback = options.protocol === "ollama" || options.allowLocalhost === true || isLocalTestAllowed();
  const host = stripBrackets(parsed.hostname);

  if (!host) {
    throw new ProviderGatewayError("INVALID_PROVIDER_URL", "模型接口地址缺少主机名", 400);
  }

  if (parsed.protocol !== "https:") {
    const httpAllowed = parsed.protocol === "http:" && allowLoopback && isLoopbackHostOrIp(host);
    if (!httpAllowed) {
      throw new ProviderGatewayError(
        "SSRF_BLOCKED_PROTOCOL",
        "远端模型接口仅允许 HTTPS 协议（仅本机回环 Ollama / 开启本地允许时可使用 HTTP）",
        400,
      );
    }
  }

  // 直接 IP 字面量校验（含 IPv4-mapped IPv6）
  if (net.isIP(host)) {
    if (isBlockedIp(host, allowLoopback)) {
      throw new ProviderGatewayError(
        "SSRF_BLOCKED_HOST",
        `已拦截不安全的目标地址：${host}`,
        400,
      );
    }
    return parsed;
  }

  if (host === "localhost") {
    if (!allowLoopback) {
      throw new ProviderGatewayError(
        "SSRF_BLOCKED_HOST",
        "未开启「允许本机回环」，已拦截 localhost 目标地址",
        400,
      );
    }
    return parsed;
  }

  if (host.endsWith(".local") || host.endsWith(".internal") || host === "metadata.google.internal") {
    throw new ProviderGatewayError("SSRF_BLOCKED_HOST", `已拦截内网或元数据域名：${host}`, 400);
  }

  // DNS 解析校验：防止域名解析到私网或云元数据 IP
  try {
    const records = await dns.lookup(host, { all: true, verbatim: true });
    for (const rec of records) {
      if (isBlockedIp(rec.address, allowLoopback)) {
        throw new ProviderGatewayError(
          "SSRF_BLOCKED_DNS",
          `域名 ${host} 解析到受限内网地址，已拦截`,
          400,
        );
      }
    }
  } catch (error) {
    if (error instanceof ProviderGatewayError) throw error;
    // 离线测试或 DNS 不可达时交由 fetch 正常抛出网络错误，不绕过字面量检查
  }

  return parsed;
}

export function sanitizeProviderError(raw: string, apiKey?: string): string {
  let out = raw;
  if (apiKey && apiKey.trim().length >= 6) {
    out = out.split(apiKey.trim()).join("[REDACTED]");
  }
  out = out.replace(/([?&](?:key|api_key|apikey|token)=)[^&\s]+/gi, "$1[REDACTED]");
  out = out.replace(/(Bearer\s+)[A-Za-z0-9._\-+/=]{8,}/gi, "$1[REDACTED]");
  out = out.replace(/\b(?:sk-[A-Za-z0-9_\-]{10,}|AIza[0-9A-Za-z_\-]{16,})\b/g, "[REDACTED]");
  return out.slice(0, 600);
}

/**
 * 剥离部分兼容网关混入正文的 <think>...</think> 推理标签，保障 JSON 提取不被破坏。
 */
export function stripThinkTags(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
}
