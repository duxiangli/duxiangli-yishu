import type { Chapter } from "@/lib/types";
import { createChapter } from "@/lib/repo";
import {
  FIELDS,
  SYNC_EXISTS,
  chapterVolumeIssue,
  chaptersForRequest,
  defineCollectionRoutes,
  finalizeCreatedChapter,
  trimField,
} from "@/app/api/_lib/crud";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const routes = defineCollectionRoutes<Chapter>({
  fields: FIELDS.chapterCreate,
  list: (novelId, request) => chaptersForRequest(novelId, request),
  create: (novelId, input) =>
    createChapter(
      novelId,
      input as { title?: string; content?: string; volumeId?: string | null; orderIndex?: number; id?: string },
    ),
  validate: (input, _body, novelId) =>
    chapterVolumeIssue(input.volumeId, novelId) ?? trimField(input, "title", "章节标题不能为空"),
  syncExists: SYNC_EXISTS.chapter,
  afterCreate: finalizeCreatedChapter,
});

export const GET = routes.GET;
export const POST = routes.POST;
