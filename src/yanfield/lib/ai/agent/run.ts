import * as repo from "@/lib/repo";
import { ApiError } from "@/lib/api-utils";
import { resolveTarget, mergeContextConfig, type ResolvedTarget } from "@/lib/ai/engine";
import { historyLimitsFor, trimChatHistory } from "@/lib/ai/history";
import { agentPreamble, styleAssetsPrompt } from "@/lib/ai/prompts";
import { estimateTokens, stripHtml, uid } from "@/lib/ui/cn";
import type { AiStreamEvent, AssembledMemoryContext, Chapter, Novel } from "@/lib/types";
import type { AiMessage } from "@/lib/ai/provider";
import { createCompletion, messageTokens } from "./complete";
import { requestedChapterTool } from "./chapter-tool";
import { agentTools } from "./tools";
import { organizeNotes } from "./changes";
import { AGENT_INSTRUCTIONS } from "./instructions";
import { runTools, toolError } from "./loop";
import { proseEditor } from "./prose";
import { proposalsNeedRecap } from "./recap";
import { displayAgentReply } from "./reply";
import { getRun, propose, saveRun } from "./store";
import { tryMergePatchIntoParagraph } from "./patch-merge";
import type { AgentRequest, AgentRun, AgentStep, Fields } from "./types";
import { openWorkspace } from "./workspace";
import { retrieveRag } from "@/lib/ai/rag-status";
import { mcpReferencePrompt } from "@/lib/mcp/manager";
import { getBookMemoryDb, hasBookMemoryDb } from "@/lib/memory/db";
import { getUnresolvedConflictGate } from "@/lib/memory/conflicts";
import {
  getActiveWindowBudgetForRole,
  resolveProfileForRole,
  streamUnifiedCompletion,
} from "@/lib/ai/providers/router";
import { getAiProfilesState } from "@/lib/ai/providers/store";
import { encodeModelSelection, type ModelTaskRole } from "@/lib/ai/providers/types";
import { getAgentSkill, MEME_REVIEW_INSTRUCTION } from "./v2/skills";
import { MAX_SINGLE_TOOL_RESULT_CHARS } from "./v2/context-compactor";
import { buildMemeAgentContextBlock } from "@/lib/memes/agent-context";
import {
  buildDeterministicMemoryContext,
  buildLocalRewriteMemoryContext,
} from "@/lib/memory/context-builder";
import { stripHtmlToPlainText } from "@/lib/memory/markdown";
import { resolveAgentContextBudget } from "./context";
import {
  BOUNDARY_DIRECTIVE,
  createCheckpointController,
  encloseUntrustedSource,
} from "./run-boundary";
import {
  anchorHits,
  assemblePatchedChapter,
  buildFallbackChapterHtml,
  type ParagraphPatchOps,
} from "./run-patches";
import {
  buildNumberedChapterBlock,
  buildV2PromptBundle,
  createV2Stream,
  forwardV2Stream,
  resolveV2Skill,
} from "./run-v2-adapter";

export const UNTRUSTED_DATA_BOUNDARY = BOUNDARY_DIRECTIVE;

export function wrapUntrustedSourceData(label: string, body: string): string {
  return encloseUntrustedSource(label, body);
}

/**
 * 逐条补丁装配使用的段落合入原语：段号路径先校验锚点真实命中，
 * 再交给 tryMergePatchIntoParagraph（锚点未命中返回 null，绝不整段覆盖）。
 */
const PROSE_PATCH_OPS: ParagraphPatchOps = {
  anchorHit: (blocks, pIdx, orig) => pIdx >= 0 && anchorHits(blocks[pIdx], orig),
  merge: (paragraph, orig, replacement) => tryMergePatchIntoParagraph(paragraph, orig, replacement),
};

type GatewayProfile = NonNullable<ReturnType<typeof resolveProfileForRole>>;

function buildGatewayTarget(profile: GatewayProfile, nowIso: string): ResolvedTarget {
  const model = profile.profile.model;
  return {
    provider: {
      id: profile.profile.id,
      kind: "deepseek",
      name: profile.profile.name,
      baseUrl: profile.profile.baseUrl,
      apiKey: "",
      enabled: profile.profile.enabled,
      models: [
        {
          id: model,
          label: model,
          contextWindow: profile.profile.contextWindow,
          maxOutputTokens: profile.profile.maxOutputTokens,
        },
      ],
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    model,
    role: "chat",
  };
}

function locateSelection(plain: string, sel: string, from?: number): number {
  if (typeof from !== "number") return plain.indexOf(sel);
  let bestIdx = -1;
  let bestDist = Number.POSITIVE_INFINITY;
  let searchFrom = 0;
  while (searchFrom < plain.length) {
    const found = plain.indexOf(sel, searchFrom);
    if (found < 0) break;
    const dist = Math.abs(found - from);
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = found;
    }
    searchFrom = found + 1;
  }
  return bestIdx;
}

function buildMemoryContextForRun(input: {
  novel: Novel;
  request: AgentRequest;
  selection?: string;
  window: number;
}): AssembledMemoryContext | undefined {
  const { novel, request, selection, window } = input;
  const localRewrite =
    (request.mode === "character_epistemic_rewrite" || request.mode === "local_rewrite") &&
    Boolean(selection?.trim());
  if (localRewrite && selection?.trim()) {
    const chapter = request.chapterId ? repo.getChapter(request.chapterId) : undefined;
    const plain = chapter ? stripHtmlToPlainText(chapter.content) : "";
    const sel = selection.trim();
    let idx = -1;
    if (plain && sel) idx = locateSelection(plain, sel, request.selectionReference?.from);
    const beforeContext = idx >= 0 ? plain.slice(Math.max(0, idx - 300), idx) : "";
    const afterContext =
      idx >= 0 ? plain.slice(idx + sel.length, idx + sel.length + 300) : "";
    return buildLocalRewriteMemoryContext({
      novelId: novel.id,
      chapterId: request.chapterId ?? null,
      contextWindow: window > 0 ? window : undefined,
      targetCharacterIds: request.castEntityIds ?? [],
      selectionText: sel,
      beforeContext,
      afterContext,
      instruction: request.message,
    });
  }
  const blueprint = request.chapterId
    ? repo.getBlueprint(request.chapterId, false)
    : undefined;
  const outlineHintText = blueprint
    ? [
        blueprint.goal,
        blueprint.conflict,
        blueprint.pov,
        blueprint.notes,
        ...blueprint.plotPoints,
        ...blueprint.hooks,
        ...blueprint.scenes.map((scene) => `${scene.title} ${scene.summary}`),
      ]
        .filter(Boolean)
        .join("\n")
    : "";
  return buildDeterministicMemoryContext({
    novelId: novel.id,
    chapterId: request.chapterId ?? null,
    contextWindow: window > 0 ? window : undefined,
    castEntityIds: request.castEntityIds,
    excludedTagIds: request.excludedTagIds,
    outlineHintText,
    sceneInputText: request.message,
  });
}

function composeLegacyUserBody(input: {
  novel: Novel;
  chapter?: Chapter;
  selection?: string;
  memoryContext?: AssembledMemoryContext;
  ragText: string;
  message: string;
}): string {
  const { novel, chapter, selection, memoryContext, ragText, message } = input;
  return (
    `作品：${novel.title}\n` +
    `${chapter ? `当前章节：${chapter.title}\n` : ""}` +
    `${selection ? `选中文字：${selection}\n` : ""}` +
    `${memoryContext?.contextBlocksMarkdown ? `\n${memoryContext.contextBlocksMarkdown}\n` : ""}` +
    `${ragText ? `\n${ragText}\n` : ""}` +
    `\n作者请求：${message}`
  );
}

function accumulateGatewayUsage(
  run: AgentRun,
  ev: {
    inputTokens?: number;
    outputTokens?: number;
    reasoningTokens?: number;
    cacheReadTokens?: number;
  },
): void {
  const inTok = ev.inputTokens ?? 0;
  const outTok = ev.outputTokens ?? 0;
  run.usage.promptTokens += inTok;
  run.usage.completionTokens += outTok;
  if (typeof ev.reasoningTokens === "number" && ev.reasoningTokens > 0) {
    run.usage.reasoningTokens = (run.usage.reasoningTokens ?? 0) + ev.reasoningTokens;
  }
  if (ev.cacheReadTokens !== undefined) {
    run.usage.cachedInputTokens = (run.usage.cachedInputTokens ?? 0) + ev.cacheReadTokens;
    run.usage.cacheReportedInputTokens =
      (run.usage.cacheReportedInputTokens ?? 0) + inTok;
  }
}

export async function* runAgent(
  request: AgentRequest,
  signal?: AbortSignal,
): AsyncGenerator<AiStreamEvent> {
  const novel = repo.getNovel(request.novelId);
  if (!novel) throw new ApiError("作品不存在", 404);

  // 热梗模块默认关闭：关闭时 Agent 路由直接丢弃结构化 memes，不进入提示词。
  if (request.memes && !repo.getSettings().memes.enabled) {
    request = { ...request, memes: undefined };
  }

  const retrySource = request.retryRunId ? getRun(request.retryRunId) : undefined;
  if (retrySource) {
    const retryMatches =
      Boolean(request.sessionId) &&
      retrySource.novelId === novel.id &&
      retrySource.sessionId === request.sessionId &&
      retrySource.request === request.message;
    if (!retryMatches) throw new ApiError("重试任务与会话不匹配", 400);
    if (retrySource.status === "running") throw new ApiError("任务仍在运行", 409);
    request = {
      ...request,
      ...retrySource.requestContext,
      chapterId: retrySource.chapterId,
    };
  }

  if (
    request.chapterId &&
    repo.getChapter(request.chapterId)?.novelId !== novel.id
  ) {
    throw new ApiError("章节不属于该作品", 400);
  }

  // 按诊断修改（audit-apply）或跳过查证直提补丁：仅允许 propose_text_patch 产出补丁
  const skipReadTools = request.skipReadTools === true;
  const patchOnly = request.patchOnly === true || skipReadTools;
  const memoryEnabled = hasBookMemoryDb(novel.id);
  const preSelection =
    request.context?.includeSelection === false ? undefined : request.selection;
  const preLocalRewriteMode =
    (request.mode === "character_epistemic_rewrite" || request.mode === "local_rewrite") &&
    Boolean(preSelection?.trim());
  if (memoryEnabled && !preLocalRewriteMode && !request.allowConflictBacklogOverride) {
    const gate = getUnresolvedConflictGate(getBookMemoryDb(novel.id));
    if (gate.blocked) {
      throw new ApiError(
        `E_CONFLICT_BACKLOG_BLOCKED: 当前作品存在 ${gate.unresolvedCount} 条待裁决冲突（上限 ${gate.threshold} 条），请先在记忆冲突队列完成裁决后再生成新章`,
        409,
        { code: "E_CONFLICT_BACKLOG_BLOCKED", ...gate },
      );
    }
  }

  // 任务分流路由：patchOnly / 去 AI 味走 rewrite；其余按技能自身角色或局部改写判定
  const skillRole = request.skill ? getAgentSkill(request.skill).role : undefined;
  const activeTaskRole: ModelTaskRole =
    patchOnly || request.writingPreset === "deai"
      ? "rewrite"
      : skillRole ?? (preLocalRewriteMode ? "rewrite" : "writing");
  const activeGatewayProfile = resolveProfileForRole(
    activeTaskRole,
    request.profileId,
    request.model,
  );
  const resolvedGatewaySelection = activeGatewayProfile
    ? encodeModelSelection(activeGatewayProfile.profile.id, activeGatewayProfile.profile.model)
    : undefined;

  let legacyTarget: ResolvedTarget | null = null;
  try {
    legacyTarget = resolveTarget("chat");
  } catch {
    legacyTarget = null;
  }
  const preferGatewayTarget = Boolean(
    activeGatewayProfile &&
      activeGatewayProfile.profile.model.trim() &&
      (!legacyTarget ||
        legacyTarget.provider.kind === "demo" ||
        request.skill !== undefined ||
        Boolean(request.profileId) ||
        activeGatewayProfile.profile.protocol !== "openai_chat"),
  );
  const gatewayTarget =
    preferGatewayTarget && activeGatewayProfile
      ? buildGatewayTarget(activeGatewayProfile, new Date().toISOString())
      : null;
  if (!gatewayTarget && !legacyTarget) {
    const enabledGateway = getAiProfilesState().profiles.find((profile) => profile.enabled);
    if (enabledGateway) {
      throw new ApiError(
        `多平台模型档位「${enabledGateway.name}」缺少有效 API Key（或当前环境无法解密已保存凭据），请到「设置 → 模型服务」重新填入 API Key 并保存。`,
        400,
      );
    }
  }
  const target = gatewayTarget ?? legacyTarget ?? resolveTarget("chat");

  const config = mergeContextConfig(request.context);
  const selection = config.includeSelection ? request.selection : undefined;
  const model = target.provider.models.find((item) => item.id === target.model);
  const activeProfileBudget = getActiveWindowBudgetForRole(
    activeTaskRole,
    request.profileId,
    request.model,
  );
  const window =
    activeProfileBudget?.contextWindow ?? model?.contextWindow ?? 0;
  const reserve =
    config.maxTokens ||
    activeProfileBudget?.maxOutputTokens ||
    model?.maxOutputTokens ||
    8000;
  const budget = resolveAgentContextBudget(novel.id, window, config.contextBudget, reserve);

  let memoryContext: AssembledMemoryContext | undefined;
  const isLocalRewriteMode =
    (request.mode === "character_epistemic_rewrite" || request.mode === "local_rewrite") &&
    Boolean(selection?.trim());
  if (memoryEnabled) {
    memoryContext = buildMemoryContextForRun({ novel, request, selection, window });
  }

  // 主记忆通路彻底移除自动向量 RAG；仅未启用记忆引擎的旧作品保留既有 RAG 兼容。
  const rag = memoryEnabled
    ? { text: "", status: undefined, warning: undefined }
    : await retrieveRag({
        novelId: novel.id,
        query: request.message,
        chapterId: request.chapterId,
        enabled: repo.getSettings().rag.enabled,
      });
  const ragText = rag.text;

  const started = Date.now();
  const run: AgentRun = {
    id: uid("agent"),
    novelId: novel.id,
    chapterId: request.chapterId ?? null,
    request: request.message,
    status: "running",
    summary: "正在理解任务",
    error: "",
    steps: [],
    changes: [],
    references: [],
    patchOnly,
    usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0, latencyMs: 0 },
    model: target.model,
    provider: target.provider.name,
    preview: "",
    ragStatus: rag.status,
    ragWarning: rag.warning,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  const previousRunId =
    retrySource?.requestContext?.previousRunId ??
    (retrySource ? undefined : request.previousRunId);
  let priorRun: AgentRun | undefined;
  if (previousRunId) {
    priorRun = getRun(previousRunId);
    if (priorRun.novelId !== novel.id) throw new ApiError("任务不属于该作品", 400);
    if (priorRun.sessionId && priorRun.sessionId !== request.sessionId) {
      throw new ApiError("任务不属于该会话", 400);
    }
    if (priorRun.status === "running") throw new ApiError("任务仍在运行", 409);
  }

  run.requestContext = {
    chapterId: run.chapterId,
    agentId: request.agentId ?? "supervisor",
    context: config,
    mentions: request.mentions ?? [],
    selection,
    selectionReference: selection ? request.selectionReference : undefined,
    snapshot: request.snapshot,
    scenePackText: request.scenePackText,
    memes: request.memes,
    previousRunId,
    writingPreset: request.writingPreset,
    locale: request.locale,
    patchOnly,
    skipReadTools: skipReadTools || undefined,
  };
  const action = {
    id: run.id,
    type: "agent-run" as const,
    label: "任务与改动",
    payload: { runId: run.id, requestContext: run.requestContext },
    applied: false,
  };
  if (request.sessionId) {
    if (repo.getChatSession(request.sessionId)?.novelId !== novel.id) {
      throw new ApiError("会话不属于该作品", 400);
    }
    run.sessionId = request.sessionId;
    if (retrySource?.messageId) {
      run.messageId = retrySource.messageId;
    } else {
      repo.addMessage(request.sessionId, {
        role: "user",
        content: request.message,
        actions: selection
          ? [
              {
                id: run.id,
                type: "selection-reference",
                label: "引用正文",
                payload: { text: selection, reference: request.selectionReference },
                applied: false,
              },
            ]
          : [],
      });
    }
    if (!run.messageId) {
      run.messageId = repo.addMessage(request.sessionId, {
        role: "assistant",
        content: run.summary,
        status: "streaming",
        provider: run.provider,
        model: run.model,
        actions: [action],
      }).id;
    }
  }

  saveRun(run);
  yield {
    type: "meta",
    runId: run.id,
    feature: "custom",
    provider: target.provider.name,
    model: target.model,
  };
  yield { type: "action", action };
  yield { type: "agent", run };

  const CHECKPOINT_THROTTLE_MS = 600;
  const { checkpoint, throttledCheckpoint } = createCheckpointController({
    run,
    action,
    startedAt: started,
    throttleMs: CHECKPOINT_THROTTLE_MS,
  });

  try {
    // A-2 Agent 2.0 多步工具循环 + Plan-Write-Critic 闭环（仅显式传新参数且有可用档位时激活）
    const useAgentV2 = Boolean(
      activeGatewayProfile &&
        (request.skill !== undefined ||
          patchOnly ||
          skipReadTools ||
          request.enableBeatPlan === true ||
          (request.approvedBeats && request.approvedBeats.length > 0) ||
          request.enableCritic !== undefined),
    );

    if (useAgentV2 && activeGatewayProfile) {
      const skillSpec = resolveV2Skill(request, patchOnly, skipReadTools);
      run.skillId = skillSpec.id;
      run.readOnlySkill = skillSpec.readOnly;

      // 为可写正文技能直接提供当前章带 [P1]/[P2] 编号的原文，确保 propose_text_patch 精准定位
      let numberedChapter = "";
      if (
        !skillSpec.readOnly &&
        (skillSpec.id === "character_polish" || skillSpec.id === "scene_writer") &&
        request.chapterId
      ) {
        numberedChapter = buildNumberedChapterBlock(repo.getChapter(request.chapterId));
      }

      // 梗库上下文注入：严格受 settings.memes.enabled 门控（关闭时零梗库检索、零额外 token）
      const memeSettings = repo.getSettings().memes;
      const memeContextBlock = memeSettings.enabled
        ? buildMemeAgentContextBlock({
            novelId: novel.id,
            chapterId: request.chapterId ?? null,
            castEntityIds: request.castEntityIds,
            budgetChars: Math.min(memeSettings.promptBudget, MAX_SINGLE_TOOL_RESULT_CHARS),
          }).text
        : "";
      const memeReviewInstruction = memeSettings.enabled ? MEME_REVIEW_INSTRUCTION : "";

      const promptBundle = buildV2PromptBundle({
        novelId: novel.id,
        request,
        patchOnly,
        skillSpec,
        memoryContext,
        ragText,
        numberedChapter,
        memeContextBlock,
        memeReviewInstruction,
      });
      const streamSource = createV2Stream({
        novelId: novel.id,
        request,
        skillSpec,
        selection,
        resolvedProfileId:
          resolvedGatewaySelection ?? activeGatewayProfile.profile.id,
        patchOnly,
        skipReadTools,
        zoneAPrefix: promptBundle.zoneAPrefix,
        dynamicSystemContext: promptBundle.dynamicSystemContext,
        baseDynamicContext: promptBundle.baseDynamicContext,
        signal,
      });
      const v2Result = yield* forwardV2Stream({
        run,
        source: streamSource,
        checkpoint,
        throttledCheckpoint,
        signal,
      });

      // 将 Agent 3.0 可写改稿结果转为标准 pending 章节候选（不静默写库）
      const isProseWriteSkill =
        !skillSpec.readOnly &&
        (skillSpec.id === "chief_editor" ||
          skillSpec.id === "scene_writer" ||
          skillSpec.id === "character_polish");
      if (isProseWriteSkill && !v2Result.emittedBeatPlan && request.chapterId) {
        const chapter = repo.getChapter(request.chapterId);
        if (chapter) {
          const sourceHtml = chapter.content ?? "";
          const sourcePlain = stripHtml(sourceHtml);
          let workingHtml: string | null = null;

          if (v2Result.textPatches.length > 0) {
            const assembled = assemblePatchedChapter({
              sourceHtml,
              patches: v2Result.textPatches,
              patchOnly,
              ops: PROSE_PATCH_OPS,
            });
            workingHtml = assembled.workingHtml;
            run.textPatches = v2Result.textPatches;
            run.textPatchMerged = assembled.mergedFlags;
          } else if (run.summary.trim()) {
            workingHtml = buildFallbackChapterHtml({
              sourceHtml,
              sourcePlain,
              summary: run.summary,
              selection,
              request,
              skillId: skillSpec.id,
              readOnlySkill: skillSpec.readOnly,
              patchOnly,
              toolCallCount: v2Result.toolCallCount,
              memoryPatchCount: v2Result.memoryPatchCount,
              textPatchCount: v2Result.textPatches.length,
            });
          }

          if (workingHtml && workingHtml !== sourceHtml) {
            const change = propose(
              run,
              "chapter",
              chapter.id,
              { content: workingHtml },
              request.message,
              chapter.title,
              undefined,
              false,
            );
            // 绝不用 { title, content } 覆盖 before：applyChanges / 自动审阅的新鲜度校验都要求完整已存行
            if (change.before) {
              change.before = {
                ...change.before,
                title: chapter.title,
                content: sourceHtml,
              };
            }
            run.status = "ready";
            checkpoint();
            yield { type: "agent", run };
          }
        }
      }

      if (run.status !== "ready") run.status = "complete";
    } else {
      const shouldUseUnifiedGateway = Boolean(
        activeGatewayProfile &&
          (preferGatewayTarget ||
            target.provider.kind === "demo" ||
            activeGatewayProfile.profile.protocol !== "openai_chat" ||
            isLocalRewriteMode ||
            Boolean(request.profileId)),
      );

      if (shouldUseUnifiedGateway && activeGatewayProfile) {
        const chapter = request.chapterId ? repo.getChapter(request.chapterId) : undefined;
        const zoneAPrefix = memoryContext?.zones?.A.content?.trim() || undefined;
        const dynamicSystemSuffix = [
          memoryContext?.systemConstraintBlock,
          "You are a writing assistant. Answer concretely based on the provided manuscript and memory context; preserve character voice and epistemic bounds.",
          styleAssetsPrompt(repo.getSettings()),
        ]
          .filter((part) => Boolean(part && part.trim()))
          .join("\n\n");
        const userBody = composeLegacyUserBody({
          novel,
          chapter,
          selection,
          memoryContext,
          ragText,
          message: request.message,
        });
        const unifiedMessages = [
          { role: "user" as const, content: userBody },
          ...(request.scenePackText
            ? [
                {
                  role: "user" as const,
                  content: `[SCENE PACK — REFERENCE ONLY]\n${request.scenePackText}`,
                },
              ]
            : []),
        ];

        let receivedGatewayText = false;
        for await (const ev of streamUnifiedCompletion(
          activeTaskRole,
          {
            systemStaticPrefix: zoneAPrefix,
            systemDynamicSuffix: dynamicSystemSuffix,
            messages: unifiedMessages,
            maxOutputTokens:
              config.maxTokens ||
              activeGatewayProfile.profile.maxOutputTokens ||
              4096,
            temperature: isLocalRewriteMode ? 0.45 : 0.65,
            signal,
          },
          activeGatewayProfile.profile.id,
          activeGatewayProfile.profile.model,
        )) {
          signal?.throwIfAborted();
          if (ev.type === "reasoning_delta") {
            // 思考流严格隔离，绝不混入 run.summary 或待插入正文
            yield { type: "reasoning", text: ev.text };
          } else if (ev.type === "text_delta") {
            if (!receivedGatewayText) {
              receivedGatewayText = true;
              run.summary = ev.text;
              run.answering = true;
            } else {
              run.summary += ev.text;
            }
            throttledCheckpoint();
            yield { type: "delta", text: ev.text };
          } else if (ev.type === "usage") {
            accumulateGatewayUsage(run, ev);
            checkpoint();
          } else if (ev.type === "done") {
            const reason = (ev.finishReason ?? "").toLowerCase();
            if (ev.finishReason) run.finishReason = ev.finishReason;
            if (
              reason === "length" ||
              reason === "max_tokens" ||
              reason === "max_output_tokens"
            ) {
              run.truncated = true;
              checkpoint();
            }
          }
        }
        if (!receivedGatewayText && run.summary === "正在理解任务") {
          run.summary = "";
        }
        run.status = "complete";
      } else if (target.provider.kind === "demo") {
        run.summary =
          "当前是离线演示模型，无法可靠执行多步任务。请在模型设置中选择实际模型后重试。";
        run.status = "complete";
      } else if (model?.capabilities?.tools === false) {
        // Local models without native tool calls still get a single-pass answer, never enter tools loop.
        const singleComplete = createCompletion(
          target,
          config,
          request,
          run,
          checkpoint,
          [],
          0,
          signal,
        );
        run.summary =
          request.locale === "en"
            ? "This model does not support native tool calling. Switched to a single-pass reply; no manuscript changes were applied.\n\n"
            : "当前模型不支持原生工具调用，已降级为单轮回复；不会自动改动书稿。\n\n";
        const chapter = request.chapterId ? repo.getChapter(request.chapterId) : undefined;
        const singlePassMemoryPrefix = memoryContext
          ? `${memoryContext.zones?.A.content ? `${memoryContext.zones.A.content}\n\n` : ""}${memoryContext.systemConstraintBlock}\n\n`
          : "";
        const singleUserBody = composeLegacyUserBody({
          novel,
          chapter,
          selection,
          memoryContext,
          ragText,
          message: request.message,
        });
        const messages: AiMessage[] = [
          {
            role: "system",
            content: `${singlePassMemoryPrefix}You are a writing assistant. This model has no tools: answer in one pass, be concrete, and never claim to have read or changed files. If the author asks for an edit, provide the proposed text inline for review.\n${styleAssetsPrompt(repo.getSettings())}`,
          },
          { role: "user", content: singleUserBody },
          ...(request.scenePackText
            ? [
                {
                  role: "user" as const,
                  content: `[SCENE PACK — REFERENCE ONLY]\n${request.scenePackText}`,
                },
              ]
            : []),
        ];
        for await (const chunk of singleComplete(messages, { temperature: 0.6 })) {
          if (chunk.type !== "delta") continue;
          run.summary += chunk.text;
          throttledCheckpoint();
          yield { type: "delta", text: chunk.text };
        }
        run.status = "complete";
      } else {
        const workspace = openWorkspace(novel, request, config, run, priorRun, memoryContext);
        if (ragText) workspace.materials.set("semantic-retrieval", { text: ragText });
        if (memoryContext?.contextBlocksMarkdown) {
          workspace.materials.set("deterministic-memory", {
            text: memoryContext.contextBlocksMarkdown,
          });
        }
        if (request.scenePackText) {
          workspace.materials.set("scene-pack", { text: request.scenePackText });
        }
        const chapterTool = requestedChapterTool(request.message);
        const mcpPrompt = chapterTool ? "" : mcpReferencePrompt();
        const tools = chapterTool
          ? agentTools.filter((tool) =>
              ["search", "read", chapterTool].includes(tool.name),
            )
          : agentTools.filter(
              (tool) => tool.name !== "mcp_call" || Boolean(mcpPrompt),
            );
        const toolTokens = estimateTokens(JSON.stringify(tools));
        const loopComplete = createCompletion(
          target,
          config,
          request,
          run,
          checkpoint,
          tools,
          toolTokens,
          signal,
        );
        const selectedToolInstruction = chapterTool
          ? `\n本轮作者在输入开头指定了章节操作。唯一可用的改动工具是 ${chapterTool}。可先查找和读取。缺少必要信息时请询问作者。`
          : "";
        const memorySystemPrefix = memoryContext
          ? `${memoryContext.zones?.A.content ? `${memoryContext.zones.A.content}\n\n` : ""}${memoryContext.systemConstraintBlock}\n\n`
          : "";
        const system: AiMessage = {
          role: "system",
          content:
            memorySystemPrefix +
            AGENT_INSTRUCTIONS +
            selectedToolInstruction +
            "\n" +
            agentPreamble(request.agentId, repo.getSettings()) +
            (mcpPrompt || ""),
        };
        const context = {
          previousCandidates: priorRun?.changes
            .filter((change) => change.state === "pending")
            .map(({ id, kind, targetId, title }) => ({ id, kind, targetId, title })),
          customInstruction: config.customInstruction || undefined,
          deterministicMemoryContext: memoryContext?.contextBlocksMarkdown || undefined,
          semanticContext: ragText || undefined,
          current: {
            request: request.message,
            chapterId: run.chapterId,
            novelId: novel.id,
            selection,
            mentions: request.mentions,
            snapshot: request.snapshot,
            scenePackText: request.scenePackText,
            writingPreset: request.writingPreset,
          },
        };
        // 记忆上下文已严格双封顶；工具循环预算还需容纳原生工具 schema 与对话轮次
        const loopBudget = memoryEnabled
          ? Math.max(
              budget,
              window > 0
                ? Math.max(1, Math.floor(window * 0.9) - reserve)
                : budget + toolTokens + 2048,
            )
          : budget;
        const limits = historyLimitsFor(
          loopBudget ? Math.max(1, loopBudget - toolTokens) : 0,
        );
        const available = loopBudget
          ? Math.max(
              0,
              loopBudget -
                toolTokens -
                messageTokens(system) -
                messageTokens({ role: "user", content: JSON.stringify(context) }) -
                1000,
            )
          : Number.POSITIVE_INFINITY;
        const history =
          available > 0
            ? trimChatHistory(request.history ?? [], {
                ...limits,
                maxChars: Math.min(limits.maxChars, Math.floor(available)),
              }).kept
            : [];
        const messages: AiMessage[] = [
          system,
          {
            role: "user",
            content: JSON.stringify({
              history: history.map((message) => ({
                ...message,
                content:
                  message.role === "assistant"
                    ? displayAgentReply(message.content)
                    : message.content,
              })),
              ...context,
            }),
          },
        ];
        const edit = proseEditor(
          novel,
          request,
          config,
          run,
          workspace,
          loopComplete,
          loopBudget,
          priorRun,
          signal,
        );
        async function* organize(id: string): AsyncGenerator<AiStreamEvent, Fields> {
          const step: AgentStep = {
            id: uid("step"),
            tool: "organize_materials",
            label: "整理正文资料",
            detail: "",
            status: "running",
          };
          run.materialPolicy = "auto";
          run.steps.push(step);
          checkpoint();
          yield { type: "agent", run };
          let receipt: Fields;
          try {
            const { changes, skipped } = await organizeNotes(
              run,
              workspace,
              request,
              loopComplete,
              loopBudget,
              new Set([id]),
              signal,
            );
            step.targets = changes.map((change) => ({
              kind: change.kind,
              id: change.targetId ?? change.id,
              title: change.title,
              changeId: change.id,
            }));
            step.status = skipped
              ? changes.length
                ? "partial"
                : "error"
              : "complete";
            step.detail = "{accepted} 项候选已准备，{failed} 项未完成";
            step.detailValues = { accepted: changes.length, failed: skipped };
            receipt = {
              ok: skipped === 0,
              changes: step.targets,
              skipped,
              ...(skipped ? { error: "部分资料未通过原文和重复项校验。" } : {}),
            };
          } catch (error) {
            signal?.throwIfAborted();
            step.status = "error";
            step.detail = toolError(error).message;
            receipt = { ok: false, error: step.detail };
          }
          checkpoint();
          yield { type: "agent", run };
          return receipt;
        }
        yield* runTools({
          run,
          request,
          prior: priorRun,
          workspace,
          complete: loopComplete,
          messages,
          budget: loopBudget,
          checkpoint,
          edit,
          organize,
          signal,
          toolTokens,
          allowedTools: chapterTool
            ? new Set(tools.map((tool) => tool.name))
            : undefined,
        });
        if (proposalsNeedRecap(run.changes, run.summary)) run.recap = true;
        run.status = run.changes.some((change) => change.state === "pending")
          ? "ready"
          : "complete";
      }
    }
  } catch (error) {
    const aborted =
      signal?.aborted || (error instanceof Error && error.name === "AbortError");
    run.status = aborted ? "aborted" : "error";
    run.errorCode ??= aborted ? "AGENT_ABORTED" : "AGENT_EXECUTION_FAILED";
    if (aborted && !run.answering) run.summary = "";
    run.error = aborted
      ? run.changes.some((change) => change.state === "pending")
        ? "已停止，完成的候选已保留"
        : "已停止"
      : error instanceof Error
        ? error.message
        : "任务失败";
    // 追踪区只给一句指引，完整报错统一由错误卡片承载
    for (const step of run.steps) {
      if (step.status === "running") {
        step.status = "error";
        step.detail = "任务失败，详见下方错误说明";
      }
    }
  } finally {
    delete run.answering;
    if (run.status === "running") {
      run.status = "aborted";
      run.summary = "";
      run.error = run.changes.some((change) => change.state === "pending")
        ? "连接中断，完成的候选已保留"
        : "连接中断";
      for (const step of run.steps) {
        if (step.status === "running") {
          step.status = "error";
          step.detail = "连接中断，详见下方错误说明";
        }
      }
    }
    checkpoint();
    repo.addAiLog({
      novelId: novel.id,
      chapterId: request.chapterId || null,
      feature: "custom",
      provider: run.provider,
      model: run.model,
      cachedInputTokens: run.usage.cachedInputTokens,
      cacheReportedInputTokens: run.usage.cacheReportedInputTokens,
      promptTokens: run.usage.promptTokens,
      completionTokens: run.usage.completionTokens,
      latencyMs: run.usage.latencyMs,
      status:
        run.status === "aborted"
          ? "aborted"
          : run.status === "error" || run.incomplete
            ? "error"
            : "ok",
      error:
        run.error ||
        (run.truncated
          ? `truncated:${run.finishReason || "length"}${
              run.usage.reasoningTokens
                ? ` (reasoningTokens=${run.usage.reasoningTokens})`
                : ""
            }`
          : ""),
      promptPreview: request.message.slice(0, 600),
      responsePreview: run.summary.slice(0, 600),
    });
    repo.recordAiTokens(run.usage.totalTokens);
  }

  yield { type: "agent", run };
  yield {
    type: "done",
    usage: run.usage,
    ...(run.finishReason ? { finishReason: run.finishReason } : {}),
    ...(run.truncated ? { truncated: true } : {}),
  };
}
