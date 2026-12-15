import { runTaskStream } from "@/lib/ai/engine";
import type { AiTaskRequest } from "@/lib/types";
import { ApiError, handle, readJson } from "@/lib/api-utils";
import { linkedSignal, sseResponse } from "../sse";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function requiredTaskFields(body: Partial<AiTaskRequest>): {
  novelId: string;
  feature: AiTaskRequest["feature"];
} {
  if (!body.novelId) throw new ApiError("缺少 novelId", 400);
  if (!body.feature) throw new ApiError("缺少 feature", 400);
  return { novelId: body.novelId, feature: body.feature };
}

/** 编辑器内的定点 AI 任务（续写/扩写/润色/改写/去 AI 味/体检/大纲等，SSE 流式） */
export const POST = handle(async (request) => {
  const raw = await readJson<Partial<AiTaskRequest>>(request);
  const required = requiredTaskFields(raw);
  return sseResponse((signal) =>
    runTaskStream({
      feature: required.feature,
      novelId: required.novelId,
      chapterId: raw.chapterId ?? null,
      presetId: raw.presetId ?? null,
      message: raw.message,
      selection: raw.selection,
      context: raw.context,
      targetWords: raw.targetWords,
      instruction: raw.instruction,
      signal: linkedSignal(request, signal),
    }),
  );
});
