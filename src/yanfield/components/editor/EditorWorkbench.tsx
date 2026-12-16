"use client";

import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import type { Editor } from "@tiptap/react";
import { Feather, Plus } from "lucide-react";

import { Button, EmptyState, useToast } from "@/components/ui/kit";
import { AiTaskBar } from "@/components/ai/AiTaskBar";
import { novelBackTarget } from "@/lib/app-nav";
import { apiPost, notifyDataChanged, useApi, useDataChanged } from "@/lib/client/api";
import { cn } from "@/lib/ui/cn";
import { useT } from "@/lib/i18n";
import { useLocalStorageState, usePanelBreakpoints, useResizePanel } from "@/lib/ui/hooks";
import { narrowDrawerReducer, type NarrowDrawer } from "@/lib/ui/panel-layout";
import { useOverlayMotion } from "@/lib/ui/overlay-motion";
import { useAmbientSprint } from "@/lib/ui/use-ambient-sprint";
import { applySurfaceDataset, applyTheme, readSurfaceTheme } from "@/lib/ui/theme";
import { EditorBridgeProvider } from "@/lib/editor/bridge";
import { HAND_OFF_EVENT } from "@/lib/editor/hand-off";
import { emitFocusAi } from "@/lib/editor/events";
import { navigateAfterSaving, useEditorSaveGuard } from "@/lib/editor/navigation";
import { toOne } from "@/lib/editor/normalize";
import { readEditorLayoutSettings } from "@/lib/editor/settings";
import { findChapter, findVolumeOfChapter, flattenChapters, type SelectionInfo } from "@/lib/editor/types";
import { collectTextSegments, findMatches } from "@/lib/editor/find";
import { useChapterContent } from "@/lib/editor/useChapterContent";
import { useEditorBridgeValue } from "@/lib/editor/useEditorBridgeValue";
import { useNovelTree } from "@/lib/editor/useNovelTree";
import {
  DEFAULT_MEME_CONFIG,
  type AppSettings,
  type Chapter,
  type EntityHoverEntry,
  type MemoryChapterState,
} from "@/lib/types";
import { listenUniverseWorkbench } from "@/components/universe/open";
import { type ReviewLocateTarget } from "@/components/review/ReviewWorkbenchHost";
import { listenReviewWorkbench } from "@/components/review/open";
import { listenSandboxWorkbench } from "@/components/sandbox/open";
import { EditorCanvas, type ChapterEditorPosition } from "./EditorCanvas";
import { EditorHeader, type EditorTheme } from "./EditorHeader";
import { EditorRightRail } from "./EditorRightRail";
import { EditorErrorBoundary } from "./EditorErrorBoundary";
import { EditorError, EditorLoading, EditorNotFound } from "./EditorStates";
import { EditorWorkbenchOverlays, useWorkbenchDeepLinks } from "./EditorWorkbenchOverlays";
import { LeftPanel, type EditorLeftTab } from "./LeftPanel";
import type { ChapterMemoryStateMap } from "./ChapterTree";
import { useAgentReview } from "./use-agent-review";
import { useChapterSave } from "./use-chapter-save";
import { useEditorShortcuts } from "./use-editor-shortcuts";

const BLANK_SELECTION: SelectionInfo = { text: "", from: 0, to: 0, empty: true };

interface EditorWorkbenchProps {
  novelId: string;
  initialChapterId?: string | null;
}

interface MemorySnapshotPayload {
  chapters?: Array<{ id: string; state: MemoryChapterState; dirtyReason?: string | null }>;
  entityHoverMap?: Record<string, EntityHoverEntry>;
}

/**
 * 写作台总编排：目录树 + 章节草稿 + 自动保存 + EditorBridge 注入 + 三栏布局 + 沉浸模式 + 主题 + 快捷键。
 */
export function EditorWorkbench({ novelId, initialChapterId = null }: EditorWorkbenchProps) {
  const { toast } = useToast();
  const tr = useT();
  const saveGuard = useEditorSaveGuard();
  const [writingToolsOpen, setWritingToolsOpen] = useState(false);
  const ambient = useAmbientSprint(() => toast({ title: tr("冲刺完成"), tone: "success" }));

  const [activeTab, changeTab] = useLocalStorageState<EditorLeftTab>(`yanfield:editor:tab:${novelId}`, "toc");
  const [deskLeftOpen, setDeskLeftOpen] = useLocalStorageState<boolean>("yanfield:editor:left-open", true);
  const [deskRightOpen, setDeskRightOpen] = useLocalStorageState<boolean>("yanfield:editor:right-open", true);
  const [zen, setZen] = useLocalStorageState<boolean>("yanfield:editor:immersive", false);
  const [activeChapterId, setActiveChapterId] = useLocalStorageState<string | null>(`yanfield:editor:chapter:${novelId}`, null);
  const [initialChapterPending, setInitialChapterPending] = useState(Boolean(initialChapterId));
  const [appearance, setAppearance] = useState<EditorTheme>("light");
  const [currentSelection, setCurrentSelection] = useState<SelectionInfo>(BLANK_SELECTION);
  const [mountedEditor, setMountedEditor] = useState<{ instance: Editor; chapterId: string } | null>(null);

  const { width: panelWidth, isDesktop, isWide, size: panelSize } = usePanelBreakpoints();
  const [narrowDrawer, dispatchNarrowDrawer] = useReducer(narrowDrawerReducer, "none" as NarrowDrawer);
  const drawerLeftOpen = !isDesktop && narrowDrawer === "left";
  const drawerRightOpen = !isWide && narrowDrawer === "right";
  const rightDrawerRef = useRef<HTMLElement>(null);
  const { present: rightDrawerPresent, ...rightDrawerMotion } = useOverlayMotion(!isWide && drawerRightOpen, rightDrawerRef);
  useEffect(() => {
    dispatchNarrowDrawer({ type: "normalize", size: panelSize });
  }, [panelSize]);
  const [historyChapterId, setHistoryChapterId] = useState<string | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [pendingCommentLocation, setPendingCommentLocation] = useState<ReviewLocateTarget | null>(null);

  useEffect(() => {
    const closeFloating = () => {
      dispatchNarrowDrawer({ type: "close" });
      setPaletteOpen(false);
      setWritingToolsOpen(false);
    };
    const stopUniverse = listenUniverseWorkbench(closeFloating);
    const stopReview = listenReviewWorkbench(closeFloating);
    const stopSandbox = listenSandboxWorkbench(closeFloating);
    return () => {
      stopUniverse();
      stopReview();
      stopSandbox();
    };
  }, []);

  const settingsQuery = useApi<unknown>("/api/settings");
  const appSettings = toOne<AppSettings>(settingsQuery.data);

  const memoryQuery = useApi<MemorySnapshotPayload>(
    novelId ? `/api/memory/snapshot?novelId=${encodeURIComponent(novelId)}` : null,
  );
  useDataChanged(() => {
    void memoryQuery.refresh();
  }, ["memory", "chapters", "characters"]);

  const memoryStates = useMemo<ChapterMemoryStateMap>(() => {
    const table: ChapterMemoryStateMap = {};
    for (const entry of memoryQuery.data?.chapters ?? []) {
      table[entry.id] = { state: entry.state, dirtyReason: entry.dirtyReason ?? null };
    }
    return table;
  }, [memoryQuery.data]);
  const memesConfig = appSettings?.memes ?? DEFAULT_MEME_CONFIG;
  const memesEnabled = memesConfig.enabled;
  useEffect(() => {
    if (appSettings && !appSettings.memes.enabled && activeTab === "memes") {
      changeTab("toc");
    }
  }, [appSettings, activeTab, changeTab]);
  const editorFontSize = appSettings?.editorFontSize ?? 18;
  const editorLineHeight = appSettings?.editorLineHeight ?? 1.95;
  const firstLineIndent = appSettings?.firstLineIndent ?? true;
  const proseFont = appSettings?.proseFont ?? "serif";
  const editorLayout = readEditorLayoutSettings(appSettings);

  useEffect(() => {
    applySurfaceDataset("proseFont", proseFont === "sans" ? "sans" : null);
  }, [proseFont]);

  const bootChapterId = useRef(initialChapterId).current;
  const onTreeError = useCallback((message: string) => {
    toast({ title: tr("操作失败"), description: message, tone: "error" });
  }, [toast, tr]);
  const onTreeSuccess = useCallback((message: string) => {
    toast({ title: message, tone: "success" });
  }, [toast]);

  const { tree, initialChapter, loading, error, notFound, actions } = useNovelTree({
    novelId,
    initialChapterId: bootChapterId,
    onError: onTreeError,
    onSuccess: onTreeSuccess,
  });

  const chapters = useMemo(() => flattenChapters(tree), [tree]);
  const chapterMeta = useMemo(() => findChapter(tree, activeChapterId), [tree, activeChapterId]);
  const contentRequestId = initialChapterPending ? initialChapter?.id ?? null : chapterMeta?.id ?? null;
  const contentQuery = useChapterContent(contentRequestId, initialChapter);
  const chapter = useMemo(
    () => chapterMeta && contentQuery.data?.id === chapterMeta.id
      ? { ...contentQuery.data, volumeId: chapterMeta.volumeId, orderIndex: chapterMeta.orderIndex }
      : null,
    [chapterMeta, contentQuery.data],
  );
  const volume = useMemo(() => findVolumeOfChapter(tree, activeChapterId), [tree, activeChapterId]);

  const chapterIndex = useMemo(() => chapters.findIndex((item) => item.id === activeChapterId), [chapters, activeChapterId]);
  const previousChapter = chapterIndex > 0 ? chapters[chapterIndex - 1] : null;
  const followingChapter = chapterIndex >= 0 && chapterIndex < chapters.length - 1 ? chapters[chapterIndex + 1] : null;

  const editor = mountedEditor?.chapterId === activeChapterId ? mountedEditor?.instance ?? null : null;
  const {
    saveState,
    lastSavedAt,
    getSavedRevision,
    hasConflict,
    restoreRecovery,
    setTitle,
    setContent,
    setStatus,
    flush,
    adoptSaved,
    saveChapter,
    activeDraft,
    activeRecovery,
    discardRecoveryOpen,
    setDiscardRecoveryOpen,
    discardRecoveryLoading,
    useSavedVersion,
    directoryActions,
    currentChapterRef,
  } = useChapterSave({ chapter, chapterId: activeChapterId, settings: appSettings, actions, saveGuard, editor });

  const { router, pathname, linkedChapterId, routeRef, seenChapterLink, syncChapterRoute } = useWorkbenchDeepLinks({
    novelId,
    panelWidth,
    isDesktop,
    memeEnabled: memesEnabled,
    tab: activeTab,
    setTab: changeTab,
    setLeftOpen: setDeskLeftOpen,
    setPaletteOpen,
    setWritingToolsOpen,
    dispatchNarrowDrawer,
    flush,
  });

  const chapterSelection = useRef(0);
  const chapterPositions = useRef(new Map<string, ChapterEditorPosition>());
  const selectChapter = useCallback(async (nextId: string): Promise<boolean> => {
    const selectionId = ++chapterSelection.current;
    setPendingCommentLocation(null);
    try {
      if (nextId !== activeChapterId) {
        const leavingChapterId = activeChapterId;
        await flush();
        if (selectionId !== chapterSelection.current) return false;
        setActiveChapterId(nextId);
        // 切章自动抽取严格默认关闭；仅当作者显式开启 memoryAutoExtractOnLeave 时静默后台触发 auto_switch 节流
        if (leavingChapterId && appSettings?.memoryAutoExtractOnLeave === true) {
          void apiPost<{ skipped?: boolean }>("/api/memory/extract", {
            novelId,
            chapterId: leavingChapterId,
            trigger: "auto_switch",
          })
            .then((response) => {
              if (response && !response.skipped) notifyDataChanged("memory");
            })
            .catch(() => {
              /* 后台静默忽略节流或网络异常，不打扰写作 */
            });
        }
      }
      syncChapterRoute(nextId);
      dispatchNarrowDrawer({ type: "close" });
      return true;
    } catch {
      return false;
    }
  }, [activeChapterId, flush, novelId, setActiveChapterId, appSettings?.memoryAutoExtractOnLeave, syncChapterRoute]);

  const handleOpenMemoryReview = useCallback(async (targetChapterId: string) => {
    await selectChapter(targetChapterId);
    if (isWide) {
      setDeskRightOpen(true);
    } else {
      dispatchNarrowDrawer({ type: "open", side: "right" });
    }
  }, [isWide, selectChapter, setDeskRightOpen]);

  const locateComment = useCallback(async (target: ReviewLocateTarget): Promise<boolean> => {
    if (!chapters.some((item) => item.id === target.chapterId)) return false;
    const selected = await selectChapter(target.chapterId);
    if (!selected) return false;
    setPendingCommentLocation(target);
    const title = chapters.find((item) => item.id === target.chapterId)?.title ?? tr("当前章节");
    toast({
      title: tr("已切换到「{title}」", { title }),
      description: tr("正在定位批注引用；只会选中文字，不会修改正文。"),
    });
    return true;
  }, [chapters, selectChapter, toast, tr]);

  useEffect(() => {
    if (!pendingCommentLocation || pendingCommentLocation.chapterId !== activeChapterId || !editor || editor.isDestroyed) {
      return;
    }
    const found = findMatches(collectTextSegments(editor.state.doc), pendingCommentLocation.quote);
    if (found.length === 1) {
      const match = found[0];
      editor.commands.setTextSelection({ from: match.from, to: match.to });
      editor.commands.scrollIntoView();
      toast({ title: tr("已定位批注引用"), description: tr("引用已选中，正文未改动。"), tone: "success" });
    } else if (found.length > 1) {
      toast({ title: tr("引用不唯一"), description: tr("已切换章节，请手动查找这段文字；正文未改动。"), tone: "error" });
    } else {
      toast({ title: tr("未找到精确引用"), description: tr("已切换章节，请手动核对这段文字；正文未改动。"), tone: "error" });
    }
    setPendingCommentLocation(null);
  }, [pendingCommentLocation, activeChapterId, editor, toast, tr]);

  const initializedChapter = useRef(false);
  useEffect(() => {
    if (!tree) return;
    const hasChapter = (id: string | null) => chapters.some((item) => item.id === id);
    if (!initializedChapter.current) {
      initializedChapter.current = true;
      seenChapterLink.current = linkedChapterId;
      const initial = hasChapter(linkedChapterId)
        ? linkedChapterId
        : hasChapter(activeChapterId)
          ? activeChapterId
          : chapters[0]?.id ?? null;
      setActiveChapterId(initial);
      setInitialChapterPending(false);
      syncChapterRoute(initial);
      return;
    }
    if (linkedChapterId !== seenChapterLink.current) {
      seenChapterLink.current = linkedChapterId;
      if (linkedChapterId && hasChapter(linkedChapterId) && linkedChapterId !== activeChapterId) {
        void selectChapter(linkedChapterId).then((selected) => {
          const params = new URLSearchParams(routeRef.current.searchString);
          if (!selected && (params.get("chapterId") ?? params.get("chapter")) === linkedChapterId) {
            syncChapterRoute(activeChapterId);
          }
        });
        return;
      }
    }
    if (!hasChapter(activeChapterId)) {
      const fallback = chapters[0]?.id ?? null;
      if (fallback !== activeChapterId) setActiveChapterId(fallback);
      syncChapterRoute(fallback);
    }
  }, [tree, chapters, activeChapterId, linkedChapterId, routeRef, seenChapterLink, selectChapter, setActiveChapterId, syncChapterRoute]);

  const handleEditorReady = useCallback((instance: Editor | null, id: string | null) => {
    setMountedEditor((current) => instance && id ? { instance, chapterId: id } : current?.chapterId === id ? null : current);
  }, []);
  const rawBridge = useEditorBridgeValue(editor);
  useEffect(() => {
    setHistoryChapterId(null);
  }, [activeChapterId]);
  const syncSavedChapter = useCallback((saved: Chapter) => {
    if (currentChapterRef.current !== saved.id) return;
    adoptSaved(saved);
    actions.patchChapterLocal(saved.id, saved);
    editor?.commands.setContent(saved.content || "<p></p>", { emitUpdate: false });
  }, [adoptSaved, actions, currentChapterRef, editor]);
  const bridge = useMemo(() => rawBridge ? {
    ...rawBridge,
    getChapterId: () => activeChapterId,
    flush,
    setReadOnly: (locked: boolean) => editor?.setEditable(!locked, false),
    syncSaved: syncSavedChapter,
  } : null, [rawBridge, flush, syncSavedChapter, editor, activeChapterId]);

  async function withSavedChapter<T>(id: string, write: (expectedUpdatedAt: string) => Promise<T>): Promise<T> {
    const wasEditable = editor?.isEditable;
    if (wasEditable) editor?.setEditable(false, false);
    try {
      await flush();
      return await saveGuard.runExclusive(id, () => {
        const revision = getSavedRevision(id);
        if (currentChapterRef.current !== id || !revision) {
          throw new Error(tr("章节已有新修改，请重新打开后再操作"));
        }
        return write(revision);
      });
    } finally {
      if (wasEditable && editor && !editor.isDestroyed) editor.setEditable(true, false);
    }
  }

  const { review, closeReview } = useAgentReview({
    novelId,
    chapterId: activeChapterId,
    currentChapterRef,
    isDesktop,
    flush,
    actions,
    setChapterId: setActiveChapterId,
    setTab: changeTab,
    setLeftOpen: setDeskLeftOpen,
    dispatchNarrowDrawer,
    syncChapterRoute,
  });

  useEffect(() => {
    setAppearance(readSurfaceTheme());
  }, []);
  const toggleTheme = useCallback(() => {
    const next: EditorTheme = readSurfaceTheme() === "dark" ? "light" : "dark";
    applyTheme(next, true);
    setAppearance(next);
  }, []);

  useEffect(() => {
    if (!tree?.novel.title) return;
    document.title = `${tree.novel.title} · ${tr("写作台")}`;
  }, [tree?.novel.title, tr]);

  const leftPanel = useResizePanel(288, { min: 240, max: 320, side: "left" });
  const rightPanel = useResizePanel(384, { min: 320, max: 480, side: "right" });

  const toggleLeft = useCallback(() => {
    if (isDesktop) {
      setDeskLeftOpen((prev) => !prev);
    } else {
      dispatchNarrowDrawer({ type: "toggle", side: "left" });
    }
  }, [isDesktop, setDeskLeftOpen]);
  const toggleRight = useCallback(() => {
    if (isWide) {
      setDeskRightOpen((prev) => !prev);
    } else {
      dispatchNarrowDrawer({ type: "toggle", side: "right" });
    }
  }, [isWide, setDeskRightOpen]);
  const toggleImmersive = useCallback(() => {
    setZen((previous) => {
      const next = !previous;
      if (next) {
        setDeskRightOpen(false);
        dispatchNarrowDrawer({ type: "close" });
      }
      return next;
    });
  }, [setZen, setDeskRightOpen]);
  const exitImmersive = useCallback(() => setZen(false), [setZen]);

  const aiPanelVisible = isWide ? deskRightOpen : drawerRightOpen;
  const pendingAiFocusRef = useRef(false);
  const requestAiFocus = useCallback(() => {
    if (aiPanelVisible) {
      emitFocusAi();
      return;
    }
    pendingAiFocusRef.current = true;
    if (isWide) {
      setDeskRightOpen(true);
    } else {
      dispatchNarrowDrawer({ type: "open", side: "right" });
    }
  }, [aiPanelVisible, isWide, setDeskRightOpen]);

  useEffect(() => {
    if (!aiPanelVisible || !pendingAiFocusRef.current) return;
    pendingAiFocusRef.current = false;
    const timer = window.setTimeout(() => emitFocusAi(), 120);
    return () => window.clearTimeout(timer);
  }, [aiPanelVisible]);

  useEffect(() => {
    window.addEventListener(HAND_OFF_EVENT, requestAiFocus);
    return () => window.removeEventListener(HAND_OFF_EVENT, requestAiFocus);
  }, [requestAiFocus]);

  const back = novelBackTarget(pathname, novelId);
  const navigate = useCallback((href: string) => {
    void navigateAfterSaving(flush, () => router.push(href)).catch((cause) => {
      toast({
        title: tr("未能离开写作台"),
        description: cause instanceof Error ? cause.message : tr("请检查保存状态后重试。"),
        tone: "error",
      });
    });
  }, [flush, router, toast, tr]);
  const goBack = useCallback(() => navigate(back.href), [navigate, back.href]);
  const goOverview = useCallback(() => navigate(`/novel/${novelId}`), [navigate, novelId]);

  const { openLeftTab, closeNarrowDrawerAfterInsert } = useEditorShortcuts({
    isDesktop,
    memeEnabled: memesEnabled,
    immersive: zen,
    narrowDrawer,
    setTab: changeTab,
    setLeftOpen: setDeskLeftOpen,
    dispatchNarrowDrawer,
    setPaletteOpen,
    saveChapter,
    flush,
    requestAiFocus,
    toggleLeft,
    toggleRight,
    toggleImmersive,
    exitImmersive,
  });

  if (loading && !tree) return <EditorLoading />;
  if (notFound) return <EditorNotFound />;
  if (error && !tree) return <EditorError message={error} onRetry={() => void actions.refresh()} />;

  const title = activeDraft?.title ?? chapter?.title ?? "";
  const wordCount = activeDraft?.wordCount ?? chapter?.wordCount ?? 0;
  const status = activeDraft?.status ?? chapter?.status ?? "draft";
  const leftInlineVisible = isDesktop && deskLeftOpen && !zen;
  const showRightInline = isWide && deskRightOpen;
  const openToc = () => {
    setZen(false);
    openLeftTab("toc");
  };

  const headerProps = {
    novelId,
    novel: tree?.novel ?? null,
    volumeTitle: volume?.title ?? null,
    title,
    saveState: activeRecovery ? "dirty" as const : saveState,
    lastSavedAt,
    immersive: zen,
    leftCollapsed: isDesktop ? !deskLeftOpen : !drawerLeftOpen,
    rightCollapsed: isWide ? !deskRightOpen : !drawerRightOpen,
    theme: appearance,
    onBack: goBack,
    onOverview: goOverview,
    onSave: saveChapter,
    canSave: Boolean(activeDraft) && !activeRecovery,
    onOpenHistory: activeChapterId && activeDraft && !activeRecovery
      ? () => setHistoryChapterId(activeChapterId)
      : undefined,
    backLabel: back.label,
    onToggleLeft: toggleLeft,
    onToggleRight: toggleRight,
    onToggleImmersive: toggleImmersive,
    onToggleTheme: toggleTheme,
    onOpenWritingTools: () => setWritingToolsOpen(true),
    chapterPosition: chapterIndex >= 0 ? chapterIndex + 1 : null,
    chapterTotal: chapters.length,
    prevChapterTitle: previousChapter?.title ?? null,
    nextChapterTitle: followingChapter?.title ?? null,
    onPrevChapter: previousChapter ? () => selectChapter(previousChapter.id) : undefined,
    onNextChapter: followingChapter ? () => selectChapter(followingChapter.id) : undefined,
  };

  const leftPanelProps = {
    novelId,
    tree,
    loading,
    currentChapterId: activeChapterId,
    currentVolumeId: volume?.id ?? null,
    tab: activeTab,
    onTabChange: changeTab,
    actions: directoryActions,
    onSelectChapter: selectChapter,
    memeEnabled: memesEnabled,
    memeConfig: memesConfig,
    onMemeInserted: closeNarrowDrawerAfterInsert,
    memoryStates,
    onOpenMemoryReview: (id: string) => void handleOpenMemoryReview(id),
  };

  const canvasProps = chapter && activeDraft ? {
    novelId,
    chapterId: chapter.id,
    chapterPositions: chapterPositions.current,
    initialContent: activeDraft.content,
    title,
    status,
    wordCount,
    saveState,
    lastSavedAt,
    updatedAt: chapter.updatedAt,
    immersive: zen,
    fontSize: editorFontSize,
    lineHeight: editorLineHeight,
    firstLineIndent,
    fontWeight: editorLayout.editorFontWeight,
    letterSpacing: editorLayout.editorLetterSpacing,
    paragraphSpacing: editorLayout.paragraphSpacing,
    pagePaddingX: editorLayout.pagePaddingX,
    pagePaddingY: editorLayout.pagePaddingY,
    maxContentWidth: editorLayout.maxContentWidth,
    showStatusBar: editorLayout.showStatusBar,
    showInlineHints: editorLayout.showInlineHints,
    onTitleChange: setTitle,
    onContentChange: setContent,
    onStatusChange: setStatus,
    onEditorReady: handleEditorReady,
    onSelectionChange: setCurrentSelection,
    onAskAi: requestAiFocus,
    selectionToolbarHidden: narrowDrawer !== "none",
    memeEnabled: memesEnabled,
    entityHoverMap: memoryQuery.data?.entityHoverMap,
    onExitImmersive: exitImmersive,
    onSave: saveChapter,
    review,
    onCloseReview: closeReview,
    aiBar: (
      <EditorErrorBoundary resetKey={`tasks:${chapter.id}`} title={tr("AI 快捷任务")}>
        <AiTaskBar
          novelId={novelId}
          chapterId={chapter.id}
          selection={currentSelection.empty ? undefined : currentSelection.text}
          context={appSettings?.defaultContext}
        />
      </EditorErrorBoundary>
    ),
  } : null;

  const overlaysProps = {
    novelId,
    tree,
    loading,
    chapters,
    chapterId: activeChapterId,
    volumeId: volume?.id ?? null,
    title,
    content: activeDraft?.content ?? chapter?.content ?? "",
    tab: activeTab,
    setTab: changeTab,
    directoryActions,
    selectChapter,
    memeEnabled: memesEnabled,
    memeConfig: memesConfig,
    closeNarrowDrawerAfterInsert,
    isDesktop,
    drawerLeftOpen,
    immersive: zen,
    closeNarrowDrawer: () => dispatchNarrowDrawer({ type: "close" }),
    historyChapterId,
    onCloseHistory: () => setHistoryChapterId(null),
    withSavedChapter,
    syncSavedChapter,
    discardRecoveryOpen,
    discardRecoveryLoading,
    onCloseDiscardRecovery: () => setDiscardRecoveryOpen(false),
    onConfirmDiscardRecovery: () => void useSavedVersion(),
    flush,
    selection: currentSelection,
    locateComment,
    writingToolsOpen,
    onCloseWritingTools: () => setWritingToolsOpen(false),
    ambient,
    paletteOpen,
    setPaletteOpen,
    openLeftTab,
  };

  return (
    <EditorBridgeProvider value={bridge}>
      <div className="flex h-full min-h-0 flex-col overflow-hidden bg-paper text-ink">
        {!zen && <EditorHeader {...headerProps} />}

        <div className="relative flex min-h-0 flex-1">
          {isDesktop && (
            <>
              <aside
                style={{ width: Math.min(leftPanel.width, panelWidth * 0.28) }}
                className={cn("min-h-0 shrink-0 overflow-hidden", leftInlineVisible ? "flex" : "hidden")}
                aria-label={tr("目录、章纲、设定、档案与叙事")}
                aria-hidden={leftInlineVisible ? undefined : true}
              >
                <LeftPanel {...leftPanelProps} />
              </aside>
              {leftInlineVisible && (
                <div
                  role="separator"
                  aria-orientation="vertical"
                  aria-label={tr("拖拽调整左栏宽度")}
                  onPointerDown={leftPanel.onPointerDown}
                  className="w-1 shrink-0 cursor-col-resize border-r border-line bg-surface-2/40 transition-colors duration-150 hover:bg-accent-soft"
                />
              )}
            </>
          )}

          <main className="flex min-h-0 min-w-0 flex-1 flex-col">
            {hasConflict && !activeRecovery && (
              <div
                role="alert"
                className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-surface px-4 py-2 text-sm text-ink"
              >
                <p className="flex-1">
                  {tr("章节已有新修改。请复制需要保留的内容，再打开已保存版本合并。")}
                </p>
                <Button size="sm" variant="secondary" onClick={() => setDiscardRecoveryOpen(true)}>
                  {tr("使用已保存版本")}
                </Button>
              </div>
            )}
            {contentQuery.error && !chapter ? (
              <div role="alert" className="m-auto space-y-3 p-6 text-sm text-ink-3">
                <p>{tr("正文加载失败：{error}", { error: contentQuery.error })}</p>
                <button type="button" className="text-accent" onClick={() => void contentQuery.refresh()}>
                  {tr("重新加载")}
                </button>
              </div>
            ) : chapterMeta && !chapter ? (
              <p role="status" className="m-auto text-sm text-ink-4">
                {tr("正在加载正文…")}
              </p>
            ) : chapter && !activeDraft ? (
              <p role="status" className="m-auto text-sm text-ink-4">
                {tr("正在加载草稿…")}
              </p>
            ) : chapter && activeRecovery ? (
              <div className="flex h-full items-center justify-center">
                <EmptyState
                  icon={<Feather className="size-5" />}
                  title={tr("发现未保存的临时草稿")}
                  description={tr("上次离开时未能确认保存。恢复草稿后可以核对内容。如果已保存版本有变化，请手动合并需要保留的内容。临时草稿只保存在此浏览器标签页中。")}
                  action={
                    <div className="flex flex-wrap justify-center gap-2">
                      <Button variant="primary" onClick={restoreRecovery}>
                        {tr("恢复临时草稿")}
                      </Button>
                      <Button variant="secondary" onClick={() => setDiscardRecoveryOpen(true)}>
                        {tr("使用已保存版本")}
                      </Button>
                    </div>
                  }
                />
              </div>
            ) : canvasProps && chapter ? (
              <EditorCanvas key={chapter.id} {...canvasProps} />
            ) : (
              <div className="flex h-full items-center justify-center px-6">
                <EmptyState
                  icon={<Feather className="size-5" />}
                  title={chapters.length === 0 ? tr("这份作品还没有章节") : tr("选择一章开始写")}
                  description={chapters.length === 0
                    ? tr("先在左侧目录新建一章；写下的每个字都会自动保存在本地。")
                    : tr("从左侧目录点开一章，或者新建一章继续往下写。")}
                  action={
                    <Button variant="primary" size="sm" icon={<Plus className="size-3.5" />} onClick={openToc}>
                      {tr("打开目录")}
                    </Button>
                  }
                />
              </div>
            )}
          </main>

          {showRightInline && (
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label={tr("拖拽调整右栏宽度")}
              onPointerDown={rightPanel.onPointerDown}
              className="w-1 shrink-0 cursor-col-resize border-l border-line bg-surface-2/40 hover:bg-accent-soft"
            />
          )}
          {!isWide && rightDrawerPresent && (
            <button
              type="button"
              {...rightDrawerMotion}
              aria-label={tr("关闭助手遮罩")}
              className="yf-backdrop-motion absolute inset-0 z-40 bg-black/30"
              onClick={() => dispatchNarrowDrawer({ type: "close" })}
            />
          )}
          <aside
            ref={rightDrawerRef}
            {...(!isWide ? rightDrawerMotion : {})}
            style={{
              width: isWide ? Math.min(rightPanel.width, panelWidth * 0.38) : 440,
              maxWidth: "100%",
            }}
            className={cn(
              "min-h-0 min-w-0 shrink-0 overflow-hidden bg-surface",
              isWide
                ? (showRightInline ? "flex" : "hidden")
                : (rightDrawerPresent ? "yf-drawer-motion absolute inset-y-0 right-0 z-50 flex shadow-float" : "hidden"),
            )}
            aria-label={tr("AI 协作面板")}
            role={!isWide && drawerRightOpen ? "dialog" : undefined}
            aria-modal={!isWide && drawerRightOpen ? true : undefined}
          >
            <EditorRightRail
              novelId={novelId}
              chapterId={chapterMeta?.id ?? null}
              chapterTitle={chapter ? title : chapterMeta?.title ?? null}
              onClose={() => (isWide ? setDeskRightOpen(false) : dispatchNarrowDrawer({ type: "close" }))}
            />
          </aside>
        </div>

        <EditorWorkbenchOverlays {...overlaysProps} />

        <span className="sr-only" aria-live="polite">
          {currentSelection.empty ? "" : tr("已选中 {n} 字", { n: currentSelection.text.length })}
        </span>
      </div>
    </EditorBridgeProvider>
  );
}
