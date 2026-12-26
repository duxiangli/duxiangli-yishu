import path from "node:path";
import { version } from "@/package.json";
import type { SystemInfo } from "@/lib/types";
import * as api from "@/lib/api-utils";
import * as db from "@/lib/db";
import * as secretStore from "@/lib/secrets/store";
import * as providerCredentials from "@/lib/secrets/provider-credentials";
import * as folderOpener from "@/app/api/_lib/open-folder";
import { getAuthGuard } from "@/lib/server/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function readSystemSnapshot(): SystemInfo {
  const dbPath = db.getDbPath();
  const info: SystemInfo = {
    unrecoverableLegacyCredentials: providerCredentials.getUnrecoverableLegacyProviderIds().length,
    customDbPath: db.hasCustomDbPath(),
    dataDir: path.dirname(dbPath),
    dbPath,
    secretStorageMode: secretStore.getSecretStorageMode(),
    workspaceRevision: db.getWorkspaceRevision(),
    schemaVersion: db.SCHEMA_VERSION,
    version,
  };
  return info;
}

function requireJsonRequest(request: Request): void {
  const contentType = request.headers.get("content-type");
  if (!contentType?.includes("application/json")) {
    throw new api.ApiError("需要 JSON 请求", 415);
  }
}

async function revealDataDirectory(): Promise<{ opened: string }> {
  const info = readSystemSnapshot();
  try {
    await folderOpener.openFolder(info.dataDir);
  } catch {
    throw new api.ApiError(`无法在这台机器上打开文件夹，请手动前往：${info.dataDir}`, 500);
  }
  return { opened: info.dataDir };
}

export const GET = api.handle(async () => api.ok(readSystemSnapshot()));

export const POST = api.handle(async (request) => {
  if (getAuthGuard()?.authRequired === true) {
    throw new api.ApiError("远程模式下不允许打开宿主机目录", 403);
  }
  requireJsonRequest(request);
  const payload = (await request.json().catch(() => ({}))) as { action?: unknown };
  if (payload.action !== "open-data-dir") {
    throw new api.ApiError("不支持的操作");
  }
  const result = await revealDataDirectory();
  return api.ok(result);
});
