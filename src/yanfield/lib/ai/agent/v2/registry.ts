/**
 * A-2 确定性写作工具注册表（Zod 入参校验、输出截断 <= 4000 字符、技能白名单与权限拦截）。
 * 服务端专用模块，纳入 scripts/check-arch.mjs FORBIDDEN_BROWSER_FILES。
 */
import type { z } from "zod";
import type { UnifiedToolDefinition } from "@/lib/ai/providers/types";
import type {
  AgentSkillSpec,
  AgentToolPermission,
  AgentV2ToolDescriptor,
  BeatPlanPayload,
  MemoryPatchProposal,
  TextPatchProposal,
} from "./types";

export const MAX_TOOL_OUTPUT_CHARS = 4000;

export interface AgentToolExecutionContext {
  novelId: string;
  chapterId: string | null;
  currentChapterSeq: number;
  patchOnly?: boolean;
  signal?: AbortSignal;
  onBeatPlan?: (plan: BeatPlanPayload) => void;
  onTextPatch?: (patch: TextPatchProposal) => void;
  onMemoryPatch?: (proposal: MemoryPatchProposal) => void;
}

export class AgentToolError extends Error {
  readonly errorCode: string;

  constructor(errorCode: string, message: string) {
    super(message);
    this.name = "AgentToolError";
    this.errorCode = errorCode;
  }
}

export interface RegisteredAgentTool<TInput = Record<string, unknown>> {
  name: string;
  description: string;
  permission: AgentToolPermission;
  source: "builtin" | "mcp";
  serverId?: string;
  requiresConfirmation?: boolean;
  jsonSchema: Record<string, unknown>;
  inputSchema: z.ZodType<TInput>;
  execute: (args: TInput, ctx: AgentToolExecutionContext) => Promise<unknown> | unknown;
}

export interface ToolInvokeOutcome {
  ok: boolean;
  outputText: string;
  summary: string;
  durationMs: number;
  errorCode?: string;
}

function truncateToolOutput(raw: string, maxChars = MAX_TOOL_OUTPUT_CHARS): string {
  if (raw.length <= maxChars) return raw;
  return `${raw.slice(0, maxChars - 36)}\n...[已截断，原长 ${raw.length} 字符]`;
}

export class AgentToolRegistry {
  private readonly tools = new Map<string, RegisteredAgentTool>();

  register<TInput>(tool: RegisteredAgentTool<TInput>): void {
    this.tools.set(tool.name, tool as RegisteredAgentTool);
  }

  get(name: string): RegisteredAgentTool | undefined {
    return this.tools.get(name);
  }

  isReadOnlyTool(name: string): boolean {
    const tool = this.tools.get(name);
    return Boolean(tool && tool.permission === "read" && !tool.requiresConfirmation);
  }

  listReadOnlyToolNames(): Set<string> {
    const set = new Set<string>();
    for (const tool of this.tools.values()) {
      if (tool.permission === "read" && !tool.requiresConfirmation) set.add(tool.name);
    }
    return set;
  }

  listDescriptors(skill?: AgentSkillSpec, hiddenToolNames?: ReadonlySet<string>): AgentV2ToolDescriptor[] {
    const allowed = skill ? new Set(skill.allowedTools) : null;
    const out: AgentV2ToolDescriptor[] = [];
    for (const tool of this.tools.values()) {
      if (hiddenToolNames?.has(tool.name)) continue;
      if (allowed && tool.source === "builtin" && !allowed.has(tool.name)) continue;
      if (skill?.readOnly && tool.permission !== "read") continue;
      out.push({
        name: tool.name,
        description: tool.description,
        permission: tool.permission,
        source: tool.source,
        ...(tool.serverId ? { serverId: tool.serverId } : {}),
        ...(tool.requiresConfirmation ? { requiresConfirmation: true } : {}),
      });
    }
    return out;
  }

  toUnifiedDefinitions(skill: AgentSkillSpec, allowMcp: boolean, hiddenToolNames?: ReadonlySet<string>): UnifiedToolDefinition[] {
    const allowed = new Set(skill.allowedTools);
    const out: UnifiedToolDefinition[] = [];
    for (const tool of this.tools.values()) {
      // 门控隐藏：模块关闭时不得把工具 schema 发给模型（省 token，且避免白耗总工具调用配额）
      if (hiddenToolNames?.has(tool.name)) continue;
      if (tool.source === "mcp" && !allowMcp) continue;
      if (tool.source === "builtin" && !allowed.has(tool.name)) continue;
      if (skill.readOnly && tool.permission !== "read") continue;
      out.push({
        name: tool.name,
        description: tool.description,
        parameters: tool.jsonSchema,
      });
    }
    return out;
  }

  async invoke(
    name: string,
    rawArgs: Record<string, unknown>,
    skill: AgentSkillSpec,
    allowMcp: boolean,
    ctx: AgentToolExecutionContext,
  ): Promise<ToolInvokeOutcome> {
    const started = Date.now();
    ctx.signal?.throwIfAborted();

    const tool = this.tools.get(name);
    if (!tool) {
      return {
        ok: false,
        errorCode: "TOOL_NOT_FOUND",
        outputText: JSON.stringify({ error: `未找到工具: ${name}` }),
        summary: `工具 ${name} 不存在`,
        durationMs: Date.now() - started,
      };
    }

    // 权限与技能白名单强拦截（绝不允许只读技能如 continuity_auditor 越权调用 propose_text_patch）
    if (skill.readOnly && tool.permission !== "read") {
      return {
        ok: false,
        errorCode: "PERMISSION_DENIED",
        outputText: JSON.stringify({
          error: `当前技能「${skill.label}」为严格只读模式，禁止调用写入/提案类工具 ${name}`,
        }),
        summary: `权限拦截：只读技能禁止 ${name}`,
        durationMs: Date.now() - started,
      };
    }

    if (tool.source === "builtin" && !skill.allowedTools.includes(tool.name)) {
      return {
        ok: false,
        errorCode: "TOOL_NOT_ALLOWED",
        outputText: JSON.stringify({
          error: `当前技能「${skill.label}」未授权使用工具 ${name}`,
        }),
        summary: `白名单拦截：${name}`,
        durationMs: Date.now() - started,
      };
    }

    if (tool.source === "mcp" && !allowMcp) {
      return {
        ok: false,
        errorCode: "MCP_NOT_AUTHORIZED",
        outputText: JSON.stringify({ error: "当前会话未授权使用外部 MCP 工具" }),
        summary: `未授权 MCP：${name}`,
        durationMs: Date.now() - started,
      };
    }

    if (tool.requiresConfirmation) {
      return {
        ok: false,
        errorCode: "CONFIRMATION_REQUIRED",
        outputText: JSON.stringify({
          error: `外部工具 ${name} 涉及写操作或副作用，需要作者显式确认后方可执行`,
        }),
        summary: `需作者确认：${name}`,
        durationMs: Date.now() - started,
      };
    }

    const parsed = tool.inputSchema.safeParse(rawArgs ?? {});
    if (!parsed.success) {
      const msg = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
      return {
        ok: false,
        errorCode: "INVALID_TOOL_ARGS",
        outputText: JSON.stringify({ error: `工具 ${name} 入参校验失败: ${msg}` }),
        summary: `参数无效：${msg.slice(0, 60)}`,
        durationMs: Date.now() - started,
      };
    }

    try {
      const result = await tool.execute(parsed.data, ctx);
      ctx.signal?.throwIfAborted();
      const rawJson = typeof result === "string" ? result : JSON.stringify(result);
      const outputText = truncateToolOutput(rawJson);
      const summary =
        typeof result === "object" && result && "summary" in result && typeof (result as { summary?: unknown }).summary === "string"
          ? String((result as { summary: string }).summary).slice(0, 100)
          : `${name} 返回 ${outputText.length} 字符`;
      return {
        ok: true,
        outputText,
        summary,
        durationMs: Date.now() - started,
      };
    } catch (err) {
      if (ctx.signal?.aborted) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      const errorCode = err instanceof AgentToolError ? err.errorCode : "TOOL_EXECUTION_ERROR";
      return {
        ok: false,
        errorCode,
        outputText: JSON.stringify({ error: msg }),
        summary: `执行失败：${msg.slice(0, 80)}`,
        durationMs: Date.now() - started,
      };
    }
  }
}
