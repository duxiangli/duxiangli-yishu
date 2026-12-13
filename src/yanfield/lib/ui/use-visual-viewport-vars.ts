"use client";

import { useEffect } from "react";
import { keyboardViewportState, resolveViewportPads } from "./viewport";
import { readSurfaceTheme, syncNativeSystemBars } from "./theme";

/** 安卓原生层已应用安全内边距（MainActivity 消费 insets）：前端只取基础留白，杜绝双倍叠加。 */
function hasNativePadding(): boolean {
  const native = (globalThis as { YFNativeInsets?: { getInsetsJson?: unknown } }).YFNativeInsets;
  return typeof native?.getInsetsJson === "function";
}

/**
 * Read the real safe-area insets through a throwaway probe element.
 * `env()` only exists in CSS, so the only way to get numbers in JS is to let the
 * browser resolve it into computed padding.
 */
function readSafeAreaInsets(): { top: number; bottom: number } {
  if (typeof document === "undefined") return { top: 0, bottom: 0 };
  if (hasNativePadding()) return { top: 0, bottom: 0 };
  // Android WebView 不实现 env(safe-area-inset-*)，恒为 0；原生层（MainActivity）会注入真实值，优先采信。
  const native = (globalThis as { __YF_NATIVE_INSETS__?: { top?: unknown; bottom?: unknown } }).__YF_NATIVE_INSETS__;
  if (native && typeof native.top === "number" && typeof native.bottom === "number") {
    return { top: Math.max(0, native.top), bottom: Math.max(0, native.bottom) };
  }
  const probe = document.createElement("div");
  probe.setAttribute("aria-hidden", "true");
  probe.style.cssText = [
    "position:fixed",
    "left:0",
    "top:0",
    "width:0",
    "height:0",
    "visibility:hidden",
    "pointer-events:none",
    "padding-top:env(safe-area-inset-top,0px)",
    "padding-bottom:env(safe-area-inset-bottom,0px)",
  ].join(";");
  const host = document.body ?? document.documentElement;
  host.appendChild(probe);
  const style = window.getComputedStyle(probe);
  const top = Number.parseFloat(style.paddingTop) || 0;
  const bottom = Number.parseFloat(style.paddingBottom) || 0;
  probe.remove();
  return { top, bottom };
}

/**
 * Publish the visual viewport / keyboard inset / safe-area insets as CSS variables
 * on the document root. Custom properties inherit through shadow roots, so both the
 * plugin and the standalone shell can use them for top/bottom spacing without a
 * React re-render on every keyboard animation frame.
 *
 * Call exactly once, at the app root: the cleanup removes these properties, so two
 * concurrent callers would delete each other's values.
 */
export function useVisualViewportVars(): void {
  useEffect(() => {
    const viewport = window.visualViewport;
    const root = document.documentElement;
    let safeArea = readSafeAreaInsets();
    let frame = 0;

    const apply = () => {
      frame = 0;
      const keyboard = keyboardViewportState({
        layoutHeight: window.innerHeight,
        viewportHeight: viewport?.height ?? window.innerHeight,
        viewportOffsetTop: viewport?.offsetTop ?? 0,
      });
      root.style.setProperty("--yf-vv-width", `${Math.round(viewport?.width ?? window.innerWidth)}px`);
      root.style.setProperty("--yf-vv-height", `${keyboard.visibleHeight}px`);
      root.style.setProperty("--yf-vv-offset-top", `${keyboard.offsetTop}px`);
      const pads = resolveViewportPads({
        nativePadding: hasNativePadding(),
        safeAreaTop: safeArea.top,
        safeAreaBottom: safeArea.bottom,
        keyboardInset: keyboard.inset,
        topBase: 0,
        bottomBase: 10,
      });
      root.style.setProperty("--yf-keyboard-inset", `${pads.keyboardInset}px`);
      root.style.setProperty("--yf-safe-top", `${pads.safeTop}px`);
      root.style.setProperty("--yf-safe-bottom", `${pads.safeBottom}px`);
      // 统一留白原语：nativePadding 模式安全区/键盘已由原生处理，前端只取基础；否则取最大值避免双份空白。
      root.style.setProperty("--yf-top-pad", `${pads.topPad}px`);
      root.style.setProperty("--yf-bottom-pad", `${pads.bottomPad}px`);
    };

    const schedule = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(apply);
    };

    // 原生层注入新 insets 后重新取值并广播，转屏/刘海变化都能跟上。
    const refreshInsets = () => {
      safeArea = readSafeAreaInsets();
      schedule();
    };

    apply();
    // 启动即把状态栏/导航栏对比度与内边距背景同步到当前 web 主题（THEME_SCRIPT 已先写 dataset）。
    syncNativeSystemBars(readSurfaceTheme());
    viewport?.addEventListener("resize", schedule);
    viewport?.addEventListener("scroll", schedule);
    window.addEventListener("orientationchange", schedule);
    window.addEventListener("yf-native-insets", refreshInsets);
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      viewport?.removeEventListener("resize", schedule);
      viewport?.removeEventListener("scroll", schedule);
      window.removeEventListener("orientationchange", schedule);
      window.removeEventListener("yf-native-insets", refreshInsets);
      for (const name of [
        "--yf-vv-width",
        "--yf-vv-height",
        "--yf-vv-offset-top",
        "--yf-keyboard-inset",
        "--yf-safe-top",
        "--yf-safe-bottom",
        "--yf-top-pad",
        "--yf-bottom-pad",
      ]) {
        root.style.removeProperty(name);
      }
    };
  }, []);
}
