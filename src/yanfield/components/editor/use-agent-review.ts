"use client";

import * as React from "react";
import { apiGet } from "@/lib/client/api";
import {
  autoReviewChange,
  chapterReviewSections,
  reviewKey,
  updateAgentReview,
  type AgentReviewFocus,
  type AgentReviewState,
} from "@/lib/editor/agent-review";
import { AGENT_REVIEW_READY, AGENT_UPDATED, isAgentCommitting } from "@/lib/ai/agent/client";
import type { AgentRun } from "@/lib/ai/agent/types";
import type { TreeActions } from "@/lib/editor/types";
import type { NarrowDrawerAction } from "@/lib/ui/panel-layout";
import type { Chapter } from "@/lib/types";
import { stashPendingCodexCard } from "./CodexPanel";
import type { EditorLeftTab } from "./LeftPanel";

// The host can remount the editor when switching DSH sessions.
const seenReviewKeys = new Set<string>();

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
  /** 审阅状态与 ref 同步：事件监听读 ref，避免 state 变化导致监听器反复重挂。 */
  const reviewRef = React.useRef<AgentReviewState | null>(null);
  const [review, setReviewState] = React.useState<AgentReviewState | null>(null);
  const setReview = React.useCallback((next: AgentReviewState | null) => {
    reviewRef.current = next;
    setReviewState(next);
  }, []);
  /** 自动打开的请求在途标记，避免同一批事件重复拉取。 */
  const openingReviewRef = React.useRef(false);
  const novelIdRef = React.useRef(novelId);
  novelIdRef.current = novelId;

  /** 手动「在正文中审阅改动」与自动打开共用同一条打开序列。 */
  const openReview = React.useCallback(async (run: AgentRun, changeId: string, onlyIfPending: boolean, focus?: AgentReviewFocus) => {
    await flush();
    await actions.refresh();
    const latest = await apiGet<AgentRun>(`/api/ai/agent/${run.id}?novelId=${encodeURIComponent(novelId)}`);
    const change = latest.changes.find((c) => c.id === changeId);
    if (!change || !chapterReviewSections(change).length) return;
    if (onlyIfPending) {
      if (change.state !== "pending") return;
      if (change.targetId) {
        const latestChapter = await apiGet<Chapter>(`/api/chapters/${encodeURIComponent(change.targetId)}`);
        if (latestChapter.content !== change.before?.content) return;
        // 仅在候选自带 updatedAt 时比对版本：早期 v2 候选的 before 只有 title/content，缺失时不得误判为已过期
        if (change.before?.updatedAt && latestChapter.updatedAt !== change.before.updatedAt) return;
      }
      if (reviewRef.current || isAgentCommitting(run.id)) return;
    }
    const targetChapter = chapterReviewSections(change)[0]?.chapterId;
    if (targetChapter) {
      setChapterId(targetChapter);
      syncChapterRoute(targetChapter);
    }
    seenReviewKeys.add(reviewKey(latest.id, changeId));
    dispatchNarrowDrawer({ type: "close" });
    setReview({ run: latest, changeId, focus });
  }, [actions, dispatchNarrowDrawer, flush, novelId, setChapterId, setReview, syncChapterRoute]);

  const openReviewRef = React.useRef(openReview);
  React.useEffect(() => {
    openReviewRef.current = openReview;
  });

  const closeReview = React.useCallback(() => setReview(null), [setReview]);

  React.useEffect(() => {
    const open = (event: Event) => {
      const value = (event as CustomEvent<{ run: AgentRun; changeId: string; focus?: AgentReviewFocus }>).detail;
      if (value.run.novelId !== novelId) return;
      void openReviewRef.current(value.run, value.changeId, false, value.focus).catch(() => {});
    };
    const navigate = (event: Event) => {
      const value = (event as CustomEvent<{ kind: string; id: string; novelId?: string }>).detail;
      if (value.novelId && value.novelId !== novelId) return;
      if (value.kind === "character" || value.kind === "world" || value.kind === "location" || value.kind === "foreshadow") {
        const pending = { novelId, id: value.id, kind: value.kind } as const;
        stashPendingCodexCard(pending);
        setTab("codex");
        if (isDesktop) setLeftOpen(true);
        else dispatchNarrowDrawer({ type: "open", side: "left" });
        window.setTimeout(() => window.dispatchEvent(new CustomEvent("yanfield:open-card", { detail: pending })), 0);
        return;
      }
      if (value.kind === "chapter" || value.kind === "blueprint") {
        setReview(null);
        // A newly applied chapter may not be in the stale directory yet. Refresh before
        // selecting it, otherwise the missing-chapter fallback sends the author to chapter one.
        void flush().then(() => actions.refresh()).then(() => {
          setChapterId(value.id);
          syncChapterRoute(value.id);
        }).catch(() => {});
      }
      if (value.kind === "outline" || value.kind === "volume-outline" || value.kind === "blueprint") {
        setTab("outline");
        setLeftOpen(true);
      }
    };
    window.addEventListener("yanfield:agent-review", open);
    window.addEventListener("yanfield:agent-navigate", navigate);
    return () => {
      window.removeEventListener("yanfield:agent-review", open);
      window.removeEventListener("yanfield:agent-navigate", navigate);
    };
  }, [novelId, flush, setChapterId, actions, setReview, setTab, setLeftOpen, isDesktop, dispatchNarrowDrawer, syncChapterRoute]);

  // 助手一改完正文（任务进入 ready 且有待确认正文候选），直接把内联 diff 打开在写作区，
  // 不再要求作者先点卡片里的「在正文中审阅改动」。已关闭/已打开过的改动不会重复弹出。
  React.useEffect(() => {
    const updated = (event: Event) => {
      const nextRun = (event as CustomEvent<AgentRun>).detail;
      // Applying from either the card or inline review must leave the author in the editable chapter.
      const next = updateAgentReview(reviewRef.current, nextRun);
      if (next !== reviewRef.current) setReview(next);
    };
    const ready = (event: Event) => {
      const nextRun = (event as CustomEvent<AgentRun>).detail;
      if (nextRun.status !== "ready" || nextRun.novelId !== novelIdRef.current) return;
      // 不抢占已经打开的内联审阅，也不在别的作品里弹窗。
      if (reviewRef.current || openingReviewRef.current) return;
      const change = autoReviewChange(nextRun, seenReviewKeys, currentChapterRef.current);
      if (!change) return;
      openingReviewRef.current = true;
      void openReviewRef.current(nextRun, change.id, true)
        .catch(() => {})
        .finally(() => {
          openingReviewRef.current = false;
        });
    };
    window.addEventListener(AGENT_UPDATED, updated);
    window.addEventListener(AGENT_REVIEW_READY, ready);
    return () => {
      window.removeEventListener(AGENT_UPDATED, updated);
      window.removeEventListener(AGENT_REVIEW_READY, ready);
    };
  }, [currentChapterRef, setReview]);

  // 审阅绑定章节：切到别的章节就收起，避免旧稿 diff 盖住当前正文。
  React.useEffect(() => {
    if (!review) return;
    const change = review.run.changes.find((item) => item.id === review.changeId);
    const target = change && chapterReviewSections(change)[0]?.chapterId;
    if (target && target !== chapterId) closeReview();
  }, [chapterId, review, closeReview]);

  return { review, closeReview };
}
