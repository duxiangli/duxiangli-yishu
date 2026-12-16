"use client";

import * as React from "react";
import { Button, ConfirmDialog, Dialog, Spinner } from "@/components/ui/kit";
import type { ChapterVersion, ChapterVersionSummary } from "@/lib/chapter-version";
import { apiDelete, useApi } from "@/lib/client/api";
import { useT } from "@/lib/i18n";
import { cn, formatDateTime, stripHtml } from "@/lib/ui/cn";

interface ChapterHistoryProps {
  readonly chapterId: string;
  readonly onClose: () => void;
  readonly onCreate: () => Promise<ChapterVersionSummary>;
  readonly onRestore: (versionId: string) => Promise<void>;
}

type ConfirmKind = "restore" | "delete";

interface HistoryDialogState {
  pickedId: string | null;
  confirmKind: ConfirmKind | null;
  busy: boolean;
  errorText: string | null;
  noticeText: string | null;
}

type HistoryDialogAction =
  | { type: "pick"; id: string }
  | { type: "ask"; kind: ConfirmKind }
  | { type: "dismiss-confirm" }
  | { type: "begin" }
  | { type: "succeed"; text: string }
  | { type: "fail"; text: string }
  | { type: "finish" };

const INITIAL_DIALOG_STATE: HistoryDialogState = {
  pickedId: null,
  confirmKind: null,
  busy: false,
  errorText: null,
  noticeText: null,
};

function dialogStateReducer(state: HistoryDialogState, action: HistoryDialogAction): HistoryDialogState {
  switch (action.type) {
    case "pick":
      return { ...state, pickedId: action.id };
    case "ask":
      return { ...state, confirmKind: action.kind };
    case "dismiss-confirm":
      return { ...state, confirmKind: null };
    case "begin":
      return { ...state, busy: true, errorText: null, noticeText: null };
    case "succeed":
      return { ...state, noticeText: action.text };
    case "fail":
      return { ...state, errorText: action.text };
    case "finish":
      return { ...state, confirmKind: null, busy: false };
    default:
      return state;
  }
}

function sourceLabelKey(source: ChapterVersionSummary["source"]): string {
  return source === "manual" ? "手动快照" : "恢复前快照";
}

interface VersionListRowProps {
  readonly item: ChapterVersionSummary;
  readonly selected: boolean;
  readonly disabled: boolean;
  readonly onPick: () => void;
}

function VersionListRow({ item, selected, disabled, onPick }: VersionListRowProps) {
  const translate = useT();
  const rowClass = cn(
    "h-auto w-full flex-col items-start gap-1 px-3 py-2 text-start",
    selected && "bg-surface-2",
  );
  return (
    <li>
      <Button
        variant="ghost"
        disabled={disabled}
        aria-pressed={selected}
        className={rowClass}
        onClick={onPick}
      >
        <span>{formatDateTime(item.createdAt)}</span>
        <span className="text-xs text-ink-3">
          {translate(sourceLabelKey(item.source))} · {translate("字数 {count}", { count: item.wordCount })}
        </span>
      </Button>
    </li>
  );
}

interface VersionPreviewPaneProps {
  readonly heading: string;
  readonly loading: boolean;
  readonly errorText: string | null;
  readonly version: ChapterVersion | undefined;
  readonly emptyText: string;
}

function VersionPreviewPane({ heading, loading, errorText, version, emptyText }: VersionPreviewPaneProps) {
  return (
    <div className="rounded-md border border-line bg-paper px-4 py-3 min-w-0">
      <h3 className="text-sm font-semibold text-ink break-words">{heading}</h3>
      {errorText ? (
        <p role="alert" className="mt-3 text-sm text-danger">
          {errorText}
        </p>
      ) : null}
      {version ? (
        <p className="mt-3 text-sm leading-relaxed text-ink-2 whitespace-pre-wrap break-words">
          {stripHtml(version.content) || emptyText}
        </p>
      ) : loading ? (
        <Spinner />
      ) : null}
    </div>
  );
}

export function ChapterHistory({ chapterId, onClose, onCreate, onRestore }: ChapterHistoryProps) {
  const tr = useT();
  const endpoint = `/api/chapters/${chapterId}/versions`;
  const versionsApi = useApi<{ items: ChapterVersionSummary[] }>(endpoint);
  const [dialog, dispatchDialog] = React.useReducer(dialogStateReducer, INITIAL_DIALOG_STATE);
  const items = versionsApi.data?.items ?? [];
  const active = items.find((item) => item.id === dialog.pickedId) ?? items[0];
  const previewApi = useApi<ChapterVersion>(active ? `${endpoint}/${active.id}` : null);
  const preview = previewApi.data?.id === active?.id ? previewApi.data : undefined;

  async function runOperation(operation: () => Promise<void>, doneText: string): Promise<void> {
    dispatchDialog({ type: "begin" });
    try {
      await operation();
      dispatchDialog({ type: "succeed", text: doneText });
      await versionsApi.refresh();
    } catch (cause) {
      dispatchDialog({
        type: "fail",
        text: cause instanceof Error ? cause.message : tr("请稍后重试。"),
      });
    } finally {
      dispatchDialog({ type: "finish" });
    }
  }

  const restoring = dialog.confirmKind === "restore";
  const closeIfIdle = () => {
    if (!dialog.busy) onClose();
  };
  const alertText = dialog.errorText ?? versionsApi.error;
  const canActOnVersion = Boolean(preview) && !dialog.busy;

  const dialogFooter = (
    <>
      <Button variant="ghost" disabled={!canActOnVersion} onClick={() => dispatchDialog({ type: "ask", kind: "delete" })}>
        {tr("删除此版本")}
      </Button>
      <Button variant="secondary" disabled={!canActOnVersion} onClick={() => dispatchDialog({ type: "ask", kind: "restore" })}>
        {tr("恢复此版本")}
      </Button>
      <Button
        variant="primary"
        disabled={dialog.busy}
        onClick={() => void runOperation(async () => {
          const saved = await onCreate();
          dispatchDialog({ type: "pick", id: saved.id });
        }, tr("已保存版本快照"))}
      >
        {tr("保存版本快照")}
      </Button>
    </>
  );

  const listPane = (
    <ul className="scroll-thin min-w-0 space-y-1 overflow-y-auto sm:max-h-[45vh]">
      {items.map((item) => (
        <VersionListRow
          key={item.id}
          item={item}
          selected={item.id === active?.id}
          disabled={dialog.busy}
          onPick={() => dispatchDialog({ type: "pick", id: item.id })}
        />
      ))}
    </ul>
  );

  return (
    <>
      <Dialog
        open
        width={740}
        title={tr("章节版本历史")}
        description={tr("保存当前正文的快照，或预览并恢复以前的正文。")}
        onClose={closeIfIdle}
        footer={dialogFooter}
      >
        {alertText ? (
          <p role="alert" className="mb-3 text-sm text-danger">
            {alertText}
          </p>
        ) : null}
        {dialog.noticeText ? (
          <p role="status" className="mb-3 text-sm text-ink-2">
            {dialog.noticeText}
          </p>
        ) : null}
        {versionsApi.loading && !versionsApi.data ? <Spinner /> : null}
        {items.length === 0 ? (
          <p className="text-sm text-ink-3">{tr("这章还没有版本快照。")}</p>
        ) : null}
        {active ? (
          <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
            {listPane}
            <VersionPreviewPane
              heading={active.chapterTitle}
              loading={previewApi.loading}
              errorText={previewApi.error}
              version={preview}
              emptyText={tr("此版本没有正文。")}
            />
          </div>
        ) : null}
      </Dialog>
      <ConfirmDialog
        open={dialog.confirmKind !== null}
        title={tr(restoring ? "恢复这份正文？" : "删除这份版本？")}
        description={tr(restoring
          ? "当前正文会先另存为快照，再替换为所选版本的正文。"
          : "这份快照将被永久删除。")}
        confirmText={tr(restoring ? "恢复此版本" : "删除此版本")}
        danger={!restoring}
        loading={dialog.busy}
        onClose={closeIfIdle}
        onConfirm={() => {
          if (!preview || dialog.busy) return;
          const operation = restoring
            ? () => onRestore(preview.id)
            : async () => {
                await apiDelete(`${endpoint}/${preview.id}`);
              };
          void runOperation(operation, tr(restoring ? "已恢复正文版本" : "已删除版本快照"));
        }}
      />
    </>
  );
}
