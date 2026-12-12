/**
 * Capacitor 原生桥（零 npm 依赖）。
 *
 * 通过 window.Capacitor.Plugins 读取运行时插件，避免把 @capacitor/* 拉进主仓依赖，
 * 桌面端与网页端拿不到插件时全部返回 null，调用方温和降级。
 */

interface ListenerHandle {
  remove?: () => Promise<void> | void;
}

interface AppPlugin {
  addListener?: (event: string, handler: (payload: unknown) => void) => Promise<ListenerHandle> | ListenerHandle;
  exitApp?: () => void;
}

interface CapacitorGlobal {
  Plugins?: Record<string, unknown>;
}

function capacitor(): CapacitorGlobal | null {
  const value = (globalThis as { Capacitor?: CapacitorGlobal }).Capacitor;
  return value && typeof value === "object" ? value : null;
}

function appPlugin(): AppPlugin | null {
  const plugin = capacitor()?.Plugins?.App;
  return plugin && typeof plugin === "object" ? (plugin as AppPlugin) : null;
}

/** 监听安卓返回键 / 侧滑返回；返回解绑函数（无插件时返回 null）。 */
export function addBackButtonListener(handler: () => void): (() => void) | null {
  const plugin = appPlugin();
  if (!plugin?.addListener) return null;
  let disposed = false;
  let handle: ListenerHandle | null = null;
  void Promise.resolve(plugin.addListener("backButton", () => {
    if (!disposed) handler();
  })).then((result) => {
    handle = result ?? null;
  });
  return () => {
    disposed = true;
    void handle?.remove?.();
  };
}

/** 监听 App 前后台切换（active=true 表示切回前台）。 */
export function addAppStateListener(handler: (active: boolean) => void): (() => void) | null {
  const plugin = appPlugin();
  if (!plugin?.addListener) return null;
  let disposed = false;
  let handle: ListenerHandle | null = null;
  void Promise.resolve(plugin.addListener("appStateChange", (payload) => {
    if (disposed) return;
    const state = payload && typeof payload === "object" ? (payload as { isActive?: unknown }).isActive : false;
    handler(state === true);
  })).then((result) => {
    handle = result ?? null;
  });
  return () => {
    disposed = true;
    void handle?.remove?.();
  };
}

export function exitApp(): void {
  appPlugin()?.exitApp?.();
}

/** 是否运行在 Capacitor 原生壳里（用于界面隐藏浏览器专属入口）。 */
export function isNativeShell(): boolean {
  return capacitor() !== null;
}
