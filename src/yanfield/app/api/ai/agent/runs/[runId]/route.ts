import { handle, ok } from "@/lib/api-utils";
import { getAgentRunSnapshot } from "@/lib/ai/agent/background";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 受鉴权保护：返回最新运行快照，供移动端切回前台恢复进度条与审阅卡片。 */
export const GET = handle<{ runId: string }>(async (_request, { params }) => ok(getAgentRunSnapshot(params.runId)));
