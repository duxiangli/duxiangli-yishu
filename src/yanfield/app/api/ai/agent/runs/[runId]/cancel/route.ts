import { handle, ok } from "@/lib/api-utils";
import { cancelBackgroundRun, getBackgroundRun } from "@/lib/ai/agent/background";
import { getRun } from "@/lib/ai/agent/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 受鉴权保护：显式停止是唯一会中断后台 run 的入口。 */
export const POST = handle<{ runId: string }>(async (_request, { params }) => {
  const runId = params.runId;
  const cancelled = cancelBackgroundRun(runId);
  // 任务不存在时抛 404；已结束或非本进程后台任务时无需中断
  if (!cancelled && !getBackgroundRun(runId)) getRun(runId);
  return ok({ ok: true, cancelled });
});
