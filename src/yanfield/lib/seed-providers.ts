/**
 * 模型 Provider 引导：把「一个可用的模型档位」在首次启动时准备好。
 *
 * 三层优先级（后者的优先级更高，但都不覆盖作者已明确的默认档位）：
 *   1. 离线演示档位——保证任何环境都能试写；
 *   2. 环境变量里的真实 Key——容器/自托管部署一键接上；
 *   3. 宿主（若存在）已配好的模型——插件场景下不重复配置。
 *
 * 所有函数幂等：同样的库重复调用不会多建一条 Provider。
 */
import { getHarnessBridge } from "./ai/harness-bridge";
import { getProviderPreset } from "./defaults";
import * as repo from "./repo";
import type { AppSettings, ProviderConfig } from "./types";
import { DEFAULT_APP_SETTINGS } from "./types";

/** 按此顺序探测环境变量里的真实服务。 */
const ENV_PROVIDER_PRESETS = ["deepseek"] as const;

const DEMO_PROVIDER_NAME = "离线演示模式";
const DEMO_CHAT_MODEL = "yanfield-demo";
const DEMO_PROSE_MODEL = "yanfield-demo-prose";

/** 把对话与写作两个默认档位一起指向同一 Provider。 */
function selectModel(provider: ProviderConfig, chatModel: string, proseModel = chatModel): void {
  repo.saveSettings({
    models: {
      chat: { providerId: provider.id, model: chatModel },
      prose: { providerId: provider.id, model: proseModel },
    },
  });
}

function activeProvider(): ProviderConfig | undefined {
  const id = repo.getSettings().models.chat.providerId;
  return id ? repo.listProviders().find((provider) => provider.id === id) : undefined;
}

/** 没有 Provider 时也能试写：造一个离线的演示档位。 */
export function ensureDemoProvider(): ProviderConfig {
  const existing = repo.listProviders();
  if (existing.length > 0) {
    const chosen = existing.find((provider) => provider.enabled) ?? existing[0];
    if (!activeProvider()) selectModel(chosen, chosen.models[0]?.id ?? "");
    return existing[0];
  }
  const provider = repo.createProvider({
    name: DEMO_PROVIDER_NAME,
    kind: "demo",
    baseUrl: "",
    apiKey: "",
    models: [
      { id: DEMO_CHAT_MODEL, label: "易书演示模型（离线，无需 Key）" },
      { id: DEMO_PROSE_MODEL, label: "易书演示模型 · 正文" },
    ],
    enabled: true,
  });
  selectModel(provider, DEMO_CHAT_MODEL, DEMO_PROSE_MODEL);
  return provider;
}

function envValue(keys: readonly string[]): string {
  for (const key of keys) {
    const raw = process.env[key];
    if (raw && raw.trim()) return raw.trim();
  }
  return "";
}

/** 部署环境里带了 Key 就自动建服务，并（仅当当前是演示档位时）切为默认。 */
export function ensureEnvProviders(): ProviderConfig[] {
  if (process.env.YANFIELD_IN_DSH === "1") return [];
  const known = repo.listProviders();
  const created: ProviderConfig[] = [];

  for (const presetKey of ENV_PROVIDER_PRESETS) {
    const preset = getProviderPreset(presetKey);
    if (!preset) continue;
    const apiKey = envValue(preset.envKeys);
    if (!apiKey || known.some((provider) => provider.name === preset.name)) continue;
    created.push(
      repo.createProvider({
        name: preset.name,
        kind: preset.kind,
        baseUrl: preset.baseUrl,
        apiKey,
        models: [],
        enabled: true,
      }),
    );
  }
  if (created.length === 0) return [];

  const current = activeProvider();
  if (!current || current.kind === "demo") selectModel(created[0], created[0].models[0]?.id ?? "");
  return created;
}

/** 宿主已配好模型时优先使用；已有正式 Key 服务时不抢默认值。 */
export async function ensureHarnessProvider(): Promise<ProviderConfig | undefined> {
  if (process.env.YANFIELD_IN_DSH !== "1") return undefined;
  const bridge = getHarnessBridge();
  const hostModel = bridge?.defaultModel() || "deepseek-flash";

  let provider = repo.listProviders().find((item) => item.kind === "harness");
  if (!provider) {
    const route = (await bridge?.preferredProviderRoute?.()) ?? (await bridge?.providerRoute?.()) ?? "deepseek";
    const discovered = (await bridge?.discoverModels(route).catch(() => [])) ?? [];
    provider = repo.createProvider({
      name: "DeepSeek Harness",
      kind: "harness",
      baseUrl: `harness:${route}`,
      apiKey: "",
      models: discovered.length > 0 ? discovered : [{ id: hostModel, label: hostModel }],
      enabled: true,
    });
  }

  const current = activeProvider();
  const settings = repo.getSettings();
  const wantsDefault = !current || current.kind === "demo" || !settings.models.chat.model;
  if (wantsDefault) {
    const target = provider.models.find((item) => item.id === hostModel)?.id ?? provider.models[0]?.id ?? hostModel;
    selectModel(provider, target);
  }
  return provider;
}

/** 设置项缺失或与内置默认不一致时重置为默认（作者改过的项由 saveSettings 合并，不会丢）。 */
export function ensureDefaultSettings(): AppSettings {
  const current = repo.getSettings();
  if (JSON.stringify(current) === JSON.stringify(DEFAULT_APP_SETTINGS)) return current;
  return repo.saveSettings({});
}
