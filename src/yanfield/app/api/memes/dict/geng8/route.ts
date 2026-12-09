import { NextResponse } from "next/server"
import { queryParam } from "@/app/api/_lib/http"
import { fetchGeng8Page, Geng8Error, GENG8_CATEGORIES, GENG8_SOURCE_LABEL } from "@/lib/memes/geng8"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/**
 * 梗吧词典（geng8.com）按需挑梗源的只读代理。
 *
 * 红线：仅在用户主动浏览/翻页时请求单页（10 分钟内存缓存 + 8 秒超时 + 域名白名单），
 * 绝不爬全站、绝不自动批量写库、绝不恢复定时心跳。
 * 返回解析后的单页词条：phrase / summary / tags / year / category / sourceUrl。
 */
export async function GET(request: Request) {
  try {
    const category = queryParam(request, "category") ?? "internet";
    const sort = queryParam(request, "sort") ?? "hot";
    const year = queryParam(request, "year") ?? null;
    const pageRaw = queryParam(request, "page");
    const page = pageRaw ? Number(pageRaw) : 1;

    const result = await fetchGeng8Page({ category, sort, year, page: Number.isFinite(page) ? page : 1 });
    return NextResponse.json({
      source: GENG8_SOURCE_LABEL,
      categories: GENG8_CATEGORIES,
      url: result.url,
      cached: result.cached,
      items: result.items,
    });
  } catch (error) {
    if (error instanceof Geng8Error) {
      return NextResponse.json({ error: { code: "GENG8_FAILED", message: error.message } }, { status: error.status });
    }
    return NextResponse.json(
      { error: { code: "GENG8_ERROR", message: error instanceof Error ? error.message : "读取梗吧词典失败，请稍后重试。" } },
      { status: 502 },
    );
  }
}
