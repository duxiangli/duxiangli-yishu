import { handle, notFound, ok } from "@/lib/api-utils";
import * as repo from "@/lib/repo";
import { testProvider } from "@/lib/ai/provider";
import type { ProviderConfig } from "@/lib/types";
import { optionalString, readOptionalBody } from "@/app/api/_lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function resolveModel(requested: string | undefined, provider: ProviderConfig): string | undefined {
  const clean = requested?.trim();
  return clean || provider.models[0]?.id;
}

export const POST = handle<{ id: string }>(async (request, { params }) => {
  const provider = repo.getProvider(params.id);
  if (!provider) return notFound("模型服务不存在");

  const payload = await readOptionalBody(request);
  const model = resolveModel(optionalString(payload, "model"), provider);
  const outcome = await testProvider(provider, model);
  return ok(outcome);
});
