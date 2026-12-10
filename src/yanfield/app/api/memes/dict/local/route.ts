import { NextResponse } from "next/server"
import { queryParam } from "@/app/api/_lib/http"
import * as repo from "@/lib/repo"
import { listMemes } from "@/lib/memes/repo"
import { isAlreadyImported, searchLocal } from "@/lib/memes/dict-store"
import { isMemeInBook } from "@/lib/memes/book-bridge"
import { ensureBuiltinChime } from "@/app/api/memes/dict/pull/route"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/**
 * 全本地统一词典检索（毫秒级，零外网）。
 *
 * 数据来自 userData/meme-dicts/*.json 本地缓存（内置 CHIME 库 + 各外部源拉取缓存），
 * 绝不自动写入 memes 表。alreadyImported 按去首尾空白后的精确词条名匹配本地未删 memes；
 * 传入 novelId 时同步返回 inBook，用于「拉入本书 / 已在本书」去重展示。
 */
export async function GET(request: Request) {
  if (!repo.getSettings().memes.enabled) {
    return NextResponse.json({ error: { code: "MEMES_DISABLED", message: "梗库模块未启用，无法检索本地词典。" } }, { status: 400 });
  }
  const startedAt = Date.now();
  try {
    ensureBuiltinChime();
    const novelId = queryParam(request, "novelId")?.trim() || null;
    const result = searchLocal({
      q: queryParam(request, "q") ?? undefined,
      sourceId: queryParam(request, "sourceId") ?? undefined,
      category: queryParam(request, "category") ?? undefined,
      hideSensitive: queryParam(request, "hideSensitive") === "1",
      page: Number(queryParam(request, "page") ?? 1) || 1,
      pageSize: Number(queryParam(request, "pageSize") ?? 20) || 20,
    });
    const allMemes = listMemes(novelId ? { novelId } : {});
    const globalMemes = allMemes.filter((meme) => meme.novelId == null);
    const bookMemes = novelId ? allMemes.filter((meme) => meme.novelId === novelId) : [];
    const imported = isAlreadyImported(
      result.items.map((item) => item.phrase),
      globalMemes.map((meme) => meme.phrase),
    );
    return NextResponse.json({
      total: result.total,
      bySource: result.bySource,
      sources: result.sources,
      elapsedMs: Date.now() - startedAt,
      items: result.items.map((item) => ({
        ...item,
        alreadyImported: imported.has(item.phrase),
        inBook: novelId ? isMemeInBook({ phrase: item.phrase, sourceEntryId: item.id }, bookMemes, novelId) : false,
      })),
    });
  } catch (error) {
    return NextResponse.json(
      { error: { code: "LOCAL_DICT_ERROR", message: error instanceof Error ? error.message : "本地词典检索失败。" } },
      { status: 500 },
    );
  }
}
