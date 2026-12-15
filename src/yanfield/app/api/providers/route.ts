import { bad as reject, handle as route, ok as respond } from "@/lib/api-utils";
import { syncHarnessProviders as syncHarness } from "@/lib/ai/model-sync";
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

export const GET = route(async () => {
  const synchronised = await syncHarness();
  return respond({ items: synchronised.map(maskProvider) });
});

export const POST = route(async (request) => {
  const payload = await readBody(request);
  const displayName = requireString(payload, "name", "服务名称");
  if (!displayName) return reject("服务名称不能为空");
  const candidate = pickFields<ProviderConfig>(payload, PROVIDER_INPUT_SPEC);
  const kind = pickEnum(payload, "kind", PROVIDER_KINDS, "服务类型") ?? "deepseek";
  if (candidate.models !== undefined && modelsMalformed(candidate.models)) {
    return reject("models 格式不正确，应为 [{ id, label }] 数组");
  }
  if (candidate.baseUrl !== undefined) {
    const addressProblem = providerBaseUrlError(candidate.baseUrl, kind);
    if (addressProblem) return reject(addressProblem);
    const blocked = providerTransportRejection(candidate.baseUrl, candidate.apiKey ?? "");
    if (blocked) return reject(blocked.message, 400, blocked.details);
  }
  const saved = store.createProvider({ ...candidate, name: displayName, kind });
  return respond(maskProvider(saved), { status: 201 });
});
