import { runArchiveExtract } from "@/lib/ai/engine";
import { ApiError, handle, readJson } from "@/lib/api-utils";
import { linkedSignal, sseResponse } from "../../sse";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface ExtractBody {
  novelId?: string;
  chapterId?: string;
  profileId?: string;
  model?: string;
}

function trimmedOptional(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function requiredExtractIds(body: ExtractBody): { novelId: string; chapterId: string } {
  if (!body.novelId) throw new ApiError("缺少 novelId", 400);
  if (!body.chapterId) throw new ApiError("缺少 chapterId", 400);
  return { novelId: body.novelId, chapterId: body.chapterId };
}

/** 从本章正文抽取故事档案（服务端直接落库，并返回 save-archive 动作） */
export const POST = handle(async (request) => {
  const raw = await readJson<ExtractBody>(request);
  const required = requiredExtractIds(raw);
  return sseResponse((signal) =>
    runArchiveExtract({
      ...required,
      profileId: trimmedOptional(raw.profileId),
      model: trimmedOptional(raw.model),
      signal: linkedSignal(request, signal),
    }),
  );
});
