import { ApiError, handle, ok } from "@/lib/api-utils"
import { readBody } from "@/app/api/_lib/http"
import * as repo from "@/lib/repo"
import { completeUnifiedJson } from "@/lib/ai/providers/router"
import {
  fallbackTranslateResult,
  parseTranslateJson,
  pickTranslateString,
  type MemeTranslateResult,
} from "@/lib/memes/translate"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/**
 * 拆壳留核无痕转译：把现代热梗 / 句式 / 外部热点转成符合目标时代与阵营语域的土著表达。
 *
 * 严格受 settings.memes.enabled 门控：关闭时直接 400，不发起任何模型调用。
 * 输出固定三段结构：①反差内核 ②2–3 个高字面透明度的土著替代方案 ③动作先行的首次埋设思路。
 * 模型不可用或解析失败时返回 source="fallback" 且 alternatives 为空，绝不编造词条。
 */
const SYSTEM_INSTRUCTION = [
  "你是历史/架空题材的「拆壳留核」转译助手。任务：把现代热梗、句式或外部热点，剥离现代词皮，只保留底层逻辑与反差内核，再换成符合目标时代与阵营语域、字面自洽度高的土著表达。",
  "硬性禁令：严禁现代短视频腔、严禁网络流行语、严禁括号注释、严禁「所谓XX是指」式硬科普下定义。",
  "替代方案必须让不熟悉原梗的读者仅凭字面就能读懂，且符合目标阵营的身份与说话方式。",
  "首次埋设思路必须是「动作先行、零旁白下定义」：只写人物做了什么、看了什么、谁的反应，绝不解释含义。",
  "严格输出 JSON，不要任何额外说明文字。结构：",
  '{"core":"剥离外壳后的底层逻辑/反差内核（1–2 句）","alternatives":[{"phrase":"土著替代词条","tone":"语气","note":"为何符合该语域且字面自洽"}],"firstSeed":"动作先行的首次埋设思路（1 段）"}',
  "alternatives 必须给 2–3 个；firstSeed 必须 1 段。",
].join("\n")

export const POST = handle(async (request) => {
  if (!repo.getSettings().memes.enabled) {
    throw new ApiError("梗库模块未启用，无法使用拆壳留核转译", 400)
  }
  const body = await readBody(request)
  const phrase = pickTranslateString(body.phrase, 60)
  const targetEra = pickTranslateString(body.targetEra, 40)
  const factionRegister = pickTranslateString(body.factionRegister, 80)
  if (!phrase) throw new ApiError("待转译的现代热梗或句式不能为空", 400)
  if (!targetEra) throw new ApiError("目标时代不能为空", 400)

  const userPrompt = [
    `待转译：${phrase}`,
    `目标时代：${targetEra}`,
    `目标阵营语域：${factionRegister || "未指定（按该时代市井通用语域处理）"}`,
  ].join("\n")

  try {
    const res = await completeUnifiedJson("utility", {
      systemStaticPrefix: SYSTEM_INSTRUCTION,
      messages: [{ role: "user", content: userPrompt }],
      temperature: 0.3,
      maxOutputTokens: 900,
      responseFormat: { type: "json_object" },
    })
    const parsed = parseTranslateJson(res.text)
    if (!parsed) return ok<MemeTranslateResult>(fallbackTranslateResult("模型输出未通过结构化校验"))
    return ok<MemeTranslateResult>({ ...parsed, source: "model" })
  } catch (error) {
    return ok<MemeTranslateResult>(
      fallbackTranslateResult(error instanceof Error ? error.message : "没有可用的模型档位"),
    )
  }
})
