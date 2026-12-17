/**
 * 易书安卓独立 App 入口（Capacitor 壳）。
 *
 * 复用主仓 React 前端：挂载到 shadow root（样式 + 应用列 + 浮层列），
 * 同步主题 / 界面字号，并注册纯 JS 二维码解码器与远程中枢连接器。
 */
import React, { useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import jsQR from "jsqr";
import css from "../../client/styles.generated.css";
import { applyTheme, applyUiFont, getStoredTheme, getStoredUiFont, setThemeRoots, syncSurfaceTheme } from "@/lib/ui/theme";
import { setYanfieldPortal } from "@/lib/ui/portal";
import { installAppLocaleBridge } from "@/lib/i18n/app-locale";
import { registerQrDecoder } from "@/lib/mobile/qr-scan";
import { MobileShell } from "@/components/mobile/MobileShell";
import { ToastProvider } from "@/components/ui/kit";
import { YanfieldApp } from "../../client/app";

const propertyRule = /@property\s+--[\w-]+\s*\{[^}]*\}/g;
const propertyOwner = "style[data-yanfield-at-properties]";

/** Tailwind v4 的 @property 必须在文档层注册，shadow root 内的声明 Chrome 不识别。 */
function hoistPropertyRules(sheetText: string): void {
  if (typeof document === "undefined") return;
  if (document.head.querySelector(propertyOwner)) return;
  const blocks = Array.from(sheetText.matchAll(propertyRule), (entry) => entry[0]);
  if (blocks.length === 0) return;
  const registry = document.createElement("style");
  registry.setAttribute("data-yanfield-at-properties", "");
  registry.textContent = blocks.join("\n") + "\n";
  document.head.append(registry);
}

interface ShadowStage {
  shadow: ShadowRoot;
  view: HTMLDivElement;
  layer: HTMLDivElement;
}

function prepareStage(host: HTMLDivElement): ShadowStage {
  host.style.height = "100%";
  host.style.minHeight = "100%";
  const shadow = host.attachShadow({ mode: "open" });
  const sheet = document.createElement("style");
  sheet.textContent = css;
  const view = document.createElement("div");
  view.className = "yf-app";
  view.style.height = "100%";
  view.style.minHeight = "0";
  const layer = document.createElement("div");
  layer.className = "yf-portal";
  shadow.append(sheet, view, layer);
  return { shadow, view, layer };
}

function MobileDesk() {
  const hostRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;
    hoistPropertyRules(css);
    const stage = prepareStage(host);
    setThemeRoots([host, stage.view, stage.layer]);
    setYanfieldPortal(stage.layer);
    applyTheme(getStoredTheme(), false);
    applyUiFont(getStoredUiFont(), false);

    const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
    const followSurface = () => {
      syncSurfaceTheme();
    };
    mediaQuery.addEventListener("change", followSurface);

    let tree: ReturnType<typeof createRoot> | null = null;
    try {
      tree = createRoot(stage.view);
      // ToastProvider 放在最外层：MobileShell 挂载 YanfieldApp 之前就需要 useToast
      tree.render(
        <ToastProvider>
          <MobileShell>
            <YanfieldApp />
          </MobileShell>
        </ToastProvider>,
      );
    } catch (error) {
      stage.view.textContent = error instanceof Error ? error.message : "易书界面没有挂上";
    }

    return () => {
      mediaQuery.removeEventListener("change", followSurface);
      tree?.unmount();
      setYanfieldPortal(null);
      setThemeRoots([]);
      stage.shadow.replaceChildren();
    };
  }, []);

  return <div ref={hostRef} style={{ height: "100%", minHeight: "100%" }} />;
}

const globalFlags = globalThis as { __YANFIELD_MOBILE__?: boolean };
globalFlags.__YANFIELD_MOBILE__ = true;

registerQrDecoder((pixels, width, height) => {
  const found = jsQR(pixels, width, height);
  return found ? found.data : null;
});
installAppLocaleBridge();

const bootstrapNode = document.getElementById("root");
if (bootstrapNode) {
  createRoot(bootstrapNode).render(<MobileDesk />);
}
