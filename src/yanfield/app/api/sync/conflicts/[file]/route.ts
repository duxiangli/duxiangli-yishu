import path from "node:path";
import { handle, notFound, ok } from "@/lib/api-utils";
import { getDbPath } from "@/lib/db";
import { readSyncConflict, syncBaselineDir } from "@/lib/sync/engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = handle<{ file: string }>(async (_request, { params }) => {
  const artifact = readSyncConflict(syncBaselineDir(getDbPath()), params.file);
  if (!artifact) return notFound("冲突工件不存在");
  return ok(artifact);
});
