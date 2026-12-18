"use client";

import * as React from "react";
import { apiGet } from "@/lib/client/api";
import { AGENT_REVIEW_READY, AGENT_UPDATED, isAgentCommitting } from "@/lib/ai/agent/client";
import type { AgentRun } from "@/lib/ai/agent/types";
import {
  autoReviewChange,
  chapterReviewSections,
  reviewKey,
  updateAgentReview,
  type AgentReviewFocus,
  type AgentReviewState,
} from "@/lib/editor/agent-review";
import type { TreeActions } from "@/lib/editor/types";
import type { NarrowDrawerAction } from "@/lib/ui/panel-layout";
import type { Chapter } from "@/lib/types";
import { stashPendingCodexCard } from "./CodexPanel";
import type { EditorLeftTab } from "./LeftPanel";

// 宿主在切换会话时可能重新挂载编辑器，去重记录需跨挂载保留。
const seenReviewKeys = new Set<string>();

type CardNavKind = "character" | "world" | "location" | "foreshadow";
const CARD_NAV_KINDS = new Set<string>(["character", "world", "location", "foreshadow"]);
function isCardNavKind(value: string): value is CardNavKind {
  return CARD_NAV_KINDS.has(value);
}
const CHAPTER_NAV_KINDS = new Set(["chapter", "blueprint"]);
const OUTLINE_NAV_KINDS = new Set(["outline", "volume-outline", "blueprint"]);

interface UseAgentReviewOptions {
  novelId: string;
  chapterId: string | null;
  currentChapterRef: React.RefObject<string | null>;
  isDesktop: boolean;
  flush: () => Promise<void>;
  actions: TreeActions;
  setChapterId: (value: string | null | ((prev: string | null) => string | null)) => void;
  setTab: (value: EditorLeftTab | ((prev: EditorLeftTab) => EditorLeftTab)) => void;
  setLeftOpen: (value: boolean | ((prev: boolean) => boolean)) => void;
  dispatchNarrowDrawer: React.Dispatch<NarrowDrawerAction>;
  syncChapterRoute: (id: string | null) => void;
}

function useReviewStore() {
  const ref = React.useRef<AgentReviewState | null>(null);
  const [state, commit] = React.useReducer(
    (_previous: AgentReviewState | null, next: AgentReviewState | null) => next,
    null,
  );
  const write = React.useCallback((next: AgentReviewState | null) => {
    ref.current = next;
    commit(next);
  }, []);
  return { ref, state, write };
}

/**
 * 正文改动审阅：手动打开、智能体完成自动弹出、卡片/章节导航联动与切章自动收起。
 */
export function useAgentReview({
  novelId,
  chapterId,
  currentChapterRef,
  isDesktop,
  flush,
  actions,
  setChapterId,
  setTab,
  setLeftOpen,
  dispatchNarrowDrawer,
  syncChapterRoute,
}: UseAgentReviewOptions) {
  const reviewStore = useReviewStore();
  const reviewRef = reviewStore.ref;
  const review = reviewStore.state;
  const writeReview = reviewStore.write;

  const closeReview = React.useCallback(() => writeReview(null), [writeReview]);

  const launchInFlightRef = React.useRef(false);
  const novelIdRef = React.useRef(novelId);
  novelIdRef.current = novelId;

  const launchReview = React.useCallback(async (run: AgentRun, changeId: string, onlyIfPending: boolean, focus?: AgentReviewFocus) => {
    await flush();
    await actions.refresh();
    const fresh = await apiGet<AgentRun>(`/api/ai/agent/${run.id}?novelId=${encodeURIComponent(novelId)}`);
    const candidate = fresh.changes.find((entry) => entry.id === changeId);
    const parts = candidate ? chapterReviewSections(candidate) : [];
    if (!candidate || parts.length === 0) return;
    if (onlyIfPending) {
      if (candidate.state !== "pending") return;
      if (candidate.targetId) {
        const storedChapter = await apiGet<Chapter>(`/api/chapters/${encodeURIComponent(candidate.targetId)}`);
        if (storedChapter.content !== candidate.before?.content) return;
        // 早期 v2 候选的 before 可能缺少 updatedAt，此时不做版本比对，避免误判为已过期。
        if (candidate.before?.updatedAt && storedChapter.updatedAt !== candidate.before.updatedAt) return;
      }
      if (reviewRef.current || isAgentCommitting(run.id)) return;
    }
    const focusChapter = parts[0]?.chapterId;
    if (focusChapter) {
      setChapterId(focusChapter);
      syncChapterRoute(focusChapter);
    }
    seenReviewKeys.add(reviewKey(fresh.id, changeId));
    dispatchNarrowDrawer({ type: "close" });
    writeReview({ run: fresh, changeId, focus });
  }, [actions, dispatchNarrowDrawer, flush, novelId, setChapterId, writeReview, syncChapterRoute]);

  const launchRef = React.useRef(launchReview);
  React.useEffect(() => {
    launchRef.current = launchReview;
  }, [launchReview]);

  React.useEffect(() => {
    const onOpenRequest = (event: Event) => {
      const request = (event as CustomEvent<{ run: AgentRun; changeId: string; focus?: AgentReviewFocus }>).detail;
      if (request.run.novelId !== novelId) return;
      void launchRef.current(request.run, request.changeId, false, request.focus).catch(() => undefined);
    };
    const onNavigateRequest = (event: Event) => {
      const intent = (event as CustomEvent<{ kind: string; id: string; novelId?: string }>).detail;
      if (intent.novelId && intent.novelId !== novelId) return;
      if (isCardNavKind(intent.kind)) {
        const cardTarget = { novelId, id: intent.id, kind: intent.kind } as const;
        stashPendingCodexCard(cardTarget);
        setTab("codex");
        if (isDesktop) setLeftOpen(true);
        else dispatchNarrowDrawer({ type: "open", side: "left" });
        window.setTimeout(() => window.dispatchEvent(new CustomEvent("yanfield:open-card", { detail: cardTarget })), 0);
        return;
      }
      if (CHAPTER_NAV_KINDS.has(intent.kind)) {
        writeReview(null);
        // 刚应用的章节可能尚未进入目录缓存；先刷新再选中，避免落到第一章。
        void flush().then(() => actions.refresh()).then(() => {
          setChapterId(intent.id);
          syncChapterRoute(intent.id);
        }).catch(() => undefined);
      }
      if (OUTLINE_NAV_KINDS.has(intent.kind)) {
        setTab("outline");
        setLeftOpen(true);
      }
    };
    window.addEventListener("yanfield:agent-review", onOpenRequest);
    window.addEventListener("yanfield:agent-navigate", onNavigateRequest);
    return () => {
      window.removeEventListener("yanfield:agent-review", onOpenRequest);
      window.removeEventListener("yanfield:agent-navigate", onNavigateRequest);
    };
  }, [novelId, flush, setChapterId, actions, writeReview, setTab, setLeftOpen, isDesktop, dispatchNarrowDrawer, syncChapterRoute]);

  // 任务 ready 且存在待确认正文候选时自动打开内联 diff；已关闭或已打开过的候选不重复弹出。
  React.useEffect(() => {
    const onAgentUpdated = (event: Event) => {
      const incoming = (event as CustomEvent<AgentRun>).detail;
      const merged = updateAgentReview(reviewRef.current, incoming);
      if (merged === reviewRef.current) return;
      writeReview(merged);
    };
    const onAgentReady = (event: Event) => {
      const incoming = (event as CustomEvent<AgentRun>).detail;
      if (incoming.status !== "ready" || incoming.novelId !== novelIdRef.current) return;
      if (reviewRef.current || launchInFlightRef.current) return;
      const proposal = autoReviewChange(incoming, seenReviewKeys, currentChapterRef.current);
      if (!proposal) return;
      launchInFlightRef.current = true;
      void launchRef.current(incoming, proposal.id, true)
        .catch(() => undefined)
        .finally(() => {
          launchInFlightRef.current = false;
        });
    };
    window.addEventListener(AGENT_UPDATED, onAgentUpdated);
    window.addEventListener(AGENT_REVIEW_READY, onAgentReady);
    return () => {
      window.removeEventListener(AGENT_UPDATED, onAgentUpdated);
      window.removeEventListener(AGENT_REVIEW_READY, onAgentReady);
    };
  }, [currentChapterRef, writeReview]);

  React.useEffect(() => {
    if (!review) return;
    const activeChange = review.run.changes.find(({ id }) => id === review.changeId);
    if (!activeChange) return;
    const boundChapter = chapterReviewSections(activeChange)[0]?.chapterId;
    if (boundChapter && boundChapter !== chapterId) closeReview();
  }, [chapterId, review, closeReview]);

  return { review, closeReview };
}
