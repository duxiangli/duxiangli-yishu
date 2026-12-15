import { upsertPreset } from "@/lib/repo";
import {
  FIELDS,
  RULES,
  clampTemperatureFields,
  defineCollectionRoutes,
  presetNovelIssue,
  readPresetCollection,
} from "@/app/api/_lib/crud";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const routes = defineCollectionRoutes({
  scope: "global",
  fields: FIELDS.preset,
  get: readPresetCollection,
  create: (_scope, input) => upsertPreset(input as Parameters<typeof upsertPreset>[0]),
  requiredText: { key: "name", label: "预设名称" },
  requiredEnum: { ...RULES.aiFeature, missingMessage: "feature 不能为空" },
  enums: [RULES.modelRole],
  prepare: (input) => clampTemperatureFields(input),
  validate: (input) => presetNovelIssue(input),
});

export const GET = routes.GET;
export const POST = routes.POST;
