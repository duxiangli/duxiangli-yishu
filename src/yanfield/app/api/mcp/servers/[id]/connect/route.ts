import { ApiError, bad, handle, ok } from "@/lib/api-utils";
import { readBody } from "@/app/api/_lib/http";
import { isRemoteHubMode, mcpManager } from "@/lib/mcp/manager";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = handle<{ id: string }>(async (request, { params }) => {
  // 远程模式下连接 MCP = 在宿主机上执行配置里的命令，必须 403（DELETE 断连仍放行）
  if (isRemoteHubMode()) throw new ApiError("远程模式下不允许连接 MCP 服务", 403);
  const body = await readBody(request);
  if (body.confirm !== true) return bad("请先确认 MCP 命令与权限");
  const tools = await mcpManager.connect(params.id, request.signal);
  return ok({ tools, status: mcpManager.status(params.id) });
});
export const DELETE = handle<{ id: string }>(async (_request, { params }) => {
  await mcpManager.disconnect(params.id);
  return ok({ ok: true });
});
