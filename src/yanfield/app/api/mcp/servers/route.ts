import { ApiError, bad, handle, ok } from "@/lib/api-utils";
import { readBody } from "@/app/api/_lib/http";
import { getMcpServers, saveMcpServers } from "@/lib/mcp/config";
import { isRemoteHubMode, mcpManager } from "@/lib/mcp/manager";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = handle(async () => ok({ items: getMcpServers(), statuses: getMcpServers().map((server) => mcpManager.status(server.id)) }));
export const PUT = handle(async (request) => {
  // 远程模式下写 MCP 配置 = 往宿主机投放任意可执行文件，必须 403（GET 仍放行，设置页要读）
  if (isRemoteHubMode()) throw new ApiError("远程模式下不允许配置 MCP 服务", 403);
  const body = await readBody(request);
  if (!Array.isArray(body.servers) || body.servers.length > 20) return bad("MCP 配置格式无效");
  await mcpManager.shutdown();
  return ok({ items: saveMcpServers(body.servers) });
});
