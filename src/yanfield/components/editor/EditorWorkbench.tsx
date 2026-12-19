"use client";

import { useEffect, useCallback, useMemo, type ReactNode, useState, useReducer, useRef } from "react";
import { type Editor } from "@tiptap/react";
import { Feather, Plus } from "lucide-react";
import { AiTaskBar } from "@/components/ai/AiTaskBar";
import { listenReviewWorkbench } from "@/components/review/open";
import { type ReviewLocateTarget } from "@/components/review/ReviewWorkbenchHost";
import { listenSandboxWorkbench } from "@/components/sandbox/open";
import { Button, EmptyState, useToast } from "@/components/ui/kit";
import { listenUniverseWorkbench } from "@/components/universe/open";
import { novelBackTarget } from "@/lib/app-nav";
import { apiPost, useDataChanged, useApi, notifyDataChanged } from "@/lib/client/api";
import { EditorBridgeProvider } from "@/lib/editor/bridge";
import { useChapterContent } from "@/lib/editor/useChapterContent";
import { useEditorBridgeValue } from "@/lib/editor/useEditorBridgeValue";
import { useNovelTree } from "@/lib/editor/useNovelTree";
import { flattenChapters, findVolumeOfChapter, findChapter, type SelectionInfo } from "@/lib/editor/types";
import { readEditorLayoutSettings } from "@/lib/editor/settings";
import { navigateAfterSaving, useEditorSaveGuard } from "@/lib/editor/navigation";
import { HAND_OFF_EVENT } from "@/lib/editor/hand-off";
import { collectTextSegments, findMatches } from "@/lib/editor/find";
import { emitFocusAi } from "@/lib/editor/events";
import { toOne } from "@/lib/editor/normalize";
import { useT } from "@/lib/i18n";
import { DEFAULT_MEME_CONFIG, type AppSettings, type Chapter, type EntityHoverEntry, type MemoryChapterState } from "@/lib/types";
import { cn } from "@/lib/ui/cn";
import { useLocalStorageState, usePanelBreakpoints, useResizePanel } from "@/lib/ui/hooks";
import { useOverlayMotion } from "@/lib/ui/overlay-motion";
import { narrowDrawerReducer, type NarrowDrawer } from "@/lib/ui/panel-layout";
import { applyTheme, applySurfaceDataset, readSurfaceTheme } from "@/lib/ui/theme";
import { useAmbientSprint } from "@/lib/ui/use-ambient-sprint";
import { type ChapterMemoryStateMap } from "./ChapterTree";
import { EditorCanvas, type ChapterEditorPosition } from "./EditorCanvas";
import { EditorErrorBoundary } from "./EditorErrorBoundary";
import { type EditorTheme, EditorHeader } from "./EditorHeader";
import { EditorRightRail } from "./EditorRightRail";
import { EditorError, EditorNotFound, EditorLoading } from "./EditorStates";
import { EditorWorkbenchOverlays, useWorkbenchDeepLinks } from "./EditorWorkbenchOverlays";
import { LeftPanel, type EditorLeftTab } from "./LeftPanel";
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
function RecoveryPrompt({ onDiscard, onRestore }: { onDiscard: () => void; onRestore: () => void }) {
  const tr = useT();
  const title = tr("发现未保存的临时草稿");
  const description = tr("上次离开时未能确认保存。") + tr("恢复草稿后可以核对内容。") + tr("如果已保存版本有变化，请手动合并需要保留的内容。") + tr("临时草稿只保存在此浏览器标签页中。");
  const actions = (
    <div className="flex flex-wrap justify-center gap-2">
      <Button onClick={onDiscard} variant="secondary">{tr("使用已保存版本")}</Button>
      <Button onClick={onRestore} variant="primary">{tr("恢复临时草稿")}</Button>
    </div>
  );
  return (
    <div className="flex h-full items-center justify-center">
      <EmptyState
        icon={<Feather className="size-5" />}
        title={title}
        description={description}
        action={actions}
      />
    </div>
  );
}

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
    toast({ description: message, tone: "error", title: tr("操作失败") });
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
    const knownIds = new Set(chapters.map((entry) => entry.id));
    if (!initializedChapter.current) {
      initializedChapter.current = true;
      seenChapterLink.current = linkedChapterId;
      let initial = chapters[0]?.id ?? null;
      if (linkedChapterId && knownIds.has(linkedChapterId)) initial = linkedChapterId;
      else if (activeChapterId !== null && knownIds.has(activeChapterId)) initial = activeChapterId;
      setActiveChapterId(initial);
      setInitialChapterPending(false);
      syncChapterRoute(initial);
      return;
    }
    if (linkedChapterId !== seenChapterLink.current) {
      seenChapterLink.current = linkedChapterId;
      if (linkedChapterId && knownIds.has(linkedChapterId) && linkedChapterId !== activeChapterId) {
        void selectChapter(linkedChapterId).then((selected) => {
          if (selected) return;
          const query = new URLSearchParams(routeRef.current.searchString);
          const requested = query.get("chapterId") ?? query.get("chapter");
          if (requested === linkedChapterId) syncChapterRoute(activeChapterId);
        });
        return;
      }
    }
    if (!knownIds.has(activeChapterId ?? "")) {
      const fallback = chapters[0]?.id ?? null;
      if (fallback !== activeChapterId) setActiveChapterId(fallback);
      syncChapterRoute(fallback);
    }
  }, [tree, chapters, activeChapterId, linkedChapterId, routeRef, seenChapterLink, selectChapter, setActiveChapterId, syncChapterRoute]);

  const handleEditorReady = useCallback((instance: Editor | null, id: string | null) => {
    setMountedEditor((prev) => {
      if (instance && id) return { instance, chapterId: id };
      return prev?.chapterId === id ? null : prev;
    });
  }, []);
  const rawBridge = useEditorBridgeValue(editor);
  useEffect(() => {
    setHistoryChapterId(null);
  }, [activeChapterId]);
  const syncSavedChapter = useCallback((saved: Chapter) => {
    if (currentChapterRef.current !== saved.id) return;
    adoptSaved(saved);
    actions.patchChapterLocal(saved.id, saved);
    if (editor) editor.commands.setContent(saved.content || "<p></p>", { emitUpdate: false });
  }, [adoptSaved, actions, currentChapterRef, editor]);
  const bridge = useMemo(() => rawBridge ? {
    ...rawBridge,
    getChapterId: () => activeChapterId,
    flush,
    setReadOnly: (locked: boolean) => editor?.setEditable(!locked, false),
    syncSaved: syncSavedChapter,
  } : null, [rawBridge, flush, syncSavedChapter, editor, activeChapterId]);

  async function withSavedChapter<T>(targetId: string, mutate: (updatedAt: string) => Promise<T>): Promise<T> {
    const restoreEditable = editor?.isEditable === true;
    if (restoreEditable) editor?.setEditable(false, false);
    const applyWrite = () => {
      const savedAt = getSavedRevision(targetId);
      if (currentChapterRef.current !== targetId || !savedAt) {
        throw new Error(tr("章节已有新修改，请重新打开后再操作"));
      }
      return mutate(savedAt);
    };
    try {
      await flush();
      return await saveGuard.runExclusive(targetId, applyWrite);
    } finally {
      if (restoreEditable && editor && !editor.isDestroyed) editor.setEditable(true, false);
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

  const rightPanel = useResizePanel(384, { side: "right", max: 480, min: 320 });
  const leftPanel = useResizePanel(288, { side: "left", max: 320, min: 240 });

  useEffect(() => {
    setAppearance(readSurfaceTheme());
  }, []);

  const toggleTheme = useCallback(() => {
    const goingDark = readSurfaceTheme() !== "dark";
    const nextTheme: EditorTheme = goingDark ? "dark" : "light";
    applyTheme(nextTheme, true);
    setAppearance(nextTheme);
  }, []);

  const novelHeading = tree?.novel.title;
  useEffect(() => {
    if (novelHeading) document.title = `${novelHeading} · ${tr("写作台")}`;
  }, [novelHeading, tr]);

  const toggleLeft = useCallback(() => {
    if (!isDesktop) {
      dispatchNarrowDrawer({ side: "left", type: "toggle" });
      return;
    }
    setDeskLeftOpen((prev) => !prev);
  }, [isDesktop, setDeskLeftOpen]);
  const toggleRight = useCallback(() => {
    if (!isWide) {
      dispatchNarrowDrawer({ side: "right", type: "toggle" });
      return;
    }
    setDeskRightOpen((prev) => !prev);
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
    if (isWide) setDeskRightOpen(true);
    else dispatchNarrowDrawer({ side: "right", type: "open" });
  }, [aiPanelVisible, isWide, setDeskRightOpen]);

  useEffect(() => {
    const onHandOff = () => requestAiFocus();
    window.addEventListener(HAND_OFF_EVENT, onHandOff);
    return () => window.removeEventListener(HAND_OFF_EVENT, onHandOff);
  }, [requestAiFocus]);

  useEffect(() => {
    if (!aiPanelVisible || !pendingAiFocusRef.current) return;
    pendingAiFocusRef.current = false;
    const pending = window.setTimeout(() => emitFocusAi(), 120);
    return () => window.clearTimeout(pending);
  }, [aiPanelVisible]);

  const back = novelBackTarget(pathname, novelId);
  const leaveTo = useCallback((href: string) => {
    const leaving = navigateAfterSaving(flush, () => router.push(href));
    leaving.catch((cause) => {
      const detail = cause instanceof Error ? cause.message : tr("请检查保存状态后重试。");
      toast({ tone: "error", description: detail, title: tr("未能离开写作台") });
    });
  }, [flush, router, toast, tr]);
  const goBack = useCallback(() => leaveTo(back.href), [leaveTo, back.href]);
  const goOverview = useCallback(() => leaveTo(`/novel/${novelId}`), [leaveTo, novelId]);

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

  let screen: ReactNode = null;
  if (loading && !tree) screen = <EditorLoading />;
  else if (notFound) screen = <EditorNotFound />;
  else if (error && !tree) screen = <EditorError message={error} onRetry={() => void actions.refresh()} />;
  if (screen) return screen;

  const pickValue = <T,>(draftValue: T | undefined, chapterValue: T | undefined, fallback: T): T =>
    draftValue !== undefined ? draftValue : chapterValue !== undefined ? chapterValue : fallback;
  const title = pickValue(activeDraft?.title, chapter?.title, "");
  const wordCount = pickValue(activeDraft?.wordCount, chapter?.wordCount, 0);
  const status = pickValue(activeDraft?.status, chapter?.status, "draft");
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
      <EditorErrorBoundary title={tr("AI 快捷任务")} resetKey={`tasks:${chapter.id}`}>
        <AiTaskBar
          context={appSettings?.defaultContext}
          selection={currentSelection.empty ? undefined : currentSelection.text}
          chapterId={chapter.id}
          novelId={novelId}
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
    onCloseDiscardRecovery: () => {
      if (!discardRecoveryLoading) setDiscardRecoveryOpen(false);
    },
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

  let stageContent: ReactNode;
  if (contentQuery.error && !chapter) {
    stageContent = (
      <div role="alert" className="m-auto space-y-3 p-6 text-[14px] text-ink-3">
        <p>{tr("正文加载失败：{error}", { error: contentQuery.error })}</p>
        <button type="button" className="text-accent" onClick={() => void contentQuery.refresh()}>
          {tr("重新加载")}
        </button>
      </div>
    );
  } else if (chapterMeta && !chapter) {
    stageContent = <p role="status" className="m-auto text-[14px] text-ink-4">{tr("正在加载正文…")}</p>;
  } else if (chapter && !activeDraft) {
    stageContent = <p role="status" className="m-auto text-[14px] text-ink-4">{tr("正在加载草稿…")}</p>;
  } else if (chapter && activeRecovery) {
    stageContent = <RecoveryPrompt onDiscard={() => setDiscardRecoveryOpen(true)} onRestore={restoreRecovery} />;
  } else if (canvasProps && chapter) {
    stageContent = <EditorCanvas key={chapter.id} {...canvasProps} />;
  } else if (chapters.length === 0) {
    stageContent = (
      <div className="flex h-full items-center justify-center px-6">
        <EmptyState
          icon={<Feather className="size-5" />}
          title={tr("这份作品还没有章节")}
          description={tr("先在左侧目录新建一章；写下的每个字都会自动保存在本地。")}
          action={<Button onClick={openToc} icon={<Plus className="size-3.5" />} size="sm" variant="primary">{tr("打开目录")}</Button>}
        />
      </div>
    );
  } else {
    stageContent = (
      <div className="flex h-full items-center justify-center px-6">
        <EmptyState
          icon={<Feather className="size-5" />}
          title={tr("选择一章开始写")}
          description={tr("从左侧目录点开一章，或者新建一章继续往下写。")}
          action={<Button onClick={openToc} icon={<Plus className="size-3.5" />} size="sm" variant="primary">{tr("打开目录")}</Button>}
        />
      </div>
    );
  }

  const conflictNotice = hasConflict && !activeRecovery ? (
    <div role="alert" className="text-[14px] py-2 px-4 bg-surface border-line border-b gap-2 items-center flex-wrap shrink-0 flex text-ink">
      <span className="flex-1">{tr("章节已有新修改。请复制需要保留的内容，")}{tr("再打开已保存版本合并。")}</span>
      <Button onClick={() => setDiscardRecoveryOpen(true)} variant="secondary" size="sm">{tr("使用已保存版本")}</Button>
    </div>
  ) : null;

  return (
    <EditorBridgeProvider value={bridge}>
      <div className="bg-paper overflow-hidden flex-col min-h-0 h-full flex text-ink">
        {!zen && <EditorHeader {...headerProps} />}

        <div className="min-h-0 flex relative flex-1">
          {isDesktop && (
            <>
              <aside
                style={{ width: Math.min(leftPanel.width, panelWidth * 0.28) }}
                className={cn("shrink-0 min-h-0 overflow-hidden", leftInlineVisible ? "flex" : "hidden")}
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
                  className="duration-150 transition-colors bg-surface-2/40 border-line border-r cursor-col-resize shrink-0 w-1 hover:bg-accent-soft"
                />
              )}
            </>
          )}

          <main className="flex min-h-0 min-w-0 flex-1 flex-col">
            {conflictNotice}
            {stageContent}
          </main>

          {showRightInline ? (
            <div
              aria-label={tr("拖拽调整右栏宽度")}
              aria-orientation="vertical"
              onPointerDown={rightPanel.onPointerDown}
              role="separator"
              className="bg-surface-2/40 border-line border-l cursor-col-resize shrink-0 w-1 hover:bg-accent-soft"
            />
          ) : null}
          {!isWide && rightDrawerPresent && (
            <button
              type="button"
              {...rightDrawerMotion}
              aria-label={tr("关闭助手遮罩")}
              className="z-40 inset-0 absolute yf-backdrop-motion bg-black/30"
              onClick={() => dispatchNarrowDrawer({ type: "close" })}
            />
          )}
          <aside
            aria-modal={!isWide && drawerRightOpen ? true : undefined}
            role={!isWide && drawerRightOpen ? "dialog" : undefined}
            ref={rightDrawerRef}
            {...(!isWide ? rightDrawerMotion : {})}
            style={{
              maxWidth: "100%",
              width: isWide ? Math.min(rightPanel.width, panelWidth * 0.38) : 440,
            }}
            className={cn(
              "shrink-0 min-w-0 min-h-0 bg-surface overflow-hidden",
              isWide
                ? (showRightInline ? "flex" : "hidden")
                : (rightDrawerPresent ? "shadow-float z-50 right-0 inset-y-0 absolute yf-drawer-motion flex" : "hidden"),
            )}
            aria-label={tr("AI 协作面板")}
          >
            <EditorRightRail
              onClose={() => (isWide ? setDeskRightOpen(false) : dispatchNarrowDrawer({ type: "close" }))}
              chapterTitle={chapter ? title : chapterMeta?.title ?? null}
              chapterId={chapterMeta?.id ?? null}
              novelId={novelId}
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
