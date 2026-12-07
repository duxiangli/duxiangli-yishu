import { handle, ok } from "@/lib/api-utils";
import { queryParam } from "@/app/api/_lib/http";
import { registerBuiltinWritingTools } from "@/lib/ai/agent/v2/builtin-tools";
import { getMcpBridgeStaticStatus } from "@/lib/ai/agent/v2/mcp-bridge";
import { AgentToolRegistry } from "@/lib/ai/agent/v2/registry";
import { AGENT_SKILLS, getAgentSkill } from "@/lib/ai/agent/v2/skills";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 返回当前可用内建写作工具清单与本地 MCP 静态配置状态（冷启动与查询期间 0 子进程、0 外链）。
 */
export const GET = handle(async (request) => {
  const skillId = queryParam(request, "skill");
  const registry = new AgentToolRegistry();
  registerBuiltinWritingTools(registry);
  const skill = skillId ? getAgentSkill(skillId) : undefined;
  const builtinTools = registry.listDescriptors(skill);
  const mcp = getMcpBridgeStaticStatus();

  return ok({
    skills: AGENT_SKILLS.map((s) => ({
      id: s.id,
      label: s.label,
      shortLabel: s.shortLabel,
      description: s.description,
      role: s.role,
      readOnly: s.readOnly,
      defaultEnableBeatPlan: s.defaultEnableBeatPlan,
      defaultEnableCritic: s.defaultEnableCritic,
    })),
    tools: builtinTools,
    mcp,
  });
});
