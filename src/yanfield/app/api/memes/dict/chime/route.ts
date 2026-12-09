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
 * 离线索引：src/yanfield/lib/memes/data/chime-clean.json（已过滤 profanity / offense）
 * 内存常驻懒加载，毫秒级返回；memes.enabled === false 时拒绝。
 */
interface ChimeItem {
  phrase: string;
  meaning: string;
  origin: string;
  examples: string[];
  category: string;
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
  try {
    const { items, categories } = loadIndex();
    const q = (queryParam(request, "q") ?? "").trim().toLowerCase();
    const category = queryParam(request, "category") ?? "";
    const page = Math.max(1, Number(queryParam(request, "page") ?? 1) || 1);
    const pageSize = Math.min(50, Math.max(1, Number(queryParam(request, "pageSize") ?? 20) || 20));

    const filtered = items.filter((item) => {
      if (category && item.category !== category) return false;
      if (!q) return true;
      return `${item.phrase} ${item.meaning} ${item.origin}`.toLowerCase().includes(q);
    });
    const start = (page - 1) * pageSize;
    return NextResponse.json({
      source: "CHIME热梗词典",
      notice: "yuboxie/chime, MIT License",
      categories,
      total: filtered.length,
      page,
      pageSize,
      items: filtered.slice(start, start + pageSize),
    });
  } catch (error) {
    return NextResponse.json(
      { error: { code: "CHIME_INDEX_ERROR", message: error instanceof Error ? error.message : "离线词典索引不可用。" } },
      { status: 500 },
    );
  }
}
