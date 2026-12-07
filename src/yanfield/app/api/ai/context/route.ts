import type { ContextConfig } from "@/lib/types";
import { ApiError, handle, readJson, searchParams } from "@/lib/api-utils";
import { assembleContext } from "@/lib/ai/context";
import { mergeContextConfig } from "@/lib/ai/engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface ContextPreviewBody {
  novelId?: string;
  chapterId?: string | null;
  context?: Partial<ContextConfig>;
  selection?: string;
  sceneInputText?: string;
  mentions?: { type: "character" | "world" | "location" | "chapter" | "archive" | "foreshadow"; id: string; label: string }[];
  excludedTagIds?: string[];
  castEntityIds?: string[];
  contextWindow?: number;
  budgetAbsCap?: number;
  mode?: "chapter_write" | "local_rewrite";
}

function parseStringList(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw.filter((item): item is string => typeof item === "string" && item.trim().length > 0).map((s) => s.trim());
}

function parseQueryList(params: URLSearchParams, key: string): string[] | undefined {
  const all = params.getAll(key).flatMap((v) => v.split(",")).map((s) => s.trim()).filter(Boolean);
  return all.length > 0 ? all : undefined;
}

/** 上下文装配预览（GET：支持轻量查询与记忆胶囊预览） */
export const GET = handle(async (req) => {
  const params = searchParams(req);
  const novelId = params.get("novelId")?.trim() ?? "";
  if (!novelId) throw new ApiError("缺少 novelId", 400);
  const chapterId = params.get("chapterId")?.trim() || null;
  const rawWindow = params.get("contextWindow");
  const contextWindow = rawWindow ? Number(rawWindow) : undefined;
  const rawAbsCap = params.get("budgetAbsCap");
  const budgetAbsCap = rawAbsCap ? Number(rawAbsCap) : undefined;
  const rawMode = params.get("mode");
  const mode = rawMode === "local_rewrite" ? "local_rewrite" : "chapter_write";
  const selection = params.get("selection")?.trim() || undefined;
  const sceneInputText = params.get("sceneInputText")?.trim() || undefined;
  const assembled = assembleContext({
    novelId,
    chapterId,
    config: mergeContextConfig(),
    selection,
    sceneInputText: sceneInputText ?? selection,
    excludedTagIds: parseQueryList(params, "excludedTagIds"),
    castEntityIds: parseQueryList(params, "castEntityIds"),
    contextWindow: typeof contextWindow === "number" && Number.isFinite(contextWindow) && contextWindow > 0 ? contextWindow : undefined,
    budgetAbsCap: typeof budgetAbsCap === "number" && Number.isFinite(budgetAbsCap) && budgetAbsCap > 0 ? budgetAbsCap : undefined,
    mode,
  });
  return Response.json(assembled);
});

/** 上下文装配预览：展示常规对话资料估算；已启用记忆引擎的作品附带 L1–L4 确定性记忆胶囊。 */
export const POST = handle(async (req) => {
  const body = await readJson<ContextPreviewBody>(req);
  if (!body.novelId) throw new ApiError("缺少 novelId", 400);
  const contextWindow =
    typeof body.contextWindow === "number" && Number.isFinite(body.contextWindow) && body.contextWindow > 0
      ? body.contextWindow
      : undefined;
  const budgetAbsCap =
    typeof body.budgetAbsCap === "number" && Number.isFinite(body.budgetAbsCap) && body.budgetAbsCap > 0
      ? body.budgetAbsCap
      : undefined;
  const assembled = assembleContext({
    novelId: body.novelId,
    chapterId: body.chapterId ?? null,
    config: mergeContextConfig(body.context),
    selection: body.selection,
    sceneInputText: body.sceneInputText ?? body.selection,
    mentions: body.mentions,
    excludedTagIds: parseStringList(body.excludedTagIds),
    castEntityIds: parseStringList(body.castEntityIds),
    contextWindow,
    budgetAbsCap,
    mode: body.mode === "local_rewrite" ? "local_rewrite" : "chapter_write",
  });
  return Response.json(assembled);
});
