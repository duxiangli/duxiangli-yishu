import type {
  AgentId,
  AiAction,
  AiChatRequest,
  AiFeature,
  AiStreamEvent,
  AiTaskRequest,
  AiUsage,
  ChatMessage,
} from "@/lib/types";
import { ApiError } from "@/lib/api-utils";
import {
  addAiLog,
  addMessage,
  createChatSession,
  getArchiveByChapter,
  getBlueprint,
  getChapter,
  getChatSession,
  getNovel,
  getSettings,
  listCharacters,
  listChatHistoryPage,
  listForeshadows,
  listLocations,
  listPresets,
  listWorld,
  upsertArchive,
  updateMessage,
  recordAiTokens,
} from "@/lib/repo";
import {
  ARCHIVE_TRUNCATED_MESSAGE,
  archiveLengthRules,
  archiveOutputBudget,
  MANUAL_ARCHIVE_RULES,
  manualArchiveBlock,
  mergeManualArchive,
  type ArchivePayload,
} from "@/lib/ai/archive-extract";
import { appendTaskConstraint, resolveTaskAuthorText } from "@/lib/ai/assist-brief";
import { assembleContext, isAiVisibleAtChapter, type AssembledContext } from "@/lib/ai/context";
import { buildCodexUserPrompt, CODEX_SYSTEM, formatCodexCatalog, type CodexItem, type CodexTurn } from "@/lib/ai/codex";
import { historyLimitsFor, trimChatHistory } from "@/lib/ai/history";
import {
  agentPreamble,
  extractJson,
  getAgent,
  htmlToText,
  renderTemplate,
  resolvePreset,
  styleAssetsPrompt,
  tailText,
  textToHtml,
} from "@/lib/ai/prompts";
import { isOutputLimitError, streamCompletion, type AiMessage, type ProviderChunk } from "@/lib/ai/provider";
import { resolveProfileForRole, streamUnifiedCompletion } from "@/lib/ai/providers/router";
import { hasBookMemoryDb } from "@/lib/memory/db";
import { estimateTokens, uid } from "@/lib/ui/cn";
import {
  absorbUsage,
  collectCompletion,
  contextTokens,
  emptyUsageBox,
  errorCode,
  errorMessage,
  handleChunk,
  makeAction,
  mergeContextConfig,
  proseAction,
  resolveTarget,
  settleUsage,
  type ResolvedTarget,
  type UsageBox,
} from "./engine-core";

/* ------------------------------ 会话参数 ------------------------------ */

export interface ChatRunParams extends AiChatRequest {
  signal?: AbortSignal;
}

export interface CodexRunParams {
  novelId: string;
  message: string;
  history?: CodexTurn[];
  draft?: CodexItem[];
  /** 当前章节正文节选（可选，建议 ≤2000 字）；传空则提示词里不带正文段。 */
  contextText?: string;
  signal?: AbortSignal;
}

export interface TaskRunParams extends AiTaskRequest {
  signal?: AbortSignal;
}

export interface ArchiveExtractParams {
  novelId: string;
  chapterId: string;
  /** 可选：面板模型选择器指定的档位（支持 profileId 或 profileId::model） */
  profileId?: string | null;
  /** 可选：面板模型选择器指定的同服务商具体模型名 */
  model?: string | null;
  signal?: AbortSignal;
}

/* ------------------------------ 流与日志助手 ------------------------------ */

interface StreamState {
  text: string;
  reported: UsageBox;
}

function freshState(): StreamState {
  return { text: "", reported: emptyUsageBox() };
}

function pumpChunks(iterator: AsyncIterable<ProviderChunk>, state: StreamState): AsyncGenerator<AiStreamEvent> {
  return (async function* relay() {
    for await (const chunk of iterator) {
      if (absorbUsage(chunk, state.reported)) continue;
      const event = handleChunk(chunk, (text) => {
        state.text += text;
      });
      if (event) yield event;
    }
  })();
}

function metaEvent(feature: AiFeature, target: ResolvedTarget): AiStreamEvent {
  return {
    type: "meta",
    runId: uid("run"),
    feature,
    provider: target.provider.name,
    model: target.model,
  };
}

interface OkLogFields {
  novelId: string;
  chapterId?: string | null;
  feature: AiFeature;
  provider: string;
  model: string;
  usage: AiUsage;
  promptPreview?: string;
  responsePreview?: string;
}

function logSuccess(fields: OkLogFields): void {
  const previews: { promptPreview?: string; responsePreview?: string } = {};
  if (fields.promptPreview !== undefined) previews.promptPreview = fields.promptPreview.slice(0, 600);
  if (fields.responsePreview !== undefined) previews.responsePreview = fields.responsePreview.slice(0, 600);
  addAiLog({
    novelId: fields.novelId,
    chapterId: fields.chapterId ?? null,
    feature: fields.feature,
    provider: fields.provider,
    model: fields.model,
    promptTokens: fields.usage.promptTokens,
    cachedInputTokens: fields.usage.cachedInputTokens,
    cacheReportedInputTokens: fields.usage.cacheReportedInputTokens,
    completionTokens: fields.usage.completionTokens,
    latencyMs: fields.usage.latencyMs,
    status: "ok",
    ...previews,
  });
}

interface FailureLogFields {
  novelId: string;
  chapterId?: string | null;
  feature: AiFeature;
  provider: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  latencyMs: number;
  error: string;
}

function logFailure(fields: FailureLogFields): void {
  addAiLog({
    novelId: fields.novelId,
    chapterId: fields.chapterId ?? null,
    feature: fields.feature,
    provider: fields.provider,
    model: fields.model,
    promptTokens: fields.promptTokens,
    completionTokens: fields.completionTokens,
    latencyMs: fields.latencyMs,
    status: "error",
    error: fields.error,
  });
}

/* ------------------------------ 对话 ------------------------------ */

const CONTEXT_GUARD_NOTE =
  "上下文按「只写正文里出现过的信息」原则提供；上下文没有的信息不要编造，不确定就写「待确认」。";

function historyWindow(sessionId: string): { messages: ChatMessage[]; trimmed: boolean } {
  const limits = historyLimitsFor(getSettings().defaultContext.contextBudget);
  const page = listChatHistoryPage(sessionId, limits.maxMessages);
  const { kept, trimmed } = trimChatHistory(page.items, limits);
  return { messages: kept, trimmed: page.hasMore || trimmed };
}

function composeChatMessages(history: ChatMessage[], system: string, userContent: string, historyTrimmed: boolean): AiMessage[] {
  const notice = historyTrimmed
    ? "\n\n（更早的对话记录已省略，请以最近的消息与上下文为准；不要追问被省略的内容。）"
    : "";
  const replayed: AiMessage[] = history.map((item) => ({
    role: item.role === "assistant" ? "assistant" : "user",
    content: item.content,
  }));
  return [{ role: "system", content: system + notice }, ...replayed, { role: "user", content: userContent }];
}

function contextBlock(context: AssembledContext): string {
  return context.text.trim() || "（暂无已保存的作品资料）";
}

function chatSystemPrompt(agentId: AgentId, presetPrompt: string, context: AssembledContext): string {
  const parts = [agentPreamble(agentId, getSettings()), presetPrompt];
  if (context.sections.some((section) => section.included)) parts.push(CONTEXT_GUARD_NOTE);
  return parts.filter(Boolean).join("\n\n");
}

function markAssistantFailed(messageId: string, content: string, message: string): void {
  try {
    updateMessage(messageId, { content, status: "error", error: message });
  } catch {
    /* 消息可能已被删除 */
  }
}

function resolveChatScope(
  params: ChatRunParams,
  sessionId: string | null,
): { session: NonNullable<ReturnType<typeof getChatSession>>; chapterId: string | null } {
  const existing = sessionId ? getChatSession(sessionId) : undefined;
  if (sessionId && !existing) throw new ApiError("会话不存在", 404);
  if (existing && existing.novelId !== params.novelId) throw new ApiError("会话不属于该作品", 404);
  const chapterId = params.chapterId ?? existing?.chapterId ?? null;
  if (chapterId) {
    const chapter = getChapter(chapterId);
    if (!chapter || chapter.novelId !== params.novelId) throw new ApiError("章节不属于该作品", 400);
  }
  if (existing) return { session: existing, chapterId };
  const created = createChatSession(params.novelId, {
    agentId: params.agentId ?? "supervisor",
    chapterId,
    mode: params.mode ?? "chat",
    title: params.message.trim().slice(0, 24) || "新对话",
  });
  return { session: created, chapterId };
}

function plannerInput(message: string, selection: string | undefined, context: AssembledContext): string {
  const selectionBlock = selection ? `\n\n【选中片段】\n${selection}` : "";
  return `【上下文】\n${contextBlock(context)}\n\n【作者需求】\n${message}${selectionBlock}`;
}

function plannerSystemPrompt(): string {
  return [
    agentPreamble("blueprint", getSettings()),
    "你是协作小组的策划。基于作品上下文与作者需求，写出一份简明的写作方案（chat）：目标、情绪走向、3–5 个关键节拍、要出现/避免的细节。不超过 400 字，不要写正文。",
  ].join("\n\n");
}

function writerSystemPrompt(): string {
  return [
    agentPreamble("writer", getSettings()),
    "按策划方案直接产出最终答复。若作者要的是正文，只输出正文，不要解释；若作者要的是建议，给出具体可执行的方案。",
  ].join("\n\n");
}

function writerInput(message: string, plan: string, context: AssembledContext): string {
  return `【作者需求】\n${message}\n\n【写作方案】\n${plan}\n\n【上下文】\n${contextBlock(context)}`;
}

export async function* runChatStream(params: ChatRunParams): AsyncGenerator<AiStreamEvent> {
  const beganAt = Date.now();
  let target: ResolvedTarget | null = null;
  let assistantMessageId: string | null = null;
  let replyText = "";
  let promptTokens = 0;
  let completionTokens = 0;
  const cacheUsage: { cachedInputTokens?: number; cacheReportedInputTokens?: number; reportedCost?: AiUsage["reportedCost"] } = {};
  let sessionId = params.sessionId ?? null;
  const feature: AiFeature = "chat";

  try {
    const scoped = resolveChatScope(params, sessionId);
    let session = scoped.session;
    const chapterId = scoped.chapterId;
    sessionId = session.id;
    const agentId = params.agentId ?? session.agentId;
    const mode = params.mode ?? session.mode;
    // 历史消息要在写入本轮 user 消息之前读取；超出预算的旧消息会被压缩掉
    const history = historyWindow(sessionId);
    addMessage(sessionId, { role: "user", content: params.message });

    const config = mergeContextConfig(params.context);
    const context = assembleContext({ novelId: params.novelId, chapterId, config, selection: params.selection, mentions: params.mentions });
    const novel = getNovel(params.novelId);
    const preset = resolvePreset(feature, listPresets(params.novelId), params.presetId, params.locale);
    const chatTarget = resolveTarget("chat");
    target = chatTarget;
    yield metaEvent(feature, chatTarget);

    const system = chatSystemPrompt(agentId, preset.systemPrompt, context);
    const userContent = renderTemplate(preset.userTemplate || "{{message}}", {
      novelTitle: novel?.title ?? "",
      genre: novel?.genre ?? "",
      context: contextBlock(context),
      message: params.message,
      selection: params.selection ?? "",
    });
    const messages = composeChatMessages(history.messages, system, userContent, history.trimmed);
    promptTokens = contextTokens(messages);

    assistantMessageId = addMessage(sessionId, {
      role: "assistant",
      content: "",
      status: "streaming",
      provider: chatTarget.provider.name,
      model: chatTarget.model,
    }).id;

    if (mode === "collaborate") {
      const plan = await collectCompletion(
        resolveTarget("chat"),
        [
          { role: "system", content: plannerSystemPrompt() },
          { role: "user", content: plannerInput(params.message, params.selection, context) },
        ],
        params.signal,
        700,
      );
      if (plan.text) yield { type: "reasoning", text: `【协作计划】\n${plan.text}` };
      const writeTarget = resolveTarget("prose");
      target = writeTarget;
      const writeMessages: AiMessage[] = [
        { role: "system", content: writerSystemPrompt() },
        { role: "user", content: writerInput(params.message, plan.text, context) },
      ];
      promptTokens =
        contextTokens(messages) +
        contextTokens([{ role: "user", content: plannerInput(params.message, params.selection, context) }]) +
        contextTokens(writeMessages);
      const writeState = freshState();
      for await (const event of pumpChunks(
        streamCompletion({
          provider: writeTarget.provider,
          model: writeTarget.model,
          thinkingLevel: writeTarget.thinkingLevel,
          messages: writeMessages,
          temperature: 0.85,
          maxTokens: config.maxTokens > 0 ? config.maxTokens : undefined,
          signal: params.signal,
        }),
        writeState,
      )) {
        if (event.type === "delta") replyText += event.text;
        yield event;
      }
      const firstCost = plan.reportedCost;
      const secondCost = writeState.reported.reportedCost;
      if (firstCost && secondCost && firstCost.currency === secondCost.currency) {
        cacheUsage.reportedCost = { ...firstCost, amount: firstCost.amount + secondCost.amount, complete: true };
      } else if (firstCost || secondCost) {
        cacheUsage.reportedCost = { ...(firstCost || secondCost)!, complete: false };
      }
      cacheUsage.cachedInputTokens = (plan.cachedInputTokens ?? 0) + (writeState.reported.cachedInputTokens ?? 0);
      cacheUsage.cacheReportedInputTokens =
        (plan.cacheReportedInputTokens ?? 0) + (writeState.reported.cacheReportedInputTokens ?? 0);
      const combinedPrompt = (plan.prompt || 0) + (writeState.reported.prompt || 0);
      completionTokens = writeState.reported.completion || 0;
      promptTokens = combinedPrompt > 0 ? combinedPrompt : promptTokens;
    } else {
      const state = freshState();
      for await (const event of pumpChunks(
        streamCompletion({
          provider: chatTarget.provider,
          model: chatTarget.model,
          thinkingLevel: chatTarget.thinkingLevel,
          messages,
          temperature: preset.temperature,
          maxTokens: config.maxTokens > 0 ? config.maxTokens : undefined,
          signal: params.signal,
        }),
        state,
      )) {
        if (event.type === "delta") replyText += event.text;
        yield event;
      }
      cacheUsage.cachedInputTokens = state.reported.cachedInputTokens;
      cacheUsage.cacheReportedInputTokens = state.reported.cacheReportedInputTokens;
      cacheUsage.reportedCost = state.reported.reportedCost;
      if (state.reported.prompt > 0) promptTokens = state.reported.prompt;
      completionTokens = state.reported.completion;
    }

    const usage = settleUsage(
      promptTokens,
      estimateTokens(replyText),
      { prompt: promptTokens, completion: completionTokens, ...cacheUsage },
      Date.now() - beganAt,
    );
    const actions: AiAction[] = [];
    updateMessage(assistantMessageId, { content: replyText, status: "complete", usage, actions });
    logSuccess({
      novelId: params.novelId,
      chapterId: params.chapterId ?? null,
      feature,
      provider: target.provider.name,
      model: target.model,
      usage,
      promptPreview: messages[messages.length - 1]?.content ?? "",
      responsePreview: replyText,
    });
    recordAiTokens(usage.totalTokens);
    yield { type: "done", usage, messageId: assistantMessageId };
  } catch (error) {
    const message = errorMessage(error);
    if (assistantMessageId) {
      markAssistantFailed(assistantMessageId, replyText, message);
      logFailure({
        novelId: params.novelId,
        chapterId: params.chapterId ?? null,
        feature,
        provider: target?.provider.name ?? "",
        model: target?.model ?? "",
        promptTokens,
        completionTokens: estimateTokens(replyText),
        latencyMs: Date.now() - beganAt,
        error: message,
      });
    }
    yield { type: "error", message, code: errorCode(error) };
  } finally {
    void sessionId;
  }
}

/* ------------------------------ 资料助手 ------------------------------ */

export async function* runCodexStream(params: CodexRunParams): AsyncGenerator<AiStreamEvent> {
  const beganAt = Date.now();
  let target: ResolvedTarget | null = null;
  let replyText = "";
  let promptTokens = 0;
  let completionTokens = 0;
  try {
    if (!getNovel(params.novelId)) throw new ApiError("作品不存在", 404);
    target = resolveTarget("chat");
    yield metaEvent("custom", target);
    const atOpening = <T extends { aiVisible: boolean; revealAtChapter: number | null }>(items: T[]): T[] =>
      items.filter((item) => isAiVisibleAtChapter(item, null));
    const catalog = formatCodexCatalog({
      worlds: atOpening(listWorld(params.novelId)),
      locations: atOpening(listLocations(params.novelId)),
      characters: atOpening(listCharacters(params.novelId)),
      foreshadows: listForeshadows(params.novelId),
    });
    const userContent = buildCodexUserPrompt({
      catalog,
      history: (params.history ?? []).slice(-6),
      draft: params.draft ?? [],
      message: params.message,
      contextText: params.contextText,
    });
    const messages: AiMessage[] = [
      { role: "system", content: CODEX_SYSTEM },
      { role: "user", content: userContent },
    ];
    promptTokens = contextTokens(messages);
    const state = freshState();
    for await (const event of pumpChunks(
      streamCompletion({
        provider: target.provider,
        model: target.model,
        thinkingLevel: target.thinkingLevel,
        messages,
        temperature: 0.2,
        maxTokens: 6000,
        signal: params.signal,
      }),
      state,
    )) {
      if (event.type === "delta") replyText += event.text;
      yield event;
    }
    if (state.reported.prompt > 0) promptTokens = state.reported.prompt;
    completionTokens = state.reported.completion;
    const usage = settleUsage(promptTokens, estimateTokens(replyText), state.reported, Date.now() - beganAt);
    logSuccess({
      novelId: params.novelId,
      chapterId: null,
      feature: "custom",
      provider: target.provider.name,
      model: target.model,
      usage,
      promptPreview: params.message,
      responsePreview: replyText,
    });
    recordAiTokens(usage.totalTokens);
    yield { type: "done", usage };
  } catch (error) {
    const message = errorMessage(error);
    if (target) {
      logFailure({
        novelId: params.novelId,
        chapterId: null,
        feature: "custom",
        provider: target.provider.name,
        model: target.model,
        promptTokens,
        completionTokens: completionTokens || estimateTokens(replyText),
        latencyMs: Date.now() - beganAt,
        error: message,
      });
    }
    yield { type: "error", message, code: errorCode(error) };
  }
}

/* ------------------------------ 定点任务 ------------------------------ */

const OUTLINE_ONLY_CONTEXT = { includeChapterSummaries: 0, includeArchives: false, includeCharacters: false, includeWorld: false, includeForeshadows: false, includeSelection: false, includeStyleGuide: true };

function novelOutlineMarkdown(novelId: string): string {
  const config = { ...mergeContextConfig(), ...OUTLINE_ONLY_CONTEXT };
  return assembleContext({ novelId, config }).text;
}

function safeBlueprintGoal(chapterId: string): string {
  try {
    return getBlueprint(chapterId).goal;
  } catch {
    return "";
  }
}

function taskVars(
  params: TaskRunParams,
  context: AssembledContext,
  chapterText: string,
  chapterTitle: string,
  chapterGoal: string,
  author: { message: string; instruction: string },
): Record<string, string | number> {
  return {
    novelTitle: "",
    genre: "",
    context: context.text,
    message: author.message,
    words: params.targetWords ?? 600,
    ratio: 1.6,
    instruction: author.instruction,
    selection: params.selection ?? "",
    chapter: chapterText,
    chapterTitle,
    chapterGoal,
    tail: tailText(chapterText, 1600),
    novelOutline: novelOutlineMarkdown(params.novelId),
    volumeOutline: "",
  };
}

export async function* runTaskStream(params: TaskRunParams): AsyncGenerator<AiStreamEvent> {
  const beganAt = Date.now();
  let target: ResolvedTarget | null = null;
  let replyText = "";
  try {
    const feature = params.feature;
    const chapter = params.chapterId ? getChapter(params.chapterId) : undefined;
    const chapterOutOfScope = Boolean(params.chapterId) && (!chapter || chapter.novelId !== params.novelId);
    if (chapterOutOfScope) throw new ApiError("章节不属于该作品", 400);
    const config = mergeContextConfig(params.context);
    const context = assembleContext({ novelId: params.novelId, chapterId: params.chapterId, config, selection: params.selection });
    const preset = resolvePreset(feature, listPresets(params.novelId), params.presetId, params.locale);
    target = resolveTarget(preset.modelRole);
    yield metaEvent(feature, target);

    const chapterText = chapter ? htmlToText(chapter.content) : "";
    const author = resolveTaskAuthorText(params.message, params.instruction);
    const userContent = renderTemplate(
      preset.userTemplate || "{{message}}",
      taskVars(params, context, chapterText, chapter?.title ?? "", chapter ? safeBlueprintGoal(chapter.id) : "", author),
    );
    const renderedUser = preset.userTemplate.includes("{{context}}")
      ? userContent
      : `【作品上下文】\n${context.text}\n\n${userContent}`;
    const finalUser = appendTaskConstraint(renderedUser, author.instruction);
    const messages: AiMessage[] = [
      { role: "system", content: `${preset.systemPrompt}\n${styleAssetsPrompt(getSettings())}` },
      { role: "user", content: finalUser },
    ];
    const promptTokens = contextTokens(messages);
    const state = freshState();
    for await (const event of pumpChunks(
      streamCompletion({
        provider: target.provider,
        model: target.model,
        thinkingLevel: target.thinkingLevel,
        messages,
        temperature: preset.temperature,
        maxTokens: config.maxTokens > 0 ? config.maxTokens : undefined,
        signal: params.signal,
      }),
      state,
    )) {
      if (event.type === "delta") replyText += event.text;
      yield event;
    }

    const usage = settleUsage(promptTokens, estimateTokens(replyText), state.reported, Date.now() - beganAt);
    const action = proseAction(feature, replyText, params.selection);
    if (action) yield { type: "action", action };
    logSuccess({
      novelId: params.novelId,
      chapterId: params.chapterId ?? null,
      feature,
      provider: target.provider.name,
      model: target.model,
      usage,
      promptPreview: finalUser,
      responsePreview: replyText,
    });
    recordAiTokens(usage.totalTokens);
    yield { type: "done", usage };
  } catch (error) {
    const message = errorMessage(error);
    yield { type: "error", message, code: errorCode(error) };
    logFailure({
      novelId: params.novelId,
      chapterId: params.chapterId ?? null,
      feature: params.feature,
      provider: target?.provider.name ?? "",
      model: target?.model ?? "",
      promptTokens: 0,
      completionTokens: 0,
      latencyMs: Date.now() - beganAt,
      error: message,
    });
  }
}

/* ------------------------------ 故事档案抽取 ------------------------------ */

function normalizeArchive(raw: unknown, fallbackSummary: string): ArchivePayload {
  const record = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const text = (value: unknown): string => (typeof value === "string" ? value : "");
  const list = (value: unknown, limit: number): Record<string, unknown>[] =>
    Array.isArray(value)
      ? value.filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null).slice(0, limit)
      : [];
  return {
    chapterSummary: text(record.chapterSummary) || fallbackSummary,
    characterStates: list(record.characterStates, 40).map((item) => ({
      name: text(item.name),
      state: text(item.state),
      changes: text(item.changes),
    })),
    settingStates: list(record.settingStates, 40).map((item) => ({
      title: text(item.title),
      state: text(item.state),
    })),
    ledger: list(record.ledger, 40).map((item) => ({
      name: text(item.name),
      delta: text(item.delta),
      balance: text(item.balance),
      note: text(item.note),
    })),
    timeline: list(record.timeline, 40).map((item) => ({
      storyTime: text(item.storyTime),
      event: text(item.event),
    })),
    foreshadows: list(record.foreshadows, 40).map((item) => ({
      title: text(item.title),
      status: text(item.status) || "planted",
      note: text(item.note),
    })),
    conflicts: list(record.conflicts, 10).map((item) => ({
      topic: text(item.topic),
      detail: text(item.detail),
      status: "pending" as const,
    })),
  };
}

/** 离线演示：根据已存资料拼一份合理的档案，保证无 API Key 也能完整体验 */
function demoArchivePayload(chapterId: string): Record<string, unknown> {
  const chapter = getChapter(chapterId);
  const scopeId = chapter?.novelId ?? "";
  const chapterText = chapter ? htmlToText(chapter.content).replace(/\s+/g, " ").trim() : "";
  const goal = chapter ? getBlueprint(chapter.id)?.goal : undefined;
  const summary = goal || chapterText.slice(0, 120) || "本章推进了主线冲突。";
  const roles = listCharacters(scopeId)
    .slice(0, 3)
    .map((character) => ({
      name: character.name,
      state: character.currentState || "本章结束时情绪紧绷，仍未做出最终决定",
      changes: "本章首次主动采取行动",
    }));
  const settings = listWorld(scopeId)
    .slice(0, 2)
    .map((setting) => ({ title: setting.title, state: "本章补充了一条使用限制" }));
  const threads = listForeshadows(scopeId)
    .slice(0, 2)
    .map((foreshadow) => ({ title: foreshadow.title, status: foreshadow.status, note: "本章有推进" }));
  return {
    chapterSummary: summary,
    characterStates: roles,
    settingStates: settings,
    ledger: [],
    timeline: [{ storyTime: "本章当夜", event: summary }],
    foreshadows: threads,
    conflicts: [],
  };
}

interface ArchiveAttemptAccounting {
  prompt: number;
  completion: number;
  cachedInputTokens: number;
  cacheReportedInputTokens: number;
  reportedCost?: AiUsage["reportedCost"];
  allReported: boolean;
}

function recordAttempt(acc: ArchiveAttemptAccounting, reported: UsageBox, estimatedPrompt: number, text: string): void {
  acc.prompt += reported.prompt || estimatedPrompt;
  acc.completion += reported.completion || estimateTokens(text);
  acc.cachedInputTokens += reported.cachedInputTokens ?? 0;
  acc.cacheReportedInputTokens += reported.cacheReportedInputTokens ?? 0;
  const cost = reported.reportedCost;
  if (!cost) {
    acc.allReported = false;
  } else if (acc.reportedCost && acc.reportedCost.currency === cost.currency) {
    acc.reportedCost = {
      ...cost,
      amount: acc.reportedCost.amount + cost.amount,
      complete: acc.reportedCost.complete && cost.complete,
    };
  } else if (acc.reportedCost) {
    acc.reportedCost = { ...acc.reportedCost, complete: false };
  } else {
    acc.reportedCost = { ...cost };
  }
}

function mergeAttemptUsage(usage: AiUsage, acc: ArchiveAttemptAccounting): AiUsage {
  const merged: AiUsage = {
    ...usage,
    promptTokens: usage.promptTokens + acc.prompt,
    completionTokens: usage.completionTokens + acc.completion,
  };
  merged.totalTokens = merged.promptTokens + merged.completionTokens;
  merged.cachedInputTokens = (merged.cachedInputTokens ?? 0) + acc.cachedInputTokens || undefined;
  merged.cacheReportedInputTokens = (merged.cacheReportedInputTokens ?? 0) + acc.cacheReportedInputTokens || undefined;
  if (acc.reportedCost) {
    if (merged.reportedCost && merged.reportedCost.currency === acc.reportedCost.currency) {
      merged.reportedCost = {
        ...merged.reportedCost,
        amount: merged.reportedCost.amount + acc.reportedCost.amount,
        complete: merged.reportedCost.complete && acc.reportedCost.complete && acc.allReported,
      };
    } else if (merged.reportedCost) {
      merged.reportedCost = { ...merged.reportedCost, complete: false };
    } else {
      merged.reportedCost = { ...acc.reportedCost, complete: false };
    }
  } else if (merged.reportedCost && !acc.allReported) {
    merged.reportedCost = { ...merged.reportedCost, complete: false };
  }
  return merged;
}

export async function* runArchiveExtract(params: ArchiveExtractParams): AsyncGenerator<AiStreamEvent> {
  const beganAt = Date.now();
  const chapter = getChapter(params.chapterId);
  if (!chapter || chapter.novelId !== params.novelId) throw new ApiError("章节不存在", 404);
  const gatewayCreds = resolveProfileForRole("extraction", params.profileId, params.model);
  const legacyTarget = gatewayCreds ? null : resolveTarget("chat");
  const providerName = gatewayCreds ? gatewayCreds.profile.name : legacyTarget!.provider.name;
  const modelName = gatewayCreds ? gatewayCreds.profile.model : legacyTarget!.model;
  yield {
    type: "meta",
    runId: uid("run"),
    feature: "archive-extract",
    provider: providerName,
    model: modelName,
  };

  const storedArchive = getArchiveByChapter(chapter.id);
  const manual = storedArchive?.generatedBy === "manual" ? storedArchive : null;
  const plain = htmlToText(chapter.content).trim();
  if (!plain) {
    yield { type: "error", message: "本章还没有正文，无法抽取档案。", code: "empty" };
    return;
  }

  const fallbackSummary = plain.replace(/\s+/g, " ").slice(0, 160);
  let payload: ArchivePayload;
  let replyText = "";
  let reported: UsageBox = emptyUsageBox();
  let estimatedPrompt = estimateTokens(plain);
  const accounting: ArchiveAttemptAccounting = {
    prompt: 0,
    completion: 0,
    cachedInputTokens: 0,
    cacheReportedInputTokens: 0,
    allReported: true,
  };

  if (!gatewayCreds && legacyTarget?.provider.kind === "demo") {
    payload = normalizeArchive(demoArchivePayload(chapter.id), fallbackSummary);
    replyText = JSON.stringify(payload);
    yield { type: "delta", text: replyText };
  } else {
    const preset = resolvePreset("archive-extract", listPresets(params.novelId));
    const config = mergeContextConfig({ includeChapterBlueprint: true, includeArchives: true });
    const context = assembleContext({ novelId: params.novelId, chapterId: chapter.id, config });
    const declaredMax = gatewayCreds
      ? gatewayCreds.profile.maxOutputTokens
      : legacyTarget!.provider.models.find((item) => item.id === legacyTarget!.model)?.maxOutputTokens;
    let parsed: unknown = null;
    for (let attempt = 0; ; attempt += 1) {
      const system = [
        preset.systemPrompt,
        archiveLengthRules(attempt > 0),
        manual ? MANUAL_ARCHIVE_RULES : "",
        "只输出 JSON，不要输出 Markdown 代码块以外的任何文字。",
      ]
        .filter(Boolean)
        .join("\n\n");
      const user = [
        `【已有事实】\n${context.text}`,
        manual ? manualArchiveBlock(manual) : "",
        `【本章正文】\n${plain.slice(0, 12000)}`,
      ]
        .filter(Boolean)
        .join("\n\n");
      const messages: AiMessage[] = [
        { role: "system", content: system },
        { role: "user", content: user },
      ];
      estimatedPrompt = estimateTokens(messages.map((item) => item.content).join("\n"));
      replyText = "";
      reported = emptyUsageBox();
      const maxTokens = archiveOutputBudget(declaredMax, attempt, config.maxTokens);
      try {
        if (gatewayCreds) {
          for await (const ev of streamUnifiedCompletion(
            "extraction",
            {
              systemDynamicSuffix: system,
              messages: [{ role: "user", content: user }],
              temperature: 0.2,
              maxOutputTokens: maxTokens,
              reasoningEffort: "off",
              signal: params.signal,
            },
            gatewayCreds.profile.id,
            gatewayCreds.profile.model,
          )) {
            if (ev.type === "usage") {
              if (typeof ev.inputTokens === "number") reported.prompt = ev.inputTokens;
              if (typeof ev.outputTokens === "number") reported.completion = ev.outputTokens;
              if (typeof ev.cacheReadTokens === "number") reported.cachedInputTokens = ev.cacheReadTokens;
            } else if (ev.type === "text_delta") {
              replyText += ev.text;
            }
          }
        } else {
          for await (const chunk of streamCompletion({
            provider: legacyTarget!.provider,
            model: legacyTarget!.model,
            thinkingLevel: legacyTarget!.thinkingLevel === "default" ? "off" : legacyTarget!.thinkingLevel,
            disableThinking: true,
            messages,
            temperature: 0.2,
            maxTokens,
            signal: params.signal,
          })) {
            if (absorbUsage(chunk, reported)) continue;
            if (chunk.type === "delta") replyText += chunk.text;
          }
        }
      } catch (error) {
        if (!isOutputLimitError(error) || params.signal?.aborted) throw error;
        recordAttempt(accounting, reported, estimatedPrompt, replyText);
        if (attempt >= 1) {
          yield { type: "error", message: ARCHIVE_TRUNCATED_MESSAGE, code: "length" };
          return;
        }
        continue;
      }
      parsed = extractJson(replyText);
      if (parsed !== null) break;
      recordAttempt(accounting, reported, estimatedPrompt, replyText);
      if (attempt >= 1) {
        yield {
          type: "error",
          message: "档案解析失败：模型连续两次没有返回完整 JSON。请重试或换用更稳定的模型。",
          code: "parse",
        };
        return;
      }
    }
    payload = normalizeArchive(parsed, fallbackSummary);
  }

  const manualMerge = manual ? mergeManualArchive(manual, payload) : null;
  const newConflicts = manualMerge ? manualMerge.newConflicts : 0;
  if (manualMerge) payload = manualMerge.payload;

  const archive = upsertArchive({
    novelId: params.novelId,
    chapterId: chapter.id,
    chapterTitle: chapter.title,
    chapterSummary: payload.chapterSummary,
    characterStates: payload.characterStates,
    settingStates: payload.settingStates,
    ledger: payload.ledger,
    timeline: payload.timeline,
    foreshadows: payload.foreshadows,
    conflicts: payload.conflicts,
    status: "fresh",
    sourceWordCount: chapter.wordCount,
    generatedBy: manual ? "manual" : "ai",
    model: modelName,
  });

  const baseUsage = settleUsage(estimatedPrompt, estimateTokens(replyText), reported, Date.now() - beganAt);
  const usage = mergeAttemptUsage(baseUsage, accounting);
  logSuccess({
    novelId: params.novelId,
    chapterId: chapter.id,
    feature: "archive-extract",
    provider: providerName,
    model: modelName,
    usage,
    responsePreview: replyText,
  });
  recordAiTokens(usage.totalTokens);

  const memoryEngineActive = hasBookMemoryDb(params.novelId);
  yield {
    type: "action",
    action: makeAction(
      "save-archive",
      `写入第${archive.orderIndex}章档案`,
      {
        archive,
        preservedManual: Boolean(manual),
        newConflicts,
        legacyOnly: memoryEngineActive,
        memoryEngineActive,
      },
      true,
    ),
  };
  yield { type: "done", usage };
}
