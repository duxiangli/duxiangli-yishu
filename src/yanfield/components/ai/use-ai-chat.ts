"use client";

import { uid } from "@/lib/ui/cn";
import { readSession, writeSession } from "@/lib/ui/session-cache";
import { chatTitleFromMessage, isDefaultChatTitle } from "@/lib/chat-title";
import * as React from "react";
import { ApiError, apiDelete, apiGet, apiPost, streamAiChat } from "@/lib/client/api";
import type { ChatExtras, ChatTab, SendChatInput, UIMessage } from "./types";
import { composeChatMessage, isAbortError, modeToRequestMode, toRequestMentions, toUiMessage } from "./utils";
import { humanizeAiError } from "./errors";
import type { AgentId, AiAction, AiChatRequest, AiStreamEvent, AiUsage, ChatMessage, ChatSession } from "@/lib/types";

export const MAX_SESSION_TABS = 3;
const HISTORY_WINDOW = 120;
const PAGE_LIMIT = 80;

export interface UseAiChatOptions {
  defaultAgentId: AgentId;
  chapterId?: string | null;
  novelId: string;
  onSessionMerged?: (survivorKey: string, absorbedKey: string) => void;
}

export interface EndExchangeOptions {
  persist?: boolean;
}

type OpenFailReason = "max-tabs" | "load-failed" | "context-changed" | "cancelled";

export type OpenSessionResult = { ok: true } | { ok: false; reason: OpenFailReason };
export type SessionPrepareResult =
  | { ok: true; sessionId: string; tabKey: string }
  | { ok: false; reason: "unavailable" | "cancelled" | "context-changed" | "closed" };
export type TabPresence = "active" | "background" | "missing";

export interface UseAiChatResult {
  endExchange: (options?: EndExchangeOptions) => Promise<void>;
  patchExchange: (assistantId: string, patch: Partial<UIMessage>) => void;
  prepareSession: () => Promise<string | null>;
  prepareSessionForSend: () => Promise<SessionPrepareResult>;
  tabStatus: (key: string) => TabPresence;
  beginExchange: (userText: string, replaceId?: string, reference?: AiAction) => string;
  loadOlderMessages: (tabKey: string) => Promise<boolean>;
  openSession: (session: ChatSession) => Promise<OpenSessionResult>;
  setAgent: (agentId: AgentId) => void;
  closeSession: (sessionId: string) => void;
  closeTab: (key: string) => void;
  newTab: () => boolean;
  selectTab: (key: string) => void;
  removeMessage: (messageId: string) => Promise<void>;
  retry: (messageId: string, extras: ChatExtras) => Promise<void>;
  stop: () => void;
  send: (input: SendChatInput) => Promise<void>;
  modelLabel: string | null;
  streamingTabKey: string | null;
  streaming: boolean;
  activeTab: ChatTab;
  activeKey: string;
  tabs: ChatTab[];
}

interface ExchangeTicket {
  reference?: AiAction;
  userText: string;
  agentId: AgentId;
  tabKey: string;
  assistantId: string;
}

interface CreationToken {
  tabKey: string;
  novelId: string;
  startDeleteSeq: number;
  valid: boolean;
  reason: "cancelled" | "closed" | "context-changed";
}

interface DriveTask {
  controller: AbortController;
  tabKey: string;
  assistantId: string;
  createToken: CreationToken | null;
  relay: StreamAccumulator | null;
}

interface TurnRecord {
  error?: string;
  usage?: AiUsage | null;
  model?: string;
  provider?: string;
  status?: ChatMessage["status"];
  actions?: AiAction[];
  reasoning?: string;
  content: string;
}

interface ChatSnapshot {
  modelLabel: string | null;
  streamingTabKey: string | null;
  streaming: boolean;
  activeKey: string;
  tabs: ChatTab[];
  restoredMerges?: [string, string][];
}

type ChatAction =
  | { type: "replace"; snapshot: ChatSnapshot }
  | { type: "patch"; patch: Partial<ChatSnapshot> }
  | { type: "patch-tabs"; patch: (tabs: ChatTab[]) => ChatTab[]; extra?: Partial<ChatSnapshot> }
  | { type: "patch-tab"; key: string; patch: (tab: ChatTab) => ChatTab }
  | { type: "patch-message"; tabKey: string; messageId: string; patch: (message: UIMessage) => UIMessage }
  | { type: "append"; tabKey: string; rows: UIMessage[] };

/* ------------------------------ 快照与消息构造 ------------------------------ */

function makeTab(agentId: AgentId): ChatTab {
  const stamp = new Date().toISOString();
  const tab: ChatTab = {
    key: uid("tab"),
    createdAt: stamp,
    agentId,
    messages: [],
    title: "",
    sessionId: null,
  };
  return tab;
}

function makeMessage(role: UIMessage["role"], content = ""): UIMessage {
  const stamp = new Date().toISOString();
  const row: UIMessage = {
    id: uid("msg"),
    createdAt: stamp,
    role,
    content,
    status: "complete",
    actions: [],
    error: "",
    usage: null,
    model: "",
    provider: "",
  };
  return row;
}

function mergeCachedTabs(listed: ChatTab[], wantedActiveKey: string): { tabs: ChatTab[]; activeKey: string; merges: [string, string][] } {
  const groups: { sid: string; tabs: ChatTab[] }[] = [];
  const bySid = new Map<string, number>();
  const seenKeys = new Set<string>();
  for (const tab of listed) {
    if (seenKeys.has(tab.key)) continue;
    seenKeys.add(tab.key);
    const sid = typeof tab.sessionId === "string" ? tab.sessionId.trim() : "";
    if (!sid) {
      groups.push({ sid: "", tabs: [tab] });
      continue;
    }
    const existing = bySid.get(sid);
    if (existing === undefined) {
      bySid.set(sid, groups.length);
      groups.push({ sid, tabs: [tab] });
    } else {
      groups[existing].tabs.push(tab);
    }
  }
  const merges: [string, string][] = [];
  const merged = groups.map((group) => {
    const survivor = group.tabs.find((tab) => tab.key === wantedActiveKey) ?? group.tabs[0];
    if (group.tabs.length > 1) {
      for (const tab of group.tabs) {
        if (tab !== survivor) merges.push([survivor.key, tab.key]);
      }
    }
    const unique: UIMessage[] = [];
    const byId = new Map<string, number>();
    for (const tab of group.tabs) {
      for (const item of tab.messages) {
        const message = item.status === "streaming" ? { ...item, status: "complete" as const } : item;
        const at = byId.get(message.id);
        if (at === undefined) {
          byId.set(message.id, unique.length);
          unique.push(message);
        } else if (!unique[at].content && message.content) {
          unique[at] = { ...unique[at], ...message };
        }
      }
    }
    const timestamped = unique.every((message) => typeof message.createdAt === "string" && !Number.isNaN(Date.parse(message.createdAt)));
    if (timestamped) unique.sort((left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt));
    const earliest = (tab: ChatTab) => {
      const stamps = tab.messages.map((message) => Date.parse(message.createdAt)).filter((value) => !Number.isNaN(value));
      return stamps.length > 0 ? Math.min(...stamps) : Number.POSITIVE_INFINITY;
    };
    const cursors = group.tabs.filter((tab) => typeof tab.olderMessagesCursor === "string" && tab.olderMessagesCursor.length > 0);
    const flagged = cursors.filter((tab) => tab.hasOlderMessages);
    const cursorSource = (flagged.length > 0 ? flagged : cursors).slice().sort((left, right) => earliest(left) - earliest(right))[0];
    const mergedTab: ChatTab = {
      ...survivor,
      sessionId: group.sid || null,
      title: survivor.title || group.tabs.find((tab) => tab.title)?.title || "",
      messages: unique,
    };
    if (cursorSource) mergedTab.olderMessagesCursor = cursorSource.olderMessagesCursor;
    if (group.tabs.some((tab) => tab.hasOlderMessages === true)) mergedTab.hasOlderMessages = true;
    return mergedTab;
  });
  const activeIndex = merged.findIndex((tab) => tab.key === wantedActiveKey);
  let tabs = merged;
  if (tabs.length > MAX_SESSION_TABS) {
    const chosen = new Set<number>();
    if (activeIndex >= 0) chosen.add(activeIndex);
    for (let index = 0; index < tabs.length && chosen.size < MAX_SESSION_TABS; index += 1) chosen.add(index);
    tabs = tabs.filter((_, index) => chosen.has(index));
  }
  const activeKey = activeIndex >= 0 && tabs.some((tab) => tab.key === merged[activeIndex].key)
    ? merged[activeIndex].key
    : tabs[0]?.key ?? "";
  return { tabs, activeKey, merges };
}

function initSnapshot(input: { cacheKey: string; defaultAgentId: AgentId }): ChatSnapshot {
  const cached = readSession<{ tabs: ChatTab[]; activeKey: string }>(input.cacheKey);
  const listed = Array.isArray(cached?.tabs)
    ? cached.tabs.filter((tab) => Boolean(tab) && typeof tab.key === "string" && Array.isArray(tab.messages))
    : [];
  if (listed.length === 0) {
    const single = makeTab(input.defaultAgentId);
    return { tabs: [single], activeKey: single.key, streaming: false, streamingTabKey: null, modelLabel: null };
  }
  const restored = mergeCachedTabs(listed, typeof cached?.activeKey === "string" ? cached.activeKey : "");
  if (restored.tabs.length === 0) {
    const single = makeTab(input.defaultAgentId);
    return { tabs: [single], activeKey: single.key, streaming: false, streamingTabKey: null, modelLabel: null };
  }
  return { tabs: restored.tabs, activeKey: restored.activeKey, streaming: false, streamingTabKey: null, modelLabel: null, restoredMerges: restored.merges };
}

function frontOf(snapshot: { tabs: ChatTab[]; activeKey: string }): ChatTab {
  return snapshot.tabs.find((tab) => tab.key === snapshot.activeKey) ?? snapshot.tabs[0];
}

function rewriteTab(tabs: ChatTab[], key: string, patch: (tab: ChatTab) => ChatTab): ChatTab[] {
  return tabs.map((tab) => (tab.key === key ? patch(tab) : tab));
}

function rewriteMessage(tabs: ChatTab[], tabKey: string, messageId: string, patch: (message: UIMessage) => UIMessage): ChatTab[] {
  return rewriteTab(tabs, tabKey, (tab) => ({
    ...tab,
    messages: tab.messages.map((item) => (item.id === messageId ? patch(item) : item)),
  }));
}

function appendToTab(tab: ChatTab, rows: UIMessage[]): ChatTab {
  const speaker = rows.find((item) => item.role === "user");
  const title = isDefaultChatTitle(tab.title) && speaker ? chatTitleFromMessage(speaker.content) : tab.title;
  const combined = [...tab.messages, ...rows];
  if (combined.length <= HISTORY_WINDOW) return { ...tab, title, messages: combined };
  const kept = combined.slice(-HISTORY_WINDOW);
  return {
    ...tab,
    title,
    messages: kept,
    olderMessagesCursor: kept[0]?.id ?? tab.olderMessagesCursor,
    hasOlderMessages: true,
  };
}

function nextActiveKeyAfterDeletion(allTabs: ChatTab[], kept: ChatTab[], removedKey: string): string | null {
  const removedAt = allTabs.findIndex((entry) => entry.key === removedKey);
  if (removedAt < 0) return null;
  const chosen = kept[Math.min(removedAt, kept.length - 1)] ?? kept[kept.length - 1];
  return chosen ? chosen.key : null;
}

function chatReducer(state: ChatSnapshot, action: ChatAction): ChatSnapshot {
  switch (action.type) {
    case "replace":
      return action.snapshot;
    case "patch":
      return { ...state, ...action.patch };
    case "patch-tabs":
      return { ...state, tabs: action.patch(state.tabs), ...(action.extra ?? {}) };
    case "patch-tab":
      return { ...state, tabs: rewriteTab(state.tabs, action.key, action.patch) };
    case "patch-message":
      return { ...state, tabs: rewriteMessage(state.tabs, action.tabKey, action.messageId, action.patch) };
    case "append":
      return { ...state, tabs: rewriteTab(state.tabs, action.tabKey, (tab) => appendToTab(tab, action.rows)) };
    default:
      return state;
  }
}

function decodePage(payload: unknown): { items: UIMessage[]; hasMore: boolean; beforeId: string | null } {
  const envelope = payload && typeof payload === "object"
    ? (payload as { items?: unknown; hasMore?: unknown; beforeId?: unknown })
    : null;
  const rows = Array.isArray(payload) ? payload : Array.isArray(envelope?.items) ? envelope.items : [];
  const items = rows
    .filter((row): row is ChatMessage => Boolean(row) && typeof row === "object" && "role" in (row as object))
    .map(toUiMessage);
  return {
    items,
    hasMore: envelope?.hasMore === true,
    beforeId: typeof envelope?.beforeId === "string" ? envelope.beforeId : null,
  };
}

function messagesEndpoint(sessionId: string, novelId: string, cursor?: string): string {
  const base = `/api/chat/sessions/${encodeURIComponent(sessionId)}/messages?limit=${PAGE_LIMIT}&novelId=${encodeURIComponent(novelId)}`;
  return cursor ? `${base}&before=${encodeURIComponent(cursor)}` : base;
}

function yieldToHostTick(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

/* ------------------------------ 流式交接助手 ------------------------------ */

class StreamAccumulator {
  text = "";
  reasoning = "";
  provider = "";
  model = "";
  usage: AiUsage | null = null;
  actions: AiAction[] = [];
  failed = false;
  private frame = 0;

  constructor(
    private readonly alive: () => boolean,
    private readonly commit: (extra?: Partial<UIMessage>) => void,
  ) {}

  private emit(extra?: Partial<UIMessage>) {
    if (!this.alive()) return;
    this.commit(extra);
  }

  schedule() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.emit();
    });
  }

  flush(extra?: Partial<UIMessage>) {
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.emit(extra);
  }

  cancel() {
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
  }
}

/* ------------------------------ Hook ------------------------------ */

export function useAiChat(options: UseAiChatOptions): UseAiChatResult {
  const { novelId, chapterId, defaultAgentId, onSessionMerged } = options;
  const cacheKey = `ai:${novelId}:${defaultAgentId}`;
  const [snapshot, dispatch] = React.useReducer(chatReducer, { cacheKey, defaultAgentId }, initSnapshot);

  const stateRef = React.useRef(snapshot);
  const commit = React.useCallback((action: ChatAction) => {
    stateRef.current = chatReducer(stateRef.current, action);
    dispatch(action);
  }, []);

  const abortRef = React.useRef<AbortController | null>(null);
  const busyRef = React.useRef(false);
  const mountedRef = React.useRef(false);
  const serverOkRef = React.useRef<boolean | null>(null);
  const activeTicket = React.useRef<ExchangeTicket | null>(null);
  const ticketDraft = React.useRef<Map<string, Partial<UIMessage>>>(new Map());
  const novelIdRef = React.useRef(novelId);
  const priorNovel = React.useRef(novelId);
  const userSeqRef = React.useRef(0);
  const focusGuardRef = React.useRef(0);
  const pendingOpensRef = React.useRef<Map<number, { sessionId: string; valid: boolean }>>(new Map());
  const pendingCreatesRef = React.useRef<CreationToken[]>([]);
  const deleteSeqRef = React.useRef(0);
  const deletedSessionsRef = React.useRef<Map<string, number>>(new Map());
  const activeDriveRef = React.useRef<DriveTask | null>(null);
  const onSessionMergedRef = React.useRef(onSessionMerged);
  onSessionMergedRef.current = onSessionMerged;
  novelIdRef.current = novelId;

  const { tabs, activeKey, streaming, streamingTabKey, modelLabel, restoredMerges } = snapshot;
  const activeTab = frontOf(snapshot);

  React.useEffect(() => {
    writeSession(cacheKey, { tabs, activeKey });
  }, [cacheKey, tabs, activeKey]);

  React.useEffect(() => {
    if (!restoredMerges || restoredMerges.length === 0) return;
    for (const [survivorKey, absorbedKey] of restoredMerges) {
      onSessionMergedRef.current?.(survivorKey, absorbedKey);
    }
  }, [restoredMerges]);

  React.useEffect(() => {
    if (priorNovel.current === novelId) return;
    priorNovel.current = novelId;
    for (const token of pendingCreatesRef.current) {
      token.valid = false;
      token.reason = "context-changed";
    }
    pendingCreatesRef.current = [];
    deleteSeqRef.current = 0;
    deletedSessionsRef.current.clear();
    activeDriveRef.current = null;
    abortRef.current?.abort();
    abortRef.current = null;
    busyRef.current = false;
    serverOkRef.current = null;
    activeTicket.current = null;
    ticketDraft.current.clear();
    const fresh = makeTab(defaultAgentId);
    commit({ type: "replace", snapshot: { tabs: [fresh], activeKey: fresh.key, streaming: false, streamingTabKey: null, modelLabel: null } });
  }, [novelId, defaultAgentId]);

  React.useEffect(() => {
    mountedRef.current = true;
    const teardown = () => {
      mountedRef.current = false;
      for (const token of pendingCreatesRef.current) {
        token.valid = false;
        token.reason = "closed";
      }
      pendingCreatesRef.current = [];
      activeDriveRef.current = null;
      abortRef.current?.abort();
      abortRef.current = null;
      busyRef.current = false;
      activeTicket.current = null;
      ticketDraft.current.clear();
    };
    return teardown;
  }, []);

  const writeMessageRow = React.useCallback((tabKey: string, messageId: string, update: (message: UIMessage) => UIMessage) => {
    commit({ type: "patch-message", tabKey, messageId, patch: update });
  }, []);

  const appendRows = React.useCallback((tabKey: string, rows: UIMessage[]) => {
    commit({ type: "append", tabKey, rows });
  }, []);

  const findOwnerTab = React.useCallback(
    (messageId: string): ChatTab | null =>
      stateRef.current.tabs.find((tab) => tab.messages.some((item) => item.id === messageId)) ?? null,
    [],
  );

  const invalidatePendingOpens = React.useCallback((sessionId: string) => {
    for (const token of pendingOpensRef.current.values()) {
      if (token.sessionId === sessionId) token.valid = false;
    }
  }, []);

  const invalidateCreatesForTab = React.useCallback((key: string, reason: CreationToken["reason"]) => {
    for (const token of pendingCreatesRef.current) {
      if (token.tabKey === key) {
        token.valid = false;
        token.reason = reason;
      }
    }
  }, []);

  const claimSessionId = React.useCallback(
    (tabKey: string, sessionId: string, wantedNovel: string): SessionPrepareResult => {
      if (!mountedRef.current || novelIdRef.current !== wantedNovel) return { ok: false, reason: "context-changed" };
      const now = stateRef.current;
      const target = now.tabs.find((tab) => tab.key === tabKey);
      if (!target) return { ok: false, reason: "closed" };
      if (target.sessionId === sessionId) return { ok: true, sessionId, tabKey };
      if (target.sessionId) return { ok: true, sessionId: target.sessionId, tabKey };
      const bound = now.tabs.find((tab) => tab.sessionId === sessionId && tab.key !== tabKey);
      if (!bound) {
        commit({ type: "patch-tab", key: tabKey, patch: (tab) => ({ ...tab, sessionId }) });
        return { ok: true, sessionId, tabKey };
      }
      const targetBusy = now.streamingTabKey === tabKey || activeTicket.current?.tabKey === tabKey;
      if (target.messages.length === 0 && !targetBusy) {
        commit({
          type: "patch-tabs",
          patch: (list) => list.filter((tab) => tab.key !== tabKey),
          ...(now.activeKey === tabKey ? { extra: { activeKey: bound.key } } : {}),
        });
        onSessionMergedRef.current?.(bound.key, tabKey);
        return { ok: true, sessionId, tabKey: bound.key };
      }
      const boundBusy = now.streamingTabKey === bound.key || activeTicket.current?.tabKey === bound.key;
      if (boundBusy && !targetBusy) {
        const boundKnown = new Set(bound.messages.map((message) => message.id));
        const carriedForBound = target.messages.filter((message) => !boundKnown.has(message.id));
        const mergedBound: ChatTab = {
          ...bound,
          sessionId,
          messages: [...carriedForBound, ...bound.messages],
          title: bound.title || target.title,
          hasOlderMessages: target.hasOlderMessages ?? bound.hasOlderMessages,
          olderMessagesCursor: target.olderMessagesCursor ?? bound.olderMessagesCursor,
        };
        const boundExtra: Partial<ChatSnapshot> = {};
        if (now.activeKey === target.key) boundExtra.activeKey = bound.key;
        commit({
          type: "patch-tabs",
          patch: (list) => list.map((tab) => (tab.key === bound.key ? mergedBound : tab)).filter((tab) => tab.key !== tabKey),
          ...(Object.keys(boundExtra).length > 0 ? { extra: boundExtra } : {}),
        });
        onSessionMergedRef.current?.(bound.key, tabKey);
        return { ok: true, sessionId, tabKey: bound.key };
      }
      const known = new Set(target.messages.map((message) => message.id));
      const carried = bound.messages.filter((message) => !known.has(message.id));
      const merged: ChatTab = {
        ...target,
        sessionId,
        messages: [...carried, ...target.messages],
        title: target.title || bound.title,
        hasOlderMessages: target.hasOlderMessages ?? bound.hasOlderMessages,
        olderMessagesCursor: target.olderMessagesCursor ?? bound.olderMessagesCursor,
      };
      const extra: Partial<ChatSnapshot> = {};
      if (now.activeKey === bound.key) extra.activeKey = tabKey;
      if (now.streamingTabKey === bound.key) extra.streamingTabKey = tabKey;
      if (activeTicket.current?.tabKey === bound.key) activeTicket.current = { ...activeTicket.current, tabKey };
      commit({
        type: "patch-tabs",
        patch: (list) => list.map((tab) => (tab.key === tabKey ? merged : tab)).filter((tab) => tab.key !== bound.key),
        ...(Object.keys(extra).length > 0 ? { extra } : {}),
      });
      onSessionMergedRef.current?.(tabKey, bound.key);
      return { ok: true, sessionId, tabKey };
    },
    [commit],
  );

  const openServerSession = React.useCallback(
    async (
      tabKey: string,
      agentId: AgentId,
      existingId: string | null,
      onToken?: (token: CreationToken) => void,
    ): Promise<SessionPrepareResult> => {
      if (!mountedRef.current) return { ok: false, reason: "closed" };
      if (!stateRef.current.tabs.some((tab) => tab.key === tabKey)) return { ok: false, reason: "closed" };
      const wantedNovel = novelIdRef.current;
      if (existingId) return { ok: true, sessionId: existingId, tabKey };
      if (serverOkRef.current === false) return { ok: false, reason: "unavailable" };
      const token: CreationToken = { tabKey, novelId: wantedNovel, startDeleteSeq: deleteSeqRef.current, valid: true, reason: "cancelled" };
      pendingCreatesRef.current.push(token);
      onToken?.(token);
      try {
        const created = await apiPost<ChatSession>("/api/chat/sessions", {
          agentId,
          chapterId: chapterId ?? null,
          novelId: wantedNovel,
        });
        await yieldToHostTick();
        pendingCreatesRef.current = pendingCreatesRef.current.filter((item) => item !== token);
        if (!token.valid) return { ok: false, reason: token.reason };
        if (!mountedRef.current || novelIdRef.current !== wantedNovel) return { ok: false, reason: "context-changed" };
        if (!created?.id) return { ok: false, reason: "unavailable" };
        serverOkRef.current = true;
        const deletedAt = deletedSessionsRef.current.get(created.id);
        if (deletedAt !== undefined && deletedAt > token.startDeleteSeq) return { ok: false, reason: "cancelled" };
        return claimSessionId(tabKey, created.id, wantedNovel);
      } catch {
        pendingCreatesRef.current = pendingCreatesRef.current.filter((item) => item !== token);
        if (!token.valid) return { ok: false, reason: token.reason };
        if (!mountedRef.current || novelIdRef.current !== wantedNovel) return { ok: false, reason: "context-changed" };
        if (novelIdRef.current === wantedNovel) serverOkRef.current = false;
        return { ok: false, reason: "unavailable" };
      }
    },
    [chapterId, claimSessionId],
  );

  const saveTurnRows = React.useCallback(
    async (sessionId: string, userText: string, reply: TurnRecord, reference?: AiAction): Promise<boolean> => {
      if (serverOkRef.current === false) return false;
      const endpoint = `/api/chat/sessions/${encodeURIComponent(sessionId)}/messages`;
      const userRow = { actions: reference ? [reference] : [], content: userText, novelId: novelIdRef.current, role: "user" };
      const replyRow = {
        actions: reply.actions ?? [],
        content: reply.content,
        error: reply.error ?? "",
        model: reply.model ?? "",
        novelId: novelIdRef.current,
        provider: reply.provider ?? "",
        reasoning: reply.reasoning ?? "",
        role: "assistant",
        status: reply.status ?? "complete",
        usage: reply.usage ?? null,
      };
      try {
        await Promise.all([apiPost(endpoint, userRow), apiPost(endpoint, replyRow)]);
        serverOkRef.current = true;
        return true;
      } catch {
        serverOkRef.current = false;
        return false;
      }
    },
    [novelId],
  );

  const driveTurn = React.useCallback(
    async (args: { tabKey: string; agentId: AgentId; sessionId: string | null; message: string; extras: ChatExtras }) => {
      const { tabKey, agentId, message, extras } = args;
      const reply = makeMessage("assistant");
      reply.status = "streaming";
      appendRows(tabKey, [reply]);

      busyRef.current = true;
      commit({ type: "patch", patch: { streaming: true, streamingTabKey: tabKey } });
      const controller = new AbortController();
      abortRef.current = controller;
      const task: DriveTask = { controller, tabKey, assistantId: reply.id, createToken: null, relay: null };
      activeDriveRef.current = task;

      let relay: StreamAccumulator;
      relay = new StreamAccumulator(
        () => mountedRef.current && abortRef.current === controller,
        (extra) => {
          writeMessageRow(tabKey, reply.id, (item) => ({
            ...item,
            content: relay.text,
            reasoning: relay.reasoning || undefined,
            actions: [...relay.actions],
            provider: item.provider || relay.provider,
            model: item.model || relay.model,
            usage: relay.usage,
            ...extra,
          }));
        },
      );
      task.relay = relay;

      const onStreamEvent = (event: AiStreamEvent) => {
        if (!mountedRef.current || controller.signal.aborted || abortRef.current !== controller) return;
        switch (event.type) {
          case "meta":
            relay.provider = event.provider;
            relay.model = event.model;
            commit({ type: "patch", patch: { modelLabel: `${event.provider} / ${event.model}` } });
            relay.flush();
            return;
          case "delta":
            relay.text += event.text;
            relay.schedule();
            return;
          case "reasoning":
            relay.reasoning += event.text;
            relay.schedule();
            return;
          case "action":
            relay.actions.push(event.action);
            relay.flush();
            return;
          case "done":
            relay.usage = event.usage ?? null;
            relay.flush();
            return;
          case "error": {
            relay.failed = true;
            const info = humanizeAiError(event.message, { code: event.code });
            relay.flush({ status: "error", error: event.message, errorTitle: info.title, errorHint: info.hint, errorAction: info.action });
          }
        }
      };

      try {
        const outcome = await openServerSession(tabKey, agentId, args.sessionId, (token) => {
          task.createToken = token;
        });
        if (abortRef.current !== controller) return;
        if (!outcome.ok) {
          if (outcome.reason !== "unavailable") {
            busyRef.current = false;
            abortRef.current = null;
            if (activeDriveRef.current === task) activeDriveRef.current = null;
            if (mountedRef.current) {
              writeMessageRow(tabKey, reply.id, (item) => (item.status === "streaming" ? { ...item, status: "aborted" } : item));
              commit({ type: "patch", patch: { streaming: false, streamingTabKey: null } });
            }
            return;
          }
        }
        if (controller.signal.aborted || !stateRef.current.tabs.some((tab) => tab.key === tabKey)) return;
        const sessionId = outcome.ok ? outcome.sessionId : null;
        const pickedSelection = extras.selection?.trim() ? extras.selection : undefined;
        const request: AiChatRequest = {
          mentions: extras.mentions.length > 0 ? toRequestMentions(extras.mentions) : undefined,
          presetId: extras.presetId ?? null,
          selection: pickedSelection,
          context: extras.context,
          mode: modeToRequestMode(extras.mode),
          message,
          agentId,
          sessionId: sessionId ?? null,
          chapterId: chapterId ?? null,
          novelId,
        };
        await streamAiChat(request, { signal: controller.signal, onEvent: onStreamEvent });
        if (!relay.failed) relay.flush({ status: controller.signal.aborted ? "aborted" : "complete" });
      } catch (error) {
        if (isAbortError(error)) {
          relay.flush({ status: "aborted" });
        } else {
          const info = humanizeAiError(error, { status: error instanceof ApiError ? error.status : undefined });
          const reason = error instanceof Error ? error.message : String(error);
          relay.flush({ status: "error", error: reason, errorTitle: info.title, errorHint: info.hint, errorAction: info.action });
        }
      } finally {
        relay.cancel();
        if (abortRef.current === controller) {
          busyRef.current = false;
          abortRef.current = null;
          if (activeDriveRef.current === task) activeDriveRef.current = null;
          if (mountedRef.current) commit({ type: "patch", patch: { streaming: false, streamingTabKey: null } });
        }
      }
    },
    [novelId, chapterId, writeMessageRow, appendRows, openServerSession],
  );

  const beginExchange = React.useCallback(
    (userText: string, replaceId?: string, reference?: AiAction): string => {
      const current = stateRef.current;
      const tab = frontOf(current);
      const tabKey = tab?.key ?? current.activeKey;
      const reply = makeMessage("assistant");
      reply.status = "streaming";
      if (replaceId) {
        reply.id = replaceId;
        const pinnedId = replaceId;
        commit({
          type: "patch-tab",
          key: tabKey,
          patch: (item) => ({
            ...item,
            messages: item.messages.map((msg) => (msg.id === pinnedId ? reply : msg)),
          }),
        });
      } else {
        const promptRow = makeMessage("user", userText);
        promptRow.actions = reference ? [reference] : [];
        appendRows(tabKey, [promptRow, reply]);
      }
      activeTicket.current = { assistantId: reply.id, tabKey, agentId: tab?.agentId ?? defaultAgentId, userText, reference };
      ticketDraft.current.clear();
      busyRef.current = true;
      commit({ type: "patch", patch: { streaming: true, streamingTabKey: tabKey } });
      return reply.id;
    },
    [defaultAgentId, appendRows],
  );

  const patchExchange = React.useCallback(
    (assistantId: string, update: Partial<UIMessage>) => {
      const ticket = activeTicket.current;
      const owner = findOwnerTab(assistantId);
      const tabKey = owner?.key ?? (ticket?.assistantId === assistantId ? ticket.tabKey : null);
      if (!tabKey) return;
      if (ticket?.assistantId === assistantId) {
        const previousPatch = ticketDraft.current.get(assistantId) ?? {};
        ticketDraft.current.set(assistantId, { ...previousPatch, ...update });
      }
      writeMessageRow(tabKey, assistantId, (item) => ({ ...item, ...update }));
    },
    [findOwnerTab, writeMessageRow],
  );

  const closeExchange = React.useCallback(
    async (endOptions?: EndExchangeOptions): Promise<void> => {
      const ticket = activeTicket.current;
      if (!ticket) return;
      const tail = { ...(ticketDraft.current.get(ticket.assistantId) ?? {}) };
      activeTicket.current = null;
      ticketDraft.current.clear();
      busyRef.current = false;
      abortRef.current = null;
      commit({ type: "patch", patch: { streaming: false, streamingTabKey: null } });
      const owner = findOwnerTab(ticket.assistantId);
      if (owner) {
        writeMessageRow(owner.key, ticket.assistantId, (item) =>
          item.status === "streaming" ? { ...item, status: "complete" } : item,
        );
      }
      if (endOptions?.persist !== true || !tail) return;
      const content = tail.content ?? "";
      if (!content.trim()) return;
      const tab = stateRef.current.tabs.find((item) => item.key === ticket.tabKey);
      if (!tab) return;
      const terminal = tail.status === "error" || tail.status === "aborted" ? tail.status : "complete";
      let sessionId = tab.sessionId;
      if (!sessionId) {
        const outcome = await openServerSession(tab.key, ticket.agentId, null);
        if (outcome.ok) sessionId = outcome.sessionId;
      }
      if (!sessionId) return;
      await saveTurnRows(sessionId, ticket.userText, {
        content,
        reasoning: tail.reasoning,
        actions: tail.actions,
        status: terminal,
        provider: tail.provider,
        model: tail.model,
        usage: tail.usage ?? null,
        error: tail.error ?? "",
      }, ticket.reference);
    },
    [findOwnerTab, writeMessageRow, openServerSession, saveTurnRows],
  );

  const send = React.useCallback(
    async (input: SendChatInput) => {
      const text = input.text.trim();
      if (!text || busyRef.current) return;
      const current = frontOf(stateRef.current);
      if (!current) return;
      appendRows(current.key, [makeMessage("user", text)]);
      const extras: ChatExtras = {
        presetId: input.presetId,
        selection: input.selection,
        context: input.context,
        mode: input.mode,
        mentions: input.mentions,
      };
      await driveTurn({
        tabKey: current.key,
        agentId: current.agentId,
        sessionId: current.sessionId,
        message: composeChatMessage(text, input.mode),
        extras,
      });
    },
    [appendRows, driveTurn],
  );

  const retry = React.useCallback(
    async (messageId: string, extras: ChatExtras) => {
      if (busyRef.current) return;
      const current = frontOf(stateRef.current);
      if (!current) return;
      const at = current.messages.findIndex((item) => item.id === messageId);
      if (at < 0) return;
      const previousPrompt = current.messages.slice(0, at).reverse().find((item) => item.role === "user");
      const ask = previousPrompt?.content ?? "";
      if (!ask) return;
      commit({
        type: "patch-tabs",
        patch: (list) => list.map((tab) => (tab.key === current.key ? { ...tab, messages: tab.messages.slice(0, at) } : tab)),
      });
      await driveTurn({
        tabKey: current.key,
        agentId: current.agentId,
        sessionId: current.sessionId,
        message: composeChatMessage(ask, extras.mode),
        extras,
      });
    },
    [driveTurn],
  );

  const stop = React.useCallback(() => {
    const controller = abortRef.current;
    if (!controller) return;
    const task = activeDriveRef.current;
    if (!task || task.controller !== controller) {
      controller.abort();
      return;
    }
    if (task.createToken) {
      task.createToken.valid = false;
      task.createToken.reason = "cancelled";
    }
    if (mountedRef.current && abortRef.current === controller) {
      task.relay?.flush({ status: "aborted" });
    } else {
      task.relay?.cancel();
    }
    controller.abort();
    abortRef.current = null;
    busyRef.current = false;
    if (activeDriveRef.current === task) activeDriveRef.current = null;
    if (mountedRef.current) commit({ type: "patch", patch: { streaming: false, streamingTabKey: null } });
  }, []);

  const removeMessage = React.useCallback(async (targetId: string) => {
    const now = stateRef.current;
    const owner = now.tabs.find((entry) => entry.key === now.activeKey);
    if (!owner || !owner.messages.some((row) => row.id === targetId)) return;
    const sid = owner.sessionId;
    if (sid) {
      const query = encodeURIComponent(novelIdRef.current);
      const endpoint = `/api/chat/sessions/${encodeURIComponent(sid)}/messages/${encodeURIComponent(targetId)}?novelId=${query}`;
      await apiDelete(endpoint);
    }
    commit({
      type: "patch-tab",
      key: owner.key,
      patch: (entry) => ({ ...entry, messages: entry.messages.filter((row) => row.id !== targetId) }),
    });
  }, []);

  const selectTab = React.useCallback((key: string) => {
    if (!stateRef.current.tabs.some((tab) => tab.key === key)) return;
    focusGuardRef.current = ++userSeqRef.current;
    commit({ type: "patch", patch: { activeKey: key } });
  }, [commit]);

  const addTab = React.useCallback((): boolean => {
    const current = stateRef.current;
    if (current.tabs.length >= MAX_SESSION_TABS) return false;
    const anchor = frontOf(current);
    const spawned = makeTab(anchor?.agentId ?? defaultAgentId);
    focusGuardRef.current = ++userSeqRef.current;
    commit({
      type: "patch-tabs",
      patch: (list) => [...list, spawned],
      extra: { activeKey: spawned.key },
    });
    return true;
  }, [defaultAgentId]);

  const closeTab = React.useCallback(
    (key: string) => {
      const now = stateRef.current;
      const target = now.tabs.find((entry) => entry.key === key);
      if (!target) return;
      focusGuardRef.current = ++userSeqRef.current;
      if (target.sessionId) invalidatePendingOpens(target.sessionId);
      invalidateCreatesForTab(key, "closed");
      if (activeDriveRef.current?.tabKey === key) activeDriveRef.current = null;
      const ticket = activeTicket.current;
      const streamingHere = now.streamingTabKey === key || ticket?.tabKey === key;
      if (streamingHere) {
        abortRef.current?.abort();
        abortRef.current = null;
        busyRef.current = false;
        if (ticket?.tabKey === key) activeTicket.current = null;
        ticketDraft.current.clear();
      }
      const streamPatch: Partial<ChatSnapshot> = streamingHere ? { streaming: false, streamingTabKey: null } : {};
      const kept = now.tabs.filter((entry) => entry.key !== key);
      if (kept.length === 0) {
        const fresh = makeTab(defaultAgentId);
        commit({ type: "patch", patch: { tabs: [fresh], activeKey: fresh.key, ...streamPatch } });
        return;
      }
      const nextKey = now.activeKey === key ? nextActiveKeyAfterDeletion(now.tabs, kept, key) : null;
      commit({ type: "patch", patch: nextKey ? { tabs: kept, activeKey: nextKey, ...streamPatch } : { tabs: kept, ...streamPatch } });
    },
    [defaultAgentId, invalidatePendingOpens, invalidateCreatesForTab],
  );

  const closeSession = React.useCallback(
    (sessionId: string) => {
      focusGuardRef.current = ++userSeqRef.current;
      if (sessionId) {
        deleteSeqRef.current += 1;
        deletedSessionsRef.current.set(sessionId, deleteSeqRef.current);
      }
      invalidatePendingOpens(sessionId);
      const now = stateRef.current;
      const dropped = now.tabs.filter((entry) => entry.sessionId === sessionId);
      for (const entry of dropped) invalidateCreatesForTab(entry.key, "closed");
      if (dropped.length === 0) return;
      const droppedKeys = new Set(dropped.map((entry) => entry.key));
      if (activeDriveRef.current && droppedKeys.has(activeDriveRef.current.tabKey)) activeDriveRef.current = null;
      const ticket = activeTicket.current;
      const streamingHere =
        Boolean(now.streamingTabKey && droppedKeys.has(now.streamingTabKey))
        || Boolean(ticket && droppedKeys.has(ticket.tabKey));
      if (streamingHere) {
        abortRef.current?.abort();
        abortRef.current = null;
        busyRef.current = false;
        if (ticket && droppedKeys.has(ticket.tabKey)) activeTicket.current = null;
        ticketDraft.current.clear();
      }
      const streamPatch: Partial<ChatSnapshot> = streamingHere ? { streaming: false, streamingTabKey: null } : {};
      const kept = now.tabs.filter((entry) => entry.sessionId !== sessionId);
      if (kept.length === 0) {
        const fresh = makeTab(defaultAgentId);
        commit({ type: "patch", patch: { tabs: [fresh], activeKey: fresh.key, ...streamPatch } });
        return;
      }
      const removedActive = dropped.some((entry) => entry.key === now.activeKey);
      if (removedActive) {
        const at = now.tabs.findIndex((entry) => entry.key === now.activeKey);
        const nextKey = kept[Math.min(at, kept.length - 1)]?.key ?? kept[0].key;
        commit({ type: "patch", patch: { tabs: kept, activeKey: nextKey, ...streamPatch } });
        return;
      }
      commit({ type: "patch", patch: { tabs: kept, ...streamPatch } });
    },
    [defaultAgentId, invalidatePendingOpens, invalidateCreatesForTab],
  );

  const setAgent = React.useCallback((agentId: AgentId) => {
    const key = stateRef.current.activeKey;
    commit({ type: "patch-tab", key, patch: (tab) => ({ ...tab, agentId }) });
  }, []);

  const openSession = React.useCallback(
    async (session: ChatSession): Promise<OpenSessionResult> => {
      const opSeq = ++userSeqRef.current;
      const wantedNovel = novelIdRef.current;
      if (session.novelId !== wantedNovel) return { ok: false, reason: "context-changed" };
      const current = stateRef.current;
      const hit = current.tabs.find((tab) => tab.sessionId === session.id);
      if (hit) {
        focusGuardRef.current = opSeq;
        commit({ type: "patch", patch: { activeKey: hit.key } });
        return { ok: true };
      }
      if (current.tabs.length >= MAX_SESSION_TABS) return { ok: false, reason: "max-tabs" };

      const token = { sessionId: session.id, valid: true };
      pendingOpensRef.current.set(opSeq, token);
      let page: ReturnType<typeof decodePage>;
      try {
        page = decodePage(await apiGet<unknown>(messagesEndpoint(session.id, wantedNovel)));
      } catch {
        pendingOpensRef.current.delete(opSeq);
        await yieldToHostTick();
        if (!token.valid) return { ok: false, reason: "cancelled" };
        if (!mountedRef.current || novelIdRef.current !== wantedNovel) return { ok: false, reason: "context-changed" };
        return { ok: false, reason: "load-failed" };
      }
      await yieldToHostTick();
      if (!token.valid) {
        pendingOpensRef.current.delete(opSeq);
        return { ok: false, reason: "cancelled" };
      }
      pendingOpensRef.current.delete(opSeq);
      if (!mountedRef.current || novelIdRef.current !== wantedNovel) return { ok: false, reason: "context-changed" };

      // 最后一次校验与提交必须在同一同步临界区完成：以 stateRef 为唯一权威，
      // 不使用请求发出前或上一次渲染的快照，避免并发响应越过容量/重复检查。
      const fresh = stateRef.current;
      const duplicated = fresh.tabs.find((tab) => tab.sessionId === session.id);
      if (duplicated) {
        if (opSeq > focusGuardRef.current) {
          focusGuardRef.current = opSeq;
          commit({ type: "patch", patch: { activeKey: duplicated.key } });
        }
        return { ok: true };
      }
      if (fresh.tabs.length >= MAX_SESSION_TABS) return { ok: false, reason: "max-tabs" };
      const tab: ChatTab = {
        createdAt: session.createdAt,
        hasOlderMessages: page.hasMore,
        olderMessagesCursor: page.beforeId,
        messages: page.items,
        agentId: session.agentId,
        title: session.title?.trim() || "",
        sessionId: session.id,
        key: uid("tab"),
      };
      const activate = opSeq > focusGuardRef.current;
      if (activate) focusGuardRef.current = opSeq;
      commit({
        type: "patch-tabs",
        patch: (list) => [...list, tab],
        ...(activate ? { extra: { activeKey: tab.key } } : {}),
      });
      return { ok: true };
    },
    [commit],
  );

  const loadOlderMessages = React.useCallback(
    async (targetKey: string): Promise<boolean> => {
      const record = stateRef.current.tabs.find((entry) => entry.key === targetKey);
      const sid = record?.sessionId;
      const cursor = record?.olderMessagesCursor;
      if (!record || !sid || !cursor || !record.hasOlderMessages || record.loadingOlderMessages) return false;
      const expectedNovel = novelIdRef.current;
      commit({ type: "patch-tab", key: targetKey, patch: (entry) => ({ ...entry, loadingOlderMessages: true }) });
      try {
        const page = decodePage(await apiGet<unknown>(messagesEndpoint(sid, expectedNovel, cursor)));
        if (novelIdRef.current !== expectedNovel) return false;
        commit({
          type: "patch-tab",
          key: targetKey,
          patch: (entry) => {
            if (entry.sessionId !== sid) return entry;
            const seen = new Set(entry.messages.map((row) => row.id));
            const inserted = page.items.filter((row) => !seen.has(row.id));
            return {
              ...entry,
              messages: [...inserted, ...entry.messages],
              olderMessagesCursor: page.beforeId,
              hasOlderMessages: page.hasMore,
              loadingOlderMessages: false,
            };
          },
        });
        return true;
      } catch (error) {
        commit({ type: "patch-tab", key: targetKey, patch: (entry) => ({ ...entry, loadingOlderMessages: false }) });
        throw error;
      }
    },
    [],
  );

  const prepareSessionForSend = React.useCallback(async (): Promise<SessionPrepareResult> => {
    const current = stateRef.current;
    const tab = current.tabs.find((item) => item.key === current.activeKey);
    return tab ? openServerSession(tab.key, tab.agentId, tab.sessionId) : { ok: false, reason: "closed" };
  }, [openServerSession]);

  const prepareSession = React.useCallback(async () => {
    const result = await prepareSessionForSend();
    return result.ok ? result.sessionId : null;
  }, [prepareSessionForSend]);

  const tabStatus = React.useCallback((key: string): TabPresence => {
    const current = stateRef.current;
    if (!current.tabs.some((tab) => tab.key === key)) return "missing";
    return current.activeKey === key ? "active" : "background";
  }, []);

  return {
    prepareSession,
    prepareSessionForSend,
    tabStatus,
    tabs,
    activeKey,
    activeTab,
    streaming,
    streamingTabKey,
    modelLabel,
    send,
    stop,
    retry,
    removeMessage,
    selectTab,
    newTab: addTab,
    closeTab,
    closeSession,
    setAgent,
    openSession,
    loadOlderMessages,
    beginExchange,
    patchExchange,
    endExchange: closeExchange,
  };
}
