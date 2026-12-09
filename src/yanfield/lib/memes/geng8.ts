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

// 真实可达的 geng8.com 分类 slug（已实测 HTTP 200）；daily 为 404，正确 slug 是 life
export const GENG8_CATEGORIES = ["internet", "emotion", "work", "life", "game", "food", "fashion", "study"] as const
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

const NAV_BLOCKLIST = /^(分类|分类导航|专题|专题合集|热词榜|年度盘点|贡献词条|关于|全部词条|更多|首页|登录|注册)$/;
const INTERNAL_LINK = /^\/(category|about|contribute|topics|tag|search|login|register)(\/|$)/i;

/**
 * 解析单页词条列表（纯函数、严格结构）。
 *
 * 真实 DOM：<a class="word-list-item" href="/word/xxx.html"> 内含
 * .wli-title（h3 词条名）/ .wli-cat（分类）/ .wli-desc（p 释义摘要）/ .wli-tag（标签）/ .wli-year（年份）。
 *
 * 严禁泛匹配全页 <a>：只认 word-list-item 容器，并排除 header/nav/footer、侧栏分类导航与站内功能页链接。
 * 字段质量守卫：必须同时具备有效词条名（非导航固定词）与非空释义摘要，否则丢弃。
 * 年份只从 .wli-year 或摘要中的「20xx 年」提取，严禁把无关四位数字当成年份。
 */
export function parseGeng8List(html: string, category: string): Geng8Item[] {
  const items: Geng8Item[] = [];
  if (!html || typeof html !== "string") return items;

  // 先剔除 header / nav / footer / 侧栏分类导航，避免导航文字混入
  const body = html
    .replace(/<header[\s\S]*?<\/header>/gi, "")
    .replace(/<nav[\s\S]*?<\/nav>/gi, "")
    .replace(/<footer[\s\S]*?<\/footer>/gi, "")
    .replace(/<div[^>]+class="[^"]*cat-list[^"]*"[\s\S]*?<\/div>/gi, "")
    .replace(/<div[^>]+class="[^"]*sidebar[^"]*"[\s\S]*?<\/div>/gi, "");

  // 只认真实词条卡片容器
  const blocks = [...body.matchAll(/<a[^>]+class="[^"]*word-list-item[^"]*"[\s\S]*?<\/a>/gi)].map((m) => m[0]);
  for (const block of blocks) {
    const hrefMatch = block.match(/href="([^"]+)"/i);
    const href = hrefMatch ? hrefMatch[1] : "";
    if (!href || INTERNAL_LINK.test(href)) continue;

    const titleMatch = block.match(/<h3[^>]+class="[^"]*wli-title[^"]*"[^>]*>([\s\S]*?)<\/h3>/i);
    const phrase = titleMatch ? stripTags(titleMatch[1]) : "";
    if (!phrase || phrase.length > 60 || NAV_BLOCKLIST.test(phrase)) continue;

    const descMatch = block.match(/<p[^>]+class="[^"]*wli-desc[^"]*"[^>]*>([\s\S]*?)<\/p>/i);
    const summary = descMatch ? stripTags(descMatch[1]).slice(0, 300) : "";
    if (!summary) continue; // 字段质量守卫：无摘要一律丢弃

    const catMatch = block.match(/<span[^>]+class="[^"]*wli-cat[^"]*"[^>]*>([\s\S]*?)<\/span>/i);
    const catLabel = catMatch ? stripTags(catMatch[1]) : "";

    const tagMatches = [...block.matchAll(/<span[^>]+class="[^"]*wli-tag[^"]*"[^>]*>([\s\S]*?)<\/span>/gi)];
    const tags = [...new Set(tagMatches.map((m) => stripTags(m[1])).filter(Boolean))].slice(0, 8);

    // 年份：优先 .wli-year，其次摘要中的「20xx 年」，绝不取无关四位数字
    const yearMatch = block.match(/<span[^>]+class="[^"]*wli-year[^"]*"[^>]*>([\s\S]*?)<\/span>/i);
    const yearText = yearMatch ? stripTags(yearMatch[1]) : "";
    const year = /20\d{2}/.test(yearText) ? (yearText.match(/20\d{2}/) as RegExpMatchArray)[0] : (summary.match(/20\d{2}\s*年/) ? (summary.match(/20\d{2}/) as RegExpMatchArray)[0] : "");

    const sourceUrl = href.startsWith("http") ? href : `https://${GENG8_ALLOWED_HOST}${href.startsWith("/") ? "" : "/"}${href}`;
    items.push({ phrase, summary, tags, year, category: catLabel || category, sourceUrl });
  }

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
  timeoutMs?: number;
  cacheTtlMinutes?: number;
  bypassCache?: boolean;
}): Promise<{ items: Geng8Item[]; url: string; cached: boolean; httpStatus: number; elapsedMs: number; parsedCount: number }> {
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

  const startedAt = Date.now();
  const ttlMs = Math.max(0, (input.cacheTtlMinutes ?? 10)) * 60_000;
  const cached = cache.get(url);
  if (!input.bypassCache && cached && ttlMs > 0 && Date.now() - cached.at < ttlMs) {
    return { items: cached.items, url, cached: true, httpStatus: 200, elapsedMs: Date.now() - startedAt, parsedCount: cached.items.length };
  }

  const controller = new AbortController();
  const timeoutMs = Math.min(30_000, Math.max(3_000, input.timeoutMs ?? REQUEST_TIMEOUT_MS));
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let html = "";
  let httpStatus = 0;
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      redirect: "error",
      headers: { Accept: "text/html,application/xhtml+xml" },
    });
    const httpStatus = res.status;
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
  if (ttlMs > 0) cache.set(url, { at: Date.now(), items });
  return { items, url, cached: false, httpStatus, elapsedMs: Date.now() - startedAt, parsedCount: items.length };
}

/** 仅供测试：清空内存缓存。 */
export function resetGeng8Cache(): number {
  const size = cache.size;
  cache.clear();
  return size;
}
