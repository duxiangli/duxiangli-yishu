/**
 * Yishu desktop shell (M1).
 *
 * Runs the standalone local server in-process, loads it in a sandboxed
 * BrowserWindow, and adds the OS integration a writing desk needs:
 * tray, single-instance lock, .yanfield file association, OS-bound key
 * encryption (safeStorage), and an update check against the release feed.
 *
 * The renderer is the same web app as the standalone build: no Node in the
 * page, context isolation on, navigation locked to the local origin.
 *
 * Smoke: electron dist/desktop/main.cjs --yanfield-smoke
 */
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, net, safeStorage, shell, Tray } from "electron"
import { autoUpdater } from "electron-updater"
import fs from "node:fs"
import path from "node:path"
import { spawn } from "node:child_process"
import { startLocalServer, type LocalServerHandle } from "../standalone/server"
import { setSecretCodec } from "../src/yanfield/lib/secrets"
import { configureSecretStore } from "../src/yanfield/lib/secrets/store"
import { stageBackup } from "../src/yanfield/lib/backup-staged"
import { MAX_BACKUP_FILE } from "../src/yanfield/lib/backup-format"
import * as repo from "../src/yanfield/lib/repo"
import { getDb, getDbPath } from "../src/yanfield/lib/db"
import { assetDirectory, copyAssetDirectory } from "../src/yanfield/lib/universe/asset-transfer"
import { closeAllBookMemoryDbs } from "../src/yanfield/lib/memory/db"
import { tryAcquireWorkspaceMutationLock } from "../src/yanfield/lib/workspace/mutation-lock"
import { desktopPreferencesPath, readDesktopPreferences, writeDesktopPreferences, type DesktopPreferences } from "./preferences"
import {
  DEFAULT_DESKTOP_CLOUD_PREFERENCES,
  DEFAULT_PREFLIGHT_TIMEOUT_MS,
  decodeCloudToken,
  encodeCloudToken,
  injectCloudAuthHeader,
  normalizeHubUrl,
  testCloudConnection,
  type CloudConnectionResult,
  type CloudTokenCodec,
  type DesktopCloudSettings,
} from "./cloud-config"
import { listMirrorFiles, mirrorDirectory, pullCloudMirror, type MirrorPullResult } from "./cloud-mirror"
import { createSyncWorker, type SyncWorker } from "./sync-worker"
import { syncBaselineDir } from "../src/yanfield/lib/sync/engine"
import { encodePairing } from "../src/yanfield/lib/pairing"
import type { DesktopCloudState } from "../src/yanfield/lib/app-mode"
import {
  createAutoUpdateScheduler,
  performUpdateCheck,
  UPDATE_CHECK_TIMEOUT_MS,
  type AutoUpdateScheduler,
  type DesktopUpdatePreferences,
  type UpdateCheckResult,
} from "./update-policy"

const resourcesDir = path.join(__dirname, "resources")
const staticDir = path.join(__dirname, "..", "standalone")
const ENC_PREFIX = "yf-enc:v1:"
const ORIGINAL_DB_PATH = process.env.YANFIELD_DB_PATH

// userData 一律钉死在 %APPDATA%\dsh-yanfield：底层书稿库、DPAPI 密钥与本地镜像都依赖它，
// 无论展示名改成「易书 Yishu」还是打包配置的 productName，都不允许这个目录漂移。
// 仅便携模式（YANFIELD_DB_PATH）与冒烟模式会主动改道，故排除在外。
if (!ORIGINAL_DB_PATH && !process.argv.includes("--yanfield-smoke")) {
  app.setName("dsh-yanfield")
  app.setPath("userData", path.join(app.getPath("appData"), "dsh-yanfield"))
}

const zh = app.getLocale().toLowerCase().startsWith("zh")
const L = (zhText: string, enText: string) => (zh ? zhText : enText)

let server: LocalServerHandle | null = null
let win: BrowserWindow | null = null
let tray: Tray | null = null
let quitting = false
let preferencesCache: DesktopPreferences | null = null
let autoUpdateScheduler: AutoUpdateScheduler | null = null
let autoUpdateSchedulerArmed = false
let updateCheckCalls = 0
let cloudConnected = false
let syncWorker: SyncWorker | null = null
let fallbackShown = false
let lastConnection: CloudConnectionResult | null = null
let lastMirror: (MirrorPullResult & { at: string; trigger: "auto" | "manual" }) | null = null

function updatePreferencesFile(): string {
  return desktopPreferencesPath(app.getPath("userData"));
}

function getPreferences(): DesktopPreferences {
  if (!preferencesCache) preferencesCache = readDesktopPreferences(updatePreferencesFile());
  return preferencesCache;
}

function savePreferences(preferences: DesktopPreferences): void {
  // 先成功落盘再发布缓存：写入失败时保留原缓存、原配置与原歧义状态。
  // 调用方均以 spread 副本传入，不就地修改共享对象，故无需额外防污染。
  writeDesktopPreferences(updatePreferencesFile(), preferences);
  preferencesCache = preferences;
}

/** 仅内存覆盖（冒烟模式用）：不读写用户真实的偏好文件。 */
function setPreferencesInMemory(preferences: DesktopPreferences): void {
  preferencesCache = preferences;
}

function getUpdatePreferences(): DesktopUpdatePreferences {
  return getPreferences().update;
}

function saveUpdatePreferences(preferences: DesktopUpdatePreferences): void {
  savePreferences({ ...getPreferences(), update: preferences });
}

/* ------------------------------ cloud hub ------------------------------ */

function cloudTokenCodec(): CloudTokenCodec {
  return {
    available: secretEncryptionAvailable,
    encrypt: (value) => safeStorage.encryptString(value).toString("base64"),
    decrypt: (ciphertext) => {
      try {
        return safeStorage.decryptString(Buffer.from(ciphertext, "base64"))
      } catch {
        // 另一台机器/另一个用户留下的密文：直接丢弃，绝不回显垃圾。
        return ""
      }
    },
  }
}

function cloudSettings(): DesktopCloudSettings {
  return getPreferences().cloud;
}

function currentCloudToken(): string {
  return decodeCloudToken(cloudSettings(), cloudTokenCodec());
}

type SavedCloudCredential =
  | { ok: true; hubUrl: string; token: string }
  | { ok: false; status: "invalid-url" | "missing-token"; error: string };

/**
 * 校验已保存中枢地址与凭据归属：配对 / 切云 / 镜像入口统一使用。
 * 历史歧义地址（尾部 /yanfield）不得把旧令牌绑定到规范化后的新地址。
 */
function savedCloudCredential(): SavedCloudCredential {
  const settings = cloudSettings();
  if (settings.legacyHubUrlAmbiguous) {
    return { ok: false, status: "missing-token", error: "中枢地址历史配置存在歧义，请重新保存地址与访问令牌" };
  }
  const hubUrl = normalizeHubUrl(settings.hubUrl);
  if (!hubUrl) return { ok: false, status: "invalid-url", error: "请先填写中枢地址" };
  const token = currentCloudToken();
  if (!token) return { ok: false, status: "missing-token", error: "请先填写访问令牌" };
  return { ok: true, hubUrl, token };
}

/** 只有处于云端模式时才允许注入令牌；本机模式下恒为空串。 */
function activeHubUrl(): string {
  const settings = cloudSettings();
  if (settings.mode !== "cloud") return "";
  if (settings.legacyHubUrlAmbiguous) return "";
  return normalizeHubUrl(settings.hubUrl) ?? "";
}

function isAllowedAppUrl(target: string): boolean {
  try {
    const origin = new URL(target).origin;
    if (server && origin === new URL(server.url).origin) return true;
    const hub = activeHubUrl();
    return Boolean(hub) && origin === new URL(hub).origin;
  } catch {
    return false
  }
}

/**
 * 严格限源令牌注入：只有请求 origin 与 new URL(hubUrl).origin 完全相等时
 * 才附加 Authorization: Bearer，任何其他域名/子域一律不注入。
 */
function installCloudTokenInjection(target: Electron.Session): void {
  target.webRequest.onBeforeSendHeaders((details, callback) => {
    const hub = activeHubUrl();
    const token = hub ? currentCloudToken() : "";
    if (!hub || !token) {
      callback({ requestHeaders: details.requestHeaders })
      return
    }
    callback({
      requestHeaders: injectCloudAuthHeader({
        hubUrl: hub,
        token,
        requestUrl: details.url,
        requestHeaders: details.requestHeaders,
      }),
    })
  })
}

/** M2 后台同步：仅 local 模式且配置了中枢地址+令牌时启用；云端模式写入直达 hub。 */
function ensureSyncWorker(): SyncWorker {
  if (!syncWorker) {
    syncWorker = createSyncWorker({
      getHubUrl: () => {
        const settings = cloudSettings()
        return settings.mode === "local" ? (normalizeHubUrl(settings.hubUrl) ?? "") : ""
      },
      getToken: () => currentCloudToken(),
      getBaselineDir: () => syncBaselineDir(getDbPath()),
    })
  }
  return syncWorker
}

function cloudStateSnapshot(): DesktopCloudState {
  const settings = cloudSettings();
  const directory = mirrorDirectory(app.getPath("userData"));
  const files = listMirrorFiles(directory);
  const newest = files[0];
  return {
    mode: settings.mode,
    hubUrl: normalizeHubUrl(settings.hubUrl) ?? "",
    hasToken: Boolean(currentCloudToken()),
    tokenStorage: settings.tokenStorage,
    legacyHubUrlAmbiguous: settings.legacyHubUrlAmbiguous === true,
    autoMirrorOnStartup: settings.autoMirrorOnStartup,
    mirrorKeepCount: settings.mirrorKeepCount,
    mirrorDirectory: directory,
    mirrorCount: files.length,
    lastMirrorAt: lastMirror?.at ?? (newest ? new Date(newest.modifiedAt).toISOString() : null),
    lastMirrorBytes: newest?.sizeBytes ?? null,
    lastMirrorStatus: lastMirror?.status ?? null,
    lastMirrorReason: lastMirror?.reason ?? null,
    connected: cloudConnected,
    lastConnectionMessage: lastConnection?.message ?? null,
  }
}

const CLOUD_FALLBACK_PATH = "/cloud-fallback.html"

function fallbackUrl(reason: string): string {
  return `${server?.url ?? ""}${CLOUD_FALLBACK_PATH}?reason=${encodeURIComponent(reason)}`
}

async function showCloudFallback(reason: string): Promise<void> {
  if (!win || win.isDestroyed() || !server || fallbackShown) return
  fallbackShown = true
  cloudConnected = false
  try {
    await win.loadURL(fallbackUrl(reason))
  } catch {
    /* 兜底页自身加载失败时保持现状，至少不会白屏卡死 */
  }
}

async function runCloudMirror(trigger: "auto" | "manual"): Promise<MirrorPullResult> {
  const settings = cloudSettings();
  const credential = savedCloudCredential();
  const result: MirrorPullResult = credential.ok
    ? await pullCloudMirror({
      hubUrl: credential.hubUrl,
      token: credential.token,
      mirrorDir: mirrorDirectory(app.getPath("userData")),
      keepCount: settings.mirrorKeepCount,
    })
    : { ok: false, status: credential.status, reason: credential.error };
  lastMirror = { ...result, at: new Date().toISOString(), trigger }
  return result
}

/** 决定窗口该加载什么：云端外壳 / 本地兜底页 / 本机离线应用。 */
async function loadAppWindow(): Promise<void> {
  if (!win || win.isDestroyed() || !server) return
  const hub = activeHubUrl();
  const token = hub ? currentCloudToken() : "";
  if (!hub || !token) {
    cloudConnected = false;
    fallbackShown = false
    try {
      await win.loadURL(server.url)
    } catch {
      /* 本机外壳加载失败时保持现状，不阻塞启动 */
    }
    return
  }
  const result = await testCloudConnection({ hubUrl: hub, token, timeoutMs: DEFAULT_PREFLIGHT_TIMEOUT_MS })
  lastConnection = result
  if (!result.ok) {
    await showCloudFallback(result.message)
    return
  }
  cloudConnected = true
  fallbackShown = false
  // 只对云端外壳自身的加载失败兜底；-3 = ERR_ABORTED 属于正常跳转。
  const onFailLoad = (_event: unknown, errorCode: number, errorDescription: string, failedUrl: string) => {
    if (errorCode === -3 || !failedUrl.startsWith(hub)) return
    void showCloudFallback(`云端中枢加载失败：${errorDescription}`)
  }
  win.webContents.on("did-fail-load", onFailLoad)
  try {
    await win.loadURL(`${hub}/`)
  } catch {
    /* onFailLoad 会接手兜底 */
  } finally {
    win.webContents.removeListener("did-fail-load", onFailLoad)
  }
  if (cloudSettings().autoMirrorOnStartup) void runCloudMirror("auto")
}

/* ------------------------------ portable mode ------------------------------ */

function portablePaths(): { dir: string; marker: string; db: string } {
  const defaultDir = app.isPackaged
    ? path.join(path.dirname(app.getPath("exe")), "data")
    : path.join(app.getPath("userData"), "portable-data")
  const dir = process.env.YANFIELD_PORTABLE_DIR?.trim() || defaultDir
  const marker = process.env.YANFIELD_PORTABLE_MARKER?.trim() || path.join(path.dirname(dir), "portable-mode.json")
  return { dir, marker, db: path.join(dir, "yanfield.db") }
}

function portableEnabled(): boolean {
  return fs.existsSync(portablePaths().marker)
}

function applyPortableMode(): void {
  if (portableEnabled()) process.env.YANFIELD_DB_PATH = portablePaths().db
  else if (ORIGINAL_DB_PATH === undefined) delete process.env.YANFIELD_DB_PATH
  else process.env.YANFIELD_DB_PATH = ORIGINAL_DB_PATH
}

/**
 * VACUUM INTO gives a consistent snapshot even while the local server is live.
 *
 * 迁移必须同时带上 `<sourceDbDir>/books`（每本书的记忆库）：只拷主库与 assets/ 会让便携模式
 * 静默丢掉全部记忆。迁移期间还要停掉后台同步、拿工作区变更锁并关闭所有已打开的记忆库连接，
 * 否则主库与 books/ 会拷到不一致的中间态。
 */
async function migratePortable(enabled: boolean): Promise<void> {
  const paths = portablePaths()
  if (!enabled) {
    fs.rmSync(paths.marker, { force: true })
    if (ORIGINAL_DB_PATH === undefined) delete process.env.YANFIELD_DB_PATH
    else process.env.YANFIELD_DB_PATH = ORIGINAL_DB_PATH
    return
  }
  fs.mkdirSync(paths.dir, { recursive: true })
  const sourceDb = getDbPath()
  if (path.resolve(sourceDb) === path.resolve(paths.db)) {
    fs.writeFileSync(paths.marker, JSON.stringify({ version: 1, enabled: true, createdAt: new Date().toISOString() }))
    return
  }

  const lock = tryAcquireWorkspaceMutationLock("desktop:portable-migration")
  if (!lock) {
    throw new Error("工作区正在恢复或回滚，暂时不能迁移到便携模式")
  }
  const worker = syncWorker
  worker?.stop()
  try {
    closeAllBookMemoryDbs()
    const stamp = new Date().toISOString().replace(/[:.]/g, "-")
    if (fs.existsSync(paths.db)) {
      fs.copyFileSync(paths.db, path.join(paths.dir, `yanfield-before-portable-${stamp}.db`))
      fs.rmSync(paths.db, { force: true })
      fs.rmSync(`${paths.db}-wal`, { force: true })
      fs.rmSync(`${paths.db}-shm`, { force: true })
    }
    const targetAssets = assetDirectory(paths.db)
    if (fs.existsSync(targetAssets)) {
      fs.cpSync(targetAssets, path.join(paths.dir, `assets-before-portable-${stamp}`), { recursive: true, force: true })
      fs.rmSync(targetAssets, { recursive: true, force: true })
    }
    const targetBooks = path.join(path.dirname(paths.db), "books")
    if (fs.existsSync(targetBooks)) {
      fs.cpSync(targetBooks, path.join(paths.dir, `books-before-portable-${stamp}`), { recursive: true, force: true })
      fs.rmSync(targetBooks, { recursive: true, force: true })
    }
    getDb().prepare("VACUUM INTO ?").run(paths.db)
    copyAssetDirectory(sourceDb, paths.db)
    // 主库之外必须一并迁移每本书的记忆库，否则便携模式会静默丢掉全部记忆。
    const sourceBooks = path.join(path.dirname(sourceDb), "books")
    if (fs.existsSync(sourceBooks)) {
      fs.cpSync(sourceBooks, targetBooks, { recursive: true, force: true })
    }
    // Intentionally exclude secrets.enc.json / secrets.master.key: OS keychain (DPAPI/Keychain)
    // ciphertexts are machine/user-bound, so portable mode stays free of stale machine secrets.
    fs.writeFileSync(paths.marker, JSON.stringify({ version: 1, enabled: true, createdAt: new Date().toISOString() }))
  } finally {
    lock.release()
    worker?.start()
  }
}

/** 只信任本机回环源与已配置 hubUrl 的精确源；任意外站一律拒绝响应 IPC。 */
function trustedIpcSender(event: { senderFrame?: { url: string } | null }): boolean {
  if (!server || !event.senderFrame) return false;
  return isAllowedAppUrl(event.senderFrame.url);
}

function isLoopbackUrl(target: string): boolean {
  try {
    const host = new URL(target).hostname.toLowerCase().replace(/^\[|\]$/g, "")
    return host === "127.0.0.1" || host === "localhost" || host === "::1"
  } catch {
    return false
  }
}

/**
 * 敏感 IPC（配对码 / 便携模式迁移 / 打开镜像目录）只允许**本机回环源**调用。
 * 云端模式下窗口加载的是远程 Hub 页面，它同样通过 trustedIpcSender，
 * 若不额外收紧，远程页面就能读出配对码（含访问令牌）并改写本机数据目录。
 */
function loopbackIpcSender(event: { senderFrame?: { url: string } | null }): boolean {
  return trustedIpcSender(event) && isLoopbackUrl(event.senderFrame?.url ?? "")
}

/** 远程明文 http://（非回环）Hub 页面可能被中间人篡改，一律拒绝写配置 / 测连接 / 切模式。 */
function insecureRemoteIpcSender(event: { senderFrame?: { url: string } | null }): boolean {
  if (!trustedIpcSender(event)) return false
  const raw = event.senderFrame?.url ?? ""
  try {
    return new URL(raw).protocol === "http:" && !isLoopbackUrl(raw)
  } catch {
    return false
  }
}

const TITLEBAR_OVERLAY_DEFAULT_HEIGHT = 44
const TITLEBAR_HEX_RE = /^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/

function validateTitleBarOverlayOptions(raw: unknown): { color: string; symbolColor: string; height?: number } | null {
  if (!raw || typeof raw !== "object") return null
  const obj = raw as Record<string, unknown>
  if (typeof obj.color !== "string" || !TITLEBAR_HEX_RE.test(obj.color)) return null
  if (typeof obj.symbolColor !== "string" || !TITLEBAR_HEX_RE.test(obj.symbolColor)) return null
  let height: number | undefined
  if (obj.height !== undefined) {
    if (typeof obj.height !== "number" || !Number.isInteger(obj.height) || obj.height < 32 || obj.height > 56) {
      return null
    }
    height = obj.height
  }
  return { color: obj.color, symbolColor: obj.symbolColor, ...(height !== undefined ? { height } : {}) }
}

let titleBarOverlayCalls = 0
let lastTitleBarOverlay: { color: string; symbolColor: string; height: number } | null = null

function registerDesktopIpc(): void {
  ipcMain.handle("yanfield:get-info", (event) => {
    if (!trustedIpcSender(event)) return null
    return {
      portable: portableEnabled(),
      version: app.getVersion(),
      platform: process.platform,
      desktopTitlebarMode: process.platform === "win32" ? "overlay" : "native",
      autoCheckUpdates: getUpdatePreferences().autoCheckUpdates,
      autoUpdateSchedulerArmed,
      updateCheckCalls,
    }
  })
  ipcMain.handle("yanfield:set-titlebar-overlay", (event, raw: unknown) => {
    if (!trustedIpcSender(event)) return { ok: false, error: "untrusted sender" }
    const validated = validateTitleBarOverlayOptions(raw)
    if (!validated) return { ok: false, error: "invalid titlebar overlay options" }
    const nextOverlay = {
      color: validated.color,
      symbolColor: validated.symbolColor,
      height: validated.height ?? lastTitleBarOverlay?.height ?? TITLEBAR_OVERLAY_DEFAULT_HEIGHT,
    }
    titleBarOverlayCalls += 1
    lastTitleBarOverlay = nextOverlay
    if (process.platform === "win32" && win && !win.isDestroyed() && typeof win.setTitleBarOverlay === "function") {
      try {
        win.setTitleBarOverlay(nextOverlay)
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    }
    return { ok: true, applied: process.platform === "win32", overlay: nextOverlay }
  })
  ipcMain.handle("yanfield:set-auto-check-updates", (event, value: unknown) => {
    if (!trustedIpcSender(event)) return { ok: false, autoCheckUpdates: getUpdatePreferences().autoCheckUpdates, error: "untrusted sender" }
    if (typeof value !== "boolean") return { ok: false, autoCheckUpdates: getUpdatePreferences().autoCheckUpdates, error: "boolean required" }
    saveUpdatePreferences({ autoCheckUpdates: value })
    return { ok: true, autoCheckUpdates: value }
  })
  ipcMain.handle("yanfield:check-for-updates", (event) => {
    if (!trustedIpcSender(event)) return { status: "error", code: "UPDATE_FAILED" } satisfies UpdateCheckResult
    return checkForUpdates(true)
  })
  ipcMain.handle("yanfield:set-portable", async (event, value: unknown) => {
    if (!loopbackIpcSender(event)) return { ok: false, error: "仅本机应用可执行该操作" }
    if (typeof value !== "boolean") return { ok: false, error: "boolean required" }
    try {
      await migratePortable(value)
      const smoke = process.argv.includes("--yanfield-smoke")
      if (!smoke) setTimeout(() => { app.relaunch(); app.exit(0) }, 350)
      return { ok: true, restarting: !smoke, ...(value ? { secretsMigrated: false } : {}) }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  })
  registerCloudIpc()
}

/* ------------------------------ cloud hub IPC ------------------------------ */

function registerCloudIpc(): void {
  ipcMain.handle("yanfield:cloud:get-state", (event) => {
    if (!trustedIpcSender(event)) return null
    return cloudStateSnapshot()
  })
  ipcMain.handle("yanfield:cloud:save-config", (event, raw: unknown) => {
    if (insecureRemoteIpcSender(event)) return { ok: false, error: "远程明文 HTTP 页面不允许调用该操作" }
    if (!trustedIpcSender(event)) return { ok: false, error: "untrusted sender" }
    const input = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>
    const current = cloudSettings()
    const next: DesktopCloudSettings = { ...current }
    const savedHubRaw = current.hubUrl ?? ""
    const savedCanonical = normalizeHubUrl(savedHubRaw)
    const savedHasCredential = current.tokenStorage !== "none" || Boolean(current.encryptedToken) || Boolean(current.token)
    const explicitToken = typeof input.token === "string" ? input.token.trim() : ""
    // 歧义历史配置下提交非空令牌必须同时显式提供合法地址，否则整单拒绝（不改缓存/磁盘）。
    if (current.legacyHubUrlAmbiguous && explicitToken && input.hubUrl === undefined) {
      return { ok: false, error: "中枢地址历史配置存在歧义，请重新保存地址与访问令牌" }
    }

    if (input.hubUrl !== undefined) {
      const normalized = normalizeHubUrl(input.hubUrl)
      if (!normalized) return { ok: false, error: "中枢地址不合法：仅支持 http:// 或 https:// 地址" }
      const hubChanged = savedCanonical !== null ? normalized !== savedCanonical : savedHasCredential
      if (hubChanged && !explicitToken) {
        return { ok: false, error: "跨中枢保存必须同时提供新的访问令牌，不能沿用旧中枢凭据" }
      }
      next.hubUrl = normalized
      // 歧义恢复必须同时提供合法地址与非空新令牌；仅地址或空白令牌不得解除运行期歧义提示。
      if (next.legacyHubUrlAmbiguous && explicitToken) delete next.legacyHubUrlAmbiguous
    }
    if (input.token !== undefined) {
      const value = typeof input.token === "string" ? input.token : ""
      delete next.encryptedToken
      delete next.token
      Object.assign(next, encodeCloudToken(value, cloudTokenCodec()))
    }
    if (input.autoMirrorOnStartup !== undefined) {
      if (typeof input.autoMirrorOnStartup !== "boolean") return { ok: false, error: "自动镜像开关必须是布尔值" }
      next.autoMirrorOnStartup = input.autoMirrorOnStartup
    }
    if (input.mirrorKeepCount !== undefined) {
      const count = Number(input.mirrorKeepCount)
      if (!Number.isInteger(count) || count < 1 || count > 60) return { ok: false, error: "保留份数必须是 1–60 的整数" }
      next.mirrorKeepCount = count
    }
    // 地址或令牌缺失时不得停留在云端模式，避免下次启动直接进兜底页。
    if (next.mode === "cloud" && (!normalizeHubUrl(next.hubUrl) || !decodeCloudToken(next, cloudTokenCodec()))) next.mode = "local"

    savePreferences({ ...getPreferences(), cloud: next })
    return { ok: true, state: cloudStateSnapshot() }
  })
  ipcMain.handle("yanfield:cloud:test-connection", async (event, raw: unknown) => {
    if (insecureRemoteIpcSender(event)) return { ok: false, status: "unexpected", message: "远程明文 HTTP 页面不允许调用该操作" }
    if (!trustedIpcSender(event)) return { ok: false, status: "unexpected", message: "untrusted sender" }
    const input = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>
    const settings = cloudSettings()
    const savedHubUrl = settings.hubUrl ?? ""
    const hubUrl = typeof input.hubUrl === "string" && input.hubUrl.trim() ? input.hubUrl : savedHubUrl
    let token = typeof input.token === "string" && input.token.trim() ? input.token : ""
    if (!token) {
      // 歧义历史配置：旧令牌已丢弃，必须明确提示重新保存，而非通用缺令牌。
      if (settings.legacyHubUrlAmbiguous) {
        return { ok: false, status: "missing-token", message: "中枢地址历史配置存在歧义，请重新保存地址与访问令牌" }
      }
      // 省略 token 时只允许对「已保存的同一个中枢」复用本机密钥：
      // 否则任意 hubUrl 都能把已存访问令牌定向送到攻击者服务器（定向窃取）。
      const requested = normalizeHubUrl(hubUrl)
      const saved = normalizeHubUrl(savedHubUrl)
      if (!requested || !saved || requested !== saved) {
        return {
          ok: false,
          status: "missing-token",
          message: "测试连接必须显式提供访问令牌：目标地址与已保存的中枢不一致",
        }
      }
      token = currentCloudToken()
      if (!token) return { ok: false, status: "missing-token", message: "尚未填写访问令牌" }
    }
    const result = await testCloudConnection({ hubUrl, token, timeoutMs: DEFAULT_PREFLIGHT_TIMEOUT_MS })
    return {
      ok: result.ok,
      status: result.status,
      message: result.message,
      detail: result.detail,
      httpStatus: result.httpStatus,
      schemaVersion: result.schemaVersion,
    }
  })
  ipcMain.handle("yanfield:cloud:set-mode", (event, raw: unknown) => {
    if (insecureRemoteIpcSender(event)) return { ok: false, error: "远程明文 HTTP 页面不允许调用该操作" }
    if (!trustedIpcSender(event)) return { ok: false, error: "untrusted sender" }
    if (raw !== "local" && raw !== "cloud") return { ok: false, error: "模式只能是 local 或 cloud" }
    const settings = cloudSettings()
    if (raw === "cloud") {
      const credential = savedCloudCredential()
      if (!credential.ok) return { ok: false, error: credential.error }
      savePreferences({ ...getPreferences(), cloud: { ...settings, hubUrl: credential.hubUrl, mode: raw } })
    } else {
      savePreferences({ ...getPreferences(), cloud: { ...settings, mode: raw } })
    }
    const smoke = process.argv.includes("--yanfield-smoke")
    if (!smoke) setTimeout(() => { void loadAppWindow() }, 120)
    return { ok: true, reloading: !smoke }
  })
  ipcMain.handle("yanfield:cloud:mirror-now", async (event) => {
    if (insecureRemoteIpcSender(event)) return { ok: false, status: "unexpected", error: "远程明文 HTTP 页面不允许调用该操作" }
    if (!trustedIpcSender(event)) return { ok: false, status: "unexpected", error: "untrusted sender" }
    const credential = savedCloudCredential()
    if (!credential.ok) {
      return { ok: false, status: credential.status, reason: credential.error, error: credential.error, state: cloudStateSnapshot() }
    }
    const result = await runCloudMirror("manual")
    return { ok: result.ok, status: result.status, reason: result.reason, state: cloudStateSnapshot() }
  })
  ipcMain.handle("yanfield:cloud:open-mirror-directory", async (event) => {
    if (!loopbackIpcSender(event)) return { ok: false, error: "仅本机应用可执行该操作" }
    const directory = mirrorDirectory(app.getPath("userData"))
    try {
      fs.mkdirSync(directory, { recursive: true })
    } catch {
      /* 目录建不出来时交给 openPath 报错 */
    }
    const error = await shell.openPath(directory)
    return error ? { ok: false, error } : { ok: true }
  })
  ipcMain.handle("yanfield:cloud:get-pairing", (event) => {
    // 配对码内含中枢访问令牌：只允许本机回环源读取，绝不能由远程 Hub 页面取走。
    if (!loopbackIpcSender(event)) return { ok: false, error: "仅本机应用可执行该操作" }
    const credential = savedCloudCredential()
    if (!credential.ok) return { ok: false, error: credential.error }
    return { ok: true, pairing: encodePairing({ v: 1, url: credential.hubUrl, token: credential.token }) }
  })
  ipcMain.handle("yanfield:cloud:retry-connection", async (event) => {
    if (!trustedIpcSender(event)) return { ok: false, error: "untrusted sender" }
    await loadAppWindow()
    return { ok: cloudConnected }
  })
  ipcMain.handle("yanfield:cloud:switch-to-local", async (event) => {
    if (!trustedIpcSender(event)) return { ok: false, error: "untrusted sender" }
    savePreferences({ ...getPreferences(), cloud: { ...cloudSettings(), mode: "local" } })
    if (win && server && !win.isDestroyed()) {
      fallbackShown = false
      cloudConnected = false
      try {
        await win.loadURL(server.url)
      } catch {
        /* 保持现状 */
      }
    }
    return { ok: true }
  })
  ipcMain.handle("yanfield:sync:get-state", (event) => {
    if (!trustedIpcSender(event)) return { ok: false, error: "untrusted sender" }
    return { ok: true, state: ensureSyncWorker().getState() }
  })
  ipcMain.handle("yanfield:sync:run", async (event) => {
    if (!trustedIpcSender(event)) return { ok: false, error: "untrusted sender" }
    const report = await ensureSyncWorker().runNow()
    return { ok: true, report, state: ensureSyncWorker().getState() }
  })
}

/* ------------------------------ OS keychain ------------------------------ */

/**
 * OS-bound encryption at rest (Windows DPAPI / macOS Keychain / libsecret).
 * Electron 45 deprecates the sync safeStorage API in favor of async; the
 * repository layer is synchronous, so this pinned major uses the sync API.
 * Moving to the async codec is a tracked upgrade (see docs).
 */
let secretEncryptionAvailable = false

function installSecretCodec(): boolean {
  secretEncryptionAvailable = safeStorage.isEncryptionAvailable()
  if (!secretEncryptionAvailable) return false
  setSecretCodec({
    encode: (value) => (value.startsWith(ENC_PREFIX) ? value : ENC_PREFIX + safeStorage.encryptString(value).toString("base64")),
    decode: (value) => {
      if (!value.startsWith(ENC_PREFIX)) return value
      try {
        return safeStorage.decryptString(Buffer.from(value.slice(ENC_PREFIX.length), "base64"))
      } catch {
        // Ciphertext from another machine/user: drop it instead of leaking garbage.
        return ""
      }
    },
  })
  return true
}

/* ------------------------------ backup handoff ------------------------------ */

function openBackupFile(file: string): void {
  if (activeHubUrl()) {
    void dialog.showMessageBox({
      type: "info",
      title: L("导入备份", "Import backup"),
      message: L("当前为云端模式，导入备份请先切回本机离线模式。", "Yishu is in cloud mode. Switch back to local offline mode before importing a backup."),
    })
    return
  }
  try {
    const stat = fs.statSync(file)
    if (!stat.isFile() || stat.size === 0 || stat.size > MAX_BACKUP_FILE) throw new Error("invalid size")
    const id = stageBackup(path.basename(file), fs.readFileSync(file))
    const target = `${server?.url ?? ""}/#import-backup=${id}`
    if (win && server) {
      void win.loadURL(target)
      win.show()
      win.focus()
    }
  } catch {
    dialog.showErrorBox(L("无法打开备份", "Cannot open backup"), L("文件为空、过大或不可读。", "The file is empty, too large, or unreadable."))
  }
}

function handleFileArgs(argv: string[]): void {
  for (const arg of argv) {
    if (arg.toLowerCase().endsWith(".yanfield") && !arg.startsWith("--")) {
      openBackupFile(arg)
      return
    }
  }
}

/* ------------------------------ window / tray / menu ------------------------------ */

async function createWindow(url: string | null, token: string): Promise<void> {
  const isWinOverlay = process.platform === "win32"
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    show: false,
    title: "易书 Yishu",
    backgroundColor: "#f5f1e8",
    icon: path.join(resourcesDir, "icon.png"),
    ...(isWinOverlay
      ? {
          titleBarStyle: "hidden" as const,
          titleBarOverlay: {
            color: "#fbf8f1",
            symbolColor: "#201d18",
            height: TITLEBAR_OVERLAY_DEFAULT_HEIGHT,
          },
          autoHideMenuBar: true,
        }
      : {}),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, "preload.cjs"),
    },
  })
  if (isWinOverlay) {
    win.setMenuBarVisibility(false)
    win.setAutoHideMenuBar(true)
  }
  win.once("ready-to-show", () => win?.show())
  win.on("close", (event) => {
    if (!quitting) {
      event.preventDefault()
      win?.hide()
    }
  })
  win.webContents.setWindowOpenHandler(({ url: target }) => {
    if (target.startsWith("http://") || target.startsWith("https://")) void shell.openExternal(target)
    return { action: "deny" }
  })
  win.webContents.on("will-navigate", (event, target) => {
    if (!isAllowedAppUrl(target)) {
      event.preventDefault()
      if (target.startsWith("http://") || target.startsWith("https://")) void shell.openExternal(target)
    }
  })
  installCloudTokenInjection(win.webContents.session)
  const cookieUrl = server?.url ?? url
  if (cookieUrl) {
    await win.webContents.session.cookies.set({
      url: cookieUrl,
      name: "yf_session",
      value: token,
      httpOnly: true,
      sameSite: "strict",
      path: "/",
    })
  }
  if (url) void win.loadURL(url)
}

function createTray(): void {
  const image = nativeImage.createFromPath(path.join(resourcesDir, "tray.png"))
  tray = new Tray(image)
  tray.setToolTip("易书 Yishu")
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: L("打开易书", "Open Yishu"), click: () => { win?.show(); win?.focus() } },
    { type: "separator" },
    { label: L("退出", "Quit"), click: () => { quitting = true; app.quit() } },
  ]))
  tray.on("click", () => { win?.show(); win?.focus() })
}

async function checkForUpdates(manual: boolean): Promise<UpdateCheckResult> {
  if (!app.isPackaged) {
    const result: UpdateCheckResult = { status: "unsupported", code: "UPDATE_UNSUPPORTED" }
    if (manual) {
      dialog.showMessageBox({
        type: "info",
        title: L("检查更新", "Check for updates"),
        message: L("开发构建不接入更新通道；打包发布后此处会检查 GitHub Releases。", "Development builds are not wired to the update channel; packaged releases check GitHub Releases here."),
      })
    }
    return result
  }
  const result = await performUpdateCheck({
    online: net.isOnline(),
    currentVersion: app.getVersion(),
    timeoutMs: UPDATE_CHECK_TIMEOUT_MS,
    check: () => {
      updateCheckCalls += 1
      return autoUpdater.checkForUpdates()
    },
  })
  if (result.status === "error") console.log("[yanfield] update check failed:", result.code ?? "UPDATE_FAILED")
  if (manual && result.status === "offline") {
    dialog.showMessageBox({
      type: "info",
      title: L("检查更新", "Check for updates"),
      message: L("当前处于离线状态，无法连接更新服务器。", "You are offline, so Yishu cannot reach the update server."),
    })
  } else if (manual && result.status === "up-to-date") {
    dialog.showMessageBox({
      type: "info",
      title: L("检查更新", "Check for updates"),
      message: L("当前已是最新版本。", "Yishu is up to date."),
    })
  } else if (manual && result.status === "error") {
    dialog.showMessageBox({
      type: "info",
      title: L("检查更新", "Check for updates"),
      message: L("暂时无法检查更新，请稍后重试。", "Could not check for updates right now. Please try again later."),
    })
  }
  return result
}

function scheduleAutoUpdateCheck(delayMs: number): void {
  autoUpdateScheduler?.cancel()
  autoUpdateScheduler = createAutoUpdateScheduler({
    preferences: getUpdatePreferences(),
    packaged: app.isPackaged,
    isOnline: () => net.isOnline(),
    delayMs,
    currentVersion: app.getVersion(),
    check: () => {
      updateCheckCalls += 1
      return autoUpdater.checkForUpdates()
    },
    onResult: (result) => {
      if (result.status === "error") console.log("[yanfield] automatic update check failed:", result.code ?? "UPDATE_FAILED")
    },
  })
  autoUpdateSchedulerArmed = autoUpdateScheduler.armed
}

function createMenu(): void {
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: "文件",
      submenu: [
        {
          label: "打开备份…",
          click: () => {
            void dialog.showOpenDialog({
              title: L("打开易书备份", "Open a Yishu backup"),
              filters: [{ name: L("易书备份", "Yishu backup"), extensions: ["yanfield"] }],
              properties: ["openFile"],
            }).then((result) => {
              if (!result.canceled && result.filePaths[0]) openBackupFile(result.filePaths[0])
            })
          },
        },
        { type: "separator" },
        { label: "退出", accelerator: "CmdOrCtrl+Q", click: () => { quitting = true; app.quit() } },
      ],
    },
    {
      label: "编辑",
      submenu: [
        { role: "undo", label: "撤销" },
        { role: "redo", label: "重做" },
        { type: "separator" },
        { role: "cut", label: "剪切" },
        { role: "copy", label: "复制" },
        { role: "paste", label: "粘贴" },
        { role: "selectAll", label: "全选" },
      ],
    },
    {
      label: "视图",
      submenu: [
        { role: "reload", label: "重新加载" },
        { role: "forceReload", label: "强制重新加载" },
        ...(app.isPackaged ? [] : [{ role: "toggleDevTools" as const, label: "开发者工具" }]),
        { type: "separator" },
        { role: "resetZoom", label: "实际大小" },
        { role: "zoomIn", label: "放大" },
        { role: "zoomOut", label: "缩小" },
        { type: "separator" },
        { role: "togglefullscreen", label: "全屏" },
      ],
    },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
  if (process.platform === "win32" && win && !win.isDestroyed()) {
    win.setMenuBarVisibility(false)
    win.setAutoHideMenuBar(true)
  }
}

/* ------------------------------ smoke mode ------------------------------ */

async function runSmoke(): Promise<void> {
  const results: Record<string, unknown> = { node: process.versions.node, electron: process.versions.electron }
  let ok = true
  try {
    results.encryptionAvailable = installSecretCodec()
    results.keyStorage = results.encryptionAvailable ? "os" : "local"
    configureSecretStore({ dataDir: path.dirname(getDbPath()), desktop: true })
    server = await startLocalServer({ port: 0, staticDir, announce: false, cloud: false })
    results.serverUrl = server.url
    const authHeaders = { "x-yanfield-token": server.token }
    const system = await fetch(`${server.url}/yanfield/api/system`, { headers: authHeaders }).then((r) => r.json()) as { version?: string; secretStorageMode?: string }
    results.version = system.version
    results.secretStorageMode = system.secretStorageMode
    setPreferencesInMemory({
      update: { autoCheckUpdates: false },
      cloud: { ...DEFAULT_DESKTOP_CLOUD_PREFERENCES, tokenStorage: "none" },
    })
    scheduleAutoUpdateCheck(0)
    await new Promise((resolve) => setTimeout(resolve, 30))
    results.autoCheckUpdates = getUpdatePreferences().autoCheckUpdates
    results.autoUpdateSchedulerArmed = autoUpdateSchedulerArmed
    results.updateCheckCalls = updateCheckCalls

    const created = repo.createProvider({
      name: "desktop-smoke", kind: "deepseek", baseUrl: "https://api.deepseek.com",
      apiKey: "sk-desktop-smoke", models: [], enabled: true,
    })
    results.codecRoundtrip = repo.getProvider(created.id)?.apiKey === "sk-desktop-smoke"
    const raw = getDb().prepare("SELECT api_key FROM providers WHERE id = ?").get(created.id) as { api_key?: string } | undefined
    const stored = raw?.api_key ?? ""
    const vaultText = fs.readFileSync(path.join(path.dirname(getDbPath()), "secrets.enc.json"), "utf8")
    results.encryptedAtRest = stored === "" && !vaultText.includes("sk-desktop-smoke") && results.codecRoundtrip === true
    repo.deleteProvider(created.id)

    const id = stageBackup("smoke.yanfield", Buffer.from("yanfield-staged-smoke"))
    const staged = await fetch(`${server.url}/yanfield/api/backup/staged/${id}`, { headers: authHeaders })
    results.stagedRoundtrip = staged.ok && (await staged.text()) === "yanfield-staged-smoke"

    const second = spawn(process.execPath, [process.argv[1], "--yanfield-smoke-second"], {
      env: process.env, stdio: ["ignore", "pipe", "pipe"],
    })
    let secondOut = ""
    second.stdout.on("data", (chunk) => { secondOut += String(chunk) })
    const secondCode = await new Promise<number>((resolve) => {
      const timer = setTimeout(() => { second.kill(); resolve(-1) }, 30000)
      second.on("exit", (code) => { clearTimeout(timer); resolve(code ?? -1) })
    })
    let blocked = false
    for (const line of secondOut.split(/\r?\n/)) {
      try {
        const parsed = JSON.parse(line) as { event?: string; blocked?: boolean }
        if (parsed.event === "yanfield-desktop-second") blocked = parsed.blocked === true
      } catch { /* not the probe line */ }
    }
    results.secondInstanceBlocked = secondCode === 0 && blocked

    if (process.env.YANFIELD_PORTABLE_DIR) {
      const novel = await fetch(`${server.url}/yanfield/api/novels`, { method: "POST", headers: { ...authHeaders, "content-type": "application/json" }, body: JSON.stringify({ title: "portable-asset-smoke" }) }).then((r) => r.json()) as { id: string }
      const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=", "base64")
      const asset = await fetch(`${server.url}/yanfield/api/assets`, { method: "POST", headers: { ...authHeaders, "content-type": "application/json" }, body: JSON.stringify({ novelId: novel.id, name: "pixel.png", mime: "image/png", dataBase64: png.toString("base64") }) }).then((r) => r.json()) as { relativePath: string }
      await migratePortable(true)
      const copiedAsset = path.join(portablePaths().dir, asset.relativePath)
      results.portableMigration = portableEnabled() && fs.existsSync(portablePaths().db)
      results.portableAssets = fs.existsSync(copiedAsset) && fs.readFileSync(copiedAsset).equals(png)
      results.portableDatabaseClean = !fs.readFileSync(portablePaths().db).includes(Buffer.from("sk-desktop-smoke"))
      await migratePortable(false)
    }

    // D-1 桌面融合单顶栏实窗冒烟校验（菜单栏隐藏、零英文顶层菜单、960px/1440px 按钮不撞右上角控制键、明暗主题 IPC 联动）
    createMenu()
    const appMenu = Menu.getApplicationMenu()
    const topLabels = (appMenu?.items ?? []).map((item) => item.label)
    const editSub = appMenu?.items.find((item) => item.label === "编辑")?.submenu?.items ?? []
    const editRoles = editSub.map((i) => i.role).filter(Boolean)
    results.noEnglishMenu = !topLabels.some((lbl) => /^(?:File|Edit|View|Help)$/i.test(lbl))
    results.editShortcutsPresent = ["undo", "redo", "cut", "copy", "paste", "selectall"].every((r) =>
      editRoles.some((role) => String(role).toLowerCase() === r),
    )

    const smokeNovel = repo.createNovel({ title: "顶栏冒烟书稿" })
    const smokeCh = repo.createChapter(smokeNovel.id, { title: "第一章", content: "<p>测试正文</p>" })
    await createWindow(`${server.url}/`, server.token)
    if (win && !win.isDestroyed()) {
      const pageErrors: string[] = []
      win.webContents.on("console-message", (_ev, level, message) => {
        if (level >= 3) pageErrors.push(message)
      })
      await new Promise<void>((resolve) => {
        if (!win) return resolve()
        if (!win.webContents.isLoading()) return resolve()
        win.webContents.once("did-finish-load", () => resolve())
      })
      await new Promise((r) => setTimeout(r, 900))

      results.menuBarHiddenOnWin = process.platform !== "win32" || !win.isMenuBarVisible()
      const overlayCheck = await win.webContents.executeJavaScript(`(async () => {
        const bridge = window.yanfieldDesktop;
        const mode = bridge?.desktopTitlebarMode;
        const attr = document.documentElement.dataset.desktopTitlebar || null;
        const goodDark = bridge?.setTitleBarOverlay ? await bridge.setTitleBarOverlay({ color: "#1b1e23", symbolColor: "#f2ede2", height: 44 }) : null;
        const goodLight = bridge?.setTitleBarOverlay ? await bridge.setTitleBarOverlay({ color: "#fbf8f1", symbolColor: "#201d18", height: 44 }) : null;
        const badColor = bridge?.setTitleBarOverlay ? await bridge.setTitleBarOverlay({ color: "red", symbolColor: "#000000" }) : null;
        return { mode, attr, goodDarkOk: goodDark?.ok === true, goodLightOk: goodLight?.ok === true, badRejected: badColor?.ok === false };
      })()`) as { mode: string; attr: string | null; goodDarkOk: boolean; goodLightOk: boolean; badRejected: boolean }
      results.titlebarOverlayIpc = overlayCheck.goodDarkOk && overlayCheck.goodLightOk && overlayCheck.badRejected
      results.titlebarAttrMatch = process.platform !== "win32" || (overlayCheck.mode === "overlay" && overlayCheck.attr === "overlay")

      // 关闭首次引导并校验书架页 + 写作台顶栏在 1440px 与 960px 下最右侧按钮不撞右上角 138px 窗口控制区
      await win.webContents.executeJavaScript(`(() => {
        const all = (r = document, o = []) => {
          for (const el of r.querySelectorAll("*")) { o.push(el); if (el.shadowRoot) all(el.shadowRoot, o); }
          return o;
        };
        const skip = all().find((el) => el.tagName === "BUTTON" && /跳过|Skip/i.test(el.textContent || ""));
        if (skip) skip.click();
      })()`)
      await new Promise((r) => setTimeout(r, 600))
      await win.webContents.executeJavaScript(`(() => {
        const all = (r = document, o = []) => {
          for (const el of r.querySelectorAll("*")) { o.push(el); if (el.shadowRoot) all(el.shadowRoot, o); }
          return o;
        };
        const link = all().find((el) => el.tagName === "A" && /顶栏冒烟书稿/.test(el.textContent || ""));
        if (link) link.click();
      })()`)
      await new Promise((r) => setTimeout(r, 600))
      await win.webContents.executeJavaScript(`(() => {
        const all = (r = document, o = []) => {
          for (const el of r.querySelectorAll("*")) { o.push(el); if (el.shadowRoot) all(el.shadowRoot, o); }
          return o;
        };
        const writeBtn = all().find((el) => el.tagName === "A" && /继续写作|Write|开始写作/i.test(el.textContent || ""));
        if (writeBtn) writeBtn.click();
      })()`)
      await new Promise((r) => setTimeout(r, 900))
      const measureRightmost = async (w: number) => {
        win?.setContentSize(w, 720)
        await new Promise((r) => setTimeout(r, 250))
        return (await win!.webContents.executeJavaScript(`(() => {
          const all = (r = document, o = []) => {
            for (const el of r.querySelectorAll("*")) { o.push(el); if (el.shadowRoot) all(el.shadowRoot, o); }
            return o;
          };
          const header = all().find((el) => el.classList && el.classList.contains("yf-editor-header"));
          if (!header) return { found: false, maxRight: 0, innerWidth: window.innerWidth };
          const btns = Array.from(header.querySelectorAll("button, a")).filter((b) => b.getBoundingClientRect().width > 0);
          const maxRight = btns.reduce((m, b) => Math.max(m, b.getBoundingClientRect().right), 0);
          return { found: true, maxRight: Math.round(maxRight), innerWidth: window.innerWidth, paddingRight: getComputedStyle(header).paddingRight };
        })()`)) as { found: boolean; maxRight: number; innerWidth: number; paddingRight?: string }
      }
      const m1440 = await measureRightmost(1440)
      const m960 = await measureRightmost(960)
      results.headerMetrics = { m1440, m960 }
      results.headerClearance1440 = m1440.found && (process.platform !== "win32" || m1440.maxRight <= m1440.innerWidth - 138)
      results.headerClearance960 = m960.found && (process.platform !== "win32" || m960.maxRight <= m960.innerWidth - 138)
      results.titlebarConsoleErrors = pageErrors.length
      win.destroy()
      win = null
    }

    ok = Boolean(results.version) && results.codecRoundtrip === true && results.encryptedAtRest === true
      && results.stagedRoundtrip === true && results.secondInstanceBlocked === true
      && results.noEnglishMenu === true && results.editShortcutsPresent === true
      && results.menuBarHiddenOnWin === true && results.titlebarOverlayIpc === true
      && results.titlebarAttrMatch === true && results.headerClearance1440 === true
      && results.headerClearance960 === true && results.titlebarConsoleErrors === 0
      && (results.portableMigration === undefined || results.portableMigration === true)
      && (results.portableAssets === undefined || results.portableAssets === true)
      && (results.portableDatabaseClean === undefined || results.portableDatabaseClean === true)
  } catch (error) {
    ok = false
    results.error = error instanceof Error ? error.message : String(error)
  }
  console.log(JSON.stringify({ event: "yanfield-desktop-smoke", ok, ...results }))
  await server?.close()
  app.exit(ok ? 0 : 1)
}

/* ------------------------------ lifecycle ------------------------------ */

const isSecondProbe = process.argv.includes("--yanfield-smoke-second")
const gotLock = app.requestSingleInstanceLock()

if (isSecondProbe) {
  console.log(JSON.stringify({ event: "yanfield-desktop-second", blocked: !gotLock }))
  app.exit(gotLock ? 1 : 0)
} else if (!gotLock) {
  // Another desktop instance owns the lock; it will focus itself.
  app.quit()
} else {
  app.setAppUserModelId("com.yanfield.desktop")
  registerDesktopIpc()
  app.on("second-instance", (_event, argv) => {
    handleFileArgs(argv)
    win?.show()
    win?.focus()
  })
  app.on("open-file", (event, file) => {
    event.preventDefault()
    if (app.isReady()) openBackupFile(file)
    else app.whenReady().then(() => openBackupFile(file))
  })
  let shuttingDown = false
  app.on("before-quit", (event) => {
    quitting = true
    if (shuttingDown) return
    shuttingDown = true
    syncWorker?.stop()
    event.preventDefault()
    void (async () => {
      try {
        await server?.close()
      } finally {
        app.exit(0)
      }
    })()
    setTimeout(() => app.exit(0), 5000).unref()
  })
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit()
  })

  app.whenReady().then(async () => {
    if (process.argv.includes("--yanfield-smoke")) {
      await runSmoke()
      return
    }
    installSecretCodec()
    if (!secretEncryptionAvailable) {
      void dialog.showMessageBox({
        type: "warning",
        title: L("密钥加密不可用", "Key encryption unavailable"),
        message: L(
          "当前系统未提供可用的系统凭据加密服务。模型服务 API Key 将使用本地独立主密钥文件（AES-256-GCM）加密，不会进入书稿数据库。",
          "This system has no available OS credential-encryption service. Model provider API keys will be encrypted with a local master-key file (AES-256-GCM) and will not enter the manuscript database.",
        ),
        detail: L(
          "请保护数据目录访问权限。若使用 Linux，请安装并解锁 libsecret/keyring 后重新启动。",
          "Protect access to the data directory. On Linux, install and unlock libsecret/keyring, then restart.",
        ),
      })
    }
    applyPortableMode()
    configureSecretStore({ dataDir: path.dirname(getDbPath()), desktop: true })
    try {
      server = await startLocalServer({ port: 0, staticDir, announce: false, cloud: false })
    } catch (error) {
      dialog.showErrorBox(L("启动失败", "Startup failed"), error instanceof Error ? error.message : String(error))
      app.exit(1)
      return
    }
    await createWindow(null, server.token)
    await loadAppWindow()
    createTray()
    createMenu()
    handleFileArgs(process.argv.slice(1))
    ensureSyncWorker().start()
    if (!app.isPackaged) console.log(`[yanfield] desktop URL: ${server.url}`)

    autoUpdater.autoDownload = false
    autoUpdater.on("update-available", () => {
      dialog.showMessageBox({
        type: "info",
        title: L("发现新版本", "Update available"),
        message: L("有新版本可用，是否下载？", "A new version is available. Download it?"),
        buttons: [L("下载", "Download"), L("稍后", "Later")],
        defaultId: 0,
        cancelId: 1,
      }).then((result) => {
        if (result.response === 0) void autoUpdater.downloadUpdate()
      })
    })
    autoUpdater.on("update-downloaded", () => {
      dialog.showMessageBox({
        type: "info",
        title: L("更新已就绪", "Update ready"),
        message: L("更新已下载，重启后生效。现在重启？", "The update is downloaded and installs on restart. Restart now?"),
        buttons: [L("重启", "Restart"), L("稍后", "Later")],
        defaultId: 0,
        cancelId: 1,
      }).then((result) => {
        if (result.response === 0) {
          quitting = true
          autoUpdater.quitAndInstall()
        }
      })
    })
    const configuredDelay = Number(process.env.YANFIELD_UPDATE_CHECK_DELAY_MS)
    scheduleAutoUpdateCheck(Number.isFinite(configuredDelay) ? configuredDelay : 10000)
  })
}
