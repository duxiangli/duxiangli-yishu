import { bad, handle, notFound, ok } from "@/lib/api-utils";
import { getChapter, moveChapter } from "@/lib/repo";
import type { Chapter } from "@/lib/types";
import { pickFields, readBody, type FieldSpec } from "@/app/api/_lib/http";
import { chapterVolumeIssue } from "@/app/api/_lib/crud";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const moveFields: FieldSpec = { volumeId: "str|null", orderIndex: "num" };

export const POST = handle<{ id: string }>(async (request, { params }) => {
  const existing = getChapter(params.id);
  if (!existing) return notFound("章节不存在");
  const patch = pickFields<Partial<Chapter>>(await readBody(request), moveFields);
  const volumeIssue = chapterVolumeIssue(patch.volumeId, existing.novelId);
  if (volumeIssue) return bad(volumeIssue);
  return ok(moveChapter(params.id, { volumeId: patch.volumeId, orderIndex: patch.orderIndex }));
});
