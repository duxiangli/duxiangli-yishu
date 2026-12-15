import { deleteLocation, getLocation, locationParentError, updateLocation } from "@/lib/repo";
import type { Location } from "@/lib/types";
import { FIELDS, RULES, defineEntityItem } from "@/app/api/_lib/crud";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const routes = defineEntityItem<Location>({
  fields: FIELDS.location,
  read: ({ id }) => getLocation(id),
  update: (current, patch) => updateLocation(current.id, patch as Partial<Location>),
  remove: (current) => deleteLocation(current.id),
  notFound: "地点不存在",
  enums: [RULES.locationKind, RULES.worldImportance],
  trim: [{ key: "name", message: "地点名不能为空" }],
  validate: (patch, _body, current, params) =>
    locationParentError(patch.parentId as string | null | undefined, current.novelId, params.id),
  optimisticMessage: "资料已有新修改，请重新打开并核对后保存",
  readBeforeBody: true,
});

export const GET = routes.GET;
export const PATCH = routes.PATCH;
export const DELETE = routes.DELETE;
