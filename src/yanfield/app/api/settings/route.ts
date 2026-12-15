import * as repo from "@/lib/repo";
import { bad as reject, handle as route, ok as respond } from "@/lib/api-utils";
import type { AppSettings } from "@/lib/types";
import { readBody as readJsonBody } from "@/app/api/_lib/http";
import { buildSettingsPatch as patchSettings } from "@/app/api/_lib/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 统一在设置响应上附带「实际生效」的单价（用户未填时用内置价目表）。 */
function withPricing(settings: AppSettings): AppSettings {
  return { ...settings, aiPricing: repo.getEffectiveAiPricing(settings) };
}

export const GET = route(async () => respond(withPricing(repo.getSettings())));

export const PATCH = route(async (request) => {
  const input = await readJsonBody(request);
  const current = repo.getSettings();
  const patch = patchSettings(current, input);
  if (Object.keys(patch).length === 0) return reject("没有可更新的设置字段");
  const saved = repo.saveSettings(patch);
  return respond(withPricing(saved));
});
