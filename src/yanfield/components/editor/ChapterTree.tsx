"use client";

import * as React from "react";
import { STATUS_DOT_CLASS } from "./StatusMenu";
import { PromptDialog } from "./PromptDialog";
import { ImportDialog } from "@/components/import/ImportDialog";
import { useT } from "@/lib/i18n";
import { sameListOrderIndex } from "@/lib/editor/reorder";
import { volumeWordCount, type NovelTree, type TreeActions, type TreeVolume } from "@/lib/editor/types";
import { cn, formatWords } from "@/lib/ui/cn";
import { useLocalStorageState } from "@/lib/ui/hooks";
import { Button, ConfirmDialog, Dropdown, EmptyState, IconButton, Skeleton, type DropdownItem } from "@/components/ui/kit";
import { CHAPTER_STATUS_LABEL, type Chapter, type MemoryChapterState } from "@/lib/types";
import {
  Upload,
  Trash2,
  Plus,
  Pencil,
  MoreHorizontal,
  GripVertical,
  FolderPlus,
  FolderOpen,
  FileText,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
} from "lucide-react";

export type ChapterMemoryStateMap = Record<
  string,
  { state: MemoryChapterState; dirtyReason?: string | null }
>;

interface ChapterTreeProps {
  actions: TreeActions;
  onSelectChapter: (chapterId: string) => void;
  novelId: string;
  currentVolumeId?: string | null;
  currentChapterId: string | null;
  tree: NovelTree | null;
  loading: boolean;
  memoryStates?: ChapterMemoryStateMap;
  onOpenMemoryReview?: (chapterId: string) => void;
}

type PromptIntent =
  | { mode: "addVolume" }
  | { mode: "nameVolume"; vol: TreeVolume }
  | { mode: "addChapter"; vol: TreeVolume | null }
  | { mode: "nameChapter"; chap: Chapter };

type ConfirmIntent =
  | { mode: "removeVolume"; vol: TreeVolume }
  | { mode: "removeChapter"; chap: Chapter };

type DragPayload =
  | { type: "volume"; id: string }
  | { type: "chapter"; id: string; volumeId: string | null };

type DropPoint =
  | { type: "volume"; insertAt: number }
  | { type: "chapter"; volumeId: string | null; insertAt: number };

/** 触屏没有 HTML5 拖拽，用指针下的 data-drop 行计算插入点。 */
type SpanPointer = React.PointerEvent<HTMLSpanElement>;

type RowDragEvent = React.DragEvent;

function resolveTouchTarget(
  x: number,
  y: number,
  dragged: DragPayload | null,
  origin?: Element | null,
): DropPoint | null {
  if (!dragged || typeof document === "undefined") return null;
  // 目录树挂在 shadow root 里：document.elementFromPoint 只会返回 shadow host，
  // 必须先在事件节点所属的 root 上取元素，否则触屏拖拽永远命中不到 [data-drop] 行。
  const scope = origin?.getRootNode?.() as Document | ShadowRoot | undefined;
  const landed =
    scope && typeof (scope as ShadowRoot).elementFromPoint === "function"
      ? (scope as ShadowRoot).elementFromPoint(x, y)
      : document.elementFromPoint(x, y);
  const marker = landed?.closest("[data-drop]");
  if (!(marker instanceof HTMLElement)) return null;
  const slot = Number(marker.dataset.slot ?? "0");
  const bounds = marker.getBoundingClientRect();
  const belowMid = y > bounds.top + bounds.height / 2;
  const volumeId = marker.dataset.volumeId ? marker.dataset.volumeId : null;

  if (dragged.type === "volume") {
    if (marker.dataset.drop !== "volume") return null;
    return { type: "volume", insertAt: slot + (belowMid ? 1 : 0) };
  }
  if (marker.dataset.append === "1") return { type: "chapter", volumeId: volumeId, insertAt: slot };
  switch (marker.dataset.drop) {
    case "volume":
      return { type: "chapter", volumeId: volumeId, insertAt: Number(marker.dataset.count ?? "0") };
    case "chapter":
      return { type: "chapter", volumeId: volumeId, insertAt: slot + (belowMid ? 1 : 0) };
    default:
      return null;
  }
}

function CommitReasonBadge({
  memory,
  onOpen,
}: {
  memory: ChapterMemoryStateMap[string];
  onOpen: () => void;
}) {
  const translator = useT();
  if (memory.state === "pending_review") {
    return (
      <button type="button" onClick={(ev) => { ev.stopPropagation(); onOpen(); }}
        title={translator("有待审阅的记忆状态提案，点击查看")}
        className='shrink-0 hover:bg-accent/20 transition-colors text-accent leading-none font-medium text-[9.5px] py-0.5 px-1.5 bg-accent-soft border-accent/35 border rounded-full'>
        {translator("待审")}
      </button>
    );
  }
  if (memory.state === "extracting") {
    const label = translator("正在抽取本章记忆状态…");
    return <span title={label} aria-label={label} className='animate-pulse shrink-0 size-1.5 bg-accent rounded-full' />;
  }
  if (memory.state === "dirty") {
    const title =
      memory.dirtyReason === "upstream_cascade"
        ? translator("上游实体状态已变更，建议重新抽取")
        : memory.dirtyReason === "chapter_reordered"
          ? translator("章节顺序已变动，建议重新抽取")
          : translator("正文已修改，待抽取状态");
    return <span title={title} aria-label={title} className='shrink-0 size-1.5 bg-gold rounded-full' />;
  }
  return null;
}

/** 左栏「目录」：卷/章树 + 增删改移 + 折叠 + 状态点 */
export function ChapterTree({
  novelId: bookId,
  tree: toc,
  loading: pending,
  currentChapterId: focusChapterId,
  currentVolumeId: focusVolumeId = null,
  actions: treeOps,
  onSelectChapter: jumpToChapter,
  memoryStates: chapterMemory,
  onOpenMemoryReview: openMemoryReview,
}: ChapterTreeProps) {
  const translator = useT();
  const [foldedMap, setFoldedMap] = useLocalStorageState<Record<string, boolean>>(
    `yanfield:editor:collapsed:${bookId}`,
    {},
  );
  const [reversedOrder, setReversedOrder] = useLocalStorageState<boolean>(
    `yanfield:editor:toc-desc:${bookId}`,
    false,
  );

  const [promptIntent, setPromptIntent] = React.useState<PromptIntent | null>(null);
  const [confirmIntent, setConfirmIntent] = React.useState<ConfirmIntent | null>(null);
  const [importVisible, setImportVisible] = React.useState(false);
  const [working, setBusy] = React.useState(false);
  const [targetPoint, setTargetPoint] = React.useState<DropPoint | null>(null);
  const [movingId, setMovingId] = React.useState<string | null>(null);
  const activeButtonRef = React.useRef<HTMLButtonElement | null>(null);
  const draggedRef = React.useRef<DragPayload | null>(null);
  const targetRef = React.useRef<DropPoint | null>(null);

  const storeDrop = (next: DropPoint): void => {
    targetRef.current = next;
    setTargetPoint((prev) => {
      if (!prev) return next;
      if (prev.type !== next.type || prev.insertAt !== next.insertAt) return next;
      if (prev.type === "chapter" && next.type === "chapter" && prev.volumeId !== next.volumeId) return next;
      return prev;
    });
  };

  const beginDrag = (ev: RowDragEvent, dragged: DragPayload, caption: string): void => {
    ev.dataTransfer.effectAllowed = "move";
    ev.dataTransfer.setData("text/plain", caption);
    draggedRef.current = dragged;
    setMovingId(dragged.id);
  };

  const resetDrag = (): void => {
    draggedRef.current = null;
    targetRef.current = null;
    setMovingId(null);
    setTargetPoint(null);
  };

  const stacks = toc?.volumes ?? [];
  const looseRows = toc?.looseChapters ?? [];

  const dropOnVolume = (slot: number): void => {
    const dragged = draggedRef.current;
    if (!dragged || dragged.type !== "volume") return;
    const from = stacks.findIndex((vol) => vol.id === dragged.id);
    const target = sameListOrderIndex(from, slot);
    resetDrag();
    if (target !== null) void treeOps.moveVolume(dragged.id, target);
  };

  const dropOnChapter = (volumeId: string | null, slot: number): void => {
    const dragged = draggedRef.current;
    if (!dragged || dragged.type !== "chapter") return;
    const sourceList =
      dragged.volumeId === null
        ? looseRows
        : (stacks.find((vol) => vol.id === dragged.volumeId)?.chapters ?? []);
    const from = sourceList.findIndex((chap) => chap.id === dragged.id);
    const target =
      dragged.volumeId === volumeId ? sameListOrderIndex(from, slot) : Math.max(0, slot);
    resetDrag();
    if (target === null) return;
    if (volumeId) setFoldedMap((prev) => ({ ...prev, [volumeId]: false }));
    void treeOps.moveChapter(dragged.id, { volumeId, orderIndex: target });
  };

  const finishPointerDrop = (): void => {
    const dragged = draggedRef.current;
    const target = targetRef.current;
    if (!dragged || !target) return resetDrag();
    if (dragged.type === "volume" && target.type === "volume") return dropOnVolume(target.insertAt);
    if (dragged.type === "chapter" && target.type === "chapter") return dropOnChapter(target.volumeId, target.insertAt);
    resetDrag();
  };

  const pointerGrip = (dragged: DragPayload) => ({
    onPointerDown: (ev: SpanPointer) => {
      if (ev.pointerType === "mouse") return;
      ev.preventDefault();
      ev.currentTarget.setPointerCapture(ev.pointerId);
      draggedRef.current = dragged;
      setMovingId(dragged.id);
    },
    onPointerMove: (ev: SpanPointer) => {
      if (ev.pointerType === "mouse" || !ev.currentTarget.hasPointerCapture(ev.pointerId)) return;
      const next = resolveTouchTarget(ev.clientX, ev.clientY, draggedRef.current, ev.currentTarget);
      if (next) storeDrop(next);
    },
    onPointerUp: (ev: SpanPointer) => {
      if (ev.pointerType === "mouse") return;
      finishPointerDrop();
    },
    onPointerCancel: (ev: SpanPointer) => {
      if (ev.pointerType === "mouse") return;
      resetDrag();
    },
  });

  const chapterHandlersFor = (volumeKey: string | null, slot: number, midpoint: boolean, orderGuarded = true) => ({
    onDragOver: (ev: RowDragEvent) => {
      if ((orderGuarded && reversedOrder) || draggedRef.current?.type !== "chapter") return;
      ev.preventDefault();
      let nextSlot = slot;
      if (midpoint) {
        const box = ev.currentTarget.getBoundingClientRect();
        nextSlot += ev.clientY > box.top + box.height / 2 ? 1 : 0;
      }
      storeDrop({ type: "chapter", volumeId: volumeKey, insertAt: nextSlot });
    },
    onDrop: (ev: RowDragEvent) => {
      if ((orderGuarded && reversedOrder) || draggedRef.current?.type !== "chapter") return;
      ev.preventDefault();
      let nextSlot = slot;
      if (midpoint) {
        const box = ev.currentTarget.getBoundingClientRect();
        nextSlot += ev.clientY > box.top + box.height / 2 ? 1 : 0;
      }
      dropOnChapter(volumeKey, nextSlot);
    },
  });

  const volumeHandlersFor = (vol: TreeVolume, slot: number) => ({
    onDragOver: (ev: RowDragEvent) => {
      const moved = draggedRef.current;
      if (reversedOrder || !moved) return;
      ev.preventDefault();
      if (moved.type === "volume") {
        const box = ev.currentTarget.getBoundingClientRect();
        storeDrop({ type: "volume", insertAt: slot + (ev.clientY > box.top + box.height / 2 ? 1 : 0) });
      } else {
        storeDrop({ type: "chapter", volumeId: vol.id, insertAt: vol.chapters.length });
      }
    },
    onDrop: (ev: RowDragEvent) => {
      const moved = draggedRef.current;
      if (reversedOrder || !moved) return;
      ev.preventDefault();
      if (moved.type === "volume") {
        const box = ev.currentTarget.getBoundingClientRect();
        dropOnVolume(slot + (ev.clientY > box.top + box.height / 2 ? 1 : 0));
      } else {
        dropOnChapter(vol.id, vol.chapters.length);
      }
    },
  });

  const allChapterCount =
    stacks.reduce((sum, vol) => sum + vol.chapters.length, 0) + looseRows.length;
  const nothingYet = !pending && allChapterCount === 0 && stacks.length === 0;

  React.useEffect(() => {
    activeButtonRef.current?.scrollIntoView({ block: "nearest" });
  }, [focusChapterId]);

  const flipVolume = (volumeId: string): void => {
    setFoldedMap((prev) => ({ ...prev, [volumeId]: !prev[volumeId] }));
  };

  const shiftChapter = async (chap: Chapter, step: -1 | 1): Promise<void> => {
    const peers =
      chap.volumeId === null
        ? looseRows
        : (stacks.find((vol) => vol.id === chap.volumeId)?.chapters ?? []);
    const pos = peers.findIndex((entry) => entry.id === chap.id);
    const dest = pos + step;
    if (pos < 0 || dest < 0 || dest >= peers.length) return;
    await treeOps.moveChapter(chap.id, { volumeId: chap.volumeId, orderIndex: dest });
  };

  const shiftVolume = async (vol: TreeVolume, step: -1 | 1): Promise<void> => {
    const pos = stacks.findIndex((entry) => entry.id === vol.id);
    const dest = pos + step;
    if (pos < 0 || dest < 0 || dest >= stacks.length) return;
    await treeOps.moveVolume(vol.id, dest);
  };

  const relocateChapter = async (chap: Chapter, destination: TreeVolume | null): Promise<void> => {
    const orderIndex = destination ? destination.chapters.length : looseRows.length;
    await treeOps.moveChapter(chap.id, { volumeId: destination ? destination.id : null, orderIndex });
  };

  const runPrompt = async (inputText: string): Promise<boolean> => {
    if (!promptIntent) return false;
    if (promptIntent.mode === "addVolume") return treeOps.createVolume(inputText);
    if (promptIntent.mode === "nameVolume") return treeOps.renameVolume(promptIntent.vol.id, inputText);
    if (promptIntent.mode === "nameChapter") return treeOps.renameChapter(promptIntent.chap.id, inputText);
    const createdId = await treeOps.createChapter({ volumeId: promptIntent.vol?.id ?? null, title: inputText });
    if (createdId) jumpToChapter(createdId);
    return createdId !== null;
  };

  const runConfirmedDelete = async (): Promise<void> => {
    if (!confirmIntent || working) return;
    setBusy(true);
    try {
      const ok =
        confirmIntent.mode === "removeVolume"
          ? await treeOps.deleteVolume(confirmIntent.vol.id)
          : await treeOps.deleteChapter(confirmIntent.chap.id);
      if (ok) setConfirmIntent(null);
    } finally {
      setBusy(false);
    }
  };

  const promptSpec = React.useMemo(() => {
    if (!promptIntent) return { headline: "", field: "", hint: "", seed: "" };
    switch (promptIntent.mode) {
      case "addVolume":
        return { headline: translator("新建卷"), field: translator("卷名"), hint: translator("如：第一卷 · 落雪"), seed: "" };
      case "nameVolume":
        return { headline: translator("重命名卷"), field: translator("卷名"), hint: "", seed: promptIntent.vol.title };
      case "addChapter":
        return {
          headline: promptIntent.vol
            ? translator("在“{title}”新建章节", { title: promptIntent.vol.title })
            : translator("新建章节"),
          field: translator("章节名"),
          hint: translator("如：第一章 · 风起"),
          seed: "",
        };
      default:
        return { headline: translator("重命名章节"), field: translator("章节名"), hint: "", seed: promptIntent.chap.title };
    }
  }, [promptIntent, translator]);

  const buildChapterMenu = React.useCallback(
    (chap: Chapter, peers: Chapter[], slot: number): DropdownItem[] => {
      const list: DropdownItem[] = [
        { label: translator("重命名"), icon: <Pencil className='size-3.5' />, onSelect: () => setPromptIntent({ mode: "nameChapter", chap }) },
        { label: translator("上移"), icon: <ArrowUp className='size-3.5' />, disabled: reversedOrder || slot <= 0, onSelect: () => void shiftChapter(chap, -1) },
        { label: translator("下移"), icon: <ArrowDown className='size-3.5' />, disabled: reversedOrder || slot < 0 || slot >= peers.length - 1, onSelect: () => void shiftChapter(chap, 1) },
      ];
      const transferTargets: Array<{ label: string; target: TreeVolume | null }> = [];
      stacks.forEach((vol) => {
        if (vol.id !== chap.volumeId) {
          transferTargets.push({ label: translator("移入“{title}”", { title: vol.title }), target: vol });
        }
      });
      if (chap.volumeId !== null) transferTargets.push({ label: translator("移出到未分卷"), target: null });
      if (transferTargets.length > 0) {
        list.push({ separator: true });
        transferTargets.forEach((entry) => list.push({ label: entry.label, onSelect: () => void relocateChapter(chap, entry.target) }));
      }
      list.push({ separator: true });
      list.push({
        label: translator("删除章节"),
        icon: <Trash2 className='size-3.5' />,
        danger: true,
        onSelect: () => setConfirmIntent({ mode: "removeChapter", chap }),
      });
      return list;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [treeOps, looseRows, reversedOrder, stacks, translator],
  );

  const paintChapterRow = (chap: Chapter, peers: Chapter[], slot: number): React.ReactNode => {
    const selected = chap.id === focusChapterId;
    const insertionLine = !reversedOrder && targetPoint?.type === "chapter" && targetPoint.volumeId === chap.volumeId && targetPoint.insertAt === slot;
    const memory = chapterMemory?.[chap.id];
    return (
      <div key={chap.id} data-drop="chapter" data-index={slot} data-volume-id={chap.volumeId ?? ""}
        {...chapterHandlersFor(chap.volumeId, slot, true)}
        className={cn("motion-reduce:transition-none duration-150 transition-colors pr-0.5 rounded-sm gap-0.5 items-center flex group",
          selected ? "bg-accent-soft" : "hover:bg-surface-2",
          insertionLine && "shadow-[inset_0_2px_0_0_var(--color-accent)]",
          movingId === chap.id && "opacity-50")}>
        {reversedOrder ? (
          <span className='text-ink-4/40 px-0.5 items-center flex' aria-hidden><GripVertical className='size-3.5' /></span>
        ) : (
          <span draggable aria-label={translator("拖动调整章节顺序")} title={translator("拖动排序，也可拖到别的卷")}
            onDragStart={(ev) => beginDrag(ev, { type: "chapter", id: chap.id, volumeId: chap.volumeId }, chap.title)}
            onDragEnd={resetDrag}
            {...pointerGrip({ type: "chapter", id: chap.id, volumeId: chap.volumeId })}
            className='active:cursor-grabbing text-ink-4 px-0.5 items-center touch-none cursor-grab flex'>
            <GripVertical className='size-3.5' />
          </span>
        )}
        <button type="button" ref={selected ? activeButtonRef : undefined}
          onClick={() => jumpToChapter(chap.id)}
          onDoubleClick={() => setPromptIntent({ mode: "nameChapter", chap })}
          title={translator("{title} · {status} · 双击重命名", { title: chap.title || translator("未命名章节"), status: translator(CHAPTER_STATUS_LABEL[chap.status]) })}
          className='focus-visible:ring-accent/40 focus-visible:ring-2 focus-visible:outline-none text-left py-[7px] px-1 rounded-sm gap-2 items-center flex-1 min-w-0 flex'>
          <span className={cn("rounded-full shrink-0 size-1.5", STATUS_DOT_CLASS[chap.status])} aria-hidden />
          <span className={cn("leading-5 text-[12px] truncate min-w-0", selected ? "text-accent font-medium" : "text-ink-2")}>
            {chap.title || translator("未命名章节")}
          </span>
        </button>
        {memory ? (
          <CommitReasonBadge memory={memory}
            onOpen={() => { if (openMemoryReview) openMemoryReview(chap.id); else jumpToChapter(chap.id); }} />
        ) : null}
        <span className='text-ink-4 tabular-nums text-[10.5px] pr-1 pl-0.5 shrink-0'>{chap.wordCount > 0 ? formatWords(chap.wordCount) : ""}</span>
        <div className='shrink-0'>
          <Dropdown align="end" width={196} items={buildChapterMenu(chap, peers, slot)}
            trigger={<IconButton label={translator("章节操作")} size="sm" className='text-ink-4'><MoreHorizontal className='size-3.5' /></IconButton>} />
        </div>
      </div>
    );
  };

  const paintVolume = (vol: TreeVolume, slot: number): React.ReactNode => {
    const folded = foldedMap[vol.id] ?? false;
    const selectedVolume = vol.id === focusVolumeId;
    const arrangedChapters = reversedOrder ? [...vol.chapters].reverse() : vol.chapters;
    const words = volumeWordCount(vol) > 0 ? formatWords(volumeWordCount(vol)) : "—";
    const menu: DropdownItem[] = [
      { label: translator("新建章节"), icon: <FileText className='size-3.5' />, onSelect: () => setPromptIntent({ mode: "addChapter", vol }) },
      { label: translator("重命名"), icon: <Pencil className='size-3.5' />, onSelect: () => setPromptIntent({ mode: "nameVolume", vol }) },
      { separator: true },
      { label: translator("上移"), icon: <ArrowUp className='size-3.5' />, disabled: reversedOrder || slot <= 0, onSelect: () => void shiftVolume(vol, -1) },
      { label: translator("下移"), icon: <ArrowDown className='size-3.5' />, disabled: reversedOrder || slot >= stacks.length - 1, onSelect: () => void shiftVolume(vol, 1) },
      { separator: true },
      { label: translator("删除卷"), icon: <Trash2 className='size-3.5' />, danger: true, onSelect: () => setConfirmIntent({ mode: "removeVolume", vol }) },
    ];
    const lineShown = targetPoint?.type === "volume" && targetPoint.insertAt === slot;

    return (
      <div key={vol.id} className='mb-1'>
        <div data-drop="volume" data-index={slot} data-volume-id={vol.id} data-count={vol.chapters.length}
          {...volumeHandlersFor(vol, slot)}
          className={cn("motion-reduce:transition-none duration-150 transition-colors pr-0.5 rounded-sm gap-0.5 items-center flex group",
            selectedVolume ? "bg-surface-2" : "hover:bg-surface-2",
            lineShown && "shadow-[inset_0_2px_0_0_var(--color-accent)]",
            movingId === vol.id && "opacity-50")}>
          {reversedOrder ? (
            <span className='text-ink-4/40 pl-0.5 items-center flex' aria-hidden><GripVertical className='size-3.5' /></span>
          ) : (
            <span draggable aria-label={translator("拖动调整卷顺序")} title={translator("拖动调整卷的顺序")}
              onDragStart={(ev) => beginDrag(ev, { type: "volume", id: vol.id }, vol.title)}
              onDragEnd={resetDrag}
              {...pointerGrip({ type: "volume", id: vol.id })}
              className='active:cursor-grabbing text-ink-4 pl-0.5 items-center touch-none cursor-grab flex'>
              <GripVertical className='size-3.5' />
            </span>
          )}
          <button type="button"
            onClick={(ev) => {
              flipVolume(vol.id);
              if (ev.detail > 1) setPromptIntent({ mode: "nameVolume", vol });
            }}
            aria-expanded={!folded} aria-current={selectedVolume ? "true" : undefined}
            title={translator("单击展开，双击重命名")}
            className='focus-visible:ring-accent/40 focus-visible:ring-2 focus-visible:outline-none text-left py-2 px-1 rounded-sm gap-1.5 items-center flex-1 min-w-0 flex'>
            <span aria-hidden className={cn("motion-reduce:transition-none duration-150 transition-transform text-ink-4 shrink-0", folded ? "-rotate-90" : "rotate-0")}>
              <svg viewBox="0 0 16 16" className='size-3' fill="currentColor"><path d="4-4H4z 4 6l4 M4" /></svg>
            </span>
            <span className={cn("tracking-wide font-semibold text-[13px] truncate min-w-0", selectedVolume ? "text-ink" : "text-ink-2")}>
              {vol.title}
            </span>
            <span className='text-ink-4 tabular-nums text-[10.5px] pl-1 shrink-0 ml-auto'>
              {translator("{n} 章 · {words}", { n: vol.chapters.length, words, count: vol.chapters.length })}
            </span>
          </button>
          <div className='shrink-0'>
            <Dropdown align="end" width={188} items={menu}
              trigger={<IconButton label={translator("卷操作")} size="sm" className='text-ink-4'><MoreHorizontal className='size-3.5' /></IconButton>} />
          </div>
        </div>
        {folded ? null : (
          <div className='pl-1.5 border-line/70 border-l space-y-0.5 mt-1'>
            {vol.chapters.length === 0 ? (
              <button type="button" data-drop="chapter" data-append="1" data-index={0} data-volume-id={vol.id}
                onClick={() => setPromptIntent({ mode: "addChapter", vol })}
                {...chapterHandlersFor(vol.id, 0, false, false)}
                className='hover:text-ink-3 hover:bg-surface-2 transition-colors text-ink-4 text-[11.5px] text-left py-1 px-2 rounded-sm w-full'>
                {translator("拖到这里，或新建第一章")}
              </button>
            ) : (
              arrangedChapters.map((chap, chapterIndex) => paintChapterRow(chap, arrangedChapters, chapterIndex))
            )}
            {targetPoint?.type === "chapter" && targetPoint.volumeId === vol.id && targetPoint.insertAt === vol.chapters.length ? (
              <div className='bg-accent rounded-full h-0.5 mx-2' />
            ) : null}
          </div>
        )}
      </div>
    );
  };

  const arrangedStacks = reversedOrder ? [...stacks].reverse() : stacks;
  const arrangedLoose = reversedOrder ? [...looseRows].reverse() : looseRows;

  return (
    <div className='flex-col min-h-0 h-full flex'>
      <div className='py-1.5 px-2 border-line border-b gap-0.5 items-center flex-wrap flex'>
        <Button variant="ghost" size="sm" className='whitespace-nowrap' icon={<FolderPlus className='size-3.5' />}
          onClick={() => setPromptIntent({ mode: "addVolume" })}>{translator("新建卷")}</Button>
        <Button variant="ghost" size="sm" className='whitespace-nowrap' icon={<Plus className='size-3.5' />}
          onClick={() => setPromptIntent({ mode: "addChapter", vol: null })}>{translator("新建章")}</Button>
        <IconButton label={translator("导入书稿")} size="sm" onClick={() => setImportVisible(true)} data-yf-import-entry="chapter-tree">
          <Upload className='size-3.5' />
        </IconButton>
        <div className='items-center flex ml-auto'>
          <Button variant="ghost" size="sm" className={cn("whitespace-nowrap", reversedOrder && "text-accent")}
            icon={<ArrowUpDown className='size-3.5' />} title={translator("切换正序/倒序")}
            onClick={() => setReversedOrder((inputText) => !inputText)}>{translator(reversedOrder ? "正序" : "倒序")}</Button>
        </div>
      </div>

      <div className='py-2 px-1.5 overflow-y-auto flex-1 min-h-0 scroll-thin'>
        {pending ? (
          <div className='py-1 px-1 space-y-1.5'>
            {[0, 1, 2, 3, 4, 5].map((slot) => <Skeleton key={slot} className='w-full h-6' />)}
          </div>
        ) : nothingYet ? (
          <div className='py-6 px-2'>
            <EmptyState icon={<FolderPlus className='size-5' />} title={translator("还没有章节")}
              description={translator("先建一卷来组织篇幅，或直接写第一章。")}
              action={
                <div className='[&>button]:whitespace-nowrap [&>button]:shrink-0 gap-2 justify-center items-center flex-wrap flex'>
                  <Button variant="primary" size="sm" icon={<Plus className='size-3.5' />}
                    onClick={() => setPromptIntent({ mode: "addChapter", vol: null })}>{translator("写第一章")}</Button>
                  <Button variant="ghost" size="sm" onClick={() => setPromptIntent({ mode: "addVolume" })}>{translator("先建卷")}</Button>
                </div>
              } />
          </div>
        ) : (
          <>
            {arrangedStacks.map((vol, slot) => paintVolume(vol, slot))}
            {targetPoint?.type === "volume" && targetPoint.insertAt === stacks.length ? (
              <div className='bg-accent rounded-full h-0.5 mb-1 mx-2' />
            ) : null}
            {looseRows.length > 0 ? (
              <div className='mt-2 mb-1'>
                <div data-drop="chapter" data-append="1" data-index={looseRows.length} data-volume-id=""
                  {...chapterHandlersFor(null, looseRows.length, false, false)}
                  className='hover:bg-surface-2 pr-0.5 rounded-sm gap-0.5 items-center flex group'>
                  <button type="button" onClick={() => flipVolume("__loose__")} aria-expanded={!(foldedMap["__loose__"] ?? false)}
                    className='focus-visible:ring-accent/40 focus-visible:ring-2 focus-visible:outline-none text-left py-2 px-1.5 rounded-sm gap-1.5 items-center flex-1 min-w-0 flex'>
                    <FolderOpen className='text-ink-4 shrink-0 size-3' aria-hidden />
                    <span className='text-ink-2 tracking-wide font-semibold text-[13px] truncate'>{translator("未分卷")}</span>
                    <span className='text-ink-4 tabular-nums text-[10.5px] pl-1 shrink-0 ml-auto'>
                      {translator("{n} 章", { n: looseRows.length, count: looseRows.length })}
                    </span>
                  </button>
                  <div className='shrink-0'>
                    <IconButton label={translator("新建章节")} size="sm" onClick={() => setPromptIntent({ mode: "addChapter", vol: null })}>
                      <Plus className='size-3.5' />
                    </IconButton>
                  </div>
                </div>
                {foldedMap["__loose__"] ? null : (
                  <div className='pl-1.5 border-line/70 border-l space-y-0.5 mt-1'>
                    {arrangedLoose.map((chap, chapterIndex) => paintChapterRow(chap, arrangedLoose, chapterIndex))}
                    {targetPoint?.type === "chapter" && targetPoint.volumeId === null && targetPoint.insertAt === looseRows.length ? (
                      <div className='bg-accent rounded-full h-0.5 mx-2' />
                    ) : null}
                  </div>
                )}
              </div>
            ) : null}
          </>
        )}
      </div>

      <ImportDialog open={importVisible} onClose={() => setImportVisible(false)} lockedNovelId={bookId} defaultTargetMode="existing"
        onImported={(result) => {
          setImportVisible(false);
          void treeOps.refresh().then(() => {
            const first = result.chapterIds[0];
            if (first) void jumpToChapter(first);
          });
        }} />

      <PromptDialog open={promptIntent !== null} title={promptSpec.headline} label={promptSpec.field} placeholder={promptSpec.hint}
        initialValue={promptSpec.seed}
        confirmText={promptIntent?.mode === "nameChapter" || promptIntent?.mode === "nameVolume" ? translator("保存") : translator("创建")}
        onClose={() => setPromptIntent(null)} onSubmit={runPrompt} />

      <ConfirmDialog open={confirmIntent !== null}
        title={confirmIntent?.mode === "removeVolume" ? translator("删除这一卷？") : translator("删除这一章？")}
        description={confirmIntent?.mode === "removeVolume"
          ? translator("卷“{title}”和它的卷纲会被删除。卷里的章节会移到“未分卷”，正文还在。", { title: confirmIntent.vol.title })
          : confirmIntent?.mode === "removeChapter"
            ? translator("章节“{title}”的正文、章纲与版本历史将一起删除。", { title: confirmIntent.chap.title })
            : undefined}
        confirmText={translator("删除")} danger loading={working}
        onConfirm={() => void runConfirmedDelete()}
        onClose={() => { if (!working) setConfirmIntent(null); }} />
    </div>
  );
}
