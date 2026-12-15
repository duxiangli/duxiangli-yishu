import type { ChapterBlueprint } from "@/lib/types";
import { saveBlueprint } from "@/lib/repo";
import { BLUEPRINT_READ, FIELDS, defineEntityItem, validateBlueprintPatch } from "@/app/api/_lib/crud";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const routes = defineEntityItem<ChapterBlueprint>({
  fields: FIELDS.blueprint,
  read: BLUEPRINT_READ,
  update: (current, patch) => saveBlueprint(current.chapterId, patch as Partial<ChapterBlueprint>),
  notFound: "章节不存在",
  allowEmptyPatch: true,
  validate: (patch) => validateBlueprintPatch(patch),
});

export const GET = routes.GET;
export const PATCH = routes.PATCH;
