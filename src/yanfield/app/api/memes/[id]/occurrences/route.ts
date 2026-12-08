import { ApiError, handle, notFound, ok } from "@/lib/api-utils";
import { queryParam, readBody } from "@/app/api/_lib/http";
import * as memes from "@/lib/memes/repo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 出场轨迹列表（复用 meme_usages 单一事实源）。 */
export const GET = handle<{ id: string }>(async (request, { params }) => {
  const novelId = queryParam(request, "novelId");
  if (!novelId) throw new ApiError("缺少 novelId", 400);
  if (!memes.getMeme(params.id)) return notFound("热梗不存在");
  return ok(memes.listMemeOccurrences({ memeId: params.id, novelId }));
});

/** 记录一次出场（回调）：可附带当次发酵阶段、场景摘要、关联角色与物理/动作锚点。 */
export const POST = handle<{ id: string }>(async (request, { params }) => {
  const body = await readBody(request);
  try {
    if (typeof body.novelId !== "string" || !body.novelId) throw new ApiError("缺少 novelId", 400);
    return ok(memes.recordMemeOccurrence({
      memeId: params.id,
      novelId: body.novelId,
      chapterId: typeof body.chapterId === "string" ? body.chapterId : null,
      fermentationStage: typeof body.fermentationStage === "string" ? body.fermentationStage as never : undefined,
      sceneSummary: typeof body.sceneSummary === "string" ? body.sceneSummary : undefined,
      characters: Array.isArray(body.characters) ? body.characters.filter((item): item is string => typeof item === "string") : undefined,
      anchorDetail: typeof body.anchorDetail === "string" ? body.anchorDetail : undefined,
      source: body.source === "ai" ? "ai" : "manual",
      mode: body.mode === "adapted" ? "adapted" : "direct",
    }));
  } catch (error) {
    throw new ApiError(error instanceof Error ? error.message : "无法记录出场", 400);
  }
});
