import { NextResponse } from "next/server"
import fs from "node:fs"
import path from "node:path"
import { readBody } from "@/app/api/_lib/http"
import { assertSafeFeedUrl } from "@/lib/memes/adapters"
import * as repo from "@/lib/repo"
import { clearSource, dictDir, mergeSource } from "@/lib/memes/dict-store"
import { fetchGeng8Page, Geng8Error, GENG8_ALLOWED_HOST } from "@/lib/memes/geng8"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/**
 * 词典源拉取（全部由作者手动触发，严禁定时/后台静默抓取）。
 *
 * - chime：从 yuboxie/chime 同步最新 JSON（MIT），全量保留并带敏感标记
 * - geng8：按选定分类与页数上限拉取（严禁无上限爬全站），解析合格后才合并写入本地缓存
 * - custom：自定义 JSON 词典仓库（http(s) + SSRF 校验，支持数组或 { items: [...] }）
 *
 * 拉取结果只写 userData/meme-dicts/*.json，绝不写入 SQLite memes 表。
 */
const CHIME_URL = "https://raw.githubusercontent.com/yuboxie/chime/main/data/chime_full.json"

interface PullResult {
  ok: boolean;
  sourceId: string;
  url: string | null;
  httpStatus: number;
  elapsedMs: number;
  parsedCount: number;
  added: number;
  updated: number;
  total: number;
  sample: Array<{ phrase: string; meaning: string }>;
  error: string | null;
}

function fail(sourceId: string, message: string, extra: Partial<PullResult> = {}): NextResponse {
  return NextResponse.json(
    {
      ok: false,
      sourceId,
      url: extra.url ?? null,
      httpStatus: extra.httpStatus ?? 0,
      elapsedMs: extra.elapsedMs ?? 0,
      parsedCount: 0,
      added: 0,
      updated: 0,
      total: 0,
      sample: [],
      error: message,
    },
    { status: 200 },
  );
}

async function pullChime(overwrite: boolean): Promise<NextResponse> {
  const startedAt = Date.now();
  try {
    await assertSafeFeedUrl(CHIME_URL);
    const res = await fetch(CHIME_URL, { redirect: "error" });
    const httpStatus = res.status;
    if (!res.ok) return fail("chime", `CHIME 仓库返回 HTTP ${httpStatus}，请稍后重试。`, { url: CHIME_URL, httpStatus, elapsedMs: Date.now() - startedAt });
    const raw = (await res.json()) as Array<Record<string, unknown>>;
    if (!Array.isArray(raw)) return fail("chime", "CHIME 数据格式异常：顶层不是数组。", { url: CHIME_URL, httpStatus, elapsedMs: Date.now() - startedAt });
    const items = raw
      .map((item) => ({
        phrase: String(item.meme ?? "").trim(),
        meaning: String(item.meaning ?? "").trim(),
        origin: String(item.origin ?? "").trim(),
        examples: (Array.isArray(item.examples) ? item.examples : []).slice(0, 2).map((e) => String(e)),
        category: String(item.type_cn ?? "").trim() || "现象",
        ...(item.profanity === true ? { profanity: true } : {}),
        ...(item.offense === true ? { offense: true } : {}),
      }))
      .filter((item) => item.phrase && item.meaning);
    if (!items.length) return fail("chime", "CHIME 解析出 0 条有效词条，已熔断，未覆盖本地缓存。", { url: CHIME_URL, httpStatus, elapsedMs: Date.now() - startedAt });
    const merged = mergeSource("chime", "CHIME热梗词典", items, { overwrite, meta: { license: "MIT", repo: "yuboxie/chime" } });
    return NextResponse.json({
      ok: true,
      sourceId: "chime",
      url: CHIME_URL,
      httpStatus,
      elapsedMs: Date.now() - startedAt,
      parsedCount: items.length,
      added: merged.added,
      updated: merged.updated,
      total: merged.total,
      sample: items.slice(0, 3).map((item) => ({ phrase: item.phrase, meaning: item.meaning.slice(0, 60) })),
      error: null,
    } satisfies PullResult);
  } catch (error) {
    return fail("chime", error instanceof Error ? error.message : "拉取 CHIME 失败。", { url: CHIME_URL, elapsedMs: Date.now() - startedAt });
  }
}

async function pullGeng8(body: Record<string, unknown>): Promise<NextResponse> {
  const startedAt = Date.now();
  const categories = Array.isArray(body.categories) ? body.categories.filter((c): c is string => typeof c === "string") : ["internet"];
  const maxPages = Math.min(10, Math.max(1, Number(body.maxPages ?? 3) || 3));
  const overwrite = body.overwrite === true;
  const dict = (repo.getSettings().memes as unknown as { dict?: { geng8Enabled?: boolean; geng8TimeoutMs?: number; geng8CacheTtlMinutes?: number } }).dict ?? {};
  if (dict.geng8Enabled === false) return fail("geng8", "梗吧词典在线源已在设置中关闭。");

  const collected: Array<{ phrase: string; meaning: string; tags: string[]; year: string; category: string; sourceUrl: string }> = [];
  let lastUrl: string | null = null;
  let httpStatus = 0;
  try {
    for (const category of categories) {
      for (let page = 1; page <= maxPages; page += 1) {
        const result = await fetchGeng8Page({
          category,
          page,
          timeoutMs: dict.geng8TimeoutMs,
          cacheTtlMinutes: dict.geng8CacheTtlMinutes,
          bypassCache: true,
        });
        lastUrl = result.url;
        httpStatus = result.httpStatus;
        for (const item of result.items) {
          collected.push({
            phrase: item.phrase,
            meaning: item.summary,
            tags: item.tags,
            year: item.year,
            category: item.category,
            sourceUrl: item.sourceUrl,
          });
        }
        if (!result.items.length) break; // 该分类后续页为空则停止
      }
    }
    if (!collected.length) {
      return fail("geng8", `解析出 0 条有效词条，已熔断，未覆盖本地缓存（可能站点结构变化或该分类为空）。`, { url: lastUrl, httpStatus, elapsedMs: Date.now() - startedAt });
    }
    const merged = mergeSource("geng8", "梗吧词典", collected, { overwrite, meta: { host: GENG8_ALLOWED_HOST, categories, maxPages } });
    return NextResponse.json({
      ok: true,
      sourceId: "geng8",
      url: lastUrl,
      httpStatus,
      elapsedMs: Date.now() - startedAt,
      parsedCount: collected.length,
      added: merged.added,
      updated: merged.updated,
      total: merged.total,
      sample: collected.slice(0, 3).map((item) => ({ phrase: item.phrase, meaning: item.meaning.slice(0, 60) })),
      error: null,
    } satisfies PullResult);
  } catch (error) {
    const message = error instanceof Geng8Error ? error.message : error instanceof Error ? error.message : "拉取梗吧词典失败。";
    return fail("geng8", message, { url: lastUrl, httpStatus, elapsedMs: Date.now() - startedAt });
  }
}

async function pullCustom(body: Record<string, unknown>): Promise<NextResponse> {
  const startedAt = Date.now();
  const url = typeof body.url === "string" ? body.url.trim() : "";
  const sourceId = typeof body.sourceId === "string" && body.sourceId.trim() ? body.sourceId.trim() : `custom_${Date.now()}`;
  const sourceName = typeof body.name === "string" && body.name.trim() ? body.name.trim() : sourceId;
  if (!/^https?:\/\//i.test(url)) return fail(sourceId, "自定义词典源必须是 http(s) 地址。", { url });
  try {
    await assertSafeFeedUrl(url);
  } catch {
    return fail(sourceId, `目标地址未通过 SSRF 安全校验：${url}`, { url });
  }
  try {
    const res = await fetch(url, { redirect: "error" });
    const httpStatus = res.status;
    if (!res.ok) return fail(sourceId, `自定义词典源返回 HTTP ${httpStatus}。`, { url, httpStatus, elapsedMs: Date.now() - startedAt });
    const payload = (await res.json()) as unknown;
    const rawItems = Array.isArray(payload)
      ? payload
      : payload && typeof payload === "object" && Array.isArray((payload as { items?: unknown[] }).items)
        ? (payload as { items: unknown[] }).items
        : null;
    if (!rawItems) return fail(sourceId, "JSON 格式不支持：需要数组或 { items: [...] }。", { url, httpStatus, elapsedMs: Date.now() - startedAt });
    const items = rawItems
      .map((raw) => {
        const item = (raw ?? {}) as Record<string, unknown>;
        return {
          phrase: String(item.phrase ?? item.meme ?? item.word ?? "").trim(),
          meaning: String(item.meaning ?? item.summary ?? item.desc ?? "").trim(),
          category: item.category ? String(item.category) : undefined,
          tags: Array.isArray(item.tags) ? item.tags.map((t) => String(t)) : undefined,
        };
      })
      .filter((item) => item.phrase && item.meaning);
    if (!items.length) return fail(sourceId, "解析出 0 条有效词条（需同时具备 phrase 与 meaning），已熔断。", { url, httpStatus, elapsedMs: Date.now() - startedAt });
    const merged = mergeSource(sourceId, sourceName, items, { overwrite: body.overwrite === true });
    return NextResponse.json({
      ok: true,
      sourceId,
      url,
      httpStatus,
      elapsedMs: Date.now() - startedAt,
      parsedCount: items.length,
      added: merged.added,
      updated: merged.updated,
      total: merged.total,
      sample: items.slice(0, 3).map((item) => ({ phrase: item.phrase, meaning: item.meaning.slice(0, 60) })),
      error: null,
    } satisfies PullResult);
  } catch (error) {
    return fail(sourceId, error instanceof Error ? error.message : "拉取自定义词典源失败。", { url, elapsedMs: Date.now() - startedAt });
  }
}

export async function POST(request: Request) {
  if (!repo.getSettings().memes.enabled) {
    return NextResponse.json({ error: { code: "MEMES_DISABLED", message: "梗库模块未启用，无法拉取词典源。" } }, { status: 400 });
  }
  const body = await readBody(request);
  const sourceId = typeof body.sourceId === "string" ? body.sourceId : "";

  // 清空某源缓存
  if (body.action === "clear") {
    const cleared = clearSource(sourceId);
    return NextResponse.json({ ok: true, sourceId, cleared });
  }
  if (sourceId === "chime") return pullChime(body.overwrite === true);
  if (sourceId === "geng8") return pullGeng8(body);
  if (sourceId === "custom" || typeof body.url === "string") return pullCustom(body);
  return NextResponse.json({ error: { code: "UNKNOWN_SOURCE", message: "未知的词典源。" } }, { status: 400 });
}

/** 内置 CHIME 索引首次使用时自动落盘到本地缓存目录（只写缓存，不写 memes 表）。 */
export function ensureBuiltinChime(): void {
  const existing = path.join(dictDir(), "chime.json");
  if (fs.existsSync(existing)) return;
  try {
    const builtin = path.join(process.cwd(), "src/yanfield/lib/memes/data/chime-clean.json");
    if (!fs.existsSync(builtin)) return;
    const parsed = JSON.parse(fs.readFileSync(builtin, "utf8")) as { items?: Array<Record<string, unknown>> };
    const items = (parsed.items ?? []).map((item) => ({
      phrase: String(item.phrase ?? ""),
      meaning: String(item.meaning ?? ""),
      origin: item.origin ? String(item.origin) : undefined,
      examples: Array.isArray(item.examples) ? item.examples.map((e) => String(e)) : undefined,
      category: item.category ? String(item.category) : undefined,
      ...(item.profanity === true ? { profanity: true } : {}),
      ...(item.offense === true ? { offense: true } : {}),
    }));
    mergeSource("chime", "CHIME热梗词典", items, { overwrite: true, meta: { builtin: true, license: "MIT" } });
  } catch {
    /* 内置库落盘失败不阻塞主流程 */
  }
}

