import React, { useCallback, useEffect, useState } from "react";
import { ToastProvider } from "@/components/ui/kit";
import SettingsDialogHost from "@/components/settings/SettingsDialogHost";
import { EditorSaveGuardProvider } from "@/lib/editor/navigation";
import { BACKUP_RESTORED_EVENT, useApi, useDataChanged } from "@/lib/client/api";
import { clearSessions } from "@/lib/ui/session-cache";
import { clearRecoveryDrafts } from "@/lib/editor/draft-recovery";
import { WorkspaceRevisionSync } from "@/lib/client/workspace-revision";
import { applySurfaceDataset, applyUiFont, getStoredUiFont, syncSurfaceTheme } from "@/lib/ui/theme";
import type { AppSettings } from "@/lib/types";
import { resetFloatWindowSize } from "@/components/editor/FloatWindow";
import { SetupWizard } from "@/components/setup/SetupWizard";
import { LegacyCredentialNotice } from "@/components/settings/LegacyCredentialNotice";
import { SparkInboxHost } from "@/components/spark/SparkInboxHost";
import { isStandaloneApp } from "@/lib/app-mode";
import { CloudSessionProvider } from "@/components/auth/CloudUnlockGate";
import { useVisualViewportVars } from "@/lib/ui/use-visual-viewport-vars";
import { EditorWorkbench } from "@/components/editor/EditorWorkbench";
import LibraryPage from "@/app/library/page";
import SettingsPage from "@/app/settings/page";
import NovelPage from "@/app/novel/[novelId]/page";
import { navigate, useParams, usePathname, useSearchParams } from "./shims/navigation";

const LEGACY_DESK_PATH = /^\/novel\/([^/]+)\/(outline|bible|archives)\/?$/;

function resolveDeskTab(pathname: string): "outline" | "bible" | "archives" {
  if (pathname.endsWith("/outline")) return "outline";
  if (pathname.endsWith("/archives")) return "archives";
  return "bible";
}

function EditorRoute() {
  const { novelId } = useParams<{ novelId: string }>();
  const query = useSearchParams();
  if (!novelId) return null;
  const initialChapterId = query.get("chapterId");
  return <EditorWorkbench key={novelId} novelId={novelId} initialChapterId={initialChapterId} />;
}

function pickDeskScreen(pathname: string): React.ReactNode {
  if (pathname === "/" || pathname === "/library") return <LibraryPage />;
  if (pathname === "/settings") return <SettingsPage />;
  if (/^\/editor\/[^/]+/.test(pathname)) return <EditorRoute />;
  if (/^\/novel\/[^/]+/.test(pathname)) return <NovelPage />;
  return <LibraryPage />;
}

function DeskPages() {
  const pathname = usePathname();
  // 旧版独立页地址统一重定向到写作台并带上 tab 参数
  useEffect(() => {
    const legacy = LEGACY_DESK_PATH.exec(pathname);
    if (!legacy) return;
    const search = new URLSearchParams({ tab: resolveDeskTab(pathname) });
    navigate(`/editor/${legacy[1]}?${search.toString()}`, "replace");
  }, [pathname]);

  return <>{pickDeskScreen(pathname)}</>;
}

function InterfaceMotion() {
  const { data, refresh } = useApi<AppSettings>("/api/settings");
  const motionEnabled = data?.motionEnabled;
  useDataChanged(refresh, ["settings"]);
  useEffect(() => {
    applySurfaceDataset("motion", motionEnabled === false ? "off" : null);
    return () => applySurfaceDataset("motion", null);
  }, [motionEnabled]);
  return null;
}

function SetupGate() {
  const { data, refresh } = useApi<AppSettings>("/api/settings");
  const needsSetup = isStandaloneApp() && Boolean(data) && data?.standaloneSetupCompleted !== true;
  if (!needsSetup) return null;
  return <SetupWizard onComplete={() => void refresh()} />;
}

function wipeTransientCaches(): void {
  clearSessions();
  try {
    clearRecoveryDrafts(window.sessionStorage);
  } catch {
    /* 浏览器禁用存储时忽略 */
  }
  // 编辑器卸载清理发生在本事件之后；延后一拍清掉它退出时写入的草稿
  window.setTimeout(() => {
    try {
      clearRecoveryDrafts(window.sessionStorage);
    } catch {
      /* 存储被禁用时忽略 */
    }
  }, 0);
  resetFloatWindowSize();
  try {
    syncSurfaceTheme();
    applyUiFont(getStoredUiFont(), false);
  } catch {
    /* 存储被禁用时忽略 */
  }
}

export function YanfieldApp() {
  const [restoreEpoch, setRestoreEpoch] = useState(0);
  // 全局只注册一次：键盘弹起高度与安全区留白同时作用于书架、设置与编辑器
  useVisualViewportVars();

  const onBackupRestored = useCallback(() => {
    wipeTransientCaches();
    navigate("/library", "replace");
    setRestoreEpoch((epoch) => epoch + 1);
  }, []);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === BACKUP_RESTORED_EVENT) onBackupRestored();
    };
    window.addEventListener(BACKUP_RESTORED_EVENT, onBackupRestored);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(BACKUP_RESTORED_EVENT, onBackupRestored);
      window.removeEventListener("storage", onStorage);
    };
  }, [onBackupRestored]);

  return (
    <ToastProvider>
      <CloudSessionProvider>
        <EditorSaveGuardProvider key={restoreEpoch}>
          <WorkspaceRevisionSync />
          <SetupGate />
          <SparkInboxHost />
          <InterfaceMotion />
          <LegacyCredentialNotice />
          <div className="yf-content">
            <DeskPages />
          </div>
          <SettingsDialogHost />
        </EditorSaveGuardProvider>
      </CloudSessionProvider>
    </ToastProvider>
  );
}
