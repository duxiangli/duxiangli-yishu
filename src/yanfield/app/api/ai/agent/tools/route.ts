import { handle, ok } from "@/lib/api-utils";
import { queryParam } from "@/app/api/_lib/http";
import { registerBuiltinWritingTools } from "@/lib/ai/agent/v2/builtin-tools";
import { getMcpBridgeStaticStatus } from "@/lib/ai/agent/v2/mcp-bridge";
import { AgentToolRegistry } from "@/lib/ai/agent/v2/registry";
import { AGENT_SKILLS, getAgentSkill, MEME_DIAGNOSTIC_TOOL } from "@/lib/ai/agent/v2/skills";
import * as repo from "@/lib/repo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 返回当前可用内建写作工具清单与本地 MCP 静态配置状态（冷启动与查询期间 0 子进程、0 外链）。
 * 梗库模块关闭时不暴露梗库诊断工具，避免前端与模型看到不可用能力。
 */
export const GET = handle(async (request) => {
  const skillId = queryParam(request, "skill");
  const registry = new AgentToolRegistry();
  registerBuiltinWritingTools(registry);
  const skill = skillId ? getAgentSkill(skillId) : undefined;
  const hiddenToolNames = repo.getSettings().memes.enabled ? undefined : new Set<string>([MEME_DIAGNOSTIC_TOOL]);
  const builtinTools = registry.listDescriptors(skill, hiddenToolNames);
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
