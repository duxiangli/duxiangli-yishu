import path from "node:path";
import { handle, ok } from "@/lib/api-utils";
import { getDbPath } from "@/lib/db";
import { listSyncConflicts, syncBaselineDir } from "@/lib/sync/engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** M3 同步冲突清单（数据目录 conflicts/，只回相对文件名）。 */
export const GET = handle(async () => ok({ items: listSyncConflicts(syncBaselineDir(getDbPath())) }));
