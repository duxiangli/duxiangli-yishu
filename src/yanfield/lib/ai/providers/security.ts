/**
 * A-1 多协议网关 URL 安全与 SSRF 护栏（服务端专用）
 * - 远端协议强制 https:（仅 YANFIELD_ALLOW_LOCAL_AI_FOR_TEST=1 时放行本地 HTTP 测试 Mock）；
 * - 拦截私网、链路本地、云元数据 169.254.169.254 与 IPv4 映射 IPv6（::ffff:127.0.0.1 等）；
 * - 仅当 protocol === 'ollama' 或显式 allowLocalhost === true 时放行本机回环（127.0.0.1 / localhost / ::1），
 *   仍严格拦截云元数据与非预期内网地址。
 */
import dns from "node:dns/promises";
import net from "node:net";
import { getAuthGuard } from "@/lib/server/auth";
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

/**
 * Cloud Hub 远程模式（已启用访问令牌）判定。
 * 远程暴露时绝不允许把模型请求打到本机回环 / 内网 / 云元数据，
 * 且 DNS 解析失败必须 fail-closed（否则可借 DNS rebinding 绕过字面量检查）。
 */
export function isRemoteHubMode(): boolean {
  return getAuthGuard()?.authRequired === true;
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
    // 拦截 IPv4-compatible (::/96)、NAT64 (64:ff9b::/96, 64:ff9b:1::/48)、6to4 (2002::/16) 与丢弃段 (100::/64) 绕过
    if (/^::[0-9a-f]{1,4}:[0-9a-f]{1,4}$/i.test(ip) || /^::\d+\.\d+\.\d+\.\d+$/.test(ip)) return true;
    if (/^64:ff9b(?::1)?:/i.test(ip)) return true;
    if (/^2002:/i.test(ip) || /^100::/i.test(ip)) return true;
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

  const remoteHub = isRemoteHubMode();
  const allowLoopback = !remoteHub && (options.protocol === "ollama" || options.allowLocalhost === true || isLocalTestAllowed());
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
    if (remoteHub) {
      // 远程模式 fail-closed：DNS 解析失败绝不静默放行
      throw new ProviderGatewayError("SSRF_BLOCKED_DNS", `域名 ${host} 无法解析，已按 fail-closed 拦截`, 400);
    }
    // 本地模式（DSH / 桌面 / 单测 mock）：DNS 不可达时交由 fetch 正常抛出网络错误，不绕过字面量检查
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
 * 将底层 fetch / undici / TLS / HTTP 异常翻译为带具体原因的中文诊断说明（绝不泄露 API Key）。
 */
export function formatProviderConnectionError(error: unknown, apiKey?: string, endpoint?: string): string {
  if (error instanceof ProviderGatewayError) {
    const clean = sanitizeProviderError(error.message, apiKey);
    if (error.status === 401) return `认证失败（401）：API Key 无效、已过期或未正确填写。详情：${clean}`;
    if (error.status === 403) return `无权访问（403）：当前 API Key 缺少该模型或套餐权限。详情：${clean}`;
    if (error.status === 404) return `接口或模型不存在（404）：请核对接口地址（Base URL）与模型 ID 是否正确。详情：${clean}`;
    if (error.status === 429) return `请求受限或额度不足（429）：触发限流或套餐余额不足，请稍后重试。详情：${clean}`;
    if (error.status >= 500) return `上游模型服务暂时异常（${error.status}）：服务商侧出错，请稍后重试。详情：${clean}`;
    return clean;
  }

  const errObj = error instanceof Error ? error : null;
  const rawMsg = errObj ? errObj.message : String(error ?? "未知错误");
  const cause = (errObj as (Error & { cause?: unknown }) | null)?.cause;
  const causeObj = cause && typeof cause === "object" ? (cause as Record<string, unknown>) : null;
  const code = String(causeObj?.code ?? (errObj as (Error & { code?: string }) | null)?.code ?? "").trim();
  const causeMsg = typeof causeObj?.message === "string" ? causeObj.message.trim() : "";
  const host =
    typeof causeObj?.hostname === "string" && causeObj.hostname.trim()
      ? causeObj.hostname.trim()
      : (() => {
          try {
            return endpoint ? new URL(endpoint).hostname : "";
          } catch {
            return "";
          }
        })();

  const upperCode = code.toUpperCase();
  const lowerCombined = `${rawMsg} ${causeMsg}`.toLowerCase();

  let human = "";
  if (
    errObj?.name === "AbortError" ||
    errObj?.name === "TimeoutError" ||
    upperCode === "ETIMEDOUT" ||
    upperCode.includes("TIMEOUT") ||
    lowerCombined.includes("timed out") ||
    lowerCombined.includes("timeout")
  ) {
    human = `连接超时：未在规定时间内收到上游响应（常见原因：网络波动、系统代理/VPN 阻断或上游响应过慢${code ? `，错误码：${code}` : ""}）。`;
  } else if (upperCode === "ENOTFOUND" || upperCode === "EAI_AGAIN") {
    human = `域名解析失败（DNS）：找不到目标主机${host ? `「${host}」` : ""}，请检查接口地址拼写或本机网络/DNS 设置（${code}）。`;
  } else if (upperCode === "ECONNREFUSED") {
    human = `连接被拒绝：目标地址端口未监听或本地推理服务尚未启动（${code}）。`;
  } else if (
    upperCode === "ECONNRESET" ||
    upperCode === "UND_ERR_SOCKET" ||
    upperCode === "EPIPE" ||
    upperCode === "EHOSTUNREACH" ||
    upperCode === "ENETUNREACH" ||
    lowerCombined.includes("socket") ||
    lowerCombined.includes("econnreset")
  ) {
    human = `网络连接中断或不可达：请求中途被断开，常见于系统代理/VPN 异常、防火墙拦截或上游临时抖动（${code || "SOCKET_ERROR"}）。`;
  } else if (
    upperCode.includes("CERT") ||
    upperCode.includes("TLS") ||
    upperCode.includes("SSL") ||
    upperCode === "UNABLE_TO_VERIFY_LEAF_SIGNATURE" ||
    lowerCombined.includes("certificate") ||
    lowerCombined.includes("tls")
  ) {
    human = `HTTPS 证书校验失败：上游证书不受信任或被代理软件拦截（${code || "TLS_ERROR"}）。`;
  } else if (lowerCombined.includes("redirect")) {
    human = "接口发生重定向并被安全策略拦截：请确认接口地址为最终 HTTPS 端点（例如是否缺少或多余 /v1）。";
  } else if (lowerCombined.includes("fetch failed")) {
    const detail = [code, causeMsg].filter(Boolean).join(" / ");
    human = `网络请求失败（${detail || "无法建立连接"}）：请检查本机网络、系统代理/VPN 设置或接口地址是否可达。`;
  } else {
    human = rawMsg;
  }

  return sanitizeProviderError(human, apiKey);
}

/**
 * 剥离部分兼容网关混入正文的 <think>...</think> 推理标签，保障 JSON 提取不被破坏。
 */
export function stripThinkTags(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
}
