import { runChatStream } from "@/lib/ai/engine";
import type { AiChatRequest } from "@/lib/types";
import { ApiError, handle, readJson } from "@/lib/api-utils";
import { linkedSignal, sseResponse } from "../sse";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function requiredChatFields(body: Partial<AiChatRequest>): { novelId: string; message: string } {
  if (!body.novelId) throw new ApiError("缺少 novelId", 400);
  if (!body.message || body.message.trim().length === 0) {
    throw new ApiError("消息不能为空", 400);
  }
  return { novelId: body.novelId, message: body.message };
}

/** AI 助手对话（SSE 流式） */
export const POST = handle(async (request) => {
  const raw = await readJson<Partial<AiChatRequest>>(request);
  const required = requiredChatFields(raw);
  return sseResponse((signal) =>
    runChatStream({
      message: required.message,
      novelId: required.novelId,
      chapterId: raw.chapterId ?? null,
      sessionId: raw.sessionId ?? null,
      presetId: raw.presetId ?? null,
      agentId: raw.agentId,
      mode: raw.mode,
      context: raw.context,
      selection: raw.selection,
      mentions: raw.mentions,
      signal: linkedSignal(request, signal),
    }),
  );
});
