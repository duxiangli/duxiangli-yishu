/**
 * Runtime form markers. The standalone entry sets __YANFIELD_STANDALONE__;
 * the desktop preload exposes a narrow yanfieldDesktop bridge. Server-safe.
 */
declare global {
  interface Window {
    __YANFIELD_STANDALONE__?: boolean;
    yanfieldDesktop?: DesktopBridge;
  }
}

export interface DesktopUpdateResult {
  status: "offline" | "up-to-date" | "update-available" | "unsupported" | "error";
  code?: "UPDATE_OFFLINE" | "UPDATE_TIMEOUT" | "UPDATE_FAILED" | "UPDATE_UNSUPPORTED";
  version?: string;
}

export interface DesktopBridgeInfo {
  portable: boolean;
  version: string;
  platform: string;
  autoCheckUpdates: boolean;
  autoUpdateSchedulerArmed: boolean;
  updateCheckCalls: number;
}

/** 桌面端云端中枢连接状态（不含令牌本身）。 */
export interface DesktopCloudState {
  mode: "local" | "cloud";
  hubUrl: string;
  hasToken: boolean;
  tokenStorage: "none" | "os-keychain" | "plaintext-fallback";
  /** 历史歧义地址（尾部 /yanfield）运行期标记：提示用户重新保存地址与令牌；旧版桌面壳可能缺省。 */
  legacyHubUrlAmbiguous?: boolean;
  autoMirrorOnStartup: boolean;
  mirrorKeepCount: number;
  mirrorDirectory: string;
  mirrorCount: number;
  lastMirrorAt: string | null;
  lastMirrorBytes: number | null;
  lastMirrorStatus: string | null;
  lastMirrorReason: string | null;
  connected: boolean;
  lastConnectionMessage: string | null;
}

export interface DesktopCloudSaveInput {
  hubUrl?: string;
  /** 传字符串即覆盖保存；留空字符串表示清除。 */
  token?: string;
  autoMirrorOnStartup?: boolean;
  mirrorKeepCount?: number;
}

export interface DesktopCloudTestResult {
  ok: boolean;
  status: string;
  message: string;
  detail?: string;
  httpStatus?: number;
  schemaVersion?: number;
}

export interface DesktopCloudBridge {
  getState(): Promise<DesktopCloudState | null>;
  saveConfig(input: DesktopCloudSaveInput): Promise<{ ok: boolean; error?: string; state?: DesktopCloudState }>;
  testConnection(input?: { hubUrl?: string; token?: string }): Promise<DesktopCloudTestResult>;
  setMode(mode: "local" | "cloud"): Promise<{ ok: boolean; error?: string; reloading?: boolean }>;
  mirrorNow(): Promise<{ ok: boolean; status: string; reason?: string; state?: DesktopCloudState }>;
  openMirrorDirectory(): Promise<{ ok: boolean; error?: string }>;
  /** 只返回配对串，令牌本身不单独跨 IPC。 */
  getPairing(): Promise<{ ok: boolean; pairing?: string; error?: string }>;
  retryConnection(): Promise<{ ok: boolean; error?: string }>;
  switchToLocal(): Promise<{ ok: boolean; error?: string }>;
}

export interface DesktopBridge {
  getInfo(): Promise<DesktopBridgeInfo>;
  setPortable(enabled: boolean): Promise<{ ok: boolean; restarting?: boolean; secretsMigrated?: boolean; error?: string }>;
  setAutoCheckUpdates(enabled: boolean): Promise<{ ok: boolean; autoCheckUpdates: boolean; error?: string }>;
  checkForUpdates(): Promise<DesktopUpdateResult>;
  /** 桌面云端桥接；纯浏览器环境下不存在。 */
  cloud?: DesktopCloudBridge;
}

export function isStandaloneApp(): boolean {
  return typeof window !== "undefined" && window.__YANFIELD_STANDALONE__ === true;
}

export function isDesktopApp(): boolean {
  return typeof window !== "undefined" && Boolean(window.yanfieldDesktop);
}

export function getDesktopBridge(): DesktopBridge | null {
  return typeof window !== "undefined" ? window.yanfieldDesktop ?? null : null;
}

/** 桌面云端桥接；纯浏览器环境或旧版桌面壳返回 null（调用方应温和隐藏桌面专属项）。 */
export function getDesktopCloudBridge(): DesktopCloudBridge | null {
  const bridge = getDesktopBridge();
  return bridge?.cloud ?? null;
}
