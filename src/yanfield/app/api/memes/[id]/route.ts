import { ApiError, handle, notFound, ok } from "@/lib/api-utils";
import { readBody } from "@/app/api/_lib/http";
import { setMemeLiveFlags } from "@/lib/memes/live-sync";
import type { MemeTaxonomyValues } from "@/lib/memes/taxonomy";
import * as memes from "@/lib/memes/repo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = handle<{ id: string }>(async (_request, { params }) => {
  const item = memes.getMeme(params.id);
  if (!item) return notFound("热梗不存在");
  return ok(item);
});

export const PATCH = handle<{ id: string }>(async (request, { params }) => {
  const body = await readBody(request);
  try {
    const taxonomyPatch = {
      sourceKind: body.sourceKind,
      vitalityTier: body.vitalityTier,
      triggerMechanisms: body.triggerMechanisms,
      carrierForm: body.carrierForm,
      audienceLayer: body.audienceLayer,
      originEngine: body.originEngine,
      allowedFactions: body.allowedFactions,
      forbiddenFactions: body.forbiddenFactions,
      propagationPath: body.propagationPath,
      literalTransparency: body.literalTransparency,
      shellSwapReady: body.shellSwapReady === undefined ? undefined : body.shellSwapReady === true,
    };
    const hasTaxonomyFields = Object.values(taxonomyPatch).some((value) => value !== undefined);
    const hasCoreFields =
      body.phrase !== undefined ||
      body.category !== undefined ||
      body.tags !== undefined ||
      body.tone !== undefined ||
      body.intensity !== undefined ||
      body.adaptation !== undefined ||
      body.cooldownDays !== undefined ||
      body.source !== undefined ||
      body.enabled !== undefined ||
      hasTaxonomyFields;
    let updated = hasCoreFields
      ? memes.updateMeme(params.id, {
          phrase: body.phrase === undefined ? undefined : String(body.phrase),
          category: body.category === undefined ? undefined : String(body.category),
          tags: body.tags,
          tone: body.tone === undefined ? undefined : String(body.tone),
          intensity: body.intensity,
          adaptation: body.adaptation,
          cooldownDays: body.cooldownDays,
          source: body.source,
          enabled: body.enabled === undefined ? undefined : body.enabled === true,
          // 发酵阶段不在此直接写入：必须走 /api/memes/[id]/fermentation 逐级推进
          ...(hasTaxonomyFields ? { taxonomy: taxonomyPatch as Partial<MemeTaxonomyValues> } : {}),
        })
      : memes.getMeme(params.id);
    if (!updated) return notFound("热梗不存在");
    if (
      typeof body.pinned === "boolean" ||
      typeof body.muted === "boolean" ||
      body.lifecycle === "active" ||
      body.lifecycle === "archived"
    ) {
      updated = setMemeLiveFlags(params.id, {
        pinned: typeof body.pinned === "boolean" ? body.pinned : undefined,
        muted: typeof body.muted === "boolean" ? body.muted : undefined,
        lifecycle: body.lifecycle === "active" || body.lifecycle === "archived" ? body.lifecycle : undefined,
      });
    }
    return ok(updated);
  } catch (error) {
    throw new ApiError(error instanceof Error ? error.message : "无法更新热梗", 400);
  }
});

export const DELETE = handle<{ id: string }>(async (_request, { params }) => {
  try {
    memes.softDeleteMeme(params.id);
    return ok({ deleted: true });
  } catch (error) {
    throw new ApiError(error instanceof Error ? error.message : "无法删除热梗", 400);
  }
});
