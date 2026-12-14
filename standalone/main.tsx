/**
 * Standalone browser entry (M0).
 *
 * Mirrors the plugin's Desk mount (shadow root + CSS + portal + theme roots)
 * so every overlay keeps working, but without DSH slots: the app owns the
 * whole window. Language comes from the app-owned locale bridge; theme comes
 * from localStorage / system preference instead of the Harness body markers.
 */
import React, { useEffect, useRef } from "react"
import { createRoot } from "react-dom/client"
import css from "../client/styles.generated.css"
import { applyTheme, applyUiFont, getStoredTheme, getStoredUiFont, setThemeRoots, syncSurfaceTheme } from "@/lib/ui/theme"
import { setYanfieldPortal } from "@/lib/ui/portal"
import { installAppLocaleBridge } from "@/lib/i18n/app-locale"
import { handleBackupHash } from "@/lib/backup-handoff"
import { YanfieldApp } from "../client/app"

/** Tailwind v4 @property rules must be registered at document level to work
 *  inside a shadow root, so this entry registers them before mounting. */
const AT_PROPERTY_RE = /@property\s+--[\w-]+\s*\{[^}]*\}/g

function registerAtProperties(cssText: string) {
  if (typeof document === "undefined") return
  if (document.querySelector("style[data-yanfield-at-properties]")) return
  const rules = cssText.match(AT_PROPERTY_RE)
  if (!rules || rules.length === 0) return
  const style = document.createElement("style")
  style.dataset.yanfieldAtProperties = ""
  style.textContent = rules.join("\n") + "\n"
  document.head.appendChild(style)
}

function StandaloneDesk() {
  const hostRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const host = hostRef.current
    if (!host) return undefined
    registerAtProperties(css)
    host.style.height = "100%"
    host.style.minHeight = "100%"
    const shadow = host.attachShadow({ mode: "open" })
    const style = document.createElement("style")
    style.textContent = css
    const mount = document.createElement("div")
    mount.className = "yf-app"
    mount.style.height = "100%"
    mount.style.minHeight = "0"
    const portal = document.createElement("div")
    portal.className = "yf-portal"
    shadow.append(style, mount, portal)
    const desktopBridge = (
      window as Window & {
        yanfieldDesktop?: { desktopTitlebarMode?: "overlay" | "native" }
      }
    ).yanfieldDesktop
    const isOverlay = desktopBridge?.desktopTitlebarMode === "overlay"
    if (isOverlay) {
      document.documentElement.dataset.desktopTitlebar = "overlay"
    }
    setThemeRoots([host, mount, portal])
    setYanfieldPortal(portal)
    applyTheme(getStoredTheme(), false)
    applyUiFont(getStoredUiFont(), false)
    const media = window.matchMedia("(prefers-color-scheme: dark)")
    const syncTheme = () => syncSurfaceTheme()
    media.addEventListener("change", syncTheme)
    let root: ReturnType<typeof createRoot> | null = null
    try {
      root = createRoot(mount)
      root.render(<YanfieldApp />)
    } catch (error) {
      mount.textContent = error instanceof Error ? error.message : "易书界面没有挂上"
    }
    return () => {
      media.removeEventListener("change", syncTheme)
      if (isOverlay) {
        delete document.documentElement.dataset.desktopTitlebar
      }
      root?.unmount()
      setYanfieldPortal(null)
      setThemeRoots([])
      shadow.replaceChildren()
    }
  }, [])
  return <div ref={hostRef} style={{ height: "100%", minHeight: "100%" }} />
}

window.__YANFIELD_STANDALONE__ = true
installAppLocaleBridge()
const container = document.getElementById("root")
if (container) {
  createRoot(container).render(<StandaloneDesk />)
  handleBackupHash()
}
