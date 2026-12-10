"use client";

import * as React from "react";
import { ApiError, apiPatch } from "@/lib/client/api";
import { HAND_OFF_EVENT, takeHandOff, type HandOffDetail } from "@/lib/editor/hand-off";
import { useT } from "@/lib/i18n";
import type { AgentSkillId } from "@/lib/ai/agent/v2/types";
import type { ModelOverrideSelection } from "@/lib/ai/providers/types";
import type { AppSettings, ContextConfig, MemeInjection } from "@/lib/types";
import { readSession, writeSession } from "@/lib/ui/session-cache";
import { useToast } from "@/components/ui/kit";
import { humanizeAiError } from "./errors";
import { withContextBudget } from "./model-info";
import { EMPTY_MENTIONS } from "./request-context";
import { applyStyleToInstruction, readStyleFromInstruction } from "./styles";
import type { MentionRef, PanelMode } from "./types";
import { createContextConfig } from "./utils";

export interface HandOffTaskState {
  id: string;
  label: string;
  skillId?: AgentSkillId;
  modelOverride?: ModelOverrideSelection | null;
  mode?: "character_epistemic_rewrite";
  characterId?: string;
  characterName?: string;
  castEntityIds?: string[];
  snapshot?: HandOffDetail["snapshot"];
  selection?: string;
  scenePackText?: string;
  memes?: MemeInjection;
  patchOnly?: boolean;
  hint?: string;
  targetChapterId?: string;
}

interface UseAiPanelStateOptions {
  novelId: string;
  activeKey: string;
  messageCount: number;
  settings: AppSettings | null | undefined;
  setSettingsData: (next: AppSettings) => void;
}

/**
 * 管理 AI 面板本地会话草稿、@ 引用、上下文配置、Hand-Off 任务队列以及消息滚动跟随。
 */
export function useAiPanelState({
  novelId,
  activeKey,
  messageCount,
  settings,
  setSettingsData,
}: UseAiPanelStateOptions) {
  const { toast } = useToast();
  const tr = useT();

  const mentionsKey = `ai-panel:${novelId}:mentions`;
  const [mentionMap, setMentionMap] = React.useState<Record<string, MentionRef[]>>(
    () => readSession<Record<string, MentionRef[]>>(mentionsKey) ?? {},
  );
  React.useEffect(() => {
    writeSession(mentionsKey, mentionMap);
  }, [mentionsKey, mentionMap]);
  const mentions = mentionMap[activeKey] ?? EMPTY_MENTIONS;

  const [contextConfig, setContextConfig] = React.useState<ContextConfig>(() => createContextConfig(null));
  const settingsSyncedRef = React.useRef(false);
  React.useEffect(() => {
    if (settings && !settingsSyncedRef.current) {
      settingsSyncedRef.current = true;
      setContextConfig(createContextConfig(settings));
    }
  }, [settings]);

  const handleBudgetChange = React.useCallback(
    async (next: number) => {
      setContextConfig((prev) => withContextBudget(prev, next));
      try {
        const updated = await apiPatch<AppSettings>("/api/settings", {
          defaultContext: { contextBudget: next },
        });
        setSettingsData(updated);
        if (Number(updated?.defaultContext?.contextBudget) !== next) {
          toast({
            title: tr("预算已在本会话生效"),
            description: tr("默认预算暂未写入设置，刷新后会恢复原值。"),
            tone: "default",
          });
        }
      } catch (error) {
        if (error instanceof ApiError && error.status === 400) return;
        const info = humanizeAiError(error, {
          status: error instanceof ApiError ? error.status : undefined,
        });
        toast({ title: tr("默认预算保存失败"), description: info.title, tone: "error" });
      }
    },
    [setSettingsData, toast, tr],
  );

  const style = React.useMemo(
    () => readStyleFromInstruction(contextConfig.customInstruction),
    [contextConfig.customInstruction],
  );

  const handleStyleChange = React.useCallback(
    (next: string | null) => {
      setContextConfig((prev) => ({
        ...prev,
        customInstruction: applyStyleToInstruction(prev.customInstruction, next),
      }));
      toast({
        title: next ? tr("文风：{style}", { style: tr(next) }) : tr("已清除文风"),
        description: next ? tr("会随之后每次对话请求一起发送给模型。") : tr("之后的对话不再携带文风偏好。"),
        tone: "default",
      });
    },
    [toast, tr],
  );

  const draftsKey = `ai-panel:${novelId}:drafts`;
  const [drafts, setDrafts] = React.useState<Record<string, string>>(
    () => readSession<Record<string, string>>(draftsKey) ?? {},
  );
  React.useEffect(() => {
    writeSession(draftsKey, drafts);
  }, [draftsKey, drafts]);

  const [referenceSnapshots, setReferenceSnapshots] = React.useState<Record<string, HandOffDetail["snapshot"]>>({});
  const [mode, setMode] = React.useState<PanelMode>("chat");
  const [focusSignal, setFocusSignal] = React.useState(0);
  const [task, setTask] = React.useState<HandOffTaskState | null>(null);
  const [excludedTagIds, setExcludedTagIds] = React.useState<string[]>([]);
  const pendingAutoSendRef = React.useRef<string | null>(null);

  const excludeTag = React.useCallback((tagId: string) => {
    setExcludedTagIds((prev) => (prev.includes(tagId) ? prev : [...prev, tagId]));
  }, []);

  const restoreExcludedTags = React.useCallback(() => {
    setExcludedTagIds([]);
  }, []);

  const draft = drafts[activeKey] ?? "";
  const setDraft = React.useCallback(
    (value: string) => setDrafts((prev) => ({ ...prev, [activeKey]: value })),
    [activeKey],
  );
  const setMentions = React.useCallback(
    (next: MentionRef[]) => setMentionMap((prev) => ({ ...prev, [activeKey]: next })),
    [activeKey],
  );

  const handlePickSkill = React.useCallback(
    (prompt: string) => {
      setDrafts((prev) => ({ ...prev, [activeKey]: prompt }));
      setMode("chat");
      setFocusSignal((value) => value + 1);
    },
    [activeKey],
  );

  React.useEffect(() => {
    const apply = () => {
      const detail: HandOffDetail | null = takeHandOff();
      if (!detail) return;
      if (detail.referenceOnly) {
        setReferenceSnapshots((prev) => ({ ...prev, [activeKey]: detail.snapshot }));
        setMentionMap((prev) => ({
          ...prev,
          [activeKey]: detail.reference
            ? [...(prev[activeKey] ?? []).filter((m) => m.type !== detail.reference!.type || m.id !== detail.reference!.id), detail.reference]
            : (prev[activeKey] ?? []),
        }));
        setTask(detail.reference ? null : { id: detail.taskId, label: detail.taskLabel, snapshot: detail.snapshot });
      } else {
        setDrafts((prev) => ({ ...prev, [activeKey]: detail.prompt }));
        setMentionMap((prev) => ({ ...prev, [activeKey]: detail.reference ? [detail.reference] : [] }));
        setReferenceSnapshots((prev) => ({ ...prev, [activeKey]: undefined }));
        setTask({
          id: detail.taskId,
          label: detail.taskLabel,
          skillId: detail.skillId,
          modelOverride: detail.modelOverride,
          mode: detail.mode,
          characterId: detail.characterId,
          characterName: detail.characterName,
          castEntityIds: detail.characterId ? [detail.characterId] : detail.castEntityIds,
          snapshot: detail.snapshot,
          selection: detail.selection,
          scenePackText: detail.scenePackText,
          memes: detail.memes,
          patchOnly: detail.patchOnly,
          hint: detail.hint,
          targetChapterId: detail.reference?.type === "chapter" ? detail.reference.id : undefined,
        });
      }
      if (detail.autoSend) pendingAutoSendRef.current = detail.prompt;
      setMode("chat");
      setFocusSignal((value) => value + 1);
    };
    apply();
    window.addEventListener(HAND_OFF_EVENT, apply);
    return () => window.removeEventListener(HAND_OFF_EVENT, apply);
  }, [activeKey]);

  // 切换会话时丢弃上一会话遗留的交接任务（patchOnly / 附带报告 / 待发指令），避免污染后续普通对话
  const taskKeyRef = React.useRef(activeKey);
  React.useEffect(() => {
    if (taskKeyRef.current === activeKey) return;
    taskKeyRef.current = activeKey;
    setTask(null);
    pendingAutoSendRef.current = null;
  }, [activeKey]);

  React.useEffect(() => {
    const focusComposer = () => setFocusSignal((value) => value + 1);
    window.addEventListener("yanfield:editor-focus-ai", focusComposer);
    return () => window.removeEventListener("yanfield:editor-focus-ai", focusComposer);
  }, []);

  const scrollRef = React.useRef<HTMLDivElement | null>(null);
  const followingRef = React.useRef(true);
  const lastScrollTop = React.useRef(0);
  const [hasNewProgress, setHasNewProgress] = React.useState(false);

  const scrollToLatest = React.useCallback(() => {
    const element = scrollRef.current;
    if (!element) return;
    element.scrollTop = element.scrollHeight;
    lastScrollTop.current = element.scrollTop;
  }, []);

  const followLatest = React.useCallback(() => {
    followingRef.current = true;
    setHasNewProgress(false);
    scrollToLatest();
  }, [scrollToLatest]);

  React.useEffect(() => {
    const element = scrollRef.current;
    if (messageCount === 0) {
      followingRef.current = true;
      setHasNewProgress(false);
      if (element) element.scrollTop = 0;
      lastScrollTop.current = 0;
      return;
    }
    followLatest();
  }, [activeKey, messageCount, followLatest]);

  React.useEffect(() => {
    const content = scrollRef.current?.firstElementChild;
    if (!content || messageCount === 0 || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (followingRef.current) scrollToLatest();
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, [activeKey, messageCount, scrollToLatest]);

  return {
    mentions,
    setMentions,
    contextConfig,
    setContextConfig,
    handleBudgetChange,
    style,
    handleStyleChange,
    draft,
    setDraft,
    setDrafts,
    referenceSnapshots,
    setReferenceSnapshots,
    mode,
    setMode,
    focusSignal,
    setFocusSignal,
    task,
    setTask,
    excludedTagIds,
    setExcludedTagIds,
    excludeTag,
    restoreExcludedTags,
    pendingAutoSendRef,
    handlePickSkill,
    scrollRef,
    followingRef,
    lastScrollTop,
    hasNewProgress,
    setHasNewProgress,
    scrollToLatest,
    followLatest,
  };
}
