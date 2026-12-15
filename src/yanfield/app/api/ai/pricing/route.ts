import { ApiError, handle, ok } from "@/lib/api-utils";
import * as repo from "@/lib/repo";
import { fetchOfficialPricing } from "@/lib/ai/official-pricing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type OfficialPricing = Awaited<ReturnType<typeof fetchOfficialPricing>>;

export const GET = handle(async () => {
  const { providerId, model } = repo.getSettings().models.chat;
  const provider = providerId ? repo.getProvider(providerId) : undefined;
  if (!provider || !model) throw new ApiError("请先选择默认模型", 400);

  let pricing: OfficialPricing;
  try {
    pricing = await fetchOfficialPricing(provider, model);
  } catch (failure) {
    const reason =
      failure instanceof Error ? failure.message : "官方单价获取失败，已有单价保持不变";
    throw new ApiError(reason, 502);
  }
  return ok(pricing);
});
