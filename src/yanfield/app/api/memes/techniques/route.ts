import { ApiError, handle, ok } from "@/lib/api-utils"
import { readOptionalBody } from "@/app/api/_lib/http"
import * as repo from "@/lib/repo"
import { createMeme, listMemes } from "@/lib/memes/repo"
import { BUILTIN_CRAFT_NOTE, BUILTIN_CRAFT_SEEDS, BUILTIN_CRAFT_SOURCE } from "@/lib/memes/craft-seeds"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/**
 * 通用技法库：内置 15 条静态写作技法种子的列表与一键导入。
 *
 * 幂等去重键：scope === 'global' && source === '内置写作技法库' && phrase。
 * 字段映射（不改 Schema）：JSON 的 `adaptation`（写法要领长文本）写入现有 propagation_path 列
 * （与传播路径说明换行分隔），枚举 adaptation 固定为 "adapted"；fermentationStage 保持 NULL。
 */
export const GET = handle(async () => {
  return ok({
    note: BUILTIN_CRAFT_NOTE,
    source: BUILTIN_CRAFT_SOURCE,
    seeds: BUILTIN_CRAFT_SEEDS.map((seed) => ({
      seedId: seed.seedId,
      phrase: seed.phrase,
      category: seed.category,
      tone: seed.tone,
      tags: seed.tags,
      meaning: seed.propagationPath,
      usageContext: seed.craftNote,
      taxonomy: {
        sourceKind: seed.sourceKind,
        vitalityTier: seed.vitalityTier,
        audienceLayer: seed.audienceLayer,
        carrierForm: seed.carrierForm,
      },
    })),
  })
})

export const POST = handle(async (request) => {
  if (!repo.getSettings().memes.enabled) {
    throw new ApiError("梗库模块未启用，无法导入技法种子", 400)
  }
  // 允许空请求体：未指定 phrases 时默认导入全部 15 条内置静态种子
  const body = await readOptionalBody(request);
  const phrases = Array.isArray(body.phrases)
    ? body.phrases.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    : null;
  const wanted = phrases ? BUILTIN_CRAFT_SEEDS.filter((seed) => phrases.includes(seed.phrase)) : BUILTIN_CRAFT_SEEDS;
  if (!wanted.length) throw new ApiError("没有可导入的技法种子", 400);

  // 幂等去重：只认 scope=global + source=内置写作技法库 + phrase
  const existing = new Set(
    listMemes({})
      .filter((meme) => meme.novelId == null && meme.source === BUILTIN_CRAFT_SOURCE)
      .map((meme) => meme.phrase.trim()),
  );

  let imported = 0;
  let skipped = 0;
  for (const seed of wanted) {
    if (existing.has(seed.phrase)) {
      skipped += 1;
      continue;
    }
    createMeme({
      phrase: seed.phrase,
      category: seed.category,
      tags: [...seed.tags],
      tone: seed.tone,
      intensity: "medium",
      adaptation: "adapted",
      cooldownDays: 0,
      source: BUILTIN_CRAFT_SOURCE,
      enabled: body.enabled !== false,
      taxonomy: {
        sourceKind: seed.sourceKind,
        vitalityTier: seed.vitalityTier,
        audienceLayer: seed.audienceLayer,
        carrierForm: seed.carrierForm,
        triggerMechanisms: [...seed.triggerMechanisms],
        originEngine: seed.originEngine,
        allowedFactions: [...seed.allowedFactions],
        forbiddenFactions: [...seed.forbiddenFactions],
        // 写法要领与传播路径说明同列（换行分隔），不改 Schema
        propagationPath: `${seed.propagationPath}\n${seed.craftNote}`,
        literalTransparency: seed.literalTransparency,
        shellSwapReady: seed.shellSwapReady,
        fermentationStage: null,
      },
    });
    existing.add(seed.phrase);
    imported += 1;
  }
  return ok({ imported, skipped, total: BUILTIN_CRAFT_SEEDS.length })
})
