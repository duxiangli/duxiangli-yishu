"use client";

/**
 * 主题与界面字号。
 *
 * 插件跑在宿主页面里，所以主题**不写 documentElement**，只写插件自己登记的根节点
 * （themeRoots，通常是 Shadow DOM 的几个容器）；宿主自己的主题由外层控制。
 *
 * 「跟随系统」先问宿主再问操作系统：宿主在 body 上标注了深/浅色时以宿主为准，
 * 否则才看 `prefers-color-scheme`——否则插件会和宿主深浅颠倒。
 */

export type ThemeMode = "light" | "dark" | "system";
export const THEME_KEY = "yanfield:theme";

/** 界面字号档位。正文编辑区的字号另有设置（AppSettings.editorFontSize），两者互不影响。 */
export type UiFont = "standard" | "large" | "xlarge";
export const UI_FONT_KEY = "yanfield:ui-font";
export const UI_FONT_OPTIONS: UiFont[] = ["standard", "large", "xlarge"];

const THEME_MODES = ["light", "dark", "system"] as const;
const UI_FONTS = ["large", "xlarge"] as const;

const DARK = "dark";
const LIGHT = "light";
const SYSTEM = "system";
const STANDARD_FONT = "standard";

/** 深浅两档的兜底色：样式表取不到 CSS 变量时（首帧、主题切换中）用它。 */
const FALLBACK_SURFACE = { dark: "#1b1e23", light: "#fbf8f1" } as const;
const FALLBACK_INK = { dark: "#f2ede2", light: "#201d18" } as const;

const DARK_MARKER = /\bdark\b/i;
const LIGHT_MARKER = /\blight\b/i;

const themeRoots: HTMLElement[] = [];

/** 插件外壳把主题标在自己的节点上，不改 Harness 的 documentElement。 */
export function setThemeRoots(nodes: HTMLElement[]): void {
  themeRoots.splice(0, themeRoots.length, ...nodes);
}

/** 有登记的根节点就只写它们；没有（插件嵌在普通页面里）才退回 documentElement。 */
function surfaceTargets(): HTMLElement[] {
  return themeRoots.length > 0 ? themeRoots : [document.documentElement];
}

function persist(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* 隐私模式 / 存储被禁用：主题仍在本页生效，只是记不住 */
  }
}

function readStored(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function applySurfaceDataset(name: "proseFont" | "motion" | "theme", value: string | null): void {
  for (const element of surfaceTargets()) {
    if (value == null || value === "") delete element.dataset[name];
    else element.dataset[name] = value;
  }
}

/** 宿主当前的分辨率偏好：body 上的 DSH 标记 > body/root 的 class 或 data 标记 > 系统媒体查询。 */
export function systemPrefersDark(): boolean {
  if (typeof window === "undefined") return false;

  const body = document.body;
  if (body) {
    if (body.hasAttribute("data-ds-dark-theme")) return true;
    if (body.hasAttribute("data-ds-light-theme")) return false;
    const bodyMarker = `${body.dataset.theme || ""} ${body.dataset.mode || ""} ${body.className}`;
    if (DARK_MARKER.test(bodyMarker) && !LIGHT_MARKER.test(bodyMarker)) return true;
    if (LIGHT_MARKER.test(bodyMarker) && !DARK_MARKER.test(bodyMarker)) return false;
  }

  const root = document.documentElement;
  const rootMarker = `${root.dataset.theme || ""} ${root.dataset.mode || ""} ${root.className}`;
  if (DARK_MARKER.test(rootMarker)) return true;
  if (LIGHT_MARKER.test(rootMarker) && !DARK_MARKER.test(rootMarker)) return false;

  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

export function resolveTheme(mode: ThemeMode): "light" | "dark" {
  if (mode === SYSTEM) return systemPrefersDark() ? DARK : LIGHT;
  return mode;
}

/** 已落到插件根节点上的主题优先，读不到再按存储 + 宿主偏好重算。 */
export function readSurfaceTheme(): "light" | "dark" {
  for (const element of themeRoots) {
    const marked = element.dataset.theme;
    if (marked === DARK || marked === LIGHT) return marked;
  }
  return resolveTheme(getStoredTheme());
}

export function getStoredTheme(): ThemeMode {
  if (typeof window === "undefined") return SYSTEM;
  const raw = readStored(THEME_KEY);
  return (THEME_MODES as readonly string[]).includes(raw ?? "") ? (raw as ThemeMode) : SYSTEM;
}

export function getStoredUiFont(): UiFont {
  if (typeof window === "undefined") return STANDARD_FONT;
  const raw = readStored(UI_FONT_KEY);
  return (UI_FONTS as readonly string[]).includes(raw ?? "") ? (raw as UiFont) : STANDARD_FONT;
}

/** 宿主主题变化时，让「跟随系统」的插件界面重新取一次色（不回写存储）。 */
export function syncSurfaceTheme(): void {
  if (typeof window === "undefined") return;
  applyTheme(getStoredTheme(), false);
}

/**
 * 界面字号只写一个 data-ui-font 属性，具体放大比例在 globals.css 里按档位算。
 * 缩小不提供：正文/资料本来就不宽裕，再压会更难读。
 */
export function applyUiFont(mode: UiFont, persistFont = true): void {
  if (typeof document === "undefined") return;
  for (const element of themeRoots) {
    if (mode === STANDARD_FONT) delete element.dataset.uiFont;
    else element.dataset.uiFont = mode;
  }
  if (persistFont) persist(UI_FONT_KEY, mode);
}

/* ------------------------------------------------------------------ *
 * 原生壳联动
 * ------------------------------------------------------------------ */

const HEX6 = /^#[0-9a-fA-F]{6}$/;
const HEX3 = /^#[0-9a-fA-F]{3}$/;
const RGB = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i;
const CHANNEL_MAX = 255;

function toHexChannel(raw: string): string {
  const value = Math.max(0, Math.min(CHANNEL_MAX, Number(raw)));
  return value.toString(16).padStart(2, "0");
}

/** 把 CSS 变量取到的颜色归一成 `#rrggbb`（原生接口只吃 hex）。 */
function cssColorToHex(raw: string, fallback: string): string {
  const value = raw.trim();
  if (HEX6.test(value)) return value.toLowerCase();
  if (HEX3.test(value)) return `#${value[1]}${value[1]}${value[2]}${value[2]}${value[3]}${value[3]}`.toLowerCase();
  const matched = RGB.exec(value);
  if (matched) return `#${toHexChannel(matched[1])}${toHexChannel(matched[2])}${toHexChannel(matched[3])}`;
  return fallback;
}

/** 取一个节点的 CSS 变量；样式表还没就绪时抛错，由调用方用兜底色。 */
function sampleVar(sampleNode: HTMLElement, variable: string, fallback: string): string {
  try {
    return cssColorToHex(window.getComputedStyle(sampleNode).getPropertyValue(variable), fallback);
  } catch {
    return fallback;
  }
}

function sampleNode(): HTMLElement {
  return themeRoots[1] ?? themeRoots[0] ?? document.documentElement;
}

interface DesktopTitlebarBridge {
  desktopTitlebarMode?: "overlay" | "native";
  setTitleBarOverlay?: (options: { color: string; symbolColor: string; height?: number }) => Promise<unknown>;
}

const TITLEBAR_HEIGHT = 44;

/** 桌面壳自绘标题栏时，把窗口按钮颜色改成跟正文底色一致。 */
export function syncDesktopTitleBarOverlay(resolved?: "light" | "dark"): void {
  if (typeof window === "undefined") return;
  const bridge = (window as Window & { yanfieldDesktop?: DesktopTitlebarBridge }).yanfieldDesktop;
  if (bridge?.desktopTitlebarMode !== "overlay" || typeof bridge.setTitleBarOverlay !== "function") return;
  const theme = resolved ?? readSurfaceTheme();
  const node = sampleNode();
  const color = sampleVar(node, "--surface", FALLBACK_SURFACE[theme]);
  const symbolColor = sampleVar(node, "--ink", FALLBACK_INK[theme]);
  void bridge.setTitleBarOverlay({ color, symbolColor, height: TITLEBAR_HEIGHT }).catch(() => undefined);
}

interface NativeInsetsBridge {
  setSystemBarsAppearance?: (light: boolean, background: string) => void;
}

/** 安卓原生壳：状态栏/导航栏图标对比度 + 内边距背景色跟随 web 主题（无接口时静默跳过）。 */
export function syncNativeSystemBars(resolved?: "light" | "dark"): void {
  if (typeof window === "undefined") return;
  const native = (window as Window & { YFNativeInsets?: NativeInsetsBridge }).YFNativeInsets;
  if (typeof native?.setSystemBarsAppearance !== "function") return;
  const theme = resolved ?? readSurfaceTheme();
  const color = sampleVar(sampleNode(), "--surface", FALLBACK_SURFACE[theme]);
  try {
    native.setSystemBarsAppearance(theme === LIGHT, color);
  } catch {
    /* 原生接口异常不影响 web 主题 */
  }
}

export function applyTheme(mode: ThemeMode, persistMode = true): void {
  if (typeof document === "undefined") return;
  const resolved = resolveTheme(mode);
  for (const element of themeRoots) {
    element.dataset.theme = resolved;
    element.style.colorScheme = resolved;
  }
  syncDesktopTitleBarOverlay(resolved);
  syncNativeSystemBars(resolved);
  if (persistMode) persist(THEME_KEY, mode);
}

/** 页面加载前内联执行，避免首帧主题闪烁（默认浅色，与初始样式表一致）。 */
export const THEME_SCRIPT = `(function(){try{var m=localStorage.getItem("${THEME_KEY}")||"${LIGHT}";var d=window.matchMedia("(prefers-color-scheme: dark)").matches;var t=m==="${SYSTEM}"?(d?"${DARK}":"${LIGHT}"):m;document.documentElement.dataset.theme=t;document.documentElement.style.colorScheme=t;}catch(e){}})();`;
