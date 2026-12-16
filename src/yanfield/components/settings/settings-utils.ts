import type { ProviderKind, ModelOption, AppSettings } from "@/lib/types";

export interface ProviderKindOption { value: ProviderKind; label: string; hint: string; defaultBaseUrl: string; }

const CATALOG: Record<"deepseek" | "demo", ProviderKindOption> = {
  deepseek: {
    value: "deepseek", label: "DeepSeek",
    hint: "DeepSeek 官方接口。Base URL 为 https://api.deepseek.com 时可查询账户余额。",
    defaultBaseUrl: "https://api.deepseek.com",
  },
  demo: {
    value: "demo", label: "离线演示",
    hint: "无需网络与密钥，用内置示例文本跑通全部流程。",
    defaultBaseUrl: "",
  },
};

/** 新建入口仅展示 DeepSeek 官方接口与离线演示；harness 只保留旧数据识别。 */
export const PROVIDER_KINDS: ProviderKindOption[] = [CATALOG.deepseek, CATALOG.demo];

const KIND_TITLES: Partial<Record<ProviderKind, string>> = {
  deepseek: "DeepSeek",
  demo: "离线演示模式",
  "harness": "宿主托管路由",
};

export function providerKindLabel(kind: ProviderKind): string {
  return KIND_TITLES[kind] ?? "DeepSeek";
}

/** 每行（或逗号分隔）一个「id | 显示名」；同 id 只留首次出现。 */
export function parseModels(text: string): ModelOption[] {
  const picked: ModelOption[] = [];
  const ids = new Set<string>();
  const chunks = text.split(/[\n,]/);
  for (let index = 0; index < chunks.length; index += 1) {
    const cells = chunks[index].split("|");
    const id = (cells[0] ?? "").trim();
    if (!id || ids.has(id)) continue;
    const alias = (cells[1] ?? "").trim();
    ids.add(id);
    picked.push({ id, label: alias || id });
  }
  return picked;
}

export function modelsToText(models: ModelOption[] | undefined): string {
  if (!models || models.length === 0) return "";
  const lines: string[] = [];
  for (const entry of models) {
    const hasAlias = Boolean(entry.label) && entry.label !== entry.id;
    lines.push(hasAlias ? `${entry.id} | ${entry.label}` : entry.id);
  }
  return lines.join("\n");
}

const foldObject = <T extends object>(base: T, change: Partial<T> | undefined): T =>
  change ? { ...base, ...change } : base;

export function mergeSettings(current: AppSettings, patch: Partial<AppSettings>): AppSettings {
  const models = patch.models
    ? { chat: foldObject(current.models.chat, patch.models.chat), prose: foldObject(current.models.prose, patch.models.prose) }
    : current.models;
  const snippets = patch.goldenSnippets === undefined ? current.goldenSnippets : patch.goldenSnippets;
  return {
    ...current, ...patch,
    defaultContext: foldObject(current.defaultContext, patch.defaultContext),
    models,
    customAgent: foldObject(current.customAgent, patch.customAgent),
    aiPricing: foldObject(current.aiPricing, patch.aiPricing),
    rag: foldObject(current.rag, patch.rag),
    styleDna: foldObject(current.styleDna, patch.styleDna),
    memes: foldObject(current.memes, patch.memes),
    goldenSnippets: snippets,
  };
}

const NESTED_KEYS = ["defaultContext", "customAgent", "aiPricing", "rag", "styleDna", "memes"] as const;

export function mergePatches(pending: Partial<AppSettings>, patch: Partial<AppSettings>): Partial<AppSettings> {
  const combined: Partial<AppSettings> = { ...pending, ...patch };
  for (const key of NESTED_KEYS) {
    const left = pending[key];
    const right = patch[key];
    if (!left && !right) continue;
    (combined as Record<string, unknown>)[key] = { ...(left ?? {}), ...(right ?? {}) };
  }
  if (pending.models || patch.models) {
    combined.models = {
      chat: { ...(pending.models?.chat ?? {}), ...(patch.models?.chat ?? {}) },
      prose: { ...(pending.models?.prose ?? {}), ...(patch.models?.prose ?? {}) },
    } as AppSettings["models"];
  }
  if (patch.goldenSnippets) combined.goldenSnippets = patch.goldenSnippets;
  return combined;
}
