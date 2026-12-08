import { ApiError, handle, ok } from "@/lib/api-utils";
import { readBody } from "@/app/api/_lib/http";
import * as memes from "@/lib/memes/repo";
import { MEME_FERMENTATION_STAGES } from "@/lib/memes/fermentation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 设置发酵阶段。推荐顺序是 NULL → seeded → calibrated → inverted → recalled，
 * 但写入不硬锁：跳级/回退一律放行（作者校正、删改章节、补录前文老梗都可能需要），
 * 只在响应里返回 stepwise 供前端给温和提示。
 * body.to 省略 = 按推荐顺序前进一格；body.to = null = 回到入库待埋。
 */
export const POST = handle<{ id: string }>(async (request, { params }) => {
  const body = await readBody(request);
  try {
    if (body.to === undefined) {
      const next = memes.nextMemeFermentationStage(params.id);
      if (!next) throw new ApiError("已是最后一个发酵阶段", 400);
      return ok(memes.setMemeFermentationStage(params.id, next));
    }
    if (body.to === null) return ok(memes.setMemeFermentationStage(params.id, null));
    if (typeof body.to !== "string" || !(MEME_FERMENTATION_STAGES as readonly string[]).includes(body.to)) {
      throw new ApiError("发酵阶段无效", 400);
    }
    return ok(memes.setMemeFermentationStage(params.id, body.to as never));
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(error instanceof Error ? error.message : "无法设置发酵阶段", 400);
  }
});
