/**
 * M-1 五平台热梗实时抓取适配器（B站 / 微博 / 知乎 / 抖音 / 贴吧 + 通用 RSS / Custom JSON）
 * 与 SSRF / 重定向 / 超时 / 响应体上限护栏。
 */
import dns from "node:dns/promises";
import net from "node:net";
import type { MemePlatform, MemeSourceKind } from "@/lib/types";

export const FEED_FETCH_TIMEOUT_MS = 8_000;
export const FEED_MAX_BODY_BYTES = 1024 * 1024; // 1 MB
export const FEED_MAX_REDIRECTS = 3;

const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

export class FeedSecurityError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status = 400) {
    super(message);
    this.name = "FeedSecurityError";
    this.code = code;
    this.status = status;
  }
}

export interface NormalizedFeedItem {
  title: string;
  summary: string;
  url: string;
  tags: string[];
  heat: number;
  platform: MemePlatform;
  publishedAt?: string;
}

export interface MemeLiveSourceRecord {
  id: string;
  name: string;
  platform: MemePlatform;
  kind: MemeSourceKind;
  enabled: boolean;
  primaryUrl: string;
  fallbackUrl: string | null;
  historyArchiveUrl?: string | null;
  etag?: string | null;
  lastModified?: string | null;
  lastSyncAt: string | null;
  lastError: string | null;
}

export const BUILTIN_MEME_SOURCES: readonly MemeLiveSourceRecord[] = [
  {
    id: "builtin_bilibili",
    name: "B站热搜",
    platform: "bilibili",
    kind: "builtin",
    enabled: false,
    primaryUrl: "https://s.search.bilibili.com/main/hotword",
    fallbackUrl: null,
    lastSyncAt: null,
    lastError: null,
  },
  {
    id: "builtin_weibo",
    name: "微博热搜",
    platform: "weibo",
    kind: "builtin",
    enabled: false,
    primaryUrl: "https://weibo.com/ajax/side/hotSearch",
    fallbackUrl: null,
    lastSyncAt: null,
    lastError: null,
  },
  {
    id: "builtin_zhihu",
    name: "知乎热榜",
    platform: "zhihu",
    kind: "builtin",
    enabled: false,
    primaryUrl: "https://www.zhihu.com/api/v3/feed/topstory/hot-lists/total?limit=30",
    fallbackUrl: null,
    lastSyncAt: null,
    lastError: null,
  },
  {
    id: "builtin_douyin",
    name: "抖音热点榜",
    platform: "douyin",
    kind: "builtin",
    enabled: false,
    primaryUrl: "https://www.iesdouyin.com/web/api/v2/hotsearch/billboard/word/",
    fallbackUrl: null,
    lastSyncAt: null,
    lastError: null,
  },
  {
    id: "builtin_tieba",
    name: "百度贴吧热议榜",
    platform: "tieba",
    kind: "builtin",
    enabled: false,
    primaryUrl: "https://tieba.baidu.com/hottopic/browse/topicList",
    fallbackUrl: null,
    lastSyncAt: null,
    lastError: null,
  },
];

function allowLocalFeedForTest(): boolean {
  return process.env.YANFIELD_ALLOW_LOCAL_FEED_FOR_TEST === "1";
}

function isIpv4PrivateOrReserved(ip: string): boolean {
  const parts = ip.split(".").map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local & cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a >= 224) return true; // multicast / reserved
  return false;
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase();
  const ver = net.isIP(ip);
  if (ver === 4) return isIpv4PrivateOrReserved(ip);
  if (ver === 6) {
    if (ip === "::1" || ip === "::") return true;
    if (ip.startsWith("::ffff:")) {
      const mapped = ip.slice("::ffff:".length);
      if (net.isIP(mapped) === 4) return isIpv4PrivateOrReserved(mapped);
      // WHATWG URL normalizes ::ffff:127.0.0.1 to ::ffff:7f00:1 (two hex groups)
      const hexParts = mapped.split(":");
      if (hexParts.length === 2) {
        const hi = Number.parseInt(hexParts[0], 16);
        const lo = Number.parseInt(hexParts[1], 16);
        if (Number.isFinite(hi) && Number.isFinite(lo) && hi >= 0 && hi <= 0xffff && lo >= 0 && lo <= 0xffff) {
          const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
          return isIpv4PrivateOrReserved(ipv4);
        }
      }
      return true;
    }
    // fc00::/7 (unique local) and fe80::/10 (link-local)
    const firstHextet = ip.split(":")[0] ?? "";
    const val = Number.parseInt(firstHextet, 16);
    if (Number.isFinite(val)) {
      if ((val & 0xfe00) === 0xfc00) return true; // fc00::/7
      if ((val & 0xffc0) === 0xfe80) return true; // fe80::/10
    }
    return false;
  }
  return true;
}

function isLocalTestHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase();
  return h === "127.0.0.1" || h === "localhost" || h === "[::1]" || h === "::1";
}

/**
 * SSRF 强校验：
 * - 生产仅允许 https:；仅当 YANFIELD_ALLOW_LOCAL_FEED_FOR_TEST=1 时放行 http://127.0.0.1 / localhost；
 * - 禁止 URL 内嵌用户名/密码；
 * - DNS 解析后拦截所有私网、回环、链路本地与云元数据 IP。
 */
export async function assertSafeFeedUrl(rawUrl: string): Promise<URL> {
  const trimmed = String(rawUrl ?? "").trim();
  if (!trimmed || trimmed.length > 1024) {
    throw new FeedSecurityError("INVALID_FEED_URL", "订阅源地址无效或过长");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new FeedSecurityError("INVALID_FEED_URL", `无法解析订阅源地址：${trimmed}`);
  }
  if (parsed.username || parsed.password) {
    throw new FeedSecurityError("INVALID_FEED_URL", "订阅源地址不允许包含内嵌凭据");
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  const isTestLocal = allowLocalFeedForTest() && isLocalTestHost(host);

  if (parsed.protocol !== "https:") {
    if (!(isTestLocal && parsed.protocol === "http:")) {
      throw new FeedSecurityError("INVALID_FEED_URL", "仅允许 https:// 订阅源地址");
    }
  }

  if (isTestLocal) {
    return parsed;
  }

  if (net.isIP(host) !== 0) {
    if (isPrivateOrReservedIp(host)) {
      throw new FeedSecurityError("SSRF_BLOCKED", `已拦截私网或保留 IP 地址：${host}`);
    }
    return parsed;
  }

  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) {
    throw new FeedSecurityError("SSRF_BLOCKED", `已拦截本地主机名：${host}`);
  }

  let addresses: Array<{ address: string }>;
  try {
    addresses = await dns.lookup(host, { all: true });
  } catch {
    throw new FeedSecurityError("DNS_LOOKUP_FAILED", `无法解析域名：${host}`, 502);
  }
  if (!addresses.length) {
    throw new FeedSecurityError("DNS_LOOKUP_FAILED", `域名无可用解析记录：${host}`, 502);
  }
  for (const addr of addresses) {
    if (isPrivateOrReservedIp(addr.address)) {
      throw new FeedSecurityError("SSRF_BLOCKED", `域名解析到受限内网地址：${host}`);
    }
  }
  return parsed;
}

export interface SafeFetchFeedOptions {
  platform?: MemePlatform;
  etag?: string | null;
  lastModified?: string | null;
  cookie?: string | null;
  timeoutMs?: number;
}

export interface SafeFetchFeedResult {
  statusCode: number;
  cached304: boolean;
  text: string;
  contentType: string;
  etag: string | null;
  lastModified: string | null;
}

/**
 * 安全抓取外部热梗源：
 * - redirect: "manual"（最多 3 跳，每跳重跑 assertSafeFeedUrl）
 * - 单源超时 8000ms、响应体上限 1MB
 * - 支持 ETag / If-Modified-Since 条件请求
 */
export async function safeFetchFeed(
  rawUrl: string,
  options: SafeFetchFeedOptions = {},
): Promise<SafeFetchFeedResult> {
  const timeoutMs = options.timeoutMs ?? FEED_FETCH_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const initialParsed = await assertSafeFeedUrl(rawUrl);
  const initialOrigin = initialParsed.origin;
  let currentUrl = initialParsed.toString();

  const headers: Record<string, string> = {
    "User-Agent": DEFAULT_USER_AGENT,
    Accept: "application/json, application/xml, application/rss+xml, text/xml;q=0.9, */*;q=0.8",
  };
  if (options.platform === "weibo") {
    headers.Referer = "https://weibo.com/";
  } else if (options.platform === "bilibili") {
    headers.Referer = "https://www.bilibili.com/";
  } else if (options.platform === "zhihu") {
    headers.Referer = "https://www.zhihu.com/hot";
  } else if (options.platform === "douyin") {
    headers.Referer = "https://www.douyin.com/";
  } else if (options.platform === "tieba") {
    headers.Referer = "https://tieba.baidu.com/";
  }
  if (options.etag) headers["If-None-Match"] = options.etag;
  if (options.lastModified) headers["If-Modified-Since"] = options.lastModified;
  if (options.cookie?.trim()) headers.Cookie = options.cookie.trim();

  try {
    let response: Response | null = null;
    for (let hop = 0; hop <= FEED_MAX_REDIRECTS; hop += 1) {
      response = await fetch(currentUrl, {
        method: "GET",
        headers,
        redirect: "manual",
        signal: controller.signal,
      });

      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const loc = response.headers.get("location");
        if (!loc) {
          throw new FeedSecurityError("INVALID_REDIRECT", "重定向响应缺少 Location 头", 502);
        }
        if (hop >= FEED_MAX_REDIRECTS) {
          throw new FeedSecurityError("TOO_MANY_REDIRECTS", "重定向次数超过 3 跳上限", 502);
        }
        const resolved = new URL(loc, currentUrl).toString();
        const nextParsed = await assertSafeFeedUrl(resolved);
        // 跨域重定向时强制剥离原平台 Cookie，防止泄露给第三方域名
        if (nextParsed.origin !== initialOrigin) {
          delete headers.Cookie;
        }
        currentUrl = nextParsed.toString();
        continue;
      }
      break;
    }

    if (!response) {
      throw new Error("未收到有效响应");
    }

    const etag = response.headers.get("etag");
    const lastModified = response.headers.get("last-modified");
    const contentType = response.headers.get("content-type") ?? "";

    if (response.status === 304) {
      return { statusCode: 304, cached304: true, text: "", contentType, etag, lastModified };
    }

    if (response.status < 200 || response.status >= 300) {
      throw Object.assign(new Error(`HTTP ${response.status}`), { statusCode: response.status });
    }

    const reader = response.body?.getReader();
    if (!reader) {
      const text = await response.text();
      if (Buffer.byteLength(text, "utf8") > FEED_MAX_BODY_BYTES) {
        throw new FeedSecurityError("BODY_TOO_LARGE", "响应体超过 1MB 安全上限", 413);
      }
      return { statusCode: response.status, cached304: false, text, contentType, etag, lastModified };
    }

    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > FEED_MAX_BODY_BYTES) {
        controller.abort();
        throw new FeedSecurityError("BODY_TOO_LARGE", "响应体超过 1MB 安全上限", 413);
      }
      chunks.push(value);
    }

    const buf = Buffer.concat(chunks.map((c) => Buffer.from(c)));
    return {
      statusCode: response.status,
      cached304: false,
      text: buf.toString("utf8"),
      contentType,
      etag,
      lastModified,
    };
  } finally {
    clearTimeout(timer);
  }
}

/* ============================================================================
 * 5 平台解析器 + RSS 2.0 / Atom + Custom JSON
 * ============================================================================ */

function cleanText(raw: unknown, maxLen = 200): string {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

function parseHeatNumber(raw: unknown, fallbackRank: number): number {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) return Math.round(raw);
  if (typeof raw === "string") {
    const cleaned = raw.replace(/,/g, "").trim();
    const wanMatch = cleaned.match(/([\d.]+)\s*万/);
    if (wanMatch) return Math.round(Number.parseFloat(wanMatch[1]) * 10_000);
    const numMatch = cleaned.match(/([\d.]+)/);
    if (numMatch) {
      const n = Number.parseFloat(numMatch[1]);
      if (Number.isFinite(n) && n > 0) return Math.round(n);
    }
  }
  return Math.max(100, 10_000 - fallbackRank * 200);
}

export function parseBilibiliFeed(raw: unknown): NormalizedFeedItem[] {
  const root = raw as Record<string, unknown> | null;
  const data = (root?.data as Record<string, unknown> | undefined) ?? undefined;
  const trending = (data?.trending as Record<string, unknown> | undefined) ?? undefined;
  const list = (
    Array.isArray(root?.list)
      ? root.list
      : Array.isArray(trending?.list)
        ? trending.list
        : Array.isArray(data?.list)
          ? data.list
          : []
  ) as Array<Record<string, unknown>>;

  const items: NormalizedFeedItem[] = [];
  list.forEach((row, idx) => {
    if (!row || typeof row !== "object") return;
    if (row.is_ad || row.ad_info || row.is_commercial) return;
    const icon = String(row.icon ?? "").toLowerCase();
    if (icon.includes("ad") || icon.includes("推广")) return;
    const title = cleanText(row.show_name ?? row.keyword ?? row.title, 120);
    if (!title) return;
    const heat = parseHeatNumber(row.hot_id ?? row.heat_score ?? row.score, idx);
    const url = `https://search.bilibili.com/all?keyword=${encodeURIComponent(title)}`;
    items.push({
      title,
      summary: cleanText(row.desc ?? row.subtitle ?? "", 200),
      url,
      tags: ["B站热搜"],
      heat,
      platform: "bilibili",
    });
  });
  return items;
}

export function parseWeiboFeed(raw: unknown): NormalizedFeedItem[] {
  const root = raw as Record<string, unknown> | null;
  const data = (root?.data as Record<string, unknown> | undefined) ?? undefined;
  const list = (Array.isArray(data?.realtime) ? data.realtime : Array.isArray(root?.realtime) ? root.realtime : []) as Array<
    Record<string, unknown>
  >;

  const items: NormalizedFeedItem[] = [];
  list.forEach((row, idx) => {
    if (!row || typeof row !== "object") return;
    // 显式过滤置顶政务（hotgov）与商业广告位（is_ad / ad_channel / promotion）
    if (row.is_gov || row.is_hotgov || row.hotgov || row.is_ad || row.ad_channel || row.promotion) return;
    if (String(row.topic_flag ?? "") === "ad" || Number(row.flag ?? 0) === 16) return;
    const word = cleanText(row.word ?? row.note ?? row.title, 120);
    if (!word) return;
    const label = cleanText(row.label_name ?? "", 12);
    const tags = ["微博热搜", ...(label ? [label] : [])];
    const heat = parseHeatNumber(row.raw_hot ?? row.num, idx);
    items.push({
      title: word,
      summary: cleanText(row.note && row.note !== row.word ? row.note : "", 200),
      url: `https://s.weibo.com/weibo?q=${encodeURIComponent(`#${word}#`)}`,
      tags,
      heat,
      platform: "weibo",
    });
  });
  return items;
}

export function parseZhihuFeed(raw: unknown): NormalizedFeedItem[] {
  const root = raw as Record<string, unknown> | null;
  const list = (Array.isArray(root?.data) ? root.data : Array.isArray(root) ? root : []) as Array<Record<string, unknown>>;

  const items: NormalizedFeedItem[] = [];
  list.forEach((row, idx) => {
    if (!row || typeof row !== "object") return;
    if (row.is_ad || row.type === "ad" || String(row.card_label ?? "").includes("广告")) return;
    const target = (row.target as Record<string, unknown> | undefined) ?? row;
    const title = cleanText(target.title ?? row.title, 120);
    if (!title) return;
    const summary = cleanText(target.excerpt ?? row.excerpt ?? "", 200);
    const heat = parseHeatNumber(row.detail_text ?? target.heat, idx);
    const rawUrl = typeof target.url === "string" ? target.url : "";
    const url = rawUrl.startsWith("https://api.zhihu.com/questions/")
      ? rawUrl.replace("https://api.zhihu.com/questions/", "https://www.zhihu.com/question/")
      : rawUrl || `https://www.zhihu.com/search?type=content&q=${encodeURIComponent(title)}`;
    items.push({
      title,
      summary,
      url,
      tags: ["知乎热榜"],
      heat,
      platform: "zhihu",
    });
  });
  return items;
}

export function parseDouyinFeed(raw: unknown): NormalizedFeedItem[] {
  const root = raw as Record<string, unknown> | null;
  const data = (root?.data as Record<string, unknown> | undefined) ?? undefined;
  const list = (
    Array.isArray(root?.word_list) ? root.word_list : Array.isArray(data?.word_list) ? data.word_list : []
  ) as Array<Record<string, unknown>>;

  const items: NormalizedFeedItem[] = [];
  list.forEach((row, idx) => {
    if (!row || typeof row !== "object") return;
    if (row.is_ad || row.ad_tag || Number(row.label) === 5) return;
    const word = cleanText(row.word ?? row.sentence ?? row.title, 120);
    if (!word) return;
    const heat = parseHeatNumber(row.hot_value ?? row.heat, idx);
    const labelMap: Record<number, string> = { 1: "新", 3: "热", 4: "爆" };
    const badge = labelMap[Number(row.label)] ?? "";
    items.push({
      title: word,
      summary: "",
      url: `https://www.douyin.com/search/${encodeURIComponent(word)}`,
      tags: ["抖音热点", ...(badge ? [badge] : [])],
      heat,
      platform: "douyin",
    });
  });
  return items;
}

export function parseTiebaFeed(raw: unknown): NormalizedFeedItem[] {
  const root = raw as Record<string, unknown> | null;
  const data = (root?.data as Record<string, unknown> | undefined) ?? undefined;
  const bang = (data?.bang_topic as Record<string, unknown> | undefined) ?? undefined;
  const list = (
    Array.isArray(bang?.topic_list)
      ? bang.topic_list
      : Array.isArray(data?.topic_list)
        ? data.topic_list
        : Array.isArray(root?.topic_list)
          ? root.topic_list
          : []
  ) as Array<Record<string, unknown>>;

  const items: NormalizedFeedItem[] = [];
  list.forEach((row, idx) => {
    if (!row || typeof row !== "object") return;
    if (row.is_ad || row.is_top_ad || Number(row.tag) === 1) return;
    const title = cleanText(row.topic_name ?? row.title, 120);
    if (!title) return;
    const summary = cleanText(row.topic_desc ?? row.abstract ?? "", 200);
    const heat = parseHeatNumber(row.discuss_num ?? row.heat, idx);
    const url =
      typeof row.topic_url === "string" && row.topic_url.startsWith("http")
        ? row.topic_url
        : `https://tieba.baidu.com/hottopic/browse/hottopic?topic_name=${encodeURIComponent(title)}`;
    items.push({
      title,
      summary,
      url,
      tags: ["贴吧热议"],
      heat,
      platform: "tieba",
    });
  });
  return items;
}

export function parseRssOrAtomFeed(xml: string, platform: MemePlatform = "custom"): NormalizedFeedItem[] {
  const items: NormalizedFeedItem[] = [];
  const blockRe = /<(?:item|entry)\b[^>]*>([\s\S]*?)<\/(?:item|entry)>/gi;
  let idx = 0;
  for (const match of xml.matchAll(blockRe)) {
    const block = match[1] ?? "";
    const titleMatch = block.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
    const title = cleanText(titleMatch?.[1] ?? "", 120);
    if (!title) continue;
    const descMatch = block.match(/<(?:description|summary|content)\b[^>]*>([\s\S]*?)<\/(?:description|summary|content)>/i);
    const linkHrefMatch = block.match(/<link\b[^>]*href=["']([^"']+)["'][^>]*\/?>/i);
    const linkTextMatch = block.match(/<link\b[^>]*>([\s\S]*?)<\/link>/i);
    const pubMatch = block.match(/<(?:pubDate|updated|published)\b[^>]*>([\s\S]*?)<\/(?:pubDate|updated|published)>/i);
    const url = cleanText(linkHrefMatch?.[1] ?? linkTextMatch?.[1] ?? "", 300);
    items.push({
      title,
      summary: cleanText(descMatch?.[1] ?? "", 200),
      url,
      tags: [platform === "custom" ? "RSS订阅" : platform],
      heat: Math.max(100, 8_000 - idx * 150),
      platform,
      publishedAt: cleanText(pubMatch?.[1] ?? "", 64) || undefined,
    });
    idx += 1;
  }
  return items;
}

export function parseCustomJsonFeed(raw: unknown, platform: MemePlatform = "custom"): NormalizedFeedItem[] {
  const root = raw as Record<string, unknown> | unknown[] | null;
  const list = (Array.isArray(root) ? root : Array.isArray((root as Record<string, unknown>)?.items) ? (root as Record<string, unknown>).items : []) as Array<
    Record<string, unknown>
  >;
  const items: NormalizedFeedItem[] = [];
  list.forEach((row, idx) => {
    if (!row || typeof row !== "object") return;
    const title = cleanText(row.title ?? row.word ?? row.phrase, 120);
    if (!title) return;
    const tags = Array.isArray(row.tags)
      ? row.tags.filter((t): t is string => typeof t === "string").map((t) => t.trim().slice(0, 24)).filter(Boolean)
      : [platform === "custom" ? "自定义源" : platform];
    items.push({
      title,
      summary: cleanText(row.summary ?? row.desc ?? "", 200),
      url: typeof row.url === "string" ? row.url.trim().slice(0, 300) : "",
      tags,
      heat: parseHeatNumber(row.heat ?? row.score, idx),
      platform,
      publishedAt: typeof row.publishedAt === "string" ? row.publishedAt : undefined,
    });
  });
  return items;
}

function parseFetchedPayload(
  text: string,
  contentType: string,
  platform: MemePlatform,
  kind: MemeSourceKind,
): NormalizedFeedItem[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const looksXml =
    kind === "rss" ||
    contentType.includes("xml") ||
    trimmed.startsWith("<?xml") ||
    trimmed.startsWith("<rss") ||
    trimmed.startsWith("<feed");
  if (looksXml) {
    return parseRssOrAtomFeed(trimmed, platform);
  }
  const parsed = JSON.parse(trimmed) as unknown;
  if (kind === "custom_json") return parseCustomJsonFeed(parsed, platform);
  if (platform === "bilibili") return parseBilibiliFeed(parsed);
  if (platform === "weibo") return parseWeiboFeed(parsed);
  if (platform === "zhihu") {
    const zh = parseZhihuFeed(parsed);
    return zh.length > 0 ? zh : parseCustomJsonFeed(parsed, "zhihu");
  }
  if (platform === "douyin") {
    const dy = parseDouyinFeed(parsed);
    return dy.length > 0 ? dy : parseCustomJsonFeed(parsed, "douyin");
  }
  if (platform === "tieba") {
    const tb = parseTiebaFeed(parsed);
    return tb.length > 0 ? tb : parseCustomJsonFeed(parsed, "tieba");
  }
  return parseCustomJsonFeed(parsed, platform);
}

export interface FetchSourceAttemptResult {
  ok: boolean;
  usedFallback: boolean;
  cached304: boolean;
  statusCode?: number;
  items: NormalizedFeedItem[];
  etag?: string | null;
  lastModified?: string | null;
  error?: string;
}

/**
 * 抓取单个热梗源（含主备自动降级）：
 * 若主端点非 2xx / 超时 / 解析空结果且配置了 fallbackUrl，自动回退抓取 fallbackUrl。
 */
export async function fetchSourceWithFallback(
  source: MemeLiveSourceRecord,
  cookie?: string | null,
): Promise<FetchSourceAttemptResult> {
  const tryUrl = async (url: string, useCacheHeaders: boolean, allowCookie: boolean) => {
    const res = await safeFetchFeed(url, {
      platform: source.platform,
      etag: useCacheHeaders ? source.etag : null,
      lastModified: useCacheHeaders ? source.lastModified : null,
      cookie: allowCookie ? cookie : null,
    });
    if (res.cached304) {
      return { res, items: [] as NormalizedFeedItem[] };
    }
    const items = parseFetchedPayload(res.text, res.contentType, source.platform, source.kind);
    return { res, items };
  };

  let primaryError = "";
  let primaryStatus: number | undefined;
  try {
    const { res, items } = await tryUrl(source.primaryUrl, true, true);
    if (res.cached304) {
      return {
        ok: true,
        usedFallback: false,
        cached304: true,
        statusCode: 304,
        items: [],
        etag: res.etag ?? source.etag ?? null,
        lastModified: res.lastModified ?? source.lastModified ?? null,
      };
    }
    if (items.length > 0) {
      return {
        ok: true,
        usedFallback: false,
        cached304: false,
        statusCode: res.statusCode,
        items,
        etag: res.etag,
        lastModified: res.lastModified,
      };
    }
    primaryError = "主源返回空列表";
    primaryStatus = res.statusCode;
  } catch (err) {
    primaryError = err instanceof Error ? err.message : String(err);
    primaryStatus = (err as { statusCode?: number })?.statusCode;
  }

  // 主源失败且存在 fallbackUrl 时自动降级（主动剥离原平台 Cookie，不发送给第三方镜像/RSSHub）
  if (source.fallbackUrl) {
    try {
      const { res, items } = await tryUrl(source.fallbackUrl, false, false);
      if (items.length > 0) {
        return {
          ok: true,
          usedFallback: true,
          cached304: false,
          statusCode: res.statusCode,
          items,
          etag: res.etag,
          lastModified: res.lastModified,
        };
      }
      return {
        ok: false,
        usedFallback: true,
        cached304: false,
        statusCode: res.statusCode,
        items: [],
        error: `主源失败(${primaryError})；备用源返回空列表`,
      };
    } catch (fbErr) {
      const fbMsg = fbErr instanceof Error ? fbErr.message : String(fbErr);
      return {
        ok: false,
        usedFallback: true,
        cached304: false,
        statusCode: (fbErr as { statusCode?: number })?.statusCode ?? primaryStatus,
        items: [],
        error: `主源失败(${primaryError})；备用源失败(${fbMsg})`,
      };
    }
  }

  return {
    ok: false,
    usedFallback: false,
    cached304: false,
    statusCode: primaryStatus,
    items: [],
    error: primaryError,
  };
}

/**
 * 展开历史归档 URL 模板中的 `{date}` / `{year}` / `{month}` 占位符，并严格校格式防注入。
 */
export function resolveHistoryArchiveUrl(
  templateUrl: string,
  params: { date?: string; yearMonth?: string },
): { url: string; era: string; targetDate: string } {
  const raw = String(templateUrl ?? "").trim();
  if (!raw) {
    throw new FeedSecurityError("INVALID_ARCHIVE_URL", "未配置历史归档源地址", 400);
  }
  const dateInput = typeof params.date === "string" ? params.date.trim() : "";
  const ymInput = typeof params.yearMonth === "string" ? params.yearMonth.trim() : "";

  let year = "";
  let month = "";
  let targetDate = "";

  if (dateInput) {
    const m = dateInput.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) {
      throw new FeedSecurityError("INVALID_ARCHIVE_DATE", "日期格式须为 YYYY-MM-DD", 400);
    }
    const mm = Number.parseInt(m[2], 10);
    const dd = Number.parseInt(m[3], 10);
    if (mm < 1 || mm > 12 || dd < 1 || dd > 31) {
      throw new FeedSecurityError("INVALID_ARCHIVE_DATE", "日期月份或天数超出合法范围", 400);
    }
    [, year, month] = m;
    targetDate = dateInput;
  } else if (ymInput) {
    const m = ymInput.match(/^(\d{4})-(\d{2})$/);
    if (!m) {
      throw new FeedSecurityError("INVALID_ARCHIVE_DATE", "月份格式须为 YYYY-MM", 400);
    }
    const mm = Number.parseInt(m[2], 10);
    if (mm < 1 || mm > 12) {
      throw new FeedSecurityError("INVALID_ARCHIVE_DATE", "月份超出 01–12 合法范围", 400);
    }
    [, year, month] = m;
    targetDate = `${year}-${month}-01`;
  } else {
    const now = new Date();
    year = String(now.getUTCFullYear());
    month = String(now.getUTCMonth() + 1).padStart(2, "0");
    const day = String(now.getUTCDate()).padStart(2, "0");
    targetDate = `${year}-${month}-${day}`;
  }

  const expanded = raw
    .replaceAll("{date}", targetDate)
    .replaceAll("{year}", year)
    .replaceAll("{month}", month);

  return {
    url: expanded,
    era: `${year}-${month}`,
    targetDate,
  };
}

/**
 * 校验历史归档模板 URL 的安全性（以合法样例日期展开后复用 assertSafeFeedUrl）。
 */
export async function assertSafeHistoryArchiveUrl(templateUrl: string): Promise<URL> {
  const { url } = resolveHistoryArchiveUrl(templateUrl, { date: "2026-01-01" });
  return assertSafeFeedUrl(url);
}

/**
 * 按指定日期/月份拉取历史归档源（严格复用 safeFetchFeed SSRF 防护，且不附带任何平台 Cookie）。
 */
export async function fetchHistoryArchiveSource(
  source: MemeLiveSourceRecord,
  params: { date?: string; yearMonth?: string },
): Promise<FetchSourceAttemptResult & { era: string; targetDate: string; resolvedUrl: string }> {
  if (!source.historyArchiveUrl?.trim()) {
    throw new FeedSecurityError("NO_HISTORY_ARCHIVE_URL", `热梗源「${source.name}」未配置历史归档地址`, 400);
  }
  const { url, era, targetDate } = resolveHistoryArchiveUrl(source.historyArchiveUrl, params);
  const res = await safeFetchFeed(url, {
    platform: source.platform,
    etag: null,
    lastModified: null,
    cookie: null,
  });
  const items = parseFetchedPayload(res.text, res.contentType, source.platform, source.kind);
  return {
    ok: items.length > 0,
    usedFallback: false,
    cached304: false,
    statusCode: res.statusCode,
    items,
    era,
    targetDate,
    resolvedUrl: url,
    ...(items.length === 0 ? { error: "历史归档源返回空列表" } : {}),
  };
}
