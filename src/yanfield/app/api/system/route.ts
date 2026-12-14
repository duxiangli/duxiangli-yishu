import path from "node:path";
import { version } from "@/package.json";
import type { SystemInfo } from "@/lib/types";
import { ApiError, handle, ok } from "@/lib/api-utils";
import { getDbPath, getWorkspaceRevision, hasCustomDbPath, SCHEMA_VERSION } from "@/lib/db";
import { getSecretStorageMode } from "@/lib/secrets/store";
import { getUnrecoverableLegacyProviderIds } from "@/lib/secrets/provider-credentials";
import { openFolder } from "@/app/api/_lib/open-folder";
import { getAuthGuard } from "@/lib/server/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function systemInfo(): SystemInfo {
  const dbPath = getDbPath();
  return {
    version,
    schemaVersion: SCHEMA_VERSION,
    workspaceRevision: getWorkspaceRevision(),
    secretStorageMode: getSecretStorageMode(),
    dbPath,
    dataDir: path.dirname(dbPath),
    customDbPath: hasCustomDbPath(),
    unrecoverableLegacyCredentials: getUnrecoverableLegacyProviderIds().length,
  };
}

export const GET = handle(async () => ok(systemInfo()));

export const POST = handle(async (request) => {
  // 远程模式下「打开宿主机目录」等于把容器/宿主文件系统操作权交给公网请求，必须 403。
  // GET /api/system 保持放行：设置页要读版本、schema 与数据目录信息。
  if (getAuthGuard()?.authRequired === true) throw new ApiError("远程模式下不允许打开宿主机目录", 403);
  // 只接受 JSON：跨站网页发不出不经 CORS 预检的 JSON 请求，避免被外部页面随意触发。
  if (!request.headers.get("content-type")?.includes("application/json")) {
    throw new ApiError("需要 JSON 请求", 415);
  }
  const body = (await request.json().catch(() => ({}))) as { action?: unknown };
  if (body.action !== "open-data-dir") throw new ApiError("不支持的操作");
  const { dataDir } = systemInfo();
  try {
    await openFolder(dataDir);
  } catch {
    throw new ApiError(`无法在这台机器上打开文件夹，请手动前往：${dataDir}`, 500);
  }
  return ok({ opened: dataDir });
});
