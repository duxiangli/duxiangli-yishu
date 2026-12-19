"use client";

import * as React from "react";
import { Button, useToast } from "@/components/ui/kit";
import { useT, type Translate } from "@/lib/i18n";
import type { AiAction, AiPricing, AppSettings } from "@/lib/types";
import { ChatMessageView } from "./ChatMessageView";
import { CodexProposal } from "./CodexProposal";
import type { ModelTargetInfo } from "./model-info";
import { readAgentRequestContext } from "./request-context";
import type { ChatTab, UIMessage } from "./types";
import { resolveAgent } from "./utils";
import { WelcomePanel } from "./WelcomePanel";

interface AiPanelMessagesProps {
  novelId: string;
  activeKey: string;
  activeTab: ChatTab;
  activeAgent: ReturnType<typeof resolveAgent>;
  target: ModelTargetInfo | null;
  settings: AppSettings | null | undefined;
  pricing?: AiPricing;
  streaming: boolean;
  streamingTabKey: string | null;
  scrollRef: React.RefObject<HTMLDivElement | null>;
  followingRef: React.MutableRefObject<boolean>;
  lastScrollTop: React.MutableRefObject<number>;
  hasNewProgress: boolean;
  setHasNewProgress: (next: boolean) => void;
  followLatest: () => void;
  onPickSkill: (prompt: string) => void;
  onLoadOlder: (key: string) => Promise<boolean>;
  onCopy: (message: UIMessage) => void;
  onRetry: (message: UIMessage) => void;
  onDelete: (message: UIMessage) => void;
  onApplyAction: (action: AiAction) => void;
  onContinue: (text: string, runId: string, options?: { patchOnly?: boolean; skipReadTools?: boolean; autoSend?: boolean; scenePackText?: string; chapterId?: string | null; originalPrompt?: string }) => void;
  onPatchMessage: (id: string, patch: Partial<UIMessage>) => void;
}

interface ToastFn {
  (input: { title: string; description: string; tone: "error" }): void;
}

async function loadOlderWithAnchor(params: {
  scrollRef: React.RefObject<HTMLDivElement | null>;
  activeKey: string;
  onLoadOlder: (key: string) => Promise<boolean>;
  toast: ToastFn;
  tr: Translate;
}) {
  const { scrollRef, activeKey, onLoadOlder, toast, tr } = params;
  const element = scrollRef.current;
  const before = element?.scrollHeight ?? 0;
  try {
    const loaded = await onLoadOlder(activeKey);
    if (!loaded || !element) return;
    requestAnimationFrame(() => {
      element.scrollTop += element.scrollHeight - before;
    });
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : tr("请稍后重试。");
    toast({ tone: "error", description: detail, title: tr("更早消息加载失败") });
  }
}

function onViewportWheel(event: React.WheelEvent<HTMLDivElement>, followingRef: React.MutableRefObject<boolean>) {
  if (event.deltaY < 0 && event.currentTarget.scrollTop > 0) followingRef.current = false;
}

function onViewportKey(event: React.KeyboardEvent<HTMLDivElement>, followingRef: React.MutableRefObject<boolean>, followLatest: () => void) {
  if (event.target !== event.currentTarget) return;
  if (event.key === "End") {
    event.preventDefault();
    followLatest();
    return;
  }
  if (event.key === "PageUp" || event.key === "ArrowUp" || event.key === "Home") {
    followingRef.current = false;
  }
}

function MessageEntry({
  novelId, message, streaming, activeTab, settings, pricing, disabled,
  onCopy, onRetry, onDelete, onApplyAction, onContinue, onPatchMessage,
}: {
  novelId: string;
  message: UIMessage;
  streaming: boolean;
  activeTab: ChatTab;
  settings: AppSettings | null | undefined;
  pricing?: AiPricing;
  disabled: boolean;
  onCopy: (message: UIMessage) => void;
  onRetry: (message: UIMessage) => void;
  onDelete: (message: UIMessage) => void;
  onApplyAction: (action: AiAction) => void;
  onContinue: AiPanelMessagesProps["onContinue"];
  onPatchMessage: AiPanelMessagesProps["onPatchMessage"];
}) {
  const requestAgentId = readAgentRequestContext(message)?.agentId;
  const agent = resolveAgent(requestAgentId ?? activeTab.agentId, settings);
  const codex = message.codexItems;
  return (
    <div className="flex flex-col">
      <ChatMessageView
        novelId={novelId}
        message={message}
        agent={agent}
        streaming={streaming}
        canRetry={!disabled}
        onCopy={onCopy}
        onRetry={onRetry}
        onDelete={onDelete}
        onApplyAction={onApplyAction}
        disableActions={disabled}
        onContinue={onContinue}
        pricing={pricing}
      />
      {codex && codex.length > 0 ? (
        <CodexProposal
          novelId={novelId}
          items={codex}
          applied={message.codexApplied === true}
          superseded={message.codexSuperseded === true}
          onChange={(items) => onPatchMessage(message.id, { codexItems: items })}
          onApplied={() => onPatchMessage(message.id, { codexApplied: true })}
        />
      ) : null}
    </div>
  );
}

function FollowBanner({ translate, onFollow }: { translate: Translate; onFollow: () => void }) {
  return (
    <div aria-live="polite" className="flex shrink-0 justify-center pb-2">
      <button
        type="button"
        onClick={onFollow}
        className="border-accent/20 bg-accent-soft rounded-full px-3 py-1 text-[11px] text-accent border"
      >
        {translate("有新进展 · 回到底部 ↓")}
      </button>
    </div>
  );
}

function mountHeightDelta(element: HTMLDivElement, lastTop: React.MutableRefObject<number>, follow: React.MutableRefObject<boolean>, clearProgress: (next: boolean) => void) {
  const limit = Math.max(0, element.scrollHeight - element.clientHeight);
  const now = Math.max(0, Math.min(limit, element.scrollTop));
  const prior = Math.min(limit, lastTop.current);
  lastTop.current = now;
  if (now < prior) {
    follow.current = false;
  } else if (now > prior && limit - now <= 2) {
    follow.current = true;
    clearProgress(false);
  }
}

/**
 * AI 面板消息视口：欢迎面板、增量翻页、智能体流式卡片与滚动跟随。
 */
export function AiPanelMessages({
  novelId,
  activeKey,
  activeTab,
  activeAgent,
  target,
  settings,
  pricing,
  streaming,
  streamingTabKey,
  scrollRef,
  followingRef,
  lastScrollTop,
  hasNewProgress,
  setHasNewProgress,
  followLatest,
  onPickSkill,
  onLoadOlder,
  onCopy,
  onRetry,
  onDelete,
  onApplyAction,
  onContinue,
  onPatchMessage,
}: AiPanelMessagesProps) {
  const { toast } = useToast();
  const tr = useT();
  const messages = activeTab.messages;
  const olderLoading = Boolean(activeTab.loadingOlderMessages);

  return (
    <>
      <div
        role="region"
        aria-label={tr("对话消息")}
        tabIndex={0}
        ref={scrollRef}
        onWheelCapture={(event) => onViewportWheel(event, followingRef)}
        onKeyDown={(event) => onViewportKey(event, followingRef, followLatest)}
        onScroll={(event) => mountHeightDelta(event.currentTarget, lastScrollTop, followingRef, setHasNewProgress)}
        className="min-h-0 flex-1 overscroll-contain overflow-y-auto px-5 py-5 scroll-thin focus-visible:outline-accent"
      >
        {messages.length === 0 ? (
          <WelcomePanel agent={activeAgent} model={target} onPickSkill={onPickSkill} disabled={streaming} />
        ) : (
          <div className="mx-auto gap-7 flex flex-col max-w-[520px] w-full">
            {activeTab.hasOlderMessages ? (
              <Button
                className="self-center"
                variant="ghost"
                size="sm"
                loading={olderLoading}
                disabled={olderLoading}
                onClick={() => void loadOlderWithAnchor({ scrollRef, activeKey, onLoadOlder, toast, tr })}
              >
                {tr("加载更早消息")}
              </Button>
            ) : null}
            {messages.map((message, index) => (
              <MessageEntry
                key={message.id}
                novelId={novelId}
                message={message}
                activeTab={activeTab}
                settings={settings}
                pricing={pricing}
                disabled={streaming}
                streaming={streaming && streamingTabKey === activeKey && index === messages.length - 1}
                onCopy={onCopy}
                onRetry={onRetry}
                onDelete={onDelete}
                onApplyAction={onApplyAction}
                onContinue={onContinue}
                onPatchMessage={onPatchMessage}
              />
            ))}
          </div>
        )}
      </div>
      {hasNewProgress ? <FollowBanner translate={tr} onFollow={followLatest} /> : null}
    </>
  );
}
