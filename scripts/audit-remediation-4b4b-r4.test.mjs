/**
 * 4b-4B-R4 跨端中枢地址统一 & 桌面 IPC 防护回归（隔离临时目录 · 受控 IPC · 模拟网络 · 全虚构凭据）：
 *  - P1-32：桌面 / 移动 / 设置地址规范化与 health/auth 请求地址一致（根路径、子路径、尾斜杠、
 *    /yanfield 后缀与重复后缀）；歧义历史配置不静默迁移凭据。
 *  - P1-29：桌面 IPC 跨中枢保存显式新令牌；同中枢普通选项保存兼容；配对/切云/镜像校验地址与凭据归属；
 *    保留既有 IPC 来源校验与系统凭据存储行为。
 * 日志与断言仅输出布尔值/状态/虚构 URL，不输出令牌或配对串。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TMP_PREFIX = "yanfield-4b4b-r4-";
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), TMP_PREFIX));
process.once("exit", () => {
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* best effort on abnormal exit */ }
});
const realFetch = globalThis.fetch;

const FIXTURE_TOKEN_A = "mock-r4-token-a-00000001";
const FIXTURE_TOKEN_B = "mock-r4-token-b-00000002";
const FIXTURE_TOKEN_NEW = "mock-r4-token-new-00000003";
const HUB_ROOT = "https://hub.example.test";
const HUB_OTHER = "https://hub-other.example.test";

process.env.YANFIELD_DB_PATH = path.join(tmpDir, "fixture.db");

function withTimeout(promise, ms, label) {
  let timer;
  const guard = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(label + " 超时（" + ms + "ms）")), ms); });
  return Promise.race([promise, guard]).finally(() => clearTimeout(timer));
}

async function pollUntil(read, accept, ms, label) {
  const deadline = Date.now() + ms;
  let last;
  while (Date.now() < deadline) {
    try { last = await read(); } catch { last = undefined; }
    if (accept(last)) return last;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(label + " 超时（" + ms + "ms），最后一次状态：" + JSON.stringify(last));
}

/* ------------------------------ 打包生产纯逻辑模块 ------------------------------ */

const pureEntry = path.join(tmpDir, "pure-entry.ts");
fs.writeFileSync(
  pureEntry,
  [
    `export * as desktopCloud from ${JSON.stringify(path.join(root, "desktop", "cloud-config.ts"))};`,
    `export * as desktopMirror from ${JSON.stringify(path.join(root, "desktop", "cloud-mirror.ts"))};`,
    `export * as desktopPreferences from ${JSON.stringify(path.join(root, "desktop", "preferences.ts"))};`,
    `export * as mobileHub from ${JSON.stringify(path.join(root, "src", "yanfield", "lib", "mobile", "hub-connection.ts"))};`,
    `export * as mobilePreflight from ${JSON.stringify(path.join(root, "src", "yanfield", "lib", "mobile", "hub-preflight.ts"))};`,
    `export * as pairing from ${JSON.stringify(path.join(root, "src", "yanfield", "lib", "pairing.ts"))};`,
  ].join("\n"),
  "utf8",
);
const pureBundle = path.join(tmpDir, "pure-bundle.mjs");
await build({
  entryPoints: [pureEntry],
  outfile: pureBundle,
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node22",
  external: ["node:sqlite"],
  alias: { "@": path.join(root, "src", "yanfield") },
  logLevel: "silent",
});
const pure = await import(pathToFileURL(pureBundle).href);
const { desktopCloud, desktopMirror, desktopPreferences, mobileHub, mobilePreflight, pairing } = pure;

/* ------------------------------ 构建桌面主进程受控 IPC 替身 ------------------------------ */

const stubsDir = path.join(tmpDir, "stubs");
fs.mkdirSync(stubsDir, { recursive: true });

fs.writeFileSync(
  path.join(stubsDir, "electron-stub.mjs"),
  `
const state = () => globalThis.__fakeElectron;
export const app = {
  setName() {}, setPath() {}, setAppUserModelId() {},
  getLocale() { return "zh-CN"; },
  getPath() { return state().userDataDir; },
  getVersion() { return "0.0.0-r4-test"; },
  requestSingleInstanceLock() { return true; },
  on() {},
  whenReady() { return Promise.resolve(); },
  isReady() { return true; },
  isPackaged: false,
  quit() {}, exit() {}, relaunch() {},
};
export const ipcMain = {
  handle(channel, handler) { state().handlers.set(channel, handler); },
};
export class BrowserWindow {
  constructor() {
    state().windowCreated = true;
    this.webContents = {
      session: {
        cookies: { set: async () => undefined },
        webRequest: { onBeforeSendHeaders() {} },
      },
      setWindowOpenHandler() {},
      on() {},
      removeListener() {},
      executeJavaScript: async () => undefined,
    };
  }
  once() {}
  on() {}
  removeListener() {}
  loadURL() { return Promise.resolve(); }
  show() {}
  focus() {}
  hide() {}
  isDestroyed() { return false; }
  setMenuBarVisibility() {}
  setAutoHideMenuBar() {}
  setContentSize() {}
  destroy() {}
  isMenuBarVisible() { return false; }
}
export const safeStorage = {
  isEncryptionAvailable() { return true; },
  encryptString(value) { return Buffer.from("fakeenc:" + String(value), "utf8"); },
  decryptString(buffer) {
    const text = Buffer.from(buffer).toString("utf8");
    if (!text.startsWith("fakeenc:")) throw new Error("bad fake cipher");
    return text.slice("fakeenc:".length);
  },
};
export const dialog = {
  showMessageBox() { return Promise.resolve({ response: 1 }); },
  showErrorBox() {},
  showOpenDialog() { return Promise.resolve({ canceled: true, filePaths: [] }); },
};
export const shell = { openExternal() { return Promise.resolve(); }, openPath() { return Promise.resolve(""); } };
export class Tray { setToolTip() {} setContextMenu() {} on() {} }
export const Menu = {
  buildFromTemplate() { return { items: [] }; },
  setApplicationMenu() {},
  getApplicationMenu() { return { items: [] }; },
};
export const nativeImage = { createFromPath() { return {}; } };
export const net = { isOnline() { return true; } };
`,
  "utf8",
);

fs.writeFileSync(
  path.join(stubsDir, "updater-stub.mjs"),
  `
export const autoUpdater = {
  autoDownload: false,
  on() {},
  checkForUpdates: async () => ({}),
  downloadUpdate: async () => undefined,
  quitAndInstall() {},
};
`,
  "utf8",
);

fs.writeFileSync(
  path.join(stubsDir, "server-stub.mjs"),
  `
export async function startLocalServer() {
  const state = globalThis.__fakeElectron;
  state.serverStarted = true;
  return { url: state.serverUrl, token: "fake-local-session", close: async () => undefined };
}
`,
  "utf8",
);

fs.writeFileSync(
  path.join(stubsDir, "sync-stub.mjs"),
  `
export function createSyncWorker() {
  return {
    start() {}, stop() {},
    runNow: async () => null,
    getState: () => ({ enabled: false, running: false, intervalMs: 60000, lastRunAt: null, lastReport: null, lastError: null }),
  };
}
`,
  "utf8",
);

const mainBundle = path.join(tmpDir, "main-bundle.mjs");
await build({
  entryPoints: [path.join(root, "desktop", "main.ts")],
  outfile: mainBundle,
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node22",
  external: ["node:sqlite"],
  define: { "import.meta.url": '""' },
  banner: { js: "const __dirname = " + JSON.stringify(path.join(tmpDir, "desktop-bundle")) + ";" },
  plugins: [{
    name: "r4-desktop-stubs",
    setup(task) {
      task.onResolve({ filter: /^electron$/ }, () => ({ path: path.join(stubsDir, "electron-stub.mjs") }));
      task.onResolve({ filter: /^electron-updater$/ }, () => ({ path: path.join(stubsDir, "updater-stub.mjs") }));
      task.onResolve({ filter: /standalone\/server$/ }, () => ({ path: path.join(stubsDir, "server-stub.mjs") }));
      task.onResolve({ filter: /sync-worker$/ }, () => ({ path: path.join(stubsDir, "sync-stub.mjs") }));
      task.onResolve({ filter: /^@\// }, (args) => {
        const base = path.join(root, "src", "yanfield", args.path.slice(2));
        const candidates = [
          base,
          ...[".tsx", ".ts", ".jsx", ".js", ".mjs"].map((ext) => base + ext),
          ...["tsx", "ts", "jsx", "js"].map((ext) => path.join(base, "index." + ext)),
        ];
        const hit = candidates.find((candidate) => fs.existsSync(candidate) && fs.statSync(candidate).isFile());
        return hit ? { path: hit } : { errors: [{ text: "无法解析 " + args.path }] };
      });
      task.onResolve({ filter: /^next\/server$/ }, () => ({ path: path.join(root, "src", "shims", "next-server.ts") }));
    },
  }],
  logLevel: "silent",
});

let scenarioSeq = 0;
let activeState = null;

function encryptedFixtureToken(token) {
  return desktopCloud.CLOUD_TOKEN_ENC_PREFIX + Buffer.from("fakeenc:" + token, "utf8").toString("base64");
}

function makeFetchResponder(url, mode) {
  if (mode === "cloud-ok") {
    if (url.includes("/api/health")) {
      return new Response(JSON.stringify({ ok: true, schemaVersion: 19 }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.includes("/api/auth/status")) {
      return new Response(JSON.stringify({ authRequired: true, authenticated: true }), { status: 200, headers: { "content-type": "application/json" } });
    }
  }
  if (mode === "mirror-unauthorized") {
    return new Response(JSON.stringify({ error: "mock-unauthorized" }), { status: 401, headers: { "content-type": "application/json" } });
  }
  return new Response(JSON.stringify({ error: "mock-default" }), { status: 500, headers: { "content-type": "application/json" } });
}

async function loadMainScenario(options = {}) {
  scenarioSeq += 1;
  const seq = scenarioSeq;
  const userDataDir = path.join(tmpDir, "scenario-" + seq);
  fs.mkdirSync(userDataDir, { recursive: true });
  if (options.cloud !== undefined) {
    const prefsFile = path.join(userDataDir, "desktop-preferences.json");
    fs.writeFileSync(prefsFile, JSON.stringify({ update: { autoCheckUpdates: false }, cloud: options.cloud }), "utf8");
  }
  const state = {
    seq,
    userDataDir,
    serverUrl: options.serverUrl ?? "http://127.0.0.1:4780",
    handlers: new Map(),
    windowCreated: false,
    serverStarted: false,
    fetchCalls: [],
    fetchMode: options.fetchMode ?? "default",
    fetchResponder: options.fetchResponder,
  };
  globalThis.__fakeElectron = state;
  globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : String(input?.url ?? input);
    state.fetchCalls.push({ url, method: (init && init.method) || "GET", headers: init?.headers ?? {} });
    if (state.fetchResponder) return state.fetchResponder(url, init);
    return makeFetchResponder(url, state.fetchMode);
  };
  activeState = state;
  await import(pathToFileURL(mainBundle).href + "?scenario=" + seq);
  await pollUntil(() => Promise.resolve(state.windowCreated && state.serverStarted), Boolean, 5000, "桌面主进程替身启动（scenario " + seq + "）");
  return state;
}

function trustedEvent(state, overrideUrl) {
  return { senderFrame: { url: overrideUrl ?? state.serverUrl + "/" } };
}

async function callIpc(state, channel, eventUrl, ...args) {
  const handler = state.handlers.get(channel);
  if (!handler) throw new Error("缺少 IPC handler：" + channel);
  return await handler(trustedEvent(state, eventUrl), ...args);
}

async function callSetMode(state, mode) {
  const pushSmoke = !process.argv.includes("--yanfield-smoke");
  if (pushSmoke) process.argv.push("--yanfield-smoke");
  try {
    return await callIpc(state, "yanfield:cloud:set-mode", undefined, mode);
  } finally {
    if (pushSmoke) {
      const index = process.argv.indexOf("--yanfield-smoke");
      if (index >= 0) process.argv.splice(index, 1);
    }
  }
}

function readPrefsFile(state) {
  try {
    return JSON.parse(fs.readFileSync(path.join(state.userDataDir, "desktop-preferences.json"), "utf8"));
  } catch {
    return {};
  }
}

/* ------------------------------ 测试框架 ------------------------------ */

const passed = [];
const failed = [];
async function test(name, fn) {
  try {
    await fn();
    passed.push(name);
    console.log("  ✓ " + name);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    failed.push({ name, message });
    console.error("  ✗ " + name + "：" + message);
  }
}

/* ------------------------------ P1-32 地址规则 ------------------------------ */

const ADDRESS_CASES = [
  ["根路径", "https://hub.example.test", "https://hub.example.test"],
  ["根路径尾斜杠", "https://hub.example.test/", "https://hub.example.test"],
  ["根路径多尾斜杠", "https://hub.example.test///", "https://hub.example.test"],
  ["子路径", "https://hub.example.test/base", "https://hub.example.test/base"],
  ["子路径尾斜杠", "https://hub.example.test/base/", "https://hub.example.test/base"],
  ["yanfield 后缀", "https://hub.example.test/yanfield", "https://hub.example.test"],
  ["yanfield 后缀尾斜杠", "https://hub.example.test/yanfield/", "https://hub.example.test"],
  ["重复 yanfield 后缀", "https://hub.example.test/yanfield/yanfield", "https://hub.example.test"],
  ["重复 yanfield 后缀尾斜杠", "https://hub.example.test/yanfield/yanfield/", "https://hub.example.test"],
  ["子路径加 yanfield", "https://hub.example.test/base/yanfield", "https://hub.example.test/base"],
  ["子路径加重复 yanfield", "https://hub.example.test/base/yanfield/yanfield/", "https://hub.example.test/base"],
  ["非后缀同前缀", "https://hub.example.test/yanfieldish", "https://hub.example.test/yanfieldish"],
  ["中段 yanfield 保留", "https://hub.example.test/base/yanfield/sub", "https://hub.example.test/base/yanfield/sub"],
  ["大写主机与首尾空白", "  https://HUB.EXAMPLE.TEST/  ", "https://hub.example.test"],
];

const REQUEST_ADDRESS_CASES = [
  ["根路径", "https://hub.example.test"],
  ["根路径尾斜杠", "https://hub.example.test/"],
  ["子路径", "https://hub.example.test/base"],
  ["子路径尾斜杠", "https://hub.example.test/base/"],
  ["yanfield 后缀", "https://hub.example.test/yanfield"],
  ["重复 yanfield 后缀", "https://hub.example.test/yanfield/yanfield/"],
  ["子路径加 yanfield 后缀", "https://hub.example.test/base/yanfield/"],
];

async function testAddressNormalizationUnified() {
  for (const [label, input, expected] of ADDRESS_CASES) {
    assert.equal(desktopCloud.normalizeHubUrl(input) === expected, true, "桌面地址规范化不符：" + label);
    assert.equal(mobileHub.normalizeHubUrl(input) === expected, true, "移动地址规范化不符：" + label);
    assert.equal(desktopCloud.normalizeHubUrl(input) === mobileHub.normalizeHubUrl(input), true, "桌面与移动规范化结果不一致：" + label);
  }
  const rejected = [
    "file:///etc/passwd",
    "javascript:alert(1)",
    "https://user:pass@hub.example.test",
    "https://hub.example.test/?token=leak",
    "https://hub.example.test/#frag",
    "not a url",
    "",
    "   ",
    null,
    42,
  ];
  for (const bad of rejected) {
    assert.equal(desktopCloud.normalizeHubUrl(bad) === null, true, "桌面必须拒绝非法地址");
    assert.equal(mobileHub.normalizeHubUrl(bad) === null, true, "移动必须拒绝非法地址");
  }
  assert.equal(desktopCloud.hubOrigin("https://hub.example.test/base/yanfield") === "https://hub.example.test", true, "桌面 origin 必须不受路径影响");
  assert.equal(mobileHub.hubOrigin("https://hub.example.test/base") === "https://hub.example.test", true, "移动 origin 必须不受子路径影响");
}

async function testDesktopAndMobileRequestUrlsAgree() {
  for (const [label, input] of REQUEST_ADDRESS_CASES) {
    const canonical = desktopCloud.normalizeHubUrl(input);
    assert.ok(canonical, "规范化结果必须有效：" + label);
    const expectedHealth = `${canonical}/yanfield/api/health`;
    const expectedAuth = `${canonical}/yanfield/api/auth/status`;

    const desktopUrls = [];
    const desktopResult = await desktopCloud.testCloudConnection({
      hubUrl: input,
      token: FIXTURE_TOKEN_A,
      fetchImpl: async (url) => {
        desktopUrls.push(String(url));
        return makeFetchResponder(String(url), "cloud-ok");
      },
    });
    assert.equal(desktopResult.ok, true, "桌面预检必须成功：" + label);
    assert.deepEqual(desktopUrls, [expectedHealth, expectedAuth], "桌面 health/auth 请求地址不符：" + label);

    const mobileUrls = [];
    const mobileResult = await mobilePreflight.preflightHub(
      { hubUrl: input, token: FIXTURE_TOKEN_A },
      {
        fetch: async (url) => {
          mobileUrls.push(String(url));
          return makeFetchResponder(String(url), "cloud-ok");
        },
      },
    );
    assert.equal(mobileResult.ok, true, "移动预检必须成功：" + label);
    assert.deepEqual(mobileUrls, [expectedHealth, expectedAuth], "移动 health/auth 请求地址不符：" + label);
    assert.deepEqual(desktopUrls, mobileUrls, "桌面与移动 health/auth 请求地址必须一致：" + label);
    assert.equal(desktopUrls.every((url) => !url.includes("/yanfield/yanfield")), true, "不得出现重复 /yanfield 前缀：" + label);
  }
}

async function testMirrorRequestUrlCanonical() {
  const urls = [];
  const mirrorDir = path.join(tmpDir, "mirror-url-case");
  const result = await desktopMirror.pullCloudMirror({
    hubUrl: "https://hub.example.test/base/yanfield/yanfield/",
    token: FIXTURE_TOKEN_A,
    mirrorDir,
    fetchImpl: async (url) => {
      urls.push(String(url));
      return new Response(JSON.stringify({ error: "mock" }), { status: 500, headers: { "content-type": "application/json" } });
    },
  });
  assert.equal(result.ok, false, "模拟 500 时镜像应失败");
  assert.equal(result.status, "http-error", "镜像应进入 http-error 分支");
  assert.deepEqual(urls, ["https://hub.example.test/base/yanfield/api/admin/backup/snapshot"], "镜像请求地址必须统一为规范基地加单前缀");
}

async function testLegacyAmbiguousConfigNoCredentialMigration() {
  const legacyInputs = [
    "https://legacy.example.test/yanfield",
    "https://legacy.example.test/yanfield/yanfield",
    "https://legacy.example.test/base/yanfield/",
  ];
  for (const legacyHub of legacyInputs) {
    const parsed = desktopCloud.parseDesktopCloudSettings({
      mode: "cloud",
      hubUrl: legacyHub,
      autoMirrorOnStartup: true,
      mirrorKeepCount: 14,
      tokenStorage: "plaintext-fallback",
      token: FIXTURE_TOKEN_A,
    });
    assert.equal(parsed.mode, "local", "歧义历史配置不得保持云端模式：" + legacyHub);
    assert.equal(parsed.tokenStorage, "none", "歧义历史配置不得携带旧令牌：" + legacyHub);
    assert.equal("token" in parsed || "encryptedToken" in parsed, false, "歧义历史配置不得保留旧凭据字段：" + legacyHub);
    assert.equal(parsed.hubUrl === desktopCloud.normalizeHubUrl(legacyHub), true, "歧义历史配置只可保留规范化地址展示：" + legacyHub);
  }

  // 偏好文件读取同样不得把歧义历史配置带入可用凭据。
  const prefsFile = path.join(tmpDir, "legacy-preferences.json");
  fs.writeFileSync(prefsFile, JSON.stringify({
    update: { autoCheckUpdates: false },
    cloud: {
      mode: "cloud",
      hubUrl: "https://legacy.example.test/yanfield",
      autoMirrorOnStartup: true,
      mirrorKeepCount: 14,
      tokenStorage: "os-keychain",
      encryptedToken: encryptedFixtureToken(FIXTURE_TOKEN_A),
    },
  }), "utf8");
  const read = desktopPreferences.readDesktopPreferences(prefsFile);
  assert.equal(read.cloud.mode, "local", "偏好文件歧义配置必须回落本机模式");
  assert.equal(read.cloud.tokenStorage, "none", "偏好文件歧义配置不得保留系统凭据");
  assert.equal("encryptedToken" in read.cloud, false, "偏好文件歧义配置不得保留密文字段");

  // 非歧义尾斜杠配置仍可正常读取（不误伤）。
  const safeParsed = desktopCloud.parseDesktopCloudSettings({
    mode: "cloud",
    hubUrl: "https://hub.example.test/base/",
    autoMirrorOnStartup: true,
    mirrorKeepCount: 14,
    tokenStorage: "plaintext-fallback",
    token: FIXTURE_TOKEN_A,
  });
  assert.equal(safeParsed.mode, "cloud", "非歧义配置应保持云端模式");
  assert.equal(safeParsed.hubUrl, "https://hub.example.test/base", "非歧义地址应去尾斜杠");
  const safeCodec = { available: false, encrypt: () => "", decrypt: () => "" };
  assert.equal(desktopCloud.decodeCloudToken(safeParsed, safeCodec) === FIXTURE_TOKEN_A, true, "非歧义配置令牌应保留");

  // 移动端已持久化连接：歧义后缀不得被静默规范化后继续使用旧令牌。
  const makeStorage = (value) => ({
    getItem: () => value,
    setItem: () => {},
    removeItem: () => {},
  });
  for (const legacyHub of legacyInputs) {
    const stored = JSON.stringify({ hubUrl: legacyHub, token: FIXTURE_TOKEN_A });
    assert.equal(mobileHub.readStoredHubConnection(makeStorage(stored)) === null, true, "移动端歧义历史连接必须拒绝并重新配对：" + legacyHub);
  }
  const safeStored = JSON.stringify({ hubUrl: "https://hub.example.test/base/", token: FIXTURE_TOKEN_A });
  const restored = mobileHub.readStoredHubConnection(makeStorage(safeStored));
  assert.ok(restored, "移动端非歧义连接应可读取");
  assert.equal(restored.hubUrl === "https://hub.example.test/base", true, "移动端非歧义连接应规范化尾斜杠");
  assert.equal(restored.token === FIXTURE_TOKEN_A, true, "移动端非歧义连接令牌应保留");
}

/* ------------------------------ P1-29 受控 IPC ------------------------------ */

const SAVED_A = {
  mode: "local",
  hubUrl: HUB_ROOT,
  autoMirrorOnStartup: true,
  mirrorKeepCount: 14,
  tokenStorage: "plaintext-fallback",
  token: FIXTURE_TOKEN_A,
};

async function testIpcSaveConfigCrossHubRequiresExplicitToken() {
  const state = await loadMainScenario({ cloud: SAVED_A });
  const initial = await callIpc(state, "yanfield:cloud:get-state");
  assert.equal(initial.hubUrl === HUB_ROOT, true, "初始状态地址应为 A");
  assert.equal(initial.hasToken === true, true, "初始状态应已保存令牌");

  const crossNoToken = await callIpc(state, "yanfield:cloud:save-config", undefined, { hubUrl: HUB_OTHER });
  assert.equal(crossNoToken.ok, false, "跨中枢保存未提供令牌必须拒绝");
  assert.equal(typeof crossNoToken.error === "string" && crossNoToken.error.includes("令牌"), true, "拒绝应明确提示需新令牌");
  const afterReject = await callIpc(state, "yanfield:cloud:get-state");
  assert.equal(afterReject.hubUrl === HUB_ROOT, true, "拒绝后已保存地址必须保持 A");
  assert.equal(afterReject.hasToken === true, true, "拒绝后旧令牌必须保持");
  const prefsAfterReject = readPrefsFile(state);
  assert.equal(prefsAfterReject.cloud.hubUrl === HUB_ROOT, true, "拒绝后偏好文件地址不得变化");
  assert.equal(prefsAfterReject.cloud.token === FIXTURE_TOKEN_A, true, "拒绝后偏好文件令牌不得变化");

  const crossBlank = await callIpc(state, "yanfield:cloud:save-config", undefined, { hubUrl: HUB_OTHER, token: "   " });
  assert.equal(crossBlank.ok, false, "跨中枢保存空白令牌必须拒绝");
  assert.equal((await callIpc(state, "yanfield:cloud:get-state")).hubUrl === HUB_ROOT, true, "空白令牌拒绝后地址不变");

  const crossExplicit = await callIpc(state, "yanfield:cloud:save-config", undefined, { hubUrl: HUB_OTHER, token: FIXTURE_TOKEN_B });
  assert.equal(crossExplicit.ok, true, "跨中枢显式新令牌保存必须成功");
  assert.equal(crossExplicit.state.hubUrl === HUB_OTHER, true, "跨中枢保存后地址应为 B");
  assert.equal(crossExplicit.state.hasToken === true, true, "跨中枢保存后应有令牌");
  assert.equal(JSON.stringify(crossExplicit).includes(FIXTURE_TOKEN_B), false, "IPC 返回结果不得包含明文令牌");
  const prefsAfterB = readPrefsFile(state);
  assert.equal(prefsAfterB.cloud.hubUrl === HUB_OTHER, true, "偏好文件地址应更新为 B");
  const keychainCodec = {
    available: true,
    encrypt: (value) => Buffer.from("fakeenc:" + value, "utf8").toString("base64"),
    decrypt: (cipher) => Buffer.from(cipher, "base64").toString("utf8").replace(/^fakeenc:/, ""),
  };
  assert.equal(desktopCloud.decodeCloudToken(prefsAfterB.cloud, keychainCodec) === FIXTURE_TOKEN_B, true, "偏好文件令牌应更新为新令牌");
  assert.equal(prefsAfterB.cloud.tokenStorage === "os-keychain", true, "系统凭据可用时应以密文保存新令牌");

  const optionSave = await callIpc(state, "yanfield:cloud:save-config", undefined, { autoMirrorOnStartup: false });
  assert.equal(optionSave.ok, true, "同中枢普通选项保存必须保持兼容");
  assert.equal(optionSave.state.hubUrl === HUB_OTHER, true, "选项保存不得改变已保存地址");
  assert.equal(optionSave.state.hasToken === true, true, "选项保存不得清除令牌");
  assert.equal(optionSave.state.autoMirrorOnStartup === false, true, "选项保存应生效");
  const prefsAfterOption = readPrefsFile(state);
  assert.equal(desktopCloud.decodeCloudToken(prefsAfterOption.cloud, keychainCodec) === FIXTURE_TOKEN_B, true, "选项保存后令牌仍应保留");
  assert.equal(prefsAfterOption.cloud.autoMirrorOnStartup === false, true, "选项保存后偏好应更新");
}

async function testIpcSameHubEquivalentPreservesSystemCredential() {
  const token = FIXTURE_TOKEN_A;
  const state = await loadMainScenario({
    cloud: {
      mode: "local",
      hubUrl: HUB_ROOT,
      autoMirrorOnStartup: true,
      mirrorKeepCount: 14,
      tokenStorage: "os-keychain",
      encryptedToken: encryptedFixtureToken(token),
    },
  });
  const initial = await callIpc(state, "yanfield:cloud:get-state");
  assert.equal(initial.tokenStorage === "os-keychain", true, "系统凭据库令牌应可读取");
  assert.equal(initial.hasToken === true, true, "系统凭据库令牌应可解密");
  const encryptedBefore = readPrefsFile(state).cloud.encryptedToken;

  const equivalent = await callIpc(state, "yanfield:cloud:save-config", undefined, { hubUrl: "https://hub.example.test/yanfield///" });
  assert.equal(equivalent.ok, true, "同中枢 /yanfield 等价地址保存必须成功");
  assert.equal(equivalent.state.hubUrl === HUB_ROOT, true, "同中枢等价地址应归一化为根路径");
  assert.equal(equivalent.state.tokenStorage === "os-keychain", true, "同中枢保存不得降级凭据存储");
  assert.equal(equivalent.state.hasToken === true, true, "同中枢保存不得丢失令牌");
  const prefsAfter = readPrefsFile(state);
  assert.equal(prefsAfter.cloud.encryptedToken === encryptedBefore, true, "同中枢保存不得改写或迁移系统凭据密文");

  const option = await callIpc(state, "yanfield:cloud:save-config", undefined, { mirrorKeepCount: 7 });
  assert.equal(option.ok, true, "同中枢普通选项保存必须兼容");
  assert.equal(option.state.hubUrl === HUB_ROOT, true, "普通选项保存后地址保持规范根路径");
  assert.equal(option.state.mirrorKeepCount === 7, true, "普通选项保存后保留份数生效");
  assert.equal(option.state.tokenStorage === "os-keychain", true, "普通选项保存不得降级系统凭据");

  const pairingResult = await callIpc(state, "yanfield:cloud:get-pairing");
  assert.equal(pairingResult.ok, true, "同中枢有效凭据应可生成配对串");
  const payload = pairing.decodePairing(pairingResult.pairing);
  assert.ok(payload, "配对串必须可由生产 decodePairing 解码");
  assert.equal(payload.url === HUB_ROOT, true, "配对载荷地址应为规范根路径");
  assert.equal(payload.token === token, true, "配对载荷令牌应与归属凭据一致");
}

async function testIpcLegacyAmbiguousConfigRejectedUntilExplicitRescue() {
  const legacyHub = "https://legacy.example.test/yanfield";
  const state = await loadMainScenario({
    cloud: {
      mode: "cloud",
      hubUrl: legacyHub,
      autoMirrorOnStartup: true,
      mirrorKeepCount: 14,
      tokenStorage: "plaintext-fallback",
      token: FIXTURE_TOKEN_A,
    },
  });
  assert.equal(state.fetchCalls.length, 0, "歧义历史配置启动时不得携带旧令牌发起预检");
  const initial = await callIpc(state, "yanfield:cloud:get-state");
  assert.equal(initial.mode === "local", true, "歧义历史配置必须以本机模式启动");
  assert.equal(initial.hasToken === false, true, "歧义历史配置不得暴露可用令牌");
  assert.equal(initial.hubUrl === "https://legacy.example.test", true, "歧义历史配置地址应统一规范化展示");

  const pairingBlocked = await callIpc(state, "yanfield:cloud:get-pairing");
  assert.equal(pairingBlocked.ok, false, "歧义历史配置禁止生成配对串");
  assert.equal(Boolean(pairingBlocked.pairing), false, "拒绝时不得返回配对内容");
  const modeBlocked = await callSetMode(state, "cloud");
  assert.equal(modeBlocked.ok, false, "歧义历史配置禁止切到云端");
  const mirrorBlocked = await callIpc(state, "yanfield:cloud:mirror-now");
  assert.equal(mirrorBlocked.ok, false, "歧义历史配置禁止立即镜像");
  assert.equal(state.fetchCalls.length === 0, true, "被阻断的配对/切云/镜像不得发起网络请求");

  const rescued = await callIpc(state, "yanfield:cloud:save-config", undefined, {
    hubUrl: legacyHub,
    token: FIXTURE_TOKEN_NEW,
  });
  assert.equal(rescued.ok, true, "显式重新提供新令牌后应允许保存");
  assert.equal(rescued.state.hubUrl === "https://legacy.example.test", true, "恢复保存后地址应为规范地址");
  assert.equal(rescued.state.hasToken === true, true, "恢复保存后应有可用令牌");
  assert.equal(state.fetchCalls.length === 0, true, "保存配置本身不得发起网络请求");

  const pairingOk = await callIpc(state, "yanfield:cloud:get-pairing");
  assert.equal(pairingOk.ok, true, "显式恢复后应可生成配对串");
  const decoded = pairing.decodePairing(pairingOk.pairing);
  assert.ok(decoded, "恢复后配对串必须有效");
  assert.equal(decoded.url === "https://legacy.example.test", true, "恢复后配对地址为规范地址");
  assert.equal(decoded.token === FIXTURE_TOKEN_NEW, true, "恢复后配对令牌为新令牌");

  const modeOk = await callSetMode(state, "cloud");
  assert.equal(modeOk.ok, true, "显式恢复后应允许切到云端");

  state.fetchMode = "mirror-unauthorized";
  const mirrorOk = await callIpc(state, "yanfield:cloud:mirror-now");
  assert.equal(mirrorOk.ok, false, "模拟 401 时镜像应失败");
  assert.equal(mirrorOk.status === "unauthorized", true, "镜像请求应到达模拟网络并返回未授权");
  assert.equal(state.fetchCalls.length === 1, true, "有效恢复后镜像应发起一次受控请求");
  assert.equal(state.fetchCalls[0].url === "https://legacy.example.test/yanfield/api/admin/backup/snapshot", true, "镜像请求地址应规范单前缀");
  const authHeader = state.fetchCalls[0].headers && (state.fetchCalls[0].headers.authorization ?? state.fetchCalls[0].headers.Authorization);
  assert.equal(authHeader === `Bearer ${FIXTURE_TOKEN_NEW}`, true, "镜像请求应携带归属令牌");
}

async function testIpcMirrorAndModeRequireOwnedCredential() {
  const state = await loadMainScenario({
    cloud: {
      mode: "local",
      hubUrl: HUB_ROOT,
      autoMirrorOnStartup: true,
      mirrorKeepCount: 14,
      tokenStorage: "none",
    },
  });
  const modeBlocked = await callSetMode(state, "cloud");
  assert.equal(modeBlocked.ok, false, "缺少令牌时不得切到云端");
  const pairingBlocked = await callIpc(state, "yanfield:cloud:get-pairing");
  assert.equal(pairingBlocked.ok, false, "缺少令牌时不得生成配对串");
  assert.equal(Boolean(pairingBlocked.pairing), false, "缺少令牌时不得返回配对内容");
  const mirrorBlocked = await callIpc(state, "yanfield:cloud:mirror-now");
  assert.equal(mirrorBlocked.ok, false, "缺少令牌时不得立即镜像");
  assert.equal(state.fetchCalls.length === 0, true, "无凭据时配对/切云/镜像均不得发起请求");

  // 清除同中枢令牌后同样失去操作资格。
  const cleared = await callIpc(state, "yanfield:cloud:save-config", undefined, { token: "" });
  assert.equal(cleared.ok, true, "同中枢清空令牌保存应成功");
  assert.equal(cleared.state.hasToken === false, true, "清空令牌后状态应为无令牌");
  assert.equal((await callIpc(state, "yanfield:cloud:get-pairing")).ok, false, "清空令牌后不得配对");
  assert.equal((await callSetMode(state, "cloud")).ok, false, "清空令牌后不得切云");
  assert.equal((await callIpc(state, "yanfield:cloud:mirror-now")).ok, false, "清空令牌后不得镜像");
}

async function testIpcTestConnectionSameHubReuseAndUrls() {
  const state = await loadMainScenario({ cloud: SAVED_A, fetchMode: "cloud-ok" });
  const result = await callIpc(state, "yanfield:cloud:test-connection", undefined, { hubUrl: "https://hub.example.test/yanfield/" });
  assert.equal(result.ok, true, "同中枢等价地址测试连接应复用已保存令牌并成功");
  assert.deepEqual(
    state.fetchCalls.map((call) => call.url),
    ["https://hub.example.test/yanfield/api/health", "https://hub.example.test/yanfield/api/auth/status"],
    "IPC 测试连接应使用统一后的单前缀 health/auth 地址",
  );
  const authHeader = state.fetchCalls[0].headers && (state.fetchCalls[0].headers.authorization ?? state.fetchCalls[0].headers.Authorization);
  assert.equal(authHeader === `Bearer ${FIXTURE_TOKEN_A}`, true, "同中枢重试应携带归属令牌");

  state.fetchCalls.length = 0;
  const cross = await callIpc(state, "yanfield:cloud:test-connection", undefined, { hubUrl: HUB_OTHER });
  assert.equal(cross.ok, false, "跨中枢测试连接不提供显式令牌必须拒绝");
  assert.equal(cross.status === "missing-token", true, "跨中枢省略令牌应返回 missing-token");
  assert.equal(state.fetchCalls.length === 0, true, "跨中枢省略令牌不得发起预检请求");
}

async function testIpcSenderChecksPreserved() {
  const state = await loadMainScenario({ cloud: SAVED_A });
  const untrustedUrl = "https://evil.example/";
  const stateUntrusted = await callIpc(state, "yanfield:cloud:get-state", untrustedUrl);
  assert.equal(stateUntrusted === null, true, "非信任来源 get-state 必须返回 null");
  const saveUntrusted = await callIpc(state, "yanfield:cloud:save-config", untrustedUrl, { autoMirrorOnStartup: false });
  assert.equal(saveUntrusted.ok, false, "非信任来源 save-config 必须拒绝");
  assert.equal(saveUntrusted.error === "untrusted sender", true, "非信任来源错误应保持 untrusted sender");
  const pairUntrusted = await callIpc(state, "yanfield:cloud:get-pairing", untrustedUrl);
  assert.equal(pairUntrusted.ok, false, "非信任来源 get-pairing 必须拒绝");
  assert.equal(Boolean(pairUntrusted.pairing), false, "非信任来源不得返回配对内容");

  // 可信但远程明文 HTTP 页面（非回环）：保留 insecureRemote 拦截。
  const insecure = await loadMainScenario({ cloud: SAVED_A, serverUrl: "http://10.0.0.5:4780" });
  const saveInsecure = await callIpc(insecure, "yanfield:cloud:save-config", "http://10.0.0.5:4780/", { autoMirrorOnStartup: false });
  assert.equal(saveInsecure.ok, false, "远程明文 HTTP 页面保存配置必须拒绝");
  assert.equal(saveInsecure.error.includes("远程明文"), true, "远程明文拒绝应保留既有提示");
  const pairInsecure = await callIpc(insecure, "yanfield:cloud:get-pairing", "http://10.0.0.5:4780/");
  assert.equal(pairInsecure.ok, false, "非回环来源 get-pairing 必须拒绝");
  assert.equal(Boolean(pairInsecure.pairing), false, "非回环来源不得返回配对内容");

  // 回环来源配对仍正常（使用默认 127.0.0.1 场景验证）。
  const loopbackPair = await callIpc(state, "yanfield:cloud:get-pairing", "http://127.0.0.1:4780/");
  assert.equal(loopbackPair.ok, true, "回环来源应允许读取配对串");
}

async function testIpcCrossHubWithoutSavedTokenStillRequiresExplicitToken() {
  // 已保存有效地址 A 但没有已保存令牌：IPC 仍要求跨中枢保存显式提供新令牌（前端按钮/提示与此一致）。
  const state = await loadMainScenario({
    cloud: {
      mode: "local",
      hubUrl: HUB_ROOT,
      autoMirrorOnStartup: true,
      mirrorKeepCount: 14,
      tokenStorage: "none",
    },
  });
  const initial = await callIpc(state, "yanfield:cloud:get-state");
  assert.equal(initial.hubUrl === HUB_ROOT, true, "初始状态应保留已保存地址 A");
  assert.equal(initial.hasToken === false, true, "初始状态应无已保存令牌");
  assert.equal(initial.tokenStorage === "none", true, "初始状态应无凭据存储");

  const crossNoToken = await callIpc(state, "yanfield:cloud:save-config", undefined, { hubUrl: HUB_OTHER });
  assert.equal(crossNoToken.ok, false, "已保存地址无令牌时跨中枢未提供令牌仍必须拒绝");
  assert.equal(typeof crossNoToken.error === "string" && crossNoToken.error.includes("令牌"), true, "拒绝应明确提示需新令牌");
  const prefsAfterReject = readPrefsFile(state);
  assert.equal(prefsAfterReject.cloud.hubUrl === HUB_ROOT, true, "拒绝后已保存地址必须保持 A");

  const sameHubSave = await callIpc(state, "yanfield:cloud:save-config", undefined, { hubUrl: HUB_ROOT });
  assert.equal(sameHubSave.ok, true, "同中枢地址保存应保持兼容");
  assert.equal(sameHubSave.state.hubUrl === HUB_ROOT, true, "同中枢保存后地址不变");

  const crossExplicit = await callIpc(state, "yanfield:cloud:save-config", undefined, { hubUrl: HUB_OTHER, token: FIXTURE_TOKEN_NEW });
  assert.equal(crossExplicit.ok, true, "显式提供新令牌后跨中枢保存必须成功");
  assert.equal(crossExplicit.state.hubUrl === HUB_OTHER, true, "跨中枢保存后地址应为 B");
  assert.equal(crossExplicit.state.hasToken === true, true, "跨中枢保存后应保存新令牌");
  assert.equal(JSON.stringify(crossExplicit).includes(FIXTURE_TOKEN_NEW), false, "IPC 返回结果不得包含明文令牌");

  // 无已保存地址且无凭据（首次配置）可直接保存新地址，不凭空要求令牌。
  const fresh = await loadMainScenario({
    cloud: { mode: "local", hubUrl: "", autoMirrorOnStartup: true, mirrorKeepCount: 14, tokenStorage: "none" },
  });
  const freshSave = await callIpc(fresh, "yanfield:cloud:save-config", undefined, { hubUrl: HUB_OTHER });
  assert.equal(freshSave.ok, true, "首次配置无已保存地址与凭据时允许先保存地址");
  assert.equal(freshSave.state.hubUrl === HUB_OTHER, true, "首次配置保存后地址应为 B");
  assert.equal(freshSave.state.hasToken === false, true, "首次配置未提供令牌时不应产生令牌");
}

/* ------------------------------ 4b-4-Final-R2 D1：mirror-now 来源校验 ------------------------------ */

async function testIpcMirrorNowRejectsInsecureRemoteSender() {
  // 可信但远程明文 HTTP（非回环）页面：与 save-config/test-connection/set-mode 一致，镜像必须拒绝且零副作用。
  const insecure = await loadMainScenario({ cloud: SAVED_A, serverUrl: "http://10.0.0.5:4780", fetchMode: "mirror-unauthorized" });
  const senderUrl = "http://10.0.0.5:4780/";
  const result = await callIpc(insecure, "yanfield:cloud:mirror-now", senderUrl);
  assert.equal(result.ok, false, "远程明文 HTTP 页面立即镜像必须拒绝");
  assert.equal(result.status, "unexpected", "远程明文拒绝应返回 unexpected 状态");
  assert.equal(typeof result.error === "string" && result.error.includes("远程明文"), true, "远程明文镜像拒绝应保留既有提示");
  assert.equal(insecure.fetchCalls.length, 0, "远程明文镜像拒绝时不得发起任何网络请求");
  const mirrorDir = desktopMirror.mirrorDirectory(insecure.userDataDir);
  assert.equal(desktopMirror.listMirrorFiles(mirrorDir).length, 0, "远程明文镜像拒绝时不得写入镜像文件");
  const dirEntries = fs.existsSync(mirrorDir) ? fs.readdirSync(mirrorDir) : [];
  assert.equal(dirEntries.length, 0, "远程明文镜像拒绝时镜像目录不得留下任何临时文件");
  assert.equal(JSON.stringify(result).includes(FIXTURE_TOKEN_A), false, "远程明文镜像拒绝响应不得泄露凭据");
  assert.equal("state" in result, false, "远程明文镜像拒绝响应不得附带状态快照");
}

async function testIpcMirrorNowTrustedSourcesStillWork() {
  // 本机回环来源：镜像照常到达受控网络（模拟 401 证明未被来源校验误拦）。
  const loopback = await loadMainScenario({ cloud: SAVED_A, fetchMode: "mirror-unauthorized" });
  const lb = await callIpc(loopback, "yanfield:cloud:mirror-now");
  assert.equal(lb.ok, false, "模拟 401 时回环镜像应失败");
  assert.equal(lb.status, "unauthorized", "回环来源镜像应到达受控网络并返回未授权");
  assert.equal(loopback.fetchCalls.length, 1, "回环来源镜像应发起一次受控请求");

  // 非可信来源继续拒绝（含远程明文外站），且不放宽既有来源限制。
  const evil = await callIpc(loopback, "yanfield:cloud:mirror-now", "https://evil.example/");
  assert.equal(evil.ok, false, "非可信 HTTPS 来源镜像必须拒绝");
  assert.equal(evil.error, "untrusted sender", "非可信来源错误应保持 untrusted sender");
  const evilHttp = await callIpc(loopback, "yanfield:cloud:mirror-now", "http://evil.example/");
  assert.equal(evilHttp.ok, false, "非可信远程明文来源镜像必须拒绝");
  assert.equal(evilHttp.error, "untrusted sender", "非可信明文来源错误应保持 untrusted sender");
  assert.equal(loopback.fetchCalls.length, 1, "非可信来源拒绝后不得新增网络请求");

  // 云端模式下可信 HTTPS 中枢页面：镜像保持正常。
  const cloudState = await loadMainScenario({
    cloud: { ...SAVED_A, mode: "cloud", autoMirrorOnStartup: false },
    fetchMode: "cloud-ok",
  });
  cloudState.fetchCalls.length = 0;
  cloudState.fetchMode = "mirror-unauthorized";
  const https = await callIpc(cloudState, "yanfield:cloud:mirror-now", HUB_ROOT + "/");
  assert.equal(https.status, "unauthorized", "可信 HTTPS 中枢页面镜像应到达受控网络");
  assert.equal(cloudState.fetchCalls.length, 1, "可信 HTTPS 来源镜像应发起一次受控请求");

  // 回环地址但非本机服务源：仍按非可信拒绝，不得因回环而放宽。
  const insecure = await loadMainScenario({ cloud: SAVED_A, serverUrl: "http://10.0.0.5:4780" });
  const mismatch = await callIpc(insecure, "yanfield:cloud:mirror-now", "http://127.0.0.1:4780/");
  assert.equal(mismatch.ok, false, "非本机服务源的回环地址镜像必须拒绝");
  assert.equal(mismatch.error, "untrusted sender", "非本机服务源回环地址应保持 untrusted sender");
  assert.equal(insecure.fetchCalls.length, 0, "非本机服务源拒绝后不得发起网络请求");
}

/* ------------------------------ 4b-4-Final-R2 D2：歧义历史配置运行期标记 ------------------------------ */

const AMBIGUOUS_HINT = "历史配置存在歧义";

async function testLegacyAmbiguityRuntimeFlag() {
  const legacyRaw = {
    mode: "cloud",
    hubUrl: "https://legacy.example.test/yanfield",
    autoMirrorOnStartup: true,
    mirrorKeepCount: 14,
    tokenStorage: "plaintext-fallback",
    token: FIXTURE_TOKEN_A,
  };
  const parsed = desktopCloud.parseDesktopCloudSettings(legacyRaw);
  assert.equal(parsed.legacyHubUrlAmbiguous, true, "歧义历史配置解析必须保留运行期歧义标记");
  assert.equal(parsed.mode, "local", "歧义历史配置仍须强制回落本机模式");
  assert.equal(parsed.tokenStorage, "none", "歧义历史配置仍须丢弃旧令牌");
  assert.equal("token" in parsed || "encryptedToken" in parsed, false, "歧义历史配置不得保留旧凭据字段");

  // 运行期标记不得落盘，也不得携带敏感信息。
  const serialized = desktopCloud.serializeDesktopCloudSettings(parsed);
  assert.equal("legacyHubUrlAmbiguous" in serialized, false, "运行期歧义标记不得序列化落盘");
  assert.equal("token" in serialized || "encryptedToken" in serialized, false, "序列化不得恢复旧凭据");

  // 普通无令牌 / 正常云端 / 中段 yanfield 配置均不得误报歧义。
  const plain = desktopCloud.parseDesktopCloudSettings({ mode: "local", hubUrl: HUB_ROOT, autoMirrorOnStartup: true, mirrorKeepCount: 14, tokenStorage: "none" });
  assert.equal(Boolean(plain.legacyHubUrlAmbiguous), false, "普通无令牌配置不得误报历史歧义");
  const normal = desktopCloud.parseDesktopCloudSettings({ mode: "cloud", hubUrl: HUB_ROOT, autoMirrorOnStartup: true, mirrorKeepCount: 14, tokenStorage: "plaintext-fallback", token: FIXTURE_TOKEN_A });
  assert.equal(Boolean(normal.legacyHubUrlAmbiguous), false, "正常云端配置不得误报历史歧义");
  assert.equal(normal.mode, "cloud", "正常云端配置应保持云端模式");
  const mid = desktopCloud.parseDesktopCloudSettings({ mode: "cloud", hubUrl: "https://hub.example.test/base/yanfield/sub", autoMirrorOnStartup: true, mirrorKeepCount: 14, tokenStorage: "none" });
  assert.equal(Boolean(mid.legacyHubUrlAmbiguous), false, "中段 /yanfield 非歧义后缀不得误报");

  // 偏好文件往返：标记不写入文件，重新读取后不再视为歧义。
  const prefsFile = path.join(tmpDir, "ambiguity-roundtrip.json");
  desktopPreferences.writeDesktopPreferences(prefsFile, { update: { autoCheckUpdates: false }, cloud: parsed });
  const rawFile = JSON.parse(fs.readFileSync(prefsFile, "utf8"));
  assert.equal("legacyHubUrlAmbiguous" in rawFile.cloud, false, "偏好文件不得持久化运行期歧义标记");
  const reread = desktopPreferences.readDesktopPreferences(prefsFile);
  assert.equal(Boolean(reread.cloud.legacyHubUrlAmbiguous), false, "规范化落盘后重新读取不得再标记歧义");
}

async function testIpcLegacyAmbiguityClearPromptAndRescue() {
  const state = await loadMainScenario({
    cloud: {
      mode: "cloud",
      hubUrl: "https://legacy.example.test/yanfield",
      autoMirrorOnStartup: true,
      mirrorKeepCount: 14,
      tokenStorage: "plaintext-fallback",
      token: FIXTURE_TOKEN_A,
    },
  });
  const initial = await callIpc(state, "yanfield:cloud:get-state");
  assert.equal(initial.legacyHubUrlAmbiguous, true, "状态快照必须暴露歧义标记供设置页提示");
  assert.equal(initial.mode, "local", "歧义历史配置必须以本机模式启动");
  assert.equal(initial.hasToken, false, "歧义历史配置不得暴露可用令牌");

  const modeBlocked = await callSetMode(state, "cloud");
  assert.equal(modeBlocked.ok, false, "歧义历史配置禁止切云");
  assert.equal(typeof modeBlocked.error === "string" && modeBlocked.error.includes(AMBIGUOUS_HINT), true, "切云拒绝必须明确提示历史歧义而非通用缺令牌");
  const mirrorBlocked = await callIpc(state, "yanfield:cloud:mirror-now");
  assert.equal(mirrorBlocked.ok, false, "歧义历史配置禁止立即镜像");
  assert.equal(String(mirrorBlocked.reason ?? mirrorBlocked.error ?? "").includes(AMBIGUOUS_HINT), true, "镜像拒绝必须明确提示历史歧义");
  const pairBlocked = await callIpc(state, "yanfield:cloud:get-pairing");
  assert.equal(pairBlocked.ok, false, "歧义历史配置禁止配对");
  assert.equal(typeof pairBlocked.error === "string" && pairBlocked.error.includes(AMBIGUOUS_HINT), true, "配对拒绝必须明确提示历史歧义");
  const testBlocked = await callIpc(state, "yanfield:cloud:test-connection", undefined, { hubUrl: "https://legacy.example.test/yanfield" });
  assert.equal(testBlocked.ok, false, "歧义历史配置同中枢省略令牌测试连接必须拒绝");
  assert.equal(typeof testBlocked.message === "string" && testBlocked.message.includes(AMBIGUOUS_HINT), true, "测试连接拒绝必须明确提示历史歧义");
  assert.equal(state.fetchCalls.length, 0, "歧义阻断期间不得发起任何网络请求");

  // 显式重新保存地址与新令牌后：解除提示、恢复正常。
  const rescued = await callIpc(state, "yanfield:cloud:save-config", undefined, {
    hubUrl: "https://legacy.example.test/yanfield",
    token: FIXTURE_TOKEN_NEW,
  });
  assert.equal(rescued.ok, true, "显式重新配置必须成功");
  assert.equal(Boolean(rescued.state.legacyHubUrlAmbiguous), false, "显式重新配置后必须解除歧义提示");
  assert.equal(rescued.state.hasToken, true, "重新配置后应有可用令牌");
  const prefsAfter = readPrefsFile(state);
  assert.equal("legacyHubUrlAmbiguous" in prefsAfter.cloud, false, "重新配置后偏好文件不得含歧义标记");
  assert.equal(prefsAfter.cloud.tokenStorage, "os-keychain", "重新配置后新令牌应以系统凭据保存");
  assert.equal(JSON.stringify(prefsAfter).includes(FIXTURE_TOKEN_A), false, "重新配置后不得残留旧令牌");

  const modeOk = await callSetMode(state, "cloud");
  assert.equal(modeOk.ok, true, "解除歧义后应允许切云");
  state.fetchMode = "mirror-unauthorized";
  const mirrorOk = await callIpc(state, "yanfield:cloud:mirror-now");
  assert.equal(mirrorOk.status, "unauthorized", "解除歧义后镜像应到达受控网络");
  assert.equal(state.fetchCalls.length, 1, "解除歧义后镜像应发起一次受控请求");
}

async function testIpcPlainMissingTokenNotFlaggedLegacy() {
  const state = await loadMainScenario({
    cloud: { mode: "local", hubUrl: HUB_ROOT, autoMirrorOnStartup: true, mirrorKeepCount: 14, tokenStorage: "none" },
  });
  const initial = await callIpc(state, "yanfield:cloud:get-state");
  assert.equal(Boolean(initial.legacyHubUrlAmbiguous), false, "普通缺令牌配置不得标记历史歧义");
  const modeBlocked = await callSetMode(state, "cloud");
  assert.equal(modeBlocked.ok, false, "普通缺令牌仍不得切云");
  assert.equal(typeof modeBlocked.error === "string" && modeBlocked.error.includes("歧义"), false, "普通缺令牌应提示填写令牌而非历史歧义");
  assert.equal(modeBlocked.error.includes("访问令牌"), true, "普通缺令牌应保留填写令牌提示");
}

/* ------------------------------ 4b-4-Final-R3 P2-18 / P1-34 ------------------------------ */

const LEGACY_CLOUD_R3 = {
  mode: "cloud",
  hubUrl: "https://legacy.example.test/yanfield",
  autoMirrorOnStartup: true,
  mirrorKeepCount: 14,
  tokenStorage: "plaintext-fallback",
  token: FIXTURE_TOKEN_A,
};

// 受控替身：仅对偏好临时文件注入失败，其余 fs 调用原样放行；返回恢复函数。
function patchPreferencesFs(method, failMessage) {
  const real = fs[method];
  fs[method] = function (file, ...rest) {
    const name = String(file);
    if (name.includes("desktop-preferences") && name.endsWith(".tmp")) throw new Error(failMessage);
    return real.call(this, file, ...rest);
  };
  return () => { fs[method] = real; };
}

async function testIpcAmbiguityRecoveryRequiresAddressAndToken() {
  const state = await loadMainScenario({ cloud: LEGACY_CLOUD_R3 });
  // 仅保存相同地址（无令牌）：兼容成功，但不得解除歧义提示。
  const addressOnly = await callIpc(state, "yanfield:cloud:save-config", undefined, { hubUrl: "https://legacy.example.test/yanfield" });
  assert.equal(addressOnly.ok, true, "歧义配置仅保存相同地址应成功（兼容）");
  assert.equal(addressOnly.state.legacyHubUrlAmbiguous, true, "仅保存地址不得解除歧义提示");
  assert.equal(addressOnly.state.hasToken, false, "仅保存地址不得产生令牌");
  // 空白令牌：不得解除歧义提示。
  const blankToken = await callIpc(state, "yanfield:cloud:save-config", undefined, { hubUrl: "https://legacy.example.test", token: "   " });
  assert.equal(blankToken.ok, true, "空白令牌保存应成功");
  assert.equal(blankToken.state.legacyHubUrlAmbiguous, true, "空白令牌不得解除歧义提示");
  assert.equal(blankToken.state.hasToken, false, "空白令牌不得产生可用令牌");
  // 修改普通镜像选项：不得解除运行期歧义提示。
  const option = await callIpc(state, "yanfield:cloud:save-config", undefined, { mirrorKeepCount: 7 });
  assert.equal(option.ok, true, "修改镜像普通选项应成功");
  assert.equal(option.state.legacyHubUrlAmbiguous, true, "修改镜像普通选项不得解除歧义提示");
  assert.equal(option.state.mirrorKeepCount, 7, "镜像选项应生效");
  // 显式合法地址 + 非空新令牌：成功恢复并解除提示。
  const rescued = await callIpc(state, "yanfield:cloud:save-config", undefined, { hubUrl: "https://legacy.example.test/yanfield", token: FIXTURE_TOKEN_NEW });
  assert.equal(rescued.ok, true, "显式地址与新令牌恢复必须成功");
  assert.equal(Boolean(rescued.state.legacyHubUrlAmbiguous), false, "显式地址+新令牌必须解除歧义提示");
  assert.equal(rescued.state.hasToken, true, "恢复后应有可用令牌");
  assert.equal(readPrefsFile(state).cloud.tokenStorage, "os-keychain", "恢复后新令牌以系统凭据保存");
}

async function testIpcNormalConfigSaveCompatibilityR3() {
  // 首次配置：无已保存地址与凭据，可先保存地址（无令牌），无歧义标记。
  const fresh = await loadMainScenario({ cloud: { mode: "local", hubUrl: "", autoMirrorOnStartup: true, mirrorKeepCount: 14, tokenStorage: "none" } });
  const first = await callIpc(fresh, "yanfield:cloud:save-config", undefined, { hubUrl: HUB_OTHER });
  assert.equal(first.ok, true, "首次配置可先保存地址");
  assert.equal(Boolean(first.state.legacyHubUrlAmbiguous), false, "首次配置无歧义标记");
  assert.equal(first.state.hubUrl, HUB_OTHER, "首次配置保存地址生效");
  // 普通同中枢保存（无令牌）：保留已存令牌，无歧义标记。
  const same = await loadMainScenario({ cloud: SAVED_A });
  const sameHub = await callIpc(same, "yanfield:cloud:save-config", undefined, { hubUrl: HUB_ROOT });
  assert.equal(sameHub.ok, true, "普通同中枢保存保持兼容");
  assert.equal(sameHub.state.hasToken, true, "同中枢保存保留已存令牌");
  assert.equal(Boolean(sameHub.state.legacyHubUrlAmbiguous), false, "普通同中枢保存无歧义标记");
}

async function testIpcSaveDiskFailureKeepsCacheAndDisk() {
  const state = await loadMainScenario({ cloud: SAVED_A });
  const original = await callIpc(state, "yanfield:cloud:get-state");
  const restore = patchPreferencesFs("writeFileSync", "mock-disk-write-failure");
  let rejected = false;
  try {
    await callIpc(state, "yanfield:cloud:save-config", undefined, { hubUrl: HUB_OTHER, token: FIXTURE_TOKEN_B });
  } catch { rejected = true; }
  restore();
  assert.equal(rejected, true, "磁盘写入失败时保存必须失败");
  const after = await callIpc(state, "yanfield:cloud:get-state");
  assert.equal(after.hubUrl, original.hubUrl, "写入失败后内存缓存地址必须保持原值");
  assert.equal(after.hasToken, original.hasToken, "写入失败后内存令牌状态必须保持原值");
  const disk = readPrefsFile(state);
  assert.equal(disk.cloud.hubUrl, HUB_ROOT, "写入失败后磁盘地址必须保持原值");
  assert.equal(disk.cloud.token, FIXTURE_TOKEN_A, "写入失败后磁盘令牌必须保持原值");
  // 失败后重新保存成功。
  const retry = await callIpc(state, "yanfield:cloud:save-config", undefined, { hubUrl: HUB_OTHER, token: FIXTURE_TOKEN_B });
  assert.equal(retry.ok, true, "磁盘写入失败后重新保存必须成功");
  assert.equal(retry.state.hubUrl, HUB_OTHER, "重新保存后地址更新");
  assert.equal(readPrefsFile(state).cloud.hubUrl, HUB_OTHER, "重新保存后磁盘地址更新");
}

async function testIpcSaveRenameFailureKeepsCacheAndDisk() {
  const state = await loadMainScenario({ cloud: SAVED_A });
  const original = await callIpc(state, "yanfield:cloud:get-state");
  const restore = patchPreferencesFs("renameSync", "mock-rename-failure");
  let rejected = false;
  try {
    await callIpc(state, "yanfield:cloud:save-config", undefined, { hubUrl: HUB_OTHER, token: FIXTURE_TOKEN_B });
  } catch { rejected = true; }
  restore();
  assert.equal(rejected, true, "临时文件重命名失败时保存必须失败");
  const after = await callIpc(state, "yanfield:cloud:get-state");
  assert.equal(after.hubUrl, original.hubUrl, "重命名失败后内存缓存必须保持原值");
  assert.equal(after.hasToken, original.hasToken, "重命名失败后内存令牌状态必须保持原值");
  const disk = readPrefsFile(state);
  assert.equal(disk.cloud.hubUrl, HUB_ROOT, "重命名失败后磁盘原文件必须保持");
  assert.equal(disk.cloud.token, FIXTURE_TOKEN_A, "重命名失败后磁盘原令牌必须保持");
  const leftovers = fs.readdirSync(state.userDataDir).filter((name) => name.includes("desktop-preferences") && name.endsWith(".tmp"));
  assert.equal(leftovers.length, 0, "重命名失败后临时文件必须清理");
  const retry = await callIpc(state, "yanfield:cloud:save-config", undefined, { hubUrl: HUB_OTHER, token: FIXTURE_TOKEN_B });
  assert.equal(retry.ok, true, "重命名失败后重新保存必须成功");
  assert.equal(retry.state.hubUrl, HUB_OTHER, "重命名失败后重新保存地址更新");
}

async function testIpcSaveFailurePreservesAmbiguity() {
  const state = await loadMainScenario({ cloud: LEGACY_CLOUD_R3 });
  const original = await callIpc(state, "yanfield:cloud:get-state");
  assert.equal(original.legacyHubUrlAmbiguous, true, "歧义配置初始标记应为真");
  const restore = patchPreferencesFs("writeFileSync", "mock-disk-write-failure");
  let rejected = false;
  try {
    await callIpc(state, "yanfield:cloud:save-config", undefined, { hubUrl: "https://legacy.example.test", token: FIXTURE_TOKEN_NEW });
  } catch { rejected = true; }
  restore();
  assert.equal(rejected, true, "歧义恢复遇磁盘写入失败必须失败");
  const after = await callIpc(state, "yanfield:cloud:get-state");
  assert.equal(after.legacyHubUrlAmbiguous, true, "写入失败后原歧义状态必须保留");
  assert.equal(after.hasToken, false, "写入失败后不得产生新令牌");
  assert.equal(after.hubUrl, original.hubUrl, "写入失败后地址保持原值");
  // 失败后显式恢复成功并解除。
  const retry = await callIpc(state, "yanfield:cloud:save-config", undefined, { hubUrl: "https://legacy.example.test", token: FIXTURE_TOKEN_NEW });
  assert.equal(retry.ok, true, "失败后重新恢复必须成功");
  assert.equal(Boolean(retry.state.legacyHubUrlAmbiguous), false, "重新恢复成功后解除歧义提示");
}

async function testIpcAmbiguousTokenOnlySaveRejected() {
  const state = await loadMainScenario({ cloud: LEGACY_CLOUD_R3 });
  const original = await callIpc(state, "yanfield:cloud:get-state");
  assert.equal(original.legacyHubUrlAmbiguous, true, "歧义配置初始标记为真");
  assert.equal(original.hasToken, false, "歧义配置初始无可用令牌");
  const prefsPath = path.join(state.userDataDir, "desktop-preferences.json");
  const diskBefore = fs.readFileSync(prefsPath, "utf8");
  // 仅提交非空令牌（未显式提交 hubUrl）：整单拒绝，缓存与磁盘不变。
  const tokenOnly = await callIpc(state, "yanfield:cloud:save-config", undefined, { token: FIXTURE_TOKEN_NEW });
  assert.equal(tokenOnly.ok, false, "歧义配置仅提交非空令牌必须拒绝");
  assert.equal(typeof tokenOnly.error === "string" && tokenOnly.error.includes("历史配置存在歧义"), true, "拒绝应明确提示历史歧义");
  assert.equal(fs.readFileSync(prefsPath, "utf8"), diskBefore, "拒绝后磁盘偏好文件必须逐字节不变");
  const after = await callIpc(state, "yanfield:cloud:get-state");
  assert.equal(after.hasToken, false, "拒绝后内存不得产生可用令牌");
  assert.equal(after.legacyHubUrlAmbiguous, true, "拒绝后运行期歧义标记必须保留");
  assert.equal(after.hubUrl, original.hubUrl, "拒绝后地址保持原值");
  // 重新读取偏好文件：歧义配置仍无可用令牌（标记不落盘设计不变）。
  const reread = desktopPreferences.readDesktopPreferences(prefsPath);
  const codec = {
    available: true,
    encrypt: (value) => Buffer.from("fakeenc:" + value, "utf8").toString("base64"),
    decrypt: (cipher) => Buffer.from(cipher, "base64").toString("utf8").replace(/^fakeenc:/, ""),
  };
  assert.equal(reread.cloud.tokenStorage, "none", "重新读取歧义配置不得保留令牌存储");
  assert.equal(desktopCloud.decodeCloudToken(reread.cloud, codec), "", "重新读取后无可用令牌");
  // 歧义配置普通镜像选项（无令牌）：仍兼容且保留标记。
  const option = await callIpc(state, "yanfield:cloud:save-config", undefined, { mirrorKeepCount: 9 });
  assert.equal(option.ok, true, "歧义配置普通镜像选项应兼容");
  assert.equal(option.state.legacyHubUrlAmbiguous, true, "普通镜像选项不得解除歧义标记");
  assert.equal(option.state.mirrorKeepCount, 9, "镜像选项应生效");
  // 显式地址 + 新令牌：正常恢复。
  const rescued = await callIpc(state, "yanfield:cloud:save-config", undefined, { hubUrl: "https://legacy.example.test/yanfield", token: FIXTURE_TOKEN_NEW });
  assert.equal(rescued.ok, true, "显式地址与新令牌组合必须恢复成功");
  assert.equal(Boolean(rescued.state.legacyHubUrlAmbiguous), false, "恢复后解除歧义标记");
  assert.equal(rescued.state.hasToken, true, "恢复后有可用令牌");
  // 非歧义配置仅提交令牌：原有行为不退化。
  const normal = await loadMainScenario({ cloud: SAVED_A });
  const normalTokenOnly = await callIpc(normal, "yanfield:cloud:save-config", undefined, { token: FIXTURE_TOKEN_B });
  assert.equal(normalTokenOnly.ok, true, "非歧义配置仅提交令牌应保持兼容");
  assert.equal(normalTokenOnly.state.hasToken, true, "非歧义配置令牌保存生效");
  assert.equal(normalTokenOnly.state.hubUrl, HUB_ROOT, "非歧义配置地址不变");
}

/* ------------------------------ 主流程 ------------------------------ */

const tests = [
  ["P1-32 地址规范化统一（桌面/移动）", testAddressNormalizationUnified],
  ["P1-32 health/auth 真实请求地址一致", testDesktopAndMobileRequestUrlsAgree],
  ["P1-32 镜像请求地址规范单前缀", testMirrorRequestUrlCanonical],
  ["P1-32 歧义历史配置不静默迁移凭据", testLegacyAmbiguousConfigNoCredentialMigration],
  ["P1-29 IPC 跨中枢保存需显式新令牌", testIpcSaveConfigCrossHubRequiresExplicitToken],
  ["P1-29 IPC 同中枢等价地址保留系统凭据", testIpcSameHubEquivalentPreservesSystemCredential],
  ["P1-29 IPC 歧义配置阻断与显式恢复", testIpcLegacyAmbiguousConfigRejectedUntilExplicitRescue],
  ["P1-29 IPC 配对/切云/镜像凭据归属校验", testIpcMirrorAndModeRequireOwnedCredential],
  ["P1-29 IPC 测试连接同中枢复用与地址", testIpcTestConnectionSameHubReuseAndUrls],
  ["P1-29 IPC 既有来源校验保留", testIpcSenderChecksPreserved],
  ["P1-29 IPC 已保存地址无令牌跨中枢仍须新令牌", testIpcCrossHubWithoutSavedTokenStillRequiresExplicitToken],
  ["R2-D1 远程明文 HTTP 镜像拒绝且零副作用", testIpcMirrorNowRejectsInsecureRemoteSender],
  ["R2-D1 可信 HTTPS/回环镜像正常且非可信继续拒绝", testIpcMirrorNowTrustedSourcesStillWork],
  ["R2-D2 歧义运行期标记不落盘且不误报", testLegacyAmbiguityRuntimeFlag],
  ["R2-D2 IPC 歧义明确提示与显式恢复解除", testIpcLegacyAmbiguityClearPromptAndRescue],
  ["R2-D2 普通缺令牌配置不误报历史歧义", testIpcPlainMissingTokenNotFlaggedLegacy],
  ["R3-P2-18 歧义恢复须地址+非空新令牌", testIpcAmbiguityRecoveryRequiresAddressAndToken],
  ["R3-P2-18 首次配置与同中枢保存兼容", testIpcNormalConfigSaveCompatibilityR3],
  ["R3-P1-34 磁盘写入失败保留内存与磁盘", testIpcSaveDiskFailureKeepsCacheAndDisk],
  ["R3-P1-34 重命名失败保留原值并清理", testIpcSaveRenameFailureKeepsCacheAndDisk],
  ["R3-P1-34 写入失败保留原歧义状态", testIpcSaveFailurePreservesAmbiguity],
  ["R3-P2-18 歧义仅提交令牌须拒绝且零副作用", testIpcAmbiguousTokenOnlySaveRejected],
];

let cleanupError = null;
try {
  for (const [name, fn] of tests) {
    await test(name, fn);
  }
  console.log("[4b4b-r4] " + passed.length + "/" + tests.length + " passed");
} catch (error) {
  failed.push({ name: "runner", message: error instanceof Error ? error.message : String(error) });
  console.error("[4b4b-r4] runner error：" + (error instanceof Error ? error.message : String(error)));
} finally {
  globalThis.fetch = realFetch;
  delete globalThis.__fakeElectron;
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (fs.existsSync(tmpDir)) throw new Error("临时目录仍存在");
  } catch (error) {
    cleanupError = error instanceof Error ? error.message : String(error);
  }
  if (cleanupError) console.error("[4b4b-r4] CLEANUP ERROR：" + cleanupError);
}

if (failed.length > 0) {
  console.error("[4b4b-r4] 失败：" + failed.map((entry) => entry.name).join(" | "));
  process.exitCode = 1;
} else if (cleanupError) {
  process.exitCode = 1;
}
