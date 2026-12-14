"use client";

/**
 * AI 助手面板（编辑器右栏 / 独立 AI 页面共用）
 *
 * 独立渲染约定：只依赖 lib 层与 components/ui/kit，不 import components/editor。
 */
import * as React from "react";
import { X } from "lucide-react";
import { localizedAgentName } from "@/lib/ai/agent-display";
import { broadcastRun, openAgentReview, requestAutoReview } from "@/lib/ai/agent/client";
import { useAgentRunResume } from "@/lib/ai/agent/use-run-resume";
import { resolvePatchOnlyRequest } from "@/lib/ai/agent/patch-only-request";
import { displayAgentReply } from "@/lib/ai/agent/reply";
import { isChapterOperation, type AgentRequest, type AgentRun } from "@/lib/ai/agent/types";
import { apiGet, apiPatch, apiPost, notifyDataChanged, streamAiAgent, useApi, useDataChanged } from "@/lib/client/api";
import { hubFetch, isLocalModeActive } from "@/lib/mobile/hub-connection";
import { textToInsertHtml, useEditorBridge } from "@/lib/editor/bridge";
import { useT } from "@/lib/i18n";
import type { AgentId, AiAction, AppSettings, ChatSession, DashboardStats, ProviderConfig } from "@/lib/types";
import { parseRoleAssignment, type AiProfilesStatePublic, type ModelOverrideSelection } from "@/lib/ai/providers/types";
import { AGENT_SKILLS, getAgentSkill } from "@/lib/ai/agent/v2/skills";
import type {
  AgentSkillId,
  AgentTraceItem,
  BeatPlanItem,
  BeatPlanPayload,
  BeatProgressState,
  ChiefEditorPreset,
  CriticReport,
  MemoryPatchProposal,
  TextPatchProposal,
} from "@/lib/ai/agent/v2/types";
import { AgentTraceCard } from "./AgentTraceCard";
import { BeatPlanCard } from "./BeatPlanCard";
import { EditorialOptionsPopover } from "./EditorialOptionsPopover";
import { PlaybookModal } from "./PlaybookModal";
import { copyText } from "@/lib/ui/clipboard";
import { cn } from "@/lib/ui/cn";
import { usePanelBreakpoints } from "@/lib/ui/hooks";
import { openSettingsDialog } from "@/components/settings/open";
import { useToast } from "@/components/ui/kit";
import { AgentPicker } from "./AgentPicker";
import { AiPanelHeader } from "./AiPanelHeader";
import { AiPanelMessages } from "./AiPanelMessages";
import { AiPanelOverlays } from "./AiPanelOverlays";
import { ArcCompactionCard } from "./ArcCompactionCard";
import { BalanceIndicator } from "./BalanceIndicator";
import { useMediaQuery } from "@/lib/ui/hooks";
import { ChatComposer } from "./ChatComposer";
import { ConflictQueueCard } from "./ConflictQueueCard";
import { ContextCapsuleBar } from "./ContextCapsuleBar";
import { useContextPreview } from "./ContextMeter";
import { MemoryDiffReviewCard, type ChapterDiffReviewResponse } from "./MemoryDiffReviewCard";
import { describeModelTarget } from "./model-info";
import { ModelPicker } from "./ModelPicker";
import { type DiffState, isRecord, readAgentRequestContext } from "./request-context";
import { SKILL_OPTIONS } from "./skills";
import type { PendingAction, UIMessage } from "./types";
import { UsageIndicator, ContextStatus } from "./UsageIndicator";
import { useAiChat, MAX_SESSION_TABS } from "./use-ai-chat";
import { useAiPanelState } from "./use-ai-panel-state";
import { ACTION_LABEL, actionToHtml, extractActionText, isBodyAction, listAgents, resolveAgent } from "./utils";

export interface AiPanelProps {
  novelId: string;
  /** 当前章节；独立 AI 页面等无章节场景可省略 */
  chapterId?: string | null;
  chapterTitle?: string | null;
  defaultAgentId?: AgentId;
  /** 提供时显示关闭按钮；移动端自动全屏 */
  onClose?: () => void;
  className?: string;
}

export function AiPanel({
  novelId,
  chapterId,
  chapterTitle,
  defaultAgentId = "supervisor",
  onClose,
  className,
}: AiPanelProps) {
  const bridge = useEditorBridge();
  const { toast } = useToast();
  const tr = useT();
  const { compact } = usePanelBreakpoints();

  const chat = useAiChat({ novelId, chapterId: chapterId ?? null, defaultAgentId });
  const chatRef = React.useRef(chat);
  chatRef.current = chat;

  const { data: settings, refresh: refreshSettings, setData: setSettingsData } = useApi<AppSettings>("/api/settings");
  const statsApi = useApi<DashboardStats>("/api/stats");
  const wasStreaming = React.useRef(false);
  const { data: providers, refresh: refreshProviders } = useApi<{ items: ProviderConfig[] }>("/api/providers");
  useDataChanged(refreshSettings, ["settings"]);
  useDataChanged(refreshProviders, ["providers"]);

  const agents = React.useMemo(() => listAgents(settings), [settings]);
  const hasAgentChoice = agents.length > 1 && !isLocalModeActive();
  const activeKey = chat.activeKey;
  const activeAgentId = chat.activeTab.agentId;
  const activeAgent = React.useMemo(() => resolveAgent(activeAgentId, settings), [activeAgentId, settings]);

  React.useEffect(() => {
    if (settings === undefined) return;
    if (agents.some((agent) => agent.id === activeAgentId)) return;
    chat.setAgent("supervisor");
  }, [activeAgentId, agents, chat.setAgent, settings]);

  React.useEffect(() => {
    if (wasStreaming.current && !chat.streaming) void statsApi.refresh();
    wasStreaming.current = chat.streaming;
  }, [chat.streaming, statsApi.refresh]);

  const panel = useAiPanelState({
    novelId,
    activeKey,
    messageCount: chat.activeTab.messages.length,
    settings,
    setSettingsData,
  });

  const gatewayApi = useApi<AiProfilesStatePublic>("/api/ai/providers");
  const enabledProfiles = React.useMemo(
    () => (gatewayApi.data?.profiles ?? []).filter((p) => p.enabled),
    [gatewayApi.data?.profiles],
  );
  const [selectedProfileId, setSelectedProfileId] = React.useState<string>("");
  const [sessionModelOverrideMap, setSessionModelOverrideMap] = React.useState<Record<string, ModelOverrideSelection | null>>({});
  const sessionModelOverride = sessionModelOverrideMap[activeKey] ?? null;
  const lastOverrideTaskIdRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    const taskId = panel.task?.id ?? null;
    if (!taskId || taskId === lastOverrideTaskIdRef.current) return;
    lastOverrideTaskIdRef.current = taskId;
    if (panel.task?.modelOverride) {
      setSessionModelOverrideMap((prev) => ({ ...prev, [activeKey]: panel.task?.modelOverride ?? null }));
    }
  }, [activeKey, panel.task?.id, panel.task?.modelOverride]);

  const activeGatewayProfile = React.useMemo(() => {
    if (sessionModelOverride) {
      const overridden = enabledProfiles.find((p) => p.id === sessionModelOverride.profileId);
      if (overridden) {
        return sessionModelOverride.model ? { ...overridden, model: sessionModelOverride.model } : overridden;
      }
    }
    // roleAssignments 可能存为 { profileId, model } 对象，必须走统一解析，绝不能当字符串直接比对
    const assigned = parseRoleAssignment(gatewayApi.data?.roleAssignments?.writing);
    const id = selectedProfileId || assigned?.profileId || gatewayApi.data?.defaultProfileId || "";
    const base = enabledProfiles.find((p) => p.id === id) ?? enabledProfiles[0] ?? null;
    // 命中按任务分流指定的具体模型时，覆盖显示与请求用的模型名
    if (base && assigned?.model && assigned.profileId === base.id) return { ...base, model: assigned.model };
    return base;
  }, [enabledProfiles, gatewayApi.data?.defaultProfileId, gatewayApi.data?.roleAssignments?.writing, selectedProfileId, sessionModelOverride]);

  const target = React.useMemo(() => {
    if (activeGatewayProfile) {
      return {
        providerId: activeGatewayProfile.id,
        providerName: activeGatewayProfile.name,
        providerKind: "deepseek" as const,
        model: activeGatewayProfile.model,
        modelLabel: activeGatewayProfile.model,
        contextWindow: activeGatewayProfile.contextWindow ?? null,
        maxOutputTokens: activeGatewayProfile.maxOutputTokens ?? null,
        ready: Boolean(activeGatewayProfile.model.trim()),
      };
    }
    return describeModelTarget(settings, providers?.items, "chat");
  }, [activeGatewayProfile, settings, providers]);

  const getContextSelection = React.useCallback(() => bridge?.getSelectionText().trim() ?? "", [bridge]);
  const preview = useContextPreview({
    novelId,
    chapterId: chapterId ?? null,
    config: panel.contextConfig,
    getSelection: getContextSelection,
    mentions: panel.mentions,
    excludedTagIds: panel.excludedTagIds,
    contextWindow: target?.contextWindow ?? undefined,
  });

  // 切书或切章时清空临时剔除胶囊与归档提示
  React.useEffect(() => {
    panel.restoreExcludedTags();
  }, [novelId, chapterId, panel.restoreExcludedTags]);

  const [diffReviewData, setDiffReviewData] = React.useState<ChapterDiffReviewResponse | null>(null);
  const [extractingMemory, setExtractingMemory] = React.useState(false);
  const [arcHint, setArcHint] = React.useState<{ needed: boolean; startSeq: number; endSeq: number } | null>(null);
  const [activeArcRange, setActiveArcRange] = React.useState<{ startSeq: number; endSeq: number; isStale?: boolean } | null>(null);

  const refreshMemoryDiff = React.useCallback(async () => {
    if (!novelId || !chapterId) {
      setDiffReviewData(null);
      return;
    }
    try {
      const res = await apiGet<ChapterDiffReviewResponse>(
        `/api/memory/diffs/${encodeURIComponent(chapterId)}?novelId=${encodeURIComponent(novelId)}`,
      );
      setDiffReviewData(res?.diff ? res : null);
    } catch {
      setDiffReviewData(null);
    }
  }, [novelId, chapterId]);

  React.useEffect(() => {
    void refreshMemoryDiff();
  }, [refreshMemoryDiff]);

  const [conflictQueueOpen, setConflictQueueOpen] = React.useState(false);
  const [switchingModel, setSwitchingModel] = React.useState(false);
  const [activeSkill, setActiveSkill] = React.useState<AgentSkillId>("scene_writer");
  const [chiefEditorPreset, setChiefEditorPreset] = React.useState<ChiefEditorPreset>("auto");
  const [pauseOnMajorFork, setPauseOnMajorFork] = React.useState(true);
  const [enableBeatPlan, setEnableBeatPlan] = React.useState(false);
  const [enableCritic, setEnableCritic] = React.useState(true);
  const [allowMcp, setAllowMcp] = React.useState(false);
  const [v2Traces, setV2Traces] = React.useState<AgentTraceItem[]>([]);
  const [v2BeatPlan, setV2BeatPlan] = React.useState<BeatPlanPayload | null>(null);
  const [v2ComposeMode, setV2ComposeMode] = React.useState<"whole_chapter" | "beat_by_beat">("beat_by_beat");
  const [v2BeatProgress, setV2BeatProgress] = React.useState<BeatProgressState | null>(null);
  const [v2TextPatches, setV2TextPatches] = React.useState<TextPatchProposal[]>([]);
  /** 最近一轮含 pending 章节候选的 run：右侧提案面板据此联动打开左侧 AgentReview */
  const [v2ReviewTarget, setV2ReviewTarget] = React.useState<{ run: AgentRun; changeId: string } | null>(null);
  const [v2MemoryPatches, setV2MemoryPatches] = React.useState<MemoryPatchProposal[]>([]);
  const [v2CriticReport, setV2CriticReport] = React.useState<CriticReport | null>(null);
  const [criticRepairUsed, setCriticRepairUsed] = React.useState(false);
  const [criticRepairing, setCriticRepairing] = React.useState(false);
  const [playbookOpen, setPlaybookOpen] = React.useState(false);
  const lastDraftTextRef = React.useRef("");
  const lastAssistantIdRef = React.useRef<string | null>(null);
  const lastAgentPromptRef = React.useRef("");
  const approvedBeatsRef = React.useRef<BeatPlanItem[] | undefined>(undefined);
  const suppressCriticOnceRef = React.useRef(false);

  useDataChanged(() => {
    void gatewayApi.refresh();
  });

  const handleSwitchGatewayModel = React.useCallback(
    async (profileId: string, nextModel: string) => {
      if (!nextModel.trim() || switchingModel) return;
      setSwitchingModel(true);
      try {
        const next = await apiPatch<AiProfilesStatePublic>("/api/ai/providers", {
          profile: { id: profileId, model: nextModel.trim() },
        });
        gatewayApi.setData(next);
        notifyDataChanged("providers");
      } catch (error) {
        toast({
          title: tr("切换模型失败"),
          description: error instanceof Error ? error.message : String(error),
          tone: "error",
        });
      } finally {
        setSwitchingModel(false);
      }
    },
    [gatewayApi, switchingModel, toast, tr],
  );
  const [conflictGate, setConflictGate] = React.useState<{
    blocked: boolean;
    unresolvedCount: number;
    threshold: number;
  }>({ blocked: false, unresolvedCount: 0, threshold: 5 });

  const refreshConflictGate = React.useCallback(async () => {
    if (!novelId) return;
    try {
      const res = await apiGet<{ gate: { blocked: boolean; unresolvedCount: number; threshold: number } }>(
        `/api/memory/conflicts?novelId=${encodeURIComponent(novelId)}&resolution=open&limit=1`,
      );
      if (res?.gate) setConflictGate(res.gate);
    } catch {
      /* ignore when memory db not yet initialized */
    }
  }, [novelId]);

  React.useEffect(() => {
    void refreshConflictGate();
  }, [refreshConflictGate]);

  useDataChanged(() => {
    void refreshMemoryDiff();
    void refreshConflictGate();
    preview.refresh();
  }, ["memory", "chapters"]);

  const handleExtractChapter = React.useCallback(async () => {
    if (!novelId || !chapterId || extractingMemory) return;
    setExtractingMemory(true);
    try {
      await bridge?.flush?.();
      const res = await apiPost<{ skipped?: boolean; state?: string }>("/api/memory/extract", {
        novelId,
        chapterId,
        trigger: "manual",
      });
      notifyDataChanged("memory");
      if (!res?.skipped) {
        toast({ title: tr("本章状态已抽取，请审阅后确认入账"), tone: "success" });
        await refreshMemoryDiff();
      }
    } catch (error) {
      toast({
        title: tr("抽取本章状态失败"),
        description: error instanceof Error ? error.message : String(error),
        tone: "error",
      });
    } finally {
      setExtractingMemory(false);
    }
  }, [novelId, chapterId, extractingMemory, bridge, refreshMemoryDiff, toast, tr]);

  const [historyOpen, setHistoryOpen] = React.useState(false);
  const [contextOpen, setContextOpen] = React.useState(false);
  const [agentSheetOpen, setAgentSheetOpen] = React.useState(false);
  const [pendingAction, setPendingAction] = React.useState<PendingAction | null>(null);
  const [diffState, setDiffState] = React.useState<DiffState | null>(null);
  const [compareOpen, setCompareOpen] = React.useState(false);
  const [compareStreaming, setCompareStreaming] = React.useState(false);
  const handleCompareStreaming = React.useCallback((streaming: boolean) => setCompareStreaming(streaming), []);

  const openContextPreview = React.useCallback(() => {
    preview.refresh();
    setContextOpen(true);
  }, [preview.refresh]);

  const sendingRef = React.useRef(false);
  const [preparing, setPreparing] = React.useState(false);
  const activeTabKeyRef = React.useRef(chat.activeKey);
  activeTabKeyRef.current = chat.activeKey;
  const codexAbortRef = React.useRef<AbortController | null>(null);
  const editAbortRef = React.useRef<AbortController | null>(null);
  const compareAbortRef = React.useRef<AbortController | null>(null);
  const wasCompareStreaming = React.useRef(false);

  React.useEffect(() => {
    if (wasCompareStreaming.current && !compareStreaming) void statsApi.refresh();
    wasCompareStreaming.current = compareStreaming;
  }, [compareStreaming, statsApi.refresh]);

  const agentRunIdRef = React.useRef(0);
  const continuation = React.useRef<{ tab: string; runId: string; prefix: string; patchOnly?: boolean; skipReadTools?: boolean; scenePackText?: string; chapterId?: string | null; originalPrompt?: string } | null>(null);
  const agentRunTabKeyRef = React.useRef<string | null>(null);
  /** 当前轮次在云端的 runId 与对应气泡：断线续接与显式取消都靠它。 */
  const activeCloudRunRef = React.useRef<{ runId: string; assistantId: string; tabKey: string } | null>(null);
  const resume = useAgentRunResume(
    {
      onProgress: ({ snapshot, run, live }) => {
        const active = activeCloudRunRef.current;
        if (!live || !active) return;
        chat.patchExchange(active.assistantId, {
          agentRun: run,
          content: snapshot.finalText || run.summary || tr("已重新连接，正在同步云端进度…"),
          status: snapshot.finished ? (run.status === "error" ? "error" : "complete") : "streaming",
          ...(snapshot.error ? { error: snapshot.error } : {}),
        });
      },
      onSettled: ({ run, live }) => {
        const active = activeCloudRunRef.current;
        if (live && active) {
          chat.patchExchange(active.assistantId, {
            agentRun: run,
            content: run.summary || tr("云端进度已同步"),
            status: run.status === "error" ? "error" : run.status === "aborted" ? "aborted" : "complete",
            ...(run.error ? { error: run.error } : {}),
          });
        } else {
          // 页面已重载、没有可回填的气泡：广播 + 提示，让左侧 AgentReview 接手。
          broadcastRun(run);
          toast({ title: tr("云端进度已同步"), tone: "success" });
        }
        const pendingChapter = run.changes.find((change) => change.kind === "chapter" && change.state === "pending");
        if (pendingChapter) setV2ReviewTarget({ run, changeId: pendingChapter.id });
        activeCloudRunRef.current = null;
      },
      onFailed: (message) => {
        toast({ title: tr("云端进度同步失败"), description: message, tone: "error" });
      },
    },
    { novelId, chapterId: chapterId ?? null },
  );

  // 刷新重载 / 切回前台：检测未完结的 runId 并自动续接云端进度。
  React.useEffect(() => {
    const tryResume = () => {
      if (activeCloudRunRef.current || resume.isResuming()) return;
      const slot = resume.readSlot();
      if (!slot || slot.novelId !== novelId) return;
      toast({ title: tr("已重新连接，正在同步云端进度…") });
      resume.resume(slot, false);
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") tryResume();
    };
    tryResume();
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [novelId, resume, toast, tr]);

  React.useEffect(() => {
    setPreparing(false);
    return () => {
      agentRunIdRef.current += 1;
      codexAbortRef.current?.abort();
      editAbortRef.current?.abort();
      compareAbortRef.current?.abort();
      chat.stop();
      sendingRef.current = false;
    };
  }, [novelId, chat.stop]);

  React.useEffect(() => {
    if (!panel.followingRef.current) return;
    const frame = requestAnimationFrame(() => {
      if (panel.followingRef.current) panel.scrollToLatest();
      else panel.setHasNewProgress(true);
    });
    return () => cancelAnimationFrame(frame);
  }, [chat.activeTab.messages, panel.followingRef, panel.scrollToLatest, panel.setHasNewProgress]);

  const noProvider = Boolean(settings) && providers !== undefined && (!target || !target.ready);
  const narrow = useMediaQuery("(max-width: 767px)");
  const activeProvider = React.useMemo(
    () => providers?.items.find((provider) => provider.id === target?.providerId) ?? null,
    [providers, target],
  );

  const sendAgent = React.useCallback(async (text: string, retryMessage?: UIMessage) => {
    if (!text.trim() || chat.streaming || compareStreaming || sendingRef.current) return;
    const runId = ++agentRunIdRef.current;
    sendingRef.current = true;
    setPreparing(true);
    const originalKey = chat.activeKey;
    const savedRequest = retryMessage ? readAgentRequestContext(retryMessage) : undefined;
    // 「按诊断修改」的 patchOnly / 附带报告 / 目标章节合并与清空规则集中在纯函数里（见 patch-only-request.ts）
    const chosen = continuation.current;
    const continuationActive = !retryMessage && chosen?.tab === originalKey && text.startsWith(chosen.prefix);
    const patchOnlyRequest = resolvePatchOnlyRequest({
      retry: Boolean(retryMessage),
      savedPatchOnly: savedRequest?.patchOnly,
      savedSkipReadTools: savedRequest?.skipReadTools,
      savedScenePackText: savedRequest?.scenePackText,
      savedChapterId: savedRequest?.chapterId,
      task: panel.task,
      continuation: chosen,
      continuationActive,
      text,
      fallbackChapterId: chapterId ?? null,
    });
    const requestContext = {
      agentId: savedRequest?.agentId ?? chat.activeTab.agentId,
      chapterId: patchOnlyRequest.chapterId,
      context: savedRequest?.context ?? panel.contextConfig,
      mentions: retryMessage ? (savedRequest?.mentions ?? []) : [...panel.mentions],
      selection: retryMessage
        ? savedRequest?.selection
        : panel.contextConfig.includeSelection
          ? (panel.task ? panel.task.selection : bridge?.getSelectionText().trim() || undefined)
          : undefined,
      snapshot: retryMessage ? savedRequest?.snapshot : undefined,
      scenePackText: patchOnlyRequest.scenePackText,
      memes: retryMessage ? savedRequest?.memes : panel.task?.memes,
      patchOnly: patchOnlyRequest.patchOnly,
      skipReadTools: patchOnlyRequest.skipReadTools,
    };
    const selection = requestContext.selection;
    const writingPreset = retryMessage ? undefined : /^shortcut-(continue|expand|polish|deai)$/.exec(panel.task?.id ?? "")?.[1] as AgentRequest["writingPreset"];
    const range = !retryMessage && selection && selection === bridge?.getSelectionText().trim()
      && bridge?.getChapterId?.() === requestContext.chapterId ? bridge.getSelectionRange?.() : undefined;
    const selectionReference = range ? { ...range, chapterTitle: chapterTitle ?? "" } : undefined;

    try {
      await bridge?.flush?.();
    } catch {
      if (runId === agentRunIdRef.current) {
        sendingRef.current = false;
        setPreparing(false);
      }
      return;
    }
    if (runId !== agentRunIdRef.current) return;

    const historyMessages = retryMessage
      ? chat.activeTab.messages.slice(0, Math.max(0, chat.activeTab.messages.findIndex((m) => m.id === retryMessage.id) - 1))
      : chat.activeTab.messages;
    const history = historyMessages.filter((m) => m.status !== "streaming").slice(-10).map((m) => ({ role: m.role, content: m.content }));
    const previous = [...(retryMessage ? [retryMessage] : chat.activeTab.messages)].reverse().flatMap((m) => m.actions).find((a) => a.type === "agent-run");
    const lastRunId = previous && typeof previous.payload === "object" && previous.payload ? (previous.payload as { runId?: string }).runId : undefined;
    const previousRunId = continuationActive && chosen ? chosen.runId : lastRunId;
    const references = requestContext.mentions;
    const attached = panel.referenceSnapshots[originalKey];
    const snapshot = requestContext.snapshot ?? (retryMessage ? undefined : panel.task?.snapshot ?? (attached && (!attached.id || references.some((m) => m.type === attached.kind && m.id === attached.id)) ? attached : undefined));
    requestContext.snapshot = snapshot;

    const sessionId = await chat.prepareSession();
    if (runId !== agentRunIdRef.current) return;
    if (activeTabKeyRef.current !== originalKey) {
      sendingRef.current = false;
      setPreparing(false);
      return;
    }

    const assistantId = chat.beginExchange(patchOnlyRequest.outgoingText, retryMessage?.id, selection ? {
      id: String(runId),
      type: "selection-reference",
      label: "引用正文",
      payload: { text: selection, reference: selectionReference },
      applied: false,
    } : undefined);
    setPreparing(false);
    const controller = new AbortController();
    editAbortRef.current = controller;
    agentRunTabKeyRef.current = originalKey;
    if (continuation.current?.tab === originalKey && !retryMessage) continuation.current = null;
    panel.setDraft("");
    panel.setMentions([]);
    panel.setTask(null);
    panel.setReferenceSnapshots((prev) => ({ ...prev, [originalKey]: undefined }));

    let currentRun: AgentRun | undefined;
    let streamDone = false;
    let agentThought: UIMessage["agentThought"];
    let agentReply = "";
    let action: AiAction | undefined;
    const receiveRun = (run: AgentRun) => {
      const newlyReady = run.status === "ready" && currentRun?.status !== "ready";
      currentRun = run;
      const pendingChapter = run.changes.find((change) => change.kind === "chapter" && !isChapterOperation(change) && change.state === "pending");
      if (pendingChapter) setV2ReviewTarget({ run, changeId: pendingChapter.id });
      else if (run.status !== "running") setV2ReviewTarget(null);
      if (newlyReady && activeTabKeyRef.current === originalKey && pendingChapter) {
        requestAutoReview(run);
      }
    };

    try {
      await streamAiAgent({
        novelId,
        chapterId: requestContext.chapterId,
        sessionId: sessionId || undefined,
        agentId: requestContext.agentId,
        message: patchOnlyRequest.outgoingText,
        snapshot,
        scenePackText: requestContext.scenePackText,
        memes: requestContext.memes,
        history,
        previousRunId,
        retryRunId: retryMessage ? previousRunId : undefined,
        selection,
        selectionReference,
        mentions: references,
        context: requestContext.context,
        profileId: sessionModelOverride
          ? sessionModelOverride.profileId
          : !retryMessage && (panel.task?.id.startsWith("archive-conflict") || ((!panel.task?.skillId && activeSkill === "chief_editor") || panel.task?.skillId === "chief_editor"))
            ? undefined
            : activeGatewayProfile?.id,
        ...(sessionModelOverride?.model ? { model: sessionModelOverride.model } : {}),
        ...(activeGatewayProfile ? (() => {
          const baseSkillId = !retryMessage && panel.task?.skillId ? panel.task.skillId : activeSkill;
          // 防只读技能粘滞：patchOnly / skipReadTools 改稿发送时若面板仍停在只读技能，强制切回 scene_writer
          const needsWritableSkill = Boolean(patchOnlyRequest.patchOnly || patchOnlyRequest.skipReadTools);
          const routedSkillId = needsWritableSkill && getAgentSkill(baseSkillId).readOnly ? "scene_writer" : baseSkillId;
          const routedSpec =
            (!retryMessage && panel.task?.skillId) || routedSkillId !== activeSkill
              ? getAgentSkill(routedSkillId)
              : null;
          const lastPausedRun =
            routedSkillId === "chief_editor" && !retryMessage
              ? [...chat.activeTab.messages].reverse().find((m) => Boolean(m.agentRun?.chiefEditorPaused))?.agentRun
              : undefined;
          return {
            skill: routedSkillId,
            ...(routedSkillId === "chief_editor"
              ? {
                  chiefEditorPreset,
                  pauseOnMajorFork,
                  ...(lastPausedRun?.chiefEditorPaused ? { resumeFromRunId: lastPausedRun.id } : {}),
                }
              : {}),
            enableBeatPlan: routedSpec ? routedSpec.defaultEnableBeatPlan : enableBeatPlan,
            approvedBeats: approvedBeatsRef.current,
            composeMode: approvedBeatsRef.current && approvedBeatsRef.current.length >= 2 ? v2ComposeMode : undefined,
            enableCritic: suppressCriticOnceRef.current ? false : (routedSpec ? routedSpec.defaultEnableCritic : enableCritic),
            allowMcp: routedSpec ? routedSpec.allowMcpByDefault : allowMcp,
          };
        })() : {}),
        excludedTagIds: panel.excludedTagIds.length > 0 ? panel.excludedTagIds : undefined,
        castEntityIds: panel.task?.castEntityIds?.length ? panel.task.castEntityIds : undefined,
        mode: panel.task?.mode,
        patchOnly: patchOnlyRequest.patchOnly,
        skipReadTools: patchOnlyRequest.skipReadTools,
        writingPreset,
      }, {
        signal: controller.signal,
        onEvent: (event) => {
          if (runId !== agentRunIdRef.current) return;
          if (event.type === "meta") {
            chat.patchExchange(assistantId, { provider: event.provider, model: event.model });
            // 拿到 runId 立刻写恢复槽：锁屏 / 断网 / 刷新后靠它把云端进度接回来。
            if (event.runId) {
              activeCloudRunRef.current = { runId: event.runId, assistantId, tabKey: originalKey };
              resume.track({
                runId: event.runId,
                novelId,
                chapterId: requestContext.chapterId ?? null,
                tabKey: originalKey,
                assistantId,
              });
            }
          }
          if (event.type === "action") {
            const payload = isRecord(event.action.payload) ? event.action.payload : {};
            action = { ...event.action, payload: { ...payload, requestContext: payload.requestContext ?? requestContext } };
            chat.patchExchange(assistantId, { actions: [action] });
          }
          if (event.type === "agent") {
            receiveRun(event.run);
            agentThought = undefined;
            agentReply = "";
            chat.patchExchange(assistantId, {
              agentRun: event.run,
              agentThought,
              agentReply,
              content: event.run.summary || (event.run.status === "running" ? tr("正在处理任务") : ""),
              status: event.run.status === "running" ? "streaming" : event.run.status === "error" ? "error" : event.run.status === "aborted" ? "aborted" : "complete",
              error: event.run.error,
              usage: event.run.usage,
            });
          }
          if (event.type === "agent-thinking" && currentRun) {
            const { phase, thought } = event;
            if (phase === "end") {
              agentThought = undefined;
              if (thought.text.trim()) currentRun = { ...currentRun, thoughts: [...(currentRun.thoughts ?? []), thought] };
              chat.patchExchange(assistantId, { agentRun: currentRun, agentThought });
            } else {
              const nextText = agentThought?.id === thought.id ? agentThought.text + thought.text : thought.text;
              agentThought = { ...thought, text: nextText };
              if (phase === "start") agentReply = "";
              chat.patchExchange(assistantId, { agentThought, agentReply });
            }
          }
          if (event.type === "delta") {
            agentReply += event.text;
            lastDraftTextRef.current = agentReply;
            lastAssistantIdRef.current = assistantId;
            chat.patchExchange(assistantId, { agentReply });
          }
          if (event.type === "tool_call_start") {
            setV2Traces((prev) => [
              ...prev,
              {
                id: event.id,
                step: event.step,
                toolName: event.name,
                argsSummary: event.argsSummary,
                status: "running",
                ...(event.parallelGroupId ? { parallelGroupId: event.parallelGroupId } : {}),
              },
            ]);
          }
          if (event.type === "tool_call_result") {
            setV2Traces((prev) =>
              prev.map((item) =>
                item.id === event.id
                  ? {
                      ...item,
                      ok: event.ok,
                      resultSummary: event.summary,
                      durationMs: event.durationMs,
                      status: event.ok ? "done" : "error",
                      ...(event.parallelGroupId ? { parallelGroupId: event.parallelGroupId } : {}),
                    }
                  : item,
              ),
            );
          }
          if (event.type === "beat_plan") {
            setV2BeatPlan(event.plan);
          }
          if (event.type === "beat_progress") {
            setV2BeatProgress({
              beatIndex: event.beatIndex,
              totalBeats: event.totalBeats,
              status: event.status,
              tier1IssuesCount: event.tier1IssuesCount,
            });
          }
          if (event.type === "text_patch") {
            setV2TextPatches((prev) => [...prev, event.proposal]);
          }
          if (event.type === "memory_patch_proposal") {
            setV2MemoryPatches((prev) => [...prev, event.proposal]);
          }
          if (event.type === "critic_report") {
            setV2CriticReport(event.report);
          }
          if (event.type === "agent-preview" && currentRun) {
            currentRun = { ...currentRun, preview: currentRun.preview + event.text };
            chat.patchExchange(assistantId, { agentRun: currentRun });
          }
          if (event.type === "error") chat.patchExchange(assistantId, { agentThought: undefined, agentReply: "", status: "error", error: event.message, content: currentRun?.summary || tr("任务未完成") });
          if (event.type === "done") chat.patchExchange(assistantId, { usage: event.usage });
        },
      });
      streamDone = true;
    } catch (e) {
      const cloudRun = activeCloudRunRef.current;
      const unexpectedBreak = !controller.signal.aborted && runId === agentRunIdRef.current && Boolean(cloudRun);
      if (unexpectedBreak && cloudRun) {
        // SSE 意外中断（手机锁屏 / 切微信 / 网络抖动）：不报错，直接轮询续接云端进度。
        chat.patchExchange(assistantId, {
          agentThought: undefined,
          content: tr("已重新连接，正在同步云端进度…"),
          status: "streaming",
        });
        resume.resume(
          {
            runId: cloudRun.runId,
            novelId,
            chapterId: requestContext.chapterId ?? null,
            at: Date.now(),
            tabKey: cloudRun.tabKey,
            assistantId: cloudRun.assistantId,
          },
          true,
        );
      } else if (runId === agentRunIdRef.current) {
        const aborted = controller.signal.aborted;
        const content = aborted && !currentRun?.answering ? "" : currentRun?.summary || tr("任务未完成");
        const error = aborted
          ? currentRun?.changes.some((change) => change.state === "pending") ? tr("已停止，完成的候选已保留") : tr("已停止")
          : e instanceof Error ? e.message : tr("任务失败");
        const agentRun = aborted && currentRun ? { ...currentRun, status: "aborted" as const, summary: content, error } : currentRun;
        chat.patchExchange(assistantId, { agentRun, agentThought: undefined, agentReply: "", status: aborted ? "aborted" : "error", content, error });
      }
      if (action && !unexpectedBreak && runId === agentRunIdRef.current) {
        const savedRunId = (action.payload as { runId: string }).runId;
        try {
          const saved = await apiGet<AgentRun>(`/api/ai/agent/${savedRunId}?novelId=${encodeURIComponent(novelId)}`);
          if (runId === agentRunIdRef.current && (!controller.signal.aborted || saved.status !== "running")) {
            receiveRun(saved);
            chat.patchExchange(assistantId, { agentRun: saved });
          }
        } catch {}
      }
    } finally {
      // 流正常收尾：清掉恢复槽，别让下一次刷新误续接一个已完结的 run。
      if (streamDone && !resume.isResuming()) {
        resume.release(activeCloudRunRef.current?.runId);
        activeCloudRunRef.current = null;
      }
      if (currentRun?.changes.some((change) => change.kind === "blueprint")) notifyDataChanged("blueprint-review");
      if (runId === agentRunIdRef.current) {
        sendingRef.current = false;
        editAbortRef.current = null;
        if (agentRunTabKeyRef.current === originalKey) agentRunTabKeyRef.current = null;
        await chat.endExchange({ persist: !sessionId });
      }
    }
  }, [bridge, chat, compareStreaming, novelId, chapterId, chapterTitle, panel, tr, resume]);

  React.useEffect(() => {
    if (!panel.task?.skillId) return;
    const spec = getAgentSkill(panel.task.skillId);
    setActiveSkill(spec.id);
    setEnableBeatPlan(spec.defaultEnableBeatPlan);
    setEnableCritic(spec.defaultEnableCritic);
    setAllowMcp(spec.allowMcpByDefault);
  }, [panel.task?.skillId]);

  React.useEffect(() => {
    const text = panel.pendingAutoSendRef.current;
    if (!text || chat.streaming || compareStreaming) return;
    panel.pendingAutoSendRef.current = null;
    void sendAgent(text);
  }, [panel.task, panel.pendingAutoSendRef, sendAgent, chat.streaming, compareStreaming]);

  // 切换章节时丢弃遗留的「按诊断修改」待发任务（patchOnly / 附带报告 / 目标章节），避免串台污染普通问答
  const taskChapterRef = React.useRef(chapterId);
  React.useEffect(() => {
    if (taskChapterRef.current === chapterId) return;
    taskChapterRef.current = chapterId;
    panel.setTask(null);
  }, [chapterId, panel.setTask]);

  const handleSend = React.useCallback(() => sendAgent(panel.draft.trim()), [sendAgent, panel.draft]);
  const sendAgentRef = React.useRef(sendAgent);
  sendAgentRef.current = sendAgent;

  const handleRetry = React.useCallback((message: UIMessage) => {
    const messages = chatRef.current.activeTab.messages;
    const index = messages.findIndex((m) => m.id === message.id);
    const original = messages.slice(0, index).reverse().find((m) => m.role === "user");
    if (original) void sendAgentRef.current(original.content, message);
  }, []);

  const handleDeleteMessage = React.useCallback(async (message: UIMessage) => {
    try {
      await chatRef.current.removeMessage(message.id);
    } catch (error) {
      toast({ title: tr("消息删除失败"), description: error instanceof Error ? error.message : tr("请稍后重试。"), tone: "error" });
    }
  }, [toast, tr]);

  const handleCloseTab = React.useCallback((key: string) => {
    if (agentRunTabKeyRef.current === key) editAbortRef.current?.abort();
    chat.closeTab(key);
  }, [chat.closeTab]);

  const handleSessionDeleted = React.useCallback((sessionId: string) => {
    if (chat.tabs.some((tab) => tab.sessionId === sessionId && tab.key === agentRunTabKeyRef.current)) {
      editAbortRef.current?.abort();
    }
    chat.closeSession(sessionId);
  }, [chat.closeSession, chat.tabs]);

  const handleContinue = React.useCallback((text: string, runId: string, options?: { patchOnly?: boolean; skipReadTools?: boolean; autoSend?: boolean; scenePackText?: string; chapterId?: string | null; originalPrompt?: string }) => {
    continuation.current = {
      tab: activeTabKeyRef.current,
      runId,
      prefix: text,
      patchOnly: options?.patchOnly,
      skipReadTools: options?.skipReadTools,
      scenePackText: options?.scenePackText,
      chapterId: options?.chapterId,
      originalPrompt: options?.originalPrompt,
    };
    if ((options?.patchOnly || options?.skipReadTools) && getAgentSkill(activeSkill).readOnly) {
      const writerSpec = getAgentSkill("scene_writer");
      setActiveSkill(writerSpec.id);
      setEnableBeatPlan(writerSpec.defaultEnableBeatPlan);
      setEnableCritic(writerSpec.defaultEnableCritic);
      setAllowMcp(writerSpec.allowMcpByDefault);
    }
    if (options?.autoSend) {
      void sendAgentRef.current(text);
      return;
    }
    panel.setDrafts((prev) => ({ ...prev, [activeTabKeyRef.current]: text }));
    panel.setFocusSignal((value) => value + 1);
  }, [activeSkill, panel.setDrafts, panel.setFocusSignal]);

  const handleCopy = React.useCallback(async (message: UIMessage) => {
    try {
      const content = message.actions.some((action) => action.type === "agent-run") ? displayAgentReply(message.content) : message.content;
      await copyText([content, message.error].filter(Boolean).join("\n\n"));
      toast({ title: tr("已复制"), tone: "success" });
    } catch {
      toast({ title: tr("复制失败"), description: tr("请手动选中内容复制。"), tone: "error" });
    }
  }, [toast, tr]);

  const handleNewTab = React.useCallback(() => {
    if (!chat.newTab()) {
      toast({ title: tr("最多同时打开 3 个会话"), description: tr("请先关闭一个会话，再新建。"), tone: "error" });
    }
  }, [chat, toast, tr]);

  const handleOpenSession = React.useCallback((session: ChatSession) => {
    void chat.openSession(session).then((result) => {
      if (!result.ok) {
        if (result.reason === "context-changed") return;
        toast({
          title: result.reason === "max-tabs" ? tr("最多同时打开 3 个会话") : tr("历史消息加载失败"),
          description: result.reason === "max-tabs" ? tr("请先关闭一个会话，再打开历史会话。") : tr("未打开该会话，请检查连接后重试。"),
          tone: "error",
        });
        return;
      }
      setHistoryOpen(false);
    });
  }, [chat, toast, tr]);

  const handleCreateSession = React.useCallback((session: ChatSession | null) => {
    setHistoryOpen(false);
    if (session) handleOpenSession(session);
    else handleNewTab();
  }, [handleNewTab, handleOpenSession]);

  const handleAction = React.useCallback((action: AiAction) => {
    if (!isBodyAction(action)) {
      toast({ title: tr(ACTION_LABEL[action.type] ?? action.label), description: tr("这是保存类操作，请到对应页面确认。"), tone: "default" });
      return;
    }
    const payload = extractActionText(action);
    if (!payload.trim()) {
      toast({ title: tr("该操作没有可应用的正文内容"), tone: "error" });
      return;
    }
    if (action.type === "replace-chapter") {
      setDiffState({ beforeHtml: bridge?.getHtml() ?? "", afterHtml: actionToHtml(payload), action });
    } else {
      setPendingAction({ action, text: payload });
    }
  }, [bridge, toast, tr]);

  const applyPendingAction = React.useCallback(() => {
    if (!pendingAction) return;
    if (!bridge) {
      toast({ title: tr("当前页面没有编辑器桥，无法应用"), tone: "error" });
      return;
    }
    const { action, text } = pendingAction;
    if (action.type === "insert") {
      if (bridge.insertHtml) bridge.insertHtml(textToInsertHtml(text));
      else bridge.insertText(text);
    } else if (action.type === "append") {
      bridge.appendText(text);
    } else if (action.type === "replace-selection") {
      bridge.replaceSelection(text);
    }
    bridge.focus();
    notifyDataChanged();
    toast({ title: tr("已应用：{label}", { label: tr(ACTION_LABEL[action.type] ?? action.label) }), tone: "success" });
    setPendingAction(null);
  }, [bridge, pendingAction, toast, tr]);

  const applyDiff = React.useCallback((html: string, acceptedIds: string[]) => {
    if (!bridge?.setHtml) {
      toast({ title: tr("当前编辑器不支持整章写回"), description: tr("可先复制内容手动粘贴。"), tone: "error" });
      return;
    }
    bridge.setHtml(html);
    bridge.focus();
    notifyDataChanged();
    toast({ title: tr("已应用 {count} 处改动", { count: acceptedIds.length }), tone: "success" });
    setDiffState(null);
  }, [bridge, toast, tr]);

  const budget = panel.contextConfig.contextBudget;
  const rootClass = cn(
    "flex h-full min-h-0 w-full flex-col border-line bg-surface text-ink",
    !compact && "max-w-[440px] border-l",
    compact && onClose && "fixed inset-0 z-40 border-l-0",
    className,
  );

  return (
    <section className={cn(rootClass, "ai-surface")} aria-label={tr("AI 助手面板")}>
      <AiPanelHeader
        chapterTitle={chapterTitle}
        noProvider={noProvider}
        onCompare={() => setCompareOpen(true)}
        onHistory={() => setHistoryOpen(true)}
        onClose={onClose ? () => { compareAbortRef.current?.abort(); onClose(); } : undefined}
        tabs={chat.tabs}
        activeKey={chat.activeKey}
        settings={settings}
        onSelectTab={chat.selectTab}
        onCloseTab={handleCloseTab}
        onNewTab={handleNewTab}
      />

      {hasAgentChoice && chat.activeTab.messages.length === 0 ? (
        <div className="shrink-0 border-b border-line px-2.5 py-1.5">
          <AgentPicker value={chat.activeTab.agentId} onChange={chat.setAgent} agents={agents} className="w-full" />
        </div>
      ) : null}

      <ContextCapsuleBar
        memoryContext={preview.data?.memoryContext}
        excludedTagIds={panel.excludedTagIds}
        onExcludeTag={panel.excludeTag}
        onRestoreAll={panel.restoreExcludedTags}
        onOpenDrawer={openContextPreview}
        onExtractChapter={() => void handleExtractChapter()}
        extracting={extractingMemory}
        canExtract={Boolean(chapterId)}
        loading={preview.loading}
        openConflictCount={conflictGate.unresolvedCount}
        conflictBlocked={conflictGate.blocked}
        onOpenConflicts={() => setConflictQueueOpen((v) => !v)}
        onOpenArcCompaction={(range) => {
          setArcHint(null);
          setActiveArcRange(range);
        }}
      />

      {conflictQueueOpen ? (
        <ConflictQueueCard
          novelId={novelId}
          onClose={() => setConflictQueueOpen(false)}
          onChanged={(nextGate) => {
            setConflictGate(nextGate);
            preview.refresh();
          }}
        />
      ) : null}

      {arcHint?.needed ? (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line bg-accent-soft/60 px-3 py-1.5 text-[11px] text-accent">
          <span className="min-w-0 flex-1 truncate">
            {tr("第 {start}–{end} 章已全部核验，可归档为 10 章单元摘要", {
              start: arcHint.startSeq,
              end: arcHint.endSeq,
            })}
          </span>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={() => {
                setActiveArcRange({ startSeq: arcHint.startSeq, endSeq: arcHint.endSeq, isStale: false });
                setArcHint(null);
              }}
              className="rounded border border-accent/35 bg-surface px-2 py-0.5 text-[10.5px] font-medium text-accent transition-colors hover:bg-accent-soft"
            >
              {tr("立即归档第 {start}–{end} 章", { start: arcHint.startSeq, end: arcHint.endSeq })}
            </button>
            <button
              type="button"
              onClick={() => setArcHint(null)}
              aria-label={tr("关闭提示")}
              className="shrink-0 rounded p-0.5 text-accent/80 hover:bg-surface/60 hover:text-accent"
            >
              <X className="size-3" />
            </button>
          </div>
        </div>
      ) : null}

      {activeArcRange ? (
        <ArcCompactionCard
          novelId={novelId}
          startSeq={activeArcRange.startSeq}
          endSeq={activeArcRange.endSeq}
          isStale={activeArcRange.isStale}
          onClose={() => setActiveArcRange(null)}
          onConfirmed={() => {
            setActiveArcRange(null);
            setArcHint(null);
            preview.refresh();
          }}
        />
      ) : null}

      {chapterId && diffReviewData?.diff ? (
        <MemoryDiffReviewCard
          novelId={novelId}
          chapterId={chapterId}
          reviewData={diffReviewData}
          extracting={extractingMemory}
          onReExtract={() => void handleExtractChapter()}
          onConfirmed={(nextArcHint) => {
            setDiffReviewData(null);
            if (nextArcHint?.needed) setArcHint(nextArcHint);
            notifyDataChanged("memory");
            preview.refresh();
          }}
          onRejected={() => {
            setDiffReviewData(null);
            notifyDataChanged("memory");
            preview.refresh();
          }}
        />
      ) : null}

      <AiPanelMessages
        novelId={novelId}
        activeKey={chat.activeKey}
        activeTab={chat.activeTab}
        activeAgent={activeAgent}
        target={target}
        settings={settings}
        pricing={settings?.aiPricing ?? statsApi.data?.aiPricing}
        streaming={chat.streaming}
        streamingTabKey={chat.streamingTabKey}
        scrollRef={panel.scrollRef}
        followingRef={panel.followingRef}
        lastScrollTop={panel.lastScrollTop}
        hasNewProgress={panel.hasNewProgress}
        setHasNewProgress={panel.setHasNewProgress}
        followLatest={panel.followLatest}
        onPickSkill={panel.handlePickSkill}
        onLoadOlder={chat.loadOlderMessages}
        onCopy={handleCopy}
        onRetry={handleRetry}
        onDelete={handleDeleteMessage}
        onApplyAction={handleAction}
        onContinue={handleContinue}
        onPatchMessage={chat.patchExchange}
      />

      <div className="shrink-0">
        {panel.task?.mode === "character_epistemic_rewrite" ? (
          <div className="mb-1.5 flex items-center gap-1.5 rounded border border-accent/25 bg-accent-soft/60 px-2.5 py-1 text-[10.5px] text-accent">
            <span className="min-w-0 break-words">
              {tr("轻量模式（已跳过卷摘要与伏笔，保留角色认知隔离）")}
            </span>
          </div>
        ) : null}
        {v2Traces.length > 0 || v2CriticReport || v2TextPatches.length > 0 || v2MemoryPatches.length > 0 ? (
          <div className="mb-1.5 px-2.5">
            <AgentTraceCard
              traces={v2Traces}
              criticReport={v2CriticReport}
              textPatches={v2TextPatches}
              mergedPatchFlags={v2ReviewTarget?.run.textPatchMerged}
              reviewableCount={v2ReviewTarget ? (v2ReviewTarget.run.textPatchMerged ?? v2TextPatches.map(() => true)).filter(Boolean).length : 0}
              onOpenReview={v2ReviewTarget ? () => openAgentReview(v2ReviewTarget.run, v2ReviewTarget.changeId) : undefined}
              onLocatePatch={v2ReviewTarget ? (_patch, idx) => openAgentReview(v2ReviewTarget.run, v2ReviewTarget.changeId, { patchIndex: idx }) : undefined}
              onDismissTextPatches={() => {
                setV2TextPatches([]);
              }}
              memoryPatches={v2MemoryPatches}
              repairing={chat.streaming || criticRepairing}
              repairDone={criticRepairUsed}
              onDismissCritic={() => setV2CriticReport(null)}
              onAutoRepair={
                criticRepairUsed
                  ? undefined
                  : (report) => {
                      const draftText = lastDraftTextRef.current.trim();
                      if (!draftText || !novelId || criticRepairing) return;
                      setCriticRepairUsed(true);
                      setCriticRepairing(true);
                      void (async () => {
                        try {
                          const res = await hubFetch("/api/ai/agent", {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({
                              action: "critic_repair",
                              bookId: novelId,
                              chapterId: chapterId ?? null,
                              draftText,
                              criticReport: report,
                              repairRound: 1,
                              profileId: sessionModelOverride
                                ? sessionModelOverride.profileId
                                : activeGatewayProfile?.id,
                            }),
                          });
                          if (!res.ok || !res.body) {
                            const errJson = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
                            throw new Error(errJson?.error?.message || `HTTP ${res.status}`);
                          }
                          const reader = res.body.getReader();
                          const decoder = new TextDecoder();
                          let buf = "";
                          let repairedText = "";
                          while (true) {
                            const { value, done } = await reader.read();
                            if (done) break;
                            buf += decoder.decode(value, { stream: true });
                            let sep = buf.indexOf("\n\n");
                            while (sep >= 0) {
                              const frame = buf.slice(0, sep);
                              buf = buf.slice(sep + 2);
                              for (const line of frame.split("\n")) {
                                if (!line.startsWith("data:")) continue;
                                const payload = line.slice(5).trim();
                                if (!payload || payload === "[DONE]") continue;
                                try {
                                  const ev = JSON.parse(payload) as { type?: string; text?: string; report?: CriticReport };
                                  if (ev.type === "delta" && ev.text) {
                                    repairedText += ev.text;
                                    lastDraftTextRef.current = repairedText;
                                    if (lastAssistantIdRef.current) {
                                      chat.patchExchange(lastAssistantIdRef.current, { agentReply: repairedText });
                                    }
                                  } else if (ev.type === "critic_report" && ev.report) {
                                    setV2CriticReport(ev.report);
                                  }
                                } catch {
                                  /* ignore non-JSON frame */
                                }
                              }
                              sep = buf.indexOf("\n\n");
                            }
                          }
                        } catch (error) {
                          toast({
                            title: tr("定向自修失败"),
                            description: error instanceof Error ? error.message : String(error),
                            tone: "error",
                          });
                        } finally {
                          setCriticRepairing(false);
                        }
                      })();
                    }
              }
            />
          </div>
        ) : null}
        {v2BeatPlan ? (
          <div className="mb-1.5 px-2.5">
            <BeatPlanCard
              plan={v2BeatPlan}
              busy={chat.streaming}
              composeMode={v2ComposeMode}
              onComposeModeChange={setV2ComposeMode}
              beatProgress={v2BeatProgress}
              onCancel={() => {
                setV2BeatPlan(null);
                setV2BeatProgress(null);
              }}
              onApprove={(beats) => {
                setV2BeatPlan(null);
                setV2Traces([]);
                setV2CriticReport(null);
                setV2MemoryPatches([]);
                setV2BeatProgress(null);
                approvedBeatsRef.current = beats;
                const prompt = lastAgentPromptRef.current || tr("按已确认场次节拍生成正文");
                void sendAgent(prompt).finally(() => {
                  approvedBeatsRef.current = undefined;
                });
              }}
            />
          </div>
        ) : null}
        {!v2BeatPlan && v2BeatProgress && v2BeatProgress.status === "running" ? (
          <div className="mb-1.5 px-2.5 text-[10.5px] text-accent">
            {tr("逐拍精写进度：第 {current}/{total} 拍", {
              current: v2BeatProgress.beatIndex,
              total: v2BeatProgress.totalBeats,
            })}
          </div>
        ) : null}
        {/* D-2 输入框上方唯一单行紧凑技能栏（横向滚动不折行） */}
        <div className="scroll-thin mb-1 flex flex-nowrap items-center gap-1 overflow-x-auto px-2.5 pt-1 text-[10.5px]">
          {(narrow ? AGENT_SKILLS.slice(0, 3) : AGENT_SKILLS).map((sk) => (
            <button
              key={sk.id}
              type="button"
              title={tr(sk.description)}
              onClick={() => {
                setActiveSkill(sk.id);
                const spec = getAgentSkill(sk.id);
                setEnableBeatPlan(spec.defaultEnableBeatPlan);
                setEnableCritic(spec.defaultEnableCritic);
              }}
              className={`shrink-0 whitespace-nowrap rounded-full border px-2 py-0.5 text-[10.5px] font-medium transition-colors ${
                activeSkill === sk.id
                  ? "border-accent bg-accent-soft text-accent"
                  : "border-line bg-surface text-ink-3 hover:text-ink"
              }`}
            >
              {tr(sk.label)}
            </button>
          ))}
        </div>
        {activeSkill === "chief_editor" ? (
          <div className="mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 px-2.5 text-[10.5px] text-ink-3">
            <div className="flex flex-wrap items-center gap-1">
              {(
                [
                  { id: "auto", label: "智能判断（默认）" },
                  { id: "full_refine", label: "全面精修（审→修→润→检）" },
                  { id: "deep_audit", label: "深度审计" },
                  { id: "rewrite_polish", label: "改写+润色" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  disabled={chat.streaming || compareStreaming}
                  onClick={() => setChiefEditorPreset(opt.id)}
                  className={`shrink-0 whitespace-nowrap rounded-md border px-1.5 py-0.5 text-[10px] transition-colors ${
                    chiefEditorPreset === opt.id
                      ? "border-accent/40 bg-accent/10 font-medium text-accent"
                      : "border-line/70 bg-surface text-ink-3 hover:text-ink"
                  }`}
                >
                  {tr(opt.label)}
                </button>
              ))}
            </div>
            <label className="ml-auto inline-flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap text-[10px] text-ink-3 hover:text-ink">
              <input
                type="checkbox"
                className="size-3 accent-accent"
                checked={pauseOnMajorFork}
                disabled={chat.streaming || compareStreaming}
                onChange={(e) => setPauseOnMajorFork(e.target.checked)}
              />
              <span>{tr("遇重大分歧先暂停问我")}</span>
            </label>
          </div>
        ) : null}
        {novelId ? (
          <PlaybookModal open={playbookOpen} novelId={novelId} onClose={() => setPlaybookOpen(false)} />
        ) : null}
        <ChatComposer
          value={panel.draft}
          onChange={panel.setDraft}
          mode={panel.mode}
          onModeChange={panel.setMode}
          mentions={panel.mentions}
          onMentionsChange={panel.setMentions}
          onSend={() => {
            lastAgentPromptRef.current = panel.draft;
            setV2Traces([]);
            setV2TextPatches([]);
            setV2ReviewTarget(null);
            setV2CriticReport(null);
            setCriticRepairUsed(false);
            if (!approvedBeatsRef.current) setV2BeatPlan(null);
            void handleSend();
          }}
          onStop={() => {
            codexAbortRef.current?.abort();
            editAbortRef.current?.abort();
            compareAbortRef.current?.abort();
            chat.stop();
            // 「停止生成」必须真正中止服务端后台任务，否则云端会继续空烧 Token。
            const cloudRun = activeCloudRunRef.current;
            if (cloudRun) {
              activeCloudRunRef.current = null;
              void resume.cancelRemote(cloudRun.runId);
            }
          }}
          streaming={chat.streaming || compareStreaming}
          sending={preparing}
          novelId={novelId}
          chapterId={chapterId}
          placeholder={
            activeAgentId === "setting"
              ? tr("新建设定、修改角色或整理资料，生成后审阅改动…")
              : tr("输入要求，/ 选技能，@ 引用资料…")
          }
          onOpenContext={openContextPreview}
          includeSelection={panel.contextConfig.includeSelection}
          style={panel.style}
          onStyleChange={panel.handleStyleChange}
          skillOptions={SKILL_OPTIONS}
          task={panel.task}
          onClearTask={() => panel.setTask(null)}
          editorialSlot={
            <EditorialOptionsPopover
              novelId={novelId}
              chapterId={chapterId}
              enableBeatPlan={enableBeatPlan}
              onEnableBeatPlanChange={setEnableBeatPlan}
              enableCritic={enableCritic}
              onEnableCriticChange={setEnableCritic}
              allowMcp={allowMcp}
              onAllowMcpChange={setAllowMcp}
              onOpenPlaybook={novelId ? () => setPlaybookOpen(true) : undefined}
              disabled={chat.streaming || compareStreaming}
            />
          }
          modelSlot={
            <ModelPicker
              settings={settings ?? null}
              providers={providers?.items}
              target={target}
              onChanged={setSettingsData}
              sessionOverride={sessionModelOverride}
              onSessionOverrideClear={() => setSessionModelOverrideMap((prev) => ({ ...prev, [activeKey]: null }))}
              disabled={chat.streaming || compareStreaming}
            />
          }
          focusSignal={panel.focusSignal}
        />
        {/* 窄屏隐藏整条桌面账单/用量栏（今日 tok / 费用未知 / 不限 / 上下文），手机上只是噪音 */}
        <div className="hidden h-7 items-center gap-2 border-t border-line/60 px-3 md:flex">
          {statsApi.data ? (
            <UsageIndicator
              label="今日"
              cachedInputTokens={statsApi.data.todayCachedInputTokens}
              cacheReportedInputTokens={statsApi.data.todayCacheReportedInputTokens}
              promptTokens={statsApi.data.todayPromptTokens}
              completionTokens={statsApi.data.todayCompletionTokens}
              calls={statsApi.data.todayAiCalls}
              price={statsApi.data.aiPricing ?? settings?.aiPricing ?? { inputPerMillion: 0, outputPerMillion: 0 }}
            />
          ) : (
            <span className="text-[10px] text-ink-4">{tr("用量加载中")}</span>
          )}
          {/* 窄屏隐藏桌面账单条：今日 tok / 费用未知 / 不限 这些信息在手机上只是噪音 */}
          <div className="hidden md:block">
            <BalanceIndicator provider={activeProvider} />
          </div>
          <ContextStatus tokens={preview.data?.totalTokens ?? 0} budget={budget} loading={preview.loading} error={preview.error} onClick={openContextPreview} />
        </div>
      </div>

      <AiPanelOverlays
        novelId={novelId}
        chapterId={chapterId}
        bridge={bridge}
        agents={agents}
        activeAgentId={chat.activeTab.agentId}
        activeSessionId={chat.activeTab.sessionId}
        busySessionId={chat.tabs.find((tab) => tab.key === chat.streamingTabKey)?.sessionId}
        maxTabsReached={chat.tabs.length >= MAX_SESSION_TABS}
        onSelectAgent={chat.setAgent}
        agentSheetOpen={agentSheetOpen}
        onCloseAgentSheet={() => setAgentSheetOpen(false)}
        onOpenAgentSettings={() => {
          setAgentSheetOpen(false);
          openSettingsDialog("agents");
        }}
        historyOpen={historyOpen}
        onCloseHistory={() => setHistoryOpen(false)}
        onOpenSession={handleOpenSession}
        onCreateSession={handleCreateSession}
        onDeletedSession={handleSessionDeleted}
        contextOpen={contextOpen}
        onCloseContext={() => setContextOpen(false)}
        previewData={preview.data}
        previewLoading={preview.loading}
        previewError={preview.error}
        onRefreshPreview={preview.refresh}
        contextConfig={panel.contextConfig}
        onContextConfigChange={panel.setContextConfig}
        budget={budget}
        modelContextWindow={target?.contextWindow}
        modelMaxOutputTokens={target?.maxOutputTokens}
        onBudgetChange={(next) => void panel.handleBudgetChange(next)}
        pendingAction={pendingAction}
        onClosePendingAction={() => setPendingAction(null)}
        onApplyPendingAction={applyPendingAction}
        diffState={diffState}
        onCloseDiff={() => setDiffState(null)}
        onApplyDiff={applyDiff}
        compareOpen={compareOpen}
        onCloseCompare={() => setCompareOpen(false)}
        mentions={panel.mentions}
        draft={panel.draft}
        onCompareStreamingChange={handleCompareStreaming}
        compareAbortRef={compareAbortRef}
      />
    </section>
  );
}

export default AiPanel;
