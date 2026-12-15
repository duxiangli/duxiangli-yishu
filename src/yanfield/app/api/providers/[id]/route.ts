import { bad as reject, handle as route, notFound as missing, ok as respond } from "@/lib/api-utils";
import * as store from "@/lib/repo";
import type { ProviderConfig } from "@/lib/types";
import { pickEnum, pickFields, readBody } from "@/app/api/_lib/http";
import {
  PROVIDER_INPUT_SPEC,
  PROVIDER_KINDS,
  isMaskedApiKey,
  maskProvider,
  modelsMalformed,
  normalizeBaseUrl,
  providerBaseUrlError,
  providerTransportRejection,
} from "@/app/api/_lib/providers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route<{ id: string }>(async (_request, { params }) => {
  const provider = store.getProvider(params.id);
  if (!provider) return missing("模型服务不存在");
  return respond(maskProvider(provider));
});

export const PATCH = route<{ id: string }>(async (request, { params }) => {
  const existing = store.getProvider(params.id);
  if (!existing) return missing("模型服务不存在");

  const payload = await readBody(request);
  const changes = pickFields<ProviderConfig>(payload, PROVIDER_INPUT_SPEC);
  const requestedKind = pickEnum(payload, "kind", PROVIDER_KINDS, "服务类型");
  if (requestedKind !== undefined) changes.kind = requestedKind;

  if (changes.name !== undefined) {
    const cleanName = changes.name.trim();
    if (!cleanName) return reject("服务名称不能为空");
    changes.name = cleanName;
  }
  if (changes.models !== undefined && modelsMalformed(changes.models)) {
    return reject("models 格式不正确，应为 [{ id, label }] 数组");
  }

  // 空串 / 掩码值代表「保持原密钥」；只有非掩码的新串才算轮换。
  let keyRotated = false;
  if (typeof changes.apiKey === "string") {
    const candidateKey = changes.apiKey.trim();
    if (candidateKey.length === 0 || isMaskedApiKey(candidateKey)) delete changes.apiKey;
    else keyRotated = true;
  }

  const targetKind = requestedKind ?? existing.kind;
  if (changes.baseUrl !== undefined) {
    const addressProblem = providerBaseUrlError(changes.baseUrl, targetKind);
    if (addressProblem) return reject(addressProblem);
  }
  const endpointChanged =
    (changes.baseUrl !== undefined && normalizeBaseUrl(changes.baseUrl) !== normalizeBaseUrl(existing.baseUrl)) ||
    targetKind !== existing.kind;
  if (endpointChanged && !keyRotated && existing.apiKey) {
    return reject("更换接口地址或服务类型需要重新填写 API Key");
  }

  const targetBase = changes.baseUrl ?? existing.baseUrl;
  const targetKey = keyRotated ? changes.apiKey ?? "" : existing.apiKey;
  const blocked = providerTransportRejection(targetBase, targetKey);
  if (blocked) return reject(blocked.message, 400, blocked.details);

  if (Object.keys(changes).length === 0) return respond(maskProvider(existing));
  return respond(maskProvider(store.updateProvider(params.id, changes)));
});

export const DELETE = route<{ id: string }>(async (_request, { params }) => {
  if (!store.getProvider(params.id)) return missing("模型服务不存在");
  store.deleteProvider(params.id);

  // 清理设置里指向已删除服务的默认模型引用，避免悬空 providerId。
  const settings = store.getSettings();
  let touched = false;
  const clearReference = (slot: { providerId: string | null; model: string }) => {
    if (slot.providerId !== params.id) return { ...slot };
    touched = true;
    return { providerId: null, model: "" };
  };
  const chat = clearReference(settings.models.chat);
  const prose = clearReference(settings.models.prose);
  if (touched) store.saveSettings({ models: { chat, prose } });

  return respond({ ok: true });
});
