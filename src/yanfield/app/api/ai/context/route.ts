import { assembleContext } from "@/lib/ai/context";
import { mergeContextConfig } from "@/lib/ai/engine";
import type { ContextConfig } from "@/lib/types";
import { ApiError, handle, readJson, searchParams } from "@/lib/api-utils";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function readPreview(request: Request): Promise<Response> {
  const params = searchParams(request);
  const novelId = params.get("novelId")?.trim() ?? "";
  if (!novelId) {
    throw new ApiError("缺少 novelId", 400);
  }
  const chapterId = params.get("chapterId")?.trim() || null;
  const rawWindow = params.get("contextWindow");
  const rawAbsCap = params.get("budgetAbsCap");
  const selection = params.get("selection")?.trim() || undefined;
  const explicitScene = params.get("sceneInputText")?.trim() || undefined;

  const assembled = assembleContext({
    mode: params.get("mode") === "local_rewrite" ? "local_rewrite" : "chapter_write",
    budgetAbsCap: positiveNumber(rawAbsCap ? Number(rawAbsCap) : undefined),
    contextWindow: positiveNumber(rawWindow ? Number(rawWindow) : undefined),
    castEntityIds: listFromQuery(params, "castEntityIds"),
    excludedTagIds: listFromQuery(params, "excludedTagIds"),
    sceneInputText: explicitScene ?? selection,
    selection,
    config: mergeContextConfig(),
    chapterId,
    novelId,
  });
  return Response.json(assembled);
}

async function postPreview(request: Request): Promise<Response> {
  const body = await readJson<ContextPreviewBody>(request);
  if (!body.novelId) {
    throw new ApiError("缺少 novelId", 400);
  }
  const assembled = assembleContext({
    mode: body.mode === "local_rewrite" ? "local_rewrite" : "chapter_write",
    budgetAbsCap: positiveNumber(body.budgetAbsCap),
    contextWindow: positiveNumber(body.contextWindow),
    castEntityIds: stringListFrom(body.castEntityIds),
    excludedTagIds: stringListFrom(body.excludedTagIds),
    mentions: body.mentions,
    sceneInputText: body.sceneInputText ?? body.selection,
    selection: body.selection,
    config: mergeContextConfig(body.context),
    chapterId: body.chapterId ?? null,
    novelId: body.novelId,
  });
  return Response.json(assembled);
}

export const GET = handle(readPreview);
export const POST = handle(postPreview);

interface ContextPreviewBody {
  novelId?: string;
  chapterId?: string | null;
  context?: Partial<ContextConfig>;
  selection?: string;
  sceneInputText?: string;
  mentions?: {
    type: "character" | "world" | "location" | "chapter" | "archive" | "foreshadow";
    id: string;
    label: string;
  }[];
  excludedTagIds?: string[];
  castEntityIds?: string[];
  contextWindow?: number;
  budgetAbsCap?: number;
  mode?: "chapter_write" | "local_rewrite";
}

function stringListFrom(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw
    .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    .map((item) => item.trim());
}

function listFromQuery(params: URLSearchParams, key: string): string[] | undefined {
  const collected = params
    .getAll(key)
    .flatMap((value) => value.split(","))
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (collected.length === 0) return undefined;
  return collected;
}

function positiveNumber(value: unknown): number | undefined {
  if (typeof value !== "number") return undefined;
  if (!Number.isFinite(value) || value <= 0) return undefined;
  return value;
}
