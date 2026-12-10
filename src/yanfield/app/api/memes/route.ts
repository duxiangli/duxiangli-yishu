import { ApiError, handle, ok } from "@/lib/api-utils";
import { isObject, queryParam, readBody, requireString } from "@/app/api/_lib/http";
import { attachLiveMetaToMemes, setMemeLiveFlags } from "@/lib/memes/live-sync";
import * as memes from "@/lib/memes/repo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const HISTORY_CATEGORY_VALUES = new Set(["trending", "historical_internet", "historical_idiom", "manual"]);

export const GET = handle(async (request) => {
  const novelId = queryParam(request, "novelId") ?? null;
  const rawCategory = queryParam(request, "category")?.trim() || undefined;
  const isHistoryCategory = rawCategory ? HISTORY_CATEGORY_VALUES.has(rawCategory) : false;
  const rawTab = queryParam(request, "tab")?.trim();
  const tab = rawTab === "history" || rawTab === "enabled" || rawTab === "all" ? rawTab : "live";

  const rawItems = memes.listMemes({
    novelId,
    category: isHistoryCategory ? undefined : rawCategory,
    query: queryParam(request, "q"),
  });
  const items = attachLiveMetaToMemes(rawItems, {
    tab,
    platform: queryParam(request, "platform"),
    freshness: queryParam(request, "freshness"),
    era: queryParam(request, "era"),
    historyCategory: isHistoryCategory ? rawCategory : queryParam(request, "historyCategory"),
    dateFrom: queryParam(request, "dateFrom"),
    dateTo: queryParam(request, "dateTo"),
    pinnedOnly: queryParam(request, "pinnedOnly") === "1" || queryParam(request, "pinnedOnly") === "true",
    includeMuted: queryParam(request, "includeMuted") === "1" || queryParam(request, "includeMuted") === "true",
  });
  return ok({
    items,
    subscriptions: novelId ? memes.listSubscriptions(novelId) : [],
    categories: novelId ? memes.listMemeCategories(novelId) : [],
  });
});

export const PATCH = handle(async (request) => {
  const body = await readBody(request);
  const id = requireString(body, "id", "热梗 ID");
  const updated = setMemeLiveFlags(id, {
    pinned: typeof body.pinned === "boolean" ? body.pinned : undefined,
    muted: typeof body.muted === "boolean" ? body.muted : undefined,
    lifecycle: body.lifecycle === "active" || body.lifecycle === "archived" ? body.lifecycle : undefined,
  });
  return ok(updated);
});

export const POST = handle(async (request) => {
  const body = await readBody(request);
  const phrase = requireString(body, "phrase", "热梗短语");
  if (body.novelId != null && typeof body.novelId !== "string") throw new ApiError("novelId 必须是字符串或 null", 400);
  try {
    const item = memes.createMeme({
      novelId: body.novelId ?? null,
      phrase,
      category: typeof body.category === "string" ? body.category : undefined,
      tags: body.tags,
      tone: typeof body.tone === "string" ? body.tone : undefined,
      intensity: body.intensity,
      adaptation: body.adaptation,
      cooldownDays: body.cooldownDays,
      source: body.source,
      enabled: body.enabled !== false,
      taxonomy: isObject(body.taxonomy) ? body.taxonomy : undefined,
    });
    return ok(item, { status: 201 });
  } catch (error) {
    throw new ApiError(error instanceof Error ? error.message : "无法保存热梗", 400);
  }
});
