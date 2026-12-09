import { NextResponse } from "next/server"
import { queryParam } from "@/app/api/_lib/http"
import * as repo from "@/lib/repo"
import { fetchGeng8Page, Geng8Error, GENG8_CATEGORIES, GENG8_SOURCE_LABEL, resetGeng8Cache } from "@/lib/memes/geng8"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/**
 * 梗吧词典（geng8.com）按需挑梗源的只读代理 + 调试。
 *
 * 红线：仅在用户主动浏览/翻页或点击「测试连接」时请求单页；域名白名单仅 www.geng8.com；
 * 严禁定时拉取、严禁爬全站、绝不自动写库。
 * 配置来自 settings.memes.dict（geng8Enabled / geng8TimeoutMs / geng8CacheTtlMinutes）。
 */
interface MemeDictSettings {
  geng8Enabled?: boolean;
  geng8TimeoutMs?: number;
  geng8CacheTtlMinutes?: number;
}

function readDictSettings(): Required<MemeDictSettings> {
  const dict = (repo.getSettings().memes as unknown as { dict?: MemeDictSettings }).dict ?? {};
  const clamp = (value: unknown, min: number, max: number, fallback: number) => {
    const num = Number(value);
    if (!Number.isFinite(num)) return fallback;
    return Math.min(max, Math.max(min, Math.round(num)));
  };
  return {
    geng8Enabled: dict.geng8Enabled !== false,
    geng8TimeoutMs: clamp(dict.geng8TimeoutMs, 3_000, 30_000, 10_000),
    geng8CacheTtlMinutes: clamp(dict.geng8CacheTtlMinutes, 0, 120, 10),
  };
}

export async function GET(request: Request) {
  const startedAt = Date.now();
  if (!repo.getSettings().memes.enabled) {
    return NextResponse.json({ error: { code: "MEMES_DISABLED", message: "梗库模块未启用，无法访问在线词典。" } }, { status: 400 });
  }
  const config = readDictSettings();
  if (!config.geng8Enabled) {
    return NextResponse.json({ error: { code: "GENG8_DISABLED", message: "梗吧词典在线源已在设置中关闭。" } }, { status: 400 });
  }
  // 清空内存缓存（调试用）
  if (queryParam(request, "clearCache") === "1") {
    const cleared = resetGeng8Cache();
    return NextResponse.json({ cleared, ok: true });
  }

  const category = queryParam(request, "category") ?? "internet";
  const sort = queryParam(request, "sort") ?? "hot";
  const year = queryParam(request, "year") ?? null;
  const pageRaw = queryParam(request, "page");
  const page = pageRaw ? Number(pageRaw) : 1;
  const bypassCache = queryParam(request, "bypassCache") === "1";

  try {
    const result = await fetchGeng8Page({
      category,
      sort,
      year,
      page: Number.isFinite(page) ? page : 1,
      timeoutMs: config.geng8TimeoutMs,
      cacheTtlMinutes: config.geng8CacheTtlMinutes,
      bypassCache,
    });
    return NextResponse.json({
      source: GENG8_SOURCE_LABEL,
      categories: GENG8_CATEGORIES,
      url: result.url,
      httpStatus: result.httpStatus,
      elapsedMs: result.elapsedMs,
      cacheHit: result.cached,
      parsedCount: result.parsedCount,
      sample: result.items.slice(0, 3),
      error: null,
      items: result.items,
    });
  } catch (error) {
    const message = error instanceof Geng8Error ? error.message : error instanceof Error ? error.message : "读取梗吧词典失败，请稍后重试。";
    const status = error instanceof Geng8Error ? error.status : 502;
    return NextResponse.json(
      {
        error: { code: "GENG8_FAILED", message },
        url: null,
        httpStatus: 0,
        elapsedMs: Date.now() - startedAt,
        cacheHit: false,
        parsedCount: 0,
        sample: [],
      },
      { status },
    );
  }
}
