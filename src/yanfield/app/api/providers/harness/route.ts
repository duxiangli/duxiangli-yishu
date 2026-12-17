/**
 * GET /api/providers/harness
 * 返回宿主可用的模型路由、各路由下的模型以及当前激活项，
 * 供「模型服务」页面切换路由和同步模型目录。
 */
import * as store from "@/lib/repo";
import * as api from "@/lib/api-utils";
import * as bridgeModule from "@/lib/ai/harness-bridge";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const HARNESS_KIND = "harness";

async function collectRoutes(
  active: bridgeModule.HarnessBridge,
): Promise<bridgeModule.HarnessRouteOption[]> {
  if (typeof active.listRoutes !== "function") return [];
  return active.listRoutes();
}

async function respondWithRoutes() {
  const readBridge = bridgeModule.getHarnessBridge;
  const active = readBridge();
  if (active === null) {
    return api.ok({ routes: [], defaultModel: null, current: null });
  }

  const settings = store.getSettings();
  const chatProviderId = settings.models.chat.providerId;
  const chosen = chatProviderId ? store.getProvider(chatProviderId) : undefined;
  const harnessActive = chosen?.kind === HARNESS_KIND && chosen.enabled === true;
  const current = harnessActive ? chosen?.baseUrl : null;
  const routes = await collectRoutes(active);
  const defaultModel = active.defaultModel();
  return api.ok({ routes, current, defaultModel });
}

export const GET = api.handle(respondWithRoutes);
