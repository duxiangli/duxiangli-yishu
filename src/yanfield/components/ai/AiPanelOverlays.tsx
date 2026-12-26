"use client";

import * as React from "react";
import { Check, Settings2 } from "lucide-react";
import { localizedAgentName } from "@/lib/ai/agent-display";
import { DiffReview } from "@/components/diff/DiffReview";
import { Button, Sheet } from "@/components/ui/kit";
import type { EditorBridge } from "@/lib/editor/bridge";
import { useT, type Translate } from "@/lib/i18n";
import type { AgentDef, AgentId, ChatSession, ContextConfig } from "@/lib/types";
import { cn } from "@/lib/ui/cn";
import { ActionReview } from "./ActionReview";
import { ChatHistorySheet } from "./ChatHistorySheet";
import { CompareView } from "./CompareView";
import { ContextDrawer } from "./ContextDrawer";
import type { DiffState } from "./request-context";
import type { ContextPreview, MentionRef, PendingAction } from "./types";
import { ACTION_LABEL, AGENT_TINT_CLASS, agentInitial } from "./utils";

interface AiPanelOverlaysProps {
  novelId: string;
  chapterId?: string | null;
  bridge: EditorBridge | null;
  agents: AgentDef[];
  activeAgentId: AgentId;
  activeSessionId: string | null;
  busySessionId: string | null | undefined;
  maxTabsReached: boolean;
  onSelectAgent: (agentId: AgentId) => void;
  agentSheetOpen: boolean;
  onCloseAgentSheet: () => void;
  onOpenAgentSettings: () => void;
  historyOpen: boolean;
  onCloseHistory: () => void;
  onOpenSession: (session: ChatSession) => void;
  onCreateSession: (session: ChatSession | null) => void;
  onDeletedSession: (sessionId: string) => void;
  contextOpen: boolean;
  onCloseContext: () => void;
  previewData: ContextPreview | null;
  previewLoading: boolean;
  previewError: string | null;
  onRefreshPreview: () => void;
  contextConfig: ContextConfig;
  onContextConfigChange: React.Dispatch<React.SetStateAction<ContextConfig>>;
  budget: number;
  modelContextWindow?: number | null;
  modelMaxOutputTokens?: number | null;
  onBudgetChange: (next: number) => void;
  pendingAction: PendingAction | null;
  onClosePendingAction: () => void;
  onApplyPendingAction: () => void;
  diffState: DiffState | null;
  onCloseDiff: () => void;
  onApplyDiff: (html: string, acceptedIds: string[]) => void;
  compareOpen: boolean;
  onCloseCompare: () => void;
  mentions: MentionRef[];
  draft: string;
  onCompareStreamingChange: (streaming: boolean) => void;
  compareAbortRef: React.MutableRefObject<AbortController | null>;
}

function AgentOption({ agent, active, tr, onPick }: {
  agent: AgentDef;
  active: boolean;
  tr: Translate;
  onPick: () => void;
}) {
  const tint = AGENT_TINT_CLASS[agent.tint];
  return (
    <button
      type="button"
      onClick={onPick}
      className={cn(
        "gap-2 items-start px-2.5 py-2 rounded-md text-left transition-colors duration-150 flex border",
        active ? "bg-accent-soft border-accent/30" : "bg-surface border-line hover:bg-surface-2",
      )}
    >
      <span aria-hidden className={cn("font-serif items-center justify-center rounded-md shrink-0 size-8 text-[15px] flex", tint.avatar)}>
        {agentInitial(agent)}
      </span>
      <span className="flex-1 min-w-0">
        <span className="gap-1.5 items-center flex">
          <span className="text-[13px] text-ink truncate">{localizedAgentName(agent)}</span>
          {agent.id === "custom" ? (
            <span className="border border-line rounded-full shrink-0 text-[9.5px] text-ink-4 px-1">
              {tr("可配置")}
            </span>
          ) : null}
          {active ? <Check className="ml-auto shrink-0 size-3.5 text-accent" /> : null}
        </span>
        <span className="block mt-0.5 text-[11px] text-ink-4 truncate">{tr(agent.role)}</span>
        <span className="leading-snug line-clamp-2 block mt-0.5 text-[10.5px] text-ink-4">
          {tr(agent.description)}
        </span>
      </span>
    </button>
  );
}

function AgentSheetLayer({
  agentSheetOpen, onCloseAgentSheet, agents, activeAgentId, onSelectAgent, onOpenAgentSettings,
}: AiPanelOverlaysProps) {
  const tr = useT();
  const rosterNote = tr("智能体的名字、职责、人设与额外要求都在「设置 · 智能体」里配置。");
  return (
    <Sheet title={tr("选择智能体")} width={380} open={agentSheetOpen} onClose={onCloseAgentSheet}>
      <div className="flex flex-col gap-1 px-3 py-3">
        {agents.map((agent) => (
          <AgentOption
            key={agent.id}
            agent={agent}
            active={agent.id === activeAgentId}
            tr={tr}
            onPick={() => {
              onSelectAgent(agent.id);
              onCloseAgentSheet();
            }}
          />
        ))}
        <div className="border-line border-t mt-1 pt-2">
          <Button
            onClick={onOpenAgentSettings}
            icon={<Settings2 className="size-3.5" />}
            size="sm"
            variant="ghost"
            className="w-full justify-start"
          >
            {tr("编辑人设")}
          </Button>
          <p className="leading-snug mt-0.5 text-[10.5px] text-ink-4 px-1">{rosterNote}</p>
        </div>
      </div>
    </Sheet>
  );
}

function HistoryLayer({
  historyOpen, busySessionId, onCloseHistory, novelId, activeSessionId, activeAgentId,
  maxTabsReached, onOpenSession, onCreateSession, onDeletedSession,
}: AiPanelOverlaysProps) {
  return (
    <ChatHistorySheet
      open={historyOpen}
      onClose={onCloseHistory}
      novelId={novelId}
      activeSessionId={activeSessionId}
      busySessionId={busySessionId}
      defaultAgentId={activeAgentId}
      maxTabsReached={maxTabsReached}
      onOpenSession={onOpenSession}
      onCreateSession={onCreateSession}
      onDeleted={onDeletedSession}
    />
  );
}

function ContextLayer({
  contextOpen, onCloseContext, previewData, previewLoading, previewError, onRefreshPreview,
  contextConfig, onContextConfigChange, budget, modelContextWindow, modelMaxOutputTokens, onBudgetChange,
}: AiPanelOverlaysProps) {
  return (
    <ContextDrawer
      data={previewData}
      loading={previewLoading}
      error={previewError}
      onRefresh={onRefreshPreview}
      config={contextConfig}
      onConfigChange={onContextConfigChange}
      budget={budget}
      modelContextWindow={modelContextWindow}
      modelMaxOutputTokens={modelMaxOutputTokens}
      onBudgetChange={onBudgetChange}
      open={contextOpen}
      onClose={onCloseContext}
    />
  );
}

function ActionLayer({ pendingAction, onClosePendingAction, onApplyPendingAction, bridge }: AiPanelOverlaysProps) {
  const tr = useT();
  const bridgeHint = tr("当前页面没有编辑器桥，无法写入正文；可先复制内容手动粘贴。");
  return (
    <ActionReview
      pending={pendingAction}
      onClose={onClosePendingAction}
      onApply={onApplyPendingAction}
      canApply={Boolean(bridge)}
      applyDisabledHint={bridgeHint}
    />
  );
}

function DiffLayer({ diffState, bridge, onCloseDiff, onApplyDiff }: AiPanelOverlaysProps) {
  const tr = useT();
  const reviewTitle = diffState
    ? tr("{label} · 逐块审阅", { label: tr(ACTION_LABEL[diffState.action.type] ?? diffState.action.label) })
    : undefined;
  const reviewDescription = tr("AI 修改了整章正文。请逐块确认要写入的内容，未勾选的块会保留当前正文。");
  const replaceHint = tr("当前编辑器未暴露整章替换能力（bridge.setHtml），请改用插入/替换选区或手动复制。");
  return (
    <DiffReview
      open={diffState !== null}
      beforeHtml={diffState?.beforeHtml ?? ""}
      afterHtml={diffState?.afterHtml ?? ""}
      title={reviewTitle}
      description={reviewDescription}
      canApply={Boolean(bridge?.setHtml)}
      applyDisabledHint={replaceHint}
      onApply={onApplyDiff}
      onClose={onCloseDiff}
    />
  );
}

function CompareLayer({
  compareOpen, onCloseCompare, novelId, chapterId, bridge, mentions, contextConfig, draft,
  onCompareStreamingChange, compareAbortRef,
}: AiPanelOverlaysProps) {
  const selection = bridge?.getSelectionText().trim() || undefined;
  return (
    <CompareView
      open={compareOpen}
      onClose={onCloseCompare}
      novelId={novelId}
      chapterId={chapterId ?? null}
      selection={selection}
      mentions={mentions}
      context={contextConfig}
      initialPrompt={draft}
      onStreamingChange={onCompareStreamingChange}
      abortRef={compareAbortRef}
    />
  );
}

/**
 * AI 面板附属浮层集合：智能体选择器、历史会话抽屉、上下文详情、ActionReview、DiffReview 与多模型对比。
 */
export function AiPanelOverlays(props: AiPanelOverlaysProps) {
  return (
    <>
      <AgentSheetLayer {...props} />
      <HistoryLayer {...props} />
      <ContextLayer {...props} />
      <ActionLayer {...props} />
      <DiffLayer {...props} />
      <CompareLayer {...props} />
    </>
  );
}
