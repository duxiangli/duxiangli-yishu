import path from "node:path";
import { bad, handle, ok } from "@/lib/api-utils";
import { getDbPath } from "@/lib/db";
import { resolveSyncConflict, syncBaselineDir, type ConflictResolutionAction } from "@/lib/sync/engine";
import { pickFields, readBody, type FieldSpec } from "@/app/api/_lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const RESOLVE_FIELDS: FieldSpec = { action: "str" };
const ACTIONS: ConflictResolutionAction[] = ["keep-local", "keep-remote", "use-merged", "copy-remote"];

export const POST = handle<{ file: string }>(async (request, { params }) => {
  const body = await readBody(request);
  const input = pickFields<{ action: string }>(body, RESOLVE_FIELDS);
  if (!input.action || !ACTIONS.includes(input.action as ConflictResolutionAction)) return bad("未知解决动作");
  const result = await resolveSyncConflict({
    baselineDir: syncBaselineDir(getDbPath()),
    file: params.file,
    action: input.action as ConflictResolutionAction,
  });
  if (!result.ok) return bad(result.error ?? "冲突解决失败");
  return ok(result);
});
