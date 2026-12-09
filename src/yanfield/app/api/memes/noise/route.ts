import { ApiError, handle, ok } from "@/lib/api-utils"
import { readOptionalBody } from "@/app/api/_lib/http"
import * as repo from "@/lib/repo"
import { previewMemeNoise, restoreMemeNoise, softDeleteMemeNoise } from "@/lib/memes/noise-cleanup"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/**
 * 存量热搜噪音的预检与一键软删（仅命中外部抓取噪音，绝不误伤用户手建词条）。
 * - GET  预检：只读统计 + 抽样，不改数据
 * - POST { action: "delete" }：软删除（写 deleted_at），返回删除时间戳供撤销
 * - POST { action: "restore", since }：撤销恢复
 */
export const GET = handle(async () => {
  if (!repo.getSettings().memes.enabled) {
    throw new ApiError("梗库模块未启用，无法执行噪音清理", 400)
  }
  return ok(previewMemeNoise())
})

export const POST = handle(async (request) => {
  if (!repo.getSettings().memes.enabled) {
    throw new ApiError("梗库模块未启用，无法执行噪音清理", 400)
  }
  const body = await readOptionalBody(request);
  if (body.action === "restore") {
    const since = typeof body.since === "string" ? body.since.trim() : "";
    if (!since) throw new ApiError("缺少撤销时间戳", 400);
    const restored = restoreMemeNoise(since);
    return ok({ restored, preview: previewMemeNoise() });
  }
  if (body.action === "delete") {
    const preview = previewMemeNoise();
    if (!preview.noiseCount) return ok({ deleted: 0, since: null, preview });
    const since = new Date().toISOString();
    const deleted = softDeleteMemeNoise();
    return ok({ deleted, since, preview: previewMemeNoise() });
  }
  throw new ApiError("action 仅支持 delete 或 restore", 400)
})
