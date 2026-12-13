"use client";

export type ThemeMode = "light" | "dark" | "system";
export const THEME_KEY = "yanfield:theme";

/** 界面字号档位。正文编辑区的字号另有设置（AppSettings.editorFontSize），两者互不影响。 */
export type UiFont = "standard" | "large" | "xlarge";
export const UI_FONT_KEY = "yanfield:ui-font";
export const UI_FONT_OPTIONS: UiFont[] = ["standard", "large", "xlarge"];

const themeRoots: HTMLElement[] = [];

/** 插件外壳把主题标在自己的节点上，不改 Harness 的 documentElement。 */
export function setThemeRoots(nodes: HTMLElement[]): void {
  themeRoots.splice(0, themeRoots.length, ...nodes);
}

export function applySurfaceDataset(name: "proseFont" | "motion" | "theme", value: string | null): void {
  const targets = themeRoots.length > 0 ? themeRoots : [document.documentElement];
  for (const element of targets) {
    if (value == null || value === "") delete element.dataset[name];
    else element.dataset[name] = value;
  }
}

export function readSurfaceTheme(): "light" | "dark" {
  const marked = themeRoots.find((element) => element.dataset.theme === "dark" || element.dataset.theme === "light");
  if (marked?.dataset.theme === "dark" || marked?.dataset.theme === "light") return marked.dataset.theme;
  return resolveTheme(getStoredTheme());
}
export function systemPrefersDark(): boolean {
  if (typeof window === "undefined") return false;
  // DeepSeek Harness 把当前主题标在 document.body 上（data-ds-dark-theme）；
  // 插件跑在宿主里时要优先跟随宿主主题，而不是操作系统配色。
  const body = document.body;
  if (body) {
    if (body.hasAttribute("data-ds-dark-theme")) return true;
    if (body.hasAttribute("data-ds-light-theme")) return false;
    const bodyMarker = `${body.dataset.theme || ""} ${body.dataset.mode || ""} ${body.className}`;
    if (/\bdark\b/i.test(bodyMarker) && !/\blight\b/i.test(bodyMarker)) return true;
    if (/\blight\b/i.test(bodyMarker) && !/\bdark\b/i.test(bodyMarker)) return false;
  }
  const root = document.documentElement;
  const marker = `${root.dataset.theme || ""} ${root.dataset.mode || ""} ${root.className}`;
  if (/\bdark\b/i.test(marker)) return true;
  if (/\blight\b/i.test(marker) && !/\bdark\b/i.test(marker)) return false;
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

/** 宿主主题变化时，让「跟随系统」的插件界面重新取一次色。 */
export function syncSurfaceTheme(): void {
  if (typeof window === "undefined") return;
  applyTheme(getStoredTheme(), false);
}

export function resolveTheme(mode: ThemeMode): "light" | "dark" {
  if (mode === "system") return systemPrefersDark() ? "dark" : "light";
  return mode;
}

export function getStoredTheme(): ThemeMode {
  if (typeof window === "undefined") return "system";
  const raw = window.localStorage.getItem(THEME_KEY);
  return raw === "dark" || raw === "system" || raw === "light" ? raw : "system";
}

export function getStoredUiFont(): UiFont {
  if (typeof window === "undefined") return "standard";
  const raw = window.localStorage.getItem(UI_FONT_KEY);
  return raw === "large" || raw === "xlarge" ? raw : "standard";
}

/**
 * 界面字号只写一个 data-ui-font 属性，具体放大比例在 globals.css 里按档位算。
 * 缩小不提供：正文/资料本来就不宽裕，再压会更难读。
 */
export function applyUiFont(mode: UiFont, persist = true): void {
  if (typeof document === "undefined") return;
  const targets = themeRoots.length > 0 ? themeRoots : [];
  for (const element of targets) {
    if (mode === "standard") delete element.dataset.uiFont;
    else element.dataset.uiFont = mode;
  }
  if (persist) {
    try {
      window.localStorage.setItem(UI_FONT_KEY, mode);
    } catch {
      /* ignore */
    }
  }
}

function cssColorToHex(raw: string, fallback: string): string {
  const s = raw.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(s)) return s.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(s)) {
    return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`.toLowerCase();
  }
  const m = s.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (m) {
    const hex = [m[1], m[2], m[3]]
      .map((n) => Math.max(0, Math.min(255, Number(n))).toString(16).padStart(2, "0"))
      .join("");
    return `#${hex}`;
  }
  return fallback;
}

export function syncDesktopTitleBarOverlay(resolved?: "light" | "dark"): void {
  if (typeof window === "undefined") return;
  const bridge = (
    window as Window & {
      yanfieldDesktop?: {
        desktopTitlebarMode?: "overlay" | "native";
        setTitleBarOverlay?: (opts: { color: string; symbolColor: string; height?: number }) => Promise<unknown>;
      };
    }
  ).yanfieldDesktop;
  if (bridge?.desktopTitlebarMode !== "overlay" || typeof bridge.setTitleBarOverlay !== "function") return;
  const theme = resolved ?? readSurfaceTheme();
  const fallbackBg = theme === "dark" ? "#1b1e23" : "#fbf8f1";
  const fallbackFg = theme === "dark" ? "#f2ede2" : "#201d18";
  let color = fallbackBg;
  let symbolColor = fallbackFg;
  try {
    const sampleNode = themeRoots[1] ?? themeRoots[0] ?? document.documentElement;
    const style = window.getComputedStyle(sampleNode);
    color = cssColorToHex(style.getPropertyValue("--surface"), fallbackBg);
    symbolColor = cssColorToHex(style.getPropertyValue("--ink"), fallbackFg);
  } catch {
    /* use fallback */
  }
  void bridge.setTitleBarOverlay({ color, symbolColor, height: 44 }).catch(() => undefined);
}

/** 安卓原生壳：状态栏/导航栏图标对比度 + 内边距区域背景色跟随 web 主题（桌面/网页无接口时静默跳过）。 */
export function syncNativeSystemBars(resolved?: "light" | "dark"): void {
  if (typeof window === "undefined") return;
  const native = (
    window as Window & { YFNativeInsets?: { setSystemBarsAppearance?: (light: boolean, background: string) => void } }
  ).YFNativeInsets;
  if (typeof native?.setSystemBarsAppearance !== "function") return;
  const theme = resolved ?? readSurfaceTheme();
  const fallbackBg = theme === "dark" ? "#1b1e23" : "#fbf8f1";
  let color = fallbackBg;
  try {
    const sampleNode = themeRoots[1] ?? themeRoots[0] ?? document.documentElement;
    color = cssColorToHex(window.getComputedStyle(sampleNode).getPropertyValue("--surface"), fallbackBg);
  } catch {
    /* use fallback */
  }
  try {
    native.setSystemBarsAppearance(theme === "light", color);
  } catch {
    /* 原生接口异常不影响 web 主题 */
  }
}

export function applyTheme(mode: ThemeMode, persist = true): void {
  if (typeof document === "undefined") return;
  const resolved = resolveTheme(mode);
  const targets = themeRoots.length > 0 ? themeRoots : [];
  for (const element of targets) {
    element.dataset.theme = resolved;
    element.style.colorScheme = resolved;
  }
  syncDesktopTitleBarOverlay(resolved);
  syncNativeSystemBars(resolved);
  if (persist) {
    try {
      window.localStorage.setItem(THEME_KEY, mode);
    } catch {
      /* ignore */
    }
  }
}

/** 页面加载前内联执行，避免主题闪烁 */
export const THEME_SCRIPT = `(function(){try{var m=localStorage.getItem("${THEME_KEY}")||"light";var d=window.matchMedia("(prefers-color-scheme: dark)").matches;var t=m==="system"?(d?"dark":"light"):m;document.documentElement.dataset.theme=t;document.documentElement.style.colorScheme=t;}catch(e){}})();`;
