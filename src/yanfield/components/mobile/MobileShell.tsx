"use client";

/**
 * 移动壳外壳：没有中枢连接时渲染配对引导页，接上之后才挂载砚田本体。
 *
 * 同时负责三件原生相关的事：
 * - 安卓返回键（@capacitor/app）：先关抽屉 / 弹窗 → 再回退路由 → 根页 2 秒内二次确认退出；
 * - 恢复联网 / 切回前台时自动检查待同步草稿，冲突一律弹卡片不静默覆盖；
 * - 全局 401（令牌失效或服务端轮换）平滑退回配对页。
 */
import * as React from "react";
import { useToast } from "@/components/ui/kit";
import { useT } from "@/lib/i18n";
import { apiGet, notifyDataChanged } from "@/lib/client/api";
import { canGoBack, getPath, goBack, navigate } from "next/navigation";
import { AUTH_REQUIRED_EVENT } from "@/lib/auth/unauthorized";
import {
  activateHubConnection,
  browserStorage,
  disconnectHub,
  getActiveHubConnection,
  HUB_DISCONNECTED_EVENT,
  hubOrigin,
  isMobileShell,
  readStoredHubConnection,
  writeStoredHubConnection,
  type HubConnection,
} from "@/lib/mobile/hub-connection";
import { createBackState, resolveBackPress, type BackState } from "@/lib/mobile/back-stack";
import { topOverlay } from "@/lib/mobile/overlay-registry";
import { addAppStateListener, addBackButtonListener, exitApp } from "@/lib/mobile/native-bridge";
import {
  getDraftStatus,
  removeDraftConflict,
  subscribeDraftStatus,
  type DraftStatus,
} from "@/lib/mobile/draft-status";
import { createChapterSyncDeps, getDraftStorage, refreshPendingCount } from "@/lib/mobile/draft-runtime";
import { resolveDraftConflict, type ConflictStrategy, type OfflineDraft } from "@/lib/mobile/offline-drafts";
import { syncPendingDrafts } from "@/lib/mobile/draft-sync";
import { MOBILE_MODE_CHANGED_EVENT, MOBILE_REQUEST_PAIRING_EVENT, getMobileMode, setMobileMode, type MobileMode } from "@/lib/mobile/local-mode";
import { HubOnboarding } from "./HubOnboarding";
import { OfflineDraftCapsule } from "./OfflineDraftCapsule";
import { DraftConflictCard } from "./DraftConflictCard";

function bootConnection(): HubConnection | null {
  if (!isMobileShell()) return null;
  const stored = readStoredHubConnection(browserStorage());
  if (!stored) return null;
  return activateHubConnection(stored) ? stored : null;
}

export function MobileShell({ children }: { children: React.ReactNode }) {
  const tr = useT();
  const { toast } = useToast();
  const [connection, setConnection] = React.useState<HubConnection | null>(bootConnection);
  const [mode, setMode] = React.useState<MobileMode | null>(() => getMobileMode());
  const [pairing, setPairing] = React.useState(false);
  const [notice, setNotice] = React.useState("");
  const [draftStatus, setDraftStatus] = React.useState<DraftStatus>(() => getDraftStatus());
  const [resolving, setResolving] = React.useState(false);
  const backStateRef = React.useRef<BackState>(createBackState());

  React.useEffect(() => subscribeDraftStatus(setDraftStatus), []);

  // local / hub 模式切换与设置页「绑定云端中枢」请求。
  React.useEffect(() => {
    const onMode = () => setMode(getMobileMode());
    const onPairing = () => setPairing(true);
    window.addEventListener(MOBILE_MODE_CHANGED_EVENT, onMode);
    window.addEventListener(MOBILE_REQUEST_PAIRING_EVENT, onPairing);
    return () => {
      window.removeEventListener(MOBILE_MODE_CHANGED_EVENT, onMode);
      window.removeEventListener(MOBILE_REQUEST_PAIRING_EVENT, onPairing);
    };
  }, []);

  const syncDrafts = React.useCallback(async () => {
    const store = getDraftStorage();
    const active = getActiveHubConnection();
    if (!store || !active) return;
    // 推送成功会清掉该章已有的冲突卡片，冲突则登记卡片等用户选择（见 draft-sync.ts）。
    const pushed = await syncPendingDrafts(store, hubOrigin(active.hubUrl), createChapterSyncDeps());
    await refreshPendingCount();
    // 回网后顺手刷新只读镜像：书架列表与刚回写的章节（apiGet 成功会自动写缓存并清除离线标识）。
    void apiGet("/api/novels").catch(() => undefined);
    for (const chapterId of pushed) {
      void apiGet(`/api/chapters/${encodeURIComponent(chapterId)}`).catch(() => undefined);
    }
  }, []);

  // 恢复联网与切回前台都触发一次待同步检查。
  React.useEffect(() => {
    if (!connection) return;
    const onOnline = () => void syncDrafts();
    window.addEventListener("online", onOnline);
    const disposeAppState = addAppStateListener((active) => {
      if (active) void syncDrafts();
    });
    void syncDrafts();
    return () => {
      window.removeEventListener("online", onOnline);
      disposeAppState?.();
    };
  }, [connection, syncDrafts]);

  // 全局 401 与主动断开：清掉本地令牌，退回配对引导页。
  React.useEffect(() => {
    const onUnauthorized = () => {
      disconnectHub(browserStorage(), "unauthorized");
      setMobileMode(null);
      setNotice(tr("访问令牌已失效或服务端已轮换，请重新配对"));
    };
    const onDisconnected = () => {
      setConnection(null);
      setPairing(true);
      setNotice((current) => current || tr("已退出登录"));
    };
    window.addEventListener(AUTH_REQUIRED_EVENT, onUnauthorized);
    window.addEventListener(HUB_DISCONNECTED_EVENT, onDisconnected);
    return () => {
      window.removeEventListener(AUTH_REQUIRED_EVENT, onUnauthorized);
      window.removeEventListener(HUB_DISCONNECTED_EVENT, onDisconnected);
    };
  }, [tr]);

  // 安卓返回键：优先级由 back-stack 纯状态机决定（关浮层 → 回上一页 → 根页双击退出）。
  // 只注册一次（refs 读最新 toast/tr），避免重注册间隙落入原生默认退出；任何异常都不允许触发退出。
  const toastRef = React.useRef(toast);
  toastRef.current = toast;
  const trRef = React.useRef(tr);
  trRef.current = tr;
  React.useEffect(() => {
    const dispose = addBackButtonListener(() => {
      try {
        const top = topOverlay();
        const path = getPath().split("?")[0];
        const atRoot = path === "/" || path === "/library" || path === "/yanfield";
        const decision = resolveBackPress(
          {
            sheetOpen: top?.kind === "sheet",
            dialogOpen: top?.kind === "dialog",
            canGoBack: canGoBack(),
            atRoot,
            lastExitPromptAt: backStateRef.current.lastExitPromptAt,
          },
          Date.now(),
        );
        backStateRef.current = { ...backStateRef.current, lastExitPromptAt: decision.nextLastExitPromptAt };
        if (decision.target === "sheet" || decision.target === "dialog") {
          top?.close();
          return;
        }
        if (decision.target === "route") {
          // 子页空历史栈（深链启动等）显式回书架根页，绝不直接退出。
          if (canGoBack()) goBack();
          else navigate("/library");
          return;
        }
        if (decision.target === "exit-confirm") {
          toastRef.current({ title: trRef.current("再按一次返回键退出") });
          return;
        }
        exitApp();
      } catch {
        /* 状态机异常时吞掉本次返回，绝不落入原生默认退出 */
      }
    });
    return () => dispose?.();
  }, []);

  const onConnected = React.useCallback((next: HubConnection) => {
    writeStoredHubConnection(browserStorage(), next);
    activateHubConnection(next);
    setMobileMode("hub");
    setPairing(false);
    setNotice("");
    setConnection(next);
  }, []);

  const chooseLocal = React.useCallback(() => {
    setMobileMode("local");
    setPairing(false);
    setNotice("");
  }, []);

  const resolveConflict = React.useCallback(
    async (draft: OfflineDraft, strategy: ConflictStrategy, mergePreview?: string) => {
      const store = getDraftStorage();
      if (!store) return;
      setResolving(true);
      try {
        const result = await resolveDraftConflict(store, draft, strategy, createChapterSyncDeps(), mergePreview);
        if (result.status === "copied") {
          try {
            await navigator.clipboard.writeText(result.text);
            toast({ title: tr("已复制手机草稿"), tone: "success" });
          } catch {
            toast({ title: tr("复制失败"), tone: "error" });
          }
        } else if (result.status === "pushed") {
          toast({ title: tr("已用手机草稿覆盖云端"), tone: "success" });
          notifyDataChanged();
        } else if (result.status === "merged") {
          toast({ title: tr("已采用合并结果同步"), tone: "success" });
          notifyDataChanged();
        } else {
          toast({ title: tr("已放弃草稿，改用云端版"), tone: "success" });
          notifyDataChanged();
        }
        removeDraftConflict(draft.key);
        await refreshPendingCount();
      } catch (error) {
        toast({
          title: tr("解锁失败，请稍后重试"),
          description: error instanceof Error ? error.message : String(error),
          tone: "error",
        });
      } finally {
        setResolving(false);
      }
    },
    [toast, tr],
  );

  if (pairing || (!connection && mode !== "local")) {
    return (
      <HubOnboarding
        notice={notice}
        onConnected={onConnected}
        onChooseLocal={connection ? undefined : chooseLocal}
      />
    );
  }

  const conflict = draftStatus.conflicts[0];
  const conflictArtifact = conflict ? draftStatus.artifacts[conflict.key] : undefined;

  return (
    <>
      {children}
      <OfflineDraftCapsule />
      {draftStatus.cacheFallback ? (
        <div
          role="status"
          className="fixed right-2 top-[calc(3rem_+_var(--yf-safe-top,0px)_+_0.5rem)] z-40 rounded-full border border-line bg-surface/90 px-2 py-0.5 text-[10px] text-ink-3 shadow-xs backdrop-blur"
        >
          {tr("离线缓存")}
        </div>
      ) : null}
      {conflict ? (
        <DraftConflictCard
          draft={conflict}
          busy={resolving}
          mergePreview={conflictArtifact?.mergePreview}
          mergeConflicts={conflictArtifact?.mergeConflicts}
          serverContent={conflictArtifact?.serverContent}
          onResolve={(strategy) => void resolveConflict(conflict, strategy, conflictArtifact?.mergePreview)}
        />
      ) : null}
    </>
  );
}
