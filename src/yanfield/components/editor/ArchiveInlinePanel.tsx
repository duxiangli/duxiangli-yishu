"use client";

/**
 * 写作台左栏「档案」面板
 * 顶部汇总建档状态并支持串行补齐；列表按卷分组展示章节与档案圆点；
 * 点击章节在浮窗中查看 ArchiveDetail，未建档章节可在浮窗内现场提取。
 */
import * as React from "react";
import { useT } from "@/lib/i18n";
import { toItems } from "@/lib/editor/normalize";
import { cn, formatWords, stripHtml } from "@/lib/ui/cn";
import { Button, EmptyState, Progress, Skeleton, useToast } from "@/components/ui/kit";
import { notifyDataChanged, useApi, useDataChanged } from "@/lib/client/api";
import { FloatWindow } from "./FloatWindow";
import { openReferenceWindow } from "./ReferenceWindows";
import { ArchiveDetail } from "@/components/archives/ArchiveDetail";
import { extractChapterArchive } from "@/components/archives/extract";
import { InlineError, reindexChaptersByVolume, stripChapterNumber } from "@/components/outline/form-kit";
import { Archive, AlertTriangle, FolderOpen, Info, Sparkles, Square } from "lucide-react";
import {
  ARCHIVE_STATUS_LABEL,
  CHAPTER_STATUS_LABEL,
  type Chapter,
  type StoryArchive,
  type Volume,
} from "@/lib/types";

type ShapeState = "fresh" | "stale" | "pending" | "conflict" | "none";

const MARK_DOT: Record<ShapeState, string> = {
  none: "bg-transparent border-ink-4",
  conflict: "bg-danger border-transparent",
  pending: "bg-accent border-transparent",
  stale: "bg-gold border-transparent",
  fresh: "bg-jade border-transparent",
};

const MARK_NOTE: Record<ShapeState, string> = {
  fresh: "档案最新",
  stale: "档案已过期",
  pending: "档案待确认",
  conflict: "档案有冲突待确认",
  none: "还没有档案",
};

const MARK_TEXT: Record<ShapeState, string> = {
  fresh: "text-jade",
  stale: "text-gold",
  pending: "text-accent",
  conflict: "text-danger",
  none: "text-ink-4",
};

function healthOf(doc: StoryArchive | undefined): ShapeState {
  if (!doc) return "none";
  if (doc.conflicts.length > 0) return "conflict";
  if (doc.status === "pending") return "pending";
  if (doc.status === "stale") return "stale";
  return "fresh";
}

interface ShelfGroup {
  id: string;
  name: string;
  items: Chapter[];
}

interface BatchSnapshot {
  processed: number;
  total: number;
  done: number;
  failed: number;
  currentTitle: string;
}

function shelvesOf(rows: Chapter[], volumes: Volume[], blankTitle: string, clumsyTitle: string): ShelfGroup[] {
  if (volumes.length === 0) {
    return rows.length === 0 ? [] : [{ id: "__all", name: blankTitle, items: rows }];
  }
  const sorted = [...volumes].sort((x, y) => x.orderIndex - y.orderIndex);
  const shelves = sorted.map<ShelfGroup>((tome) => ({
    id: tome.id,
    name: tome.title || blankTitle,
    items: [],
  }));
  const shelfIndex = new Map(shelves.map((shelf) => [shelf.id, shelf]));
  const leftovers: Chapter[] = [];
  for (const line of rows) {
    const shelf = line.volumeId ? shelfIndex.get(line.volumeId) : undefined;
    if (shelf) shelf.items.push(line);
    else leftovers.push(line);
  }
  const named = shelves.filter((shelf) => shelf.items.length > 0);
  return leftovers.length > 0 ? [...named, { id: "__loose", name: clumsyTitle, items: leftovers }] : named;
}

function percentText(done: number, total: number): string {
  const ratio = Math.round((done / Math.max(total, 1)) * 100);
  return `${Math.min(100, ratio)}%`;
}

function TinyAction({
  disabled,
  title,
  tone,
  icon,
  label,
  onClick,
}: {
  disabled?: boolean;
  title?: string;
  tone?: "danger";
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      title={title}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "disabled:opacity-40 transition-colors text-[11px] px-1.5 rounded gap-1 items-center shrink-0 h-6 inline-flex",
        tone === "danger"
          ? "hover:bg-danger/10 text-danger"
          : "hover:text-ink hover:bg-surface-2 text-ink-3",
      )}
    >
      {icon}
      {label}
    </button>
  );
}

function HealthPill({ color, text }: { color: string; text: string }) {
  return (
    <span className="text-[10.5px] py-px px-1.5 bg-surface-2 rounded gap-1 items-center inline-flex text-ink-2">
      <span className={cn("rounded-full size-1", color)} aria-hidden />
      {text}
    </span>
  );
}

function ChapterLine({
  line,
  doc,
  nonEmpty,
  isReady,
  isCurrent,
  onOpen,
}: {
  line: Chapter;
  doc: StoryArchive | undefined;
  nonEmpty: boolean;
  isReady: boolean;
  isCurrent: boolean;
  onOpen: (episode: Chapter) => void;
}) {
  const translate = useT();
  const mark = healthOf(doc);
  const seqNo = line.orderIndex + 1;
  const cleanTitle = stripChapterNumber(line.title);
  return (
    <li>
      <button
        type="button"
        onClick={() => onOpen(line)}
        title={translate("{status} · 点击查看档案", { status: translate(MARK_NOTE[mark]) })}
        aria-label={translate("第 {n} 章 {title}，{status}", { n: seqNo, title: cleanTitle, status: translate(MARK_NOTE[mark]) })}
        className={cn(
          "transition-colors text-left py-2 px-1.5 rounded-md gap-2 items-center w-full flex",
          "focus-visible:ring-accent/50 focus-visible:ring-2 focus-visible:outline-none hover:bg-surface-2",
          isCurrent && "bg-accent-soft/60",
        )}
      >
        <span
          className={cn(
            "border rounded-full shrink-0 size-1.5",
            isReady ? MARK_DOT[mark] : "bg-surface-3 border-transparent animate-pulse",
          )}
          aria-hidden
        />
        <span className="tabular-nums text-[11px] text-right shrink-0 w-6 text-ink-4">{seqNo}</span>
        <span className={cn("text-[13px] truncate flex-1 min-w-0", doc ? "text-ink" : "text-ink-2")}>
          {cleanTitle}
        </span>
        {doc && doc.conflicts.length > 0 ? (
          <AlertTriangle className="shrink-0 size-3 text-danger" aria-hidden />
        ) : null}
        {!nonEmpty ? <span className="text-[10.5px] shrink-0 text-ink-4">{translate("空")}</span> : null}
      </button>
    </li>
  );
}

export interface ArchiveInlinePanelProps {
  novelId: string;
  currentChapterId?: string | null;
}

export function ArchiveInlinePanel({ novelId, currentChapterId }: ArchiveInlinePanelProps) {
  const translate = useT();
  const toastBox = useToast();
  const raiseToast = toastBox.toast;
  const suffix = React.useMemo(() => `?novelId=${encodeURIComponent(novelId)}`, [novelId]);

  const chapterFeed = useApi<unknown>(`/api/chapters${suffix}`);
  const volumeFeed = useApi<unknown>(`/api/volumes${suffix}`);
  const archiveFeed = useApi<unknown>(`/api/archives${suffix}`);

  const [openedChapterId, setActiveChapterId] = React.useState<string | null>(null);
  const [docked, setDocked] = React.useState(false);
  const [extractingId, setExtractingId] = React.useState<string | null>(null);
  const [isBatching, setIsBatching] = React.useState(false);
  const [batchSnapshot, setBatchSnapshot] = React.useState<BatchSnapshot | null>(null);
  const [problemText, setProblemText] = React.useState<string | null>(null);
  const [hintClosed, setHintClosed] = React.useState(false);

  const batchHandle = React.useRef<AbortController | null>(null);
  const singleHandle = React.useRef<AbortController | null>(null);
  const mountedFlag = React.useRef(true);

  const volumeRows = React.useMemo(() => toItems<Volume>(volumeFeed.data), [volumeFeed.data]);
  const chapterRows = React.useMemo(
    () => reindexChaptersByVolume(toItems<Chapter>(chapterFeed.data), volumeRows),
    [chapterFeed.data, volumeRows],
  );
  const archiveRows = React.useMemo(() => toItems<StoryArchive>(archiveFeed.data), [archiveFeed.data]);
  const archivesLoaded = archiveFeed.data !== undefined;

  const archiveLookup = React.useMemo(() => {
    const byChapter = new Map<string, StoryArchive>();
    archiveRows.forEach((dossier) => {
      if (dossier.chapterId) byChapter.set(dossier.chapterId, dossier);
    });
    return byChapter;
  }, [archiveRows]);

  const writtenSet = React.useMemo(
    () =>
      new Set(
        chapterRows.filter((line) => stripHtml(line.content).length > 0).map((line) => line.id),
      ),
    [chapterRows],
  );

  const builtCount = chapterRows.reduce((total, line) => total + (archiveLookup.has(line.id) ? 1 : 0), 0);
  const missing = React.useMemo(
    () => chapterRows.filter((line) => !archiveLookup.has(line.id)),
    [chapterRows, archiveLookup],
  );
  const missingTextful = React.useMemo(
    () => missing.filter((line) => writtenSet.has(line.id)),
    [missing, writtenSet],
  );

  const scopedIds = new Set(chapterRows.map((line) => line.id));
  const scopedArchives = archiveRows.filter(
    (dossier) => dossier.chapterId !== null && scopedIds.has(dossier.chapterId),
  );
  const expiredTotal = scopedArchives.filter((dossier) => dossier.status === "stale").length;
  const pendingTotal = scopedArchives.filter((dossier) => dossier.status === "pending").length;
  const conflictTotal = scopedArchives.filter((dossier) => dossier.conflicts.length > 0).length;
  const attentionTotal = expiredTotal + pendingTotal + conflictTotal;

  const shelves = React.useMemo(
    () => shelvesOf(chapterRows, volumeRows, translate("未命名卷"), translate("未分卷")),
    [chapterRows, volumeRows, translate],
  );
  const shelfList = shelves.map((shelf) =>
    shelf.id === "__loose" ? { ...shelf, name: translate("未分卷") } : shelf,
  );

  const loadingList = chapterFeed.loading && chapterFeed.data === undefined;
  const chaptersError = chapterFeed.error && chapterFeed.data === undefined ? chapterFeed.error : null;
  const archivesError = archiveFeed.error && archiveFeed.data === undefined ? archiveFeed.error : null;
  const canBatchRun = !loadingList && archivesLoaded && missing.length > 0;

  const openedChapter = openedChapterId
    ? chapterRows.find((line) => line.id === openedChapterId) ?? null
    : null;
  const openedArchive = openedChapter ? archiveLookup.get(openedChapter.id) : undefined;
  const openedHasText = openedChapter ? writtenSet.has(openedChapter.id) : false;
  const openedBusy = openedChapter !== null && extractingId === openedChapter.id;
  const openedMark = healthOf(openedArchive);

  const reloadArchives = React.useCallback(() => {
    void archiveFeed.refresh();
  }, [archiveFeed.refresh]);

  const reloadAll = React.useCallback(() => {
    void chapterFeed.refresh();
    void volumeFeed.refresh();
    void archiveFeed.refresh();
  }, [chapterFeed.refresh, volumeFeed.refresh, archiveFeed.refresh]);

  useDataChanged(reloadAll);

  React.useEffect(() => {
    mountedFlag.current = true;
    return () => {
      mountedFlag.current = false;
    };
  }, []);

  React.useEffect(() => {
    setActiveChapterId(null);
    setDocked(false);
    setExtractingId(null);
    setProblemText(null);
    return () => {
      batchHandle.current?.abort();
      batchHandle.current = null;
      singleHandle.current?.abort();
      singleHandle.current = null;
    };
  }, [novelId]);

  const dropSingle = () => {
    if (!singleHandle.current) return;
    singleHandle.current.abort();
    singleHandle.current = null;
  };

  const openChapter = (episode: Chapter) => {
    dropSingle();
    setExtractingId(null);
    setProblemText(null);
    setActiveChapterId(episode.id);
    setDocked(false);
  };

  const closeFloat = () => {
    dropSingle();
    setActiveChapterId(null);
    setExtractingId(null);
    setProblemText(null);
  };

  const extractCurrent = async () => {
    if (!openedChapter || openedBusy || singleHandle.current) return;
    if (!openedHasText) {
      raiseToast({ title: translate("本章还没有正文"), description: translate("先写一点正文，再提取档案。"), tone: "error" });
      return;
    }
    if (isBatching) {
      raiseToast({
        title: translate("正在补齐缺失档案"),
        description: translate("等补齐结束或先中止，再单独提取本章。"),
        tone: "default",
      });
      return;
    }
    const abortCtl = new AbortController();
    singleHandle.current = abortCtl;
    setExtractingId(openedChapter.id);
    setProblemText(null);
    try {
      const outcome = await extractChapterArchive({
        novelId,
        chapterId: openedChapter.id,
        signal: abortCtl.signal,
      });
      if (outcome.ok) {
        if (mountedFlag.current) {
          const discrepancies = outcome.newConflicts ?? 0;
          const description = outcome.preservedManual
            ? discrepancies > 0
              ? translate("发现 {n} 处档案与正文不一致。若档案校订正确，请同步修改正文。", {
                  n: discrepancies,
                  count: discrepancies,
                })
              : translate("只补充了正文里的新事实。若校订了事实，请同步修改正文。")
            : openedChapter.title;
          raiseToast({
            title: outcome.preservedManual ? translate("档案已更新，保留了你的手动修改") : translate("档案已提取"),
            description,
            tone: discrepancies > 0 ? "default" : "success",
          });
        }
        await archiveFeed.refresh();
        notifyDataChanged("archives");
      } else if (outcome.error !== "已中止" && mountedFlag.current) {
        setProblemText(outcome.error ?? translate("提取失败"));
      }
    } catch (failure) {
      if (mountedFlag.current) {
        const text = failure instanceof Error ? failure.message : translate("提取档案时发生错误");
        setProblemText(text);
        raiseToast({ title: translate("提取档案失败"), description: text, tone: "error" });
      }
    } finally {
      if (singleHandle.current === abortCtl) {
        singleHandle.current = null;
        setExtractingId(null);
      }
    }
  };

  const runBatch = async () => {
    if (isBatching || batchHandle.current) return;
    if (missing.length === 0) {
      raiseToast({ title: translate("全书档案都已建好"), tone: "success" });
      return;
    }
    if (missingTextful.length === 0) {
      raiseToast({
        title: translate("没有可补建的正文"),
        description: translate("剩余缺失章节都还没有正文，写完再补齐。"),
        tone: "default",
      });
      return;
    }
    const abortCtl = new AbortController();
    batchHandle.current = abortCtl;
    setIsBatching(true);
    setProblemText(null);
    const pendingLines = missingTextful;
    const counter = { processed: 0, success: 0, failed: 0, keptManual: 0, conflicts: 0 };
    try {
      for (const line of pendingLines) {
        if (abortCtl.signal.aborted) break;
        counter.processed += 1;
        setBatchSnapshot({
          processed: counter.processed,
          total: pendingLines.length,
          done: counter.success,
          failed: counter.failed,
          currentTitle: line.title || translate("未命名章节"),
        });
        const outcome = await extractChapterArchive({
          novelId,
          chapterId: line.id,
          signal: abortCtl.signal,
        });
        if (outcome.ok) {
          counter.success += 1;
          if (outcome.preservedManual) counter.keptManual += 1;
          counter.conflicts += outcome.newConflicts ?? 0;
        } else if (outcome.error !== "已中止") {
          counter.failed += 1;
        }
        await archiveFeed.refresh();
      }
    } catch (failure) {
      counter.failed += 1;
      if (mountedFlag.current) {
        setProblemText(failure instanceof Error ? failure.message : translate("补齐档案时发生错误"));
      }
    } finally {
      const cancelled = abortCtl.signal.aborted;
      if (batchHandle.current === abortCtl) batchHandle.current = null;
      setIsBatching(false);
      setBatchSnapshot(null);
      if (counter.success > 0) {
        notifyDataChanged("archives");
        await archiveFeed.refresh();
      }
      if (mountedFlag.current) {
        if (cancelled) {
          raiseToast({
            title: translate("已中止补齐"),
            description: translate("本次完成 {done} 章，失败 {failed} 章。", {
              done: counter.success,
              failed: counter.failed,
            }),
            tone: "default",
          });
        } else if (counter.success === 0 && counter.failed === 0) {
          raiseToast({ title: translate("没有需要补建的档案"), tone: "default" });
        } else {
          const notes = [
            counter.failed > 0
              ? translate("成功 {done} 章，失败 {failed} 章。", { done: counter.success, failed: counter.failed })
              : translate("成功 {done} 章。", { done: counter.success, count: counter.success }),
            counter.keptManual > 0
              ? translate("其中 {n} 章保留了手动校订。", { n: counter.keptManual, count: counter.keptManual })
              : "",
            counter.conflicts > 0
              ? translate("发现 {n} 处档案与正文不一致，请同步修改正文。", {
                  n: counter.conflicts,
                  count: counter.conflicts,
                })
              : "",
          ];
          raiseToast({
            title: translate("补齐完成"),
            description: notes.filter((line) => line.length > 0).join(" "),
            tone: counter.failed > 0 ? "error" : counter.conflicts > 0 ? "default" : "success",
          });
        }
      }
    }
  };

  const stopBatch = () => {
    batchHandle.current?.abort();
    batchHandle.current = null;
  };

  const floatTitle = openedChapter
    ? translate("第 {n} 章 · {title}", {
        n: openedChapter.orderIndex + 1,
        title: stripChapterNumber(openedChapter.title),
      })
    : translate("档案");

  const floatFooter = openedChapter ? (
    <div className="text-[11px] gap-2 justify-between items-center flex text-ink-3">
      <span className="truncate min-w-0">
        {translate("{words} 字", { words: formatWords(openedChapter.wordCount) })} ·{" "}
        {translate(CHAPTER_STATUS_LABEL[openedChapter.status] ?? "草稿")}
      </span>
      {openedArchive ? (
        <span className={cn("shrink-0", MARK_TEXT[openedMark])}>
          {translate(ARCHIVE_STATUS_LABEL[openedArchive.status] ?? "最新")}
          {openedArchive.conflicts.length > 0
            ? ` · ${translate("冲突 {n}", {
                n: openedArchive.conflicts.length,
                count: openedArchive.conflicts.length,
              })}`
            : ""}
        </span>
      ) : (
        <span className="shrink-0 text-ink-4">{translate("未建档")}</span>
      )}
    </div>
  ) : null;

  const floatBody = openedChapter ? (
    openedArchive ? (
      <div className="py-4 px-5">
        <ArchiveDetail
          inFloat
          novelId={novelId}
          archive={openedArchive}
          chapter={openedChapter}
          chapterNo={openedChapter.orderIndex + 1}
          onChanged={reloadArchives}
        />
      </div>
    ) : (
      <div className="p-4">
        <EmptyState
          className="py-4 px-0"
          icon={<Archive className="size-5" />}
          title={translate("这一章还没有档案")}
          description={
            openedHasText
              ? translate("从本章正文提取事实档案，供后续章节保持前后一致。")
              : translate("本章还没有正文，先写一点内容再提取档案。")
          }
          action={
            <Button
              variant="secondary"
              size="sm"
              icon={<Sparkles className="size-3.5" />}
              loading={openedBusy}
              disabled={!openedHasText || isBatching}
              onClick={() => void extractCurrent()}
            >
              {openedBusy ? translate("提取中…") : translate("提取本章档案")}
            </Button>
          }
        />
        {openedBusy ? (
          <p className="text-[11px] text-center mt-1 text-ink-3">
            {translate("AI 正在按本章正文提取，可能需要几十秒。")}
          </p>
        ) : null}
        {problemText ? <InlineError message={problemText} onRetry={() => void extractCurrent()} /> : null}
        {isBatching ? (
          <p className="text-[11px] mt-2 text-ink-3">
            {translate("正在补齐缺失档案，可等结束或先中止，再单独提取本章。")}
          </p>
        ) : null}
      </div>
    )
  ) : null;

  const statusPills = [
    { key: "stale", color: "bg-gold", text: translate("已过期 {n}", { n: expiredTotal }), count: expiredTotal },
    { key: "pending", color: "bg-accent", text: translate("待确认 {n}", { n: pendingTotal }), count: pendingTotal },
    {
      key: "conflict",
      color: "bg-danger",
      text: translate("冲突 {n}", { n: conflictTotal, count: conflictTotal }),
      count: conflictTotal,
    },
  ].filter((item) => item.count > 0);

  const headline =
    loadingList || (archiveFeed.loading && !archivesLoaded)
      ? translate("加载档案中…")
      : !archivesLoaded
        ? translate("已建档 — 章 · 待提取 — 章")
        : null;

  return (
    <div className="flex-col min-w-0 w-full min-h-0 h-full flex">
      <div className="border-line border-b shrink-0">
        <div className="pt-2 pb-1.5 px-3 gap-y-1 gap-x-2 justify-between items-center flex-wrap flex">
          <p className="leading-5 text-[11.5px] min-w-0 text-ink-3">
            <Archive className="-translate-y-px size-3.5 inline mr-1 text-ink-4" aria-hidden />
            {headline ?? (
              <>
                <span className="tabular-nums font-medium text-ink">{builtCount}</span>{" "}
                {translate("章已建档", { count: builtCount })}
                <span className="px-1 text-ink-4">·</span>
                <span className="tabular-nums font-medium text-ink">{missing.length}</span>{" "}
                {translate("章待提取", { count: missing.length })}
              </>
            )}
          </p>
          <TinyAction
            disabled={!currentChapterId}
            icon={<Archive className="size-3" aria-hidden />}
            label={translate("撕离")}
            onClick={() => {
              if (!currentChapterId) return;
              openReferenceWindow({
                id: `dossier:${currentChapterId}`,
                kind: "archive",
                novelId,
                targetId: currentChapterId,
                title: translate("档案参考"),
              });
            }}
          />
          {isBatching ? (
            <TinyAction
              tone="danger"
              icon={<Square className="size-2.5" aria-hidden />}
              label={translate("中止")}
              onClick={stopBatch}
            />
          ) : (
            <TinyAction
              disabled={!canBatchRun}
              title={translate("为所有还没建档的章节提取档案")}
              icon={<Sparkles className="size-3" aria-hidden />}
              label={translate("补齐缺失")}
              onClick={() => void runBatch()}
            />
          )}
        </div>

        {archivesLoaded && attentionTotal > 0 ? (
          <div className="pb-1.5 px-3 gap-1 items-center flex-wrap flex">
            {statusPills.map((pill) => (
              <HealthPill key={pill.key} color={pill.color} text={pill.text} />
            ))}
          </div>
        ) : null}

        {isBatching && batchSnapshot ? (
          <div className="pb-2 px-3">
            <p className="text-[11px] gap-1.5 items-center flex text-ink-3">
              <span className="bg-accent rounded-full animate-pulse shrink-0 size-1.5" aria-hidden />
              <span className="truncate flex-1 min-w-0">
                {translate("提取中 {n}/{total} · {title}", {
                  n: batchSnapshot.processed,
                  total: batchSnapshot.total,
                  title: batchSnapshot.currentTitle,
                })}
              </span>
              {batchSnapshot.done > 0 ? (
                <span className="tabular-nums shrink-0 text-jade">{translate("成功 {n}", { n: batchSnapshot.done })}</span>
              ) : null}
              {batchSnapshot.failed > 0 ? (
                <span className="tabular-nums shrink-0 text-danger">
                  {translate("失败 {n}", { n: batchSnapshot.failed })}
                </span>
              ) : null}
            </p>
            <Progress
              value={batchSnapshot.processed}
              max={Math.max(batchSnapshot.total, 1)}
              tone="accent"
              className="h-0.5 mt-1"
            />
          </div>
        ) : null}

        {builtCount > 0 || isBatching ? (
          <div className="w-full h-0.5 bg-surface-2" aria-hidden>
            <div
              className="duration-300 transition-[width] h-full bg-jade"
              style={{ width: percentText(builtCount, chapterRows.length) }}
            />
          </div>
        ) : null}
      </div>

      <div className="py-3 px-1.5 overflow-y-auto flex-1 min-h-0 scroll-thin">
        {chaptersError ? (
          <InlineError
            message={translate("章节加载失败：{error}", { error: chaptersError })}
            onRetry={() => void chapterFeed.refresh()}
          />
        ) : loadingList ? (
          <div className="py-1 px-0.5 space-y-1.5">
            {[0, 1, 2, 3, 4, 5].map((slot) => (
              <Skeleton key={slot} className={slot % 3 === 2 ? "h-8 w-4/5" : "h-8 w-full"} />
            ))}
          </div>
        ) : chapterRows.length === 0 ? (
          <EmptyState
            className="py-8 px-2"
            icon={<Archive className="size-5" />}
            title={translate("还没有章节")}
            description={translate("先在目录里建章节并写正文，这里会按卷列出每章的档案状态。")}
          />
        ) : (
          <div className="space-y-3">
            {archiveRows.length === 0 && !hintClosed ? (
              <div className="leading-relaxed text-[11px] py-2.5 px-3 border-line border rounded-md mx-0.5 text-ink-3 bg-surface-2/50">
                <p className="font-medium text-[11.5px] gap-1.5 items-center flex mb-1 text-ink-2">
                  <Info className="shrink-0 size-3.5 text-ink-4" aria-hidden />
                  {translate("档案是什么")}
                </p>
                <p>
                  {translate("每章留一份事实底稿：摘要、人物与地点状态、设定变动。AI 续写前先读它，正文改动后会标「已过期」。")}
                </p>
                <button
                  type="button"
                  className="transition-colors text-[11px] mt-1.5 hover:text-ink text-accent"
                  onClick={() => setHintClosed(true)}
                >
                  {translate("知道了")}
                </button>
              </div>
            ) : null}

            {archivesError ? (
              <InlineError
                message={translate("档案列表加载失败：{error}", { error: archivesError })}
                onRetry={() => void archiveFeed.refresh()}
              />
            ) : null}

            {shelfList.map((shelf) => (
              <section key={shelf.id}>
                {shelf.name ? (
                  <div className="font-medium text-[11.5px] pt-3 pb-1.5 px-1.5 gap-1.5 items-center flex text-ink-3">
                    <FolderOpen className="shrink-0 size-3" aria-hidden />
                    <span className="truncate min-w-0">{shelf.name}</span>
                    <span className="tabular-nums shrink-0 ml-auto text-ink-4">{shelf.items.length}</span>
                  </div>
                ) : null}
                <ul>
                  {shelf.items.map((line) => (
                    <ChapterLine
                      key={line.id}
                      line={line}
                      doc={archiveLookup.get(line.id)}
                      nonEmpty={writtenSet.has(line.id)}
                      isReady={archivesLoaded}
                      isCurrent={openedChapterId === line.id}
                      onOpen={openChapter}
                    />
                  ))}
                </ul>
              </section>
            ))}
          </div>
        )}
      </div>

      <FloatWindow
        open={openedChapter !== null}
        title={floatTitle}
        minimized={docked}
        onMinimizedChange={setDocked}
        onClose={closeFloat}
        footer={floatFooter}
      >
        {floatBody}
      </FloatWindow>
    </div>
  );
}
