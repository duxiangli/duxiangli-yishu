/**
 * POST /api/providers/models
 * 用当前（可以是未保存的）服务配置向服务商拉取真实模型列表：
 * - 已保存的 Provider 只需传 providerId（可带新的 baseUrl / kind / apiKey 覆盖草稿）
 * - 新建 Provider 时传 kind + baseUrl + apiKey 即可预览，不写入数据库
 */
import {
  ProviderError,
  listProviderModels,
  redactProviderEndpoint,
  redactProviderErrorText,
} from "@/lib/ai/provider";
import * as repo from "@/lib/repo";
import type { ProviderConfig, ProviderKind } from "@/lib/types";
import { bad as rejectRequest, handle, ok as accept } from "@/lib/api-utils";
import { PROVIDER_KINDS, isMaskedApiKey, normalizeBaseUrl, providerBaseUrlError, providerTransportRejection } from "@/app/api/_lib/providers";
import { providerEndpointScope } from "@/lib/ai/endpoint-policy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const pickText = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

function buildDraft(
  stored: ProviderConfig | undefined,
  kind: ProviderKind,
  baseUrl: string,
  apiKey: string,
): ProviderConfig {
  const timestamp = new Date().toISOString();
  const identity = { id: stored ? stored.id : "draft", name: stored ? stored.name : "draft" };
  return {
    ...identity, kind, baseUrl, apiKey,
    models: stored ? stored.models : [],
    enabled: stored ? stored.enabled : true,
    createdAt: stored ? stored.createdAt : timestamp,
    updatedAt: timestamp,
  };
}

export const POST = handle(async (request) => {
  const input = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!input) return rejectRequest("请求体不是合法 JSON");

  const providerId = pickText(input.providerId);
  const existing = providerId ? repo.getProvider(providerId) : undefined;
  if (providerId && !existing) return rejectRequest("模型服务不存在", 404);

  const kind = (pickText(input.kind) || existing?.kind || "deepseek") as ProviderKind;
  if (!(PROVIDER_KINDS as readonly string[]).includes(kind)) return rejectRequest("不支持的服务类型");

  const submittedKey = pickText(input.apiKey);
  const rotatedKey = submittedKey && !isMaskedApiKey(submittedKey) ? submittedKey : "";
  const effectiveKey = rotatedKey || (existing?.apiKey ?? "");
  const requestedBase = pickText(input.baseUrl);
  const effectiveBase = requestedBase || existing?.baseUrl || "";

  const scope = providerEndpointScope(effectiveBase || (kind === "deepseek" ? "https://api.deepseek.com" : ""));
  if (!effectiveKey && kind !== "demo" && kind !== "harness" && scope !== "local") {
    return rejectRequest("请先填写 API Key，再拉取模型列表");
  }
  if (requestedBase) {
    const addressProblem = providerBaseUrlError(requestedBase, kind);
    if (addressProblem) return rejectRequest(addressProblem);
  }
  const blocked = providerTransportRejection(effectiveBase, effectiveKey);
  if (blocked) return rejectRequest(blocked.message, 400, blocked.details);

  const storageChanged =
    normalizeBaseUrl(effectiveBase) !== normalizeBaseUrl(existing?.baseUrl ?? "") || kind !== existing?.kind;
  if (existing && !rotatedKey && storageChanged) {
    return rejectRequest("更换接口地址或服务类型需要重新填写 API Key");
  }

  const draftProvider = buildDraft(existing, kind, effectiveBase, effectiveKey);
  try {
    const discovered = await listProviderModels(draftProvider);
    return accept({
      models: discovered.models,
      endpoint: redactProviderEndpoint(discovered.endpoint),
      count: discovered.models.length,
      providerId: existing ? existing.id : null,
      kind,
      baseUrl: redactProviderEndpoint(draftProvider.baseUrl),
    });
  } catch (error) {
    if (error instanceof ProviderError) return rejectRequest(error.message, error.status);
    const fallbackMessage = error instanceof Error ? error.message : "拉取模型列表失败";
    return rejectRequest(redactProviderErrorText(fallbackMessage, draftProvider), 500);
  }
});
