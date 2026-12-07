import { ApiError, handle, ok, searchParams } from "@/lib/api-utils";
import { readBody } from "@/app/api/_lib/http";
import {
  bookAgentPlaybookInputSchema,
  readBookAgentPlaybook,
  saveBookAgentPlaybook,
} from "@/lib/ai/agent/v2/playbook";
import { z } from "zod";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = handle(async (request) => {
  const params = searchParams(request);
  const bookId = (params.get("bookId") ?? params.get("novelId") ?? "").trim();
  if (!bookId) throw new ApiError("缺少 bookId", 400);
  try {
    const playbook = readBookAgentPlaybook(bookId);
    return ok({ bookId, playbook });
  } catch (err) {
    throw new ApiError(err instanceof Error ? err.message : "读取编审手册失败", 400);
  }
});

const putBodySchema = bookAgentPlaybookInputSchema.partial().extend({
  bookId: z.string().trim().min(1).max(120).optional(),
  novelId: z.string().trim().min(1).max(120).optional(),
});

export const PUT = handle(async (request) => {
  const raw = await readBody(request);
  const parsed = putBodySchema.safeParse(raw);
  if (!parsed.success) {
    throw new ApiError(`编审手册参数无效：${parsed.error.issues[0]?.message ?? "校验失败"}`, 400);
  }
  const bookId = (parsed.data.bookId ?? parsed.data.novelId ?? "").trim();
  if (!bookId) throw new ApiError("缺少 bookId", 400);
  try {
    const { playbook, staticZoneVersion } = saveBookAgentPlaybook(bookId, parsed.data);
    return ok({ bookId, playbook, staticZoneVersion });
  } catch (err) {
    throw new ApiError(err instanceof Error ? err.message : "保存编审手册失败", 400);
  }
});
