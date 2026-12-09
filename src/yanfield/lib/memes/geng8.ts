/**
 * 梗吧词典（geng8.com）按需挑梗源。
 *
 * 红线：
 * - 只在用户主动浏览/翻页时请求**单页**，绝不爬全站、绝不自动批量写库、绝不恢复定时心跳；
 * - SSRF 域名白名单：仅允许 www.geng8.com；
 * - 10 分钟内存缓存 + 请求超时保护；网络失败返回清晰中文错误，不崩溃。
 *
 * 解析为纯函数（parseGeng8List），可离线单测，不依赖外网。
 */
import { assertSafeFeedUrl } from "@/lib/memes/adapters"

export const GENG8_ALLOWED_HOST = "www.geng8.com"
export const GENG8_BASE = "https://www.geng8.com/category/internet/"
export const GENG8_SOURCE_LABEL = "梗吧词典"
/** 10 分钟内存缓存，避免用户反复翻页时重复打外网。 */
const CACHE_TTL_MS = 10 * 60_000
const REQUEST_TIMEOUT_MS = 10_000

export const GENG8_CATEGORIES = ["internet", "work", "emotion", "daily", "game"] as const
export type Geng8Category = (typeof GENG8_CATEGORIES)[number]

export interface Geng8Item {
  phrase: string;
  summary: string;
  tags: string[];
  year: string;
  category: string;
  sourceUrl: string;
}

export class Geng8Error extends Error {
  status: number;
  constructor(message: string, status = 502) {
    super(message);
    this.name = "Geng8Error";
    this.status = status;
  }
}

function decodeEntities(raw: string): string {
  return raw
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function stripTags(html: string): string {
  return decodeEntities(html.replace(/<[^>]+>/g, " "));
}

/** 构造单页 URL；category 白名单校验，非法值回落 internet。 */
export function buildGeng8Url(input: { category?: string | null; sort?: string | null; year?: string | null; page?: number | null }): string {
  const category = (GENG8_CATEGORIES as readonly string[]).includes(input.category ?? "")
    ? (input.category as string)
    : "internet";
  const url = new URL(`https://${GENG8_ALLOWED_HOST}/category/${category}/`);
  if (input.sort === "latest") url.searchParams.set("sort", "latest");
  if (input.year && /^\d{4}$/.test(input.year)) url.searchParams.set("year", input.year);
  const page = Number(input.page ?? 1);
  if (Number.isFinite(page) && page > 1) url.searchParams.set("page", String(Math.min(50, Math.floor(page))));
  return url.toString();
}

/**
 * 解析单页词条列表（纯函数、容错）。
 * 站点结构若与预期不符，返回空数组而不是抛错，由调用方给出「未解析到词条」的中文提示。
 */
export function parseGeng8List(html: string, category: string): Geng8Item[] {
  const items: Geng8Item[] = [];
  if (!html || typeof html !== "string") return items;

  // 优先按常见列表容器切块；结构不符时回落到全页 <a> 扫描
  const blocks =
    html.match(/<li[\s\S]*?<\/li>/gi) ??
    html.match(/<article[\s\S]*?<\/article>/gi) ??
    html.match(/<div[^>]+class="[^"]*(?:item|card|entry)[^"]*"[\s\S]*?<\/div>/gi) ??
    [];

  for (const block of blocks) {
    const titleMatch = block.match(/<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/i) ?? block.match(/<a[^>]*>([\s\S]*?)<\/a>/i);
    const phrase = titleMatch ? stripTags(titleMatch[1]) : "";
    if (!phrase || phrase.length > 60) continue;

    const summaryMatch = block.match(/<p[^>]*>([\s\S]*?)<\/p>/i) ?? block.match(/<span[^>]+class="[^"]*(?:desc|summary|excerpt)[^"]*"[^>]*>([\s\S]*?)<\/span>/i);
    const summary = summaryMatch ? stripTags(summaryMatch[1]).slice(0, 200) : "";

    const yearMatch = block.match(/(19|20)\d{2}/);
    const tagMatches = [...block.matchAll(/<a[^>]+class="[^"]*tag[^"]*"[^>]*>([\s\S]*?)<\/a>/gi)];
    const tags = [...new Set(tagMatches.map((m) => stripTags(m[1])).filter(Boolean))].slice(0, 6);

    const hrefMatch = block.match(/<a[^>]+href="([^"]+)"/i);
    const sourceUrl = hrefMatch ? new URL(hrefMatch[1], `https://${GENG8_ALLOWED_HOST}/`).toString() : `https://${GENG8_ALLOWED_HOST}/`;

    items.push({ phrase, summary, tags, year: yearMatch ? yearMatch[0] : "", category, sourceUrl });
  }

  // 去重（同一词条可能在多个块中出现）
  const seen = new Set<string>();
  return items.filter((item) => {
    if (seen.has(item.phrase)) return false;
    seen.add(item.phrase);
    return true;
  });
}

const cache = new Map<string, { at: number; items: Geng8Item[] }>();

/** 仅在用户主动浏览时调用：单页请求 + 白名单 + 超时 + 缓存。 */
export async function fetchGeng8Page(input: {
  category?: string | null;
  sort?: string | null;
  year?: string | null;
  page?: number | null;
}): Promise<{ items: Geng8Item[]; url: string; cached: boolean }> {
  const url = buildGeng8Url(input);
  const parsed = new URL(url);
  if (parsed.hostname !== GENG8_ALLOWED_HOST) {
    throw new Geng8Error(`仅允许访问 ${GENG8_ALLOWED_HOST}，已拒绝 ${parsed.hostname}`, 400);
  }
  try {
    await assertSafeFeedUrl(url);
  } catch {
    throw new Geng8Error(`目标地址未通过安全校验：${url}`, 400);
  }

  const cached = cache.get(url);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
    return { items: cached.items, url, cached: true };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let html = "";
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      redirect: "error",
      headers: { Accept: "text/html,application/xhtml+xml" },
    });
    if (!res.ok) throw new Geng8Error(`梗吧词典返回 ${res.status}，请稍后重试或换用其它分类。`, 502);
    html = await res.text();
  } catch (error) {
    if (error instanceof Geng8Error) throw error;
    const aborted = error instanceof Error && error.name === "AbortError";
    throw new Geng8Error(
      aborted ? "请求梗吧词典超时（10 秒），请稍后重试。" : "无法连接梗吧词典，请检查网络后重试。",
      504,
    );
  } finally {
    clearTimeout(timer);
  }

  const items = parseGeng8List(html, parsed.pathname.replace(/\/category\/([^/]+)\/?/, "$1") || "internet");
  cache.set(url, { at: Date.now(), items });
  return { items, url, cached: false };
}

/** 仅供测试：清空内存缓存。 */
export function resetGeng8Cache(): void {
  cache.clear();
}
