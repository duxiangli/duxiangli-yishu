import type { SettingsSectionKey } from "./sections";

/** 全局打开设置悬浮窗的自定义事件名。 */
export const OPEN_SETTINGS_EVENT = "yanfield:open-settings";

export interface OpenSettingsContext {
  novelId?: string | null;
  chapterId?: string | null;
}

export interface OpenSettingsDetail {
  section?: SettingsSectionKey;
  context?: OpenSettingsContext;
}

let hostMounted = false;
let deferredRequest: OpenSettingsDetail | null = null;

/** 任意客户端组件都可调用：宿主已挂载则立即派发，否则暂存一次最新请求。 */
export function openSettingsDialog(section?: SettingsSectionKey, context?: OpenSettingsContext): void {
  if (typeof window === "undefined") return;
  const detail: OpenSettingsDetail = { section };
  if (context) detail.context = context;
  if (!hostMounted) {
    deferredRequest = detail;
    return;
  }
  window.dispatchEvent(new CustomEvent<OpenSettingsDetail>(OPEN_SETTINGS_EVENT, { detail }));
}

export function markSettingsHostReady(): void {
  hostMounted = true;
}

export function markSettingsHostUnready(): void {
  hostMounted = false;
}

export function takeQueuedSettingsSection(): OpenSettingsDetail | undefined {
  const request = deferredRequest;
  deferredRequest = null;
  return request ?? undefined;
}
