import * as store from "@/lib/repo";
import * as api from "@/lib/api-utils";
import * as httpUtil from "@/app/api/_lib/http";
import * as settingsLib from "@/app/api/_lib/settings";
import type { AppSettings } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NOTHING_TO_UPDATE = "没有可更新的设置字段";

function withPricing(settings: AppSettings): AppSettings {
  const aiPricing = store.getEffectiveAiPricing(settings);
  return { ...settings, aiPricing };
}

async function loadSettings() {
  return api.ok(withPricing(store.getSettings()));
}

async function patchSettings(request: Request) {
  const payload = await httpUtil.readBody(request);
  const before = store.getSettings();
  const changes = settingsLib.buildSettingsPatch(before, payload);
  const changedCount = Object.entries(changes).length;
  if (changedCount === 0) return api.bad(NOTHING_TO_UPDATE);
  return api.ok(withPricing(store.saveSettings(changes)));
}

export const GET = api.handle(loadSettings);
export const PATCH = api.handle(patchSettings);
