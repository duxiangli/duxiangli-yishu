/**
 * A-2 多步 ReAct 工具循环引擎（Plan-Write-Critic 闭环）：
 * - 严格保持 Zone A systemStaticPrefix 字节级稳定，不破坏 Anthropic/OpenAI/Gemini 前缀缓存；
 * - maxSteps（默认 6，可配 1-10）达上限自动切 toolChoice: "none" 强制收口；
 * - 连续 2 步完全相同 (name, canonicalArgs) 死循环熔断；
 * - AbortSignal 全链路穿透；
 * - 支持 Plan-Write-Critic（beat_plan -> approvedBeats -> draft -> critic_report）。
 * 服务端专用模块，纳入 scripts/check-arch.mjs FORBIDDEN_BROWSER_FILES。
 */
import { streamUnifiedCompletion } from "@/lib/ai/providers/router";
import type { UnifiedMessage, UnifiedToolCall } from "@/lib/ai/providers/types";
import * as repo from "@/lib/repo";
import { registerBuiltinWritingTools } from "./builtin-tools";
import { runConsistencyCritic } from "./critic";
import { cleanupAuthorizedMcpSessions, registerAuthorizedMcpTools } from "./mcp-bridge";
import { AgentToolRegistry } from "./registry";
import { getAgentSkill } from "./skills";
import type {
  AgentSkillId,
  BeatPlanItem,
  BeatPlanPayload,
  CriticReport,
  TextPatchProposal,
} from "./types";

export interface RunAgentV2Input {
  novelId: string;
  chapterId: string | null;
  skill?: AgentSkillId;
  message: string;
  selection?: string;
  history?: Array<{ role: "user" | "assistant"; content: string }>;
  castEntityIds?: string[];
  profileId?: string | null;
  enableBeatPlan?: boolean;
  approvedBeats?: BeatPlanItem[];
  enableCritic?: boolean;
  maxSteps?: number;
  allowMcp?: boolean;
  zoneAPrefix?: string;
  dynamicSystemContext?: string;
  signal?: AbortSignal;
}

export type AgentV2StreamEvent =
  | { type: "agent_step_start"; step: number; maxSteps: number; skill: AgentSkillId }
  | { type: "tool_call_start"; id: string; step: number; name: string; argsSummary: string }
  | {
      type: "tool_call_result";
      id: string;
      step: number;
      name: string;
      ok: boolean;
      summary: string;
      durationMs: number;
      errorCode?: string;
    }
  | { type: "beat_plan"; plan: BeatPlanPayload }
  | { type: "text_patch"; proposal: TextPatchProposal }
  | { type: "critic_report"; report: CriticReport }
  | { type: "reasoning_delta"; text: string }
  | { type: "text_delta"; text: string }
  | {
      type: "usage";
      inputTokens?: number;
      outputTokens?: number;
      cacheReadTokens?: number;
      cacheWriteTokens?: number;
      reasoningTokens?: number;
    }
  | { type: "done"; finishReason?: string; totalSteps: number };

function canonicalJson(obj: unknown): string {
  if (obj === null || typeof obj !== "object") return JSON.stringify(obj);
  if (Array.isArray(obj)) return `[${obj.map(canonicalJson).join(",")}]`;
  const keys = Object.keys(obj as Record<string, unknown>).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson((obj as Record<string, unknown>)[k])}`).join(",")}}`;
}

function summarizeArgs(args: Record<string, unknown>): string {
  const entries = Object.entries(args);
  if (!entries.length) return "{}";
  return entries
    .slice(0, 3)
    .map(([k, v]) => `${k}=${typeof v === "string" ? v.slice(0, 28) : JSON.stringify(v).slice(0, 28)}`)
    .join(", ");
}

function computeChapterSeq(novelId: string, chapterId: string | null): number {
  if (!chapterId) return 1;
  const chapters = repo.listChapters(novelId);
  const idx = chapters.findIndex((c) => c.id === chapterId);
  return idx >= 0 ? idx + 1 : Math.max(1, chapters.length);
}

export async function* runAgentV2Loop(input: RunAgentV2Input): AsyncGenerator<AgentV2StreamEvent> {
  const skill = getAgentSkill(input.skill);
  const maxSteps = Math.max(1, Math.min(10, Math.round(input.maxSteps ?? 6)));
  const allowMcp = input.allowMcp === true;
  const enableBeatPlan = input.enableBeatPlan ?? skill.defaultEnableBeatPlan;
  const enableCritic = input.enableCritic ?? skill.defaultEnableCritic;
  const currentChapterSeq = computeChapterSeq(input.novelId, input.chapterId);

  const registry = new AgentToolRegistry();
  registerBuiltinWritingTools(registry);
  let connectedMcpServers: string[] = [];
  if (allowMcp) {
    const mcpRes = await registerAuthorizedMcpTools(registry, true, input.signal);
    connectedMcpServers = mcpRes.connectedServerIds;
  }

  try {
  const toolDefs = registry.toUnifiedDefinitions(skill, allowMcp);
  const beatModeActive = enableBeatPlan && (!input.approvedBeats || input.approvedBeats.length === 0);

  // 动态系统后缀（绝不污染 Zone A systemStaticPrefix！）
  const dynamicParts: string[] = [
    skill.systemInstruction,
    input.dynamicSystemContext?.trim() || "",
  ];
  if (beatModeActive) {
    dynamicParts.push(
      "【写前节拍规划阶段】请先调用工具核查必要记忆与盲区，然后调用 propose_outline_beat 输出 3–5 步场次节拍（含参与者、核心冲突与禁泄密护栏），暂不输出完整章节正文。",
    );
  } else if (input.approvedBeats && input.approvedBeats.length > 0) {
    dynamicParts.push(
      `【作者已确认场次节拍】请严格按照以下节拍与禁泄密护栏生成正文：\n${JSON.stringify(input.approvedBeats)}`,
    );
  }
  const systemDynamicSuffix = dynamicParts.filter(Boolean).join("\n\n");

  const messages: UnifiedMessage[] = [];
  for (const h of (input.history ?? []).slice(-10)) {
    messages.push({ role: h.role, content: h.content });
  }
  const userTurn = [
    input.selection ? `【选中段落】\n${input.selection}` : "",
    input.message,
  ]
    .filter(Boolean)
    .join("\n\n");
  messages.push({ role: "user", content: userTurn });

  let lastToolSignature = "";
  let totalSteps = 0;
  let finalDraftText = "";
  let emittedBeatPlan: BeatPlanPayload | null = null;
  const proposedPatches: TextPatchProposal[] = [];

  for (let step = 1; step <= maxSteps; step += 1) {
    input.signal?.throwIfAborted();
    totalSteps = step;
    yield { type: "agent_step_start", step, maxSteps, skill: skill.id };

    const isFinalWrapUp = step >= maxSteps;
    const stepToolCalls: UnifiedToolCall[] = [];
    let stepText = "";

    for await (const ev of streamUnifiedCompletion(
      skill.role,
      {
        systemStaticPrefix: input.zoneAPrefix,
        systemDynamicSuffix,
        messages,
        tools: isFinalWrapUp ? undefined : toolDefs,
        toolChoice: isFinalWrapUp ? "none" : "auto",
        temperature: skill.readOnly ? 0.2 : 0.6,
        signal: input.signal,
      },
      input.profileId,
    )) {
      input.signal?.throwIfAborted();
      if (ev.type === "reasoning_delta") {
        yield { type: "reasoning_delta", text: ev.text };
      } else if (ev.type === "text_delta") {
        stepText += ev.text;
        yield { type: "text_delta", text: ev.text };
      } else if (ev.type === "tool_call") {
        stepToolCalls.push({ id: ev.id, name: ev.name, arguments: ev.arguments });
      } else if (ev.type === "usage") {
        yield ev;
      }
    }

    if (stepText) finalDraftText += stepText;

    // 若本轮无工具调用或已达 maxSteps 强制收口，结束循环
    if (stepToolCalls.length === 0 || isFinalWrapUp) {
      break;
    }

    messages.push({
      role: "assistant",
      content: stepText,
      toolCalls: stepToolCalls,
    });

    for (const tc of stepToolCalls) {
      input.signal?.throwIfAborted();
      const signature = `${tc.name}:${canonicalJson(tc.arguments)}`;
      const argsSummary = summarizeArgs(tc.arguments);
      yield { type: "tool_call_start", id: tc.id, step, name: tc.name, argsSummary };

      // 连续 2 步相同工具与入参死循环熔断
      if (signature === lastToolSignature) {
        const breakerMsg = `检测到连续重复调用相同工具与参数 (${tc.name})，已触发死循环熔断。请更换查证策略或直接基于已有结果给出最终回复。`;
        yield {
          type: "tool_call_result",
          id: tc.id,
          step,
          name: tc.name,
          ok: false,
          summary: "死循环熔断：已拦截重复调用",
          durationMs: 0,
          errorCode: "DEAD_LOOP_BREAKER",
        };
        messages.push({
          role: "tool",
          toolCallId: tc.id,
          toolName: tc.name,
          content: JSON.stringify({ error: breakerMsg }),
        });
        continue;
      }
      lastToolSignature = signature;

      let stepBeat: BeatPlanPayload | null = null;
      let stepPatch: TextPatchProposal | null = null;
      const outcome = await registry.invoke(tc.name, tc.arguments, skill, allowMcp, {
        novelId: input.novelId,
        chapterId: input.chapterId,
        currentChapterSeq,
        signal: input.signal,
        onBeatPlan: (plan) => {
          stepBeat = plan;
          emittedBeatPlan = plan;
        },
        onTextPatch: (patch) => {
          stepPatch = patch;
          proposedPatches.push(patch);
        },
      });

      yield {
        type: "tool_call_result",
        id: tc.id,
        step,
        name: tc.name,
        ok: outcome.ok,
        summary: outcome.summary,
        durationMs: outcome.durationMs,
        ...(outcome.errorCode ? { errorCode: outcome.errorCode } : {}),
      };

      if (stepBeat) {
        yield { type: "beat_plan", plan: stepBeat };
      }
      if (stepPatch) {
        yield { type: "text_patch", proposal: stepPatch };
      }

      messages.push({
        role: "tool",
        toolCallId: tc.id,
        toolName: tc.name,
        content: outcome.outputText,
      });
    }

    // 写前节拍模式下，一旦产出 beat_plan 即暂停等待作者编辑确认
    if (beatModeActive && emittedBeatPlan) {
      break;
    }
  }

  // 若开启节拍模式但模型未主动调 propose_outline_beat，兜底发出 1 份结构化节拍卡供作者确认
  if (beatModeActive && !emittedBeatPlan && finalDraftText.trim()) {
    const fallbackPlan: BeatPlanPayload = {
      beats: [
        {
          order: 1,
          goal: finalDraftText.trim().slice(0, 140),
          participants: [],
          conflict: "推进当前场景核心冲突",
          epistemicGuardrails: ["严禁泄露角色认知盲区（blindSpots）"],
        },
      ],
      openHooksToTouch: [],
    };
    yield { type: "beat_plan", plan: fallbackPlan };
  }

  // 写后一致性终审（仅写作/精修类技能且非节拍暂停态）
  if (
    enableCritic &&
    !beatModeActive &&
    (skill.id === "scene_writer" || skill.id === "character_polish") &&
    (finalDraftText.trim().length > 0 || proposedPatches.length > 0)
  ) {
    const combinedDraft = [
      finalDraftText,
      ...proposedPatches.map((p) => p.replacementText),
    ]
      .filter(Boolean)
      .join("\n\n");
    const report = runConsistencyCritic({
      novelId: input.novelId,
      chapterId: input.chapterId,
      currentChapterSeq,
      draftText: combinedDraft,
      castEntityIds: input.castEntityIds,
      proposedPatches,
    });
    yield { type: "critic_report", report };
  }

  yield { type: "done", finishReason: "stop", totalSteps };
  } finally {
    if (connectedMcpServers.length > 0) {
      await cleanupAuthorizedMcpSessions(connectedMcpServers);
    }
  }
}
