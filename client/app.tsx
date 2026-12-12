import React, { useEffect, useState } from "react"
import { ToastProvider } from "@/components/ui/kit"
import SettingsDialogHost from "@/components/settings/SettingsDialogHost"
import { EditorSaveGuardProvider } from "@/lib/editor/navigation"
import { BACKUP_RESTORED_EVENT, useApi, useDataChanged } from "@/lib/client/api"
import { clearSessions } from "@/lib/ui/session-cache"
import { clearRecoveryDrafts } from "@/lib/editor/draft-recovery"
import { WorkspaceRevisionSync } from "@/lib/client/workspace-revision"
import { applySurfaceDataset, applyUiFont, getStoredUiFont, syncSurfaceTheme } from "@/lib/ui/theme"
import type { AppSettings } from "@/lib/types"
import { resetFloatWindowSize } from "@/components/editor/FloatWindow"
import { SetupWizard } from "@/components/setup/SetupWizard"
import { LegacyCredentialNotice } from "@/components/settings/LegacyCredentialNotice"
import { SparkInboxHost } from "@/components/spark/SparkInboxHost"
import { isStandaloneApp } from "@/lib/app-mode"
import { CloudSessionProvider } from "@/components/auth/CloudUnlockGate"
import { useVisualViewportVars } from "@/lib/ui/use-visual-viewport-vars"
import { EditorWorkbench } from "@/components/editor/EditorWorkbench"
import LibraryPage from "@/app/library/page"
import SettingsPage from "@/app/settings/page"
import NovelPage from "@/app/novel/[novelId]/page"
import { navigate, useParams, usePathname, useSearchParams } from "./shims/navigation"

function EditorRoute() {
  const params = useParams<{ novelId: string }>()
  const search = useSearchParams()
  if (!params.novelId) return null
  const chapterId = search.get("chapterId")
  return <EditorWorkbench key={params.novelId} novelId={params.novelId} initialChapterId={chapterId} />
}

function DeskPages() {
  const pathname = usePathname()
  useEffect(() => {
    const legacy = pathname.match(/^\/novel\/([^/]+)\/(?:outline|bible|archives)\/?$/)
    if (!legacy) return
    const params = new URLSearchParams()
    const tab = pathname.endsWith("/outline") ? "outline" : pathname.endsWith("/archives") ? "archives" : "bible"
    params.set("tab", tab)
    navigate(`/editor/${legacy[1]}?${params.toString()}`, "replace")
  }, [pathname])

  if (pathname === "/" || pathname === "/library") return <LibraryPage />
  if (pathname === "/settings") return <SettingsPage />
  if (/^\/editor\/[^/]+/.test(pathname)) return <EditorRoute />
  if (/^\/novel\/[^/]+/.test(pathname)) return <NovelPage />
  return <LibraryPage />
}

function InterfaceMotion() {
  const { data, refresh } = useApi<AppSettings>("/api/settings")
  const motionEnabled = data?.motionEnabled
  useDataChanged(refresh, ["settings"])
  useEffect(() => {
    applySurfaceDataset("motion", motionEnabled === false ? "off" : null)
    return () => applySurfaceDataset("motion", null)
  }, [motionEnabled])
  return null
}

function SetupGate() {
  const { data, refresh } = useApi<AppSettings>("/api/settings")
  if (!isStandaloneApp() || !data || data.standaloneSetupCompleted) return null
  return <SetupWizard onComplete={() => void refresh()} />
}

export function YanfieldApp() {
  const [restoreVersion, setRestoreVersion] = useState(0)
  // 全局只挂一次：键盘弹起高度与安全区留白对书架、设置、编辑器与门禁页同时生效。
  useVisualViewportVars()
  useEffect(() => {
    const refreshAfterRestore = () => {
      clearSessions()
      try { clearRecoveryDrafts(window.sessionStorage) } catch { /* Storage can be disabled. */ }
      // Editor unmount cleanup runs after this event; clear any draft it writes on the way out.
      window.setTimeout(() => {
        try { clearRecoveryDrafts(window.sessionStorage) } catch { /* Storage can be disabled. */ }
      }, 0)
      resetFloatWindowSize()
      try {
        syncSurfaceTheme()
        applyUiFont(getStoredUiFont(), false)
      } catch {
        /* Storage can be disabled by the browser. */
      }
      navigate("/library", "replace")
      setRestoreVersion(version => version + 1)
    }
    const onStorage = (event: StorageEvent) => {
      if (event.key === BACKUP_RESTORED_EVENT) refreshAfterRestore()
    }
    window.addEventListener(BACKUP_RESTORED_EVENT, refreshAfterRestore)
    window.addEventListener("storage", onStorage)
    return () => {
      window.removeEventListener(BACKUP_RESTORED_EVENT, refreshAfterRestore)
      window.removeEventListener("storage", onStorage)
    }
  }, [])

  return (
    <ToastProvider>
      <CloudSessionProvider>
        <EditorSaveGuardProvider key={restoreVersion}>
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
  )
}
