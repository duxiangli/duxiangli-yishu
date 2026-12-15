import path from "node:path";
import { version as appVersion } from "@/package.json";
import type { SystemInfo as SystemSnapshot } from "@/lib/types";
import { ApiError as HttpError, handle as route, ok as respond } from "@/lib/api-utils";
import {
  getDbPath as locateDb,
  getWorkspaceRevision as readRevision,
  hasCustomDbPath as usesCustomPath,
  SCHEMA_VERSION as CURRENT_SCHEMA,
} from "@/lib/db";
import { getSecretStorageMode as readSecretMode } from "@/lib/secrets/store";
import { getUnrecoverableLegacyProviderIds as readUnrecoverableIds } from "@/lib/secrets/provider-credentials";
import { openFolder as launchFolder } from "@/app/api/_lib/open-folder";
import { getAuthGuard } from "@/lib/server/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function collectSystemInfo(): SystemSnapshot {
  const location = locateDb();
  const snapshot: SystemSnapshot = {
    version: appVersion,
    schemaVersion: CURRENT_SCHEMA,
    workspaceRevision: readRevision(),
    secretStorageMode: readSecretMode(),
    dbPath: location,
    dataDir: path.dirname(location),
    customDbPath: usesCustomPath(),
    unrecoverableLegacyCredentials: readUnrecoverableIds().length,
  };
  return snapshot;
}

function assertJsonBody(request: Request): void {
  // 只接受 JSON 头：跨站表单发不出不经 CORS 预检的 JSON 请求。
  const contentType = request.headers.get("content-type");
  if (!contentType?.includes("application/json")) throw new HttpError("需要 JSON 请求", 415);
}

async function openDataDirectory(): Promise<{ opened: string }> {
  const { dataDir } = collectSystemInfo();
  try {
    await launchFolder(dataDir);
  } catch {
    throw new HttpError(`无法在这台机器上打开文件夹，请手动前往：${dataDir}`, 500);
  }
  return { opened: dataDir };
}

export const GET = route(async () => respond(collectSystemInfo()));

export const POST = route(async (request) => {
  // 远程模式下不允许把宿主目录操作权交给公网请求。
  if (getAuthGuard()?.authRequired === true) {
    throw new HttpError("远程模式下不允许打开宿主机目录", 403);
  }
  assertJsonBody(request);
  const input = (await request.json().catch(() => ({}))) as { action?: unknown };
  if (input.action !== "open-data-dir") throw new HttpError("不支持的操作");
  return respond(await openDataDirectory());
});
