import { ApiError, handle, ok } from "@/lib/api-utils";
import { queryParam } from "@/app/api/_lib/http";
import * as memes from "@/lib/memes/repo";
import { evaluateMemeGuardrailsBatch } from "@/lib/memes/guardrails";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 梗库防雷预警与出场轨迹聚合（一次请求，供列表预警点 / 快捷芯片 / 展开时间轴使用）。
 * Batch 1 不判定作品语域（seriousRegister=false），避免在缺少信号时误标红 T3/T4。
 */
export const GET = handle(async (request) => {
  const novelId = queryParam(request, "novelId");
  if (!novelId) throw new ApiError("缺少 novelId", 400);
  const list = memes.listMemes({ novelId });
  const context = memes.listMemeGuardrailContext(novelId);
  const warnings = evaluateMemeGuardrailsBatch({
    memes: list,
    occurrencesByMemeId: context.occurrencesByMemeId,
    seededCountByMemeId: context.seededCountByMemeId,
    seriousRegister: false,
  });
  return ok({
    warnings,
    occurrencesByMemeId: Object.fromEntries(context.occurrencesByMemeId),
    seededCountByMemeId: Object.fromEntries(context.seededCountByMemeId),
  });
});
