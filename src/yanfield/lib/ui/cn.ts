import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import { getYanfieldLocale } from "@/lib/i18n/core";

/**
 * 展示层小工具：类名合并、字数与时间格式化、纯字符串处理。
 * 除 uid / sleep 外全是纯函数，SSR 与客户端共用。
 */

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/* ------------------------------------------------------------------ *
 * 字数
 * ------------------------------------------------------------------ */

const HTML_TAG = /<[^>]+>/g;
const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g;
const LATIN_WORD = /[A-Za-z0-9]+/g;

const NAMED_ENTITIES: ReadonlyArray<readonly [RegExp, string]> = [
  [/&nbsp;|&#160;/g, " "],
  [/&amp;/g, "&"],
  [/&lt;/g, "<"],
  [/&gt;/g, ">"],
  [/&quot;/g, '"'],
  [/&#39;/g, "'"],
];

function decodeBasicEntities(text: string): string {
  let decoded = text;
  for (const [pattern, replacement] of NAMED_ENTITIES) decoded = decoded.replace(pattern, replacement);
  return decoded;
}

/** 中文字数统计：汉字 + 英文单词 + 数字串，忽略空白与标点（先剥掉 HTML 标签）。 */
export function countWords(text: string): number {
  if (!text) return 0;
  const plain = decodeBasicEntities(text.replace(HTML_TAG, " "));
  const cjk = plain.match(CJK)?.length ?? 0;
  const latin = plain.match(LATIN_WORD)?.length ?? 0;
  return cjk + latin;
}

/* ------------------------------------------------------------------ *
 * 数字 / 时间
 * ------------------------------------------------------------------ */

const isEnglish = () => getYanfieldLocale() === "en";
const THOUSAND = 1000;
const TEN_THOUSAND = 10_000;

export function formatWords(n: number): string {
  if (!Number.isFinite(n)) return "0";
  if (isEnglish()) {
    if (n >= TEN_THOUSAND) {
      return new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(n);
    }
    return n.toLocaleString("en-US");
  }
  if (n >= TEN_THOUSAND) {
    const wan = (n / TEN_THOUSAND).toFixed(n % TEN_THOUSAND === 0 ? 0 : 1);
    return `${wan} 万`;
  }
  if (n >= THOUSAND) return n.toLocaleString("zh-CN");
  return String(n);
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;

const EMPTY_TIME = "—";
const pad2 = (value: number) => String(value).padStart(2, "0");

export function formatRelativeTime(iso?: string | null): string {
  if (!iso) return EMPTY_TIME;
  const at = new Date(iso).getTime();
  if (Number.isNaN(at)) return EMPTY_TIME;
  const diff = Date.now() - at;

  if (isEnglish()) {
    if (diff < MINUTE) return "just now";
    if (diff < HOUR) return `${Math.floor(diff / MINUTE)} min ago`;
    if (diff < DAY) return `${Math.floor(diff / HOUR)} hr ago`;
    if (diff < WEEK) return `${Math.floor(diff / DAY)} days ago`;
    return new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  }
  if (diff < MINUTE) return "刚刚";
  if (diff < HOUR) return `${Math.floor(diff / MINUTE)} 分钟前`;
  if (diff < DAY) return `${Math.floor(diff / HOUR)} 小时前`;
  if (diff < WEEK) return `${Math.floor(diff / DAY)} 天前`;
  const date = new Date(at);
  return `${date.getFullYear()}/${pad2(date.getMonth() + 1)}/${pad2(date.getDate())}`;
}

export function formatDateTime(iso?: string | null): string {
  if (!iso) return EMPTY_TIME;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return EMPTY_TIME;
  if (isEnglish()) {
    return date.toLocaleString("en-US", {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  }
  return `${date.getFullYear()}/${pad2(date.getMonth() + 1)}/${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

export function formatNumber(n: number): string {
  return new Intl.NumberFormat(isEnglish() ? "en-US" : "zh-CN").format(n);
}

/* ------------------------------------------------------------------ *
 * 字符串
 * ------------------------------------------------------------------ */

/** 按码点截断：emoji 等代理对不会被劈成半个字符。 */
export function truncate(s: string, max = 40): string {
  if (!s) return "";
  const points = Array.from(s);
  return points.length > max ? `${points.slice(0, max).join("")}…` : s;
}

const BR_BREAK = /<br\s*\/?>/gi;
const BLOCK_BREAK = /<\/(p|div|h[1-6]|blockquote|li|hr)>/gi;
const EXTRA_BLANK_LINES = /\n{3,}/g;

/** HTML → 纯文本：块级结束与 <br> 转换行，实体解码，连续空行压成一段。 */
export function stripHtml(html: string): string {
  const withBreaks = html.replace(BR_BREAK, "\n").replace(BLOCK_BREAK, "\n").replace(HTML_TAG, "");
  return decodeBasicEntities(withBreaks).replace(EXTRA_BLANK_LINES, "\n\n").trim();
}

/* ------------------------------------------------------------------ *
 * id / 并发原语
 * ------------------------------------------------------------------ */

const UID_LENGTH = 20;
const RANDOM_BYTES = 16;
let uidSequence = 0;

function randomToken(): string {
  const source = (globalThis as { crypto?: Crypto }).crypto;
  if (typeof source?.randomUUID === "function") {
    return source.randomUUID().replace(/-/g, "").slice(0, UID_LENGTH);
  }
  if (typeof source?.getRandomValues === "function") {
    const bytes = new Uint8Array(RANDOM_BYTES);
    source.getRandomValues(bytes);
    let encoded = "";
    for (const byte of bytes) encoded += byte.toString(36).padStart(2, "0");
    return encoded.slice(0, UID_LENGTH);
  }
  // 极端环境（无 Web Crypto）：时间戳 + 单调序列，仍保证同一会话内不撞号。
  const fallback = Date.now().toString(36) + (uidSequence += 1).toString(36);
  return fallback.padEnd(UID_LENGTH, "0").slice(0, UID_LENGTH);
}

/**
 * 本地唯一 id（前缀 + 20 位小写字母数字）。
 *
 * 不再用 `Math.random()`：优先 `crypto.randomUUID()`，其次 `crypto.getRandomValues()`。
 */
export function uid(prefix = ""): string {
  const token = randomToken();
  return prefix ? `${prefix}_${token}` : token;
}

export function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

export function clamp(n: number, min: number, max: number) {
  return Math.min(max, Math.max(min, n));
}

const CJK_FOR_TOKENS = /[\u3400-\u4dbf\u4e00-\u9fff]/g;
const CJK_TOKENS_PER_CHAR = 1.5;
const LATIN_CHARS_PER_TOKEN = 3.5;

/** 估算 token：中文按 1.5 字/token，其余字符按 3.5 字符/token 混合近似。 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  const cjk = text.match(CJK_FOR_TOKENS)?.length ?? 0;
  const rest = text.length - cjk;
  return Math.ceil(cjk / CJK_TOKENS_PER_CHAR + rest / LATIN_CHARS_PER_TOKEN);
}
