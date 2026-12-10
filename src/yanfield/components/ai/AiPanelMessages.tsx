"use client";

import * as React from "react";
import { Button, useToast } from "@/components/ui/kit";
import { useT } from "@/lib/i18n";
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

  return (
    <>
      <div
        ref={scrollRef}
        tabIndex={0}
        role="region"
        aria-label={tr("对话消息")}
        onWheelCapture={(event) => {
          if (event.deltaY < 0 && event.currentTarget.scrollTop > 0) followingRef.current = false;
        }}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key === "End") {
            event.preventDefault();
            followLatest();
          } else if (event.key === "PageUp" || event.key === "ArrowUp" || event.key === "Home") {
            followingRef.current = false;
          }
        }}
        onScroll={(event) => {
          const element = event.currentTarget;
          const bottom = Math.max(0, element.scrollHeight - element.clientHeight);
          const top = Math.max(0, Math.min(bottom, element.scrollTop));
          const previous = Math.min(bottom, lastScrollTop.current);
          lastScrollTop.current = top;
          if (top < previous) followingRef.current = false;
          else if (top > previous && bottom - top <= 2) {
            followingRef.current = true;
            setHasNewProgress(false);
          }
        }}
        className="scroll-thin min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-5 focus-visible:outline-accent"
      >
        {activeTab.messages.length === 0 ? (
          <WelcomePanel agent={activeAgent} model={target} onPickSkill={onPickSkill} disabled={streaming} />
        ) : (
          <div className="mx-auto flex w-full max-w-[520px] flex-col gap-7">
            {activeTab.hasOlderMessages ? (
              <Button
                className="self-center"
                size="sm"
                variant="ghost"
                loading={activeTab.loadingOlderMessages}
                disabled={activeTab.loadingOlderMessages}
                onClick={() => {
                  const element = scrollRef.current;
                  const previousHeight = element?.scrollHeight ?? 0;
                  void onLoadOlder(activeKey).then((loaded) => {
                    if (!loaded || !element) return;
                    requestAnimationFrame(() => {
                      element.scrollTop += element.scrollHeight - previousHeight;
                    });
                  }).catch((error: unknown) => {
                    toast({ title: tr("更早消息加载失败"), description: error instanceof Error ? error.message : tr("请稍后重试。"), tone: "error" });
                  });
                }}
              >
                {tr("加载更早消息")}
              </Button>
            ) : null}
            {activeTab.messages.map((message, index) => (
              <div key={message.id} className="flex flex-col">
                <ChatMessageView
                  novelId={novelId}
                  message={message}
                  agent={resolveAgent(readAgentRequestContext(message)?.agentId ?? activeTab.agentId, settings)}
                  streaming={streaming && streamingTabKey === activeKey && index === activeTab.messages.length - 1}
                  canRetry={!streaming}
                  onCopy={onCopy}
                  onRetry={onRetry}
                  onDelete={onDelete}
                  onApplyAction={onApplyAction}
                  disableActions={streaming}
                  onContinue={onContinue}
                  pricing={pricing}
                />
                {message.codexItems && message.codexItems.length > 0 ? (
                  <CodexProposal
                    novelId={novelId}
                    items={message.codexItems}
                    applied={message.codexApplied === true}
                    superseded={message.codexSuperseded === true}
                    onChange={(items) => onPatchMessage(message.id, { codexItems: items })}
                    onApplied={() => onPatchMessage(message.id, { codexApplied: true })}
                  />
                ) : null}
              </div>
            ))}
          </div>
        )}
      </div>

      {hasNewProgress ? (
        <div className="flex shrink-0 justify-center pb-2" aria-live="polite">
          <button type="button" className="rounded-full border border-accent/20 bg-accent-soft px-3 py-1 text-[11px] text-accent" onClick={followLatest}>
            {tr("有新进展 · 回到底部 ↓")}
          </button>
        </div>
      ) : null}
    </>
  );
}
