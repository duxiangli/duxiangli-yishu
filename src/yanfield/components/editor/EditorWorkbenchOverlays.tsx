"use client";

import * as React from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { apiPatch, apiPost, notifyDataChanged } from "@/lib/client/api";
import type { ChapterVersionSummary } from "@/lib/chapter-version";
import type { NovelTree, SelectionInfo, TreeActions } from "@/lib/editor/types";
import { useT } from "@/lib/i18n";
import type { Chapter, MemeConfig } from "@/lib/types";
import { ConfirmDialog, Sheet, useToast } from "@/components/ui/kit";
import { NarrativeWorkbenchHost } from "@/components/narrative/NarrativeWorkbenchHost";
import { openReviewWorkbench } from "@/components/review/open";
import { ReviewWorkbenchHost, type ReviewLocateTarget } from "@/components/review/ReviewWorkbenchHost";
import { SandboxWorkbenchHost } from "@/components/sandbox/SandboxWorkbenchHost";
import { openSandboxWorkbench } from "@/components/sandbox/open";
import { openSparkInbox } from "@/components/spark/open";
import { UniverseWorkbenchHost } from "@/components/universe/UniverseWorkbenchHost";
import { openUniverseWorkbench } from "@/components/universe/open";
import { ChapterHistory } from "./ChapterHistory";
import { CommandPalette } from "./CommandPalette";
import { LeftPanel, type EditorLeftTab } from "./LeftPanel";
import { ReferenceWindowsHost } from "./ReferenceWindows";
import { WritingToolsPanel } from "./WritingToolsPanel";

interface EditorWorkbenchOverlaysProps {
  novelId: string;
  tree: NovelTree | null;
  loading: boolean;
  chapters: Chapter[];
  chapterId: string | null;
  volumeId: string | null;
  title: string;
  content: string;
  tab: EditorLeftTab;
  setTab: (value: EditorLeftTab) => void;
  directoryActions: TreeActions;
  selectChapter: (id: string) => Promise<boolean>;
  memeEnabled: boolean;
  memeConfig: MemeConfig;
  closeNarrowDrawerAfterInsert: () => void;
  isDesktop: boolean;
  drawerLeftOpen: boolean;
  immersive: boolean;
  closeNarrowDrawer: () => void;
  historyChapterId: string | null;
  onCloseHistory: () => void;
  withSavedChapter: <T>(id: string, write: (expectedUpdatedAt: string) => Promise<T>) => Promise<T>;
  syncSavedChapter: (saved: Chapter) => void;
  discardRecoveryOpen: boolean;
  discardRecoveryLoading: boolean;
  onCloseDiscardRecovery: () => void;
  onConfirmDiscardRecovery: () => void;
  flush: () => Promise<void>;
  selection: SelectionInfo;
  locateComment: (target: ReviewLocateTarget) => Promise<boolean>;
  writingToolsOpen: boolean;
  onCloseWritingTools: () => void;
  ambient: React.ComponentProps<typeof WritingToolsPanel>["ambient"];
  paletteOpen: boolean;
  setPaletteOpen: React.Dispatch<React.SetStateAction<boolean>>;
  openLeftTab: (tab: EditorLeftTab) => void;
}

function HistorySlot({ historyChapterId, chapterId, onCloseHistory, withSavedChapter, syncSavedChapter }: EditorWorkbenchOverlaysProps) {
  if (!historyChapterId || historyChapterId !== chapterId) return null;
  const targetId = historyChapterId;
  const createSnapshot = () => withSavedChapter(targetId, (expectedUpdatedAt) =>
    apiPost<ChapterVersionSummary>(`/api/chapters/${targetId}/versions`, { expectedUpdatedAt }),
  );
  const restoreSnapshot = (versionId: string) => withSavedChapter(targetId, async (expectedUpdatedAt) => {
    const restored = await apiPatch<Chapter>(`/api/chapters/${targetId}/versions/${versionId}`, { expectedUpdatedAt });
    syncSavedChapter(restored);
    notifyDataChanged("archives");
  });
  return (
    <ChapterHistory
      key={targetId}
      chapterId={targetId}
      onClose={onCloseHistory}
      onCreate={createSnapshot}
      onRestore={restoreSnapshot}
    />
  );
}

function DiscardConfirm({ discardRecoveryOpen, discardRecoveryLoading, onCloseDiscardRecovery, onConfirmDiscardRecovery }: EditorWorkbenchOverlaysProps) {
  const tr = useT();
  const titleText = tr("丢弃临时草稿？");
  const descriptionText = tr("临时草稿将被删除，无法撤销；数据库中已保存的章节不会改变。");
  const confirmLabel = tr("丢弃草稿");
  const dismiss = () => {
    if (!discardRecoveryLoading) onCloseDiscardRecovery();
  };
  return (
    <ConfirmDialog
      loading={discardRecoveryLoading}
      danger
      confirmText={confirmLabel}
      description={descriptionText}
      title={titleText}
      open={discardRecoveryOpen}
      onClose={dismiss}
      onConfirm={onConfirmDiscardRecovery}
    />
  );
}

function DirectoryDrawer({
  isDesktop, drawerLeftOpen, immersive, closeNarrowDrawer, novelId, tree, loading,
  chapterId, volumeId, tab, setTab, directoryActions, selectChapter, memeEnabled, memeConfig,
  closeNarrowDrawerAfterInsert,
}: EditorWorkbenchOverlaysProps) {
  const tr = useT();
  const sheetTitle = tr("目录与资料");
  const panelProps = {
    actions: directoryActions,
    onSelectChapter: selectChapter,
    memeConfig,
    memeEnabled,
    novelId,
    tree,
    loading,
    currentChapterId: chapterId,
    currentVolumeId: volumeId,
    tab,
    onTabChange: setTab,
    onMemeInserted: closeNarrowDrawerAfterInsert,
  };
  return (
    <Sheet
      layer="drawer"
      side="left"
      width={356}
      title={sheetTitle}
      onClose={closeNarrowDrawer}
      open={!isDesktop && drawerLeftOpen && !immersive}
    >
      <div className="flex h-full min-h-0 flex-col">
        <LeftPanel {...panelProps} />
      </div>
    </Sheet>
  );
}

function WorkbenchHosts({
  novelId, chapterId, chapters, selection, flush, locateComment, selectChapter,
}: EditorWorkbenchOverlaysProps) {
  const reviewProps = {
    locateComment,
    selection,
    chapters,
    flush,
    currentChapterId: chapterId,
    novelId,
  };
  const sandboxProps = {
    selection,
    chapters,
    flush,
    currentChapterId: chapterId,
    novelId,
  };
  return (
    <>
      <ReferenceWindowsHost novelId={novelId} />
      <NarrativeWorkbenchHost onSelectChapter={selectChapter} currentChapterId={chapterId} novelId={novelId} />
      <UniverseWorkbenchHost key={novelId} novelId={novelId} />
      <ReviewWorkbenchHost key={novelId} {...reviewProps} />
      <SandboxWorkbenchHost key={novelId} {...sandboxProps} />
    </>
  );
}

function PanelLayer({
  writingToolsOpen, onCloseWritingTools, novelId, chapterId, title, content, ambient,
  paletteOpen, setPaletteOpen, chapters, selectChapter, openLeftTab,
}: EditorWorkbenchOverlaysProps) {
  const toolsProps = {
    ambient,
    content,
    chapterTitle: title,
    chapterId: chapterId ?? "",
    novelId,
    onClose: onCloseWritingTools,
    open: writingToolsOpen,
  };
  const paletteProps = {
    onOpenChange: setPaletteOpen,
    chapters,
    novelId,
    open: paletteOpen,
    onOpenChapter: selectChapter,
    onOpenTab: openLeftTab,
  };
  return (
    <>
      <WritingToolsPanel
        {...toolsProps}
        onOpenSpark={() => {
          onCloseWritingTools();
          openSparkInbox({ novelId, chapterId });
        }}
      />
      <CommandPalette
        {...paletteProps}
        onOpenReview={() => openReviewWorkbench({ novelId, tab: "audit" })}
      />
    </>
  );
}

/**
 * 写作台配套弹窗、窄屏目录抽屉与全局工作台宿主组件。
 */
export function EditorWorkbenchOverlays(props: EditorWorkbenchOverlaysProps) {
  return (
    <>
      <HistorySlot {...props} />
      <DiscardConfirm {...props} />
      <DirectoryDrawer {...props} />
      <WorkbenchHosts {...props} />
      <PanelLayer {...props} />
    </>
  );
}

interface UseWorkbenchDeepLinksOptions {
  novelId: string;
  panelWidth: number;
  isDesktop: boolean;
  memeEnabled: boolean;
  tab: EditorLeftTab;
  setTab: (value: EditorLeftTab) => void;
  setLeftOpen: (value: boolean) => void;
  setPaletteOpen: (value: boolean) => void;
  setWritingToolsOpen: (value: boolean) => void;
  dispatchNarrowDrawer: (action: { type: "open"; side: "left" | "right" } | { type: "close" }) => void;
  flush: () => Promise<void>;
}

interface RouteEntry {
  router: ReturnType<typeof useRouter>;
  pathname: string;
  searchString: string;
}

type RouteRef = { current: RouteEntry };

const TAB_LINK_NAMES = new Set(["toc", "outline", "codex", "archives", "relations"]);

function replaceRouteQuery(routeRef: RouteRef, params: URLSearchParams) {
  const query = params.toString();
  const route = routeRef.current;
  route.searchString = query;
  route.router.replace(query ? `${route.pathname}?${query}` : route.pathname);
}

function dropRouteParam(routeRef: RouteRef, key: string) {
  const params = new URLSearchParams(routeRef.current.searchString);
  params.delete(key);
  replaceRouteQuery(routeRef, params);
}

function writeChapterToQuery(query: URLSearchParams, chapterId: string | null) {
  query.delete("chapter");
  if (chapterId) query.set("chapterId", chapterId);
  else query.delete("chapterId");
}

function useQueryLaunch(args: {
  routeRef: RouteRef;
  identity: string;
  active: boolean;
  ready: boolean;
  param: string;
  applied: React.MutableRefObject<boolean>;
  run: () => void;
}) {
  const { routeRef, identity, active, ready, param, applied, run } = args;
  const runRef = React.useRef(run);
  React.useEffect(() => {
    runRef.current = run;
  });
  React.useEffect(() => {
    if (!active) {
      applied.current = false;
      return;
    }
    if (applied.current || !ready) return;
    applied.current = true;
    runRef.current();
    dropRouteParam(routeRef, param);
  }, [identity, active, ready, param, applied, routeRef]);
}

/**
 * 同步写作台 URL 查询参数（tab/chapterId/universe/review/sandbox）与页面导航 helper。
 */
export function useWorkbenchDeepLinks({
  novelId,
  panelWidth,
  isDesktop,
  memeEnabled,
  tab,
  setTab,
  setLeftOpen,
  setPaletteOpen,
  setWritingToolsOpen,
  dispatchNarrowDrawer,
}: UseWorkbenchDeepLinksOptions) {
  const tr = useT();
  const router = useRouter();
  const { toast } = useToast();
  const pathname = usePathname();
  const searchString = useSearchParams().toString();

  const query = new URLSearchParams(searchString);
  const linkedChapterId = (query.get("chapterId") ?? query.get("chapter"))?.trim() || null;
  const linkedTab = query.get("tab");
  const linkedUniverse = query.get("universe") === "1";
  const linkedReview = query.get("review") === "1";
  const linkedSandbox = query.get("sandbox") === "1";

  const routeRef = React.useRef<RouteEntry>({ router, pathname, searchString });
  routeRef.current = { router, pathname, searchString };
  const tabLinkRef = React.useRef<string | null>(null);
  const universeLinkRef = React.useRef(false);
  const reviewLinkRef = React.useRef(false);
  const sandboxLinkRef = React.useRef(false);
  const chapterLinkRef = React.useRef<string | null>(null);

  React.useEffect(() => {
    if (!linkedTab) {
      tabLinkRef.current = null;
      return;
    }
    if (!panelWidth || tabLinkRef.current === linkedTab) return;
    tabLinkRef.current = linkedTab;
    const target = linkedTab === "bible" ? "codex" : linkedTab;
    const allowed = TAB_LINK_NAMES.has(target) || (target === "memes" && memeEnabled);
    if (allowed) {
      setTab(target as EditorLeftTab);
      if (isDesktop) setLeftOpen(true);
      else if (!linkedUniverse && !linkedReview && !linkedSandbox) dispatchNarrowDrawer({ type: "open", side: "left" });
    }
    dropRouteParam(routeRef, "tab");
  }, [linkedTab, linkedUniverse, linkedReview, linkedSandbox, panelWidth, isDesktop, setTab, setLeftOpen, memeEnabled, dispatchNarrowDrawer]);

  React.useEffect(() => {
    universeLinkRef.current = false;
    reviewLinkRef.current = false;
    sandboxLinkRef.current = false;
  }, [novelId]);

  useQueryLaunch({
    routeRef,
    identity: novelId,
    active: linkedUniverse,
    ready: panelWidth > 0,
    param: "universe",
    applied: universeLinkRef,
    run: () => {
      dispatchNarrowDrawer({ type: "close" });
      setPaletteOpen(false);
      openUniverseWorkbench({ novelId, view: "universes" });
    },
  });

  useQueryLaunch({
    routeRef,
    identity: novelId,
    active: linkedReview,
    ready: panelWidth > 0,
    param: "review",
    applied: reviewLinkRef,
    run: () => {
      dispatchNarrowDrawer({ type: "close" });
      setPaletteOpen(false);
      setWritingToolsOpen(false);
      openReviewWorkbench({ novelId, tab: "audit" });
    },
  });

  useQueryLaunch({
    routeRef,
    identity: novelId,
    active: linkedSandbox,
    ready: panelWidth > 0,
    param: "sandbox",
    applied: sandboxLinkRef,
    run: () => {
      dispatchNarrowDrawer({ type: "close" });
      setPaletteOpen(false);
      setWritingToolsOpen(false);
      openSandboxWorkbench({ novelId, tab: "sandbox" });
    },
  });

  const syncChapterRoute = React.useCallback((id: string | null) => {
    chapterLinkRef.current = id;
    const entry = routeRef.current;
    const nextQuery = new URLSearchParams(entry.searchString);
    writeChapterToQuery(nextQuery, id);
    const serialized = nextQuery.toString();
    if (serialized !== entry.searchString) {
      entry.searchString = serialized;
      entry.router.replace(serialized ? `${entry.pathname}?${serialized}` : entry.pathname);
    }
    const location = new URL(window.location.href);
    const hasLegacy = location.searchParams.has("chapter");
    if (location.searchParams.get("chapterId") !== id || hasLegacy) {
      writeChapterToQuery(location.searchParams, id);
      window.history.replaceState(window.history.state, "", location);
    }
  }, []);

  React.useEffect(() => {
    if ((tab as string) === "research") setTab("archives");
  }, [tab, setTab]);

  return {
    router,
    pathname,
    linkedChapterId,
    routeRef,
    seenChapterLink: chapterLinkRef,
    syncChapterRoute,
    toast,
    tr,
  };
}
