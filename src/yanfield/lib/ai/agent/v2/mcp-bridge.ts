/**
 * A-2 本地 stdio MCP 工具安全桥接（服务端专用，纳入 FORBIDDEN_BROWSER_FILES）：
 * - 冷启动或未开启 allowMcp 时 0 子进程、0 外链；
 * - 仅在用户显式启用并信任某 MCP Server 且会话勾选 allowMcp 时按需拉起；
 * - 统一命名空间 mcp__<serverId>__<toolName>，强制 10000ms 超时、4000 字符截断与写操作确认护栏。
 */
import { z } from "zod";
import { getMcpServers } from "@/lib/mcp/config";
import { mcpManager } from "@/lib/mcp/manager";
import type { AgentToolRegistry } from "./registry";
import type { AgentV2ToolDescriptor } from "./types";

const MCP_TOOL_TIMEOUT_MS = 10_000;
const WRITE_LIKE_MCP = /(?:write|create|delete|update|remove|append|move|rename|save|edit|patch|insert|drop|execute|run|shell|put|post|modify|upload|send|eval|exec|spawn|unlink|chmod|chown|install|deploy|publish)/i;

/**
 * 仅读取静态配置返回已配置 MCP 状态，绝不在 GET /api/ai/agent/tools 或冷启动时拉起子进程。
 */
export function getMcpBridgeStaticStatus(): {
  configuredServers: Array<{ id: string; name: string; enabled: boolean; trusted: boolean }>;
  activeSubprocesses: number;
} {
  const servers = getMcpServers();
  return {
    configuredServers: servers.map((s) => ({
      id: s.id,
      name: s.name,
      enabled: Boolean(s.enabled),
      trusted: Boolean(s.trusted),
    })),
    activeSubprocesses: 0,
  };
}

/**
 * 仅当 allowMcp === true 且存在已启用并信任的本地 MCP Server 时，按需注册为 mcp__<serverId>__<toolName>。
 */
export async function registerAuthorizedMcpTools(
  registry: AgentToolRegistry,
  allowMcp: boolean,
  signal?: AbortSignal,
): Promise<{ descriptors: AgentV2ToolDescriptor[]; connectedServerIds: string[] }> {
  if (!allowMcp) return { descriptors: [], connectedServerIds: [] };
  const servers = getMcpServers().filter((s) => s.enabled && s.trusted);
  if (servers.length === 0) return { descriptors: [], connectedServerIds: [] };

  const registered: AgentV2ToolDescriptor[] = [];
  const connectedServerIds: string[] = [];
  for (const server of servers) {
    signal?.throwIfAborted();
    try {
      const tools = await mcpManager.connect(server.id, signal);
      connectedServerIds.push(server.id);
      for (const tool of tools) {
        const namespaced = `mcp__${server.id}__${tool.name}`;
        const isWriteLike = WRITE_LIKE_MCP.test(tool.name);
        registry.register({
          name: namespaced,
          description: `[MCP:${server.name}] ${tool.description || tool.name}`,
          permission: isWriteLike ? "propose" : "read",
          source: "mcp",
          serverId: server.id,
          requiresConfirmation: isWriteLike,
          jsonSchema:
            tool.inputSchema && typeof tool.inputSchema === "object"
              ? (tool.inputSchema as Record<string, unknown>)
              : { type: "object", properties: {} },
          inputSchema: z.record(z.string(), z.unknown()),
          execute: async (args, ctx) => {
            const timeoutController = new AbortController();
            const timer = setTimeout(() => timeoutController.abort(), MCP_TOOL_TIMEOUT_MS);
            const onParentAbort = () => timeoutController.abort();
            ctx.signal?.addEventListener("abort", onParentAbort, { once: true });
            try {
              const res = await mcpManager.call(server.id, tool.name, args, timeoutController.signal);
              return {
                summary: `MCP ${server.name}/${tool.name} 返回 ${res.content.length} 字符`,
                text: res.content.slice(0, 4000),
              };
            } finally {
              clearTimeout(timer);
              ctx.signal?.removeEventListener("abort", onParentAbort);
            }
          },
        });
        registered.push({
          name: namespaced,
          description: `[MCP:${server.name}] ${tool.description || tool.name}`,
          permission: isWriteLike ? "propose" : "read",
          source: "mcp",
          serverId: server.id,
          requiresConfirmation: isWriteLike,
        });
      }
    } catch {
      /* 单个 MCP 不可用不影响内建工具运行 */
    }
  }
  return { descriptors: registered, connectedServerIds };
}

/**
 * 结束、中止或异常退出时彻底释放本次会话按需拉起的本地 stdio MCP 子进程，避免 Windows 残留孤儿进程。
 */
export async function cleanupAuthorizedMcpSessions(serverIds: readonly string[]): Promise<void> {
  if (!serverIds.length) return;
  await Promise.allSettled(serverIds.map((id) => mcpManager.disconnect(id)));
}
