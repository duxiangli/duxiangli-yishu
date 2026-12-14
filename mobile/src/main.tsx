/**
 * 易书安卓独立 App 入口（Capacitor 壳）。
 *
 * 与 standalone/main.tsx 同一套挂载方式（shadow root + CSS + portal + 主题根），
 * 业务代码完全复用主仓 React 前端；这里只多做三件事：
 * - 标记独立移动壳（__YANFIELD_MOBILE__），启用远程中枢连接器与 Bearer 注入；
 * - 注册纯 JS 二维码解码器（jsQR，无 Google Play Services 依赖）；
 * - 用 MobileShell 包一层：没有中枢连接时先渲染配对引导页。
 */
import React, { useEffect, useRef } from "react"
import { createRoot } from "react-dom/client"
import jsQR from "jsqr"
import css from "../../client/styles.generated.css"
import { applyTheme, applyUiFont, getStoredTheme, getStoredUiFont, setThemeRoots, syncSurfaceTheme } from "@/lib/ui/theme"
import { setYanfieldPortal } from "@/lib/ui/portal"
import { installAppLocaleBridge } from "@/lib/i18n/app-locale"
import { registerQrDecoder } from "@/lib/mobile/qr-scan"
import { MobileShell } from "@/components/mobile/MobileShell"
import { ToastProvider } from "@/components/ui/kit"
import { YanfieldApp } from "../../client/app"

/** Tailwind v4 @property 规则必须注册在 document 层才能在 shadow root 内生效。 */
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

function MobileDesk() {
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
      // ToastProvider 必须提到最外层：MobileShell 自己在挂载 YanfieldApp 之前就要用 useToast
      // （返回键二次退出、冲突解决提示）。YanfieldApp 内部那一层是幂等的，不会出现双层 Toast 容器。
      root.render(
        <ToastProvider>
          <MobileShell>
            <YanfieldApp />
          </MobileShell>
        </ToastProvider>,
      )
    } catch (error) {
      mount.textContent = error instanceof Error ? error.message : "易书界面没有挂上"
    }
    return () => {
      media.removeEventListener("change", syncTheme)
      root?.unmount()
      setYanfieldPortal(null)
      setThemeRoots([])
      shadow.replaceChildren()
    }
  }, [])
  return <div ref={hostRef} style={{ height: "100%", minHeight: "100%" }} />
}

;(globalThis as { __YANFIELD_MOBILE__?: boolean }).__YANFIELD_MOBILE__ = true
registerQrDecoder((data, width, height) => jsQR(data, width, height)?.data ?? null)
installAppLocaleBridge()
const container = document.getElementById("root")
if (container) {
  createRoot(container).render(<MobileDesk />)
}
