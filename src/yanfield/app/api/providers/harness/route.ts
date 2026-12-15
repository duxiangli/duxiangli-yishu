/**
 * GET /api/providers/harness
 * 列出 DSH 宿主里可用的模型路由（账号登录 / 官方 API Key）与各自能用的模型，
 * 供「模型服务」页做路由切换与模型同步。
 */
import { getHarnessBridge as readBridge } from "@/lib/ai/harness-bridge";
import { getProvider as findProvider, getSettings as readSettings } from "@/lib/repo";
import { handle as route, ok as respond } from "@/lib/api-utils";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_BRIDGE = { routes: [], current: null, defaultModel: null };

export const GET = route(async () => {
  const bridge = readBridge();
  if (!bridge) return respond(NO_BRIDGE);

  const availableRoutes = typeof bridge.listRoutes === "function" ? await bridge.listRoutes() : [];
  const providerId = readSettings().models.chat.providerId;
  const active = providerId ? findProvider(providerId) : undefined;
  const current = active?.kind === "harness" && active.enabled ? active.baseUrl : null;
  return respond({ routes: availableRoutes, current, defaultModel: bridge.defaultModel() });
});
