import * as store from "@/lib/repo";
import * as api from "@/lib/api-utils";
import * as httpUtil from "@/app/api/_lib/http";
import * as settingsLib from "@/app/api/_lib/settings";
import { tx } from "@/lib/db";
import { applyGoldenSnippetsOperation } from "@/lib/golden-snippets";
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
  // 读取最新设置、校验合并与落盘放在同一写事务内，避免与金句原子操作交错时丢失字段。
  const saved = tx(() => {
    const before = store.getSettings();
    const changes = settingsLib.buildSettingsPatch(before, payload);
    if (Object.keys(changes).length === 0) return null;
    return store.saveSettings(changes);
  });
  if (saved === null) return api.bad(NOTHING_TO_UPDATE);
  return api.ok(withPricing(saved));
}

/** 原子金句操作：服务端基于最新值按稳定 ID 幂等增删，避免客户端用旧快照整数组覆盖。 */
async function mutateGoldenSnippets(request: Request) {
  const payload = await httpUtil.readBody(request);
  const operation = settingsLib.parseGoldenSnippetsOperation(payload.goldenSnippetsOp);
  const next = tx(() => {
    const before = store.getSettings();
    const goldenSnippets = applyGoldenSnippetsOperation(before.goldenSnippets, operation);
    const unchanged =
      goldenSnippets.length === before.goldenSnippets.length &&
      goldenSnippets.every((item, index) => item === before.goldenSnippets[index]);
    if (unchanged) return before;
    return store.saveSettings({ goldenSnippets });
  });
  return api.ok(withPricing(next));
}

export const GET = api.handle(loadSettings);
export const PATCH = api.handle(patchSettings);
export const POST = api.handle(mutateGoldenSnippets);
