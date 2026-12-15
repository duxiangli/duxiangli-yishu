import { ApiError, handle, ok } from "@/lib/api-utils";
import { readBody, requireQueryParam } from "@/app/api/_lib/http";
import { getRun, saveRun, withAgentLinkTitles } from "@/lib/ai/agent/store";
import type { AgentRun } from "@/lib/ai/agent/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function assertOwnedRun(run: AgentRun, novelId: unknown): void {
  if (run.novelId !== novelId) throw new ApiError("任务不属于该作品", 404);
}

export const GET = handle<{ id: string }>(async (request, { params }) => {
  const novelId = requireQueryParam(request, "novelId", "作品");
  const run = getRun(params.id);
  assertOwnedRun(run, novelId);
  return ok(withAgentLinkTitles(run));
});

export const PATCH = handle<{ id: string }>(async (request, { params }) => {
  const body = await readBody(request);
  const run = getRun(params.id);
  const { novelId, op, changeId } = body;
  if (typeof novelId !== "string") throw new ApiError("任务不属于该作品", 404);
  assertOwnedRun(run, novelId);
  if (run.status === "running") throw new ApiError("任务仍在运行", 409);
  if (op !== "reject") throw new ApiError("不支持的操作", 400);
  const pending = run.changes.find((item) => item.id === changeId && item.state === "pending");
  if (!pending) throw new ApiError("待确认改动不存在", 409);
  pending.state = "rejected";
  saveRun(run);
  return ok(run);
});
