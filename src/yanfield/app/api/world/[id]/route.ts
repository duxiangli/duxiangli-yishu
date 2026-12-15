import type { WorldSetting } from "@/lib/types";
import { deleteWorld, getWorld, updateWorld } from "@/lib/repo";
import {
  FIELDS,
  RULES,
  defineEntityItem,
  worldParentIssue,
} from "@/app/api/_lib/crud";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const routes = defineEntityItem<WorldSetting>({
  fields: FIELDS.world,
  read: ({ id }) => getWorld(id),
  update: (current, patch) => updateWorld(current.id, patch as Partial<WorldSetting>),
  remove: (current) => deleteWorld(current.id),
  notFound: "设定不存在",
  enums: [RULES.worldCategory, RULES.worldImportance],
  trim: [{ key: "title", message: "设定标题不能为空" }],
  validate: (patch, _body, current, params) =>
    patch.parentId === undefined
      ? null
      : worldParentIssue(patch.parentId as string | null, current.novelId, params.id),
  optimisticMessage: "资料已有新修改，请重新打开并核对后保存",
});

export const GET = routes.GET;
export const PATCH = routes.PATCH;
export const DELETE = routes.DELETE;
