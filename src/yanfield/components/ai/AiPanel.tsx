"use client";

/**
 * AI 助手面板（编辑器右栏 / 独立 AI 页面共用）。
 *
 * 独立渲染约定：只依赖 lib 层与 components/ui/kit，不 import components/editor。
 * 对话状态由 useAiChat 管理；面板自身负责智能体任务流（SSE）、云端进度续传、
 * 记忆差异审阅、轨迹/批注卡片与底部输入区编排。
 *
 * 洁净室量化（相对基线 082a52c7，仅防退化口径，不代表全面版权合规通过）：
 * 当前防退化阈值 tokens<=13802 / Token 相似度<45% / 32-Token 覆盖率<10% / 最长连串<=167；
 * 后续洁净室目标 Token 相似度<35% / 32-Token 覆盖率<5% / 最长连串<=100。
 */
import * as React from "react";
import { X } from "lucide-react";
import { broadcastRun, openAgentReview, requestAutoReview } from "@/lib/ai/agent/client";
import { useAgentRunResume } from "@/lib/ai/agent/use-run-resume";
import { resolvePatchOnlyRequest } from "@/lib/ai/agent/patch-only-request";
import { displayAgentReply } from "@/lib/ai/agent/reply";
import { isChapterOperation, type AgentRequest, type AgentRun } from "@/lib/ai/agent/types";
import { apiGet, apiPost, notifyDataChanged, streamAiAgent, useApi, useDataChanged } from "@/lib/client/api";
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
import { copyText } from "@/lib/ui/clipboard";
import { cn } from "@/lib/ui/cn";
import { useMediaQuery, usePanelBreakpoints } from "@/lib/ui/hooks";
import { openSettingsDialog } from "@/components/settings/open";
import { useToast } from "@/components/ui/kit";
import { AgentPicker } from "./AgentPicker";
import { AgentTraceCard } from "./AgentTraceCard";
import { AiPanelHeader } from "./AiPanelHeader";
import { AiPanelMessages } from "./AiPanelMessages";
import { AiPanelOverlays } from "./AiPanelOverlays";
import { ArcCompactionCard } from "./ArcCompactionCard";
import { BalanceIndicator } from "./BalanceIndicator";
import { BeatPlanCard } from "./BeatPlanCard";
import { ChatComposer } from "./ChatComposer";
import { ConflictQueueCard } from "./ConflictQueueCard";
import { ContextCapsuleBar } from "./ContextCapsuleBar";
import { useContextPreview } from "./ContextMeter";
import { EditorialOptionsPopover } from "./EditorialOptionsPopover";
import { MemoryDiffReviewCard, type ChapterDiffReviewResponse } from "./MemoryDiffReviewCard";
import { describeModelTarget } from "./model-info";
import { ModelPicker } from "./ModelPicker";
import { PlaybookModal } from "./PlaybookModal";
import { type DiffState, isRecord, readAgentRequestContext } from "./request-context";
import { SKILL_OPTIONS } from "./skills";
import type { PendingAction, UIMessage } from "./types";
import { ContextStatus, UsageIndicator } from "./UsageIndicator";
import { MAX_SESSION_TABS, useAiChat } from "./use-ai-chat";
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

const CHIEF_PRESETS = [
  { id: "auto", label: "智能判断（默认）" },
  { id: "full_refine", label: "全面精修（审→修→润→检）" },
  { id: "deep_audit", label: "深度审计" },
  { id: "rewrite_polish", label: "改写+润色" },
] as const;

const WRITING_PRESET_PATTERN = /^shortcut-(continue|expand|polish|deai)$/;

type OverrideMap = Record<string, ModelOverrideSelection | null>;

interface StreamGate {
  blocked: boolean;
  unresolvedCount: number;
  threshold: number;
}

/** 定向自修：向 /api/ai/agent 发起 critic_repair，并逐帧解析 SSE。 */
async function streamCriticRepair(input: {
  novelId: string;
  chapterId: string | null;
  draftText: string;
  report: CriticReport;
  profileId?: string;
  onDelta: (fullText: string) => void;
  onReport: (report: CriticReport) => void;
}): Promise<void> {
  const response = await hubFetch("/api/ai/agent", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "critic_repair",
      bookId: input.novelId,
      chapterId: input.chapterId ?? null,
      draftText: input.draftText,
      criticReport: input.report,
      repairRound: 1,
      profileId: input.profileId,
    }),
  });
  if (!response.ok || !response.body) {
    const failure = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
    throw new Error(failure?.error?.message || `HTTP ${response.status}`);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let repaired = "";
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    buffer += decoder.decode(chunk.value, { stream: true });
    let boundary = buffer.indexOf("\n\n");
    while (boundary >= 0) {
      const frame = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      for (const line of frame.split("\n")) {
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;
        try {
          const event = JSON.parse(payload) as { type?: string; text?: string; report?: CriticReport };
          if (event.type === "delta" && event.text) {
            repaired += event.text;
            input.onDelta(repaired);
          } else if (event.type === "critic_report" && event.report) {
            input.onReport(event.report);
          }
        } catch {
          /* 忽略非 JSON 帧 */
        }
      }
      boundary = buffer.indexOf("\n\n");
    }
  }
}

function emptyGate(): StreamGate {
  return { blocked: false, unresolvedCount: 0, threshold: 5 };
}

export function AiPanel({
  novelId,
  chapterId,
  chapterTitle,
  defaultAgentId = "supervisor",
  onClose,
  className,
}: AiPanelProps) {
  const tr = useT();
  const editorBridge = useEditorBridge();
  const { toast } = useToast();
  const { compact } = usePanelBreakpoints();
  const narrow = useMediaQuery("(max-width: 767px)");

  /* ---------------- 对话状态 ---------------- */
  const mergeDraftsRef = React.useRef<(survivorKey: string, absorbedKey: string) => void>(() => {});
  const conversation = useAiChat({
    novelId,
    chapterId: chapterId ?? null,
    defaultAgentId,
    onSessionMerged: (survivorKey, absorbedKey) => mergeDraftsRef.current(survivorKey, absorbedKey),
  });
  const conversationRef = React.useRef(conversation);
  conversationRef.current = conversation;
  const tabKey = conversation.activeKey;
  const tabAgentId = conversation.activeTab.agentId;

  /* ---------------- 远端设置与统计 ---------------- */
  const { data: settings, refresh: reloadSettings, setData: applySettings } = useApi<AppSettings>("/api/settings");
  const statsQuery = useApi<DashboardStats>("/api/stats");
  const { data: providerList, refresh: reloadProviders } = useApi<{ items: ProviderConfig[] }>("/api/providers");
  useDataChanged(reloadSettings, ["settings"]);
  useDataChanged(reloadProviders, ["providers"]);

  const agentList = React.useMemo(() => listAgents(settings), [settings]);
  const allowAgentSwitch = agentList.length > 1 && !isLocalModeActive();
  const tabAgent = React.useMemo(() => resolveAgent(tabAgentId, settings), [tabAgentId, settings]);
  const gatewayQuery = useApi<AiProfilesStatePublic>("/api/ai/providers");
  const readyProfiles = React.useMemo(
    () => (gatewayQuery.data?.profiles ?? []).filter((profile) => profile.enabled),
    [gatewayQuery.data?.profiles],
  );

  const prevStreaming = React.useRef(false);
  React.useEffect(() => {
    if (prevStreaming.current && !conversation.streaming) void statsQuery.refresh();
    prevStreaming.current = conversation.streaming;
  }, [conversation.streaming, statsQuery.refresh]);

  const workspace = useAiPanelState({
    novelId,
    activeKey: tabKey,
    messageCount: conversation.activeTab.messages.length,
    settings,
    setSettingsData: applySettings,
  });
  mergeDraftsRef.current = workspace.mergeDrafts;

  React.useEffect(() => {
    if (settings === undefined) return;
    if (agentList.some((agent) => agent.id === tabAgentId)) return;
    conversation.setAgent("supervisor");
  }, [tabAgentId, agentList, conversation.setAgent, settings]);

  /* ---------------- 会话级模型覆盖与路由 ---------------- */
  const [overrideByTab, setOverrideByTab] = React.useState<OverrideMap>({});
  const tabOverride = overrideByTab[tabKey] ?? null;
  const lastOverrideTaskRef = React.useRef<string | null>(null);
  const taskId = workspace.task?.id ?? null;
  const taskModelOverride = workspace.task?.modelOverride ?? null;
  React.useEffect(() => {
    if (!taskId || taskId === lastOverrideTaskRef.current) return;
    lastOverrideTaskRef.current = taskId;
    if (taskModelOverride) {
      setOverrideByTab((prev) => ({ ...prev, [tabKey]: taskModelOverride }));
    }
  }, [tabKey, taskId, taskModelOverride]);

  const routedProfile = React.useMemo(() => {
    if (tabOverride) {
      const pinned = readyProfiles.find((profile) => profile.id === tabOverride.profileId);
      if (pinned) return tabOverride.model ? { ...pinned, model: tabOverride.model } : pinned;
    }
    // roleAssignments 可能存为 { profileId, model } 对象，必须走统一解析，绝不能当字符串直接比对
    const writing = parseRoleAssignment(gatewayQuery.data?.roleAssignments?.writing);
    const wanted = writing?.profileId || gatewayQuery.data?.defaultProfileId || "";
    const base = readyProfiles.find((profile) => profile.id === wanted) ?? readyProfiles[0] ?? null;
    if (base && writing?.model && writing.profileId === base.id) return { ...base, model: writing.model };
    return base;
  }, [readyProfiles, gatewayQuery.data?.defaultProfileId, gatewayQuery.data?.roleAssignments?.writing, tabOverride]);

  const modelTarget = React.useMemo(() => {
    if (routedProfile) {
      return {
        providerId: routedProfile.id,
        providerName: routedProfile.name,
        providerKind: "deepseek" as const,
        model: routedProfile.model,
        modelLabel: routedProfile.model,
        contextWindow: routedProfile.contextWindow ?? null,
        maxOutputTokens: routedProfile.maxOutputTokens ?? null,
        ready: Boolean(routedProfile.model.trim()),
      };
    }
    return describeModelTarget(settings, providerList?.items, "chat");
  }, [routedProfile, settings, providerList]);

  const readSelection = React.useCallback(() => editorBridge?.getSelectionText().trim() ?? "", [editorBridge]);
  const capsule = useContextPreview({
    novelId,
    chapterId: chapterId ?? null,
    config: workspace.contextConfig,
    getSelection: readSelection,
    mentions: workspace.mentions,
    excludedTagIds: workspace.excludedTagIds,
    contextWindow: modelTarget?.contextWindow ?? undefined,
  });

  // 切书或切章时清空临时剔除胶囊与归档提示
  React.useEffect(() => {
    workspace.restoreExcludedTags();
  }, [novelId, chapterId, workspace.restoreExcludedTags]);

  /* ---------------- 记忆差异 / 冲突闸门 ---------------- */
  const [diffReviewData, setDiffReviewData] = React.useState<ChapterDiffReviewResponse | null>(null);
  const [extractingMemory, setExtractingMemory] = React.useState(false);
  const [arcHint, setArcHint] = React.useState<{ needed: boolean; startSeq: number; endSeq: number } | null>(null);
  const [activeArcRange, setActiveArcRange] = React.useState<{ startSeq: number; endSeq: number; isStale?: boolean } | null>(null);
  const [conflictGate, setConflictGate] = React.useState<StreamGate>(emptyGate);
  const [conflictQueueOpen, setConflictQueueOpen] = React.useState(false);

  const refreshMemoryDiff = React.useCallback(async () => {
    if (!novelId || !chapterId) {
      setDiffReviewData(null);
      return;
    }
    try {
      const query = `novelId=${encodeURIComponent(novelId)}`;
      const result = await apiGet<ChapterDiffReviewResponse>(`/api/memory/diffs/${encodeURIComponent(chapterId)}?${query}`);
      setDiffReviewData(result?.diff ? result : null);
    } catch {
      setDiffReviewData(null);
    }
  }, [novelId, chapterId]);

  const refreshConflictGate = React.useCallback(async () => {
    if (!novelId) return;
    try {
      const result = await apiGet<{ gate: StreamGate }>(
        `/api/memory/conflicts?novelId=${encodeURIComponent(novelId)}&resolution=open&limit=1`,
      );
      if (result?.gate) setConflictGate(result.gate);
    } catch {
      /* 记忆库尚未初始化时忽略 */
    }
  }, [novelId]);

  React.useEffect(() => {
    void refreshMemoryDiff();
  }, [refreshMemoryDiff]);
  React.useEffect(() => {
    void refreshConflictGate();
  }, [refreshConflictGate]);
  useDataChanged(() => {
    void refreshMemoryDiff();
    void refreshConflictGate();
    capsule.refresh();
  }, ["memory", "chapters"]);

  const handleExtractChapter = React.useCallback(async () => {
    if (!novelId || !chapterId || extractingMemory) return;
    setExtractingMemory(true);
    try {
      await editorBridge?.flush?.();
      const result = await apiPost<{ skipped?: boolean; state?: string }>("/api/memory/extract", {
        novelId,
        chapterId,
        trigger: "manual",
      });
      notifyDataChanged("memory");
      if (!result?.skipped) {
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
  }, [novelId, chapterId, extractingMemory, editorBridge, refreshMemoryDiff, toast, tr]);

  /* ---------------- 智能体任务流状态 ---------------- */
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
    void gatewayQuery.refresh();
  });

  /* ---------------- 浮层 / 视图开关 ---------------- */
  const [historyOpen, setHistoryOpen] = React.useState(false);
  const [contextOpen, setContextOpen] = React.useState(false);
  const [agentSheetOpen, setAgentSheetOpen] = React.useState(false);
  const [pendingAction, setPendingAction] = React.useState<PendingAction | null>(null);
  const [diffState, setDiffState] = React.useState<DiffState | null>(null);
  const [compareOpen, setCompareOpen] = React.useState(false);
  const [compareStreaming, setCompareStreaming] = React.useState(false);

  const openContextPreview = React.useCallback(() => {
    capsule.refresh();
    setContextOpen(true);
  }, [capsule.refresh]);

  /* ---------------- 任务流与续传 ---------------- */
  const sendingRef = React.useRef(false);
  const [preparing, setPreparing] = React.useState(false);
  const activeTabKeyRef = React.useRef(conversation.activeKey);
  activeTabKeyRef.current = conversation.activeKey;
  const codexAbortRef = React.useRef<AbortController | null>(null);
  const editAbortRef = React.useRef<AbortController | null>(null);
  const compareAbortRef = React.useRef<AbortController | null>(null);
  const wasCompareStreaming = React.useRef(false);
  React.useEffect(() => {
    if (wasCompareStreaming.current && !compareStreaming) void statsQuery.refresh();
    wasCompareStreaming.current = compareStreaming;
  }, [compareStreaming, statsQuery.refresh]);

  const agentRunIdRef = React.useRef(0);
  const continuation = React.useRef<{
    tab: string;
    runId: string;
    prefix: string;
    patchOnly?: boolean;
    skipReadTools?: boolean;
    scenePackText?: string;
    chapterId?: string | null;
    originalPrompt?: string;
  } | null>(null);
  const agentRunTabKeyRef = React.useRef<string | null>(null);
  /** 当前轮次在云端的 runId 与对应气泡：断线续接与显式取消都靠它。 */
  const activeCloudRunRef = React.useRef<{ runId: string; assistantId: string; tabKey: string } | null>(null);

  const resume = useAgentRunResume(
    {
      onProgress: ({ snapshot, run, live }) => {
        const active = activeCloudRunRef.current;
        if (!live || !active) return;
        conversation.patchExchange(active.assistantId, {
          agentRun: run,
          content: snapshot.finalText || run.summary || tr("已重新连接，正在同步云端进度…"),
          status: snapshot.finished ? (run.status === "error" ? "error" : "complete") : "streaming",
          ...(snapshot.error ? { error: snapshot.error } : {}),
        });
      },
      onSettled: ({ run, live }) => {
        const active = activeCloudRunRef.current;
        if (live && active) {
          conversation.patchExchange(active.assistantId, {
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
        const waiting = run.changes.find((item) => item.kind === "chapter" && item.state === "pending");
        if (waiting) setV2ReviewTarget({ run, changeId: waiting.id });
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
    const onVisible = () => {
      if (document.visibilityState === "visible") tryResume();
    };
    tryResume();
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [novelId, resume, toast, tr]);

  React.useEffect(() => {
    setPreparing(false);
    return () => {
      agentRunIdRef.current += 1;
      codexAbortRef.current?.abort();
      editAbortRef.current?.abort();
      compareAbortRef.current?.abort();
      conversation.stop();
      sendingRef.current = false;
    };
  }, [novelId, conversation.stop]);

  React.useEffect(() => {
    if (!workspace.followingRef.current) return;
    const frame = requestAnimationFrame(() => {
      if (workspace.followingRef.current) workspace.scrollToLatest();
      else workspace.setHasNewProgress(true);
    });
    return () => cancelAnimationFrame(frame);
  }, [conversation.activeTab.messages, workspace.followingRef, workspace.scrollToLatest, workspace.setHasNewProgress]);

  const noProvider = Boolean(settings) && providerList !== undefined && (!modelTarget || !modelTarget.ready);
  const activeProvider = React.useMemo(
    () => providerList?.items.find((provider) => provider.id === modelTarget?.providerId) ?? null,
    [providerList, modelTarget],
  );

  /* ---------------- 发送智能体任务 ---------------- */
  const sendAgent = React.useCallback(async (text: string, retryMessage?: UIMessage) => {
    if (!text.trim() || conversation.streaming || compareStreaming || sendingRef.current) return;
    const runToken = ++agentRunIdRef.current;
    sendingRef.current = true;
    setPreparing(true);
    const originKey = conversation.activeKey;
    agentRunTabKeyRef.current = originKey;
    const saved = retryMessage ? readAgentRequestContext(retryMessage) : undefined;
    const chosen = continuation.current;
    const continuationLive = !retryMessage && chosen?.tab === originKey && text.startsWith(chosen.prefix);
    const patchOnly = resolvePatchOnlyRequest({
      retry: Boolean(retryMessage),
      savedPatchOnly: saved?.patchOnly,
      savedSkipReadTools: saved?.skipReadTools,
      savedScenePackText: saved?.scenePackText,
      savedChapterId: saved?.chapterId,
      task: workspace.task,
      continuation: chosen,
      continuationActive: continuationLive,
      text,
      fallbackChapterId: chapterId ?? null,
    });
    const requestContext = {
      agentId: saved?.agentId ?? conversation.activeTab.agentId,
      chapterId: patchOnly.chapterId,
      context: saved?.context ?? workspace.contextConfig,
      mentions: retryMessage ? (saved?.mentions ?? []) : [...workspace.mentions],
      selection: retryMessage
        ? saved?.selection
        : workspace.contextConfig.includeSelection
          ? (workspace.task ? workspace.task.selection : editorBridge?.getSelectionText().trim() || undefined)
          : undefined,
      snapshot: retryMessage ? saved?.snapshot : undefined,
      scenePackText: patchOnly.scenePackText,
      memes: retryMessage ? saved?.memes : workspace.task?.memes,
      patchOnly: patchOnly.patchOnly,
      skipReadTools: patchOnly.skipReadTools,
    };
    const selection = requestContext.selection;
    const writingPreset = retryMessage
      ? undefined
      : (WRITING_PRESET_PATTERN.exec(workspace.task?.id ?? "")?.[1] as AgentRequest["writingPreset"]);
    const liveSelection = editorBridge?.getSelectionText().trim();
    const range = !retryMessage && selection && selection === liveSelection && editorBridge?.getChapterId?.() === requestContext.chapterId
      ? editorBridge.getSelectionRange?.()
      : undefined;
    const selectionReference = range ? { ...range, chapterTitle: chapterTitle ?? "" } : undefined;

    try {
      await editorBridge?.flush?.();
    } catch {
      if (runToken === agentRunIdRef.current) {
        sendingRef.current = false;
        setPreparing(false);
        if (agentRunTabKeyRef.current === originKey) agentRunTabKeyRef.current = null;
      }
      return;
    }
    if (runToken !== agentRunIdRef.current) return;

    const historySource = retryMessage
      ? conversation.activeTab.messages.slice(0, Math.max(0, conversation.activeTab.messages.findIndex((item) => item.id === retryMessage.id) - 1))
      : conversation.activeTab.messages;
    const history = historySource
      .filter((item) => item.status !== "streaming")
      .slice(-10)
      .map((item) => ({ role: item.role, content: item.content }));
    const lastRunAction = [...(retryMessage ? [retryMessage] : conversation.activeTab.messages)]
      .reverse()
      .flatMap((item) => item.actions)
      .find((item) => item.type === "agent-run");
    const lastRunId = lastRunAction && isRecord(lastRunAction.payload) ? (lastRunAction.payload as { runId?: string }).runId : undefined;
    const previousRunId = continuationLive && chosen ? chosen.runId : lastRunId;
    const references = requestContext.mentions;
    const attached = workspace.referenceSnapshots[originKey];
    const snapshot = requestContext.snapshot ?? (retryMessage
      ? undefined
      : workspace.task?.snapshot ?? (attached && (!attached.id || references.some((item) => item.type === attached.kind && item.id === attached.id)) ? attached : undefined));
    requestContext.snapshot = snapshot;

    const prepared = await conversation.prepareSessionForSend();
    if (runToken !== agentRunIdRef.current) return;
    const active = conversation.tabStatus(originKey) === "active";
    const canContinue = active && (prepared.ok ? prepared.tabKey === originKey : prepared.reason === "unavailable");
    if (!canContinue) {
      sendingRef.current = false;
      setPreparing(false);
      if (agentRunTabKeyRef.current === originKey) agentRunTabKeyRef.current = null;
      return;
    }
    const sessionId = prepared.ok ? prepared.sessionId : null;

    const assistantId = conversation.beginExchange(patchOnly.outgoingText, retryMessage?.id, selection ? {
      id: String(runToken),
      type: "selection-reference",
      label: "引用正文",
      payload: { text: selection, reference: selectionReference },
      applied: false,
    } : undefined);
    setPreparing(false);
    const controller = new AbortController();
    editAbortRef.current = controller;
    if (continuation.current?.tab === originKey && !retryMessage) continuation.current = null;
    if (!retryMessage) workspace.consumeDraft(workspace.draftToken);
    workspace.setMentions([]);
    workspace.setTask(null);
    workspace.setReferenceSnapshots((prev) => ({ ...prev, [originKey]: undefined }));

    let currentRun: AgentRun | undefined;
    let streamDone = false;
    let agentThought: UIMessage["agentThought"];
    let agentReply = "";
    let action: AiAction | undefined;

    const receiveRun = (run: AgentRun) => {
      const newlyReady = run.status === "ready" && currentRun?.status !== "ready";
      currentRun = run;
      const waitingChapter = run.changes.find((item) => item.kind === "chapter" && !isChapterOperation(item) && item.state === "pending");
      if (waitingChapter) setV2ReviewTarget({ run, changeId: waitingChapter.id });
      else if (run.status !== "running") setV2ReviewTarget(null);
      if (newlyReady && activeTabKeyRef.current === originKey && waitingChapter) requestAutoReview(run);
    };

    const baseSkill = !retryMessage && workspace.task?.skillId ? workspace.task.skillId : activeSkill;
    const needsWritable = Boolean(patchOnly.patchOnly || patchOnly.skipReadTools);
    const skillId = needsWritable && getAgentSkill(baseSkill).readOnly ? "scene_writer" : baseSkill;
    const skillSpecOverride = (!retryMessage && workspace.task?.skillId) || skillId !== activeSkill ? getAgentSkill(skillId) : null;
    const pausedRun = skillId === "chief_editor" && !retryMessage
      ? [...conversation.activeTab.messages].reverse().find((item) => Boolean(item.agentRun?.chiefEditorPaused))?.agentRun
      : undefined;
    const resolvedProfileId = tabOverride
      ? tabOverride.profileId
      : !retryMessage && (workspace.task?.id.startsWith("archive-conflict") || ((!workspace.task?.skillId && activeSkill === "chief_editor") || workspace.task?.skillId === "chief_editor"))
        ? undefined
        : routedProfile?.id;
    const skillOptions = routedProfile ? {
      skill: skillId,
      ...(skillId === "chief_editor"
        ? {
            chiefEditorPreset,
            pauseOnMajorFork,
            ...(pausedRun?.chiefEditorPaused ? { resumeFromRunId: pausedRun.id } : {}),
          }
        : {}),
      enableBeatPlan: skillSpecOverride ? skillSpecOverride.defaultEnableBeatPlan : enableBeatPlan,
      approvedBeats: approvedBeatsRef.current,
      composeMode: approvedBeatsRef.current && approvedBeatsRef.current.length >= 2 ? v2ComposeMode : undefined,
      enableCritic: suppressCriticOnceRef.current ? false : (skillSpecOverride ? skillSpecOverride.defaultEnableCritic : enableCritic),
      allowMcp: skillSpecOverride ? skillSpecOverride.allowMcpByDefault : allowMcp,
    } : {};

    try {
      await streamAiAgent({
        novelId,
        chapterId: requestContext.chapterId,
        sessionId: sessionId || undefined,
        agentId: requestContext.agentId,
        message: patchOnly.outgoingText,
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
        profileId: resolvedProfileId,
        ...(tabOverride?.model ? { model: tabOverride.model } : {}),
        ...skillOptions,
        excludedTagIds: workspace.excludedTagIds.length > 0 ? workspace.excludedTagIds : undefined,
        castEntityIds: workspace.task?.castEntityIds?.length ? workspace.task.castEntityIds : undefined,
        mode: workspace.task?.mode,
        patchOnly: patchOnly.patchOnly,
        skipReadTools: patchOnly.skipReadTools,
        writingPreset,
      }, {
        signal: controller.signal,
        onEvent: (event) => {
          if (runToken !== agentRunIdRef.current) return;
          switch (event.type) {
            case "meta":
              conversation.patchExchange(assistantId, { provider: event.provider, model: event.model });
              // 拿到 runId 立刻写恢复槽：锁屏 / 断网 / 刷新后靠它把云端进度接回来。
              if (event.runId) {
                activeCloudRunRef.current = { runId: event.runId, assistantId, tabKey: originKey };
                resume.track({
                  runId: event.runId,
                  novelId,
                  chapterId: requestContext.chapterId ?? null,
                  tabKey: originKey,
                  assistantId,
                });
              }
              return;
            case "action": {
              const raw = isRecord(event.action.payload) ? event.action.payload : {};
              action = { ...event.action, payload: { ...raw, requestContext: raw.requestContext ?? requestContext } };
              conversation.patchExchange(assistantId, { actions: [action] });
              return;
            }
            case "agent":
              receiveRun(event.run);
              agentThought = undefined;
              agentReply = "";
              conversation.patchExchange(assistantId, {
                agentRun: event.run,
                agentThought,
                agentReply,
                content: event.run.summary || (event.run.status === "running" ? tr("正在处理任务") : ""),
                status: event.run.status === "running" ? "streaming" : event.run.status === "error" ? "error" : event.run.status === "aborted" ? "aborted" : "complete",
                error: event.run.error,
                usage: event.run.usage,
              });
              return;
            case "agent-thinking": {
              if (!currentRun) return;
              const { phase, thought } = event;
              if (phase === "end") {
                agentThought = undefined;
                if (thought.text.trim()) currentRun = { ...currentRun, thoughts: [...(currentRun.thoughts ?? []), thought] };
                conversation.patchExchange(assistantId, { agentRun: currentRun, agentThought });
              } else {
                const merged = agentThought?.id === thought.id ? agentThought.text + thought.text : thought.text;
                agentThought = { ...thought, text: merged };
                if (phase === "start") agentReply = "";
                conversation.patchExchange(assistantId, { agentThought, agentReply });
              }
              return;
            }
            case "delta":
              agentReply += event.text;
              lastDraftTextRef.current = agentReply;
              lastAssistantIdRef.current = assistantId;
              conversation.patchExchange(assistantId, { agentReply });
              return;
            case "tool_call_start":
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
              return;
            case "tool_call_result":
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
              return;
            case "beat_plan":
              setV2BeatPlan(event.plan);
              return;
            case "beat_progress":
              setV2BeatProgress({
                beatIndex: event.beatIndex,
                totalBeats: event.totalBeats,
                status: event.status,
                tier1IssuesCount: event.tier1IssuesCount,
              });
              return;
            case "text_patch":
              setV2TextPatches((prev) => [...prev, event.proposal]);
              return;
            case "memory_patch_proposal":
              setV2MemoryPatches((prev) => [...prev, event.proposal]);
              return;
            case "critic_report":
              setV2CriticReport(event.report);
              return;
            case "agent-preview":
              if (!currentRun) return;
              currentRun = { ...currentRun, preview: currentRun.preview + event.text };
              conversation.patchExchange(assistantId, { agentRun: currentRun });
              return;
            case "error":
              conversation.patchExchange(assistantId, {
                agentThought: undefined,
                agentReply: "",
                status: "error",
                error: event.message,
                content: currentRun?.summary || tr("任务未完成"),
              });
              return;
            case "done":
              conversation.patchExchange(assistantId, { usage: event.usage });
              return;
            default:
              return;
          }
        },
      });
      streamDone = true;
    } catch (error) {
      const cloudRun = activeCloudRunRef.current;
      const dropped = !controller.signal.aborted && runToken === agentRunIdRef.current && Boolean(cloudRun);
      if (dropped && cloudRun) {
        // SSE 意外中断（手机锁屏 / 切微信 / 网络抖动）：不报错，直接轮询续接云端进度。
        conversation.patchExchange(assistantId, {
          agentThought: undefined,
          content: tr("已重新连接，正在同步云端进度…"),
          status: "streaming",
        });
        resume.resume(
          { runId: cloudRun.runId, novelId, chapterId: requestContext.chapterId ?? null, at: Date.now(), tabKey: cloudRun.tabKey, assistantId: cloudRun.assistantId },
          true,
        );
      } else if (runToken === agentRunIdRef.current) {
        const aborted = controller.signal.aborted;
        const content = aborted && !currentRun?.answering ? "" : currentRun?.summary || tr("任务未完成");
        const reason = aborted
          ? currentRun?.changes.some((item) => item.state === "pending") ? tr("已停止，完成的候选已保留") : tr("已停止")
          : error instanceof Error ? error.message : tr("任务失败");
        const agentRun = aborted && currentRun ? { ...currentRun, status: "aborted" as const, summary: content, error: reason } : currentRun;
        conversation.patchExchange(assistantId, { agentRun, agentThought: undefined, agentReply: "", status: aborted ? "aborted" : "error", content, error: reason });
      }
      if (action && !dropped && runToken === agentRunIdRef.current) {
        const savedRunId = (action.payload as { runId: string }).runId;
        try {
          const stored = await apiGet<AgentRun>(`/api/ai/agent/${savedRunId}?novelId=${encodeURIComponent(novelId)}`);
          if (runToken === agentRunIdRef.current && (!controller.signal.aborted || stored.status !== "running")) {
            receiveRun(stored);
            conversation.patchExchange(assistantId, { agentRun: stored });
          }
        } catch {
          /* 忽略回查失败 */
        }
      }
    } finally {
      // 流正常收尾：清掉恢复槽，别让下一次刷新误续接一个已完结的 run。
      if (streamDone && !resume.isResuming()) {
        resume.release(activeCloudRunRef.current?.runId);
        activeCloudRunRef.current = null;
      }
      if (currentRun?.changes.some((item) => item.kind === "blueprint")) notifyDataChanged("blueprint-review");
      if (runToken === agentRunIdRef.current) {
        sendingRef.current = false;
        editAbortRef.current = null;
        if (agentRunTabKeyRef.current === originKey) agentRunTabKeyRef.current = null;
        await conversation.endExchange({ persist: !sessionId });
      }
    }
  }, [editorBridge, conversation, compareStreaming, novelId, chapterId, chapterTitle, workspace, tr, resume, activeSkill, chiefEditorPreset, pauseOnMajorFork, enableBeatPlan, enableCritic, allowMcp, v2ComposeMode, routedProfile, tabOverride]);

  React.useEffect(() => {
    if (!workspace.task?.skillId) return;
    const spec = getAgentSkill(workspace.task.skillId);
    setActiveSkill(spec.id);
    setEnableBeatPlan(spec.defaultEnableBeatPlan);
    setEnableCritic(spec.defaultEnableCritic);
    setAllowMcp(spec.allowMcpByDefault);
  }, [workspace.task?.skillId]);

  React.useEffect(() => {
    const queued = workspace.pendingAutoSendRef.current;
    if (!queued || conversation.streaming || compareStreaming) return;
    workspace.pendingAutoSendRef.current = null;
    void sendAgent(queued);
  }, [workspace.task, workspace.pendingAutoSendRef, sendAgent, conversation.streaming, compareStreaming]);

  // 切换章节时丢弃遗留的「按诊断修改」待发任务（patchOnly / 附带报告 / 目标章节），避免串台污染普通问答
  const taskChapterRef = React.useRef(chapterId);
  React.useEffect(() => {
    if (taskChapterRef.current === chapterId) return;
    taskChapterRef.current = chapterId;
    workspace.setTask(null);
  }, [chapterId, workspace.setTask]);

  const handleSend = React.useCallback(() => sendAgent(workspace.draft.trim()), [sendAgent, workspace.draft]);
  const sendAgentRef = React.useRef(sendAgent);
  sendAgentRef.current = sendAgent;

  const handleRetry = React.useCallback((message: UIMessage) => {
    const messages = conversationRef.current.activeTab.messages;
    const index = messages.findIndex((item) => item.id === message.id);
    const original = messages.slice(0, index).reverse().find((item) => item.role === "user");
    if (original) void sendAgentRef.current(original.content, message);
  }, []);

  const handleDeleteMessage = React.useCallback(async (message: UIMessage) => {
    try {
      await conversationRef.current.removeMessage(message.id);
    } catch (error) {
      toast({ title: tr("消息删除失败"), description: error instanceof Error ? error.message : tr("请稍后重试。"), tone: "error" });
    }
  }, [toast, tr]);

  const cancelTabAgent = React.useCallback((key: string) => {
    if (agentRunTabKeyRef.current !== key) return;
    agentRunIdRef.current += 1;
    sendingRef.current = false;
    setPreparing(false);
    agentRunTabKeyRef.current = null;
    editAbortRef.current?.abort();
    editAbortRef.current = null;
    const run = activeCloudRunRef.current;
    if (run?.tabKey === key) {
      activeCloudRunRef.current = null;
      void resume.cancelRemote(run.runId);
    }
  }, [resume]);

  const handleCloseTab = React.useCallback((key: string) => {
    conversation.closeTab(key);
    cancelTabAgent(key);
  }, [conversation.closeTab, cancelTabAgent]);

  const handleSessionDeleted = React.useCallback((sessionId: string) => {
    const target = conversation.tabs.find((tab) => tab.sessionId === sessionId);
    conversation.closeSession(sessionId);
    if (target) cancelTabAgent(target.key);
  }, [conversation.closeSession, conversation.tabs, cancelTabAgent]);

  const handleContinue = React.useCallback((text: string, runId: string, options?: {
    patchOnly?: boolean;
    skipReadTools?: boolean;
    autoSend?: boolean;
    scenePackText?: string;
    chapterId?: string | null;
    originalPrompt?: string;
  }) => {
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
      const writer = getAgentSkill("scene_writer");
      setActiveSkill(writer.id);
      setEnableBeatPlan(writer.defaultEnableBeatPlan);
      setEnableCritic(writer.defaultEnableCritic);
      setAllowMcp(writer.allowMcpByDefault);
    }
    if (options?.autoSend) {
      void sendAgentRef.current(text);
      return;
    }
    workspace.setDrafts((prev) => ({ ...prev, [activeTabKeyRef.current]: text }));
    workspace.setFocusSignal((value) => value + 1);
  }, [activeSkill, workspace.setDrafts, workspace.setFocusSignal]);

  const handleCopy = React.useCallback(async (message: UIMessage) => {
    try {
      const content = message.actions.some((item) => item.type === "agent-run") ? displayAgentReply(message.content) : message.content;
      await copyText([content, message.error].filter(Boolean).join("\n\n"));
      toast({ title: tr("已复制"), tone: "success" });
    } catch {
      toast({ title: tr("复制失败"), description: tr("请手动选中内容复制。"), tone: "error" });
    }
  }, [toast, tr]);

  const handleNewTab = React.useCallback(() => {
    if (conversation.newTab()) return true;
    toast({ title: tr("最多同时打开 3 个会话"), description: tr("请先关闭一个会话，再新建。"), tone: "error" });
    return false;
  }, [conversation, toast, tr]);

  const handleOpenSession = React.useCallback((session: ChatSession) => {
    void conversation.openSession(session).then((result) => {
      if (result.ok || result.reason === "context-changed" || result.reason === "cancelled") return;
      toast({
        title: result.reason === "max-tabs" ? tr("最多同时打开 3 个会话") : tr("历史消息加载失败"),
        description: result.reason === "max-tabs" ? tr("请先关闭一个会话，再打开历史会话。") : tr("未打开该会话，请检查连接后重试。"),
        tone: "error",
      });
    });
  }, [conversation, toast, tr]);

  const handleCreateSession = React.useCallback((session: ChatSession | null) => {
    if (!session) return handleNewTab();
    handleOpenSession(session);
    return true;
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
      setDiffState({ beforeHtml: editorBridge?.getHtml() ?? "", afterHtml: actionToHtml(payload), action });
    } else {
      setPendingAction({ action, text: payload });
    }
  }, [editorBridge, toast, tr]);

  const applyPendingAction = React.useCallback(() => {
    if (!pendingAction) return;
    if (!editorBridge) {
      toast({ title: tr("当前页面没有编辑器桥，无法应用"), tone: "error" });
      return;
    }
    const { action, text } = pendingAction;
    if (action.type === "insert") {
      if (editorBridge.insertHtml) editorBridge.insertHtml(textToInsertHtml(text));
      else editorBridge.insertText(text);
    } else if (action.type === "append") {
      editorBridge.appendText(text);
    } else if (action.type === "replace-selection") {
      editorBridge.replaceSelection(text);
    }
    editorBridge.focus();
    notifyDataChanged();
    toast({ title: tr("已应用：{label}", { label: tr(ACTION_LABEL[action.type] ?? action.label) }), tone: "success" });
    setPendingAction(null);
  }, [editorBridge, pendingAction, toast, tr]);

  const applyDiff = React.useCallback((html: string, acceptedIds: string[]) => {
    if (!editorBridge?.setHtml) {
      toast({ title: tr("当前编辑器不支持整章写回"), description: tr("可先复制内容手动粘贴。"), tone: "error" });
      return;
    }
    editorBridge.setHtml(html);
    editorBridge.focus();
    notifyDataChanged();
    toast({ title: tr("已应用 {count} 处改动", { count: acceptedIds.length }), tone: "success" });
    setDiffState(null);
  }, [editorBridge, toast, tr]);

  const budget = workspace.contextConfig.contextBudget;
  const rootClass = cn(
    "flex h-full min-h-0 w-full flex-col border-line bg-surface text-ink",
    !compact && "max-w-[440px] border-l",
    compact && onClose && "fixed inset-0 z-40 border-l-0",
    className,
  );

  const composerPlaceholder = tabAgentId === "setting"
    ? tr("新建设定、修改角色或整理资料，生成后审阅改动…")
    : tr("输入要求，/ 选技能，@ 引用资料…");

  return (
    <section className={cn(rootClass, "ai-surface")} aria-label={tr("AI 助手面板")}>
      <AiPanelHeader
        chapterTitle={chapterTitle}
        noProvider={noProvider}
        onCompare={() => setCompareOpen(true)}
        onHistory={() => setHistoryOpen(true)}
        onClose={onClose ? () => { compareAbortRef.current?.abort(); onClose(); } : undefined}
        tabs={conversation.tabs}
        activeKey={conversation.activeKey}
        settings={settings}
        onSelectTab={conversation.selectTab}
        onCloseTab={handleCloseTab}
        onNewTab={handleNewTab}
      />

      {allowAgentSwitch && conversation.activeTab.messages.length === 0 && (
        <div className="shrink-0 border-b border-line px-2.5 py-1.5">
          <AgentPicker value={conversation.activeTab.agentId} onChange={conversation.setAgent} agents={agentList} className="w-full" />
        </div>
      )}

      <ContextCapsuleBar
        memoryContext={capsule.data?.memoryContext}
        excludedTagIds={workspace.excludedTagIds}
        onExcludeTag={workspace.excludeTag}
        onRestoreAll={workspace.restoreExcludedTags}
        onOpenDrawer={openContextPreview}
        onExtractChapter={() => void handleExtractChapter()}
        extracting={extractingMemory}
        canExtract={Boolean(chapterId)}
        loading={capsule.loading}
        openConflictCount={conflictGate.unresolvedCount}
        conflictBlocked={conflictGate.blocked}
        onOpenConflicts={() => setConflictQueueOpen((open) => !open)}
        onOpenArcCompaction={(range) => {
          setArcHint(null);
          setActiveArcRange(range);
        }}
      />

      {conflictQueueOpen && (
        <ConflictQueueCard
          novelId={novelId}
          onClose={() => setConflictQueueOpen(false)}
          onChanged={(nextGate) => {
            setConflictGate(nextGate);
            capsule.refresh();
          }}
        />
      )}

      {arcHint?.needed && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line bg-accent-soft/60 px-3 py-1.5 text-[11px] text-accent">
          <span className="min-w-0 flex-1 truncate">
            {tr("第 {start}–{end} 章已全部核验，可归档为 10 章单元摘要", { start: arcHint.startSeq, end: arcHint.endSeq })}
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
            <button type="button" onClick={() => setArcHint(null)} aria-label={tr("关闭提示")}
              className="shrink-0 rounded p-0.5 text-accent/80 hover:bg-surface/60 hover:text-accent">
              <X className="size-3" />
            </button>
          </div>
        </div>
      )}

      {activeArcRange && (
        <ArcCompactionCard
          novelId={novelId}
          startSeq={activeArcRange.startSeq}
          endSeq={activeArcRange.endSeq}
          isStale={activeArcRange.isStale}
          onClose={() => setActiveArcRange(null)}
          onConfirmed={() => {
            setActiveArcRange(null);
            setArcHint(null);
            capsule.refresh();
          }}
        />
      )}

      {chapterId && diffReviewData?.diff && (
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
            capsule.refresh();
          }}
          onRejected={() => {
            setDiffReviewData(null);
            notifyDataChanged("memory");
            capsule.refresh();
          }}
        />
      )}

      <AiPanelMessages
        novelId={novelId}
        activeKey={conversation.activeKey}
        activeTab={conversation.activeTab}
        activeAgent={tabAgent}
        target={modelTarget}
        settings={settings}
        pricing={settings?.aiPricing ?? statsQuery.data?.aiPricing}
        streaming={conversation.streaming}
        streamingTabKey={conversation.streamingTabKey}
        scrollRef={workspace.scrollRef}
        followingRef={workspace.followingRef}
        lastScrollTop={workspace.lastScrollTop}
        hasNewProgress={workspace.hasNewProgress}
        setHasNewProgress={workspace.setHasNewProgress}
        followLatest={workspace.followLatest}
        onPickSkill={workspace.handlePickSkill}
        onLoadOlder={conversation.loadOlderMessages}
        onCopy={handleCopy}
        onRetry={handleRetry}
        onDelete={handleDeleteMessage}
        onApplyAction={handleAction}
        onContinue={handleContinue}
        onPatchMessage={conversation.patchExchange}
      />

      <div className="shrink-0">
        {workspace.task?.mode === "character_epistemic_rewrite" && (
          <div className="mb-1.5 flex items-center gap-1.5 rounded border border-accent/25 bg-accent-soft/60 px-2.5 py-1 text-[10.5px] text-accent">
            <span className="min-w-0 break-words">{tr("轻量模式（已跳过卷摘要与伏笔，保留角色认知隔离）")}</span>
          </div>
        )}

        {(v2Traces.length > 0 || v2CriticReport || v2TextPatches.length > 0 || v2MemoryPatches.length > 0) && (
          <div className="mb-1.5 px-2.5">
            <AgentTraceCard
              traces={v2Traces}
              criticReport={v2CriticReport}
              textPatches={v2TextPatches}
              mergedPatchFlags={v2ReviewTarget?.run.textPatchMerged}
              reviewableCount={v2ReviewTarget ? (v2ReviewTarget.run.textPatchMerged ?? v2TextPatches.map(() => true)).filter(Boolean).length : 0}
              onOpenReview={v2ReviewTarget ? () => openAgentReview(v2ReviewTarget.run, v2ReviewTarget.changeId) : undefined}
              onLocatePatch={v2ReviewTarget ? (_patch, index) => openAgentReview(v2ReviewTarget.run, v2ReviewTarget.changeId, { patchIndex: index }) : undefined}
              onDismissTextPatches={() => setV2TextPatches([])}
              memoryPatches={v2MemoryPatches}
              repairing={conversation.streaming || criticRepairing}
              repairDone={criticRepairUsed}
              onDismissCritic={() => setV2CriticReport(null)}
              onAutoRepair={criticRepairUsed ? undefined : (report) => {
                const draftText = lastDraftTextRef.current.trim();
                if (!draftText || !novelId || criticRepairing) return;
                setCriticRepairUsed(true);
                setCriticRepairing(true);
                void (async () => {
                  try {
                    await streamCriticRepair({
                      novelId,
                      chapterId: chapterId ?? null,
                      draftText,
                      report,
                      profileId: tabOverride ? tabOverride.profileId : routedProfile?.id,
                      onDelta: (repairedText) => {
                        lastDraftTextRef.current = repairedText;
                        if (lastAssistantIdRef.current) {
                          conversation.patchExchange(lastAssistantIdRef.current, { agentReply: repairedText });
                        }
                      },
                      onReport: (nextReport) => setV2CriticReport(nextReport),
                    });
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
              }}
            />
          </div>
        )}

        {v2BeatPlan && (
          <div className="mb-1.5 px-2.5">
            <BeatPlanCard
              plan={v2BeatPlan}
              busy={conversation.streaming}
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
        )}

        {!v2BeatPlan && v2BeatProgress && v2BeatProgress.status === "running" && (
          <div className="mb-1.5 px-2.5 text-[10.5px] text-accent">
            {tr("逐拍精写进度：第 {current}/{total} 拍", { current: v2BeatProgress.beatIndex, total: v2BeatProgress.totalBeats })}
          </div>
        )}

        {/* D-2 输入框上方唯一单行紧凑技能栏（横向滚动不折行） */}
        <div className="scroll-thin mb-1 flex flex-nowrap items-center gap-1 overflow-x-auto px-2.5 pt-1 text-[10.5px]">
          {(narrow ? AGENT_SKILLS.slice(0, 3) : AGENT_SKILLS).map((skill) => (
            <button
              key={skill.id}
              type="button"
              title={tr(skill.description)}
              onClick={() => {
                setActiveSkill(skill.id);
                const spec = getAgentSkill(skill.id);
                setEnableBeatPlan(spec.defaultEnableBeatPlan);
                setEnableCritic(spec.defaultEnableCritic);
              }}
              className={`shrink-0 whitespace-nowrap rounded-full border px-2 py-0.5 text-[10.5px] font-medium transition-colors ${activeSkill === skill.id ? "border-accent bg-accent-soft text-accent" : "border-line bg-surface text-ink-3 hover:text-ink"}`}
            >
              {tr(skill.label)}
            </button>
          ))}
        </div>

        {activeSkill === "chief_editor" && (
          <div className="mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 px-2.5 text-[10.5px] text-ink-3">
            <div className="flex flex-wrap items-center gap-1">
              {CHIEF_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  disabled={conversation.streaming || compareStreaming}
                  onClick={() => setChiefEditorPreset(preset.id)}
                  className={`shrink-0 whitespace-nowrap rounded-md border px-1.5 py-0.5 text-[10px] transition-colors ${chiefEditorPreset === preset.id ? "border-accent/40 bg-accent/10 font-medium text-accent" : "border-line/70 bg-surface text-ink-3 hover:text-ink"}`}
                >
                  {tr(preset.label)}
                </button>
              ))}
            </div>
            <label className="ml-auto inline-flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap text-[10px] text-ink-3 hover:text-ink">
              <input
                type="checkbox"
                className="size-3 accent-accent"
                checked={pauseOnMajorFork}
                disabled={conversation.streaming || compareStreaming}
                onChange={(event) => setPauseOnMajorFork(event.target.checked)}
              />
              <span>{tr("遇重大分歧先暂停问我")}</span>
            </label>
          </div>
        )}

        {novelId ? <PlaybookModal open={playbookOpen} novelId={novelId} onClose={() => setPlaybookOpen(false)} /> : null}

        <ChatComposer
          value={workspace.draft}
          onChange={workspace.setDraft}
          mode={workspace.mode}
          onModeChange={workspace.setMode}
          mentions={workspace.mentions}
          onMentionsChange={workspace.setMentions}
          onSend={() => {
            lastAgentPromptRef.current = workspace.draft;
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
            conversation.stop();
            // 「停止生成」必须真正中止服务端后台任务，否则云端会继续空烧 Token。
            const cloudRun = activeCloudRunRef.current;
            if (cloudRun) {
              activeCloudRunRef.current = null;
              void resume.cancelRemote(cloudRun.runId);
            }
          }}
          streaming={conversation.streaming || compareStreaming}
          sending={preparing}
          novelId={novelId}
          chapterId={chapterId}
          placeholder={composerPlaceholder}
          onOpenContext={openContextPreview}
          includeSelection={workspace.contextConfig.includeSelection}
          style={workspace.style}
          onStyleChange={workspace.handleStyleChange}
          skillOptions={SKILL_OPTIONS}
          task={workspace.task}
          onClearTask={() => workspace.setTask(null)}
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
              disabled={conversation.streaming || compareStreaming}
            />
          }
          modelSlot={
            <ModelPicker
              settings={settings ?? null}
              providers={providerList?.items}
              target={modelTarget}
              onChanged={applySettings}
              sessionOverride={tabOverride}
              onSessionOverrideClear={() => setOverrideByTab((prev) => ({ ...prev, [tabKey]: null }))}
              disabled={conversation.streaming || compareStreaming}
            />
          }
          focusSignal={workspace.focusSignal}
        />

        {/* 窄屏隐藏整条桌面账单/用量栏（今日 tok / 费用未知 / 不限 / 上下文），手机上只是噪音 */}
        <div className="hidden h-7 items-center gap-2 border-t border-line/60 px-3 md:flex">
          {statsQuery.data ? (
            <UsageIndicator
              label="今日"
              cachedInputTokens={statsQuery.data.todayCachedInputTokens}
              cacheReportedInputTokens={statsQuery.data.todayCacheReportedInputTokens}
              promptTokens={statsQuery.data.todayPromptTokens}
              completionTokens={statsQuery.data.todayCompletionTokens}
              calls={statsQuery.data.todayAiCalls}
              price={statsQuery.data.aiPricing ?? settings?.aiPricing ?? { inputPerMillion: 0, outputPerMillion: 0 }}
            />
          ) : (
            <span className="text-[10px] text-ink-4">{tr("用量加载中")}</span>
          )}
          <div className="hidden md:block">
            <BalanceIndicator provider={activeProvider} />
          </div>
          <ContextStatus tokens={capsule.data?.totalTokens ?? 0} budget={budget} loading={capsule.loading} error={capsule.error} onClick={openContextPreview} />
        </div>
      </div>

      <AiPanelOverlays
        novelId={novelId}
        chapterId={chapterId}
        bridge={editorBridge}
        agents={agentList}
        activeAgentId={conversation.activeTab.agentId}
        activeSessionId={conversation.activeTab.sessionId}
        busySessionId={conversation.tabs.find((tab) => tab.key === conversation.streamingTabKey)?.sessionId}
        maxTabsReached={conversation.tabs.length >= MAX_SESSION_TABS}
        onSelectAgent={conversation.setAgent}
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
        previewData={capsule.data}
        previewLoading={capsule.loading}
        previewError={capsule.error}
        onRefreshPreview={capsule.refresh}
        contextConfig={workspace.contextConfig}
        onContextConfigChange={workspace.setContextConfig}
        budget={budget}
        modelContextWindow={modelTarget?.contextWindow}
        modelMaxOutputTokens={modelTarget?.maxOutputTokens}
        onBudgetChange={(next) => void workspace.handleBudgetChange(next)}
        pendingAction={pendingAction}
        onClosePendingAction={() => setPendingAction(null)}
        onApplyPendingAction={applyPendingAction}
        diffState={diffState}
        onCloseDiff={() => setDiffState(null)}
        onApplyDiff={applyDiff}
        compareOpen={compareOpen}
        onCloseCompare={() => setCompareOpen(false)}
        mentions={workspace.mentions}
        draft={workspace.draft}
        onCompareStreamingChange={setCompareStreaming}
        compareAbortRef={compareAbortRef}
      />
    </section>
  );
}

export default AiPanel;
