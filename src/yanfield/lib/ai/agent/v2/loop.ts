/**
 * A-2 / A-3 多步 ReAct 工具循环引擎（并发只读工具调度 + 跨轮压缩 + Playbook Zone A + 双层终审 + 逐节拍编排）：
 * - 严格保持 Zone A systemStaticPrefix 字节级稳定，不破坏 Anthropic/OpenAI/Gemini 前缀缓存；
 * - 同轮全只读工具受控并发执行（上限 4，Promise.allSettled），严格按原序写回消息与发射事件；
 * - 第 3 步及以上自动压缩倒数 2 轮之前的只读工具历史输出（<= 600 字符），严禁改动 Zone A；
 * - maxSteps（默认 6，可配 1-10）达上限自动切 toolChoice: "none" 强制收口；
 * - 连续 2 步完全相同 (name, canonicalArgs) 死循环熔断；
 * - AbortSignal 全链路穿透。
 * 服务端专用模块，纳入 scripts/check-arch.mjs FORBIDDEN_BROWSER_FILES。
 */
import { resolveProfileForRole, streamUnifiedCompletion } from "@/lib/ai/providers/router";
import type { UnifiedMessage, UnifiedToolCall } from "@/lib/ai/providers/types";
import * as repo from "@/lib/repo";
import { runBeatByBeatComposer } from "./beat-composer";
import { registerBuiltinWritingTools } from "./builtin-tools";
import { compactOlderToolMessages } from "./context-compactor";
import { runHybridCritic } from "./critic";
import { cleanupAuthorizedMcpSessions, registerAuthorizedMcpTools } from "./mcp-bridge";
import { appendPlaybookToZoneA, readBookAgentPlaybook } from "./playbook";
import { AgentToolRegistry, type ToolInvokeOutcome } from "./registry";
import { getAgentSkill } from "./skills";
import type {
  AgentSkillId,
  BeatPlanItem,
  BeatPlanPayload,
  CriticReport,
  MemoryPatchProposal,
  TextPatchProposal,
} from "./types";

const MAX_PARALLEL_READ_TOOLS = 4;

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
  composeMode?: "whole_chapter" | "beat_by_beat";
  enableCritic?: boolean;
  enableSemanticCritic?: boolean;
  povCharacterName?: string;
  maxSteps?: number;
  allowMcp?: boolean;
  zoneAPrefix?: string;
  dynamicSystemContext?: string;
  signal?: AbortSignal;
}

export type AgentV2StreamEvent =
  | { type: "agent_step_start"; step: number; maxSteps: number; skill: AgentSkillId }
  | {
      type: "tool_call_start";
      id: string;
      step: number;
      name: string;
      argsSummary: string;
      parallelGroupId?: string;
    }
  | {
      type: "tool_call_result";
      id: string;
      step: number;
      name: string;
      ok: boolean;
      summary: string;
      durationMs: number;
      errorCode?: string;
      parallelGroupId?: string;
    }
  | { type: "beat_plan"; plan: BeatPlanPayload }
  | {
      type: "beat_progress";
      beatIndex: number;
      totalBeats: number;
      status: "running" | "done" | "aborted";
      tier1IssuesCount: number;
    }
  | { type: "text_patch"; proposal: TextPatchProposal }
  | { type: "memory_patch_proposal"; proposal: MemoryPatchProposal }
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

async function runWithConcurrencyLimit<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<Array<PromiseSettledResult<R>>> {
  const results = new Array<PromiseSettledResult<R>>(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      try {
        const value = await worker(items[idx], idx);
        results[idx] = { status: "fulfilled", value };
      } catch (reason) {
        results[idx] = { status: "rejected", reason };
      }
    }
  });
  await Promise.all(runners);
  return results;
}

export async function* runAgentV2Loop(input: RunAgentV2Input): AsyncGenerator<AgentV2StreamEvent> {
  const skill = getAgentSkill(input.skill);
  const maxSteps = Math.max(1, Math.min(10, Math.round(input.maxSteps ?? 6)));
  const allowMcp = input.allowMcp === true;
  const enableBeatPlan = input.enableBeatPlan ?? skill.defaultEnableBeatPlan;
  const enableCritic = input.enableCritic ?? skill.defaultEnableCritic;
  const currentChapterSeq = computeChapterSeq(input.novelId, input.chapterId);

  // 本书编审手册 Playbook 稳态注入 Zone A（全循环保持字节级不变）
  const playbook = readBookAgentPlaybook(input.novelId);
  const stableZoneAPrefix = appendPlaybookToZoneA(input.zoneAPrefix, playbook);

  // A-3 逐节拍长章编排分支
  if (
    skill.id === "scene_writer" &&
    input.composeMode === "beat_by_beat" &&
    input.approvedBeats &&
    input.approvedBeats.length >= 2
  ) {
    for await (const ev of runBeatByBeatComposer({
      novelId: input.novelId,
      chapterId: input.chapterId,
      currentChapterSeq,
      message: input.message,
      selection: input.selection,
      approvedBeats: input.approvedBeats,
      profileId: input.profileId,
      zoneAPrefix: stableZoneAPrefix,
      dynamicSystemContext: [skill.systemInstruction, input.dynamicSystemContext?.trim() || ""]
        .filter(Boolean)
        .join("\n\n"),
      playbook,
      castEntityIds: input.castEntityIds,
      povCharacterName: input.povCharacterName,
      enableCritic,
      enableSemanticCritic: input.enableSemanticCritic,
      signal: input.signal,
    })) {
      yield ev;
    }
    return;
  }

  const registry = new AgentToolRegistry();
  registerBuiltinWritingTools(registry);
  let connectedMcpServers: string[] = [];
  if (allowMcp) {
    const mcpRes = await registerAuthorizedMcpTools(registry, true, input.signal);
    connectedMcpServers = mcpRes.connectedServerIds;
  }

  try {
    const toolDefs = registry.toUnifiedDefinitions(skill, allowMcp);
    const readOnlyToolNames = registry.listReadOnlyToolNames();
    const beatModeActive = enableBeatPlan && (!input.approvedBeats || input.approvedBeats.length === 0);

    // 动态系统后缀（绝不污染 Zone A systemStaticPrefix！）
    const dynamicParts: string[] = [
      skill.systemInstruction,
      "【输出规范】请高效合并只读查证（尽量并发调用），不要在调用工具前输出长篇过程旁白；查证完成后一次性输出用户要求的完整最终结果。",
      skill.readOnly || skill.id === "plot_architect"
        ? "【完整性要求】输出诊断、审计或规划建议时，每条建议必须完整写出【定位】与【改法】（或【问题】与【方案】），行文精炼直击要害，严禁在条目中间半句截断。"
        : "",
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
    let finalFinishReason = "stop";
    let emittedBeatPlan: BeatPlanPayload | null = null;
    const proposedPatches: TextPatchProposal[] = [];

    // 诊断/审计/规划类只读长报告提高输出 Token 下限（至少 8192，避免含推理 Token 时在条目中间被 max_tokens 截断）
    const resolvedProfile = resolveProfileForRole(skill.role, input.profileId);
    const reportMaxOutputTokens =
      skill.readOnly || skill.id === "plot_architect"
        ? Math.max(resolvedProfile?.profile.maxOutputTokens ?? 8192, 8192)
        : resolvedProfile?.profile.maxOutputTokens;

    for (let step = 1; step <= maxSteps; step += 1) {
      input.signal?.throwIfAborted();
      totalSteps = step;
      yield { type: "agent_step_start", step, maxSteps, skill: skill.id };

      // A-3 跨轮历史只读工具输出压缩（仅修改 messages，绝不改动 stableZoneAPrefix）
      compactOlderToolMessages(messages, step, readOnlyToolNames);

      const isFinalWrapUp = step >= maxSteps;
      const stepToolCalls: UnifiedToolCall[] = [];
      let stepText = "";
      let stepFinishReason: string | undefined;

      if (isFinalWrapUp && step > 1) {
        messages.push({
          role: "user",
          content:
            "【系统收口指令】本轮工具查证步数已达上限，工具已关闭。请立刻停止继续查证，不要再输出“继续读取/继续核对/继续查证”等过程性语句，直接基于以上已查证到的全部资料，完整输出用户要求的最终结果；每条建议必须完整写出【定位】与【改法】，不得在条目中间截断。",
        });
      }

      for await (const ev of streamUnifiedCompletion(
        skill.role,
        {
          systemStaticPrefix: stableZoneAPrefix,
          systemDynamicSuffix,
          messages,
          tools: isFinalWrapUp ? undefined : toolDefs,
          toolChoice: isFinalWrapUp ? "none" : "auto",
          maxOutputTokens: reportMaxOutputTokens,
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
          // 仅在最终收口步（工具已关闭）实时透传正文流；中间步骤先缓冲，防止工具调用前旁白污染最终结果
          if (isFinalWrapUp) {
            yield { type: "text_delta", text: ev.text };
          }
        } else if (ev.type === "tool_call") {
          stepToolCalls.push({ id: ev.id, name: ev.name, arguments: ev.arguments });
        } else if (ev.type === "usage") {
          yield ev;
        } else if (ev.type === "done" && ev.finishReason) {
          stepFinishReason = ev.finishReason;
        }
      }

      if (stepToolCalls.length === 0 || isFinalWrapUp) {
        if (!isFinalWrapUp && stepText) {
          yield { type: "text_delta", text: stepText };
        }
        finalDraftText = stepText;
        finalFinishReason = stepFinishReason || "stop";
        break;
      }

      // 中间工具调用步骤产生的过程说明（如“我先并行调取…”）只归入思考流，绝不污染最终正文/报告
      if (stepText.trim()) {
        yield { type: "reasoning_delta", text: `${stepText.trim()}\n` };
      }

      messages.push({
        role: "assistant",
        content: stepText,
        toolCalls: stepToolCalls,
      });

      const canRunInParallel =
        stepToolCalls.length > 1 &&
        stepToolCalls.every((tc) => registry.isReadOnlyTool(tc.name));

      if (canRunInParallel) {
        const parallelGroupId = `pg_s${step}`;
        const batchSignature = stepToolCalls
          .map((tc) => `${tc.name}:${canonicalJson(tc.arguments)}`)
          .join("|");
        const isDeadLoop = batchSignature === lastToolSignature;
        if (!isDeadLoop) lastToolSignature = batchSignature;

        for (const tc of stepToolCalls) {
          yield {
            type: "tool_call_start",
            id: tc.id,
            step,
            name: tc.name,
            argsSummary: summarizeArgs(tc.arguments),
            parallelGroupId,
          };
        }

        if (isDeadLoop) {
          for (const tc of stepToolCalls) {
            const breakerMsg = `检测到连续重复调用相同工具组 (${tc.name})，已触发死循环熔断。请直接基于已有结果给出最终回复。`;
            yield {
              type: "tool_call_result",
              id: tc.id,
              step,
              name: tc.name,
              ok: false,
              summary: "死循环熔断：已拦截重复调用",
              durationMs: 0,
              errorCode: "DEAD_LOOP_BREAKER",
              parallelGroupId,
            };
            messages.push({
              role: "tool",
              toolCallId: tc.id,
              toolName: tc.name,
              content: JSON.stringify({ error: breakerMsg }),
            });
          }
          continue;
        }

        const settled = await runWithConcurrencyLimit(
          stepToolCalls,
          MAX_PARALLEL_READ_TOOLS,
          async (tc) =>
            registry.invoke(tc.name, tc.arguments, skill, allowMcp, {
              novelId: input.novelId,
              chapterId: input.chapterId,
              currentChapterSeq,
              signal: input.signal,
            }),
        );

        // 严格按原始 tool_call 顺序发射事件与写回消息历史
        for (let idx = 0; idx < stepToolCalls.length; idx += 1) {
          const tc = stepToolCalls[idx];
          const res = settled[idx];
          const outcome: ToolInvokeOutcome =
            res.status === "fulfilled"
              ? res.value
              : {
                  ok: false,
                  errorCode: "TOOL_EXEC_ERROR",
                  outputText: JSON.stringify({
                    error: res.reason instanceof Error ? res.reason.message : String(res.reason),
                  }),
                  summary: `执行异常：${res.reason instanceof Error ? res.reason.message.slice(0, 60) : String(res.reason).slice(0, 60)}`,
                  durationMs: 0,
                };
          yield {
            type: "tool_call_result",
            id: tc.id,
            step,
            name: tc.name,
            ok: outcome.ok,
            summary: outcome.summary,
            durationMs: outcome.durationMs,
            ...(outcome.errorCode ? { errorCode: outcome.errorCode } : {}),
            parallelGroupId,
          };
          messages.push({
            role: "tool",
            toolCallId: tc.id,
            toolName: tc.name,
            content: outcome.outputText,
          });
        }
        continue;
      }

      // 串行执行路径（单工具调用或含 propose / 写敏感 MCP 工具）
      for (const tc of stepToolCalls) {
        input.signal?.throwIfAborted();
        const signature = `${tc.name}:${canonicalJson(tc.arguments)}`;
        const argsSummary = summarizeArgs(tc.arguments);
        yield { type: "tool_call_start", id: tc.id, step, name: tc.name, argsSummary };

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
        let stepMemoryPatch: MemoryPatchProposal | null = null;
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
          onMemoryPatch: (proposal) => {
            stepMemoryPatch = proposal;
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
        if (stepMemoryPatch) {
          yield { type: "memory_patch_proposal", proposal: stepMemoryPatch };
        }

        messages.push({
          role: "tool",
          toolCallId: tc.id,
          toolName: tc.name,
          content: outcome.outputText,
        });
      }

      if (beatModeActive && emittedBeatPlan) {
        break;
      }
    }

    // 写后双层一致性终审（Tier 1 必跑 + 可选 Tier 2 语义终审）
    if (enableCritic && !beatModeActive && (finalDraftText.trim() || proposedPatches.length > 0)) {
      const report = await runHybridCritic({
        novelId: input.novelId,
        chapterId: input.chapterId,
        currentChapterSeq,
        draftText: finalDraftText,
        castEntityIds: input.castEntityIds,
        proposedPatches,
        playbook,
        povCharacterName: input.povCharacterName,
        enableSemanticCritic: input.enableSemanticCritic,
        profileId: input.profileId,
        signal: input.signal,
      });
      yield { type: "critic_report", report };
    }

    yield { type: "done", finishReason: finalFinishReason, totalSteps };
  } finally {
    if (connectedMcpServers.length > 0) {
      await cleanupAuthorizedMcpSessions(connectedMcpServers);
    }
  }
}
