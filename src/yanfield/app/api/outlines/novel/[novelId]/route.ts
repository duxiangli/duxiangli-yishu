import type { NovelOutline } from "@/lib/types";
import { saveNovelOutline } from "@/lib/repo";
import {
  FIELDS,
  NOVEL_OUTLINE_READ,
  characterArcsIssue,
  defineEntityItem,
} from "@/app/api/_lib/crud";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const routes = defineEntityItem<NovelOutline, { novelId: string }>({
  fields: FIELDS.novelOutline,
  read: NOVEL_OUTLINE_READ,
  update: (current, patch) => saveNovelOutline(current.novelId, patch as Partial<NovelOutline>),
  notFound: "作品不存在",
  allowEmptyPatch: true,
  validate: (patch) => characterArcsIssue(patch.characterArcs),
});

export const GET = routes.GET;
export const PATCH = routes.PATCH;
