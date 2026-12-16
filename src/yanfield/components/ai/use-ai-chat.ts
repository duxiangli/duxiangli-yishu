"use client";

/**
 * AI 对话状态机（面板私有 hook）。
 *
 * 状态集中放在一个快照对象里：会话标签、当前标签、流式标记与模型名。
 * - 标签最多 3 个，各自维护消息列表与 sessionId；
 * - 首次发送时才懒创建服务端会话，创建失败整轮降级为本地会话；
 * - streamAiChat 订阅 SSE 并把事件合成为助手消息，支持显式中止；
 * - 外部接流（资料助手 / 任务编排）走 beginExchange → patchExchange → endExchange。
 */
import * as React from "react";
import { chatTitleFromMessage, isDefaultChatTitle } from "@/lib/chat-title";
import { ApiError, apiDelete, apiGet, apiPost, streamAiChat } from "@/lib/client/api";
import { uid } from "@/lib/ui/cn";
import { readSession, writeSession } from "@/lib/ui/session-cache";
import type {
  AgentId,
  AiAction,
  AiChatRequest,
  AiStreamEvent,
  AiUsage,
  ChatMessage,
  ChatSession,
} from "@/lib/types";
import type { ChatExtras, ChatTab, SendChatInput, UIMessage } from "./types";
import { composeChatMessage, isAbortError, modeToRequestMode, toRequestMentions, toUiMessage } from "./utils";
import { humanizeAiError } from "./errors";

export const MAX_SESSION_TABS = 3;
const HISTORY_WINDOW = 120;
const PAGE_LIMIT = 80;

export interface UseAiChatOptions {
  novelId: string; chapterId?: string | null; defaultAgentId: AgentId;
}

export interface EndExchangeOptions {
  persist?: boolean;
}

interface ExchangeTicket {
  assistantId: string; tabKey: string; agentId: AgentId; userText: string; reference?: AiAction;
}

interface TurnRecord {
  content: string;
  reasoning?: string;
  actions?: AiAction[];
  status?: ChatMessage["status"];
  provider?: string; model?: string; usage?: AiUsage | null; error?: string;
}

export type OpenSessionResult =
  | { ok: true }
  | { ok: false; reason: "max-tabs" | "load-failed" | "context-changed" };

export interface UseAiChatResult {
  tabs: ChatTab[];
  activeKey: string;
  activeTab: ChatTab;
  streaming: boolean;
  streamingTabKey: string | null;
  modelLabel: string | null;
  send: (input: SendChatInput) => Promise<void>;
  stop: () => void;
  retry: (messageId: string, extras: ChatExtras) => Promise<void>;
  removeMessage: (messageId: string) => Promise<void>;
  selectTab: (key: string) => void;
  newTab: () => boolean;
  closeTab: (key: string) => void;
  closeSession: (sessionId: string) => void;
  setAgent: (agentId: AgentId) => void;
  openSession: (session: ChatSession) => Promise<OpenSessionResult>;
  loadOlderMessages: (tabKey: string) => Promise<boolean>;
  beginExchange: (userText: string, replaceId?: string, reference?: AiAction) => string;
  prepareSession: () => Promise<string | null>;
  patchExchange: (assistantId: string, patch: Partial<UIMessage>) => void;
  endExchange: (options?: EndExchangeOptions) => Promise<void>;
}

/* ------------------------------ 快照与消息构造 ------------------------------ */

interface ChatSnapshot {
  tabs: ChatTab[];
  activeKey: string;
  streaming: boolean;
  streamingTabKey: string | null;
  modelLabel: string | null;
}

function blankTab(agentId: AgentId): ChatTab {
  return { key: uid("tab"), sessionId: null, title: "", agentId, messages: [], createdAt: new Date().toISOString() };
}

function blankMessage(role: UIMessage["role"], content = ""): UIMessage {
  return {
    id: uid("msg"), role, content, actions: [], status: "complete",
    provider: "", model: "", usage: null, error: "", createdAt: new Date().toISOString(),
  };
}

function seedSnapshot(cacheKey: string, defaultAgentId: AgentId): ChatSnapshot {
  const cached = readSession<{ tabs: ChatTab[]; activeKey: string }>(cacheKey);
  const listed = Array.isArray(cached?.tabs)
    ? cached.tabs.filter((tab) => Boolean(tab) && typeof tab.key === "string" && Array.isArray(tab.messages))
    : [];
  if (listed.length === 0) {
    const only = blankTab(defaultAgentId);
    return { tabs: [only], activeKey: only.key, streaming: false, streamingTabKey: null, modelLabel: null };
  }
  // 卸载前尚未收尾的流式回复不会再继续：就地收尾，正文保留但不再转圈。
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

function rewriteTab(tabs: ChatTab[], key: string, fn: (tab: ChatTab) => ChatTab): ChatTab[] {
  return tabs.map((tab) => (tab.key === key ? fn(tab) : tab));
}

function rewriteMessage(tabs: ChatTab[], tabKey: string, messageId: string, fn: (message: UIMessage) => UIMessage): ChatTab[] {
  return rewriteTab(tabs, tabKey, (tab) => ({
    ...tab,
    messages: tab.messages.map((item) => (item.id === messageId ? fn(item) : item)),
  }));
}

function pageOf(payload: unknown): { items: UIMessage[]; hasMore: boolean; beforeId: string | null } {
  const body = payload && typeof payload === "object"
    ? (payload as { items?: unknown; hasMore?: unknown; beforeId?: unknown })
    : null;
  const raw = Array.isArray(payload) ? payload : Array.isArray(body?.items) ? body.items : [];
  const items = raw
    .filter((row): row is ChatMessage => Boolean(row) && typeof row === "object" && "role" in (row as object))
    .map(toUiMessage);
  return {
    items,
    hasMore: body?.hasMore === true,
    beforeId: typeof body?.beforeId === "string" ? body.beforeId : null,
  };
}

function messagesEndpoint(sessionId: string, novelId: string, cursor?: string): string {
  const head = `/api/chat/sessions/${encodeURIComponent(sessionId)}/messages?novelId=${encodeURIComponent(novelId)}&limit=${PAGE_LIMIT}`;
  return cursor ? `${head}&before=${encodeURIComponent(cursor)}` : head;
}

type SnapshotPatch = Partial<ChatSnapshot> | ((prev: ChatSnapshot) => Partial<ChatSnapshot>);

/* ------------------------------ Hook ------------------------------ */

export function useAiChat(options: UseAiChatOptions): UseAiChatResult {
  const { novelId, chapterId, defaultAgentId } = options;
  const cacheKey = `ai:${novelId}:${defaultAgentId}`;
  const [snapshot, setSnapshot] = React.useState<ChatSnapshot>(() => seedSnapshot(cacheKey, defaultAgentId));

  const patch = React.useCallback((change: SnapshotPatch) => {
    setSnapshot((prev) => ({ ...prev, ...(typeof change === "function" ? change(prev) : change) }));
  }, []);

  const latest = React.useRef(snapshot);
  latest.current = snapshot;

  const aborter = React.useRef<AbortController | null>(null);
  const runningRef = React.useRef(false);
  const aliveRef = React.useRef(false);
  const serverRef = React.useRef<boolean | null>(null);
  const ticketRef = React.useRef<ExchangeTicket | null>(null);
  const ticketPatches = React.useRef<Map<string, Partial<UIMessage>>>(new Map());
  const novelRef = React.useRef(novelId);
  const previousNovel = React.useRef(novelId);
  novelRef.current = novelId;

  const { tabs, activeKey, streaming, streamingTabKey, modelLabel } = snapshot;
  const activeTab = frontOf(snapshot);

  React.useEffect(() => {
    writeSession(cacheKey, { tabs, activeKey });
  }, [cacheKey, tabs, activeKey]);

  React.useEffect(() => {
    if (previousNovel.current === novelId) return;
    previousNovel.current = novelId;
    aborter.current?.abort();
    aborter.current = null;
    runningRef.current = false;
    serverRef.current = null;
    ticketRef.current = null;
    ticketPatches.current.clear();
    const fresh = blankTab(defaultAgentId);
    setSnapshot({ tabs: [fresh], activeKey: fresh.key, streaming: false, streamingTabKey: null, modelLabel: null });
  }, [novelId, defaultAgentId]);

  React.useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      aborter.current?.abort();
      aborter.current = null;
      runningRef.current = false;
      ticketRef.current = null;
      ticketPatches.current.clear();
    };
  }, []);

  /* ---------------- 内部读写助手 ---------------- */

  const patchMessage = React.useCallback((tabKey: string, messageId: string, fn: (message: UIMessage) => UIMessage) => {
    patch((prev) => ({ tabs: rewriteMessage(prev.tabs, tabKey, messageId, fn) }));
  }, [patch]);

  const pushMessages = React.useCallback((tabKey: string, incoming: UIMessage[]) => {
    patch((prev) => ({
      tabs: rewriteTab(prev.tabs, tabKey, (tab) => {
        const speaker = incoming.find((item) => item.role === "user");
        const title = isDefaultChatTitle(tab.title) && speaker ? chatTitleFromMessage(speaker.content) : tab.title;
        const combined = [...tab.messages, ...incoming];
        if (combined.length <= HISTORY_WINDOW) return { ...tab, title, messages: combined };
        const kept = combined.slice(-HISTORY_WINDOW);
        return {
          ...tab,
          title,
          messages: kept,
          olderMessagesCursor: kept[0]?.id ?? tab.olderMessagesCursor,
          hasOlderMessages: true,
        };
      }),
    }));
  }, [patch]);

  const lookupByMessage = React.useCallback(
    (messageId: string): ChatTab | null =>
      latest.current.tabs.find((tab) => tab.messages.some((item) => item.id === messageId)) ?? null,
    [],
  );

  const ensureSession = React.useCallback(
    async (tabKey: string, agentId: AgentId, existingId: string | null): Promise<string | null> => {
      if (existingId) return existingId;
      if (serverRef.current === false) return null;
      try {
        const created = await apiPost<ChatSession>("/api/chat/sessions", {
          novelId: novelRef.current,
          chapterId: chapterId ?? null,
          agentId,
        });
        if (!created?.id) return null;
        serverRef.current = true;
        const id = created.id;
        patch((prev) => ({ tabs: prev.tabs.map((tab) => (tab.key === tabKey ? { ...tab, sessionId: id } : tab)) }));
        return id;
      } catch {
        serverRef.current = false;
        return null;
      }
    },
    [chapterId, patch],
  );

  const persistTurn = React.useCallback(
    async (sessionId: string, userText: string, reply: TurnRecord, reference?: AiAction): Promise<boolean> => {
      if (serverRef.current === false) return false;
      const endpoint = `/api/chat/sessions/${encodeURIComponent(sessionId)}/messages`;
      const userRow = { novelId: novelRef.current, role: "user", content: userText, actions: reference ? [reference] : [] };
      const replyRow = {
        novelId, role: "assistant", content: reply.content, reasoning: reply.reasoning ?? "", actions: reply.actions ?? [],
        status: reply.status ?? "complete", provider: reply.provider ?? "", model: reply.model ?? "",
        usage: reply.usage ?? null, error: reply.error ?? "",
      };
      try {
        await Promise.all([apiPost(endpoint, userRow), apiPost(endpoint, replyRow)]);
        serverRef.current = true;
        return true;
      } catch {
        serverRef.current = false;
        return false;
      }
    },
    [novelId],
  );

  /* ---------------- SSE 流式驱动 ---------------- */

  const runTurn = React.useCallback(
    async (args: {
      tabKey: string;
      agentId: AgentId;
      sessionId: string | null;
      message: string;
      extras: ChatExtras;
    }) => {
      const { tabKey, agentId, message, extras } = args;
      const reply = blankMessage("assistant");
      reply.status = "streaming";
      pushMessages(tabKey, [reply]);

      runningRef.current = true;
      patch({ streaming: true, streamingTabKey: tabKey });
      const controller = new AbortController();
      aborter.current = controller;

      const box = { text: "", reasoning: "", provider: "", model: "", usage: null as AiUsage | null, actions: [] as AiAction[] };
      let broken = false;
      let raf = 0;

      const emit = (extra?: Partial<UIMessage>) => {
        if (!aliveRef.current) return;
        patchMessage(tabKey, reply.id, (item) => ({
          ...item,
          content: box.text,
          reasoning: box.reasoning || undefined,
          actions: [...box.actions],
          provider: item.provider || box.provider,
          model: item.model || box.model,
          usage: box.usage,
          ...extra,
        }));
      };
      const queueEmit = () => {
        if (raf) return;
        raf = requestAnimationFrame(() => {
          raf = 0;
          emit();
        });
      };
      const flushEmit = (extra?: Partial<UIMessage>) => {
        if (raf) cancelAnimationFrame(raf);
        raf = 0;
        emit(extra);
      };

      const onStreamEvent = (event: AiStreamEvent) => {
        if (!aliveRef.current || controller.signal.aborted) return;
        switch (event.type) {
          case "meta":
            box.provider = event.provider;
            box.model = event.model;
            patch({ modelLabel: `${event.provider} / ${event.model}` });
            emit();
            return;
          case "delta":
            box.text += event.text;
            queueEmit();
            return;
          case "reasoning":
            box.reasoning += event.text;
            queueEmit();
            return;
          case "action":
            box.actions.push(event.action);
            flushEmit();
            return;
          case "done":
            box.usage = event.usage ?? null;
            flushEmit();
            return;
          case "error": {
            broken = true;
            const info = humanizeAiError(event.message, { code: event.code });
            flushEmit({ status: "error", error: event.message, errorTitle: info.title, errorHint: info.hint, errorAction: info.action });
          }
        }
      };

      const sessionId = await ensureSession(tabKey, agentId, args.sessionId);

      try {
        const request: AiChatRequest = {
          novelId, chapterId: chapterId ?? null, sessionId: sessionId ?? null, agentId, message,
          mode: modeToRequestMode(extras.mode), context: extras.context,
          selection: extras.selection?.trim() ? extras.selection : undefined, presetId: extras.presetId ?? null,
          mentions: extras.mentions.length > 0 ? toRequestMentions(extras.mentions) : undefined,
        };
        await streamAiChat(request, { onEvent: onStreamEvent, signal: controller.signal });
        if (!broken) flushEmit({ status: controller.signal.aborted ? "aborted" : "complete" });
      } catch (error) {
        if (isAbortError(error)) {
          flushEmit({ status: "aborted" });
        } else {
          const info = humanizeAiError(error, { status: error instanceof ApiError ? error.status : undefined });
          const reason = error instanceof Error ? error.message : String(error);
          flushEmit({ status: "error", error: reason, errorTitle: info.title, errorHint: info.hint, errorAction: info.action });
        }
      } finally {
        if (raf) cancelAnimationFrame(raf);
        if (aborter.current === controller) {
          runningRef.current = false;
          aborter.current = null;
          if (aliveRef.current) patch({ streaming: false, streamingTabKey: null });
        }
      }
    },
    [novelId, chapterId, patch, patchMessage, pushMessages, ensureSession],
  );

  /* ---------------- 外部接流（先于发送定义，供方法表使用） ---------------- */

  const beginExchange = React.useCallback(
    (userText: string, replaceId?: string, reference?: AiAction): string => {
      const current = latest.current;
      const tab = frontOf(current);
      const tabKey = tab?.key ?? current.activeKey;
      const reply = blankMessage("assistant");
      reply.status = "streaming";
      if (replaceId) {
        reply.id = replaceId;
        const id = replaceId;
        patch((prev) => ({
          tabs: prev.tabs.map((item) =>
            item.key === tabKey ? { ...item, messages: item.messages.map((msg) => (msg.id === id ? reply : msg)) } : item,
          ),
        }));
      } else {
        const promptRow = blankMessage("user", userText);
        promptRow.actions = reference ? [reference] : [];
        pushMessages(tabKey, [promptRow, reply]);
      }
      ticketRef.current = { assistantId: reply.id, tabKey, agentId: tab?.agentId ?? defaultAgentId, userText, reference };
      ticketPatches.current.clear();
      runningRef.current = true;
      patch({ streaming: true, streamingTabKey: tabKey });
      return reply.id;
    },
    [defaultAgentId, patch, pushMessages],
  );

  const patchExchange = React.useCallback(
    (assistantId: string, update: Partial<UIMessage>) => {
      const ticket = ticketRef.current;
      const owner = lookupByMessage(assistantId);
      const tabKey = owner?.key ?? (ticket?.assistantId === assistantId ? ticket.tabKey : null);
      if (!tabKey) return;
      if (ticket?.assistantId === assistantId) {
        const merged = { ...(ticketPatches.current.get(assistantId) ?? {}), ...update };
        ticketPatches.current.set(assistantId, merged);
      }
      patchMessage(tabKey, assistantId, (item) => ({ ...item, ...update }));
    },
    [lookupByMessage, patchMessage],
  );

  const finishExchange = React.useCallback(
    async (options?: EndExchangeOptions): Promise<void> => {
      const ticket = ticketRef.current;
      const tail = ticket ? { ...(ticketPatches.current.get(ticket.assistantId) ?? {}) } : null;
      ticketRef.current = null;
      ticketPatches.current.clear();
      runningRef.current = false;
      aborter.current = null;
      patch({ streaming: false, streamingTabKey: null });

      if (!ticket) return;
      const owner = lookupByMessage(ticket.assistantId);
      if (owner) {
        patchMessage(owner.key, ticket.assistantId, (item) =>
          item.status === "streaming" ? { ...item, status: "complete" } : item,
        );
      }
      if (options?.persist !== true || !tail) return;
      const content = tail.content ?? "";
      if (!content.trim()) return;
      const tab = latest.current.tabs.find((item) => item.key === ticket.tabKey);
      if (!tab) return;
      const terminal = tail.status === "error" || tail.status === "aborted" ? tail.status : "complete";
      let sessionId = tab.sessionId;
      if (!sessionId) {
        sessionId = await ensureSession(tab.key, ticket.agentId, null);
      }
      if (!sessionId) return;
      await persistTurn(sessionId, ticket.userText, {
        content, reasoning: tail.reasoning, actions: tail.actions, status: terminal,
        provider: tail.provider, model: tail.model, usage: tail.usage ?? null, error: tail.error ?? "",
      }, ticket.reference);
    },
    [lookupByMessage, patch, patchMessage, ensureSession, persistTurn],
  );

  /* ---------------- 发送 / 重试 / 停止 ---------------- */

  const send = React.useCallback(
    async (input: SendChatInput) => {
      const text = input.text.trim();
      if (!text || runningRef.current) return;
      const current = frontOf(latest.current);
      if (!current) return;
      pushMessages(current.key, [blankMessage("user", text)]);
      const extras: ChatExtras = {
        mentions: input.mentions, mode: input.mode, context: input.context, selection: input.selection, presetId: input.presetId,
      };
      await runTurn({
        tabKey: current.key, agentId: current.agentId, sessionId: current.sessionId,
        message: composeChatMessage(text, input.mode), extras,
      });
    },
    [pushMessages, runTurn],
  );

  const retry = React.useCallback(
    async (messageId: string, extras: ChatExtras) => {
      if (runningRef.current) return;
      const current = frontOf(latest.current);
      if (!current) return;
      const at = current.messages.findIndex((item) => item.id === messageId);
      if (at < 0) return;
      let ask = "";
      for (let i = at - 1; i >= 0; i -= 1) {
        if (current.messages[i].role === "user") {
          ask = current.messages[i].content;
          break;
        }
      }
      if (!ask) return;
      patch((prev) => ({
        tabs: prev.tabs.map((tab) => (tab.key === current.key ? { ...tab, messages: tab.messages.slice(0, at) } : tab)),
      }));
      await runTurn({
        tabKey: current.key, agentId: current.agentId, sessionId: current.sessionId,
        message: composeChatMessage(ask, extras.mode), extras,
      });
    },
    [patch, runTurn],
  );

  const stop = React.useCallback(() => {
    aborter.current?.abort();
  }, []);

  const removeMessage = React.useCallback(
    async (messageId: string) => {
      const current = latest.current;
      const tab = current.tabs.find((item) => item.key === current.activeKey);
      const found = tab?.messages.find((item) => item.id === messageId);
      if (!tab || !found) return;
      if (tab.sessionId) {
        const who = encodeURIComponent(novelRef.current);
        await apiDelete(`/api/chat/sessions/${encodeURIComponent(tab.sessionId)}/messages/${encodeURIComponent(messageId)}?novelId=${who}`);
      }
      patch((prev) => ({
        tabs: prev.tabs.map((item) =>
          item.key === tab.key ? { ...item, messages: item.messages.filter((row) => row.id !== messageId) } : item,
        ),
      }));
    },
    [patch],
  );

  /* ---------------- 标签与会话管理 ---------------- */

  const selectTab = React.useCallback((key: string) => {
    patch({ activeKey: key });
  }, [patch]);

  const addTab = React.useCallback((): boolean => {
    const current = latest.current;
    if (current.tabs.length >= MAX_SESSION_TABS) return false;
    const anchor = frontOf(current);
    const spawned = blankTab(anchor?.agentId ?? defaultAgentId);
    patch((prev) => ({ tabs: [...prev.tabs, spawned], activeKey: spawned.key }));
    return true;
  }, [defaultAgentId, patch]);

  const closeTab = React.useCallback(
    (key: string) => {
      const current = latest.current;
      if (!current.tabs.some((tab) => tab.key === key)) return;
      if (runningRef.current && current.streamingTabKey === key) aborter.current?.abort();
      const remaining = current.tabs.filter((tab) => tab.key !== key);
      if (remaining.length === 0) {
        const replacement = blankTab(defaultAgentId);
        patch({ tabs: [replacement], activeKey: replacement.key });
        return;
      }
      if (current.activeKey === key) {
        const index = current.tabs.findIndex((tab) => tab.key === key);
        const next = remaining[Math.min(index, remaining.length - 1)] ?? remaining[remaining.length - 1];
        patch({ tabs: remaining, activeKey: next.key });
        return;
      }
      patch({ tabs: remaining });
    },
    [defaultAgentId, patch],
  );

  const closeSession = React.useCallback(
    (sessionId: string) => {
      const current = latest.current;
      const dropping = current.tabs.filter((tab) => tab.sessionId === sessionId);
      if (dropping.length === 0) return;
      if (current.streamingTabKey && dropping.some((tab) => tab.key === current.streamingTabKey)) aborter.current?.abort();
      const remaining = current.tabs.filter((tab) => tab.sessionId !== sessionId);
      if (remaining.length === 0) {
        const replacement = blankTab(defaultAgentId);
        patch({ tabs: [replacement], activeKey: replacement.key });
        return;
      }
      if (dropping.some((tab) => tab.key === current.activeKey)) {
        const index = current.tabs.findIndex((tab) => tab.key === current.activeKey);
        patch({ tabs: remaining, activeKey: remaining[Math.min(index, remaining.length - 1)]?.key ?? remaining[0].key });
        return;
      }
      patch({ tabs: remaining });
    },
    [defaultAgentId, patch],
  );

  const setAgent = React.useCallback(
    (agentId: AgentId) => {
      const key = latest.current.activeKey;
      patch((prev) => ({ tabs: prev.tabs.map((tab) => (tab.key === key ? { ...tab, agentId } : tab)) }));
    },
    [patch],
  );

  const openSession = React.useCallback(
    async (session: ChatSession): Promise<OpenSessionResult> => {
      const current = latest.current;
      const hit = current.tabs.find((tab) => tab.sessionId === session.id);
      if (hit) {
        patch({ activeKey: hit.key });
        return { ok: true };
      }
      if (current.tabs.length >= MAX_SESSION_TABS) return { ok: false, reason: "max-tabs" };
      const wantedNovel = novelRef.current;
      if (session.novelId !== wantedNovel) return { ok: false, reason: "context-changed" };

      let page: ReturnType<typeof pageOf>;
      try {
        page = pageOf(await apiGet<unknown>(messagesEndpoint(session.id, wantedNovel)));
      } catch {
        if (novelRef.current !== wantedNovel) return { ok: false, reason: "context-changed" };
        return { ok: false, reason: "load-failed" };
      }
      if (!aliveRef.current || novelRef.current !== wantedNovel) return { ok: false, reason: "context-changed" };

      const fresh = latest.current;
      const duplicated = fresh.tabs.find((tab) => tab.sessionId === session.id);
      if (duplicated) {
        patch({ activeKey: duplicated.key });
        return { ok: true };
      }
      if (fresh.tabs.length >= MAX_SESSION_TABS) return { ok: false, reason: "max-tabs" };
      const tab: ChatTab = {
        key: uid("tab"), sessionId: session.id, title: session.title?.trim() || "", agentId: session.agentId,
        messages: page.items, olderMessagesCursor: page.beforeId, hasOlderMessages: page.hasMore, createdAt: session.createdAt,
      };
      patch((prev) => ({ tabs: [...prev.tabs, tab], activeKey: tab.key }));
      return { ok: true };
    },
    [patch],
  );

  const loadOlderMessages = React.useCallback(
    async (tabKey: string): Promise<boolean> => {
      const tab = latest.current.tabs.find((item) => item.key === tabKey);
      if (!tab?.sessionId || !tab.hasOlderMessages || !tab.olderMessagesCursor || tab.loadingOlderMessages) return false;
      const wantedNovel = novelRef.current;
      const sessionId = tab.sessionId;
      const cursor = tab.olderMessagesCursor;
      patch((prev) => ({
        tabs: prev.tabs.map((item) => (item.key === tabKey ? { ...item, loadingOlderMessages: true } : item)),
      }));
      try {
        const page = pageOf(await apiGet<unknown>(messagesEndpoint(sessionId, wantedNovel, cursor)));
        if (novelRef.current !== wantedNovel) return false;
        patch((prev) => ({
          tabs: prev.tabs.map((item) => {
            if (item.key !== tabKey || item.sessionId !== sessionId) return item;
            const known = new Set(item.messages.map((message) => message.id));
            return {
              ...item,
              messages: [...page.items.filter((message) => !known.has(message.id)), ...item.messages],
              olderMessagesCursor: page.beforeId,
              hasOlderMessages: page.hasMore,
              loadingOlderMessages: false,
            };
          }),
        }));
        return true;
      } catch (error) {
        patch((prev) => ({
          tabs: prev.tabs.map((item) => (item.key === tabKey ? { ...item, loadingOlderMessages: false } : item)),
        }));
        throw error;
      }
    },
    [patch],
  );

  const prepareSession = React.useCallback(async () => {
    const current = latest.current;
    const tab = current.tabs.find((item) => item.key === current.activeKey);
    return tab ? ensureSession(tab.key, tab.agentId, tab.sessionId) : null;
  }, [ensureSession]);

  return {
    prepareSession, tabs, activeKey, activeTab, streaming, streamingTabKey, modelLabel,
    send, stop, retry, removeMessage, selectTab, newTab: addTab, closeTab, closeSession,
    setAgent, openSession, loadOlderMessages, beginExchange, patchExchange, endExchange: finishExchange,
  };
}
