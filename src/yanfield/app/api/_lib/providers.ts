/**
 * 模型服务（Provider）的公共校验与脱敏助手。
 *
 * 输入白名单、模型数组检查、地址安全策略与端点传输拦截集中在此，
 * 各 Provider 路由只保留业务编排，不再复制同一份校验代码。
 */
import { providerTransportIssue } from "@/lib/ai/endpoint-policy";
import type { ProviderKind, ProviderConfig } from "@/lib/types";
import type { FieldSpec } from "./http";

const PROVIDER_KIND_VALUES = ["deepseek", "demo", "harness"] as const;
export const PROVIDER_KINDS: readonly ProviderKind[] = PROVIDER_KIND_VALUES;

/** 新建 / 更新 Provider 时允许写入的字段白名单。 */
export const PROVIDER_INPUT_SPEC: FieldSpec = {
  name: "str",
  baseUrl: "str",
  apiKey: "str",
  models: "json",
  enabled: "bool",
};

/** models 必须是 `[{ id, label }]`；格式不对时由调用方给出 400。 */
export function modelsMalformed(value: unknown): boolean {
  if (!Array.isArray(value)) return true;
  return value.some(
    (item) =>
      item === null ||
      typeof item !== "object" ||
      Array.isArray(item) ||
      typeof (item as { id?: unknown }).id !== "string" ||
      typeof (item as { label?: unknown }).label !== "string",
  );
}

/** 远端明文 HTTP 携带 Key 的拦截结果（状态码固定 400）。 */
export interface ProviderTransportRejection {
  message: string;
  details: {
    code: string;
    errors: Array<{ code: string; path: string; message: string }>;
  };
}

export function providerTransportRejection(baseUrl: string, apiKey: string): ProviderTransportRejection | null {
  const issue = providerTransportIssue(baseUrl, apiKey);
  if (!issue) return null;
  return {
    message: issue.message,
    details: {
      code: issue.code,
      errors: [{ code: issue.childCode, path: "provider.baseUrl", message: "remote HTTP cannot carry an API key" }],
    },
  };
}

export function normalizeBaseUrl(value: string): string {
  return value.trim().replace(/\/+$/, "");
}

const HARNESS_ROUTE_SHAPE = /^harness:[A-Za-z0-9_-]{1,80}$/;
const SECRET_QUERY_KEY = /^(?:key|api[_-]?key|token|access[_-]?token|secret|password|authorization)$/i;

/** null 表示通过；否则返回可直接展示的校验错误。 */
export function providerBaseUrlError(value: string, kind: ProviderKind): string | null {
  if (kind === "demo") return null;
  const candidate = value.trim();
  if (kind === "harness") return HARNESS_ROUTE_SHAPE.test(candidate) ? null : "Harness 路由格式无效";
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return "接口地址必须是有效的 HTTP(S) 地址";
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "接口地址必须是 HTTP(S) 地址";
  if (parsed.username || parsed.password) return "接口地址不能包含用户名或密码";
  for (const key of parsed.searchParams.keys()) {
    if (SECRET_QUERY_KEY.test(key)) return "接口地址不能包含密钥参数";
  }
  return null;
}

/** 掩码 API Key：sk-****abcd；短 key 只显示 ****；空 key 返回空串 */
export function maskApiKey(key: string): string {
  if (!key.length) return "";
  if (key.length <= 12) return "****";
  const prefix = key.slice(0, 3);
  const suffix = key.slice(-4);
  return `${prefix}****${suffix}`;
}

/** 前端回传的掩码串（含 ****）不能被当成新 key 写库 */
export function isMaskedApiKey(value: string): boolean {
  return value.indexOf("****") !== -1;
}

export type MaskedProvider = ProviderConfig & { apiKeyMasked: string; hasKey: boolean };

/** 脱敏后的 Provider：apiKey 恒为空串，另给 apiKeyMasked / hasKey */
export function maskProvider(provider: ProviderConfig): MaskedProvider {
  const { apiKey: secret, ...rest } = provider;
  return { ...rest, apiKey: "", apiKeyMasked: maskApiKey(secret), hasKey: secret.trim().length > 0 };
}
