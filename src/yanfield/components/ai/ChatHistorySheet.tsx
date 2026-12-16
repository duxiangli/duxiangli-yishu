"use client";

import { CircleAlert, MessagesSquare, Plus, RefreshCw, Trash } from "lucide-react";
import { localizedAgentName } from "@/lib/ai/agent-display";
import type { AgentId, ChatSession } from "@/lib/types";
import { apiDelete, apiGet, apiPost, notifyDataChanged } from "@/lib/client/api";
import { Button, ConfirmDialog, EmptyState, IconButton, Sheet, Skeleton, useToast } from "@/components/ui/kit";
import { cn, formatRelativeTime } from "@/lib/ui/cn";
import { useT } from "@/lib/i18n";
import { resolveAgent } from "./utils";
import * as React from "react";

export interface ChatHistorySheetProps {
  open: boolean; onClose: () => void; novelId: string;
  activeSessionId?: string | null; busySessionId?: string | null;
  defaultAgentId: AgentId; maxTabsReached?: boolean;
  onOpenSession: (record: ChatSession) => void;
  onCreateSession: (record: ChatSession | null) => void;
  onDeleted?: (sessionId: string) => void;
}

function readSessions(payload: unknown): ChatSession[] {
  let list: unknown[] = [];
  if (Array.isArray(payload)) list = payload;
  else if (payload && typeof payload === "object" && Array.isArray((payload as { items?: unknown[] }).items)) {
    list = (payload as { items: unknown[] }).items;
  }
  return list.filter((row): row is ChatSession => Boolean(row) && typeof row === "object" && "id" in (row as object));
}

function HistoryRow({ record, active, busy, locked, onOpen, onDelete }: {
  record: ChatSession; active: boolean; busy: boolean; locked: boolean;
  onOpen: () => void; onDelete: () => void;
}) {
  const tr = useT();
  const agent = resolveAgent(record.agentId);
  return (
    <div className={cn(
      'duration-150 transition-colors py-3 px-3 border rounded-lg gap-2 items-center flex group',
      active ? 'bg-accent-soft border-accent/30' : 'hover:bg-surface-2 bg-surface border-line',
    )}>
      <button type="button" onClick={onOpen} className='focus-visible:outline-none text-left flex-1 min-w-0'>
        <span className='block'>
          <span className='leading-5 font-medium text-[13px] break-words line-clamp-2 text-ink'>
            {record.title || tr("未命名会话")}
          </span>
        </span>
        <span className='text-[11px] gap-1.5 items-center min-w-0 flex mt-2 text-ink-3'>
          <span className='truncate'>{localizedAgentName(agent)}</span>
          <span>·</span>
          <span className='whitespace-nowrap shrink-0'>{formatRelativeTime(record.updatedAt)}</span>
          {active ? (
            <span className='text-[10px] py-0.5 px-1.5 rounded whitespace-nowrap shrink-0 ml-auto text-accent bg-accent/10'>
              {tr("当前")}
            </span>
          ) : null}
        </span>
      </button>
      <IconButton
        label={busy ? tr("请先停止此会话的生成，再删除") : tr("删除会话")}
        size="sm"
        disabled={busy}
        className='focus-visible:opacity-100 group-hover:opacity-100 transition-opacity opacity-50 shrink-0 hover:text-danger text-ink-4'
        onClick={onDelete}
      >
        <Trash className='size-3.5' />
      </IconButton>
    </div>
  );
}

export function ChatHistorySheet({
  open, onClose: dismiss, novelId: bookId, activeSessionId: highlightId, busySessionId: sendingId,
  defaultAgentId: newAgentId, maxTabsReached: limitReached = false, onOpenSession: openStored,
  onCreateSession: registerSession, onDeleted: afterDeleted,
}: ChatHistorySheetProps) {
  const tr = useT();
  const toaster = useToast();
  const [historyRows, setHistoryRows] = React.useState<ChatSession[]>([]);
  const [listBusy, setListBusy] = React.useState(false);
  const [failureText, setFailureText] = React.useState<string | null>(null);
  const [starting, setStarting] = React.useState(false);
  const [deleteTarget, setDeleteTarget] = React.useState<ChatSession | null>(null);
  const [removing, setRemoving] = React.useState(false);

  const refreshSessions = React.useCallback(async () => {
    if (!bookId) return;
    setListBusy(true);
    setFailureText(null);
    try {
      const payload = await apiGet<unknown>(`/api/chat/historyRows?bookId=${encodeURIComponent(bookId)}`);
      setHistoryRows(readSessions(payload));
    } catch (failure) {
      setFailureText(failure instanceof Error ? failure.message : tr("会话列表加载失败"));
    } finally {
      setListBusy(false);
    }
  }, [bookId, tr]);

  React.useEffect(() => {
    if (open) void refreshSessions();
  }, [open, refreshSessions]);

  const createSession = async () => {
    if (starting || limitReached) return;
    setStarting(true);
    try {
      const created = await apiPost<ChatSession>("/api/chat/historyRows", { bookId, agentId: newAgentId });
      notifyDataChanged("chat-historyRows");
      dismiss();
      registerSession(created?.id ? created : null);
    } catch (failure) {
      toaster.toast({
        title: tr("已新开本地会话"),
        description: failure instanceof Error ? failure.message : tr("云端会话暂不可用"),
        tone: "default",
      });
      dismiss();
      registerSession(null);
    } finally {
      setStarting(false);
    }
  };

  const confirmRemoval = async () => {
    if (!deleteTarget || removing) return;
    setRemoving(true);
    const targetId = deleteTarget.id;
    try {
      await apiDelete(`/api/chat/historyRows/${encodeURIComponent(targetId)}?bookId=${encodeURIComponent(bookId)}`);
      notifyDataChanged("chat-historyRows");
      setHistoryRows((previous) => previous.filter((entry) => entry.id !== targetId));
      afterDeleted?.(targetId);
      setDeleteTarget(null);
      toaster.toast({ title: tr("会话已删除"), tone: "success" });
    } catch (failure) {
      toaster.toast({
        title: tr("删除失败"),
        description: failure instanceof Error ? failure.message : tr("请稍后重试"),
        tone: "error",
      });
    } finally {
      setRemoving(false);
    }
  };

  const sheetFooter = (
    <div className='gap-2 justify-between items-center flex'>
      <span className='text-[11px] text-ink-4'>
        {limitReached ? tr("已打开 3 个会话，请先关闭一个") : tr("共 {count} 个会话", { count: historyRows.length })}
      </span>
      <Button variant="primary" size="sm" icon={<Plus className='size-3.5' />} loading={starting} disabled={limitReached} onClick={() => void createSession()}>
        {tr("新建会话")}
      </Button>
    </div>
  );

  return (
    <>
      <Sheet open={open} onClose={dismiss} title={tr("会话历史")} width={400} footer={sheetFooter}>
        <div className='p-3'>
          {listBusy ? (
            <div className='gap-2 flex-col flex'>
              {[0, 1, 2, 3].map((slot) => <Skeleton key={slot} className='w-full h-14' />)}
            </div>
          ) : failureText ? (
            <div className='text-center py-4 px-3 border rounded-md gap-2 items-center flex-col flex bg-danger/10 border-danger/25'>
              <CircleAlert className='size-4 text-danger' />
              <p className='text-[12px] text-danger'>{failureText}</p>
              <Button size="sm" variant="secondary" icon={<RefreshCw className='size-3' />} onClick={() => void refreshSessions()}>
                {tr("重新加载")}
              </Button>
            </div>
          ) : historyRows.length === 0 ? (
            <EmptyState icon={<MessagesSquare className='size-5' />} title={tr("还没有历史会话")}
              description={tr("新建一个会话，或直接在 AI 面板里提问（首次发送会自动创建会话）。")}
              action={
                <Button size="sm" variant="primary" icon={<Plus className='size-3.5' />} loading={starting} disabled={limitReached} onClick={() => void createSession()}>
                  {tr("新建会话")}
                </Button>
              } />
          ) : (
            <div className='gap-1.5 flex-col flex'>
              {historyRows.map((record) => (
                <HistoryRow key={record.id} record={record} active={record.id === highlightId}
                  busy={record.id === sendingId} locked={Boolean(deleteTarget)}
                  onOpen={() => { openStored(record); dismiss(); }}
                  onDelete={() => setDeleteTarget(record)} />
              ))}
            </div>
          )}
        </div>
      </Sheet>

      <ConfirmDialog open={deleteTarget !== null} title={tr("删除会话")}
        description={deleteTarget ? tr("将删除「{title}」及其历史消息，删除后不可恢复。", { title: deleteTarget.title || tr("未命名会话") }) : undefined}
        confirmText={tr("删除")} danger loading={removing}
        onConfirm={() => void confirmRemoval()} onClose={() => setDeleteTarget(null)} />
    </>
  );
}
