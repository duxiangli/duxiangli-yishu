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

type SnapshotMap = Record<string, HandOffDetail["snapshot"]>;

interface WorkspaceModel {
  drafts: Record<string, string>;
  draftRevisions: Record<string, number>;
  mentionByKey: Record<string, MentionRef[]>;
  snapshots: SnapshotMap;
  context: ContextConfig;
  mode: PanelMode;
  focusTick: number;
  task: HandOffTaskState | null;
  blockedTags: string[];
  unread: boolean;
}

type WorkspaceEvent =
  | { type: "draftSet"; key: string; value: string }
  | { type: "draftsUpdate"; action: React.SetStateAction<Record<string, string>> }
  | { type: "consumeDraft"; key: string; revision: number; value: string }
  | { type: "mentionsSet"; key: string; list: MentionRef[] }
  | { type: "snapshotsUpdate"; action: React.SetStateAction<SnapshotMap> }
  | { type: "contextUpdate"; action: React.SetStateAction<ContextConfig> }
  | { type: "modeUpdate"; action: React.SetStateAction<PanelMode> }
  | { type: "focusTickUpdate"; action: React.SetStateAction<number> }
  | { type: "taskUpdate"; action: React.SetStateAction<HandOffTaskState | null> }
  | { type: "blockedTagsUpdate"; action: React.SetStateAction<string[]> }
  | { type: "unreadUpdate"; action: React.SetStateAction<boolean> }
  | { type: "consumeHandOff"; detail: HandOffDetail; key: string }
  | { type: "mergeDrafts"; survivorKey: string; absorbedKey: string }
  | { type: "clearTask" };

function resolveAction<T>(action: React.SetStateAction<T>, previous: T): T {
  return typeof action === "function" ? (action as (prev: T) => T)(previous) : action;
}

function taskFromHandOff(detail: HandOffDetail): HandOffTaskState {
  const chapterTarget = detail.reference && detail.reference.type === "chapter" ? detail.reference.id : undefined;
  const task: HandOffTaskState = {
    id: detail.taskId,
    label: detail.taskLabel,
    snapshot: detail.snapshot,
    selection: detail.selection,
    scenePackText: detail.scenePackText,
    memes: detail.memes,
    patchOnly: detail.patchOnly,
    hint: detail.hint,
    targetChapterId: chapterTarget,
  };
  if (detail.skillId !== undefined) task.skillId = detail.skillId;
  if (detail.modelOverride !== undefined) task.modelOverride = detail.modelOverride;
  if (detail.mode !== undefined) task.mode = detail.mode;
  if (detail.characterId) {
    task.characterId = detail.characterId;
    task.castEntityIds = [detail.characterId];
  } else {
    if (detail.characterId !== undefined) task.characterId = detail.characterId;
    if (detail.castEntityIds !== undefined) task.castEntityIds = detail.castEntityIds;
  }
  if (detail.characterName !== undefined) task.characterName = detail.characterName;
  return task;
}

function applyHandOff(model: WorkspaceModel, detail: HandOffDetail, key: string): WorkspaceModel {
  const base: WorkspaceModel = {
    ...model,
    mode: "chat",
    focusTick: model.focusTick + 1,
  };
  if (detail.referenceOnly) {
    const previousMentions = model.mentionByKey[key] ?? EMPTY_MENTIONS;
    const reference = detail.reference;
    const merged = reference
      ? [
          ...previousMentions.filter((item) => item.type !== reference.type || item.id !== reference.id),
          reference,
        ]
      : previousMentions;
    const nextTask: HandOffTaskState | null = reference
      ? null
      : { id: detail.taskId, label: detail.taskLabel, snapshot: detail.snapshot };
    return {
      ...base,
      snapshots: { ...model.snapshots, [key]: detail.snapshot },
      mentionByKey: { ...model.mentionByKey, [key]: merged },
      task: nextTask,
    };
  }
  return {
    ...base,
    drafts: { ...model.drafts, [key]: detail.prompt },
    draftRevisions: { ...model.draftRevisions, [key]: (model.draftRevisions[key] ?? 0) + 1 },
    mentionByKey: { ...model.mentionByKey, [key]: detail.reference ? [detail.reference] : [] },
    snapshots: { ...model.snapshots, [key]: undefined },
    task: taskFromHandOff(detail),
  };
}

function workspaceEvent(model: WorkspaceModel, event: WorkspaceEvent): WorkspaceModel {
  switch (event.type) {
    case "draftSet":
      return {
        ...model,
        drafts: { ...model.drafts, [event.key]: event.value },
        draftRevisions: { ...model.draftRevisions, [event.key]: (model.draftRevisions[event.key] ?? 0) + 1 },
      };
    case "draftsUpdate": {
      const drafts = resolveAction(event.action, model.drafts);
      if (drafts === model.drafts) return model;
      const draftRevisions = { ...model.draftRevisions };
      for (const key of new Set([...Object.keys(model.drafts), ...Object.keys(drafts)])) {
        if ((drafts[key] ?? "") !== (model.drafts[key] ?? "")) draftRevisions[key] = (draftRevisions[key] ?? 0) + 1;
      }
      return { ...model, drafts, draftRevisions };
    }
    case "consumeDraft": {
      if ((model.draftRevisions[event.key] ?? 0) !== event.revision) return model;
      if ((model.drafts[event.key] ?? "") !== event.value) return model;
      return {
        ...model,
        drafts: { ...model.drafts, [event.key]: "" },
        draftRevisions: { ...model.draftRevisions, [event.key]: event.revision + 1 },
      };
    }
    case "mentionsSet":
      return { ...model, mentionByKey: { ...model.mentionByKey, [event.key]: event.list } };
    case "snapshotsUpdate":
      return { ...model, snapshots: resolveAction(event.action, model.snapshots) };
    case "contextUpdate":
      return { ...model, context: resolveAction(event.action, model.context) };
    case "modeUpdate":
      return { ...model, mode: resolveAction(event.action, model.mode) };
    case "focusTickUpdate":
      return { ...model, focusTick: resolveAction(event.action, model.focusTick) };
    case "taskUpdate":
      return { ...model, task: resolveAction(event.action, model.task) };
    case "blockedTagsUpdate":
      return { ...model, blockedTags: resolveAction(event.action, model.blockedTags) };
    case "unreadUpdate":
      return { ...model, unread: resolveAction(event.action, model.unread) };
    case "consumeHandOff":
      return applyHandOff(model, event.detail, event.key);
    case "mergeDrafts": {
      const moved = model.drafts[event.absorbedKey] ?? "";
      if (!moved) return model;
      const kept = model.drafts[event.survivorKey] ?? "";
      const next = !kept ? moved : kept === moved ? kept : kept + "\n" + moved;
      const draftRevisions = { ...model.draftRevisions };
      if (next !== kept) draftRevisions[event.survivorKey] = (draftRevisions[event.survivorKey] ?? 0) + 1;
      draftRevisions[event.absorbedKey] = (draftRevisions[event.absorbedKey] ?? 0) + 1;
      return { ...model, drafts: { ...model.drafts, [event.survivorKey]: next, [event.absorbedKey]: "" }, draftRevisions };
    }
    case "clearTask":
      return { ...model, task: null };
    default:
      return model;
  }
}

function buildInitialModel(novelId: string): WorkspaceModel {
  const draftsKey = `ai-panel:${novelId}:drafts`;
  const mentionsKey = `ai-panel:${novelId}:mentions`;
  return {
    drafts: readSession<Record<string, string>>(draftsKey) ?? {},
    draftRevisions: {},
    mentionByKey: readSession<Record<string, MentionRef[]>>(mentionsKey) ?? {},
    snapshots: {},
    context: createContextConfig(null),
    mode: "chat",
    focusTick: 0,
    task: null,
    blockedTags: [],
    unread: false,
  };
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
  const mentionsKey = React.useMemo(() => `ai-panel:${novelId}:mentions`, [novelId]);
  const draftsKey = React.useMemo(() => `ai-panel:${novelId}:drafts`, [novelId]);
  const [model, send] = React.useReducer(workspaceEvent, novelId, buildInitialModel);

  React.useEffect(() => {
    writeSession(mentionsKey, model.mentionByKey);
  }, [mentionsKey, model.mentionByKey]);

  React.useEffect(() => {
    writeSession(draftsKey, model.drafts);
  }, [draftsKey, model.drafts]);

  const settingsSeeded = React.useRef(false);
  React.useEffect(() => {
    if (!settings || settingsSeeded.current) return;
    settingsSeeded.current = true;
    const seeded = createContextConfig(settings);
    send({ type: "contextUpdate", action: () => seeded });
  }, [settings]);

  const updateBudget = React.useCallback(
    async (budget: number) => {
      send({ type: "contextUpdate", action: (previous) => withContextBudget(previous, budget) });
      try {
        const answer = await apiPatch<AppSettings>("/api/settings", {
          defaultContext: { contextBudget: budget },
        });
        setSettingsData(answer);
        const persisted = Number(answer?.defaultContext?.contextBudget) === budget;
        if (!persisted) {
          const headline = tr("预算已在本会话生效");
          const detail = tr("默认预算暂未写入设置，刷新后会恢复原值。");
          toast({ tone: "default", title: headline, description: detail });
        }
      } catch (cause) {
        if (cause instanceof ApiError && cause.status === 400) return;
        const status = cause instanceof ApiError ? cause.status : undefined;
        const notice = humanizeAiError(cause, { status });
        const headline = tr("默认预算保存失败");
        toast({ tone: "error", title: headline, description: notice.title });
      }
    },
    [setSettingsData, toast, tr],
  );

  const style = React.useMemo(
    () => readStyleFromInstruction(model.context.customInstruction),
    [model.context.customInstruction],
  );

  const changeStyle = React.useCallback(
    (preset: string | null) => {
      send({
        type: "contextUpdate",
        action: (previous) => ({
          ...previous,
          customInstruction: applyStyleToInstruction(previous.customInstruction, preset),
        }),
      });
      if (preset) {
        const styleName = tr(preset);
        const headline = tr("文风：{style}", { style: styleName });
        const detail = tr("会随之后每次对话请求一起发送给模型。");
        toast({ tone: "default", title: headline, description: detail });
        return;
      }
      const cleared = tr("已清除文风");
      const note = tr("之后的对话不再携带文风偏好。");
      toast({ tone: "default", title: cleared, description: note });
    },
    [toast, tr],
  );

  const autoSendRef = React.useRef<string | null>(null);

  const blockTag = React.useCallback((tagId: string) => {
    send({
      type: "blockedTagsUpdate",
      action: (previous) => (previous.includes(tagId) ? previous : [...previous, tagId]),
    });
  }, []);

  const releaseTags = React.useCallback(() => {
    send({ type: "blockedTagsUpdate", action: [] });
  }, []);

  const draft = model.drafts[activeKey] ?? "";
  const draftRevision = model.draftRevisions[activeKey] ?? 0;
  const draftToken = { key: activeKey, revision: draftRevision, value: draft };
  const mentions = model.mentionByKey[activeKey] ?? EMPTY_MENTIONS;

  const writeDraft = React.useCallback(
    (value: string) => send({ type: "draftSet", key: activeKey, value }),
    [activeKey],
  );
  const writeMentions = React.useCallback(
    (list: MentionRef[]) => send({ type: "mentionsSet", key: activeKey, list }),
    [activeKey],
  );
  const setDrafts = React.useCallback(
    (action: React.SetStateAction<Record<string, string>>) => send({ type: "draftsUpdate", action }),
    [],
  );
  const setSnapshots = React.useCallback(
    (action: React.SetStateAction<SnapshotMap>) => send({ type: "snapshotsUpdate", action }),
    [],
  );
  const setContextConfig = React.useCallback(
    (action: React.SetStateAction<ContextConfig>) => send({ type: "contextUpdate", action }),
    [],
  );
  const setMode = React.useCallback(
    (action: React.SetStateAction<PanelMode>) => send({ type: "modeUpdate", action }),
    [],
  );
  const setFocusTick = React.useCallback(
    (action: React.SetStateAction<number>) => send({ type: "focusTickUpdate", action }),
    [],
  );
  const setTask = React.useCallback(
    (action: React.SetStateAction<HandOffTaskState | null>) => send({ type: "taskUpdate", action }),
    [],
  );
  const setBlockedTags = React.useCallback(
    (action: React.SetStateAction<string[]>) => send({ type: "blockedTagsUpdate", action }),
    [],
  );
  const setUnread = React.useCallback(
    (action: React.SetStateAction<boolean>) => send({ type: "unreadUpdate", action }),
    [],
  );
  const mergeDrafts = React.useCallback(
    (survivorKey: string, absorbedKey: string) => send({ type: "mergeDrafts", survivorKey, absorbedKey }),
    [],
  );
  const consumeDraft = React.useCallback(
    (token: { key: string; revision: number; value: string }) => send({
      type: "consumeDraft",
      key: token.key,
      revision: token.revision,
      value: token.value,
    }),
    [],
  );

  const usePresetPrompt = React.useCallback(
    (prompt: string) => {
      send({ type: "draftsUpdate", action: (previous) => ({ ...previous, [activeKey]: prompt }) });
      send({ type: "modeUpdate", action: "chat" });
      send({ type: "focusTickUpdate", action: (tick) => tick + 1 });
    },
    [activeKey],
  );

  React.useEffect(() => {
    const consume = () => {
      const detail = takeHandOff();
      if (!detail) return;
      if (detail.autoSend) autoSendRef.current = detail.prompt;
      send({ type: "consumeHandOff", detail, key: activeKey });
    };
    consume();
    window.addEventListener(HAND_OFF_EVENT, consume);
    return () => window.removeEventListener(HAND_OFF_EVENT, consume);
  }, [activeKey]);

  // 切换会话时丢弃上一会话遗留的交接任务（patchOnly / 附带报告 / 待发指令），避免污染后续普通对话
  const previousKey = React.useRef(activeKey);
  React.useEffect(() => {
    if (previousKey.current === activeKey) return;
    previousKey.current = activeKey;
    autoSendRef.current = null;
    send({ type: "clearTask" });
  }, [activeKey]);

  React.useEffect(() => {
    const bumpFocus = () => send({ type: "focusTickUpdate", action: (tick) => tick + 1 });
    window.addEventListener("yanfield:editor-focus-ai", bumpFocus);
    return () => window.removeEventListener("yanfield:editor-focus-ai", bumpFocus);
  }, []);

  const viewportRef = React.useRef<HTMLDivElement | null>(null);
  const pinnedRef = React.useRef(true);
  const lastTopRef = React.useRef(0);

  const pinToBottom = React.useCallback(() => {
    const node = viewportRef.current;
    if (!node) return;
    node.scrollTop = node.scrollHeight;
    lastTopRef.current = node.scrollTop;
  }, []);

  const resumeFollow = React.useCallback(() => {
    pinnedRef.current = true;
    send({ type: "unreadUpdate", action: false });
    pinToBottom();
  }, [pinToBottom]);

  React.useEffect(() => {
    const node = viewportRef.current;
    if (messageCount === 0) {
      pinnedRef.current = true;
      send({ type: "unreadUpdate", action: false });
      if (node) node.scrollTop = 0;
      lastTopRef.current = 0;
      return;
    }
    resumeFollow();
  }, [activeKey, messageCount, resumeFollow]);

  React.useEffect(() => {
    const content = viewportRef.current?.firstElementChild;
    if (!content || messageCount === 0 || typeof ResizeObserver === "undefined") return;
    const watcher = new ResizeObserver(() => {
      if (pinnedRef.current) pinToBottom();
    });
    watcher.observe(content);
    return () => watcher.disconnect();
  }, [activeKey, messageCount, pinToBottom]);

  return {
    mentions,
    setMentions: writeMentions,
    contextConfig: model.context,
    setContextConfig,
    handleBudgetChange: updateBudget,
    style,
    handleStyleChange: changeStyle,
    draft,
    draftRevision,
    draftToken,
    setDraft: writeDraft,
    setDrafts,
    mergeDrafts,
    consumeDraft,
    referenceSnapshots: model.snapshots,
    setReferenceSnapshots: setSnapshots,
    mode: model.mode,
    setMode,
    focusSignal: model.focusTick,
    setFocusSignal: setFocusTick,
    task: model.task,
    setTask,
    excludedTagIds: model.blockedTags,
    setExcludedTagIds: setBlockedTags,
    excludeTag: blockTag,
    restoreExcludedTags: releaseTags,
    pendingAutoSendRef: autoSendRef,
    handlePickSkill: usePresetPrompt,
    scrollRef: viewportRef,
    followingRef: pinnedRef,
    lastScrollTop: lastTopRef,
    hasNewProgress: model.unread,
    setHasNewProgress: setUnread,
    scrollToLatest: pinToBottom,
    followLatest: resumeFollow,
  };
}
