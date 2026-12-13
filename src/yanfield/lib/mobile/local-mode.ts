/**
 * 移动壳连接模式（local / hub）持久化与事件（零依赖纯逻辑）。
 *
 * - local：不填中枢地址与令牌即可进入书架，全部读写落在 yanfield-local IndexedDB；
 * - hub：既有远程中枢态（hub-connection.ts），行为 100% 不变；
 * - 本模块刻意不 import hub-connection，避免 hubFetch ↔ local 适配器循环依赖；
 *   「是否处于 local 态」的判定（含激活连接检查）由 hub-connection.isLocalModeActive 提供。
 */
export const MOBILE_MODE_STORAGE_KEY = "yanfield:mobile-mode";
export const MOBILE_MODE_CHANGED_EVENT = "yanfield:mobile-mode-changed";
export const MOBILE_REQUEST_PAIRING_EVENT = "yanfield:mobile-request-pairing";

export type MobileMode = "local" | "hub";

function shellFlag(): boolean {
  return (globalThis as { __YANFIELD_MOBILE__?: boolean }).__YANFIELD_MOBILE__ === true;
}

function safeStorage(): Storage | null {
  try {
    if (typeof localStorage === "undefined") return null;
    return localStorage;
  } catch {
    return null;
  }
}

export function getMobileMode(storage: Storage | null = safeStorage()): MobileMode | null {
  if (!shellFlag() || !storage) return null;
  try {
    const raw = storage.getItem(MOBILE_MODE_STORAGE_KEY);
    return raw === "local" || raw === "hub" ? raw : null;
  } catch {
    return null;
  }
}

export function setMobileMode(mode: MobileMode | null, storage: Storage | null = safeStorage()): void {
  if (!shellFlag()) return;
  try {
    if (mode) storage?.setItem(MOBILE_MODE_STORAGE_KEY, mode);
    else storage?.removeItem(MOBILE_MODE_STORAGE_KEY);
  } catch {
    /* 存储不可用时仅内存态生效 */
  }
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(MOBILE_MODE_CHANGED_EVENT));
}

export function requestPairing(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(MOBILE_REQUEST_PAIRING_EVENT));
}
