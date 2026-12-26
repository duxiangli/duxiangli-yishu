"use client";

import * as React from "react";
import Link from "next/link";
import { ChevronDown, CircleAlert, Copy, FileText, Lightbulb, RotateCcw, Trash } from "lucide-react";
import type { SelectionReference } from "@/lib/editor/selection-reference";
import type { AgentDef, AiAction, AiPricing } from "@/lib/types";
import { localizedAgentName } from "@/lib/ai/agent-display";
import { openSettingsDialog } from "@/components/settings/open";
import { Badge, Button, IconButton, Markdown } from "@/components/ui/kit";
import { formatRelativeTime, cn } from "@/lib/ui/cn";
import { useT } from "@/lib/i18n";
import type { UIMessage } from "./types";
import { agentInitial, isBodyAction, AGENT_TINT_CLASS, ACTION_LABEL } from "./utils";
import { UsageIndicator } from "./UsageIndicator";
import { ThinkingPreview } from "./ThinkingPreview";
import { AgentRunCard } from "./AgentRunCard";

type ContinueOptions = { patchOnly?: boolean; skipReadTools?: boolean; autoSend?: boolean; scenePackText?: string; chapterId?: string | null; originalPrompt?: string };

export interface ChatMessageViewProps {
  onApplyAction?: (action: AiAction) => void;
  onDelete?: (message: UIMessage) => void;
  onCopy?: (message: UIMessage) => void;
  onRetry?: (message: UIMessage) => void;
  onContinue?: (text: string, runId: string, options?: ContinueOptions) => void;
  novelId: string;
  agent: AgentDef;
  message: UIMessage;
  className?: string;
  pricing?: AiPricing;
  disableActions?: boolean;
  canRetry?: boolean;
  streaming?: boolean;
}

type QuotePayload = { text?: string; reference?: SelectionReference };

function QuotePreview({ payload }: { payload: QuotePayload | undefined }) {
  const tr = useT();
  if (typeof payload?.text !== "string") return null;
  const ref = payload.reference;
  let rangeText: string | null = null;
  if (ref) {
    rangeText = ref.startLine === ref.endLine
      ? tr("第 {line} 行", { line: ref.startLine })
      : tr("第 {from}–{to} 行", { from: ref.startLine, to: ref.endLine });
  }
  return (
    <details className="text-xs mb-2">
      <summary className="cursor-pointer list-none rounded-lg border border-accent/20 px-2.5 py-1.5 text-accent bg-accent/5 w-fit max-w-full">
        <span className="flex items-center gap-1.5">
          <FileText aria-hidden className="size-3 shrink-0" />
          <span className="truncate" title={ref?.chapterTitle}>{ref?.chapterTitle || tr("引用正文")}</span>
          {rangeText ? <span className="tabular-nums shrink-0 text-ink-3">{rangeText}</span> : null}
          <ChevronDown aria-hidden className="size-3 shrink-0" />
        </span>
      </summary>
      <blockquote className="overflow-auto max-h-40 mt-1.5 pl-2.5 py-0.5 border-l-2 border-accent/25 text-ink-3">{payload.text}</blockquote>
    </details>
  );
}

function ErrorNotice({ message, canRetry, onRetry }: {
  message: UIMessage;
  canRetry: boolean;
  onRetry?: (message: UIMessage) => void;
}) {
  const tr = useT();
  const headline = message.errorTitle || message.error;
  if (message.status !== "error" || !headline) return null;
  const linkSettings = message.errorAction === "settings-models";
  return (
    <div className="mt-2 rounded-2xl px-3.5 py-2.5 text-[12px] leading-relaxed border border-danger/25 bg-danger/10">
      <div className="flex gap-2 items-start text-danger">
        <CircleAlert className="size-3.5 shrink-0 mt-0.5" />
        <span className="font-medium min-w-0 flex-1 break-words">{tr(headline)}</span>
      </div>
      {message.errorHint ? <p className="leading-relaxed text-[11.5px] mt-1 pl-6 text-ink-2">{message.errorHint}</p> : null}
      {canRetry || linkSettings ? (
        <div className="mt-2 flex items-center flex-wrap gap-3 pl-6">
          {linkSettings ? (
            <Link
              href="/settings"
              onClick={(event) => { event.preventDefault(); openSettingsDialog("providers"); }}
              className="font-medium text-[11.5px] inline-flex gap-1 items-center text-accent hover:opacity-80 transition-opacity"
            >
              {tr("去「设置 → 模型服务」检查")}
              <span aria-hidden>→</span>
            </Link>
          ) : null}
          {canRetry ? (
            <button
              type="button"
              onClick={() => onRetry?.(message)}
              className="inline-flex shrink-0 items-center rounded-lg px-2.5 py-0.5 font-medium text-[11.5px] transition-colors text-danger border border-danger/30 bg-surface/80 hover:bg-danger/10"
            >
              {tr("重试")}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function ActionChips({ actions, onApply }: { actions: AiAction[]; onApply?: (action: AiAction) => void }) {
  const tr = useT();
  if (actions.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5 mt-2">
      {actions.map((action) => {
        const caption = ACTION_LABEL[action.type] ?? action.label;
        if (isBodyAction(action)) {
          return (
            <Button
              key={action.id}
              size="sm"
              variant="secondary"
              icon={<Lightbulb className="size-3" />}
              onClick={() => onApply?.(action)}
            >
              {tr(caption)}
              <span className="text-[10.5px] ml-1 text-ink-4">{tr("审阅")}</span>
            </Button>
          );
        }
        return (
          <Badge key={action.id} tone="jade">
            {tr(caption ?? tr("待保存"))}
          </Badge>
        );
      })}
    </div>
  );
}

function UserTurn({ message, className, disabled, onCopy, onDelete }: {
  message: UIMessage;
  className?: string;
  disabled?: boolean;
  onCopy?: (message: UIMessage) => void;
  onDelete?: (message: UIMessage) => void;
}) {
  const tr = useT();
  const quote = message.actions.find((item) => item.type === "selection-reference")?.payload as QuotePayload | undefined;
  return (
    <div className={cn("flex justify-end group/msg", className)}>
      <div className="flex flex-col items-end gap-1.5 max-w-[92%]">
        <div className="break-words whitespace-pre-wrap max-w-full min-w-0 rounded-2xl rounded-br-md px-4 py-2.5 text-[13px] leading-[1.85] border border-line/70 bg-surface-2/60 text-ink-2">
          <QuotePreview payload={quote} />
          {message.content}
        </div>
        <div className="group-hover/msg:opacity-100 focus-within:opacity-100 transition-opacity opacity-0 gap-0.5 flex items-center">
          <IconButton onClick={() => onCopy?.(message)} size="sm" label={tr("复制提问")}>
            <Copy className="size-3" strokeWidth={1.7} aria-hidden />
          </IconButton>
          <IconButton disabled={disabled} onClick={() => onDelete?.(message)} label={tr("删除这条提问")} size="sm">
            <Trash className="size-3" strokeWidth={1.7} aria-hidden />
          </IconButton>
        </div>
      </div>
    </div>
  );
}

function ReplyToolbar({ message, canRetry, streaming, disabled, pricing, onCopy, onRetry, onDelete }: {
  message: UIMessage;
  canRetry: boolean;
  streaming: boolean;
  disabled?: boolean;
  pricing?: AiPricing;
  onCopy?: (message: UIMessage) => void;
  onRetry?: (message: UIMessage) => void;
  onDelete?: (message: UIMessage) => void;
}) {
  const tr = useT();
  const usage = message.usage;
  const showUsage = Boolean(usage && usage.totalTokens > 0);
  return (
    <footer className="flex flex-wrap items-center gap-0.5 mt-2">
      {showUsage && usage ? (
        <div className="mr-auto">
          <UsageIndicator
            iconOnly
            promptTokens={usage.promptTokens}
            completionTokens={usage.completionTokens}
            cachedInputTokens={usage.cachedInputTokens}
            cacheReportedInputTokens={usage.cacheReportedInputTokens}
            reportedCost={usage.reportedCost}
            estimatedTokens={usage.estimatedTokens}
            latencyMs={usage.latencyMs}
            price={pricing ?? { inputPerMillion: 0, outputPerMillion: 0 }}
          />
        </div>
      ) : (
        <span className="mr-auto text-ink-3 text-[10px] tabular-nums">{formatRelativeTime(message.createdAt)}</span>
      )}
      <IconButton onClick={() => onCopy?.(message)} disabled={!message.content} size="sm" label={tr("复制回复")}>
        <Copy className="size-3.5" strokeWidth={1.7} aria-hidden />
      </IconButton>
      {!streaming && canRetry ? (
        <IconButton onClick={() => onRetry?.(message)} size="sm" label={tr("重新生成")}>
          <RotateCcw className="size-3.5" strokeWidth={1.7} aria-hidden />
        </IconButton>
      ) : null}
      <IconButton onClick={() => onDelete?.(message)} disabled={disabled} size="sm" label={tr("删除这条回复")}>
        <Trash className="size-3.5" strokeWidth={1.7} aria-hidden />
      </IconButton>
    </footer>
  );
}

export const ChatMessageView = React.memo(function ChatMessageView(props: ChatMessageViewProps) {
  const {
    novelId, message, agent, streaming = false, canRetry = false,
    onCopy, onRetry, onDelete, onApplyAction, pricing, disableActions, onContinue, className,
  } = props;
  const tr = useT();

  if (message.role === "user") {
    return <UserTurn message={message} className={className} disabled={disableActions} onCopy={onCopy} onDelete={onDelete} />;
  }

  const accent = AGENT_TINT_CLASS[agent.tint] ?? AGENT_TINT_CLASS.accent;
  const runs = message.actions.filter((item) => item.type === "agent-run");
  const extra = message.actions.filter((item) => item.type !== "agent-run");
  const hasRun = runs.length > 0;
  const modelTitle = message.provider ? `${message.provider} / ${message.model}` : message.model;

  return (
    <article className={cn("group/msg min-w-0 w-full", className)}>
      <header className="flex items-center gap-2.5 mb-2.5">
        <span
          aria-hidden
          className={cn("flex shrink-0 items-center justify-center rounded-xl border size-7 font-serif text-[12px]", accent.soft, accent.text, accent.border)}
        >
          {agentInitial(agent)}
        </span>
        <span className="font-serif font-medium text-[13px] tracking-wide text-ink">{localizedAgentName(agent)}</span>
        {message.model ? (
          <span className="truncate text-[10px] max-w-[58%] ml-auto text-ink-3" title={modelTitle}>{message.model}</span>
        ) : null}
      </header>

      {!hasRun && (
        <ThinkingPreview text={message.reasoning ?? ""} active={streaming && !message.content} live={streaming} />
      )}
      {!hasRun && message.content ? (
        <Markdown text={message.content} className={cn("text-[13px] leading-[1.9] mt-1", streaming && "ai-caret")} />
      ) : null}
      {!hasRun && !message.content && !streaming && message.status === "aborted" ? (
        <p className="text-[12px] mt-1 text-ink-4">{tr("已停止生成")}</p>
      ) : null}

      <ErrorNotice message={message} canRetry={canRetry} onRetry={onRetry} />
      {runs.map((action) => {
        const runId = (action.payload as { runId?: string } | undefined)?.runId;
        if (!runId) return null;
        return (
          <AgentRunCard
            key={runId}
            runId={runId}
            novelId={novelId}
            initial={message.agentRun}
            thought={message.agentThought}
            liveReply={message.agentReply}
            streaming={streaming}
            disabled={disableActions}
            onContinue={onContinue}
          />
        );
      })}
      <ActionChips actions={extra} onApply={onApplyAction} />
      <ReplyToolbar
        message={message}
        canRetry={canRetry}
        streaming={streaming}
        disabled={disableActions}
        pricing={pricing}
        onCopy={onCopy}
        onRetry={onRetry}
        onDelete={onDelete}
      />
    </article>
  );
});
