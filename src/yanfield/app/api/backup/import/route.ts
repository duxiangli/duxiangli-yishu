import { createHash } from "node:crypto";
import { ApiError, handle, ok } from "@/lib/api-utils";
import { MAX_BACKUP_FILE } from "@/lib/backup-format";
import { importSnapshot, previewDecodedBackup, previewSnapshot, readSnapshot, selectBackupBooks } from "@/lib/db/backup";
import { decodeBackupAsync, invalidBackup } from "@/lib/db/backup-file";
import { hasActiveAiStreams } from "../../ai/sse";
import { mcpManager } from "@/lib/mcp/manager";
import { tryAcquireWorkspaceMutationLock } from "@/lib/workspace/mutation-lock";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type ImportMode = "preview" | "copy" | "restore";
type BusyChild = "WORKSPACE_MUTATION_IN_PROGRESS" | "WORKSPACE_BUSY_AI_STREAM";

const IMPORT_MODES: readonly string[] = ["preview", "copy", "restore"];

function workspaceBusy(child: BusyChild, path: string, message: string): ApiError {
  return new ApiError(message, 409, {
    code: "WORKSPACE_BUSY",
    errors: [{ code: child, path, message: child.toLowerCase().replaceAll("_", " ") }],
  });
}

function requireBackupRequestHeaders(request: Request): void {
  // 自定义请求头阻止跨站页面把备份当作 HTML 表单直接提交。
  const hasHeader = request.headers.get("x-yanfield-backup") === "1";
  const isMultipart = request.headers.get("content-type")?.startsWith("multipart/form-data;");
  if (!hasHeader || !isMultipart) throw new ApiError("请选择易书备份文件", 415);
}

interface ImportUpload {
  form: FormData;
  file: File;
  password: string;
  mode: ImportMode;
}

async function readImportUpload(request: Request): Promise<ImportUpload> {
  const form = await request.formData().catch(() => {
    throw invalidBackup();
  });
  const file = form.get("file");
  const password = form.get("password") ?? "";
  const mode = form.get("mode");
  const valid =
    file instanceof File &&
    file.size > 0 &&
    typeof password === "string" &&
    password.length <= 256 &&
    typeof mode === "string" &&
    IMPORT_MODES.includes(mode);
  if (!valid) throw invalidBackup();
  const uploadFile = file as File;
  if (uploadFile.size > MAX_BACKUP_FILE) throw new ApiError("备份文件过大，请分批导出作品", 413);
  return { form, file: uploadFile, password: password as string, mode: mode as ImportMode };
}

function backupErrorDetails(error: unknown): boolean {
  if (!(error instanceof ApiError) || !error.details || typeof error.details !== "object") return false;
  if (!("code" in error.details)) return false;
  return String((error.details as { code?: unknown }).code).startsWith("BACKUP_");
}

function degradedPreview(error: ApiError, value: unknown, encrypted: boolean, fingerprint: string) {
  const preview = previewDecodedBackup(value, encrypted, fingerprint);
  const details = error.details as { errors?: unknown };
  if (!preview.blockingErrors.length && Array.isArray(details.errors)) {
    preview.blockingErrors = details.errors as typeof preview.blockingErrors;
  }
  preview.migratable = false;
  preview.assetSummary.verified = false;
  return preview;
}

async function executeImport(request: Request, upload: ImportUpload): Promise<Response> {
  const { form, file, password, mode } = upload;
  const buffer = Buffer.from(await file.arrayBuffer());
  const fingerprint = createHash("sha256").update(buffer).digest("hex");
  if (mode !== "preview" && form.get("fingerprint") !== fingerprint) {
    throw new ApiError("备份文件已变化，请重新预览", 409);
  }

  // 先抢锁再停流/关库：新 AI 流也会检查同一把锁，闭合「检查空闲 → 关闭数据库」的窗口。
  const lock = mode === "preview" ? null : tryAcquireWorkspaceMutationLock(`backup-${mode}`);
  if (mode !== "preview" && !lock) {
    throw workspaceBusy(
      "WORKSPACE_MUTATION_IN_PROGRESS",
      "runtime.workspaceLock",
      "工作区正在恢复或回滚，请稍后再试",
    );
  }
  try {
    const decoded = await decodeBackupAsync(buffer, password);
    let snapshot: ReturnType<typeof readSnapshot>;
    try {
      snapshot = readSnapshot(decoded.value, decoded.encrypted);
    } catch (error) {
      if (mode === "preview" && backupErrorDetails(error)) {
        return ok(degradedPreview(error as ApiError, decoded.value, decoded.encrypted, fingerprint));
      }
      throw error;
    }
    if (mode === "preview") return ok(previewSnapshot(snapshot, fingerprint));
    if (request.signal.aborted) throw new ApiError("备份导入已取消", 409);
    if (mode === "restore" && hasActiveAiStreams()) {
      throw workspaceBusy(
        "WORKSPACE_BUSY_AI_STREAM",
        "runtime.aiStream",
        "AI 正在运行，请等待结束或停止任务后再恢复整库",
      );
    }
    const targets = mode === "copy" ? selectBackupBooks(form.getAll("novelId")) : null;
    await mcpManager.shutdown();
    return ok(await importSnapshot(snapshot, targets, file.name));
  } finally {
    lock?.release();
  }
}

export const POST = handle(async (request) => {
  requireBackupRequestHeaders(request);
  const upload = await readImportUpload(request);
  return executeImport(request, upload);
});
