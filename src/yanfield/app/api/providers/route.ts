import * as api from "@/lib/api-utils";
import * as modelSync from "@/lib/ai/model-sync";
import * as store from "@/lib/repo";
import type { ProviderConfig } from "@/lib/types";
import { pickEnum, pickFields, readBody, requireString } from "@/app/api/_lib/http";
import {
  PROVIDER_INPUT_SPEC,
  PROVIDER_KINDS,
  maskProvider,
  modelsMalformed,
  providerBaseUrlError,
  providerTransportRejection,
} from "@/app/api/_lib/providers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = api.handle(async () => {
  const synchronised = await modelSync.syncHarnessProviders();
  return api.ok({ items: synchronised.map(maskProvider) });
});

export const POST = api.handle(async (request) => {
  const payload = await readBody(request);
  const displayName = requireString(payload, "name", "服务名称");
  if (!displayName) return api.bad("服务名称不能为空");
  const candidate = pickFields<ProviderConfig>(payload, PROVIDER_INPUT_SPEC);
  const kind = pickEnum(payload, "kind", PROVIDER_KINDS, "服务类型") ?? "deepseek";
  if (candidate.models !== undefined && modelsMalformed(candidate.models)) {
    return api.bad("models 格式不正确，应为 [{ id, label }] 数组");
  }
  if (candidate.baseUrl !== undefined) {
    const addressProblem = providerBaseUrlError(candidate.baseUrl, kind);
    if (addressProblem) return api.bad(addressProblem);
    const blocked = providerTransportRejection(candidate.baseUrl, candidate.apiKey ?? "");
    if (blocked) return api.bad(blocked.message, 400, blocked.details);
  }
  const saved = store.createProvider({ ...candidate, name: displayName, kind });
  return api.ok(maskProvider(saved), { status: 201 });
});
