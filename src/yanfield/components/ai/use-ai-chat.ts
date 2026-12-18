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
}

export interface EndExchangeOptions {
  persist?: boolean;
}

type OpenFailReason = "max-tabs" | "load-failed" | "context-changed";

export type OpenSessionResult = { ok: true } | { ok: false; reason: OpenFailReason };

export interface UseAiChatResult {
  endExchange: (options?: EndExchangeOptions) => Promise<void>;
  patchExchange: (assistantId: string, patch: Partial<UIMessage>) => void;
  prepareSession: () => Promise<string | null>;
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

function initSnapshot(input: { cacheKey: string; defaultAgentId: AgentId }): ChatSnapshot {
  const cached = readSession<{ tabs: ChatTab[]; activeKey: string }>(input.cacheKey);
  const listed = Array.isArray(cached?.tabs)
    ? cached.tabs.filter((tab) => Boolean(tab) && typeof tab.key === "string" && Array.isArray(tab.messages))
    : [];
  if (listed.length === 0) {
    const single = makeTab(input.defaultAgentId);
    return { tabs: [single], activeKey: single.key, streaming: false, streamingTabKey: null, modelLabel: null };
  }
  const tabs = listed.slice(0, MAX_SESSION_TABS).map((tab) => ({
    ...tab,
    messages: tab.messages.map((item) => (item.status === "streaming" ? { ...item, status: "complete" as const } : item)),
  }));
  const activeKey = tabs.some((tab) => tab.key === cached?.activeKey) ? cached!.activeKey : tabs[0].key;
  return { tabs, activeKey, streaming: false, streamingTabKey: null, modelLabel: null };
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
  const { novelId, chapterId, defaultAgentId } = options;
  const cacheKey = `ai:${novelId}:${defaultAgentId}`;
  const [snapshot, dispatch] = React.useReducer(chatReducer, { cacheKey, defaultAgentId }, initSnapshot);

  const stateRef = React.useRef(snapshot);
  stateRef.current = snapshot;

  const abortRef = React.useRef<AbortController | null>(null);
  const busyRef = React.useRef(false);
  const mountedRef = React.useRef(false);
  const serverOkRef = React.useRef<boolean | null>(null);
  const activeTicket = React.useRef<ExchangeTicket | null>(null);
  const ticketDraft = React.useRef<Map<string, Partial<UIMessage>>>(new Map());
  const novelIdRef = React.useRef(novelId);
  const priorNovel = React.useRef(novelId);
  novelIdRef.current = novelId;

  const { tabs, activeKey, streaming, streamingTabKey, modelLabel } = snapshot;
  const activeTab = frontOf(snapshot);

  React.useEffect(() => {
    writeSession(cacheKey, { tabs, activeKey });
  }, [cacheKey, tabs, activeKey]);

  React.useEffect(() => {
    if (priorNovel.current === novelId) return;
    priorNovel.current = novelId;
    abortRef.current?.abort();
    abortRef.current = null;
    busyRef.current = false;
    serverOkRef.current = null;
    activeTicket.current = null;
    ticketDraft.current.clear();
    const fresh = makeTab(defaultAgentId);
    dispatch({ type: "replace", snapshot: { tabs: [fresh], activeKey: fresh.key, streaming: false, streamingTabKey: null, modelLabel: null } });
  }, [novelId, defaultAgentId]);

  React.useEffect(() => {
    mountedRef.current = true;
    const teardown = () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      abortRef.current = null;
      busyRef.current = false;
      activeTicket.current = null;
      ticketDraft.current.clear();
    };
    return teardown;
  }, []);

  const writeMessageRow = React.useCallback((tabKey: string, messageId: string, update: (message: UIMessage) => UIMessage) => {
    dispatch({ type: "patch-message", tabKey, messageId, patch: update });
  }, []);

  const appendRows = React.useCallback((tabKey: string, rows: UIMessage[]) => {
    dispatch({ type: "append", tabKey, rows });
  }, []);

  const findOwnerTab = React.useCallback(
    (messageId: string): ChatTab | null =>
      stateRef.current.tabs.find((tab) => tab.messages.some((item) => item.id === messageId)) ?? null,
    [],
  );

  const openServerSession = React.useCallback(
    async (tabKey: string, agentId: AgentId, existingId: string | null): Promise<string | null> => {
      if (existingId) return existingId;
      if (serverOkRef.current === false) return null;
      try {
        const created = await apiPost<ChatSession>("/api/chat/sessions", {
          agentId,
          chapterId: chapterId ?? null,
          novelId: novelIdRef.current,
        });
        if (!created?.id) return null;
        serverOkRef.current = true;
        const id = created.id;
        dispatch({ type: "patch-tab", key: tabKey, patch: (tab) => ({ ...tab, sessionId: id }) });
        return id;
      } catch {
        serverOkRef.current = false;
        return null;
      }
    },
    [chapterId],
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
      dispatch({ type: "patch", patch: { streaming: true, streamingTabKey: tabKey } });
      const controller = new AbortController();
      abortRef.current = controller;

      let relay: StreamAccumulator;
      relay = new StreamAccumulator(
        () => mountedRef.current,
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

      const onStreamEvent = (event: AiStreamEvent) => {
        if (!mountedRef.current || controller.signal.aborted) return;
        switch (event.type) {
          case "meta":
            relay.provider = event.provider;
            relay.model = event.model;
            dispatch({ type: "patch", patch: { modelLabel: `${event.provider} / ${event.model}` } });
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

      const sessionId = await openServerSession(tabKey, agentId, args.sessionId);

      try {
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
          if (mountedRef.current) dispatch({ type: "patch", patch: { streaming: false, streamingTabKey: null } });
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
        dispatch({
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
      dispatch({ type: "patch", patch: { streaming: true, streamingTabKey: tabKey } });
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
      const tail = ticket ? { ...(ticketDraft.current.get(ticket.assistantId) ?? {}) } : null;
      activeTicket.current = null;
      ticketDraft.current.clear();
      busyRef.current = false;
      abortRef.current = null;
      dispatch({ type: "patch", patch: { streaming: false, streamingTabKey: null } });

      if (!ticket) return;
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
      if (!sessionId) sessionId = await openServerSession(tab.key, ticket.agentId, null);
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
      dispatch({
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

  const stop = React.useCallback(() => abortRef.current?.abort(), []);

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
    dispatch({
      type: "patch-tab",
      key: owner.key,
      patch: (entry) => ({ ...entry, messages: entry.messages.filter((row) => row.id !== targetId) }),
    });
  }, []);

  const selectTab = React.useCallback((key: string) => {
    dispatch({ type: "patch", patch: { activeKey: key } });
  }, []);

  const addTab = React.useCallback((): boolean => {
    const current = stateRef.current;
    if (current.tabs.length >= MAX_SESSION_TABS) return false;
    const anchor = frontOf(current);
    const spawned = makeTab(anchor?.agentId ?? defaultAgentId);
    dispatch({
      type: "patch-tabs",
      patch: (list) => [...list, spawned],
      extra: { activeKey: spawned.key },
    });
    return true;
  }, [defaultAgentId]);

  const closeTab = React.useCallback(
    (key: string) => {
      const now = stateRef.current;
      if (!now.tabs.some((entry) => entry.key === key)) return;
      if (busyRef.current && now.streamingTabKey === key) abortRef.current?.abort();
      const kept = now.tabs.filter((entry) => entry.key !== key);
      if (kept.length === 0) {
        const fresh = makeTab(defaultAgentId);
        dispatch({ type: "patch", patch: { tabs: [fresh], activeKey: fresh.key } });
        return;
      }
      const nextKey = now.activeKey === key ? nextActiveKeyAfterDeletion(now.tabs, kept, key) : null;
      dispatch({ type: "patch", patch: nextKey ? { tabs: kept, activeKey: nextKey } : { tabs: kept } });
    },
    [defaultAgentId],
  );

  const closeSession = React.useCallback(
    (sessionId: string) => {
      const now = stateRef.current;
      const dropped = now.tabs.filter((entry) => entry.sessionId === sessionId);
      if (dropped.length === 0) return;
      if (now.streamingTabKey && dropped.some((entry) => entry.key === now.streamingTabKey)) abortRef.current?.abort();
      const kept = now.tabs.filter((entry) => entry.sessionId !== sessionId);
      if (kept.length === 0) {
        const fresh = makeTab(defaultAgentId);
        dispatch({ type: "patch", patch: { tabs: [fresh], activeKey: fresh.key } });
        return;
      }
      const removedActive = dropped.some((entry) => entry.key === now.activeKey);
      if (removedActive) {
        const at = now.tabs.findIndex((entry) => entry.key === now.activeKey);
        const nextKey = kept[Math.min(at, kept.length - 1)]?.key ?? kept[0].key;
        dispatch({ type: "patch", patch: { tabs: kept, activeKey: nextKey } });
        return;
      }
      dispatch({ type: "patch", patch: { tabs: kept } });
    },
    [defaultAgentId],
  );

  const setAgent = React.useCallback((agentId: AgentId) => {
    const key = stateRef.current.activeKey;
    dispatch({ type: "patch-tab", key, patch: (tab) => ({ ...tab, agentId }) });
  }, []);

  const openSession = React.useCallback(
    async (session: ChatSession): Promise<OpenSessionResult> => {
      const current = stateRef.current;
      const hit = current.tabs.find((tab) => tab.sessionId === session.id);
      if (hit) {
        dispatch({ type: "patch", patch: { activeKey: hit.key } });
        return { ok: true };
      }
      if (current.tabs.length >= MAX_SESSION_TABS) return { ok: false, reason: "max-tabs" };
      const wantedNovel = novelIdRef.current;
      if (session.novelId !== wantedNovel) return { ok: false, reason: "context-changed" };

      let page: ReturnType<typeof decodePage>;
      try {
        page = decodePage(await apiGet<unknown>(messagesEndpoint(session.id, wantedNovel)));
      } catch {
        if (novelIdRef.current !== wantedNovel) return { ok: false, reason: "context-changed" };
        return { ok: false, reason: "load-failed" };
      }
      if (!mountedRef.current || novelIdRef.current !== wantedNovel) return { ok: false, reason: "context-changed" };

      const fresh = stateRef.current;
      const duplicated = fresh.tabs.find((tab) => tab.sessionId === session.id);
      if (duplicated) {
        dispatch({ type: "patch", patch: { activeKey: duplicated.key } });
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
      dispatch({ type: "patch-tabs", patch: (list) => [...list, tab], extra: { activeKey: tab.key } });
      return { ok: true };
    },
    [],
  );

  const loadOlderMessages = React.useCallback(
    async (targetKey: string): Promise<boolean> => {
      const record = stateRef.current.tabs.find((entry) => entry.key === targetKey);
      const sid = record?.sessionId;
      const cursor = record?.olderMessagesCursor;
      if (!record || !sid || !cursor || !record.hasOlderMessages || record.loadingOlderMessages) return false;
      const expectedNovel = novelIdRef.current;
      dispatch({ type: "patch-tab", key: targetKey, patch: (entry) => ({ ...entry, loadingOlderMessages: true }) });
      try {
        const page = decodePage(await apiGet<unknown>(messagesEndpoint(sid, expectedNovel, cursor)));
        if (novelIdRef.current !== expectedNovel) return false;
        dispatch({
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
        dispatch({ type: "patch-tab", key: targetKey, patch: (entry) => ({ ...entry, loadingOlderMessages: false }) });
        throw error;
      }
    },
    [],
  );

  const prepareSession = React.useCallback(async () => {
    const current = stateRef.current;
    const tab = current.tabs.find((item) => item.key === current.activeKey);
    return tab ? openServerSession(tab.key, tab.agentId, tab.sessionId) : null;
  }, [openServerSession]);

  return {
    prepareSession,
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
