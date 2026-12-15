import type { Volume } from "@/lib/types";
import { createVolume, listVolumes } from "@/lib/repo";
import { FIELDS, SYNC_EXISTS, defineCollectionRoutes, trimField } from "@/app/api/_lib/crud";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const routes = defineCollectionRoutes<Volume>({
  fields: FIELDS.volume,
  list: (novelId) => listVolumes(novelId),
  create: (novelId, input) => createVolume(novelId, input as Partial<Volume> & { id?: string }),
  validate: (input) => trimField(input, "title", "卷标题不能为空"),
  syncExists: SYNC_EXISTS.volume,
});

export const GET = routes.GET;
export const POST = routes.POST;
