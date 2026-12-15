import { getHarnessBridge, harnessRouteOf, type HarnessRouteOption } from "@/lib/ai/harness-bridge";
import { tx } from "@/lib/db";
import * as repo from "@/lib/repo";
import type { ModelOption, ProviderConfig } from "@/lib/types";

const UNREGISTERED_ROUTE_REASON = "宿主没有注册当前路由";

function sameModelList(current: ModelOption[], next: ModelOption[]): boolean {
  if (current.length !== next.length) return false;
  return current.every((model, index) => {
    const other = next[index];
    return model.id === other.id && model.label === other.label && model.contextWindow === other.contextWindow;
  });
}

function routeModelsFor(route: HarnessRouteOption, fallback: ModelOption[]): ModelOption[] {
  return route.models.length > 0 ? route.models : fallback;
}

function routeStatus(route: HarnessRouteOption): Pick<ProviderConfig, "available" | "unavailableReason"> {
  return {
    available: route.available && route.models.length > 0,
    unavailableReason: route.unavailableReason,
  };
}

/** Keep a stable provider ID per host route, including the route already saved in older databases. */
export async function syncHarnessProviders(): Promise<ProviderConfig[]> {
  const bridge = getHarnessBridge();
  const listed = bridge?.listRoutes ? await bridge.listRoutes().catch(() => undefined) : undefined;
  if (!listed) return repo.listProviders();
  const catalog = new Map(listed.map((route) => [route.id, route]));

  return tx(() => {
    const next: ProviderConfig[] = [];
    const knownRouteIds = new Set<string>();
    for (const provider of repo.listProviders()) {
      if (provider.kind !== "harness") {
        next.push(provider);
        continue;
      }
      const routeId = harnessRouteOf(provider.baseUrl);
      const route = routeId ? catalog.get(routeId) : undefined;
      if (!route) {
        next.push({ ...provider, available: false, unavailableReason: UNREGISTERED_ROUTE_REASON });
        continue;
      }
      knownRouteIds.add(route.id);
      const models = routeModelsFor(route, provider.models);
      const needsWrite = provider.name !== route.name || !sameModelList(provider.models, models);
      const saved = needsWrite ? repo.updateProvider(provider.id, { name: route.name, models }) : provider;
      next.push({ ...saved, ...routeStatus(route) });
    }
    for (const route of catalog.values()) {
      if (knownRouteIds.has(route.id)) continue;
      const created = repo.createProvider({
        name: route.name,
        kind: "harness",
        baseUrl: `harness:${route.id}`,
        models: route.models,
      });
      next.push({ ...created, ...routeStatus(route) });
    }
    return next;
  });
}
