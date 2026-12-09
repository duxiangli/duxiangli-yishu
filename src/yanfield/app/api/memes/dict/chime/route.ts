import { NextResponse } from "next/server"
import fs from "node:fs"
import path from "node:path"
import { queryParam } from "@/app/api/_lib/http"
import * as repo from "@/lib/repo"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/**
 * CHIME 开源离线热梗词典（只读检索，零外网依赖）。
 *
 * 数据源：yuboxie/chime, MIT License（见 THIRD_PARTY_NOTICES.md）
 * 离线索引：src/yanfield/lib/memes/data/chime-clean.json（全量 1,458 条，敏感条目仅带轻量标记）
 * - hideSensitive=1 时过滤 profanity/offense 条目（1,458 → 1,282），默认不过滤
 * - 返回 totalAll / sensitiveCount / total / elapsedMs 供设置页调试展示
 */
interface ChimeItem {
  phrase: string;
  meaning: string;
  origin: string;
  examples: string[];
  category: string;
  profanity?: boolean;
  offense?: boolean;
}

let cache: { items: ChimeItem[]; categories: string[] } | null = null;

function loadIndex(): { items: ChimeItem[]; categories: string[] } {
  if (cache) return cache;
  const file = path.join(process.cwd(), "src/yanfield/lib/memes/data/chime-clean.json");
  const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as { items?: ChimeItem[]; categories?: string[] };
  cache = {
    items: Array.isArray(parsed.items) ? parsed.items : [],
    categories: Array.isArray(parsed.categories) ? parsed.categories : [],
  };
  return cache;
}

export async function GET(request: Request) {
  if (!repo.getSettings().memes.enabled) {
    return NextResponse.json({ error: { code: "MEMES_DISABLED", message: "梗库模块未启用，无法检索离线词典。" } }, { status: 400 });
  }
  const startedAt = Date.now();
  try {
    const { items, categories } = loadIndex();
    const q = (queryParam(request, "q") ?? "").trim().toLowerCase();
    const category = queryParam(request, "category") ?? "";
    const hideSensitive = queryParam(request, "hideSensitive") === "1";
    const page = Math.max(1, Number(queryParam(request, "page") ?? 1) || 1);
    const pageSize = Math.min(50, Math.max(1, Number(queryParam(request, "pageSize") ?? 20) || 20));

    const sensitiveCount = items.filter((item) => item.profanity === true || item.offense === true).length;
    const base = hideSensitive ? items.filter((item) => !(item.profanity === true || item.offense === true)) : items;
    const filtered = base.filter((item) => {
      if (category && item.category !== category) return false;
      if (!q) return true;
      return `${item.phrase} ${item.meaning} ${item.origin}`.toLowerCase().includes(q);
    });
    const start = (page - 1) * pageSize;
    return NextResponse.json({
      source: "CHIME热梗词典",
      notice: "yuboxie/chime, MIT License",
      ready: true,
      categories,
      totalAll: items.length,
      sensitiveCount,
      hideSensitive,
      total: filtered.length,
      page,
      pageSize,
      elapsedMs: Date.now() - startedAt,
      items: filtered.slice(start, start + pageSize),
    });
  } catch (error) {
    return NextResponse.json(
      { error: { code: "CHIME_INDEX_ERROR", message: error instanceof Error ? error.message : "离线词典索引不可用。" } },
      { status: 500 },
    );
  }
}
