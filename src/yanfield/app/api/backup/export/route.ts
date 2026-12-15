import { ApiError, handle, readJson } from "@/lib/api-utils";
import { BACKUP_EXTENSION } from "@/lib/backup-format";
import { createSnapshot, selectBackupBooks } from "@/lib/db/backup";
import { encodeBackupAsync } from "@/lib/db/backup-file";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface ExportRequest {
  scope?: unknown;
  novelIds?: unknown;
  password?: unknown;
  includeKeys?: unknown;
  preferences?: unknown;
}

interface ExportPlan {
  novelIds: string[] | null;
  includeKeys: boolean;
  password: string;
  preferences: unknown;
}

function planExport(input: ExportRequest | null): ExportPlan {
  if (input?.scope !== "all" && input?.scope !== "books") throw new ApiError("请选择备份范围");
  const novelIds = input.scope === "books" ? selectBackupBooks(input.novelIds) : null;
  const password = input.password ?? "";
  const includeKeys = input.includeKeys === true;
  const passwordInvalid =
    typeof password !== "string" ||
    password.length > 256 ||
    (Boolean(password) && (novelIds !== null || password.length < 8));
  if (passwordInvalid) throw new ApiError("加密备份密码需为 8 至 256 个字符");
  if (includeKeys && (input.scope !== "all" || !password)) {
    throw new ApiError("包含 API Key 的备份必须使用整库范围并设置密码");
  }
  return { novelIds, includeKeys, password: password as string, preferences: input.preferences };
}

function attachmentName(scope: string, createdAt: string): string {
  return `yanfield-${scope}-${createdAt.replace(/[:.]/g, "-")}${BACKUP_EXTENSION}`;
}

export const POST = handle(async (request) => {
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json") {
    throw new ApiError("需要 JSON 请求", 415);
  }
  const input = await readJson<ExportRequest | null>(request);
  const plan = planExport(input);
  try {
    const snapshot = await createSnapshot(plan.novelIds, plan.includeKeys, plan.preferences);
    const encoded = await encodeBackupAsync(snapshot, plan.password);
    return new Response(new Uint8Array(encoded), {
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": `attachment; filename="${attachmentName(snapshot.scope, snapshot.createdAt)}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError("无法生成备份，请稍后重试", 500);
  }
});
