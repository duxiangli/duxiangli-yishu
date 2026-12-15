import type { WorldSetting } from "@/lib/types";
import { createWorld, listWorld } from "@/lib/repo";
import {
  FIELDS,
  RULES,
  defineCollectionRoutes,
  worldParentIssue,
} from "@/app/api/_lib/crud";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const routes = defineCollectionRoutes<WorldSetting>({
  fields: FIELDS.world,
  list: (novelId) => listWorld(novelId),
  create: (novelId, input) => createWorld(novelId, input as Partial<WorldSetting> & { title: string }),
  requiredText: { key: "title", label: "设定标题" },
  enums: [RULES.worldCategory, RULES.worldImportance],
  validate: (input, _body, novelId) =>
    worldParentIssue(input.parentId as string | null | undefined, novelId),
});

export const GET = routes.GET;
export const POST = routes.POST;
