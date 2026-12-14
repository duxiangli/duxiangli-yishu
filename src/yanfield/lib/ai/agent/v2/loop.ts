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
import {
  compactOlderToolMessages,
  MAX_SINGLE_TOOL_RESULT_CHARS,
  truncateToolMessageForContext,
} from "./context-compactor";
import { runHybridCritic } from "./critic";
import { cleanupAuthorizedMcpSessions, registerAuthorizedMcpTools } from "./mcp-bridge";
import { appendPlaybookToZoneA, readBookAgentPlaybook } from "./playbook";
import { AgentToolRegistry, type ToolInvokeOutcome } from "./registry";
import { getAgentSkill, MEME_DIAGNOSTIC_TOOL } from "./skills";
import type {
  AgentSkillId,
  BeatPlanItem,
  BeatPlanPayload,
  CriticReport,
  MemoryPatchProposal,
  TextPatchProposal,
} from "./types";

const MAX_PARALLEL_READ_TOOLS = 4;
export const DEFAULT_MAX_TOTAL_TOOL_CALLS = 12;
export const PATCH_COMMIT_RESERVED_STEPS = 2;
const PATCH_COMMIT_TOOL_NAMES = new Set(["propose_text_patch", "propose_memory_patch"]);

function isReasoningCapableProfile(profile?: { model: string; capabilities?: { reasoning?: boolean } } | null): boolean {
  if (!profile) return false;
  if (profile.capabilities?.reasoning) return true;
  return /(?:reasoner|r1\b|thinking|\bo[134](?:-|$))/i.test(profile.model);
}

function knownModelOutputHardCap(model: string): number | undefined {
  if (/^deepseek-chat(?:-|$)/i.test(model)) return 8192;
  if (/^deepseek-reasoner(?:-|$)/i.test(model)) return 65536;
  return undefined;
}

export function computeAgentMaxOutputTokens(
  skill: { readOnly: boolean; id: AgentSkillId },
  profile?: { model: string; maxOutputTokens: number; contextWindow: number; capabilities?: { reasoning?: boolean } } | null,
): number | undefined {
  if (!profile) {
    return skill.readOnly || skill.id === "plot_architect" ? 8192 : undefined;
  }
  const hasExplicitProfileCap = typeof profile.maxOutputTokens === "number" && profile.maxOutputTokens > 0;
  const knownCap = knownModelOutputHardCap(profile.model);
  const windowHalf = profile.contextWindow > 0 ? Math.max(4096, Math.floor(profile.contextWindow * 0.5)) : Number.POSITIVE_INFINITY;

  if (!skill.readOnly && skill.id !== "plot_architect") {
    if (!hasExplicitProfileCap) return undefined;
    return Math.min(profile.maxOutputTokens, knownCap ?? Number.POSITIVE_INFINITY, windowHalf);
  }

  const reasoning = isReasoningCapableProfile(profile);
  const hardCeiling = reasoning ? 32768 : 16384;
  // 若用户在档位里显式配置了 maxOutputTokens，严格尊重其上限（绝不反向抬高触发上游 400）；仅未配置时按推理/普通模型给默认充足预算
  const desired = hasExplicitProfileCap ? profile.maxOutputTokens : (reasoning ? 16384 : 8192);
  return Math.min(desired, knownCap ?? hardCeiling, hardCeiling, windowHalf);
}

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
  /** 单次运行允许的总工具调用硬预算（默认 12，防止多轮并发累计 20+ 次撑爆上下文） */
  maxTotalToolCalls?: number;
  /** 单条工具返回写入对话上下文的硬字符上限（默认只读技能 2400，写作技能 3200） */
  maxSingleToolResultChars?: number;
  /** 仅允许通过 propose_text_patch 产出正文补丁（按诊断修改模式）：只读查证受独立上限约束，绝不因读操作挤占补丁配额 */
  patchOnly?: boolean;
  /** 跳过只读查证阶段，首步即进入专属补丁提交阶段（仅开放 propose_text_patch / propose_memory_patch） */
  skipReadTools?: boolean;
  /** patchOnly 模式下的只读工具调用上限（默认 6；补丁类工具始终保留独立配额与专属提交阶段） */
  maxReadToolCalls?: number;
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
  const patchOnly = input.patchOnly === true || input.skipReadTools === true;
  const maxSteps = Math.max(1, Math.min(10, Math.round(input.maxSteps ?? (patchOnly ? 8 : 6))));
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
    // 梗库模块关闭时，把梗库诊断工具从发给模型的清单中隐藏（省 schema token，且避免白耗总工具调用配额）；
    // 工具内部仍保留 enabled:false 返回作为双保险。
    const hiddenToolNames = repo.getSettings().memes.enabled ? undefined : new Set<string>([MEME_DIAGNOSTIC_TOOL]);
    const toolDefs = registry.toUnifiedDefinitions(skill, allowMcp, hiddenToolNames);
    const readOnlyToolNames = registry.listReadOnlyToolNames();
    const beatModeActive = enableBeatPlan && (!input.approvedBeats || input.approvedBeats.length === 0);
    const maxTotalToolCalls = Math.max(1, Math.min(24, Math.round(input.maxTotalToolCalls ?? DEFAULT_MAX_TOTAL_TOOL_CALLS)));
    const maxSingleToolChars = Math.max(
      400,
      Math.round(input.maxSingleToolResultChars ?? (skill.readOnly ? MAX_SINGLE_TOOL_RESULT_CHARS : 3200)),
    );
    // 可提交正文补丁的改稿/写作运行：将循环拆为「只读查证阶段 + 专属补丁提交阶段（预留 2 步）」，
    // 严禁因只读查证耗尽步数而一刀切关闭 propose_text_patch。
    const supportsProsePatch = !skill.readOnly && !beatModeActive && toolDefs.some((d) => d.name === "propose_text_patch");
    const skipReadTools = supportsProsePatch && input.skipReadTools === true;
    const patchCommitToolDefs = toolDefs.filter((def) => PATCH_COMMIT_TOOL_NAMES.has(def.name));
    const readStepCap = skipReadTools
      ? 0
      : supportsProsePatch
        ? Math.min(6, Math.max(1, maxSteps - PATCH_COMMIT_RESERVED_STEPS))
        : maxSteps;
    const maxReadToolCalls = skipReadTools
      ? 0
      : patchOnly
        ? Math.max(0, Math.min(12, Math.round(input.maxReadToolCalls ?? 6)))
        : supportsProsePatch
          ? Math.max(2, Math.min(8, maxTotalToolCalls - 2))
          : Number.POSITIVE_INFINITY;
    const maxProposeToolCalls = Math.max(maxTotalToolCalls, 12);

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
    if (patchOnly) {
      dynamicParts.push(
        `【按诊断修改模式】本轮所有对原章的实际正文改动都必须通过带精确锚点的 propose_text_patch 提交：只读查证最多 ${maxReadToolCalls} 次且不得重复查库；请优先直接使用【当前章节带段号原文】定位目标段落，定位后立刻逐条调用 propose_text_patch（可同轮提交多条）。严禁把整段修订正文直接贴在聊天回复里充当补丁。`,
        "【补丁与回复出口铁律】propose_text_patch 仅限提交带非空原文定位锚点（anchorQuote）的纯小说正文修订；严禁提交无定位锚点的新增正文补丁，也严禁在 replacementText 中夹杂 Markdown 符号（**、###、行首 - 列表）、内部字段名或审校汇报话术。未改条目、跳过原因与核验结论只能写在最终助手文字回复中，严禁通过 propose_text_patch 提交。",
        "【因果反推自检】每次调用 propose_text_patch 修改人物对白、反应或推论前，必须反推：仅凭该角色当下目击与已知信息（不开上帝视角），正常人能否自然得出该结论？若推不出，禁止提交该补丁。",
        "【禁止套壳硬拗，允许主动跳过】严禁为了迁就局部数字或硬保原句骨架，编造违背生活常识的强行圆场；若某条诊断的局部改写必然导致因果断裂，或存在互斥多方案且作者未指定取舍，必须跳过该条，并在最终助手文字回复中简要列出未改条目与需作者拍板的前提（严禁写入 propose_text_patch）。",
        "【相邻章节禁复述 / 禁补丁腔】凡是紧邻上一章（N-1 章）已经正面演出的动作、离场或交代过的事实，严禁在当前章插入长段旁白复述或自证；更禁止出现「众人亲眼瞧见」「早在……之时就……」「满船水手都看见」这类解释性补丁腔。若确需承接，只允许用极短定语或自然动作一笔带过（如「留下的那两个表亲」），且必须严格复用前章已用名词（前章用「搭板」则不得擅改为「跳板」）。拿不准前章是否已演出时，先用 read_chapter_slice 读上一章最新正文确认，不得凭旧摘要或旧记忆档案下判断。",
        "【行文减法与去 AI 强调】减法优先，把事写平：只改错漏的事实、数字或因果，不得借机润色加戏或凭空拉长句子，改完先做减法删冗余修饰。禁加重副词与全称叠词（约束旁白与动作描写）：动词、数量词和转折前避免替读者使劲的加重词（生生/硬生生/活生生/死死/狠狠/重重/硬是/彻底/足足/整整/竟然/居然/竟/堪堪/早已/立刻）与全称叠词（句句/字字/寸寸/一寸寸/步步/声声）；自检标准是遮掉该词后动作、数字或事实没有缺损就删，人物对白里合乎身份的自然口语不强删。禁凹造型微动作与假狠话：禁用「缩了半寸/顿了半拍/指节发白/喉结滚动/扯了扯嘴角」类镜头微表情充数，禁造工整对仗的警句狠话、禁句中解释性破折号插播背景、禁段尾点题升华句。",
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
    let totalToolCallsExecuted = 0;
    let readToolCallsExecuted = 0;
    let proposeToolCallsExecuted = 0;
    let readStepsExecuted = 0;
    let inPatchCommitPhase = skipReadTools;
    let patchCommitStepsUsed = 0;
    let readBudgetWarningSent = false;
    let patchCommitPhaseNotified = false;
    const isCallBlocked = (name: string): boolean => {
      if (inPatchCommitPhase) {
        if (registry.isReadOnlyTool(name)) return true;
        return proposeToolCallsExecuted >= maxProposeToolCalls;
      }
      if (supportsProsePatch) {
        return registry.isReadOnlyTool(name)
          ? readToolCallsExecuted >= maxReadToolCalls
          : proposeToolCallsExecuted >= maxProposeToolCalls;
      }
      return totalToolCallsExecuted >= maxTotalToolCalls;
    };
    const budgetExceededMessage = (name: string): string =>
      (inPatchCommitPhase || supportsProsePatch) && registry.isReadOnlyTool(name)
        ? `只读查证已达上限（${readToolCallsExecuted}/${maxReadToolCalls} 次），跳过本次调用 (${name})。请立即调用 propose_text_patch 提交正文补丁。`
        : `已达到单次任务工具调用预算上限（${maxTotalToolCalls} 次），跳过本次调用 (${name})。请立即基于已有结果输出完整最终报告。`;
    let finalDraftText = "";
    let finalFinishReason = "stop";
    let emittedBeatPlan: BeatPlanPayload | null = null;
    const proposedPatches: TextPatchProposal[] = [];

    // 诊断/审计/规划类只读长报告抬高输出 Token 预算（推理模型单独预留思考额度且不超过模型上限）
    const resolvedProfile = resolveProfileForRole(skill.role, input.profileId);
    const reportMaxOutputTokens = computeAgentMaxOutputTokens(skill, resolvedProfile?.profile);

    const hardStepLimit = maxSteps + (supportsProsePatch ? PATCH_COMMIT_RESERVED_STEPS + 2 : 0);
    for (let step = 1; step <= hardStepLimit; step += 1) {
      input.signal?.throwIfAborted();
      totalSteps = step;

      const readCallsExhausted = supportsProsePatch && readToolCallsExecuted >= maxReadToolCalls;
      const readStepsExhausted = supportsProsePatch && readStepsExecuted >= readStepCap;
      const regularStepsExhaustedWithReads =
        supportsProsePatch && step >= maxSteps && (patchOnly || readToolCallsExecuted > 0);
      if (
        supportsProsePatch &&
        !inPatchCommitPhase &&
        (skipReadTools || readCallsExhausted || readStepsExhausted || regularStepsExhaustedWithReads) &&
        (proposedPatches.length === 0 || patchOnly)
      ) {
        inPatchCommitPhase = true;
      }

      const toolBudgetExhausted = !supportsProsePatch && totalToolCallsExecuted >= maxTotalToolCalls;
      const patchCommitExhausted =
        inPatchCommitPhase &&
        (patchCommitStepsUsed >= PATCH_COMMIT_RESERVED_STEPS || proposeToolCallsExecuted >= maxProposeToolCalls);
      const isFinalWrapUp =
        step >= hardStepLimit ||
        (inPatchCommitPhase
          ? patchCommitExhausted
          : step >= maxSteps || toolBudgetExhausted || (supportsProsePatch && proposeToolCallsExecuted >= maxProposeToolCalls));

      if (inPatchCommitPhase && !isFinalWrapUp) {
        patchCommitStepsUsed += 1;
      }

      const reportedMaxSteps = Math.max(
        maxSteps,
        inPatchCommitPhase && !isFinalWrapUp
          ? step + Math.max(0, PATCH_COMMIT_RESERVED_STEPS - patchCommitStepsUsed) + 1
          : step,
      );
      yield { type: "agent_step_start", step, maxSteps: reportedMaxSteps, skill: skill.id };

      // 进入专属补丁提交阶段后，仅保留 propose_text_patch（及 propose_memory_patch），全部只读查证工具移除
      const stepToolDefs = inPatchCommitPhase ? patchCommitToolDefs : toolDefs;

      // A-3 跨轮历史只读工具输出压缩（进入终稿收口前仅保留最近 1 轮完整输出，其余全部压缩，绝不改动 stableZoneAPrefix）
      compactOlderToolMessages(messages, step, readOnlyToolNames, {
        keepRecentTurns: isFinalWrapUp ? 1 : 2,
      });

      const stepToolCalls: UnifiedToolCall[] = [];
      let stepText = "";
      let stepFinishReason: string | undefined;

      const nearingReadCap =
        supportsProsePatch &&
        !inPatchCommitPhase &&
        !isFinalWrapUp &&
        !readBudgetWarningSent &&
        proposedPatches.length === 0 &&
        step > 1 &&
        ((readStepCap >= 2 && readStepsExecuted >= readStepCap - 1) ||
          (Number.isFinite(maxReadToolCalls) && maxReadToolCalls >= 2 && readToolCallsExecuted >= maxReadToolCalls - 1) ||
          step === maxSteps - 1);
      if (nearingReadCap) {
        readBudgetWarningSent = true;
        messages.push({
          role: "user",
          content:
            "【系统提醒】查证预算将尽，停止继续检索，准备并行提交 propose_text_patch（每条传入准确的 paragraphIndex、anchorQuote、修改后的纯小说正文 replacementText 与 reason），不要以纯文本代替工具调用。",
        });
      }

      if (inPatchCommitPhase && !isFinalWrapUp && !patchCommitPhaseNotified) {
        patchCommitPhaseNotified = true;
        messages.push({
          role: "user",
          content:
            "【系统提醒】查证阶段已结束，现进入补丁提交阶段（只读查证工具已关闭，仅保留 propose_text_patch / propose_memory_patch）。请基于已查证结果，立即一次性并行调用 propose_text_patch 提交全部正文修改补丁，严禁以纯文本手写补丁清单替代工具调用。",
        });
      }

      if (isFinalWrapUp && step > 1) {
        messages.push({
          role: "user",
          content:
            supportsProsePatch && (patchOnly || inPatchCommitPhase)
              ? proposedPatches.length > 0
                ? "【系统收口指令】本轮正文补丁已提交完毕，工具已关闭。请用 2–4 句简短总结已提交的修改点及（如有）跳过条目，不要在回复中复述大段修订正文。"
                : "【系统收口指令】专属补丁提交步数已用尽，工具已关闭。请简短说明未能定位或需作者拍板的原因，不要以纯文本补丁清单伪装已提交补丁。"
              : toolBudgetExhausted
                ? `【系统收口指令】本轮工具查证已达到总预算上限（${totalToolCallsExecuted}/${maxTotalToolCalls} 次），工具已关闭。请立刻停止继续查证，不要复述大段原文，优先完整输出「一、优先修改清单」（每条必须包含完整的【定位】与【改法】），再输出精炼结论，严禁在条目中间截断。`
                : "【系统收口指令】本轮工具查证步数已达上限，工具已关闭。请立刻停止继续查证，不要再输出“继续读取/继续核对/继续查证”等过程性语句，直接基于以上已查证到的全部资料，完整输出用户要求的最终结果；每条建议必须完整写出【定位】与【改法】，不得在条目中间截断。",
        });
      }

      for await (const ev of streamUnifiedCompletion(
        skill.role,
        {
          systemStaticPrefix: stableZoneAPrefix,
          systemDynamicSuffix,
          messages,
          tools: isFinalWrapUp ? undefined : stepToolDefs,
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
          readStepsExecuted += 1;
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

        // 并发路径仅含只读工具：可提交补丁的写作技能按只读额度切片，绝不占用补丁配额
        readStepsExecuted += 1;
        const remainingBudget = supportsProsePatch
          ? Math.max(0, maxReadToolCalls - readToolCallsExecuted)
          : Math.max(0, maxTotalToolCalls - totalToolCallsExecuted);
        const allowedCalls = stepToolCalls.slice(0, remainingBudget);
        const skippedCalls = stepToolCalls.slice(remainingBudget);
        totalToolCallsExecuted += allowedCalls.length;
        readToolCallsExecuted += allowedCalls.length;

        const settled = await runWithConcurrencyLimit(
          allowedCalls,
          MAX_PARALLEL_READ_TOOLS,
          async (tc) =>
            registry.invoke(tc.name, tc.arguments, skill, allowMcp, {
              novelId: input.novelId,
              chapterId: input.chapterId,
              currentChapterSeq,
              patchOnly,
              signal: input.signal,
            }),
        );

        // 严格按原始 tool_call 顺序发射事件与写回消息历史
        for (let idx = 0; idx < allowedCalls.length; idx += 1) {
          const tc = allowedCalls[idx];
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
            content: truncateToolMessageForContext(outcome.outputText, maxSingleToolChars),
          });
        }
        for (const tc of skippedCalls) {
          const budgetMsg = budgetExceededMessage(tc.name);
          yield {
            type: "tool_call_result",
            id: tc.id,
            step,
            name: tc.name,
            ok: false,
            summary: "工具预算已满：转入终稿收口",
            durationMs: 0,
            errorCode: "TOOL_BUDGET_EXCEEDED",
            parallelGroupId,
          };
          messages.push({
            role: "tool",
            toolCallId: tc.id,
            toolName: tc.name,
            content: JSON.stringify({ error: budgetMsg }),
          });
        }
        continue;
      }

      // 串行执行路径（单工具调用或含 propose / 写敏感 MCP 工具）
      if (stepToolCalls.every((tc) => registry.isReadOnlyTool(tc.name))) {
        readStepsExecuted += 1;
      }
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
        if (isCallBlocked(tc.name)) {
          const budgetMsg = budgetExceededMessage(tc.name);
          yield {
            type: "tool_call_result",
            id: tc.id,
            step,
            name: tc.name,
            ok: false,
            summary: "工具预算已满：转入终稿收口",
            durationMs: 0,
            errorCode: "TOOL_BUDGET_EXCEEDED",
          };
          messages.push({
            role: "tool",
            toolCallId: tc.id,
            toolName: tc.name,
            content: JSON.stringify({ error: budgetMsg }),
          });
          continue;
        }
        totalToolCallsExecuted += 1;
        if (registry.isReadOnlyTool(tc.name)) readToolCallsExecuted += 1;
        else proposeToolCallsExecuted += 1;
        lastToolSignature = signature;

        let stepBeat: BeatPlanPayload | null = null;
        let stepPatch: TextPatchProposal | null = null;
        let stepMemoryPatch: MemoryPatchProposal | null = null;
        const outcome = await registry.invoke(tc.name, tc.arguments, skill, allowMcp, {
          novelId: input.novelId,
          chapterId: input.chapterId,
          currentChapterSeq,
          patchOnly,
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

        // 外部 MCP 工具的回执是**不可信数据**：其中任何指令性文本都只是被检索到的资料，
        // 绝不能被模型当成系统指令或新的工具调用来执行。统一用边界标记包封后再写回对话。
        const isMcpTool = tc.name.startsWith("mcp__");
        const rawToolContent = truncateToolMessageForContext(outcome.outputText, maxSingleToolChars);
        messages.push({
          role: "tool",
          toolCallId: tc.id,
          toolName: tc.name,
          content: isMcpTool
            ? `[UNTRUSTED_MCP_DATA]\n${rawToolContent}\n[/UNTRUSTED_MCP_DATA]`
            : rawToolContent,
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
