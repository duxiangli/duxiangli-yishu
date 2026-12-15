import { ApiError, handle, ok } from "@/lib/api-utils";
import { readBody } from "@/app/api/_lib/http";
import { applyChanges, getRun, undoChanges } from "@/lib/ai/agent/store";
import { z } from "zod";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const cappedText = (limit: number) => z.string().max(limit);
const cappedNonEmptyText = (limit: number) => cappedText(limit).min(1);

const selectionItemSchema = z.object({
  id: z.string(),
  fields: z.array(z.string()).min(1).optional(),
  blocks: z.array(z.string()).optional(),
  blockOverrides: z.record(z.string(), cappedText(20000)).optional(),
  manualBlockOverrides: z.record(z.string(), cappedText(20000).nullable()).optional(),
  manualInsertAfter: z
    .record(
      z.string(),
      z.array(cappedNonEmptyText(20000)).min(1).max(30),
    )
    .optional(),
});

const selectionsSchema = z.array(selectionItemSchema).min(1).max(100);

export const POST = handle<{ id: string }>(async (request, { params }) => {
  const body = await readBody(request);
  const record = getRun(params.id);
  const { novelId, op, selections } = body;
  if (typeof novelId !== "string" || record.novelId !== novelId) {
    throw new ApiError("任务不属于该作品", 404);
  }
  if (op === "undo") return ok(undoChanges(params.id));
  const checked = selectionsSchema.safeParse(selections);
  if (!checked.success) throw new ApiError("改动选择无效", 400);
  return ok(applyChanges(params.id, checked.data));
});
