import { createHash } from "node:crypto"
import { ApiError, handle, ok } from "@/lib/api-utils"
import { MAX_BACKUP_FILE } from "@/lib/backup-format"
import { importSnapshot, previewDecodedBackup, previewSnapshot, readSnapshot, selectBackupBooks } from "@/lib/db/backup"
import { decodeBackupAsync, invalidBackup } from "@/lib/db/backup-file"
import { hasActiveAiStreams } from "../../ai/sse"
import { mcpManager } from "@/lib/mcp/manager"
import { tryAcquireWorkspaceMutationLock } from "@/lib/workspace/mutation-lock"

function workspaceBusy(child: "WORKSPACE_MUTATION_IN_PROGRESS" | "WORKSPACE_BUSY_AI_STREAM", path: string, message: string): ApiError {
  return new ApiError(message, 409, {
    code: "WORKSPACE_BUSY",
    errors: [{ code: child, path, message: child.toLowerCase().replaceAll("_", " ") }],
  })
}

export const POST = handle(async request => {
  // A custom header prevents a cross-origin page from submitting a backup as an HTML form.
  if (request.headers.get("x-yanfield-backup") !== "1" ||
    !request.headers.get("content-type")?.startsWith("multipart/form-data;")) {
    throw new ApiError("请选择易书备份文件", 415)
  }
  const form = await request.formData().catch(() => { throw invalidBackup() })
  const file = form.get("file")
  const password = form.get("password") ?? ""
  const mode = form.get("mode")
  if (!(file instanceof File) || !file.size || typeof password !== "string" || password.length > 256 ||
    (mode !== "preview" && mode !== "copy" && mode !== "restore")) throw invalidBackup()
  if (file.size > MAX_BACKUP_FILE) throw new ApiError("备份文件过大，请分批导出作品", 413)

  const buffer = Buffer.from(await file.arrayBuffer())
  const fingerprint = createHash("sha256").update(buffer).digest("hex")
  if (mode !== "preview" && form.get("fingerprint") !== fingerprint) {
    throw new ApiError("备份文件已变化，请重新预览", 409)
  }

  // Lock first. New AI streams check the same lock before starting, which closes
  // the check-idle -> close-database TOCTOU window.
  const lock = mode === "preview" ? null : tryAcquireWorkspaceMutationLock(`backup-${mode}`)
  if (mode !== "preview" && !lock) {
    throw workspaceBusy("WORKSPACE_MUTATION_IN_PROGRESS", "runtime.workspaceLock", "工作区正在恢复或回滚，请稍后再试")
  }
  try {
    const { value, encrypted } = await decodeBackupAsync(buffer, password)
    let snapshot: ReturnType<typeof readSnapshot>
    try {
      snapshot = readSnapshot(value, encrypted)
    } catch (error) {
      if (mode === "preview" && error instanceof ApiError && error.details && typeof error.details === "object" && "code" in error.details && String((error.details as { code?: unknown }).code).startsWith("BACKUP_")) {
        const fallback = previewDecodedBackup(value, encrypted, fingerprint)
        const details = error.details as { errors?: unknown }
        if (!fallback.blockingErrors.length && Array.isArray(details.errors)) {
          fallback.blockingErrors = details.errors as typeof fallback.blockingErrors
        }
        fallback.migratable = false
        fallback.assetSummary.verified = false
        return ok(fallback)
      }
      throw error
    }
    if (mode === "preview") return ok(previewSnapshot(snapshot, fingerprint))
    if (request.signal.aborted) throw new ApiError("备份导入已取消", 409)

    if (mode === "restore" && hasActiveAiStreams()) {
      throw workspaceBusy("WORKSPACE_BUSY_AI_STREAM", "runtime.aiStream", "AI 正在运行，请等待结束或停止任务后再恢复整库")
    }
    const ids = mode === "copy" ? selectBackupBooks(form.getAll("novelId")) : null
    await mcpManager.shutdown()
    return ok(await importSnapshot(snapshot, ids, file.name))
  } finally {
    lock?.release()
  }
})
