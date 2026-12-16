"use client";

import * as React from "react";
import Link from "next/link";
import { localizedAgentName } from "@/lib/ai/agent-display";
import { ChevronDown, CircleAlert, Copy, FileText, Lightbulb, RotateCcw, Trash } from "lucide-react";
import type { AgentDef, AiAction, AiPricing } from "@/lib/types";
import type { SelectionReference } from "@/lib/editor/selection-reference";
import { Badge, Button, IconButton, Markdown } from "@/components/ui/kit";
import { openSettingsDialog } from "@/components/settings/open";
import { cn, formatRelativeTime } from "@/lib/ui/cn";
import { useT } from "@/lib/i18n";
import type { UIMessage } from "./types";
import { ACTION_LABEL, AGENT_TINT_CLASS, agentInitial, isBodyAction } from "./utils";
import { AgentRunCard } from "./AgentRunCard";
import { ThinkingPreview } from "./ThinkingPreview";
import { UsageIndicator } from "./UsageIndicator";

export interface ChatMessageViewProps {
  novelId: string; message: UIMessage; agent: AgentDef; streaming?: boolean; canRetry?: boolean;
  onCopy?: (message: UIMessage) => void; onRetry?: (message: UIMessage) => void;
  onDelete?: (message: UIMessage) => void; onApplyAction?: (action: AiAction) => void;
  pricing?: AiPricing; disableActions?: boolean;
  onContinue?: (text: string, runId: string, options?: { patchOnly?: boolean; skipReadTools?: boolean; autoSend?: boolean; scenePackText?: string; chapterId?: string | null; originalPrompt?: string }) => void;
  className?: string;
}

function UserQuote({ quote }: { quote: { text?: string; reference?: SelectionReference } | undefined }) {
  const tr = useT();
  const range = quote?.reference;
  if (typeof quote?.text !== "string") return null;
  const lineLabel = range
    ? range.startLine === range.endLine
      ? tr("第 {line} 行", { line: range.startLine })
      : tr("第 {from}–{to} 行", { from: range.startLine, to: range.endLine })
    : null;
  return (
    <details className='text-xs mb-2'>
      <summary className='py-1 px-2 border rounded-md list-none cursor-pointer max-w-full w-fit text-accent bg-accent/5 border-accent/20'>
        <span className='gap-1.5 items-center flex'>
          <FileText className='shrink-0 size-3' aria-hidden />
          <span className='truncate' title={range?.chapterTitle}>{range?.chapterTitle || tr("引用正文")}</span>
          {lineLabel ? <span className='tabular-nums shrink-0'>{lineLabel}</span> : null}
          <ChevronDown className='shrink-0 size-3' aria-hidden />
        </span>
      </summary>
      <blockquote className='pl-2 border-l-2 overflow-auto max-h-40 mt-2 text-ink-3 border-accent/25'>{quote.text}</blockquote>
    </details>
  );
}

function MessageErrorBox({ message, canRetry, onRetry }: {
  message: UIMessage; canRetry: boolean; onRetry?: (message: UIMessage) => void;
}) {
  const tr = useT();
  if (message.status !== "error" || !(message.errorTitle || message.error)) return null;
  const showFooter = canRetry || message.errorAction === "settings-models";
  return (
    <div className='leading-relaxed text-[12px] py-2.5 px-3 border rounded-md mt-2 bg-danger/10 border-danger/25'>
      <div className='gap-2 items-start flex text-danger'>
        <CircleAlert className='shrink-0 size-3.5 mt-0.5' />
        <span className='font-medium break-words flex-1 min-w-0'>{tr(message.errorTitle || message.error)}</span>
      </div>
      {message.errorHint ? (
        <p className='leading-relaxed text-[11.5px] pl-[22px] mt-1.5 dark:text-ink-2 text-ink-2'>{message.errorHint}</p>
      ) : null}
      {showFooter ? (
        <div className='pl-[22px] gap-3 items-center flex-wrap flex mt-2'>
          {canRetry ? (
            <button type="button" onClick={() => onRetry?.(message)}
              className='transition-colors font-medium text-[11.5px] py-0.5 px-2.5 border rounded items-center shrink-0 inline-flex hover:bg-danger/10 text-danger bg-surface/80 border-danger/30'>
              {tr("重试")}
            </button>
          ) : null}
          {message.errorAction === "settings-models" ? (
            <Link href="/settings" onClick={(event) => { event.preventDefault(); openSettingsDialog("providers"); }}
              className='hover:opacity-80 duration-150 transition-opacity font-medium text-[11.5px] gap-1 items-center inline-flex text-accent'>
              {tr("去「设置 → 模型服务」检查")}
              <span aria-hidden>→</span>
            </Link>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export const ChatMessageView = React.memo(function ChatMessageView({
  novelId, message, agent, streaming = false, canRetry = false,
  onCopy, onRetry, onDelete, onApplyAction, pricing, disableActions, onContinue, className,
}: ChatMessageViewProps) {
  const tr = useT();
  const tint = AGENT_TINT_CLASS[agent.tint] ?? AGENT_TINT_CLASS.accent;

  if (message.role === "user") {
    const quote = message.actions.find((action) => action.type === "selection-reference")?.payload as
      | { text?: string; reference?: SelectionReference }
      | undefined;
    return (
      <div className={cn('justify-end flex group/msg', className)}>
        <div className='gap-1.5 items-end flex-col max-w-[92%] flex'>
          <div className='leading-[1.85] text-[13px] py-2.5 px-4 border rounded-br-md rounded-2xl break-words whitespace-pre-wrap min-w-0 max-w-full text-ink-2 bg-surface-2/60 border-line/70'>
            <UserQuote quote={quote} />
            {message.content}
          </div>
          <div className='group-hover/msg:opacity-100 focus-within:opacity-100 duration-150 transition-opacity opacity-0 gap-0.5 items-center flex'>
            <IconButton label={tr("复制提问")} size="sm" onClick={() => onCopy?.(message)}><Copy className='size-3' /></IconButton>
            <IconButton label={tr("删除这条提问")} size="sm" disabled={disableActions} onClick={() => onDelete?.(message)}><Trash className='size-3' /></IconButton>
          </div>
        </div>
      </div>
    );
  }

  const hasAgentRun = message.actions.some((action) => action.type === "agent-run");
  const extraActions = message.actions.filter((action) => action.type !== "agent-run");
  const usage = message.usage;
  return (
    <div className={cn('min-w-0 w-full group/msg', className)}>
      <div className='min-w-0'>
        <div className='gap-2.5 items-center flex mb-2.5'>
          <span aria-hidden className='text-[12px] font-serif rounded-lg justify-center items-center shrink-0 size-6 flex text-accent bg-accent/6 border-accent/15'>
            {agentInitial(agent)}
          </span>
          <span className='tracking-wide font-medium text-[13px] font-serif text-ink'>{localizedAgentName(agent)}</span>
          {message.model ? (
            <span className='text-[10px] truncate max-w-[58%] ml-auto text-ink-3' title={message.provider ? `${message.provider} / ${message.model}` : message.model}>
              {message.model}
            </span>
          ) : null}
        </div>

        {!hasAgentRun ? (
          <ThinkingPreview text={message.reasoning ?? ""} active={streaming && !message.content} live={streaming} />
        ) : null}
        {message.content && !hasAgentRun ? (
          <Markdown text={message.content} className={cn('leading-[1.9] text-[13px] mt-1', streaming && "ai-caret")} />
        ) : null}
        {!hasAgentRun && !message.content && !streaming && message.status === "aborted" ? (
          <p className='text-[12px] mt-1 dark:text-ink-3 text-ink-4'>{tr("已停止生成")}</p>
        ) : null}

        <MessageErrorBox message={message} canRetry={canRetry} onRetry={onRetry} />

        {message.actions.filter((action) => action.type === "agent-run").map((action) => {
          const runId = (action.payload as { runId?: string })?.runId;
          if (!runId) return null;
          return (
            <AgentRunCard key={runId} runId={runId} novelId={novelId} initial={message.agentRun}
              thought={message.agentThought} liveReply={message.agentReply} streaming={streaming}
              disabled={disableActions} onContinue={onContinue} />
          );
        })}

        {extraActions.length > 0 ? (
          <div className='gap-1.5 items-center flex-wrap flex mt-2'>
            {extraActions.map((action) =>
              isBodyAction(action) ? (
                <Button key={action.id} size="sm" variant="secondary" icon={<Lightbulb className='size-3' />} onClick={() => onApplyAction?.(action)}>
                  {tr(ACTION_LABEL[action.type] ?? action.label)}
                  <span className='text-[10.5px] ml-1 dark:text-ink-3 text-ink-4'>{tr("审阅")}</span>
                </Button>
              ) : (
                <Badge key={action.id} tone="jade">{tr(ACTION_LABEL[action.type] ?? action.label ?? "待保存")}</Badge>
              ),
            )}
          </div>
        ) : null}

        <div className='gap-0.5 items-center flex-wrap flex mt-2'>
          {usage && usage.totalTokens > 0 ? (
            <div className='mr-auto'>
              <UsageIndicator iconOnly cachedInputTokens={usage.cachedInputTokens} cacheReportedInputTokens={usage.cacheReportedInputTokens}
                reportedCost={usage.reportedCost} estimatedTokens={usage.estimatedTokens} promptTokens={usage.promptTokens}
                completionTokens={usage.completionTokens} latencyMs={usage.latencyMs} price={pricing ?? { inputPerMillion: 0, outputPerMillion: 0 }} />
            </div>
          ) : (
            <span className='text-[10px] mr-auto text-ink-3'>{formatRelativeTime(message.createdAt)}</span>
          )}
          <IconButton label={tr("复制回复")} size="sm" disabled={!message.content} onClick={() => onCopy?.(message)}><Copy className='size-3.5' /></IconButton>
          {canRetry && !streaming ? (
            <IconButton label={tr("重新生成")} size="sm" onClick={() => onRetry?.(message)}><RotateCcw className='size-3.5' /></IconButton>
          ) : null}
          <IconButton label={tr("删除这条回复")} size="sm" disabled={disableActions} onClick={() => onDelete?.(message)}><Trash className='size-3.5' /></IconButton>
        </div>
      </div>
    </div>
  );
});
