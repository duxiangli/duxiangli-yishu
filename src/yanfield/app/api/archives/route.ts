import type { StoryArchive } from "@/lib/types";
import { upsertArchive } from "@/lib/repo";
import {
  FIELDS,
  RULES,
  archiveInputIssue,
  defineCollectionRoutes,
  readArchiveCollection,
} from "@/app/api/_lib/crud";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const routes = defineCollectionRoutes<StoryArchive>({
  fields: FIELDS.archive,
  get: readArchiveCollection,
  create: (novelId, input) =>
    upsertArchive({
      ...(input as Partial<StoryArchive>),
      novelId,
      chapterId: typeof input.chapterId === "string" ? input.chapterId : null,
    }),
  enums: [RULES.archiveStatus, RULES.archiveSource],
  validate: (input, _body, novelId) => archiveInputIssue(input, novelId),
});

export const GET = routes.GET;
export const POST = routes.POST;
