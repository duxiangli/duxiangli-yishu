"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import CharacterCount from "@tiptap/extension-character-count";
import Highlight from "@tiptap/extension-highlight";
import { MessagesSquare, Minimize2 } from "lucide-react";

import { IconButton, Sheet, Skeleton, Tooltip } from "@/components/ui/kit";
import { cn, countWords, formatDateTime, formatWords } from "@/lib/ui/cn";
import { useT } from "@/lib/i18n";
import { useLocalStorageState } from "@/lib/ui/hooks";
import type { ChapterStatus, EntityHoverEntry } from "@/lib/types";
import { emitSelection } from "@/lib/editor/events";
import type { SaveState, SelectionInfo } from "@/lib/editor/types";
import { SaveIndicator } from "./SaveIndicator";
import { SaveButton } from "./SaveButton";
import { StatusMenu } from "./StatusMenu";
import { SelectionToolbar } from "./SelectionToolbar";
import { EntityHoverCard } from "./EntityHoverCard";
import { MemePicker } from "./MemePicker";
import { shouldOpenMemePicker, type MemeTriggerMatch } from "@/lib/memes/trigger";
import { FindReplaceBar } from "./FindReplaceBar";
import { FindHighlight, revealProsePosition } from "@/lib/editor/find-highlight";
import { EntityHoverHighlight, entityHoverKey, type EntityHoverMeta } from "@/lib/editor/entity-hover";
import { InactiveSelection } from "@/lib/editor/inactive-selection";
import { isHistoryTransaction } from "@tiptap/pm/history";
import { FormatToolbar } from "./FormatToolbar";
import { AgentReview } from "./AgentReview";
import { EditorStatusBar } from "./EditorStatusBar";
import type { AgentReviewFocus } from "@/lib/editor/agent-review";
import type { AgentRun } from "@/lib/ai/agent/types";

export interface ChapterEditorPosition {
  readonly head: number;
  readonly scrollTop: number;
}

type MemeTriggerState = (MemeTriggerMatch & {
  from: number;
  to: number;
  anchor: { left: number; top: number; right: number; bottom: number };
}) | null;

interface CanvasProps {
  readonly novelId: string;
  readonly chapterId: string | null;
  readonly chapterPositions?: Map<string, ChapterEditorPosition>;
  readonly initialContent: string;
  readonly title: string;
  readonly status: ChapterStatus;
  readonly wordCount: number;
  readonly saveState: SaveState;
  readonly lastSavedAt: string | null;
  readonly updatedAt: string | null;
  readonly immersive: boolean;
  readonly fontSize: number;
  readonly lineHeight: number;
  readonly firstLineIndent: boolean;
  readonly fontWeight: number;
  readonly letterSpacing: number;
  readonly paragraphSpacing: number;
  readonly pagePaddingX: number;
  readonly pagePaddingY: number;
  readonly maxContentWidth: number;
  readonly showStatusBar: boolean;
  readonly showInlineHints: boolean;
  readonly onTitleChange: (title: string) => void;
  readonly onContentChange: (html: string, wordCount: number) => void;
  readonly onStatusChange: (status: ChapterStatus) => void;
  readonly onEditorReady: (editor: Editor | null, chapterId: string | null) => void;
  readonly onSelectionChange: (selection: SelectionInfo) => void;
  readonly onAskAi: () => void;
  readonly onExitImmersive: () => void;
  readonly onSave: () => void;
  readonly aiBar?: ReactNode;
  readonly review?: { run: AgentRun; changeId: string; focus?: AgentReviewFocus } | null;
  readonly onCloseReview?: () => void;
  readonly selectionToolbarHidden?: boolean;
  readonly memeEnabled?: boolean;
  readonly entityHoverMap?: Record<string, EntityHoverEntry>;
}

type TranslateFn = ReturnType<typeof useT>;

const BLANK_INFO: SelectionInfo = { text: "", from: 0, to: 0, empty: true };
const NO_ENTITIES: Record<string, EntityHoverEntry> = {};
const TYPEWRITER_POSITION_RATIO = 0.38;
const STORE_KEY_TYPEWRITER = "yanfield:editor:typewriter";
const STORE_KEY_FOCUS_PARAGRAPH = "yanfield:editor:focus-paragraph";

const FOCUS_MODE_STYLE = `
.prose-paper[data-focus-paragraph="on"] > :is(p, h1, h2, h3, blockquote, ul, ol, pre, hr) {
  transition: opacity 180ms ease 0s;
  opacity: .4;
}
.prose-paper[data-focus-paragraph="on"] > .is-focus-block {
  opacity: 1.0;
}
.yf-entity-hint {
  cursor: help;
  border-radius: 2px;
  background: color-mix(in srgb, var(--color-accent) 6%, transparent);
  border-bottom: 1px dashed color-mix(in srgb, var(--color-accent) 45%, transparent);
}
@media (prefers-reduced-motion: reduce) {
  .prose-paper[data-focus-paragraph="on"] > :is(p, h1, h2, h3, blockquote, ul, ol, pre, hr) {
    transition-duration: 0s;
  }
}
`;

/** 扩展装配工厂：正文节点、占位提示、高亮与选区装饰一次性组装。 */
export function createCanvasExtensions(tr: TranslateFn) {
  return [
    StarterKit.configure({ heading: { levels: [1, 2, 3] } }),
    Placeholder.configure({
      placeholder: tr("在这里落笔……写成段落，别写成 PPT。"),
    }),
    Highlight.configure({ multicolor: false }),
    FindHighlight,
    EntityHoverHighlight,
    InactiveSelection,
    CharacterCount,
  ];
}

function readEditorSelection(editor: Editor): SelectionInfo {
  const range = editor.state.selection;
  const excerpt = range.empty ? "" : editor.state.doc.textBetween(range.from, range.to, "\n");
  return { text: excerpt, from: range.from, to: range.to, empty: range.empty };
}

function countFilledBlocks(doc: {
  descendants(visit: (node: { isTextblock: boolean; textContent: string }) => void): void;
}): number {
  let blocks = 0;
  doc.descendants((node) => {
    if (node.isTextblock && node.textContent.trim().length > 0) blocks += 1;
  });
  return blocks;
}

function locateFocusBlock(editor: Editor): HTMLElement | null {
  const selectionStart = editor.state.selection.$from;
  if (selectionStart.depth < 1) return null;
  const node = editor.view.nodeDOM(selectionStart.before(1));
  return node instanceof HTMLElement ? node : null;
}

function detectMemeTrigger(instance: Editor): MemeTriggerState {
  const cursor = instance.state.selection.from;
  const preceding = instance.state.doc.textBetween(Math.max(0, cursor - 40), cursor, "\n", " ");
  const matched = shouldOpenMemePicker(preceding, instance.view.composing);
  if (!matched) return null;
  const triggerStart = cursor - (preceding.length - matched.start);
  try {
    const box = instance.view.coordsAtPos(triggerStart);
    return {
      ...matched,
      from: triggerStart,
      to: cursor,
      anchor: { left: box.left, top: box.top, right: box.right, bottom: box.bottom },
    };
  } catch {
    return null;
  }
}

function blockKeyboardEvent(event: KeyboardEvent): void {
  event.preventDefault();
  event.stopPropagation();
}

function InlineDot() {
  return <span aria-hidden className="size-1 rounded-full bg-line" />;
}

function FloatingIconAction({
  caption,
  tip,
  onClick,
  className,
  children,
}: {
  caption: string;
  tip: string;
  onClick: () => void;
  className: string;
  children: ReactNode;
}) {
  return (
    <Tooltip label={tip} side="left">
      <IconButton label={caption} onClick={onClick} className={className}>
        {children}
      </IconButton>
    </Tooltip>
  );
}

function useChapterBookmark(
  editor: Editor | null,
  chapterId: string | null,
  chapterPositions: Map<string, ChapterEditorPosition> | undefined,
  scrollRef: RefObject<HTMLDivElement | null>,
  latestProps: RefObject<CanvasProps>,
  applySelection: (selection: SelectionInfo) => void,
): void {
  // EditorWorkbench mounts a fresh editor per chapter so history cannot cross chapters.
  useLayoutEffect(() => {
    if (!editor || !chapterId) return;
    const scroller = scrollRef.current;
    const stored = chapterPositions?.get(chapterId);
    if (stored) {
      editor.commands.setTextSelection(Math.min(stored.head, editor.state.doc.content.size));
      if (scroller) scroller.scrollTop = stored.scrollTop;
    }
    applySelection(BLANK_INFO);
    latestProps.current.onSelectionChange(BLANK_INFO);
    emitSelection({ ...BLANK_INFO, chapterId });
    return () => {
      if (editor.isDestroyed || !scroller) return;
      chapterPositions?.set(chapterId, {
        head: editor.state.selection.head,
        scrollTop: scroller.scrollTop,
      });
    };
  }, [editor, chapterId, chapterPositions, scrollRef, latestProps, applySelection]);
}

function useParagraphCounter(editor: Editor | null, chapterId: string | null): number {
  const [filledBlocks, setFilledBlocks] = useState(0);

  // 段落数：随正文更新刷新；切章时 setContent 不派发 update，所以依赖 chapterId 兜底重算
  useEffect(() => {
    if (!editor) {
      setFilledBlocks(0);
      return;
    }
    const recount = () => setFilledBlocks(countFilledBlocks(editor.state.doc));
    recount();
    editor.on("update", recount);
    return () => {
      editor.off("update", recount);
    };
  }, [editor, chapterId]);

  return filledBlocks;
}

function useFocusParagraphMode(
  editor: Editor | null,
  scrollRef: RefObject<HTMLDivElement | null>,
  typewriter: boolean,
  focusParagraph: boolean,
): void {
  // 专注段落 / 打字机滚动：关闭时不干预滚动，并在切换、卸载时清理干净
  useEffect(() => {
    if (!editor) return;
    const root = editor.view.dom as HTMLElement;
    const clearMarks = () => {
      root.querySelectorAll(".is-focus-block").forEach((element) => {
        element.classList.remove("is-focus-block");
      });
      root.removeAttribute("data-focus-paragraph");
    };
    const syncMarks = () => {
      if (!focusParagraph) {
        clearMarks();
        return;
      }
      root.setAttribute("data-focus-paragraph", "on");
      const currentBlock = locateFocusBlock(editor);
      root.querySelectorAll(".is-focus-block").forEach((element) => {
        if (element !== currentBlock) element.classList.remove("is-focus-block");
      });
      currentBlock?.classList.add("is-focus-block");
    };
    const trackCaret = () => {
      const container = scrollRef.current;
      if (!container) return;
      try {
        const caretBox = editor.view.coordsAtPos(editor.state.selection.head);
        const viewportBox = container.getBoundingClientRect();
        const offset = caretBox.top - viewportBox.top - viewportBox.height * TYPEWRITER_POSITION_RATIO;
        if (Math.abs(offset) < 24) return;
        const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        container.scrollTo({
          top: container.scrollTop + offset,
          behavior: reduceMotion ? "auto" : "smooth",
        });
      } catch {
        /* coordsAtPos 极端位置忽略 */
      }
    };
    const onSelectionUpdate = () => {
      syncMarks();
      if (typewriter) trackCaret();
    };
    syncMarks();
    if (typewriter) trackCaret();
    editor.on("selectionUpdate", onSelectionUpdate);
    return () => {
      editor.off("selectionUpdate", onSelectionUpdate);
      clearMarks();
    };
  }, [editor, scrollRef, typewriter, focusParagraph]);
}

function useFindShortcut(
  editor: Editor | null,
  findOpen: boolean,
  setFindOpen: (open: boolean) => void,
  requestFocus: () => void,
): void {
  // Ctrl/⌘+F 打开查找替换、Esc 关闭（捕获阶段抢在沉浸 Esc 之前处理）
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const withModifier = (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey;
      if (withModifier && event.key.toLowerCase() === "f") {
        blockKeyboardEvent(event);
        setFindOpen(true);
        requestFocus();
        return;
      }
      if (event.isComposing) return;
      if (findOpen && event.key === "Escape") {
        blockKeyboardEvent(event);
        setFindOpen(false);
        editor?.commands.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [editor, findOpen, setFindOpen, requestFocus]);
}

/**
 * 中栏正文：章节标题输入框 + Tiptap 正文 + 底部状态条 + 选区工具条 / 实体悬停卡 / 梗选择器 / 查找替换。
 */
export function EditorCanvas(props: CanvasProps) {
  const tr = useT();
  const latestProps = useRef(props);
  useEffect(() => {
    latestProps.current = props;
  });

  const [selection, setSelection] = useState<SelectionInfo>(BLANK_INFO);
  const [memeTrigger, setMemeTriggerState] = useState<MemeTriggerState>(null);
  const memeTriggerRef = useRef<MemeTriggerState>(null);
  const assignMemeTrigger = useCallback((next: MemeTriggerState) => {
    memeTriggerRef.current = next;
    setMemeTriggerState(next);
  }, []);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [findRequest, setFindRequest] = useState(0);
  const requestFindFocus = useCallback(() => setFindRequest((value) => value + 1), []);
  const [typewriter, setTypewriter] = useLocalStorageState<boolean>(STORE_KEY_TYPEWRITER, false);
  const [focusParagraph, setFocusParagraph] = useLocalStorageState<boolean>(STORE_KEY_FOCUS_PARAGRAPH, false);

  const extensions = useMemo(() => createCanvasExtensions(tr), [tr]);
  const editor = useEditor({
    immediatelyRender: false,
    extensions,
    content: props.initialContent || "<p></p>",
    editorProps: {
      attributes: {
        class: "prose-paper min-h-[56vh] max-w-none outline-none",
        spellcheck: "false",
        "aria-label": tr("章节正文"),
      },
    },
    onUpdate: ({ editor: instance }) => {
      const html = instance.getHTML();
      latestProps.current.onContentChange(html, countWords(html));
      if (!latestProps.current.memeEnabled) {
        assignMemeTrigger(null);
        return;
      }
      assignMemeTrigger(detectMemeTrigger(instance));
    },
    onTransaction: ({ editor: instance, transaction }) => {
      if (!isHistoryTransaction(transaction)) return;
      const diffPosition = transaction.before.content.findDiffStart(transaction.doc.content);
      if (diffPosition === null) return;
      window.requestAnimationFrame(() => {
        if (!instance.isDestroyed && instance.state.doc === transaction.doc) {
          revealProsePosition(instance.view, diffPosition);
        }
      });
    },
    onSelectionUpdate: ({ editor: instance }) => {
      const info = readEditorSelection(instance);
      setSelection(info);
      latestProps.current.onSelectionChange(info);
      emitSelection({ ...info, chapterId: latestProps.current.chapterId });
      const pendingTrigger = memeTriggerRef.current;
      if (pendingTrigger && instance.state.selection.from !== pendingTrigger.to) {
        memeTriggerRef.current = null;
        setMemeTriggerState(null);
        try {
          instance.chain().focus().deleteRange({ from: pendingTrigger.from, to: pendingTrigger.to }).run();
        } catch {
          /* 文档已变化 */
        }
      }
    },
  });

  // 把编辑器实例交给上层（用于构造 EditorBridge）
  useEffect(() => {
    latestProps.current.onEditorReady(editor ?? null, props.chapterId);
    return () => {
      latestProps.current.onEditorReady(null, props.chapterId);
    };
  }, [editor, props.chapterId]);

  useChapterBookmark(editor, props.chapterId, props.chapterPositions, scrollRef, latestProps, setSelection);
  const paragraphCount = useParagraphCounter(editor, props.chapterId);
  useFocusParagraphMode(editor, scrollRef, typewriter, focusParagraph);
  useFindShortcut(editor, findOpen, setFindOpen, requestFindFocus);

  const latestFontSize = props.fontSize;
  const styleVars = {
    "--prose-size": `${latestFontSize}px`,
    "--prose-leading": String(props.lineHeight),
    "--prose-indent": props.firstLineIndent ? "2em" : "0",
    "--prose-weight": String(props.fontWeight),
    "--prose-tracking": `${props.letterSpacing}em`,
    "--prose-para-gap": `${props.paragraphSpacing}px`,
  } as CSSProperties;
  const horizontalPadding = `max(16px, min(${props.pagePaddingX}px, 10%))`;
  const pageStyle: CSSProperties = {
    maxWidth: props.maxContentWidth > 0 ? `${props.maxContentWidth}px` : undefined,
    paddingLeft: horizontalPadding,
    paddingRight: horizontalPadding,
    paddingTop: props.pagePaddingY,
  };

  const closeMemePicker = useCallback(() => {
    const pendingTrigger = memeTriggerRef.current;
    memeTriggerRef.current = null;
    setMemeTriggerState(null);
    if (!pendingTrigger || !editor || editor.isDestroyed) return;
    try {
      editor.chain().focus().deleteRange({ from: pendingTrigger.from, to: pendingTrigger.to }).run();
    } catch {
      /* 文档已变化 */
    }
  }, [editor]);

  const entityHoverMap = props.entityHoverMap ?? NO_ENTITIES;
  const entityDict = useMemo(
    () => Object.values(entityHoverMap).map((entry) => ({
      id: entry.id,
      name: entry.name,
      aliases: entry.aliases,
    })),
    [entityHoverMap],
  );
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.view.dispatch(
      editor.state.tr.setMeta(entityHoverKey, {
        enabled: props.showInlineHints,
        entities: entityDict,
      } satisfies EntityHoverMeta),
    );
  }, [editor, props.showInlineHints, entityDict]);

  const { review, chapterId, novelId, immersive, saveState, lastSavedAt, updatedAt, title, status, wordCount } = props;
  const pendingReview = Boolean(review?.run.changes.some((change) => change.id === review.changeId && change.state === "pending"));
  const wordsLabel = tr("{words} 字", { words: formatWords(wordCount) });
  const closeReview = props.onCloseReview || (() => {});
  const reviewNode = review ? (
    <AgentReview
      key={`${review.run.id}:${review.changeId}`}
      initial={review.run}
      changeId={review.changeId}
      focus={review.focus}
      onClose={closeReview}
    />
  ) : null;
  const findPlacement = immersive ? "bottom-14" : props.showStatusBar ? "bottom-12" : "bottom-3";

  return (
    <div style={styleVars} className="bg-paper relative h-full min-h-0 flex-col flex">
      {/* 专注段落样式：随组件内联注入 */}
      <style>{FOCUS_MODE_STYLE}</style>
      {findOpen ? (
        <FindReplaceBar
          editor={editor}
          open
          focusRequest={findRequest}
          onClose={() => setFindOpen(false)}
          className={findPlacement}
        />
      ) : null}
      {immersive ? (
        <div className="items-center gap-2 absolute right-3 top-3 z-20 flex">
          <SaveButton saving={saveState === "saving"} onSave={props.onSave} />
          <FloatingIconAction
            caption={tr("打开 AI 助手")}
            tip={tr("打开 AI 助手（Alt+J）")}
            onClick={props.onAskAi}
            className="border-line bg-surface/90 text-accent shadow-xs backdrop-blur hover:bg-surface"
          >
            <MessagesSquare className="size-4" />
          </FloatingIconAction>
          <FloatingIconAction
            caption={tr("退出沉浸")}
            tip={tr("退出沉浸")}
            onClick={props.onExitImmersive}
            className="border-line bg-surface/90 text-ink shadow-xs backdrop-blur hover:bg-surface"
          >
            <Minimize2 className="size-4" />
          </FloatingIconAction>
        </div>
      ) : null}
      <div ref={scrollRef} data-prose-scroll className="overflow-y-auto scroll-thin min-h-0 flex-1">
        <div
          className="yf-editor-page mx-auto w-full pb-24 sm:pb-32"
          style={pageStyle}
          data-inline-hints={props.showInlineHints ? "on" : "off"}
        >
          <input
            value={title}
            disabled={pendingReview}
            onChange={(event) => props.onTitleChange(event.target.value)}
            placeholder={tr("未命名章节")}
            aria-label={tr("章节标题")}
            className={cn(
              "w-full border-0 bg-transparent font-serif text-[26px] font-semibold leading-tight tracking-wide text-ink sm:text-[30px] outline-none placeholder:text-ink-4",
              immersive && "text-center",
            )}
          />
          {immersive ? (
            <div className="text-[11.5px] text-ink-4 mb-8 mt-3 flex items-center justify-center gap-3">
              <span className="tabular-nums">{wordsLabel}</span>
              <InlineDot />
              <SaveIndicator showIdle={false} lastSavedAt={lastSavedAt} state={saveState} />
            </div>
          ) : (
            <div className="mb-4 mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line/70 pb-2 sm:mb-7 sm:mt-3 sm:gap-y-2 sm:pb-3">
              <StatusMenu onChange={props.onStatusChange} status={status} />
              <span className="text-[11.5px] tabular-nums text-ink-4">{wordsLabel}</span>
              {updatedAt && (
                <span className="text-[11.5px] text-ink-4">
                  {tr("更新于 {date}", { date: formatDateTime(updatedAt) })}
                </span>
              )}
            </div>
          )}
          {/* AI 快捷任务收进格式工具栏下拉入口 */}
          {!immersive && (
            <FormatToolbar
              editor={editor}
              className={cn(
                "border-b border-line/70 bg-paper mb-4 py-1.5 sm:mb-6 sm:py-2",
                !pendingReview && "sticky top-0 z-20",
              )}
            >
              {props.aiBar}
            </FormatToolbar>
          )}
          {editor ? (
            <>
              {review && pendingReview && reviewNode}
              <div className={pendingReview ? "hidden" : ""}>
                <EditorContent editor={editor} />
              </div>
              <Sheet
                open={Boolean(review && !pendingReview)}
                onClose={closeReview}
                title={tr("历史改动对比")}
                width={760}
              >
                {review && !pendingReview ? <div className="p-5">{reviewNode}</div> : null}
              </Sheet>
            </>
          ) : (
            <div className="space-y-2.5 pt-2">
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-11/12" />
              <Skeleton className="h-4 w-4/5" />
            </div>
          )}
        </div>
      </div>
      {/* 底部状态区 */}
      {immersive ? (
        <div className="items-center gap-2 pointer-events-none absolute bottom-4 right-4 flex">
          <span className="items-center gap-2 rounded-full border border-line bg-surface/85 px-3 py-1.5 text-[11px] text-ink-3 shadow-xs backdrop-blur pointer-events-auto inline-flex">
            <span className="tabular-nums">{wordsLabel}</span>
            <InlineDot />
            <SaveIndicator state={saveState} lastSavedAt={lastSavedAt} showIdle={false} />
            <InlineDot />
            <button
              type="button"
              onClick={props.onExitImmersive}
              className="inline-flex items-center gap-1 text-accent transition-opacity hover:opacity-80"
            >
              <Minimize2 className="size-3.5" />
              {tr("退出沉浸")}
            </button>
          </span>
        </div>
      ) : props.showStatusBar && (
        <EditorStatusBar
          wordCount={wordCount}
          paragraphCount={paragraphCount}
          selection={selection}
          saveState={saveState}
          lastSavedAt={lastSavedAt}
          typewriter={typewriter}
          focusParagraph={focusParagraph}
          onToggleTypewriter={() => setTypewriter((prev) => !prev)}
          onToggleFocusParagraph={() => setFocusParagraph((prev) => !prev)}
        />
      )}
      <SelectionToolbar
        editor={editor}
        selection={selection}
        chapterId={chapterId ?? ""}
        novelId={novelId}
        onAskAi={props.onAskAi}
        hidden={props.selectionToolbarHidden}
        entityHoverMap={entityHoverMap}
      />
      <EntityHoverCard
        containerRef={scrollRef}
        enabled={props.showInlineHints}
        entityHoverMap={entityHoverMap}
        suppressed={!selection.empty || Boolean(review) || Boolean(props.selectionToolbarHidden)}
      />
      {memeTrigger && props.memeEnabled && editor ? (
        <MemePicker
          novelId={novelId}
          chapterId={chapterId}
          query={memeTrigger.query}
          from={memeTrigger.from}
          to={memeTrigger.to}
          anchor={memeTrigger.anchor}
          onPick={(meme) => {
            if (!editor || editor.isDestroyed) return;
            assignMemeTrigger(null);
            editor.chain().focus().insertContentAt({ from: memeTrigger.from, to: memeTrigger.to }, meme.phrase).run();
          }}
          onClose={closeMemePicker}
        />
      ) : null}
    </div>
  );
}
