/**
 * 手机扫码配对串：yanfield-pair:v1:<base64url(JSON)>。
 *
 * 载荷固定为 { v: 1, url, token }，供阶段 4 手机 App 一键扫码或粘贴导入。
 * 浏览器与 Node 通用：只用 TextEncoder / btoa / atob，不依赖任何外部资源或网络。
 */

export const PAIRING_PREFIX = "yanfield-pair:v1:";
export const PAIRING_VERSION = 1 as const;

export interface PairingPayload {
  v: typeof PAIRING_VERSION;
  url: string;
  token: string;
}

const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(value: string): Uint8Array | null {
  if (!value || !BASE64URL_RE.test(value)) return null;
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  let binary: string;
  try {
    binary = atob(padded);
  } catch {
    return null;
  }
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function isSupportedUrl(value: unknown): value is string {
  if (typeof value !== "string" || !value) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function encodePairing(payload: PairingPayload): string {
  const json = JSON.stringify({ v: PAIRING_VERSION, url: payload.url, token: payload.token });
  return PAIRING_PREFIX + toBase64Url(new TextEncoder().encode(json));
}

export function isPairingString(value: unknown): value is string {
  return typeof value === "string" && value.startsWith(PAIRING_PREFIX) && value.length > PAIRING_PREFIX.length;
}

/** 解码并校验配对串；任何不合法输入都返回 null，不抛异常。 */
export function decodePairing(value: unknown): PairingPayload | null {
  if (typeof value !== "string" || !value.startsWith(PAIRING_PREFIX)) return null;
  const bytes = fromBase64Url(value.slice(PAIRING_PREFIX.length));
  if (!bytes) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const candidate = parsed as Record<string, unknown>;
  if (candidate.v !== PAIRING_VERSION) return null;
  if (!isSupportedUrl(candidate.url)) return null;
  if (typeof candidate.token !== "string" || !candidate.token) return null;
  return { v: PAIRING_VERSION, url: candidate.url, token: candidate.token };
}
