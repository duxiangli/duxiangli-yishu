import type { PromptPreset } from "@/lib/types";
import { deletePreset, getPreset, upsertPreset } from "@/lib/repo";
import {
  DELETE_GUARDS,
  FIELDS,
  RULES,
  clampTemperatureFields,
  defineEntityItem,
  presetNovelIssue,
} from "@/app/api/_lib/crud";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const routes = defineEntityItem<PromptPreset>({
  fields: FIELDS.preset,
  read: ({ id }) => getPreset(id),
  update: (current, patch) =>
    upsertPreset({
      ...(patch as Partial<PromptPreset>),
      id: current.id,
      feature: current.feature,
      name: typeof patch.name === "string" ? patch.name : current.name,
    }),
  remove: (current) => deletePreset(current.id),
  deleteGuard: DELETE_GUARDS.preset,
  notFound: "预设不存在",
  enums: [RULES.modelRole],
  trim: [{ key: "name", message: "预设名称不能为空" }],
  prepare: (patch) => clampTemperatureFields(patch),
  validate: (patch) => presetNovelIssue(patch),
});

export const GET = routes.GET;
export const PATCH = routes.PATCH;
export const DELETE = routes.DELETE;
