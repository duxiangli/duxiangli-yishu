/**
 * 4b-4B 受控真实浏览器回归（隔离临时目录 · 零外部服务 · 全部虚构数据）：
 *  - CloudSyncSection：保存/模式切换互斥与在途禁用、失败可重试、迟到 getState 不覆盖草稿；
 *    配置脏状态（地址/令牌草稿）下配对、切云端、立即镜像双重防护与恢复；
 *    配对配置隔离、保存失效、收起/关闭清理、乱序与迟到响应忽略、默认遮罩/揭示/复制；
 *    仅对有效已保存配置生成配对；窄屏 + 暗色布局复核。
 *  - SyncConflictPanel：首次失败显示错误+重试、刷新失败保留现有冲突、严格列表校验
 *    （仅合法空数组可空态）、乱序响应不覆盖新结果、详情/确认归属实时校验与过期零 POST。
 *  - 运行器自身：严格启动/关闭/清理自有浏览器进程与临时目录，失败分支用受控替身验证，
 *    失败错误与清理错误同时保留并非零退出。
 */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const scriptPath = fileURLToPath(import.meta.url);
const TMP_PREFIX = "yanfield-4b4b-ui-";

// 正常配对串使用生产 encodePairing 生成（全虚构 URL/令牌；任何日志与断言只输出布尔值）。
const pairingBundle = await build({
  entryPoints: [path.join(root, "src", "yanfield", "lib", "pairing.ts")],
  bundle: true,
  format: "esm",
  platform: "neutral",
  target: "node22",
  write: false,
  logLevel: "silent",
});
const pairingModule = await import("data:text/javascript;base64," + Buffer.from(pairingBundle.outputFiles[0].text, "utf8").toString("base64"));
const { encodePairing, decodePairing } = pairingModule;

const STATE_A = {
  mode: "local",
  hubUrl: "https://hub-a.example.test",
  hasToken: true,
  tokenStorage: "os-keychain",
  autoMirrorOnStartup: true,
  mirrorKeepCount: 14,
  mirrorDirectory: "mock-mirror-dir",
  mirrorCount: 0,
  lastMirrorAt: null,
  lastMirrorBytes: null,
  lastMirrorStatus: null,
  lastMirrorReason: null,
  connected: false,
  lastConnectionMessage: null,
};
const STATE_B = { ...STATE_A, hubUrl: "https://hub-b.example.test", hasToken: true };
const STATE_CLOUD = { ...STATE_A, mode: "cloud" };
const PAIR_A = encodePairing({ v: 1, url: STATE_A.hubUrl, token: "mock-token-pair-a" });
const PAIR_A2 = encodePairing({ v: 1, url: STATE_A.hubUrl, token: "mock-token-pair-a2" });
const PAIR_A_EQUIV = encodePairing({ v: 1, url: "https://hub-a.example.test/", token: "mock-token-pair-a-equiv" });
const PAIR_B = encodePairing({ v: 1, url: STATE_B.hubUrl, token: "mock-token-pair-b" });
const PAIR_STALE = encodePairing({ v: 1, url: STATE_A.hubUrl, token: "mock-token-pair-stale" });
const PAIR_OTHER_HUB = encodePairing({ v: 1, url: "https://hub-other.example.test", token: "mock-token-pair-other" });
const PAIR_INVALID = "mock-pair-invalid-placeholder";
const CONFLICT_A = {
  file: "conflict-a.json", kind: "novel", id: "mock-novel-a", novelId: "mock-novel-a",
  decision: "conflict", at: "2026-12-19T00:00:00.000Z", hasMergePreview: true,
};
const CONFLICT_B = {
  file: "conflict-b.json", kind: "chapter", id: "mock-chapter-b", novelId: "mock-novel-a",
  decision: "conflict-delete", at: "2026-12-19T00:01:00.000Z", hasMergePreview: false,
};
const DIRTY_HINT = "地址或令牌有未保存的修改，请先保存连接配置。";
const CROSS_HUB_HINT = "修改中枢地址后必须输入新的访问令牌，不能沿用旧地址的令牌。";
const CONFLICT_FORMAT_ERROR = "同步冲突响应格式无效";
const DETAIL_FORMAT_ERROR = "同步冲突详情格式无效";
const PAIRING_INVALID_ERROR = "配对串无效或与当前已保存的中枢不一致";
const STATE_LOAD_ERROR_PREFIX = "读取连接状态失败：";

function detailPayload(item, overrides = {}) {
  return {
    key: "mock-key-" + item.id,
    kind: item.kind, id: item.id, novelId: item.novelId, decision: item.decision, at: item.at,
    base: { updatedAt: "base", hash: "h0", struct: "base-struct" },
    local: { updatedAt: "local", hash: "h1", struct: "local-struct" },
    remote: { updatedAt: "remote", hash: "h2", struct: "remote-struct" },
    mergePreview: "merged-preview",
    mergeConflicts: [],
    ...overrides,
  };
}

const harnessSource = `
import * as React from "react";
import { createRoot } from "react-dom/client";
import { ToastProvider } from "@/components/ui/kit";
import { CloudSyncSection } from "@/components/settings/CloudSyncSection";
import { SyncConflictPanel } from "@/components/settings/SyncConflictPanel";

const params = new URLSearchParams(location.search);
const pageSeq = Number(params.get("n") || "0");
window.__pageSeq = pageSeq;
const mode = params.get("mode") || "cloud";
const reactRoot = createRoot(document.getElementById("root"));
window.__drainFrames = () => Promise.resolve().then(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))));
const KINDS = ["getState", "saveConfig", "testConnection", "setMode", "mirrorNow", "openMirrorDirectory", "getPairing", "retryConnection", "switchToLocal"];

if (mode === "cloud") {
  const pending = Object.fromEntries(KINDS.map((kind) => [kind, []]));
  const calls = Object.fromEntries(KINDS.map((kind) => [kind, []]));
  let nextPendingId = 0;
  const enqueue = (kind) => new Promise((resolve, reject) => pending[kind].push({ id: ++nextPendingId, resolve, reject }));
  const make = (kind) => (input) => {
    if (input !== undefined) calls[kind].push(input);
    else calls[kind].push(null);
    return enqueue(kind);
  };
  const cloud = {
    getState: () => { calls.getState.push(null); return enqueue("getState"); },
    saveConfig: make("saveConfig"),
    testConnection: make("testConnection"),
    setMode: make("setMode"),
    mirrorNow: make("mirrorNow"),
    openMirrorDirectory: make("openMirrorDirectory"),
    getPairing: () => { calls.getPairing.push(null); return enqueue("getPairing"); },
    retryConnection: make("retryConnection"),
    switchToLocal: make("switchToLocal"),
  };
  try {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text) => { window.__copied = text; } },
    });
  } catch { /* ignore */ }
  window.yanfieldDesktop = { cloud };
  window.__copied = null;
  window.__mode = "cloud";
  window.__fake = {
    state: "live",
    calls,
    counts: () => Object.fromEntries(KINDS.map((kind) => [kind, { calls: calls[kind].length, pending: pending[kind].length }])),
    pendingIds: (kind) => pending[kind].map((item) => item.id),
    respond: (kind, value) => {
      const item = pending[kind].shift();
      if (!item) throw new Error("no pending " + kind);
      item.resolve(value);
      return true;
    },
    respondById: (kind, id, value) => {
      const index = pending[kind].findIndex((item) => item.id === id);
      if (index < 0) return false;
      const [item] = pending[kind].splice(index, 1);
      item.resolve(value);
      return true;
    },
    fail: (kind, message) => {
      const item = pending[kind].shift();
      if (!item) throw new Error("no pending " + kind);
      item.reject(new Error(message));
      return true;
    },
    failById: (kind, id, message) => {
      const index = pending[kind].findIndex((item) => item.id === id);
      if (index < 0) return false;
      const [item] = pending[kind].splice(index, 1);
      item.reject(new Error(message));
      return true;
    },
    callsOf: (kind) => calls[kind],
  };
  window.__setInput = (index, value) => {
    const el = document.querySelectorAll("input")[index];
    if (!el) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  };
  window.__inputInfo = () => Array.from(document.querySelectorAll("input")).map((el) => ({
    value: el.value, disabled: el.disabled, type: el.type,
  }));
  window.__clickText = (text) => {
    const btn = Array.from(document.querySelectorAll("button")).find((b) => (b.textContent || "").trim() === text);
    if (!btn) return false;
    btn.click();
    return true;
  };
  window.__forceClickText = (text) => {
    const btn = Array.from(document.querySelectorAll("button")).find((b) => (b.textContent || "").trim() === text);
    if (!btn) return false;
    const wasDisabled = btn.disabled;
    const hadAttr = btn.hasAttribute("disabled");
    btn.disabled = false;
    btn.removeAttribute("disabled");
    try { btn.click(); }
    finally {
      if (wasDisabled) { btn.disabled = true; btn.setAttribute("disabled", ""); }
      else if (!hadAttr) { btn.removeAttribute("disabled"); }
    }
    return true;
  };
  window.__clickAria = (label) => {
    const btn = document.querySelector('[aria-label="' + label + '"]');
    if (!btn) return false;
    btn.click();
    return true;
  };
  window.__buttonInfo = (text) => {
    const btn = Array.from(document.querySelectorAll("button")).find((b) => (b.textContent || "").trim() === text);
    return btn ? { exists: true, disabled: btn.disabled, text: (btn.textContent || "").trim() } : { exists: false };
  };
  window.__text = () => document.body.textContent || "";
  window.__pairing = () => {
    const el = document.querySelector('[data-testid="pairing-string"]');
    return {
      panel: !!el,
      text: el ? (el.textContent || "") : "",
      body: document.body.textContent || "",
      qr: !!document.querySelector('[data-testid="pairing-qr"]'),
    };
  };
  window.__setSelect = (value) => {
    const el = document.querySelector("select");
    if (!el) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set;
    setter.call(el, String(value));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  };
  window.__selectInfo = () => {
    const el = document.querySelector("select");
    return el ? { value: el.value, disabled: el.disabled } : null;
  };
  window.__switchInfo = () => {
    const el = document.querySelector('[role="switch"]');
    return el ? { checked: el.getAttribute("aria-checked"), disabled: el.disabled } : null;
  };
  window.__clickSwitch = () => {
    const el = document.querySelector('[role="switch"]');
    if (!el) return false;
    el.click();
    return true;
  };
  window.__layoutAudit = () => {
    const vw = window.innerWidth;
    const root = document.getElementById("root");
    const rootStyle = root ? getComputedStyle(root) : null;
    const cards = Array.from(document.querySelectorAll(".bg-surface")).map((el) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return { left: r.left, right: r.right, width: r.width, bg: s.backgroundColor, color: s.color };
    });
    const controls = Array.from(document.querySelectorAll("input, button, select")).map((el) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return { tag: el.tagName, left: r.left, right: r.right, width: r.width, height: r.height, display: s.display, visibility: s.visibility };
    });
    const hint = document.querySelector('[data-testid="connection-dirty-hint"]');
    const hintRect = hint ? hint.getBoundingClientRect() : null;
    return {
      vw,
      docScrollWidth: document.documentElement.scrollWidth,
      bodyScrollWidth: document.body.scrollWidth,
      theme: root ? root.getAttribute("data-theme") || "" : "",
      ink: rootStyle ? rootStyle.getPropertyValue("--ys-ink").trim() : "",
      surface: rootStyle ? rootStyle.getPropertyValue("--ys-surface").trim() : "",
      cards,
      controls,
      hint: hint ? { text: (hint.textContent || "").trim(), left: hintRect.left, right: hintRect.right, width: hintRect.width } : null,
    };
  };
  reactRoot.render(<ToastProvider><CloudSyncSection /></ToastProvider>);
} else {
  let nextFetchId = 1;
  const fetchPending = [];
  const allRequests = [];
  window.__mode = "conflicts";
  window.fetch = (input, init) => {
    const url = typeof input === "string" ? input : (input && input.url) || "";
    if (!url.includes("/yanfield/api/sync/conflicts")) {
      return Promise.resolve(new Response(JSON.stringify({ error: "mock-404" }), { status: 404, headers: { "content-type": "application/json" } }));
    }
    const record = {
      id: nextFetchId++,
      url,
      method: (init && init.method) || "GET",
      body: init && init.body ? JSON.parse(String(init.body)) : null,
      resolve: null,
      reject: null,
    };
    allRequests.push(record);
    return new Promise((resolve, reject) => {
      record.resolve = resolve;
      record.reject = reject;
      fetchPending.push(record);
    });
  };
  window.__fake = {
    pending: () => fetchPending.map((item) => ({ id: item.id, method: item.method, body: item.body, url: item.url })),
    pendingIds: () => fetchPending.map((item) => item.id),
    requestLog: () => allRequests.map((item) => ({ id: item.id, method: item.method, url: item.url, body: item.body })),
    resolveFetch: (id, status, payload) => {
      const index = fetchPending.findIndex((item) => item.id === id);
      if (index < 0) return false;
      const [item] = fetchPending.splice(index, 1);
      item.resolve(new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } }));
      return true;
    },
    rejectFetch: (id, message) => {
      const index = fetchPending.findIndex((item) => item.id === id);
      if (index < 0) return false;
      const [item] = fetchPending.splice(index, 1);
      item.reject(new Error(message));
      return true;
    },
  };
  window.__text = () => document.body.textContent || "";
  window.__clickText = (scopeSelector, text) => {
    const root = scopeSelector ? document.querySelector(scopeSelector) : document.body;
    if (!root) return false;
    const btn = Array.from(root.querySelectorAll("button")).find((b) => (b.textContent || "").trim() === text);
    if (!btn) return false;
    btn.click();
    return true;
  };
  window.__clickAria = (label) => {
    const btn = document.querySelector('[aria-label="' + label + '"]');
    if (!btn) return false;
    btn.click();
    return true;
  };
  window.__lastDialogButton = (text) => {
    const dialogs = Array.from(document.querySelectorAll('[role="dialog"]'));
    const dlg = dialogs[dialogs.length - 1];
    if (!dlg) return false;
    const btn = Array.from(dlg.querySelectorAll("button")).find((b) => (b.textContent || "").trim() === text);
    if (!btn) return false;
    btn.click();
    return true;
  };
  reactRoot.render(<ToastProvider><SyncConflictPanel /></ToastProvider>);
}
`;

/* ------------------------------ 受控子进程与清理 ------------------------------ */

function delay(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

function withTimeout(promise, ms, label) {
  let timer;
  const guard = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(label + " 超时（" + ms + "ms）")), ms); });
  return Promise.race([promise, guard]).finally(() => clearTimeout(timer));
}

function findChromium() {
  const candidates = [
    process.env.YANFIELD_BROWSER,
    process.env.ProgramFiles ? path.join(process.env.ProgramFiles, "Microsoft", "Edge", "Application", "msedge.exe") : "",
    process.env["ProgramFiles(x86)"] ? path.join(process.env["ProgramFiles(x86)"], "Microsoft", "Edge", "Application", "msedge.exe") : "",
    process.env.ProgramFiles ? path.join(process.env.ProgramFiles, "Google", "Chrome", "Application", "chrome.exe") : "",
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "Google", "Chrome", "Application", "chrome.exe") : "",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean);
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? "";
}

function waitForChildExit(child, ms) {
  if (!child || child.exitCode !== null || child.signalCode !== null || child.__spawnError) return Promise.resolve(true);
  return new Promise((resolve) => {
    let timer;
    const onExit = () => { clearTimeout(timer); resolve(true); };
    timer = setTimeout(() => { child.removeListener("exit", onExit); resolve(false); }, ms);
    child.once("exit", onExit);
  });
}

async function terminateOwnedChild(child, options = {}) {
  const { graceMs = 4000, killMs = 2000 } = options;
  if (!child || child.exitCode !== null || child.signalCode !== null || child.__spawnError) return true;
  try { child.kill(); } catch { /* ignore */ }
  if (await waitForChildExit(child, graceMs)) return true;
  try { child.kill("SIGKILL"); } catch { /* ignore */ }
  const exited = await waitForChildExit(child, killMs);
  return exited === true;
}

async function removeTempDir(dir, options = {}) {
  const {
    rmImpl = (target) => fs.rmSync(target, { recursive: true, force: true }),
    retryBackoffMs = 120,
    maxAttempts = 12,
  } = options;
  const resolved = path.resolve(dir);
  const tmpRoot = path.resolve(os.tmpdir());
  if (!resolved.startsWith(tmpRoot + path.sep) || !path.basename(resolved).startsWith(TMP_PREFIX)) {
    throw new Error("拒绝清理非本次测试创建的目录：" + resolved);
  }
  const retryable = new Set(["EPERM", "EBUSY", "ENOTEMPTY"]);
  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      rmImpl(resolved);
      return { removed: true, attempts: attempt, retries: attempt - 1 };
    } catch (error) {
      lastError = error;
      if (!retryable.has(error?.code)) throw error;
      if (attempt < maxAttempts) await delay(retryBackoffMs * attempt);
    }
  }
  const wrapped = new Error("临时目录清理失败：" + (lastError?.message ?? "未知错误"));
  wrapped.attempts = maxAttempts;
  wrapped.cause = lastError;
  throw wrapped;
}

async function launchChromium(executable, userDataDir, options = {}) {
  const {
    spawnImpl = spawn,
    headlessFlags = ["--headless=new", "--headless"],
    devToolsTimeoutMs = 30000,
    targetTimeoutMs = 10000,
    terminateOptions = {},
  } = options;
  const args = [
    "--remote-debugging-port=0", "--user-data-dir=" + userDataDir, "--no-first-run", "--no-default-browser-check",
    "--disable-extensions", "--disable-background-networking", "--disable-component-update", "--disable-sync",
    "--disable-gpu", "--hide-scrollbars", "--mute-audio", "--no-proxy-server", "--lang=zh-CN", "--accept-lang=zh-CN",
    "--window-size=1280,900", "about:blank",
  ];
  let lastError = null;
  for (const headless of headlessFlags) {
    const child = spawnImpl(executable, [headless, ...args], { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
    let capturedStderr = "";
    if (child.stderr) child.stderr.on("data", (chunk) => { if (capturedStderr.length < 2000) capturedStderr += String(chunk); });
    try {
      const wsUrl = await withTimeout(new Promise((resolve, reject) => {
        let buffer = "";
        if (child.stderr) child.stderr.on("data", (chunk) => {
          buffer += String(chunk);
          const marker = "DevTools listening on ";
          const index = buffer.indexOf(marker);
          if (index < 0) return;
          const rest = buffer.slice(index + marker.length);
          let end = 0;
          while (end < rest.length && rest[end] !== " " && rest[end] !== "\n" && rest[end] !== "\r") end += 1;
          resolve(rest.slice(0, end));
        });
        child.once("exit", (code) => reject(new Error("浏览器提前退出（code " + code + "）：" + capturedStderr.slice(0, 200))));
        child.once("error", (error) => { child.__spawnError = error; reject(new Error("浏览器进程启动失败：" + error.message)); });
      }), devToolsTimeoutMs, "等待 DevTools 监听地址");
      const port = new URL(wsUrl).port;
      const targets = await withTimeout((async () => {
        const response = await fetch("http://127.0.0.1:" + port + "/json/list");
        if (!response.ok) throw new Error("DevTools target 列表 HTTP " + response.status);
        return response.json();
      })(), targetTimeoutMs, "获取 DevTools target 列表");
      const page = Array.isArray(targets) ? targets.find((target) => target.type === "page") : null;
      if (!page?.webSocketDebuggerUrl) throw new Error("没有找到可用的页面 target");
      return { child, pageWsUrl: page.webSocketDebuggerUrl };
    } catch (cause) {
      lastError = cause instanceof Error ? cause : new Error(String(cause));
      const cleaned = await terminateOwnedChild(child, terminateOptions);
      if (cleaned !== true) {
        throw new Error(lastError.message + "；自有子进程清理失败（未确认退出）");
      }
      // 只有 terminateOwnedChild 严格返回 true 才允许尝试下一个受控启动分支
    }
  }
  throw lastError ?? new Error("浏览器启动失败");
}

async function connectCdp(wsUrl, options = {}) {
  const { connectTimeoutMs = 10000, commandTimeoutMs = 15000 } = options;
  const socket = new WebSocket(wsUrl);
  const pending = new Map();
  let nextId = 0;
  let closed = false;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("CDP 连接超时：" + wsUrl)), connectTimeoutMs);
    const cleanup = () => { clearTimeout(timer); socket.removeEventListener("open", onOpen); socket.removeEventListener("error", onError); };
    const onOpen = () => { cleanup(); resolve(); };
    const onError = () => { cleanup(); reject(new Error("CDP 连接失败")); };
    socket.addEventListener("open", onOpen, { once: true });
    socket.addEventListener("error", onError, { once: true });
  });
  const rejectPending = (reason) => {
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer);
      pending.delete(id);
      entry.reject(new Error(entry.method + " 失败：" + reason));
    }
  };
  socket.addEventListener("message", (event) => {
    let message;
    try { message = JSON.parse(String(event.data)); } catch { return; }
    if (typeof message.id !== "number") return;
    const entry = pending.get(message.id);
    if (!entry) return;
    clearTimeout(entry.timer);
    pending.delete(message.id);
    if (message.error) entry.reject(new Error(entry.method + " 失败：" + message.error.message));
    else entry.resolve(message.result);
  });
  socket.addEventListener("close", () => { closed = true; rejectPending("CDP 连接已关闭"); });
  socket.addEventListener("error", () => rejectPending("CDP 连接错误"));
  return {
    send(method, params = {}, timeoutMs = commandTimeoutMs) {
      if (closed) return Promise.reject(new Error(method + " 失败：CDP 连接已关闭"));
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { if (pending.delete(id)) reject(new Error(method + " 超时（" + timeoutMs + "ms）")); }, timeoutMs);
        pending.set(id, { resolve, reject, method, timer });
        try { socket.send(JSON.stringify({ id, method, params })); }
        catch (error) { clearTimeout(timer); pending.delete(id); reject(error); }
      });
    },
    close() {
      if (closed) return Promise.resolve();
      return new Promise((resolve) => {
        const timer = setTimeout(resolve, 1500);
        socket.addEventListener("close", () => { clearTimeout(timer); resolve(); }, { once: true });
        try { socket.close(); } catch { clearTimeout(timer); resolve(); }
      });
    },
  };
}

async function shutdownBrowser(handle, connection, options = {}) {
  const { gracefulWaitMs = 6000, terminateOptions = {} } = options;
  if (!handle) return { graceful: false, exited: true };
  let graceful = false;
  if (connection) {
    try {
      await connection.send("Browser.close", {}, 3000);
      graceful = true;
    } catch (error) {
      console.error("[4b4b-ui] Browser.close 未完成：" + (error instanceof Error ? error.message : String(error)));
    }
    try { await connection.close(); } catch { /* ignore */ }
  }
  let exited = false;
  if (graceful) exited = await waitForChildExit(handle.child, gracefulWaitMs);
  if (exited !== true) exited = await terminateOwnedChild(handle.child, terminateOptions);
  return { graceful, exited: exited === true };
}

function reportOutcome({ failures = [], fatalError = null, cleanupErrors = [] } = {}) {
  if (fatalError) {
    console.error("[4b4b-ui] 运行失败：" + (fatalError instanceof Error ? fatalError.stack || fatalError.message : String(fatalError)));
  }
  for (const failure of failures) console.error("[4b4b-ui] 失败：" + failure);
  for (const cleanupError of cleanupErrors) console.error("[4b4b-ui] CLEANUP ERROR：" + cleanupError);
  return failures.length > 0 || fatalError !== null || cleanupErrors.length > 0 ? 1 : 0;
}

async function pollUntil(read, accept, ms, label) {
  const deadline = Date.now() + ms;
  let last;
  while (Date.now() < deadline) {
    try { last = await read(); } catch { last = undefined; }
    if (accept(last)) return last;
    await delay(30);
  }
  throw new Error(label + " 超时（" + ms + "ms），最后一次状态：" + JSON.stringify(last));
}

/* ------------------------------ 测试运行器 ------------------------------ */

let server = null;
let browserHandle = null;
let cdp = null;
let baseUrl = "";
let pageSeq = 0;
let cssLoaded = false;

async function ev(expression) {
  const res = await cdp.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (res.exceptionDetails) throw new Error("页面求值异常：" + (res.exceptionDetails.exception?.description ?? res.exceptionDetails.text));
  return res.result?.value;
}

async function openMode(mode) {
  pageSeq += 1;
  const expected = pageSeq;
  await cdp.send("Page.navigate", { url: `${baseUrl}/harness.html?mode=${mode}&n=${expected}` });
  await pollUntil(
    () => ev(
      "document.readyState === 'complete' && window.__pageSeq === " + expected +
      " && new URLSearchParams(location.search).get('n') === '" + expected + "'" +
      " && window.__mode === " + JSON.stringify(mode) + " && !!window.__fake",
    ),
    Boolean, 10000, "新文档 harness 挂载（pageSeq=" + expected + "）",
  );
  return expected;
}

async function waitText(text, label) {
  await pollUntil(() => ev("(document.body.textContent || '').includes(" + JSON.stringify(text) + ")"), Boolean, 10000, label || text);
}

async function setInput(index, value) {
  assert.equal(await ev(`window.__setInput(${index}, ${JSON.stringify(value)})`), true, "input 必须存在");
}

async function drain() {
  await ev("window.__drainFrames()");
}

async function buttonInfo(text) {
  return ev(`window.__buttonInfo(${JSON.stringify(text)})`);
}

async function openCloudWithState(state) {
  await openMode("cloud");
  await waitText("尚未保存访问令牌", "等待初始桥接读取启动");
  await ev(`window.__fake.respond("getState", ${JSON.stringify(state)})`);
  await waitText("访问令牌由系统凭据库加密保存", "初始状态落地");
}

/* ------------------------------ 原 01–06 用例 ------------------------------ */

async function testInitialLoadDoesNotOverwriteDraft() {
  await openMode("cloud");
  await waitText("尚未保存访问令牌", "等待初始桥接读取启动");
  assert.equal(await ev("window.__fake.counts().getState.calls"), 1, "挂载后应请求一次 getState");
  await setInput(0, "https://draft.example.test");
  await setInput(1, "mock-token-draft");
  assert.deepEqual((await ev("window.__inputInfo()")).slice(0, 2), [
    { value: "https://draft.example.test", disabled: false, type: "text" },
    { value: "mock-token-draft", disabled: false, type: "password" },
  ], "迟到响应前草稿已进入输入框");
  await ev(`window.__fake.respond("getState", ${JSON.stringify(STATE_A)})`);
  await waitText("访问令牌由系统凭据库加密保存", "初始状态落地");
  const info = await ev("window.__inputInfo()");
  assert.equal(info[0].value, "https://draft.example.test", "迟到 getState 不得覆盖已编辑的中枢地址");
  assert.equal(info[1].value, "mock-token-draft", "迟到 getState 不得清掉已编辑的令牌");
}

async function testSaveLockEditAndRetry() {
  await openMode("cloud");
  await waitText("尚未保存访问令牌", "等待初始桥接读取启动");
  await ev(`window.__fake.respond("getState", ${JSON.stringify(STATE_A)})`);
  await waitText("访问令牌由系统凭据库加密保存", "初始状态落地");
  await setInput(0, "https://hub-b.example.test");
  await setInput(1, "mock-token-b");
  assert.equal(await ev("(() => { const b = [...document.querySelectorAll('button')].find(x => (x.textContent || '').trim() === '保存连接配置'); if (!b) return false; b.click(); b.click(); return true; })()"), true, "保存按钮必须存在");
  await pollUntil(() => ev("window.__fake.counts().saveConfig.calls >= 1"), Boolean, 5000, "保存请求已发起");
  assert.equal(await ev("window.__fake.counts().saveConfig.calls"), 1, "同步双击只允许一次保存请求");
  const busyInfo = await ev("window.__inputInfo()");
  assert.equal(busyInfo[0].disabled, true, "保存在途应禁用中枢地址输入");
  assert.equal(busyInfo[1].disabled, true, "保存在途应禁用令牌输入");
  await setInput(0, "https://in-flight-edit.example.test");
  await setInput(1, "mock-token-edit");
  const blocked = await ev("window.__inputInfo()");
  assert.equal(blocked[0].value, "https://hub-b.example.test", "保存在途编辑不得改变中枢地址");
  assert.equal(blocked[1].value, "mock-token-b", "保存在途编辑不得改变令牌");
  await ev('window.__fake.respond("saveConfig", { ok: false, error: "mock-save-failure" })');
  await pollUntil(() => ev("window.__inputInfo()[0].disabled === false"), Boolean, 5000, "保存失败后解锁");
  const afterFail = await ev("window.__inputInfo()");
  assert.equal(afterFail[0].value, "https://hub-b.example.test", "保存失败保留中枢地址以重试");
  assert.equal(afterFail[1].value, "mock-token-b", "保存失败保留令牌以重试");
  assert.equal(await ev("window.__clickText('保存连接配置')"), true, "重试保存入口存在");
  await pollUntil(() => ev("window.__fake.counts().saveConfig.pending === 1"), Boolean, 5000, "重试保存请求");
  assert.equal(await ev("window.__fake.counts().saveConfig.calls"), 2, "重试应发起第二次保存");
  assert.equal(await ev("window.__fake.callsOf('saveConfig')[0].hubUrl"), "https://hub-b.example.test", "保存快照地址正确");
  await ev(`window.__fake.respond("saveConfig", { ok: true, state: ${JSON.stringify(STATE_B)} })`);
  await pollUntil(() => ev("window.__inputInfo()[1].value === ''"), Boolean, 5000, "保存成功清空令牌");
  const afterSave = await ev("window.__inputInfo()");
  assert.equal(afterSave[0].value, "https://hub-b.example.test", "保存成功保留/回写保存的地址");
  assert.equal(afterSave[0].disabled, false, "保存成功恢复可编辑");
}

async function testModeSwitchLockAndEditDisable() {
  await openMode("cloud");
  await waitText("尚未保存访问令牌", "等待初始桥接读取启动");
  await ev(`window.__fake.respond("getState", ${JSON.stringify(STATE_A)})`);
  await waitText("访问令牌由系统凭据库加密保存", "初始状态落地");
  assert.equal(await ev("(() => { const b = [...document.querySelectorAll('button')].find(x => (x.textContent || '').trim() === '切换到云端中枢'); if (!b) return false; b.click(); b.click(); return true; })()"), true, "切换模式按钮必须存在");
  await pollUntil(() => ev("window.__fake.counts().setMode.calls >= 1"), Boolean, 5000, "切换模式请求");
  assert.equal(await ev("window.__fake.counts().setMode.calls"), 1, "同步双击只允许一次模式切换");
  const busyInfo = await ev("window.__inputInfo()");
  assert.equal(busyInfo[0].disabled, true, "模式切换在途禁用地址编辑");
  assert.equal(busyInfo[1].disabled, true, "模式切换在途禁用令牌编辑");
  await setInput(0, "https://switch-edit.example.test");
  assert.equal((await ev("window.__inputInfo()"))[0].value, "https://hub-a.example.test", "模式切换在途编辑不得改变地址");
  await ev('window.__fake.respond("setMode", { ok: false, error: "mock-switch-failure" })');
  await pollUntil(() => ev("window.__inputInfo()[0].disabled === false"), Boolean, 5000, "切换失败后解锁");
  assert.equal((await ev("window.__inputInfo()"))[0].value, "https://hub-a.example.test", "切换失败保留原值");
}

async function testPairingMaskIsolationAndInvalidation() {
  // 仅对有效已保存配置启用：没有已保存的中枢/令牌时，草稿输入不足以生成配对。
  await openMode("cloud");
  await waitText("尚未保存访问令牌", "等待初始桥接读取启动");
  const emptyState = { ...STATE_A, hubUrl: "", hasToken: false, tokenStorage: "none" };
  await ev(`window.__fake.respond("getState", ${JSON.stringify(emptyState)})`);
  await setInput(0, "https://unsaved.example.test");
  await setInput(1, "mock-token-unsaved");
  const beforeSaved = await ev("(() => { const b = [...document.querySelectorAll('button')].find(x => (x.textContent || '').trim() === '显示配对二维码'); return b ? { disabled: b.disabled } : null; })()");
  assert.ok(beforeSaved && beforeSaved.disabled === true, "未保存草稿配置时不得启用配对生成");
  assert.equal(await ev("(() => { const b = [...document.querySelectorAll('button')].find(x => (x.textContent || '').trim() === '显示配对二维码'); if (!b) return false; b.click(); return true; })()"), true, "配对按钮仍存在");
  await drain();
  assert.equal(await ev("window.__fake.counts().getPairing.calls"), 0, "未保存草稿配置时不得发起 getPairing");

  await openMode("cloud");
  await waitText("尚未保存访问令牌", "等待初始桥接读取启动");
  await ev(`window.__fake.respond("getState", ${JSON.stringify(STATE_A)})`);
  await waitText("访问令牌由系统凭据库加密保存", "初始状态落地");
  assert.equal(await ev("window.__clickText('显示配对二维码')"), true, "打开配对入口存在");
  await pollUntil(() => ev("window.__fake.counts().getPairing.pending === 1"), Boolean, 5000, "配对请求 1");
  await ev(`window.__fake.respond("getPairing", { ok: true, pairing: ${JSON.stringify(PAIR_A)} })`);
  await pollUntil(() => ev("!!document.querySelector('[data-testid=\"pairing-string\"]')"), Boolean, 5000, "配对串挂载");
  const masked = await ev(`(() => { const s = window.__pairing(); return { masked: s.text !== ${JSON.stringify(PAIR_A)}, containsFull: s.body.includes(${JSON.stringify(PAIR_A)}) }; })()`);
  assert.equal(masked.masked, true, "配对串默认不得明文展示");
  assert.equal(masked.containsFull, false, "遮罩态 DOM 文本不得包含完整配对串");
  assert.equal(await ev("window.__clickText('显示配对串')"), true, "显式查看配对串入口存在");
  assert.equal(await ev(`window.__pairing().text === ${JSON.stringify(PAIR_A)} && window.__pairing().body.includes(${JSON.stringify(PAIR_A)})`), true, "显式查看后显示完整配对串");
  assert.equal(await ev("window.__clickText('隐藏配对串')"), true, "再次隐藏配对串入口存在");
  assert.equal(await ev(`window.__pairing().text !== ${JSON.stringify(PAIR_A)} && !window.__pairing().body.includes(${JSON.stringify(PAIR_A)})`), true, "隐藏后完整配对串从 DOM 移除");
  assert.equal(await ev("window.__clickText('复制配对口令')"), true, "复制入口存在");
  await pollUntil(() => ev(`window.__copied === ${JSON.stringify(PAIR_A)}`), Boolean, 5000, "复制操作仍可复制完整配对串");

  // 收起清理后重开必须重新生成，不能复用旧配对。
  assert.equal(await ev("window.__clickText('收起配对二维码')"), true, "收起配对入口存在");
  await pollUntil(() => ev("!document.querySelector('[data-testid=\"pairing-string\"]')"), Boolean, 5000, "收起后清理配对面板");
  assert.equal(await ev("window.__clickText('显示配对二维码')"), true, "重开配对入口存在");
  await pollUntil(() => ev("window.__fake.counts().getPairing.calls === 2 && window.__fake.counts().getPairing.pending === 1"), Boolean, 5000, "重开必须重新请求配对");

  // 真实乱序：第一请求挂起时收起重开产生第二请求，先断言 pending=2，再按请求 ID 先新后旧释放。
  assert.equal(await ev("window.__clickText('收起配对二维码')"), true, "第一请求挂起时收起");
  assert.equal(await ev("window.__clickText('显示配对二维码')"), true, "再次重开产生第二请求");
  await pollUntil(() => ev("window.__fake.pendingIds('getPairing').length === 2 && window.__fake.counts().getPairing.pending === 2"), Boolean, 5000, "两个配对请求并发挂起");
  const pairIds = await ev("window.__fake.pendingIds('getPairing')");
  assert.equal(pairIds.length, 2, "应有两个独立配对请求");
  assert.equal(await ev(`window.__fake.respondById("getPairing", ${pairIds[1]}, { ok: true, pairing: ${JSON.stringify(PAIR_A2)} })`), true, "先释放较新请求");
  await pollUntil(() => ev("!!document.querySelector('[data-testid=\"pairing-string\"]')"), Boolean, 5000, "较新配对挂载");
  assert.equal(await ev("!!document.querySelector('[data-testid=\"pairing-qr\"]')"), true, "较新配对二维码存在");
  assert.equal(await ev(`window.__fake.respondById("getPairing", ${pairIds[0]}, { ok: true, pairing: ${JSON.stringify(PAIR_STALE)} })`), true, "迟到的较旧请求释放");
  await drain();
  assert.equal(await ev(`window.__pairing().text !== ${JSON.stringify(PAIR_A2)} && !window.__pairing().body.includes(${JSON.stringify(PAIR_A2)})`), true, "较新配对仍默认遮罩");
  assert.equal(await ev("window.__clickText('显示配对串')"), true, "显式查看较新配对串");
  assert.equal(await ev(`window.__pairing().text === ${JSON.stringify(PAIR_A2)} && !window.__pairing().body.includes(${JSON.stringify(PAIR_STALE)})`), true, "最终保持较新配对且不显示迟到旧配对");
  assert.equal(await ev("window.__clickText('复制配对口令')"), true, "复制较新配对口令");
  await pollUntil(() => ev(`window.__copied === ${JSON.stringify(PAIR_A2)}`), Boolean, 5000, "复制内容为较新有效配对");

  // 关闭后失败再重开可恢复。
  assert.equal(await ev("window.__clickText('收起配对二维码')"), true, "收起待处理配对");
  assert.equal(await ev("window.__clickText('显示配对二维码')"), true, "重开以验证失败恢复");
  await pollUntil(() => ev("window.__fake.counts().getPairing.pending === 1"), Boolean, 5000, "失败恢复配对请求");
  await ev('window.__fake.fail("getPairing", "mock-pairing-failure")');
  await waitText("mock-pairing-failure", "配对失败错误可见");
  assert.equal(await ev("window.__clickText('收起配对二维码')"), true, "失败后收起");
  assert.equal(await ev("window.__clickText('显示配对二维码')"), true, "失败后重开");
  await pollUntil(() => ev("window.__fake.counts().getPairing.pending === 1"), Boolean, 5000, "重试配对请求");
  await ev(`window.__fake.respond("getPairing", { ok: true, pairing: ${JSON.stringify(PAIR_A)} })`);
  await pollUntil(() => ev("!!document.querySelector('[data-testid=\"pairing-string\"]')"), Boolean, 5000, "失败重试成功挂载");
  assert.equal(await ev(`!window.__pairing().body.includes(${JSON.stringify(PAIR_A)})`), true, "重试成功后仍默认遮罩");

  // 保存新配置 B 后旧配对失效，重开必须得到 B 的配对。
  assert.equal(await ev("window.__clickText('收起配对二维码')"), true, "收起当前配对以保存新配置");
  await setInput(0, "https://hub-b.example.test");
  await setInput(1, "mock-token-b");
  assert.equal(await ev("window.__clickText('保存连接配置')"), true, "保存 B 配置");
  await pollUntil(() => ev("window.__fake.counts().saveConfig.pending === 1"), Boolean, 5000, "保存 B 请求");
  await ev(`window.__fake.respond("saveConfig", { ok: true, state: ${JSON.stringify(STATE_B)} })`);
  await pollUntil(() => ev("window.__inputInfo()[1].value === ''"), Boolean, 5000, "保存 B 成功");
  assert.equal(await ev("window.__clickText('显示配对二维码')"), true, "B 配置打开配对");
  await pollUntil(() => ev("window.__fake.counts().getPairing.pending === 1"), Boolean, 5000, "B 配对请求");
  await ev(`window.__fake.respond("getPairing", { ok: true, pairing: ${JSON.stringify(PAIR_B)} })`);
  await pollUntil(() => ev("!!document.querySelector('[data-testid=\"pairing-string\"]')"), Boolean, 5000, "B 配对挂载");
  assert.equal(await ev("window.__clickText('显示配对串')"), true, "显示 B 配对串");
  assert.equal(await ev(`window.__pairing().text === ${JSON.stringify(PAIR_B)}`), true, "保存 B 后不得复用 A 的配对串");
  assert.equal(await ev(`!window.__pairing().body.includes(${JSON.stringify(PAIR_A)})`), true, "旧 A 配对不得残留在 DOM");

  // 配对请求在途时保存配置：成功保存应使在途请求失效并收起。
  assert.equal(await ev("window.__clickText('收起配对二维码')"), true, "收起 B 配对");
  assert.equal(await ev("window.__clickText('显示配对二维码')"), true, "发起新配对请求");
  await pollUntil(() => ev("window.__fake.counts().getPairing.pending === 1"), Boolean, 5000, "在途配对请求");
  assert.equal(await ev("window.__clickText('保存连接配置')"), true, "配对在途时保存配置");
  await pollUntil(() => ev("window.__fake.counts().saveConfig.pending === 1"), Boolean, 5000, "在途保存请求");
  await ev(`window.__fake.respond("saveConfig", { ok: true, state: ${JSON.stringify(STATE_B)} })`);
  await pollUntil(() => ev("window.__inputInfo()[0].disabled === false"), Boolean, 5000, "保存完成解锁");
  assert.equal(await ev("!window.__pairing().panel"), true, "配置保存成功后应清理并收起旧配对面板");
  await ev(`window.__fake.respond("getPairing", { ok: true, pairing: ${JSON.stringify(PAIR_STALE)} })`);
  await drain();
  assert.equal(await ev(`!window.__pairing().body.includes(${JSON.stringify(PAIR_STALE)}) && !window.__pairing().panel`), true, "保存后迟到的配对响应不得复活");
}

async function waitConflictReady() {
  await openMode("conflicts");
  await pollUntil(() => ev("window.__fake.pendingIds().length === 1"), Boolean, 5000, "首次冲突列表请求");
}

async function resolvePendingFetch(id, status, payload) {
  assert.equal(await ev(`window.__fake.resolveFetch(${id}, ${status}, ${JSON.stringify(payload)})`), true, "受控 fetch 响应应可释放");
}

async function testConflictFailureAndRefreshSemantics() {
  await waitConflictReady();
  const first = (await ev("window.__fake.pendingIds()"))[0];
  await ev(`window.__fake.rejectFetch(${first}, "mock-offline")`);
  await pollUntil(() => ev("(document.body.textContent || '').includes('同步冲突加载失败：mock-offline')"), Boolean, 5000, "首次失败错误文案");
  const firstText = await ev("document.body.textContent || ''");
  assert.ok(!firstText.includes("暂无同步冲突"), "首次加载失败不得显示空态");
  assert.equal(await ev("window.__clickText(null, '重试')"), true, "首次失败必须提供重试");

  await pollUntil(() => ev("window.__fake.pendingIds().length === 1"), Boolean, 5000, "重试请求");
  const second = (await ev("window.__fake.pendingIds()"))[0];
  await resolvePendingFetch(second, 200, { items: [CONFLICT_A] });
  await waitText("mock-novel-a", "重试成功显示冲突");
  assert.equal(await ev("document.body.textContent.includes('同步冲突加载失败')"), false, "成功后清除错误");

  // 刷新在途保留旧列表；刷新失败保留列表并展示错误。
  assert.equal(await ev("window.__clickAria('刷新同步冲突')"), true, "存在手动刷新入口");
  await pollUntil(() => ev("window.__fake.pendingIds().length === 1"), Boolean, 5000, "刷新请求");
  assert.equal(await ev("document.body.textContent.includes('mock-novel-a')"), true, "刷新在途不得清空已有冲突");
  const third = (await ev("window.__fake.pendingIds()"))[0];
  await ev(`window.__fake.rejectFetch(${third}, "mock-refresh-fail")`);
  await waitText("mock-refresh-fail", "刷新失败错误文案");
  const afterRefreshFail = await ev("document.body.textContent || ''");
  assert.ok(afterRefreshFail.includes("mock-novel-a"), "刷新失败必须保留已有冲突列表");
  assert.ok(!afterRefreshFail.includes("暂无同步冲突"), "刷新失败不得报告无冲突");

  // 逆序响应：旧的成功响应晚到，不得覆盖较新的空结果。
  assert.equal(await ev("window.__clickAria('刷新同步冲突')"), true, "刷新 A");
  assert.equal(await ev("window.__clickAria('刷新同步冲突')"), true, "刷新 B");
  await pollUntil(() => ev("window.__fake.pendingIds().length === 2"), Boolean, 5000, "两个并发刷新请求");
  const ids = await ev("window.__fake.pendingIds()");
  const older = ids[0];
  const newer = ids[1];
  await resolvePendingFetch(newer, 200, { items: [] });
  await pollUntil(() => ev("document.body.textContent.includes('暂无同步冲突')"), Boolean, 5000, "最新空结果渲染");
  await resolvePendingFetch(older, 200, { items: [CONFLICT_B] });
  await drain();
  const staleSuccess = await ev("document.body.textContent || ''");
  assert.ok(!staleSuccess.includes("mock-chapter-b"), "迟到的旧成功结果不得覆盖较新的空列表");
  assert.ok(staleSuccess.includes("暂无同步冲突"), "较新空列表应保持");
  assert.ok(!staleSuccess.includes("mock-refresh-fail"), "较新成功后清除旧错误");

  // 逆序失败：旧的迟到成功不能覆盖较新的失败，且不得清空已有列表。
  assert.equal(await ev("window.__clickAria('刷新同步冲突')"), true, "恢复列表前刷新 1");
  assert.equal(await ev("window.__clickAria('刷新同步冲突')"), true, "恢复列表前刷新 2");
  await pollUntil(() => ev("window.__fake.pendingIds().length === 2"), Boolean, 5000, "再次并发刷新");
  const ids2 = await ev("window.__fake.pendingIds()");
  const older2 = ids2[0];
  const newer2 = ids2[1];
  await resolvePendingFetch(newer2, 200, { items: [CONFLICT_A] });
  await waitText("mock-novel-a", "较新结果恢复列表");
  assert.equal(await ev("window.__clickAria('刷新同步冲突')"), true, "刷新 3");
  await pollUntil(() => ev("window.__fake.pendingIds().length === 2"), Boolean, 5000, "刷新 3 与旧请求并存");
  const ids3 = await ev("window.__fake.pendingIds()");
  assert.equal(ids3[0], older2, "最早的未返回请求应保留在队列中");
  const newest = ids3[1];
  await ev(`window.__fake.rejectFetch(${newest}, "mock-latest-fail")`);
  await waitText("mock-latest-fail", "较新失败提示");
  await resolvePendingFetch(older2, 200, { items: [CONFLICT_B] });
  await drain();
  const staleFailure = await ev("document.body.textContent || ''");
  assert.ok(staleFailure.includes("mock-novel-a"), "较新失败应保留已有列表");
  assert.ok(!staleFailure.includes("mock-chapter-b"), "更旧的成功结果不得覆盖新失败状态");
  assert.ok(staleFailure.includes("mock-latest-fail"), "较新错误应保持");
}

async function testConflictResolveFlow() {
  await waitConflictReady();
  const first = (await ev("window.__fake.pendingIds()"))[0];
  await resolvePendingFetch(first, 200, { items: [CONFLICT_A] });
  await waitText("mock-novel-a", "列表渲染");
  assert.equal(await ev("window.__clickText(null, '查看与解决')"), true, "查看与解决入口");
  await pollUntil(() => ev("window.__fake.pendingIds().length === 1"), Boolean, 5000, "详情请求");
  const detailId = (await ev("window.__fake.pendingIds()"))[0];
  await resolvePendingFetch(detailId, 200, detailPayload(CONFLICT_A));
  await pollUntil(() => ev("!!document.querySelector('[role=\"dialog\"]') && (document.body.textContent || '').includes('合并预览')"), Boolean, 5000, "详情弹窗");
  assert.equal(await ev("window.__lastDialogButton('保留本地')"), true, "解决动作入口");
  await pollUntil(() => ev("document.body.textContent.includes('将以本地版本为准')"), Boolean, 5000, "确认弹窗");
  assert.equal(await ev("window.__lastDialogButton('确认')"), true, "确认执行解决");
  await pollUntil(() => ev("window.__fake.pendingIds().length === 1"), Boolean, 5000, "解决前预检列表请求");
  const preflight = (await ev("window.__fake.pending()"))[0];
  assert.equal(preflight.method, "GET", "解决前重新校验应使用 GET 列表");
  assert.ok(preflight.url.includes("/yanfield/api/sync/conflicts") && !preflight.url.includes("/resolve"), "预检应为冲突列表接口");
  await resolvePendingFetch(preflight.id, 200, { items: [CONFLICT_A] });
  await pollUntil(() => ev("window.__fake.pendingIds().length === 1"), Boolean, 5000, "解决 POST 请求");
  const resolvePending = (await ev("window.__fake.pending()"))[0];
  assert.equal(resolvePending.method, "POST", "解决动作应为 POST");
  assert.ok(resolvePending.url.includes("/resolve"), "解决 URL 正确");
  assert.deepEqual(resolvePending.body, { action: "keep-local" }, "解决动作载荷正确");
  await resolvePendingFetch(resolvePending.id, 200, { ok: true });
  await pollUntil(() => ev("window.__fake.pendingIds().length === 1"), Boolean, 5000, "解决后刷新列表");
  const refreshPending = (await ev("window.__fake.pending()"))[0];
  assert.equal(refreshPending.method, "GET", "解决后刷新列表应为 GET");
  await resolvePendingFetch(refreshPending.id, 200, { items: [] });
  await waitText("暂无同步冲突", "解决后列表刷新");
  await pollUntil(() => ev("document.querySelectorAll('[role=\"dialog\"]').length === 0"), Boolean, 5000, "解决后详情与确认弹窗关闭");
  assert.equal(await ev("document.querySelectorAll('[role=\"dialog\"]').length === 0"), true, "解决后详情与确认弹窗关闭");
}

/* ------------------------------ 新增 07–13：脏配置双重防护 ------------------------------ */

async function testAddressDraftBlocksPairing() {
  await openCloudWithState(STATE_A);
  assert.equal((await buttonInfo("显示配对二维码")).disabled, false, "已保存有效配置时配对入口可用");
  await setInput(0, "https://hub-b.example.test");
  assert.equal((await buttonInfo("显示配对二维码")).disabled, true, "地址草稿未保存时必须禁用配对入口");
  assert.ok((await ev("window.__text()")).includes(DIRTY_HINT), "地址草稿必须显示先保存提示");
  assert.equal(await ev("window.__forceClickText('显示配对二维码')"), true, "配对按钮存在");
  await drain();
  assert.equal(await ev("window.__fake.counts().getPairing.calls"), 0, "地址草稿下处理器必须阻断 getPairing");
  assert.equal(await ev("!!document.querySelector('[data-testid=\"pairing-string\"]')"), false, "地址草稿下不得显示配对面板");
}

async function testTokenDraftBlocksPairing() {
  await openCloudWithState(STATE_A);
  await setInput(1, "mock-token-draft");
  assert.equal((await buttonInfo("显示配对二维码")).disabled, true, "令牌草稿未保存时必须禁用配对入口");
  assert.ok((await ev("window.__text()")).includes(DIRTY_HINT), "令牌草稿必须显示先保存提示");
  assert.equal(await ev("window.__forceClickText('显示配对二维码')"), true, "配对按钮存在");
  await drain();
  assert.equal(await ev("window.__fake.counts().getPairing.calls"), 0, "令牌草稿下处理器必须阻断 getPairing");
  assert.equal(await ev("!!document.querySelector('[data-testid=\"pairing-string\"]')"), false, "令牌草稿下不得显示配对面板");
}

async function testDirtyBlocksCloudSwitchButKeepsLocalSwitch() {
  // 地址草稿：禁切云，且不得静默 saveConfig。
  await openCloudWithState(STATE_A);
  await setInput(0, "https://hub-b.example.test");
  let switchInfo = await buttonInfo("切换到云端中枢");
  assert.equal(switchInfo.disabled, true, "地址草稿下切云端按钮必须禁用");
  assert.equal(await ev("window.__forceClickText('切换到云端中枢')"), true, "切云端按钮存在");
  await drain();
  assert.equal(await ev("window.__fake.counts().setMode.calls"), 0, "地址草稿下处理器必须阻断 setMode");
  assert.equal(await ev("window.__fake.counts().saveConfig.calls"), 0, "不得静默提交地址草稿");

  // 令牌草稿：同样禁切云、不得静默保存。
  await openCloudWithState(STATE_A);
  await setInput(1, "mock-token-draft");
  switchInfo = await buttonInfo("切换到云端中枢");
  assert.equal(switchInfo.disabled, true, "令牌草稿下切云端按钮必须禁用");
  assert.equal(await ev("window.__forceClickText('切换到云端中枢')"), true, "切云端按钮存在");
  await drain();
  assert.equal(await ev("window.__fake.counts().setMode.calls"), 0, "令牌草稿下处理器必须阻断 setMode");
  assert.equal(await ev("window.__fake.counts().saveConfig.calls"), 0, "不得静默提交令牌草稿");

  // 已是云端模式且草稿脏：切回本地必须保持安全可用，且不静默保存草稿。
  await openCloudWithState(STATE_CLOUD);
  await setInput(0, "https://hub-b.example.test");
  await setInput(1, "mock-token-draft");
  const backInfo = await buttonInfo("切回本机离线模式");
  assert.equal(backInfo.disabled, false, "脏配置下切回本地必须保持可用");
  assert.equal(await ev("window.__clickText('切回本机离线模式')"), true, "切回本地按钮存在");
  await pollUntil(() => ev("window.__fake.counts().setMode.pending === 1"), Boolean, 5000, "切回本地请求");
  assert.equal(await ev("window.__fake.callsOf('setMode')[0] === 'local'"), true, "切回本地参数为 local");
  await ev('window.__fake.respond("setMode", { ok: true })');
  await pollUntil(() => ev("window.__fake.counts().setMode.pending === 0"), Boolean, 5000, "切回本地完成");
  assert.equal(await ev("window.__fake.counts().saveConfig.calls"), 0, "切回本地不得静默保存草稿");
}

async function testDirtyBlocksMirrorNow() {
  await openCloudWithState(STATE_A);
  await setInput(0, "https://hub-b.example.test");
  let mirrorInfo = await buttonInfo("立即备份云端到本地");
  assert.equal(mirrorInfo.disabled, true, "地址草稿下立即镜像按钮必须禁用");
  assert.ok((await ev("window.__text()")).includes(DIRTY_HINT), "脏配置提示必须可见");
  assert.equal(await ev("window.__forceClickText('立即备份云端到本地')"), true, "镜像按钮存在");
  await drain();
  assert.equal(await ev("window.__fake.counts().mirrorNow.calls"), 0, "地址草稿下处理器必须阻断 mirrorNow");

  await openCloudWithState(STATE_A);
  await setInput(1, "mock-token-draft");
  mirrorInfo = await buttonInfo("立即备份云端到本地");
  assert.equal(mirrorInfo.disabled, true, "令牌草稿下立即镜像按钮必须禁用");
  assert.equal(await ev("window.__forceClickText('立即备份云端到本地')"), true, "镜像按钮存在");
  await drain();
  assert.equal(await ev("window.__fake.counts().mirrorNow.calls"), 0, "令牌草稿下处理器必须阻断 mirrorNow");

  // 清理令牌草稿恢复已保存配置后解除阻断，可正常镜像并处理失败重试。
  await setInput(1, "");
  assert.equal((await buttonInfo("立即备份云端到本地")).disabled, false, "恢复已保存配置后立即镜像应可用");
  assert.equal(await ev("window.__clickText('立即备份云端到本地')"), true, "立即镜像入口");
  await pollUntil(() => ev("window.__fake.counts().mirrorNow.pending === 1"), Boolean, 5000, "镜像请求 1");
  await ev('window.__fake.respond("mirrorNow", { ok: false, reason: "mock-mirror-fail" })');
  await waitText("mock-mirror-fail", "镜像失败提示");
  await pollUntil(() => ev("window.__fake.counts().mirrorNow.pending === 0"), Boolean, 5000, "镜像失败结束");
  assert.equal((await buttonInfo("立即备份云端到本地")).disabled, false, "镜像失败后可重试");
  assert.equal(await ev("window.__clickText('立即备份云端到本地')"), true, "镜像重试入口");
  await pollUntil(() => ev("window.__fake.counts().mirrorNow.pending === 1"), Boolean, 5000, "镜像请求 2");
  await ev(`window.__fake.respond("mirrorNow", { ok: true, state: ${JSON.stringify(STATE_A)} })`);
  await pollUntil(() => ev("window.__fake.counts().mirrorNow.pending === 0"), Boolean, 5000, "镜像重试完成");
  assert.equal(await ev("window.__fake.counts().mirrorNow.calls"), 2, "镜像重试应发起第二次请求");
}

async function testSaveFailureKeepsDraftAndProtection() {
  await openCloudWithState(STATE_A);
  await setInput(0, "https://hub-b.example.test");
  await setInput(1, "mock-token-b");
  assert.equal((await buttonInfo("显示配对二维码")).disabled, true, "脏配置配对禁用");
  assert.equal((await buttonInfo("切换到云端中枢")).disabled, true, "脏配置切云禁用");
  assert.equal((await buttonInfo("立即备份云端到本地")).disabled, true, "脏配置镜像禁用");
  assert.equal(await ev("window.__clickText('保存连接配置')"), true, "保存入口存在");
  await pollUntil(() => ev("window.__fake.counts().saveConfig.pending === 1"), Boolean, 5000, "保存请求在途");
  await ev('window.__fake.respond("saveConfig", { ok: false, error: "mock-save-failure" })');
  await pollUntil(() => ev("window.__inputInfo()[0].disabled === false"), Boolean, 5000, "保存失败解锁输入");
  assert.equal(await ev("window.__inputInfo()[0].value === 'https://hub-b.example.test' && window.__inputInfo()[1].value === 'mock-token-b'"), true, "保存失败保留完整草稿");
  assert.ok((await ev("window.__text()")).includes("mock-save-failure"), "保存失败错误提示可见");
  assert.equal((await buttonInfo("显示配对二维码")).disabled, true, "保存失败后配对仍禁用");
  assert.equal((await buttonInfo("切换到云端中枢")).disabled, true, "保存失败后切云仍禁用");
  assert.equal((await buttonInfo("立即备份云端到本地")).disabled, true, "保存失败后镜像仍禁用");
  assert.equal(await ev("window.__forceClickText('显示配对二维码')"), true, "配对按钮存在");
  assert.equal(await ev("window.__forceClickText('切换到云端中枢')"), true, "切云按钮存在");
  assert.equal(await ev("window.__forceClickText('立即备份云端到本地')"), true, "镜像按钮存在");
  await drain();
  assert.equal(await ev("window.__fake.counts().getPairing.calls"), 0, "保存失败后处理器仍阻断配对");
  assert.equal(await ev("window.__fake.counts().setMode.calls"), 0, "保存失败后处理器仍阻断切云");
  assert.equal(await ev("window.__fake.counts().mirrorNow.calls"), 0, "保存失败后处理器仍阻断镜像");
  assert.equal(await ev("window.__fake.counts().saveConfig.calls"), 1, "阻断操作不得额外触发保存");

  assert.equal(await ev("window.__clickText('保存连接配置')"), true, "保存失败后可重试");
  await pollUntil(() => ev("window.__fake.counts().saveConfig.pending === 1"), Boolean, 5000, "重试保存请求");
  assert.equal(await ev("window.__fake.counts().saveConfig.calls"), 2, "重试发起第二次保存");
  await ev(`window.__fake.respond("saveConfig", { ok: true, state: ${JSON.stringify(STATE_B)} })`);
  await pollUntil(() => ev("window.__inputInfo()[1].value === ''"), Boolean, 5000, "保存成功清空令牌草稿");
  assert.equal((await buttonInfo("显示配对二维码")).disabled, false, "保存 B 成功后解除配对阻断");
  assert.equal((await buttonInfo("切换到云端中枢")).disabled, false, "保存 B 成功后解除切云阻断");
  assert.equal((await buttonInfo("立即备份云端到本地")).disabled, false, "保存 B 成功后解除镜像阻断");
  assert.equal((await ev("window.__text()")).includes(DIRTY_HINT), false, "保存成功后清除先保存提示");
}

async function testSaveBThenPairOnlyB() {
  await openCloudWithState(STATE_A);
  await setInput(0, "https://hub-b.example.test");
  await setInput(1, "mock-token-b");
  assert.equal(await ev("window.__fake.counts().getPairing.calls"), 0, "保存前不得生成配对");
  assert.equal(await ev("window.__clickText('保存连接配置')"), true, "保存 B 入口");
  await pollUntil(() => ev("window.__fake.counts().saveConfig.pending === 1"), Boolean, 5000, "保存 B 请求");
  const savedPayload = await ev("window.__fake.callsOf('saveConfig')[0]");
  assert.equal(savedPayload.hubUrl, "https://hub-b.example.test", "保存 B 提交目标地址");
  await ev(`window.__fake.respond("saveConfig", { ok: true, state: ${JSON.stringify(STATE_B)} })`);
  await pollUntil(() => ev("window.__inputInfo()[1].value === ''"), Boolean, 5000, "保存 B 完成");
  assert.equal(await ev("window.__clickText('显示配对二维码')"), true, "保存 B 后配对入口");
  await pollUntil(() => ev("window.__fake.counts().getPairing.pending === 1"), Boolean, 5000, "配对 B 请求");
  await ev(`window.__fake.respond("getPairing", { ok: true, pairing: ${JSON.stringify(PAIR_B)} })`);
  await pollUntil(() => ev("!!document.querySelector('[data-testid=\"pairing-string\"]')"), Boolean, 5000, "配对 B 挂载");
  assert.equal(await ev(`window.__pairing().text !== ${JSON.stringify(PAIR_B)} && !window.__pairing().body.includes(${JSON.stringify(PAIR_B)})`), true, "配对 B 默认遮罩");
  assert.equal(await ev(`!window.__pairing().body.includes(${JSON.stringify(PAIR_A)})`), true, "配对 B 不得包含 A 的配对");
  assert.equal(await ev("window.__clickText('显示配对串')"), true, "显示 B 配对串");
  assert.equal(await ev(`window.__pairing().text === ${JSON.stringify(PAIR_B)}`), true, "显式查看后仅显示 B 配对串");
  assert.equal(await ev("window.__fake.counts().getPairing.calls"), 1, "只应为 B 生成一次配对");
}

async function testRevertDraftToSavedUnblocks() {
  await openCloudWithState(STATE_A);
  await setInput(0, "https://hub-b.example.test");
  await setInput(1, "mock-token-draft");
  assert.equal((await buttonInfo("显示配对二维码")).disabled, true, "地址与令牌草稿均未保存时配对禁用");
  assert.equal(await ev("window.__forceClickText('显示配对二维码')"), true, "配对按钮存在");
  await drain();
  assert.equal(await ev("window.__fake.counts().getPairing.calls"), 0, "阻断期间不得生成配对");

  // 地址改回 A 但仍有令牌草稿：阻断继续。
  await setInput(0, "https://hub-a.example.test");
  assert.equal((await buttonInfo("显示配对二维码")).disabled, true, "仍有令牌草稿时配对仍禁用");
  assert.equal((await buttonInfo("切换到云端中枢")).disabled, true, "仍有令牌草稿时切云仍禁用");
  assert.equal((await buttonInfo("立即备份云端到本地")).disabled, true, "仍有令牌草稿时镜像仍禁用");
  assert.equal(await ev("window.__forceClickText('显示配对二维码')"), true, "配对按钮存在");
  await drain();
  assert.equal(await ev("window.__fake.counts().getPairing.calls"), 0, "令牌草稿未清时仍不得生成配对");

  // 清空令牌草稿且地址等于已保存 A：解除阻断，可正常生成 A 的配对。
  await setInput(1, "");
  assert.equal((await buttonInfo("显示配对二维码")).disabled, false, "恢复已保存配置后解除配对阻断");
  assert.equal((await buttonInfo("切换到云端中枢")).disabled, false, "恢复已保存配置后解除切云阻断");
  assert.equal((await buttonInfo("立即备份云端到本地")).disabled, false, "恢复已保存配置后解除镜像阻断");
  assert.equal((await ev("window.__text()")).includes(DIRTY_HINT), false, "恢复已保存配置后清除先保存提示");
  assert.equal(await ev("window.__clickText('显示配对二维码')"), true, "恢复后配对入口");
  await pollUntil(() => ev("window.__fake.counts().getPairing.pending === 1"), Boolean, 5000, "恢复后配对请求");
  await ev(`window.__fake.respond("getPairing", { ok: true, pairing: ${JSON.stringify(PAIR_A)} })`);
  await pollUntil(() => ev("!!document.querySelector('[data-testid=\"pairing-string\"]')"), Boolean, 5000, "恢复后配对挂载");
  assert.equal(await ev(`window.__pairing().text !== ${JSON.stringify(PAIR_A)} && !window.__pairing().body.includes(${JSON.stringify(PAIR_A)})`), true, "恢复后配对仍默认遮罩");
}

/* ------------------------------ 新增 14–15：镜像选项保存 ------------------------------ */

async function testAutoMirrorOptionSaveFailureAndRetry() {
  await openCloudWithState(STATE_A);
  let sw = await ev("window.__switchInfo()");
  assert.equal(sw.checked, "true", "初始自动镜像开关为开");
  assert.equal(await ev("window.__clickSwitch()"), true, "自动镜像开关存在");
  await pollUntil(() => ev("window.__fake.counts().saveConfig.pending === 1"), Boolean, 5000, "自动镜像保存请求");
  assert.equal(await ev("window.__fake.callsOf('saveConfig')[0].autoMirrorOnStartup === false && Object.keys(window.__fake.callsOf('saveConfig')[0]).join(',') === 'autoMirrorOnStartup'"), true, "仅提交 autoMirrorOnStartup 布尔值");
  assert.equal((await ev("window.__switchInfo()")).disabled, true, "保存在途禁用自动镜像开关");
  await ev('window.__fake.respond("saveConfig", { ok: false, error: "mock-option-fail" })');
  await pollUntil(() => ev("window.__switchInfo().disabled === false"), Boolean, 5000, "自动镜像保存失败解锁");
  assert.ok((await ev("window.__text()")).includes("mock-option-fail"), "自动镜像保存失败提示可见");
  assert.equal((await ev("window.__switchInfo()")).checked, "true", "保存失败后开关回到已保存值");
  assert.equal(await ev("window.__clickSwitch()"), true, "失败后重试开关");
  await pollUntil(() => ev("window.__fake.counts().saveConfig.pending === 1"), Boolean, 5000, "自动镜像重试请求");
  assert.equal(await ev("window.__fake.counts().saveConfig.calls"), 2, "主动重试发起第二次保存");
  assert.equal(await ev("window.__fake.callsOf('saveConfig')[1].autoMirrorOnStartup === false"), true, "重试仍提交目标开关值");
  await ev(`window.__fake.respond("saveConfig", { ok: true, state: ${JSON.stringify({ ...STATE_A, autoMirrorOnStartup: false })} })`);
  await pollUntil(() => ev("window.__switchInfo().checked === 'false' && window.__switchInfo().disabled === false"), Boolean, 5000, "自动镜像保存成功");
}

async function testMirrorKeepCountOptionSaveFailureAndRetry() {
  await openCloudWithState(STATE_A);
  assert.equal((await ev("window.__selectInfo()")).value, "14", "初始保留份数为 14");
  assert.equal(await ev("window.__setSelect('7')"), true, "修改保留份数");
  await pollUntil(() => ev("window.__fake.counts().saveConfig.pending === 1"), Boolean, 5000, "保留份数保存请求");
  assert.equal(await ev("window.__fake.callsOf('saveConfig')[0].mirrorKeepCount === 7 && Object.keys(window.__fake.callsOf('saveConfig')[0]).join(',') === 'mirrorKeepCount'"), true, "仅提交 mirrorKeepCount 数值");
  assert.equal((await ev("window.__selectInfo()")).disabled, true, "保存在途禁用保留份数选择");
  await ev('window.__fake.respond("saveConfig", { ok: false, error: "mock-keep-fail" })');
  await pollUntil(() => ev("window.__selectInfo() !== null && window.__selectInfo().disabled === false"), Boolean, 5000, "保留份数保存失败解锁");
  assert.ok((await ev("window.__text()")).includes("mock-keep-fail"), "保留份数保存失败提示可见");
  assert.equal((await ev("window.__selectInfo()")).value, "14", "保存失败后保留份数回到已保存值");
  assert.equal(await ev("window.__setSelect('7')"), true, "失败后重试保留份数");
  await pollUntil(() => ev("window.__fake.counts().saveConfig.pending === 1"), Boolean, 5000, "保留份数重试请求");
  assert.equal(await ev("window.__fake.counts().saveConfig.calls"), 2, "保留份数重试发起第二次保存");
  await ev(`window.__fake.respond("saveConfig", { ok: true, state: ${JSON.stringify({ ...STATE_A, mirrorKeepCount: 7 })} })`);
  await pollUntil(() => ev("window.__selectInfo().value === '7' && window.__selectInfo().disabled === false"), Boolean, 5000, "保留份数保存成功");
}

/* ------------------------------ 新增 16–20：冲突严格校验与归属 ------------------------------ */

async function testConflictStrictPayloadNullRejected() {
  await waitConflictReady();
  let id = (await ev("window.__fake.pendingIds()"))[0];
  await resolvePendingFetch(id, 200, { items: null });
  await pollUntil(() => ev("(document.body.textContent || '').includes(" + JSON.stringify(CONFLICT_FORMAT_ERROR) + ")"), Boolean, 5000, "items:null 必须报格式错误");
  assert.equal(await ev("document.body.textContent.includes('暂无同步冲突')"), false, "items:null 不得显示暂无冲突");
  assert.equal(await ev("window.__clickText(null, '重试')"), true, "首载格式异常必须提供重试");

  await pollUntil(() => ev("window.__fake.pendingIds().length === 1"), Boolean, 5000, "格式异常后重试请求");
  id = (await ev("window.__fake.pendingIds()"))[0];
  await resolvePendingFetch(id, 200, { items: [CONFLICT_A] });
  await waitText("mock-novel-a", "重试后合法列表渲染");
  assert.equal(await ev("document.body.textContent.includes(" + JSON.stringify(CONFLICT_FORMAT_ERROR) + ")"), false, "合法响应后清除格式错误");

  assert.equal(await ev("window.__clickAria('刷新同步冲突')"), true, "刷新入口");
  await pollUntil(() => ev("window.__fake.pendingIds().length === 1"), Boolean, 5000, "刷新请求");
  id = (await ev("window.__fake.pendingIds()"))[0];
  await resolvePendingFetch(id, 200, { items: null });
  await pollUntil(() => ev("(document.body.textContent || '').includes(" + JSON.stringify(CONFLICT_FORMAT_ERROR) + ")"), Boolean, 5000, "刷新 items:null 报格式错误");
  const text = await ev("document.body.textContent || ''");
  assert.ok(text.includes("mock-novel-a"), "刷新格式异常必须保留现有冲突列表");
  assert.ok(!text.includes("暂无同步冲突"), "刷新格式异常不得显示暂无冲突");
}

async function testConflictStrictPayloadMissingFieldsRejected() {
  await waitConflictReady();
  let id = (await ev("window.__fake.pendingIds()"))[0];
  await resolvePendingFetch(id, 200, { items: [{ file: "conflict-missing.json" }] });
  await pollUntil(() => ev("(document.body.textContent || '').includes(" + JSON.stringify(CONFLICT_FORMAT_ERROR) + ")"), Boolean, 5000, "缺字段项必须报格式错误");
  assert.equal(await ev("document.body.textContent.includes('conflict-missing.json')"), false, "非法项不得进入列表");
  assert.equal(await ev("document.body.textContent.includes('暂无同步冲突')"), false, "非法项不得显示空态");

  assert.equal(await ev("window.__clickText(null, '重试')"), true, "重试入口 1");
  await pollUntil(() => ev("window.__fake.pendingIds().length === 1"), Boolean, 5000, "重试请求 1");
  id = (await ev("window.__fake.pendingIds()"))[0];
  await resolvePendingFetch(id, 200, {});
  await drain();
  assert.equal(await ev("document.body.textContent.includes(" + JSON.stringify(CONFLICT_FORMAT_ERROR) + ")"), true, "缺少 items 必须报格式错误");
  assert.equal(await ev("document.body.textContent.includes('暂无同步冲突')"), false, "缺少 items 不得显示空态");
  assert.equal(await ev("window.__fake.pendingIds().length"), 0, "非法响应完成挂起");

  assert.equal(await ev("window.__clickText(null, '重试')"), true, "重试入口 2");
  await pollUntil(() => ev("window.__fake.pendingIds().length === 1"), Boolean, 5000, "重试请求 2");
  id = (await ev("window.__fake.pendingIds()"))[0];
  await resolvePendingFetch(id, 200, { items: [CONFLICT_A, { ...CONFLICT_B, id: 123 }] });
  await drain();
  assert.equal(await ev("document.body.textContent.includes(" + JSON.stringify(CONFLICT_FORMAT_ERROR) + ")"), true, "含非法字段项必须报格式错误");
  assert.equal(await ev("document.body.textContent.includes('mock-novel-a')"), false, "混合非法列表不得部分渲染");
  assert.equal(await ev("document.body.textContent.includes('暂无同步冲突')"), false, "混合非法列表不得显示空态");

  assert.equal(await ev("window.__clickText(null, '重试')"), true, "重试入口 3");
  await pollUntil(() => ev("window.__fake.pendingIds().length === 1"), Boolean, 5000, "重试请求 3");
  id = (await ev("window.__fake.pendingIds()"))[0];
  await resolvePendingFetch(id, 200, { items: [CONFLICT_A] });
  await waitText("mock-novel-a", "合法列表恢复渲染");
  assert.equal(await ev("document.body.textContent.includes(" + JSON.stringify(CONFLICT_FORMAT_ERROR) + ")"), false, "合法响应后清除错误");
}

async function testConflictValidEmptyOnlyShowsEmptyState() {
  await waitConflictReady();
  let id = (await ev("window.__fake.pendingIds()"))[0];
  await resolvePendingFetch(id, 200, { items: [CONFLICT_A] });
  await waitText("mock-novel-a", "初始列表渲染");
  assert.equal(await ev("document.body.textContent.includes('暂无同步冲突')"), false, "有冲突时不得显示空态");
  assert.equal(await ev("window.__clickAria('刷新同步冲突')"), true, "刷新入口");
  await pollUntil(() => ev("window.__fake.pendingIds().length === 1"), Boolean, 5000, "空列表刷新请求");
  id = (await ev("window.__fake.pendingIds()"))[0];
  await resolvePendingFetch(id, 200, { items: [] });
  await waitText("暂无同步冲突", "合法空数组显示空态");
  const text = await ev("document.body.textContent || ''");
  assert.ok(!text.includes("mock-novel-a"), "合法空列表应移除已不存在的冲突");
  assert.ok(!text.includes(CONFLICT_FORMAT_ERROR), "合法空列表不得保留格式错误");
}

async function testConflictLateDetailAfterRemovalIgnored() {
  // 详情 A 在途，刷新成功返回空列表后迟到详情不得打开或保留选中。
  await waitConflictReady();
  let id = (await ev("window.__fake.pendingIds()"))[0];
  await resolvePendingFetch(id, 200, { items: [CONFLICT_A] });
  await waitText("mock-novel-a", "列表渲染");
  assert.equal(await ev("window.__clickText(null, '查看与解决')"), true, "查看详情入口");
  await pollUntil(() => ev("window.__fake.pendingIds().length === 1"), Boolean, 5000, "详情 A 在途");
  let pending = await ev("window.__fake.pending()");
  const detailId = pending[0].id;
  assert.ok(pending[0].url.includes("conflict-a.json"), "详情请求目标 A");
  assert.equal(await ev("window.__clickAria('刷新同步冲突')"), true, "刷新入口");
  await pollUntil(() => ev("window.__fake.pendingIds().length === 2"), Boolean, 5000, "刷新与详情并存");
  pending = await ev("window.__fake.pending()");
  const listId = pending.find((entry) => entry.id !== detailId).id;
  await resolvePendingFetch(listId, 200, { items: [] });
  await waitText("暂无同步冲突", "刷新空列表");
  await resolvePendingFetch(detailId, 200, detailPayload(CONFLICT_A));
  await drain();
  assert.equal(await ev("!document.querySelector('[role=\"dialog\"]')"), true, "已移除冲突的迟到详情不得弹出");
  assert.equal(await ev("!document.body.textContent.includes('合并预览')"), true, "已移除冲突的详情内容不得渲染");

  // 同文件但身份变化：迟到详情也不得绑定到新身份。
  await waitConflictReady();
  id = (await ev("window.__fake.pendingIds()"))[0];
  await resolvePendingFetch(id, 200, { items: [CONFLICT_A] });
  await waitText("mock-novel-a", "列表渲染 2");
  assert.equal(await ev("window.__clickText(null, '查看与解决')"), true, "查看详情入口 2");
  await pollUntil(() => ev("window.__fake.pendingIds().length === 1"), Boolean, 5000, "详情在途 2");
  pending = await ev("window.__fake.pending()");
  const detailId2 = pending[0].id;
  assert.equal(await ev("window.__clickAria('刷新同步冲突')"), true, "刷新入口 2");
  await pollUntil(() => ev("window.__fake.pendingIds().length === 2"), Boolean, 5000, "刷新与详情并存 2");
  pending = await ev("window.__fake.pending()");
  const listId2 = pending.find((entry) => entry.id !== detailId2).id;
  const renamed = { ...CONFLICT_A, id: "mock-novel-a-renamed" };
  await resolvePendingFetch(listId2, 200, { items: [renamed] });
  await waitText("mock-novel-a-renamed", "身份变化后的列表渲染");
  await resolvePendingFetch(detailId2, 200, detailPayload(CONFLICT_A));
  await drain();
  assert.equal(await ev("!document.querySelector('[role=\"dialog\"]')"), true, "身份变化项的迟到详情不得弹出");
  assert.equal(await ev("!document.body.textContent.includes('基线版本') && !document.body.textContent.includes('base-struct')"), true, "身份变化项的详情内容不得渲染");
}

async function testConflictStaleConfirmZeroPostAndValidRetained() {
  // 解决前预检返回项已移除：零 POST，清理选中与确认。
  await waitConflictReady();
  let id = (await ev("window.__fake.pendingIds()"))[0];
  await resolvePendingFetch(id, 200, { items: [CONFLICT_A] });
  await waitText("mock-novel-a", "列表渲染");
  assert.equal(await ev("window.__clickText(null, '查看与解决')"), true, "查看详情");
  await pollUntil(() => ev("window.__fake.pendingIds().length === 1"), Boolean, 5000, "详情在途");
  id = (await ev("window.__fake.pendingIds()"))[0];
  await resolvePendingFetch(id, 200, detailPayload(CONFLICT_A));
  await pollUntil(() => ev("!!document.querySelector('[role=\"dialog\"]') && (document.body.textContent || '').includes('合并预览')"), Boolean, 5000, "详情打开");
  assert.equal(await ev("window.__lastDialogButton('保留本地')"), true, "选择解决动作");
  await pollUntil(() => ev("document.body.textContent.includes('将以本地版本为准')"), Boolean, 5000, "确认弹窗打开");
  assert.equal(await ev("window.__lastDialogButton('确认')"), true, "点击确认触发解决预检");
  await pollUntil(() => ev("window.__fake.pendingIds().length === 1"), Boolean, 5000, "预检列表请求");
  const preflight = (await ev("window.__fake.pending()"))[0];
  assert.equal(preflight.method, "GET", "解决预检为 GET");
  await resolvePendingFetch(preflight.id, 200, { items: [] });
  await pollUntil(() => ev("document.querySelectorAll('[role=\"dialog\"]').length === 0"), Boolean, 5000, "过期项确认后弹窗关闭");
  await drain();
  assert.equal(await ev("window.__fake.requestLog().filter((r) => r.method === 'POST' && r.url.includes('/resolve')).length"), 0, "过期项必须零 POST");
  assert.equal(await ev("window.__fake.pendingIds().length"), 0, "过期项不得残留挂起请求");

  // 确认框打开时刷新成功返回空列表：清理选中/确认，同样零 POST。
  await waitConflictReady();
  id = (await ev("window.__fake.pendingIds()"))[0];
  await resolvePendingFetch(id, 200, { items: [CONFLICT_A] });
  await waitText("mock-novel-a", "列表渲染 2");
  assert.equal(await ev("window.__clickText(null, '查看与解决')"), true, "查看详情 2");
  await pollUntil(() => ev("window.__fake.pendingIds().length === 1"), Boolean, 5000, "详情在途 2");
  id = (await ev("window.__fake.pendingIds()"))[0];
  await resolvePendingFetch(id, 200, detailPayload(CONFLICT_A));
  await pollUntil(() => ev("!!document.querySelector('[role=\"dialog\"]') && (document.body.textContent || '').includes('合并预览')"), Boolean, 5000, "详情打开 2");
  assert.equal(await ev("window.__lastDialogButton('保留本地')"), true, "选择解决动作 2");
  await pollUntil(() => ev("document.body.textContent.includes('将以本地版本为准')"), Boolean, 5000, "确认弹窗打开 2");
  assert.equal(await ev("window.__clickAria('刷新同步冲突')"), true, "确认框打开时刷新");
  await pollUntil(() => ev("window.__fake.pendingIds().length === 1"), Boolean, 5000, "刷新请求");
  id = (await ev("window.__fake.pendingIds()"))[0];
  await resolvePendingFetch(id, 200, { items: [] });
  await pollUntil(() => ev("document.querySelectorAll('[role=\"dialog\"]').length === 0"), Boolean, 5000, "刷新移除后关闭详情与确认");
  await drain();
  assert.equal(await ev("window.__fake.requestLog().filter((r) => r.method === 'POST' && r.url.includes('/resolve')).length"), 0, "刷新移除后不得有 POST");

  // 仍有效项：无关刷新失败与成功均保留选中/确认；预检成功后才 POST 并正常回流。
  await waitConflictReady();
  id = (await ev("window.__fake.pendingIds()"))[0];
  await resolvePendingFetch(id, 200, { items: [CONFLICT_A] });
  await waitText("mock-novel-a", "列表渲染 3");
  assert.equal(await ev("window.__clickText(null, '查看与解决')"), true, "查看详情 3");
  await pollUntil(() => ev("window.__fake.pendingIds().length === 1"), Boolean, 5000, "详情在途 3");
  id = (await ev("window.__fake.pendingIds()"))[0];
  await resolvePendingFetch(id, 200, detailPayload(CONFLICT_A));
  await pollUntil(() => ev("!!document.querySelector('[role=\"dialog\"]') && (document.body.textContent || '').includes('合并预览')"), Boolean, 5000, "详情打开 3");
  assert.equal(await ev("window.__lastDialogButton('保留本地')"), true, "选择解决动作 3");
  await pollUntil(() => ev("document.body.textContent.includes('将以本地版本为准')"), Boolean, 5000, "确认弹窗打开 3");
  assert.equal(await ev("window.__clickAria('刷新同步冲突')"), true, "刷新失败测试");
  await pollUntil(() => ev("window.__fake.pendingIds().length === 1"), Boolean, 5000, "刷新失败请求");
  id = (await ev("window.__fake.pendingIds()"))[0];
  await ev(`window.__fake.rejectFetch(${id}, "mock-refresh-fail")`);
  await waitText("mock-refresh-fail", "刷新失败提示");
  assert.equal(await ev("document.querySelectorAll('[role=\"dialog\"]').length >= 2"), true, "无关刷新失败不得关闭详情/确认");
  assert.equal(await ev("document.body.textContent.includes('mock-novel-a')"), true, "刷新失败保留列表");
  assert.equal(await ev("window.__clickAria('刷新同步冲突')"), true, "刷新成功保留有效项");
  await pollUntil(() => ev("window.__fake.pendingIds().length === 1"), Boolean, 5000, "刷新成功请求");
  id = (await ev("window.__fake.pendingIds()"))[0];
  await resolvePendingFetch(id, 200, { items: [CONFLICT_B, CONFLICT_A] });
  await waitText("mock-chapter-b", "刷新成功渲染另一项");
  assert.equal(await ev("document.querySelectorAll('[role=\"dialog\"]').length >= 2"), true, "无关刷新成功不得关闭仍有效项详情/确认");
  assert.equal(await ev("window.__lastDialogButton('确认')"), true, "仍有效项可继续确认");
  await pollUntil(() => ev("window.__fake.pendingIds().length === 1"), Boolean, 5000, "有效项解决预检");
  let pending = (await ev("window.__fake.pending()"))[0];
  assert.equal(pending.method, "GET", "有效项预检 GET");
  await resolvePendingFetch(pending.id, 200, { items: [CONFLICT_A, CONFLICT_B] });
  await pollUntil(() => ev("window.__fake.pendingIds().length === 1"), Boolean, 5000, "有效项 POST 请求");
  pending = (await ev("window.__fake.pending()"))[0];
  assert.equal(pending.method, "POST", "有效项应发 POST");
  assert.ok(pending.url.includes("conflict-a.json/resolve"), "POST 指向 A 冲突");
  assert.deepEqual(pending.body, { action: "keep-local" }, "POST 动作载荷正确");
  await resolvePendingFetch(pending.id, 200, { ok: true });
  await pollUntil(() => ev("window.__fake.pendingIds().length === 1"), Boolean, 5000, "解决后刷新列表");
  pending = (await ev("window.__fake.pending()"))[0];
  await resolvePendingFetch(pending.id, 200, { items: [CONFLICT_B] });
  await pollUntil(() => ev("document.querySelectorAll('[role=\"dialog\"]').length === 0"), Boolean, 5000, "解决完成关闭弹窗");
  await waitText("mock-chapter-b", "解决后保留其他冲突");
  assert.equal(await ev("document.body.textContent.includes('暂无同步冲突')"), false, "仍有冲突 B 时不得显示空态");
  assert.equal(await ev("window.__fake.requestLog().filter((r) => r.method === 'POST' && r.url.includes('/resolve')).length"), 1, "仅有效项产生一次 POST");
}

/* ------------------------------ 新增 21：运行器失败分支替身 ------------------------------ */

function makeNodeStandIn(source) {
  let child = null;
  const spawnImpl = (_command, _args, options) => {
    child = spawn(process.execPath, ["-e", source], options);
    return child;
  };
  return { spawnImpl, child: () => child };
}

class StubbornFakeChild extends EventEmitter {
  constructor() {
    super();
    this.exitCode = null;
    this.signalCode = null;
    this.pid = 424242;
  }
  kill() { return true; }
}

function runSelfCheck(args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [scriptPath, ...args], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += String(chunk); });
    child.stderr.on("data", (chunk) => { stderr += String(chunk); });
    child.once("close", (code) => resolve({ code, stdout, stderr }));
    child.once("error", (error) => resolve({ code: -1, stdout, stderr: stderr + error.message }));
  });
}

async function testRunnerFailureBranchesWithStandIns() {
  // 1) DevTools 等待超时：启动失败必须等待自有子进程退出，且仅在严格 true 后结束。
  const hang = makeNodeStandIn("setInterval(() => {}, 1000);");
  let launchError = null;
  try {
    await launchChromium("mock-browser", path.join(os.tmpdir(), "mock-profile-1"), {
      spawnImpl: hang.spawnImpl,
      headlessFlags: ["--headless=new"],
      devToolsTimeoutMs: 150,
      targetTimeoutMs: 150,
      terminateOptions: { graceMs: 800, killMs: 800 },
    });
  } catch (error) { launchError = error; }
  assert.ok(launchError && launchError.message.includes("等待 DevTools 监听地址 超时"), "DevTools 超时必须抛出启动错误");
  const hangChild = hang.child();
  assert.ok(hangChild, "受控替身应已启动");
  assert.equal(await waitForChildExit(hangChild, 1000), true, "启动超时后必须确认自有子进程已退出");

  // 2) target 列表无 page：失败也必须清理自有子进程。
  const noPageSource = "const http=require('http');const s=http.createServer((q,r)=>{r.setHeader('content-type','application/json');r.end('[]');});s.listen(0,'127.0.0.1',()=>{process.stderr.write('DevTools listening on http://127.0.0.1:'+s.address().port+'\\n');});setInterval(()=>{},1000);";
  const noPage = makeNodeStandIn(noPageSource);
  let targetError = null;
  try {
    await launchChromium("mock-browser", path.join(os.tmpdir(), "mock-profile-2"), {
      spawnImpl: noPage.spawnImpl,
      headlessFlags: ["--headless=new"],
      devToolsTimeoutMs: 2000,
      targetTimeoutMs: 1000,
      terminateOptions: { graceMs: 800, killMs: 800 },
    });
  } catch (error) { targetError = error; }
  assert.ok(targetError && targetError.message.includes("没有找到可用的页面 target"), "缺少页面 target 必须抛出错误");
  const noPageChild = noPage.child();
  assert.ok(noPageChild, "受控 target 替身应已启动");
  assert.equal(await waitForChildExit(noPageChild, 1000), true, "target 失败后必须确认自有子进程已退出");

  // 3) 优雅 Browser.close 后子进程未及时退出：有界兜底终止并确认退出。
  const realChild = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000);"], { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
  await pollUntil(() => Promise.resolve(Boolean(realChild.pid)), Boolean, 3000, "受控关闭替身启动");
  let cdpClosed = false;
  const fakeCdp = {
    async send(method) { return method === "Browser.close" ? {} : {}; },
    async close() { cdpClosed = true; },
  };
  const shutdownReport = await shutdownBrowser({ child: realChild }, fakeCdp, {
    gracefulWaitMs: 100,
    terminateOptions: { graceMs: 1200, killMs: 800 },
  });
  assert.equal(shutdownReport.graceful, true, "应先尝试优雅 Browser.close");
  assert.equal(shutdownReport.exited, true, "优雅等待超时后必须兜底终止并确认退出");
  assert.equal(cdpClosed, true, "关闭时应关闭 CDP 连接");
  assert.equal(await waitForChildExit(realChild, 1000), true, "兜底后子进程必须已退出");

  // 4) 拒绝退出的替身：兜底也失败时必须严格返回 exited=false，不能误报成功。
  const stuck = new StubbornFakeChild();
  const stuckHandle = { child: stuck };
  const stuckCdp = { async send() { return {}; }, async close() {} };
  const startedAt = Date.now();
  const stuckReport = await shutdownBrowser(stuckHandle, stuckCdp, {
    gracefulWaitMs: 40,
    terminateOptions: { graceMs: 40, killMs: 40 },
  });
  assert.equal(stuckReport.exited, false, "无法终止的替身必须返回 exited=false");
  assert.ok(Date.now() - startedAt < 1500, "关闭兜底必须有界等待");

  // 5) 临时目录清理：重试后成功、永久失败有界报错、越界目录拒绝清理。
  const retryDir = fs.mkdtempSync(path.join(os.tmpdir(), TMP_PREFIX + "retry-"));
  let retryCalls = 0;
  const retryReport = await removeTempDir(retryDir, {
    retryBackoffMs: 2,
    rmImpl: (target) => {
      retryCalls += 1;
      if (retryCalls <= 2) { const error = new Error("mock-ebusy"); error.code = "EBUSY"; throw error; }
      fs.rmSync(target, { recursive: true, force: true });
    },
  });
  assert.equal(retryReport.removed, true, "重试后应成功删除临时目录");
  assert.equal(retryReport.attempts, 3, "应记录实际尝试次数");
  assert.equal(retryReport.retries, 2, "应记录重试次数");
  assert.equal(fs.existsSync(retryDir), false, "重试成功后目录应已删除");

  const stuckDir = fs.mkdtempSync(path.join(os.tmpdir(), TMP_PREFIX + "stuck-"));
  let boundedError = null;
  const boundedStarted = Date.now();
  try {
    await removeTempDir(stuckDir, {
      retryBackoffMs: 2,
      maxAttempts: 4,
      rmImpl: () => { const error = new Error("mock-ebusy"); error.code = "EBUSY"; throw error; },
    });
  } catch (error) { boundedError = error; }
  assert.ok(boundedError && boundedError.message.includes("临时目录清理失败") && boundedError.message.includes("mock-ebusy"), "永久失败必须有界抛错并保留原因");
  assert.equal(boundedError.attempts, 4, "永久失败应受最大次数约束");
  assert.ok(Date.now() - boundedStarted < 1500, "目录清理重试必须有界");
  fs.rmSync(stuckDir, { recursive: true, force: true });

  let refusedError = null;
  try { await removeTempDir(os.tmpdir()); } catch (error) { refusedError = error; }
  assert.ok(refusedError && refusedError.message.includes("拒绝清理"), "拒绝清理非本次创建的目录");
  assert.equal(fs.existsSync(os.tmpdir()), true, "越界拒绝不得删除系统临时目录");

  // 6) 失败报告子进程：断言错误、运行错误与清理错误同时保留且非零退出。
  const selfCheck = await runSelfCheck(["--self-check-report"]);
  assert.equal(selfCheck.code, 1, "存在失败/清理错误时进程必须非零退出");
  assert.ok(selfCheck.stderr.includes("mock-assert"), "必须保留断言错误");
  assert.ok(selfCheck.stderr.includes("mock-fatal"), "必须保留运行错误");
  assert.ok(selfCheck.stderr.includes("mock-cleanup"), "必须保留清理错误");

  // 7) openMode 按真实 pageSeq 判定新文档，避免复用旧文档判定就绪。
  const firstSeq = await openMode("cloud");
  assert.equal(await ev("window.__pageSeq"), firstSeq, "首次打开应对应新 pageSeq");
  await waitText("尚未保存访问令牌", "页面 A 初始挂载");
  await setInput(0, "https://stale.example.test");
  const secondSeq = await openMode("cloud");
  assert.ok(secondSeq > firstSeq, "重复打开应递增 pageSeq");
  assert.equal(await ev("window.__pageSeq"), secondSeq, "必须命中新 pageSeq 文档");
  assert.equal(await ev("window.__inputInfo()[0].value === ''"), true, "新文档必须是全新挂载而非旧文档");
}

/* ------------------------------ 新增 22：窄屏 + 暗色复核 ------------------------------ */

async function testNarrowDarkLayout() {
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  try {
    await openCloudWithState(STATE_A);
    await ev('(() => { const root = document.getElementById("root"); root.dataset.theme = "dark"; root.style.colorScheme = "dark"; return true; })()');
    await setInput(0, "https://hub-b.example.test");
    await drain();
    const audit = await ev("window.__layoutAudit()");
    assert.equal(audit.vw, 390, "窄屏视口应为 390");
    assert.equal(audit.theme, "dark", "暗色主题应挂在根容器");
    assert.ok(audit.cards.length >= 3, "窄屏应渲染全部卡片");
    assert.ok(audit.docScrollWidth <= audit.vw + 1, "窄屏文档不得横向溢出");
    assert.ok(audit.bodyScrollWidth <= audit.vw + 1, "窄屏主体不得横向溢出");
    assert.ok(audit.hint && audit.hint.text.includes(DIRTY_HINT), "脏配置提示应可见");
    assert.ok(audit.hint.left >= -1 && audit.hint.right <= audit.vw + 1, "脏配置提示不得溢出视口");
    for (const card of audit.cards) {
      assert.ok(card.left >= -1 && card.right <= audit.vw + 1, "卡片必须位于窄屏视口内");
    }
    const interactive = audit.controls.filter((control) => control.width > 0 && control.height > 0);
    assert.ok(interactive.length >= 8, "窄屏主要控件应可见");
    for (const control of interactive) {
      assert.ok(control.left >= -1 && control.right <= audit.vw + 1, "控件不得超出窄屏视口");
    }
    if (cssLoaded) {
      assert.ok(audit.ink.includes("95.5%") || audit.ink.includes("0.955"), "暗色主题应应用 --ys-ink 暗色变量");
      assert.ok(audit.surface.includes("18.5%") || audit.surface.includes("0.185"), "暗色主题应应用 --ys-surface 暗色变量");
      assert.ok(audit.cards.every((card) => card.bg && card.bg !== "rgba(0, 0, 0, 0)" && card.color && card.bg !== card.color), "暗色卡片必须具有可区分的前景与背景色");
    } else {
      console.log("[4b4b-ui] 未找到已构建 CSS，窄屏暗色仅完成 DOM 与主题属性复核");
    }
  } finally {
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    try { await ev('document.getElementById("root").dataset.theme = "light"'); } catch { /* page may be gone */ }
  }
}

/* ------------------------------ 新增 23–30：P1-29 状态加载与跨中枢令牌防护 ------------------------------ */

async function testUnloadedStateBlocksSensitiveActionsAndRecovery() {
  await openMode("cloud");
  await waitText("尚未保存访问令牌", "等待初始桥接读取启动");
  assert.equal(await ev("window.__fake.counts().getState.calls"), 1, "初始应请求一次 getState");
  assert.equal((await buttonInfo("保存连接配置")).disabled, true, "状态未加载时保存按钮必须禁用");
  assert.equal((await buttonInfo("显示配对二维码")).disabled, true, "状态未加载时配对按钮必须禁用");
  assert.equal((await buttonInfo("切换到云端中枢")).disabled, true, "状态未加载时切云按钮必须禁用");
  assert.equal((await buttonInfo("立即备份云端到本地")).disabled, true, "状态未加载时镜像按钮必须禁用");
  const switchLoading = await ev("window.__switchInfo()");
  assert.ok(switchLoading && switchLoading.disabled === true, "状态未加载时镜像选项必须禁用");
  assert.equal(await ev("window.__forceClickText('保存连接配置')"), true, "保存按钮存在");
  assert.equal(await ev("window.__forceClickText('显示配对二维码')"), true, "配对按钮存在");
  assert.equal(await ev("window.__forceClickText('切换到云端中枢')"), true, "切云按钮存在");
  assert.equal(await ev("window.__forceClickText('立即备份云端到本地')"), true, "镜像按钮存在");
  await drain();
  assert.equal(
    await ev("window.__fake.counts().saveConfig.calls === 0 && window.__fake.counts().getPairing.calls === 0 && window.__fake.counts().setMode.calls === 0 && window.__fake.counts().mirrorNow.calls === 0"),
    true,
    "状态未知时所有敏感写操作必须零调用",
  );
  assert.equal(await ev("window.__clickText('重试读取连接状态')"), true, "未加载时提供安全重试读取入口");
  await pollUntil(
    () => ev("window.__fake.counts().getState.pending === 2 && window.__fake.pendingIds('getState').length === 2"),
    Boolean, 5000, "重试读取产生第二个 getState 请求",
  );
  const stateIds = await ev("window.__fake.pendingIds('getState')");
  assert.equal(await ev(`window.__fake.respondById("getState", ${stateIds[0]}, ${JSON.stringify(STATE_B)})`), true, "释放过期首个读取响应");
  await drain();
  assert.equal(await ev("window.__inputInfo()[0].value === '' && window.__fake.pendingIds('getState').length === 1"), true, "过期首个状态响应不得生效");
  assert.equal(await ev(`window.__fake.respondById("getState", ${stateIds[1]}, ${JSON.stringify(STATE_A)})`), true, "释放重试读取响应");
  await waitText("访问令牌由系统凭据库加密保存", "重试后状态落地");
  assert.equal((await buttonInfo("保存连接配置")).disabled, false, "状态加载后保存恢复可用");
  assert.equal((await buttonInfo("显示配对二维码")).disabled, false, "状态加载后配对恢复可用");
  assert.equal((await buttonInfo("切换到云端中枢")).disabled, false, "状态加载后切云恢复可用");
  assert.equal((await buttonInfo("立即备份云端到本地")).disabled, false, "状态加载后镜像恢复可用");
}

async function testStateLoadFailureShowsRetryAndKeepsDraftProtection() {
  await openMode("cloud");
  await waitText("尚未保存访问令牌", "等待初始桥接读取启动");
  await ev('window.__fake.fail("getState", "mock-state-fail")');
  await pollUntil(
    () => ev("(document.body.textContent || '').includes(" + JSON.stringify(STATE_LOAD_ERROR_PREFIX + "mock-state-fail") + ")"),
    Boolean, 3000, "加载失败错误提示",
  );
  assert.equal((await buttonInfo("保存连接配置")).disabled, true, "加载失败时保存按钮必须禁用");
  await setInput(0, STATE_B.hubUrl);
  await drain();
  assert.equal(await ev("window.__forceClickText('保存连接配置')"), true, "保存按钮存在");
  await drain();
  assert.equal(await ev("window.__fake.counts().saveConfig.calls === 0"), true, "加载失败时强制保存不得调用 saveConfig");
  assert.equal(await ev("window.__clickText('重试读取连接状态')"), true, "加载失败提供重试入口");
  await pollUntil(() => ev("window.__fake.counts().getState.pending === 1"), Boolean, 5000, "重试读取请求");
  await ev(`window.__fake.respond("getState", ${JSON.stringify(STATE_A)})`);
  await waitText("访问令牌由系统凭据库加密保存", "重试后状态落地");
  assert.equal(await ev("window.__inputInfo()[0].value === " + JSON.stringify(STATE_B.hubUrl)), true, "重试加载不得覆盖已编辑地址草稿");
  assert.equal(await ev("document.body.textContent.includes(" + JSON.stringify(CROSS_HUB_HINT) + ")"), true, "草稿相对已保存 A 跨中枢时必须提示需新令牌");
  assert.equal((await buttonInfo("保存连接配置")).disabled, true, "重试加载后跨中枢草稿仍阻断保存");
  assert.equal(await ev("window.__forceClickText('保存连接配置')"), true, "保存按钮存在");
  await drain();
  assert.equal(await ev("window.__fake.counts().saveConfig.calls === 0"), true, "重试加载后跨中枢无令牌仍零 saveConfig");
  await setInput(0, STATE_A.hubUrl);
  await drain();
  assert.equal((await buttonInfo("保存连接配置")).disabled, false, "草稿恢复已保存 A 后保存恢复可用");
  assert.equal((await buttonInfo("显示配对二维码")).disabled, false, "草稿恢复已保存 A 后配对恢复可用");
}

async function testEquivalentHubAddressKeepsTokenOnSave() {
  await openCloudWithState(STATE_A);
  await setInput(0, "  HTTPS://HUB-A.EXAMPLE.TEST/  ");
  await drain();
  assert.equal((await buttonInfo("显示配对二维码")).disabled, false, "等价地址不得阻断配对");
  assert.equal((await buttonInfo("切换到云端中枢")).disabled, false, "等价地址不得阻断切云");
  assert.equal((await buttonInfo("立即备份云端到本地")).disabled, false, "等价地址不得阻断镜像");
  assert.equal(await ev("document.body.textContent.includes(" + JSON.stringify(CROSS_HUB_HINT) + ") === false"), true, "等价地址不得显示跨中枢需新令牌提示");
  assert.equal((await buttonInfo("保存连接配置")).disabled, false, "等价地址保存按钮可用");
  assert.equal(await ev("window.__clickText('保存连接配置')"), true, "等价地址保存入口");
  await pollUntil(() => ev("window.__fake.counts().saveConfig.pending === 1"), Boolean, 5000, "等价地址保存请求");
  assert.equal(
    await ev("window.__fake.callsOf('saveConfig')[0].hubUrl === 'https://hub-a.example.test' && !('token' in window.__fake.callsOf('saveConfig')[0]) && Object.keys(window.__fake.callsOf('saveConfig')[0]).join(',') === 'hubUrl'"),
    true,
    "等价地址应按生产语义规范化保存且不发送令牌字段",
  );
  await ev(`window.__fake.respond("saveConfig", { ok: true, state: ${JSON.stringify({ ...STATE_A, hubUrl: "https://hub-a.example.test", hasToken: true })} })`);
  await pollUntil(() => ev("window.__inputInfo()[0].value === 'https://hub-a.example.test' && window.__inputInfo()[1].value === ''"), Boolean, 5000, "等价地址保存完成规范化回写");
  assert.equal((await buttonInfo("显示配对二维码")).disabled, false, "等价地址保存后配对仍可用");
  assert.equal(await ev("document.body.textContent.includes(" + JSON.stringify(DIRTY_HINT) + ") === false"), true, "等价地址保存后无脏提示");
}

async function assertCrossHubRequiresNewToken(variantUrl, normalized, label) {
  await openCloudWithState(STATE_A);
  await setInput(0, variantUrl);
  await drain();
  assert.equal((await buttonInfo("显示配对二维码")).disabled, true, label + "：跨中枢地址草稿应禁用配对");
  assert.equal((await buttonInfo("切换到云端中枢")).disabled, true, label + "：跨中枢地址草稿应禁用切云");
  assert.equal((await buttonInfo("立即备份云端到本地")).disabled, true, label + "：跨中枢地址草稿应禁用镜像");
  assert.equal((await buttonInfo("保存连接配置")).disabled, true, label + "：跨中枢未提供新令牌时保存按钮必须禁用");
  assert.equal((await ev("window.__text()")).includes(CROSS_HUB_HINT), true, label + "：应显示跨中枢需新令牌提示");
  assert.equal(await ev("window.__forceClickText('保存连接配置')"), true, label + "：保存按钮存在");
  await drain();
  assert.equal(await ev("window.__fake.counts().saveConfig.calls === 0"), true, label + "：跨中枢无令牌时零 saveConfig");
  await setInput(1, "   ");
  await drain();
  assert.equal((await buttonInfo("保存连接配置")).disabled, true, label + "：空白令牌等同空并保持保存禁用");
  assert.equal(await ev("window.__forceClickText('保存连接配置')"), true, label + "：保存按钮存在");
  await drain();
  assert.equal(await ev("window.__fake.counts().saveConfig.calls === 0"), true, label + "：空白令牌时零 saveConfig");
  await setInput(1, "mock-token-new");
  await drain();
  assert.equal((await buttonInfo("保存连接配置")).disabled, false, label + "：显式新令牌后保存恢复可用");
  assert.equal(await ev("window.__clickText('保存连接配置')"), true, label + "：显式令牌保存入口");
  await pollUntil(() => ev("window.__fake.counts().saveConfig.pending === 1"), Boolean, 5000, label + "：显式令牌保存请求");
  assert.equal(
    await ev(`window.__fake.callsOf('saveConfig')[0].hubUrl === ${JSON.stringify(normalized)} && window.__fake.callsOf('saveConfig')[0].token === 'mock-token-new' && Object.keys(window.__fake.callsOf('saveConfig')[0]).sort().join(',') === 'hubUrl,token'`),
    true,
    label + "：提交规范化新地址与新令牌",
  );
  const successState = { ...STATE_A, hubUrl: normalized, hasToken: true };
  await ev(`window.__fake.respond("saveConfig", { ok: true, state: ${JSON.stringify(successState)} })`);
  await pollUntil(() => ev("window.__inputInfo()[1].value === '' && window.__inputInfo()[0].disabled === false"), Boolean, 5000, label + "：保存成功清空令牌草稿");
  assert.equal((await buttonInfo("显示配对二维码")).disabled, false, label + "：保存成功后解除阻断");
  assert.equal(await ev("document.body.textContent.includes(" + JSON.stringify(CROSS_HUB_HINT) + ") === false"), true, label + "：保存成功后清除跨中枢提示");
}

async function testProtocolChangeRequiresNewToken() {
  await assertCrossHubRequiresNewToken("http://hub-a.example.test", "http://hub-a.example.test", "协议变化");
}

async function testHostChangeRequiresNewToken() {
  await assertCrossHubRequiresNewToken("https://hub-c.example.test", "https://hub-c.example.test", "主机变化");
}

async function testPortChangeRequiresNewToken() {
  await assertCrossHubRequiresNewToken("https://hub-a.example.test:8443", "https://hub-a.example.test:8443", "端口变化");
}

async function testPathChangeRequiresNewToken() {
  await assertCrossHubRequiresNewToken("https://hub-a.example.test/other///", "https://hub-a.example.test/other", "路径变化");
}

async function testCrossHubExplicitTokenFailureRetryAndUnlock() {
  await openCloudWithState(STATE_A);
  await setInput(0, STATE_B.hubUrl);
  await setInput(1, "   ");
  await drain();
  assert.equal((await buttonInfo("保存连接配置")).disabled, true, "空白令牌时保存禁用");
  assert.equal(await ev("window.__forceClickText('保存连接配置')"), true, "保存按钮存在");
  await drain();
  assert.equal(await ev("window.__fake.counts().saveConfig.calls === 0"), true, "空白令牌阻断零 saveConfig");
  await setInput(1, "mock-token-new-b");
  await drain();
  assert.equal((await buttonInfo("保存连接配置")).disabled, false, "显式新令牌后保存可用");
  assert.equal(await ev("window.__clickText('保存连接配置')"), true, "首次保存入口");
  await pollUntil(() => ev("window.__fake.counts().saveConfig.pending === 1"), Boolean, 5000, "首次保存请求");
  assert.equal(await ev("window.__fake.callsOf('saveConfig')[0].hubUrl === " + JSON.stringify(STATE_B.hubUrl) + " && window.__fake.callsOf('saveConfig')[0].token === 'mock-token-new-b'"), true, "首次保存携带新地址与新令牌");
  await ev('window.__fake.respond("saveConfig", { ok: false, error: "mock-cross-save-fail" })');
  await pollUntil(() => ev("window.__inputInfo()[0].disabled === false"), Boolean, 5000, "保存失败解锁");
  assert.equal(await ev("window.__inputInfo()[0].value === " + JSON.stringify(STATE_B.hubUrl) + " && window.__inputInfo()[1].value === 'mock-token-new-b'"), true, "跨中枢保存失败保留地址与令牌草稿");
  assert.equal(await ev("document.body.textContent.includes('mock-cross-save-fail')"), true, "跨中枢保存失败提示可见");
  assert.equal((await buttonInfo("保存连接配置")).disabled, false, "失败后可重试保存");
  assert.equal((await buttonInfo("显示配对二维码")).disabled, true, "失败后仍阻断配对");
  assert.equal((await buttonInfo("切换到云端中枢")).disabled, true, "失败后仍阻断切云");
  assert.equal((await buttonInfo("立即备份云端到本地")).disabled, true, "失败后仍阻断镜像");
  assert.equal(await ev("window.__clickText('保存连接配置')"), true, "重试保存入口");
  await pollUntil(() => ev("window.__fake.counts().saveConfig.pending === 1"), Boolean, 5000, "重试保存请求");
  assert.equal(await ev("window.__fake.counts().saveConfig.calls === 2"), true, "重试发起第二次保存");
  await ev(`window.__fake.respond("saveConfig", { ok: true, state: ${JSON.stringify(STATE_B)} })`);
  await pollUntil(() => ev("window.__inputInfo()[1].value === '' && window.__inputInfo()[0].disabled === false"), Boolean, 5000, "重试保存成功");
  assert.equal((await buttonInfo("显示配对二维码")).disabled, false, "保存成功后解除配对阻断");
  assert.equal(await ev("window.__clickText('显示配对二维码')"), true, "保存 B 后配对入口");
  await pollUntil(() => ev("window.__fake.counts().getPairing.pending === 1"), Boolean, 5000, "保存 B 后配对请求");
  await ev(`window.__fake.respond("getPairing", { ok: true, pairing: ${JSON.stringify(PAIR_B)} })`);
  await pollUntil(() => ev("!!document.querySelector('[data-testid=\"pairing-string\"]')"), Boolean, 5000, "保存 B 后配对挂载");
  assert.equal(await ev("!!document.querySelector('[data-testid=\"pairing-qr\"]')"), true, "保存 B 后二维码存在");
  assert.equal(await ev(`window.__pairing().text !== ${JSON.stringify(PAIR_B)} && !window.__pairing().body.includes(${JSON.stringify(PAIR_B)})`), true, "保存 B 后配对默认遮罩");
}

/* ------------------------------ 新增 31–32：普通镜像选项不受未保存地址影响 ------------------------------ */

async function testAutoMirrorOptionExcludesUnsavedAddress() {
  await openCloudWithState(STATE_A);
  await setInput(0, STATE_B.hubUrl);
  await drain();
  assert.equal((await buttonInfo("保存连接配置")).disabled, true, "跨中枢草稿下连接保存被阻断");
  assert.equal(await ev("window.__clickSwitch()"), true, "自动镜像开关可操作");
  await pollUntil(() => ev("window.__fake.counts().saveConfig.pending === 1"), Boolean, 5000, "选项保存请求");
  assert.equal(
    await ev("Object.keys(window.__fake.callsOf('saveConfig')[0]).join(',') === 'autoMirrorOnStartup' && window.__fake.callsOf('saveConfig')[0].autoMirrorOnStartup === false"),
    true,
    "普通镜像选项保存不得携带未保存地址或令牌",
  );
  assert.equal((await ev("window.__switchInfo()")).disabled, true, "选项保存在途禁用开关");
  await ev(`window.__fake.respond("saveConfig", { ok: true, state: ${JSON.stringify({ ...STATE_A, autoMirrorOnStartup: false })} })`);
  await pollUntil(() => ev("window.__switchInfo().checked === 'false' && window.__switchInfo().disabled === false"), Boolean, 5000, "选项保存完成");
  assert.equal(await ev("window.__inputInfo()[0].value === " + JSON.stringify(STATE_B.hubUrl)), true, "选项保存不得覆盖未保存地址草稿");
  assert.equal((await buttonInfo("显示配对二维码")).disabled, true, "选项保存后配对阻断仍在");
  assert.equal((await buttonInfo("保存连接配置")).disabled, true, "选项保存后跨中枢保存阻断仍在");
  assert.equal(await ev("document.body.textContent.includes(" + JSON.stringify(CROSS_HUB_HINT) + ")"), true, "选项保存后跨中枢提示仍在");
}

async function testMirrorKeepCountOptionExcludesUnsavedAddress() {
  await openCloudWithState(STATE_A);
  await setInput(0, STATE_B.hubUrl);
  await drain();
  assert.equal((await ev("window.__selectInfo()")).value, "14", "初始保留份数为 14");
  assert.equal(await ev("window.__setSelect('7')"), true, "修改保留份数");
  await pollUntil(() => ev("window.__fake.counts().saveConfig.pending === 1"), Boolean, 5000, "保留份数选项保存请求");
  assert.equal(
    await ev("Object.keys(window.__fake.callsOf('saveConfig')[0]).join(',') === 'mirrorKeepCount' && window.__fake.callsOf('saveConfig')[0].mirrorKeepCount === 7"),
    true,
    "普通保留份数保存不得携带未保存地址或令牌",
  );
  assert.equal((await ev("window.__selectInfo()")).disabled, true, "选项保存在途禁用选择");
  await ev(`window.__fake.respond("saveConfig", { ok: true, state: ${JSON.stringify({ ...STATE_A, mirrorKeepCount: 7 })} })`);
  await pollUntil(() => ev("window.__selectInfo().value === '7' && window.__selectInfo().disabled === false"), Boolean, 5000, "保留份数保存完成");
  assert.equal(await ev("window.__inputInfo()[0].value === " + JSON.stringify(STATE_B.hubUrl)), true, "保留份数保存不得覆盖未保存地址草稿");
  assert.equal((await buttonInfo("显示配对二维码")).disabled, true, "保留份数保存后配对阻断仍在");
  assert.equal((await buttonInfo("保存连接配置")).disabled, true, "保留份数保存后跨中枢保存阻断仍在");
}

/* ------------------------------ 新增 33–36：P2-11 冲突详情严格校验 ------------------------------ */

async function openConflictWithSingle(item = CONFLICT_A) {
  await waitConflictReady();
  const id = (await ev("window.__fake.pendingIds()"))[0];
  await resolvePendingFetch(id, 200, { items: [item] });
  await waitText(item.id, "冲突列表渲染");
}

async function assertDetailRejected(payload, label, waitMs = 2500) {
  await openConflictWithSingle(CONFLICT_A);
  assert.equal(await ev("window.__clickText(null, '查看与解决')"), true, label + "：详情入口存在");
  await pollUntil(() => ev("window.__fake.pendingIds().length === 1"), Boolean, 5000, label + "：详情请求挂起");
  const detailId = (await ev("window.__fake.pendingIds()"))[0];
  await resolvePendingFetch(detailId, 200, payload);
  await pollUntil(
    () => ev("!!document.querySelector('[data-testid=\"detail-load-error\"]') && (document.body.textContent || '').includes(" + JSON.stringify(DETAIL_FORMAT_ERROR) + ")"),
    Boolean, waitMs, label + "：非法详情错误提示",
  );
  assert.equal(await ev("document.querySelectorAll('[role=\"dialog\"]').length === 0"), true, label + "：不得出现可操作弹窗");
  assert.equal(await ev("(document.body.textContent || '').includes(" + JSON.stringify(CONFLICT_A.id) + ")"), true, label + "：必须保留列表");
  assert.equal(await ev("window.__fake.requestLog().filter((r) => r.method === 'POST' && r.url.includes('/resolve')).length === 0"), true, label + "：必须零解决 POST");
  assert.equal(await ev("(window.__errs || []).length === 0"), true, label + "：不得出现未捕获页面异常");
}

async function testConflictDetailMergeConflictsNullRejectedAndRetry() {
  await openConflictWithSingle(CONFLICT_A);
  assert.equal(await ev("window.__clickText(null, '查看与解决')"), true, "详情入口存在");
  await pollUntil(() => ev("window.__fake.pendingIds().length === 1"), Boolean, 5000, "详情请求挂起");
  const detailId = (await ev("window.__fake.pendingIds()"))[0];
  await resolvePendingFetch(detailId, 200, detailPayload(CONFLICT_A, { mergeConflicts: [null] }));
  await pollUntil(
    () => ev("!!document.querySelector('[data-testid=\"detail-load-error\"]') && (document.body.textContent || '').includes(" + JSON.stringify(DETAIL_FORMAT_ERROR) + ")"),
    Boolean, 2500, "mergeConflicts:[null] 必须明确失败",
  );
  assert.equal(await ev("document.querySelectorAll('[role=\"dialog\"]').length === 0"), true, "非法详情不得出现可操作弹窗");
  assert.equal(await ev("(document.body.textContent || '').includes(" + JSON.stringify(CONFLICT_A.id) + ")"), true, "非法详情必须保留列表");
  assert.equal(await ev("window.__fake.requestLog().filter((r) => r.method === 'POST' && r.url.includes('/resolve')).length === 0"), true, "非法详情零解决 POST");
  assert.equal(await ev("(window.__errs || []).length === 0"), true, "非法详情不得产生未捕获异常");
  assert.equal(await ev("window.__clickText('[data-testid=\"detail-load-error\"]', '重试')"), true, "详情失败提供重试入口");
  await pollUntil(() => ev("window.__fake.pendingIds().length === 1"), Boolean, 5000, "详情重试请求");
  const retryId = (await ev("window.__fake.pendingIds()"))[0];
  await resolvePendingFetch(retryId, 200, detailPayload(CONFLICT_A));
  await pollUntil(
    () => ev("!!document.querySelector('[role=\"dialog\"]') && (document.body.textContent || '').includes('合并预览') && !document.querySelector('[data-testid=\"detail-load-error\"]')"),
    Boolean, 5000, "详情重试恢复打开",
  );
  assert.equal(await ev("(window.__errs || []).length === 0"), true, "重试恢复后无页面异常");
}

async function testConflictDetailVersionAndPreviewTypesRejected() {
  const variants = [
    ["版本 base 为数组", detailPayload(CONFLICT_A, { base: [] })],
    ["版本 local updatedAt 非字符串", detailPayload(CONFLICT_A, { local: { updatedAt: 123, hash: "h1", struct: "local-struct" } })],
    ["版本 remote 为 null", detailPayload(CONFLICT_A, { remote: null })],
    ["mergePreview 非字符串", detailPayload(CONFLICT_A, { mergePreview: 123 })],
    ["mergePreview 为 null", detailPayload(CONFLICT_A, { mergePreview: null })],
    ["详情 id 与列表身份不一致", detailPayload(CONFLICT_A, { id: "mock-other-id" })],
    ["详情 decision 与列表身份不一致", detailPayload(CONFLICT_A, { decision: "conflict-delete" })],
  ];
  for (const [label, payload] of variants) {
    await assertDetailRejected(payload, label);
  }
}

async function testConflictDetailMergeConflictItemsRejected() {
  const variants = [
    ["mergeConflicts 为对象", detailPayload(CONFLICT_A, { mergeConflicts: {} })],
    ["mergeConflicts 含 null", detailPayload(CONFLICT_A, { mergeConflicts: [null] })],
    ["mergeConflicts 含非对象", detailPayload(CONFLICT_A, { mergeConflicts: ["bad"] })],
    ["mergeConflicts 未知类型", detailPayload(CONFLICT_A, { mergeConflicts: [{ type: "unknown", base: "b", local: "l", remote: "r" }] })],
    ["field 冲突缺 field", detailPayload(CONFLICT_A, { mergeConflicts: [{ type: "field", base: "b", local: "l", remote: "r" }] })],
    ["paragraph index 非数字", detailPayload(CONFLICT_A, { mergeConflicts: [{ type: "paragraph", index: "1", base: "b", local: "l", remote: "r" }] })],
    ["field 冲突 base 非字符串", detailPayload(CONFLICT_A, { mergeConflicts: [{ type: "field", field: "title", base: 1, local: "l", remote: "r" }] })],
  ];
  for (const [label, payload] of variants) {
    await assertDetailRejected(payload, label);
  }
  await openConflictWithSingle(CONFLICT_A);
  assert.equal(await ev("window.__clickText(null, '查看与解决')"), true, "合法混合明细详情入口");
  await pollUntil(() => ev("window.__fake.pendingIds().length === 1"), Boolean, 5000, "合法明细详情请求");
  const id = (await ev("window.__fake.pendingIds()"))[0];
  await resolvePendingFetch(id, 200, detailPayload(CONFLICT_A, {
    mergeConflicts: [
      { type: "field", field: "title", base: "b", local: "l", remote: "r" },
      { type: "paragraph", index: 0, base: "b", local: "l", remote: "r" },
      { type: "delete-edit", index: 1, base: "b", local: "l", remote: "r" },
    ],
  }));
  await pollUntil(
    () => ev("!!document.querySelector('[role=\"dialog\"]') && (document.body.textContent || '').includes('字段冲突') && (document.body.textContent || '').includes('段落冲突 #1') && (document.body.textContent || '').includes('删除-编辑冲突')"),
    Boolean, 5000, "合法合并冲突明细正常渲染",
  );
  assert.equal(await ev("(window.__errs || []).length === 0"), true, "合法详情渲染无页面异常");
}

async function testConflictDeleteDetailOptionalFieldsRender() {
  await openConflictWithSingle(CONFLICT_B);
  assert.equal(await ev("window.__clickText(null, '查看与解决')"), true, "删除冲突详情入口");
  await pollUntil(() => ev("window.__fake.pendingIds().length === 1"), Boolean, 5000, "删除冲突详情请求");
  const id = (await ev("window.__fake.pendingIds()"))[0];
  await resolvePendingFetch(id, 200, {
    key: "mock-key-b",
    kind: "chapter",
    id: "mock-chapter-b",
    novelId: "mock-novel-a",
    decision: "conflict-delete",
    at: CONFLICT_B.at,
    base: { updatedAt: "base", hash: "h0", struct: "base-struct" },
    remote: { updatedAt: "remote", hash: "h2", struct: "remote-struct" },
  });
  await pollUntil(
    () => ev("!!document.querySelector('[role=\"dialog\"]') && (document.body.textContent || '').includes('缺席（已删除）') && (document.body.textContent || '').includes('基线版本')"),
    Boolean, 5000, "删除冲突可选字段缺失正常渲染",
  );
  const text = await ev("document.body.textContent || ''");
  assert.ok(text.includes("远端版本"), "删除冲突应渲染远端版本");
  assert.ok(!text.includes("合并预览"), "无 mergePreview 的删除冲突不得渲染合并预览");
  assert.ok(!text.includes("冲突明细"), "无 mergeConflicts 的删除冲突不得渲染冲突明细");
  assert.equal(await ev("window.__clickText('[role=\"dialog\"]', '保留本地')"), true, "删除冲突可保留本地");
  assert.equal(await ev("window.__clickText('[role=\"dialog\"]', '保留远端')"), true, "删除冲突可保留远端");
  assert.equal(await ev("window.__clickText('[role=\"dialog\"]', '采用合并结果')"), false, "无合并预览不得显示采用合并结果");
  assert.equal(await ev("window.__clickText('[role=\"dialog\"]', '远端存为副本')"), false, "无远端正文不得显示远端存为副本");
  assert.equal(await ev("window.__fake.requestLog().filter((r) => r.method === 'POST' && r.url.includes('/resolve')).length === 0"), true, "仅打开详情不得产生解决 POST");
  assert.equal(await ev("(window.__errs || []).length === 0"), true, "删除冲突正常渲染无页面异常");
}

/* ------------------------------ 新增 37–41：P2-12 配对串校验与真实乱序 ------------------------------ */

async function openPairingPanelAndRespond(pairingValue) {
  assert.equal(await ev("window.__clickText('显示配对二维码')"), true, "配对入口存在");
  await pollUntil(() => ev("window.__fake.counts().getPairing.pending === 1"), Boolean, 5000, "配对请求挂起");
  await ev(`window.__fake.respond("getPairing", { ok: true, pairing: ${JSON.stringify(pairingValue)} })`);
}

async function assertNoPairingArtifacts(label) {
  assert.equal(await ev("window.__pairing().panel"), false, label + "：不得渲染配对串");
  assert.equal(await ev("!!document.querySelector('[data-testid=\"pairing-qr\"]')"), false, label + "：不得生成二维码");
  assert.equal((await buttonInfo("显示配对串")).exists, false, label + "：不得提供显示配对串入口");
  assert.equal((await buttonInfo("复制配对口令")).exists, false, label + "：不得提供复制配对入口");
  assert.equal(await ev("window.__copied === null"), true, label + "：不得写入剪贴板");
}

async function testInvalidPairingStringRejectedAndRetryable() {
  await openCloudWithState(STATE_A);
  // 先拿到并显示一份有效配对，再收起重开收到非法串：不得残留旧串、旧码或可操作入口。
  await openPairingPanelAndRespond(PAIR_STALE);
  await pollUntil(() => ev("!!document.querySelector('[data-testid=\"pairing-string\"]')"), Boolean, 5000, "旧的临时有效配对挂载");
  assert.equal(await ev("window.__clickText('显示配对串')"), true, "显示旧配对串");
  assert.equal(await ev(`window.__pairing().text === ${JSON.stringify(PAIR_STALE)}`), true, "旧配对串显示明确");
  assert.equal(await ev("window.__clickText('收起配对二维码')"), true, "收起旧配对");
  await pollUntil(() => ev("!document.querySelector('[data-testid=\"pairing-string\"]')"), Boolean, 5000, "收起后旧配对清理");
  assert.equal(await ev("window.__clickText('显示配对二维码')"), true, "重开配对入口");
  await pollUntil(() => ev("window.__fake.counts().getPairing.pending === 1"), Boolean, 5000, "重开配对请求挂起");
  await ev(`window.__fake.respond("getPairing", { ok: true, pairing: ${JSON.stringify(PAIR_INVALID)} })`);
  await waitText(PAIRING_INVALID_ERROR, "无效配对串拒绝提示");
  await assertNoPairingArtifacts("无效配对串");
  assert.equal(await ev("window.__pairing().body.includes(" + JSON.stringify(PAIR_INVALID) + ") === false"), true, "无效配对串内容不得进入 DOM");
  assert.equal(await ev("window.__pairing().body.includes(" + JSON.stringify(PAIR_STALE) + ") === false"), true, "旧有效配对串不得残留 DOM");
  assert.equal(await ev("(window.__errs || []).length === 0"), true, "无效配对串不得产生页面异常");
  assert.equal(await ev("window.__clickText('收起配对二维码')"), true, "失败后收起入口");
  await openPairingPanelAndRespond(PAIR_A);
  await pollUntil(() => ev("!!document.querySelector('[data-testid=\"pairing-string\"]')"), Boolean, 5000, "无效后重试有效配对挂载");
  assert.equal(await ev("!!document.querySelector('[data-testid=\"pairing-qr\"]')"), true, "重试后二维码存在");
  assert.equal(await ev(`window.__pairing().text !== ${JSON.stringify(PAIR_A)} && !window.__pairing().body.includes(${JSON.stringify(PAIR_A)})`), true, "重试后默认遮罩");
  assert.equal(await ev("window.__clickText('显示配对串')"), true, "重试后显式显示配对串");
  assert.equal(await ev(`window.__pairing().text === ${JSON.stringify(PAIR_A)}`), true, "重试后可见有效配对串");
  assert.equal(await ev("window.__clickText('复制配对口令')"), true, "重试后复制入口");
  await pollUntil(() => ev(`window.__copied === ${JSON.stringify(PAIR_A)}`), Boolean, 5000, "重试后复制有效配对串");
}

async function testPairingForDifferentHubRejectedAndRetryable() {
  await openCloudWithState(STATE_A);
  await openPairingPanelAndRespond(PAIR_OTHER_HUB);
  await waitText(PAIRING_INVALID_ERROR, "地址不符配对串拒绝提示");
  await assertNoPairingArtifacts("地址不符配对串");
  assert.equal(await ev("window.__pairing().body.includes(" + JSON.stringify(PAIR_OTHER_HUB) + ") === false"), true, "地址不符配对串内容不得进入 DOM");
  assert.equal(await ev("(window.__errs || []).length === 0"), true, "地址不符配对串不得产生页面异常");
  assert.equal(await ev("window.__clickText('收起配对二维码')"), true, "地址不符后收起入口");
  await openPairingPanelAndRespond(PAIR_A);
  await pollUntil(() => ev("!!document.querySelector('[data-testid=\"pairing-string\"]')"), Boolean, 5000, "地址不符后重试有效配对挂载");
  assert.equal(await ev("!!document.querySelector('[data-testid=\"pairing-qr\"]')"), true, "地址不符重试后二维码存在");
  assert.equal(await ev("window.__clickText('显示配对串')"), true, "地址不符重试后显示入口");
  assert.equal(await ev(`window.__pairing().text === ${JSON.stringify(PAIR_A)}`), true, "地址不符重试后显示正确配对串");
  assert.equal(await ev("window.__clickText('复制配对口令')"), true, "地址不符重试后复制入口");
  await pollUntil(() => ev(`window.__copied === ${JSON.stringify(PAIR_A)}`), Boolean, 5000, "地址不符重试后复制正确");
}

async function testValidSameHubPairingMaskShowCopyAndQr() {
  assert.equal(decodePairing(PAIR_A_EQUIV)?.url === "https://hub-a.example.test/", true, "夹具应由生产 encodePairing 生成有效等价地址配对串");
  await openCloudWithState(STATE_A);
  await openPairingPanelAndRespond(PAIR_A_EQUIV);
  await pollUntil(() => ev("!!document.querySelector('[data-testid=\"pairing-string\"]')"), Boolean, 5000, "等价同中枢有效配对挂载");
  assert.equal(await ev("!!document.querySelector('[data-testid=\"pairing-qr\"]')"), true, "有效同中枢配对应生成二维码");
  assert.equal(await ev(`window.__pairing().text !== ${JSON.stringify(PAIR_A_EQUIV)} && !window.__pairing().body.includes(${JSON.stringify(PAIR_A_EQUIV)})`), true, "有效同中枢配对默认遮罩");
  assert.equal(await ev("window.__clickText('显示配对串')"), true, "有效同中枢配对显示入口");
  assert.equal(await ev(`window.__pairing().text === ${JSON.stringify(PAIR_A_EQUIV)}`), true, "有效同中枢配对显式查看正确");
  assert.equal(await ev("window.__clickText('隐藏配对串')"), true, "有效同中枢配对隐藏入口");
  assert.equal(await ev(`window.__pairing().text !== ${JSON.stringify(PAIR_A_EQUIV)} && !window.__pairing().body.includes(${JSON.stringify(PAIR_A_EQUIV)})`), true, "有效同中枢配对再次隐藏");
  assert.equal(await ev("window.__clickText('复制配对口令')"), true, "有效同中枢配对复制入口");
  await pollUntil(() => ev(`window.__copied === ${JSON.stringify(PAIR_A_EQUIV)}`), Boolean, 5000, "有效同中枢配对复制正确");
  assert.equal(await ev("(window.__errs || []).length === 0"), true, "有效同中枢配对无页面异常");
}

async function setupTwoPendingPairingRequests() {
  await openCloudWithState(STATE_A);
  assert.equal(await ev("window.__clickText('显示配对二维码')"), true, "首次配对入口");
  await pollUntil(() => ev("window.__fake.counts().getPairing.pending === 1"), Boolean, 5000, "第一配对请求挂起");
  assert.equal(await ev("window.__clickText('收起配对二维码')"), true, "第一请求挂起时收起");
  assert.equal(await ev("window.__clickText('显示配对二维码')"), true, "重开产生第二请求");
  await pollUntil(
    () => ev("window.__fake.pendingIds('getPairing').length === 2 && window.__fake.counts().getPairing.pending === 2"),
    Boolean, 5000, "两个配对请求并发挂起",
  );
  const ids = await ev("window.__fake.pendingIds('getPairing')");
  assert.equal(ids.length, 2, "应有两个独立配对请求");
  return { olderId: ids[0], newerId: ids[1] };
}

async function testPairingOutOfOrderNewFirst() {
  const { olderId, newerId } = await setupTwoPendingPairingRequests();
  assert.equal(await ev(`window.__fake.respondById("getPairing", ${newerId}, { ok: true, pairing: ${JSON.stringify(PAIR_A2)} })`), true, "先释放较新请求");
  await pollUntil(() => ev("!!document.querySelector('[data-testid=\"pairing-string\"]')"), Boolean, 5000, "较新请求配对挂载");
  assert.equal(await ev("!!document.querySelector('[data-testid=\"pairing-qr\"]')"), true, "较新请求二维码存在");
  assert.equal(await ev(`window.__pairing().text !== ${JSON.stringify(PAIR_A2)} && !window.__pairing().body.includes(${JSON.stringify(PAIR_A2)})`), true, "较新请求配对默认遮罩");
  assert.equal(await ev(`window.__fake.respondById("getPairing", ${olderId}, { ok: true, pairing: ${JSON.stringify(PAIR_STALE)} })`), true, "晚释放较旧请求");
  await drain();
  assert.equal(await ev(`window.__pairing().body.includes(${JSON.stringify(PAIR_STALE)}) === false`), true, "较旧迟到配对不得进入 DOM");
  assert.equal(await ev("window.__clickText('显示配对串')"), true, "查看最终有效配对串");
  assert.equal(await ev(`window.__pairing().text === ${JSON.stringify(PAIR_A2)}`), true, "最终有效身份应为较新请求");
  assert.equal(await ev("window.__clickText('复制配对口令')"), true, "复制最终有效配对");
  await pollUntil(() => ev(`window.__copied === ${JSON.stringify(PAIR_A2)}`), Boolean, 5000, "复制内容为较新请求配对");
  assert.equal(await ev("!!document.querySelector('[data-testid=\"pairing-qr\"]')"), true, "最终二维码仍存在");
  assert.equal(await ev("(window.__errs || []).length === 0"), true, "先新后旧乱序无页面异常");
}

async function testPairingOutOfOrderOldFirst() {
  const { olderId, newerId } = await setupTwoPendingPairingRequests();
  assert.equal(await ev(`window.__fake.respondById("getPairing", ${olderId}, { ok: true, pairing: ${JSON.stringify(PAIR_STALE)} })`), true, "先释放较旧请求");
  await drain();
  assert.equal(await ev("window.__pairing().panel"), false, "较旧迟到响应不得显示配对");
  assert.equal(await ev("!!document.querySelector('[data-testid=\"pairing-qr\"]')"), false, "较旧迟到响应不得生成二维码");
  assert.equal(await ev("window.__fake.counts().getPairing.pending === 1"), true, "较新请求仍在途");
  assert.equal(await ev(`window.__fake.respondById("getPairing", ${newerId}, { ok: true, pairing: ${JSON.stringify(PAIR_A2)} })`), true, "再释放较新请求");
  await pollUntil(() => ev("!!document.querySelector('[data-testid=\"pairing-string\"]')"), Boolean, 5000, "较新请求配对挂载");
  assert.equal(await ev("!!document.querySelector('[data-testid=\"pairing-qr\"]')"), true, "较新请求二维码存在");
  assert.equal(await ev(`window.__pairing().body.includes(${JSON.stringify(PAIR_STALE)}) === false`), true, "较旧配对不得残留 DOM");
  assert.equal(await ev("window.__clickText('显示配对串')"), true, "查看最终有效配对串");
  assert.equal(await ev(`window.__pairing().text === ${JSON.stringify(PAIR_A2)}`), true, "最终有效身份应为较新请求");
  assert.equal(await ev("window.__clickText('复制配对口令')"), true, "复制最终有效配对");
  await pollUntil(() => ev(`window.__copied === ${JSON.stringify(PAIR_A2)}`), Boolean, 5000, "复制内容为较新请求配对");
  assert.equal(await ev("(window.__errs || []).length === 0"), true, "先旧后新乱序无页面异常");
}

/* ------------------------------ 新增 42：解决流程多轮有界等待 ------------------------------ */

async function testResolveFlowRepeatedBoundedDialogClose() {
  for (let round = 0; round < 2; round += 1) {
    await openConflictWithSingle(CONFLICT_A);
    assert.equal(await ev("window.__clickText(null, '查看与解决')"), true, "多轮详情入口");
    await pollUntil(() => ev("window.__fake.pendingIds().length === 1"), Boolean, 5000, "多轮详情请求");
    let id = (await ev("window.__fake.pendingIds()"))[0];
    await resolvePendingFetch(id, 200, detailPayload(CONFLICT_A));
    await pollUntil(() => ev("!!document.querySelector('[role=\"dialog\"]') && (document.body.textContent || '').includes('合并预览')"), Boolean, 5000, "多轮详情打开");
    assert.equal(await ev("window.__lastDialogButton('保留本地')"), true, "多轮选择动作");
    await pollUntil(() => ev("document.body.textContent.includes('将以本地版本为准')"), Boolean, 5000, "多轮确认弹窗");
    assert.equal(await ev("window.__lastDialogButton('确认')"), true, "多轮确认");
    await pollUntil(() => ev("window.__fake.pendingIds().length === 1"), Boolean, 5000, "多轮预检请求");
    id = (await ev("window.__fake.pendingIds()"))[0];
    await resolvePendingFetch(id, 200, { items: [CONFLICT_A] });
    await pollUntil(() => ev("window.__fake.pendingIds().length === 1"), Boolean, 5000, "多轮解决 POST");
    id = (await ev("window.__fake.pendingIds()"))[0];
    await resolvePendingFetch(id, 200, { ok: true });
    await pollUntil(() => ev("window.__fake.pendingIds().length === 1"), Boolean, 5000, "多轮解决后刷新");
    id = (await ev("window.__fake.pendingIds()"))[0];
    await resolvePendingFetch(id, 200, { items: [] });
    await waitText("暂无同步冲突", "多轮空列表出现");
    await pollUntil(() => ev("document.querySelectorAll('[role=\"dialog\"]').length === 0"), Boolean, 5000, "多轮实际弹窗数量归零");
    assert.equal(await ev("document.body.textContent.includes('暂无同步冲突')"), true, "多轮空列表保持");
    assert.equal(await ev("document.querySelectorAll('[role=\"dialog\"]').length === 0"), true, "多轮删除弹窗为零");
    assert.equal(await ev("(window.__errs || []).length === 0"), true, "多轮解决流程无页面异常");
  }
}

/* ------------------------------ 主流程 ------------------------------ */

async function testSettingsNormalizesYanfieldSuffixAsSameHub() {
  await openCloudWithState(STATE_A);
  await setInput(0, "https://hub-a.example.test/yanfield///");
  await drain();
  assert.equal((await buttonInfo("显示配对二维码")).disabled, false, "设置界面应把 /yanfield 后缀视为同中枢而不阻断配对");
  assert.equal((await buttonInfo("切换到云端中枢")).disabled, false, "设置界面应把 /yanfield 后缀视为同中枢而不阻断切云");
  assert.equal((await buttonInfo("保存连接配置")).disabled, false, "同中枢后缀草稿保存应可用");
  assert.equal(await ev("document.body.textContent.includes(" + JSON.stringify(CROSS_HUB_HINT) + ") === false"), true, "同中枢后缀草稿不得显示跨中枢需新令牌提示");
  assert.equal(await ev("window.__clickText('保存连接配置')"), true, "同中枢后缀保存入口");
  await pollUntil(() => ev("window.__fake.counts().saveConfig.pending === 1"), Boolean, 5000, "同中枢后缀保存请求");
  assert.equal(
    await ev("window.__fake.callsOf('saveConfig')[0].hubUrl === 'https://hub-a.example.test' && !('token' in window.__fake.callsOf('saveConfig')[0]) && Object.keys(window.__fake.callsOf('saveConfig')[0]).join(',') === 'hubUrl'"),
    true,
    "设置界面保存同中枢后缀地址应归一到根路径且保留已存令牌",
  );
  await ev(`window.__fake.respond("saveConfig", { ok: true, state: ${JSON.stringify({ ...STATE_A, hubUrl: "https://hub-a.example.test", hasToken: true })} })`);
  await pollUntil(() => ev("window.__inputInfo()[0].value === 'https://hub-a.example.test' && window.__inputInfo()[0].disabled === false"), Boolean, 5000, "同中枢后缀保存回写规范化地址");
  assert.equal((await buttonInfo("显示配对二维码")).disabled, false, "归一化保存后配对仍可用");
}

async function testCrossHubRequiresTokenEvenWithoutSavedToken() {
  // 已保存地址 A、未保存令牌（且可能凭据解密失败）：与 IPC 一致，跨中枢变更仍需显式新令牌。
  for (const variant of [
    { label: "无令牌存储", state: { ...STATE_A, hasToken: false, tokenStorage: "none" } },
    { label: "凭据存储无有效令牌", state: { ...STATE_A, hasToken: false, tokenStorage: "os-keychain" } },
  ]) {
    await openMode("cloud");
    await waitText("尚未保存访问令牌", "等待初始桥接读取启动");
    await ev(`window.__fake.respond("getState", ${JSON.stringify(variant.state)})`);
    await pollUntil(() => ev("!document.querySelector('[data-testid=\"state-load-status\"]')"), Boolean, 5000, variant.label + "：状态加载完成");
    await setInput(0, STATE_B.hubUrl);
    await drain();
    assert.equal((await buttonInfo("保存连接配置")).disabled, true, variant.label + "：已保存地址跨中枢无令牌时保存按钮必须禁用");
    assert.equal(await ev("document.body.textContent.includes(" + JSON.stringify(CROSS_HUB_HINT) + ")"), true, variant.label + "：已保存地址跨中枢无令牌时必须显示需新令牌提示");
    assert.equal(await ev("window.__forceClickText('保存连接配置')"), true, variant.label + "：保存按钮存在");
    await drain();
    assert.equal(await ev("window.__fake.counts().saveConfig.calls === 0"), true, variant.label + "：跨中枢无令牌零 saveConfig");

    await setInput(0, STATE_A.hubUrl);
    await drain();
    assert.equal((await buttonInfo("保存连接配置")).disabled, false, variant.label + "：改回已保存地址 A 后不要求新令牌");
    assert.equal(await ev("document.body.textContent.includes(" + JSON.stringify(CROSS_HUB_HINT) + ") === false"), true, variant.label + "：同地址不显示跨中枢提示");

    await setInput(0, STATE_B.hubUrl);
    await setInput(1, "mock-token-new-b");
    await drain();
    assert.equal((await buttonInfo("保存连接配置")).disabled, false, variant.label + "：显式新令牌后保存可用");
    assert.equal(await ev("window.__clickText('保存连接配置')"), true, variant.label + "：显式令牌保存入口");
    await pollUntil(() => ev("window.__fake.counts().saveConfig.pending === 1"), Boolean, 5000, variant.label + "：跨中枢保存请求");
    assert.equal(
      await ev("window.__fake.callsOf('saveConfig')[0].hubUrl === " + JSON.stringify(STATE_B.hubUrl) + " && window.__fake.callsOf('saveConfig')[0].token === 'mock-token-new-b'"),
      true,
      variant.label + "：提交新地址与新令牌",
    );
    await ev(`window.__fake.respond("saveConfig", { ok: true, state: ${JSON.stringify(STATE_B)} })`);
    await pollUntil(() => ev("window.__inputInfo()[1].value === '' && window.__inputInfo()[0].disabled === false"), Boolean, 5000, variant.label + "：保存完成");
    assert.equal(await ev("(window.__errs || []).length === 0"), true, variant.label + "：无页面异常");
  }
}

async function testLegacyAmbiguousHintAndRescue() {
  const LEGACY_HINT = "中枢地址历史配置存在歧义，请重新保存地址与访问令牌。";
  const legacyState = { ...STATE_A, hubUrl: "https://legacy.example.test", hasToken: false, tokenStorage: "none", legacyHubUrlAmbiguous: true };
  await openMode("cloud");
  await waitText("尚未保存访问令牌", "等待初始桥接读取启动（歧义配置）");
  await ev(`window.__fake.respond("getState", ${JSON.stringify(legacyState)})`);
  await waitText(LEGACY_HINT, "歧义历史配置提示出现");
  assert.equal(await ev("!!document.querySelector('[data-testid=\"legacy-ambiguous-hint\"]')"), true, "歧义提示节点必须存在");
  assert.equal((await buttonInfo("切换到云端中枢")).disabled, true, "歧义配置无令牌时切云按钮必须禁用");

  // 重新输入令牌并保存 → 返回解除标记的状态 → 提示消失。
  await setInput(1, "mock-token-rescue");
  await drain();
  assert.equal((await buttonInfo("保存连接配置")).disabled, false, "输入新令牌后保存按钮可用");
  assert.equal(await ev("window.__clickText('保存连接配置')"), true, "重新配置保存入口");
  await pollUntil(() => ev("window.__fake.counts().saveConfig.pending === 1"), Boolean, 5000, "重新配置保存请求");
  const rescuedState = { ...legacyState, hasToken: true, tokenStorage: "os-keychain", legacyHubUrlAmbiguous: false };
  await ev(`window.__fake.respond("saveConfig", { ok: true, state: ${JSON.stringify(rescuedState)} })`);
  await pollUntil(() => ev("!document.querySelector('[data-testid=\"legacy-ambiguous-hint\"]')"), Boolean, 5000, "重新配置后歧义提示解除");
  assert.equal(await ev("(window.__errs || []).length === 0"), true, "歧义恢复流程无页面异常");

  // 普通无令牌配置（无标记）不得显示歧义提示。
  await openMode("cloud");
  await waitText("尚未保存访问令牌", "等待初始桥接读取启动（普通无令牌）");
  const plainState = { ...STATE_A, hasToken: false, tokenStorage: "none" };
  await ev(`window.__fake.respond("getState", ${JSON.stringify(plainState)})`);
  await pollUntil(() => ev("!document.querySelector('[data-testid=\"state-load-status\"]')"), Boolean, 5000, "普通无令牌状态加载完成");
  await drain();
  assert.equal(await ev("!!document.querySelector('[data-testid=\"legacy-ambiguous-hint\"]')"), false, "普通无令牌配置不得显示歧义提示");
  assert.equal(await ev("(window.__errs || []).length === 0"), true, "普通无令牌流程无页面异常");
}

async function testLegacyRecoveryRequiresTokenFrontend() {
  const LEGACY_HINT = "中枢地址历史配置存在歧义，请重新保存地址与访问令牌。";
  const legacyState = { ...STATE_A, hubUrl: "https://legacy.example.test", hasToken: false, tokenStorage: "none", legacyHubUrlAmbiguous: true };
  await openMode("cloud");
  await waitText("尚未保存访问令牌", "等待初始桥接读取启动（歧义恢复门控）");
  await ev(`window.__fake.respond("getState", ${JSON.stringify(legacyState)})`);
  await waitText(LEGACY_HINT, "歧义提示出现");
  await drain();
  // 无令牌：保存按钮禁用 + 需新令牌提示，强制点击零保存。
  assert.equal((await buttonInfo("保存连接配置")).disabled, true, "歧义配置无令牌时保存按钮必须禁用");
  assert.equal(await ev("!!document.querySelector('[data-testid=\"legacy-recovery-token-hint\"]')"), true, "无令牌时应显示需新令牌提示");
  assert.equal(await ev("window.__forceClickText('保存连接配置')"), true, "保存按钮存在");
  await drain();
  assert.equal(await ev("window.__fake.counts().saveConfig.calls === 0"), true, "歧义无令牌强制点击不得发起保存");
  // 输入新令牌：保存可用、恢复提示消失，保存携带新令牌。
  await setInput(1, "mock-token-recovery");
  await drain();
  assert.equal((await buttonInfo("保存连接配置")).disabled, false, "输入新令牌后保存按钮可用");
  assert.equal(await ev("!!document.querySelector('[data-testid=\"legacy-recovery-token-hint\"]')"), false, "输入令牌后需新令牌提示消失");
  assert.equal(await ev("window.__clickText('保存连接配置')"), true, "恢复保存入口");
  await pollUntil(() => ev("window.__fake.counts().saveConfig.pending === 1"), Boolean, 5000, "歧义恢复保存请求");
  assert.equal(await ev("window.__fake.callsOf('saveConfig')[0].token === 'mock-token-recovery'"), true, "恢复保存必须携带新令牌");
  const rescuedState = { ...legacyState, hasToken: true, tokenStorage: "os-keychain", legacyHubUrlAmbiguous: false };
  await ev(`window.__fake.respond("saveConfig", { ok: true, state: ${JSON.stringify(rescuedState)} })`);
  await pollUntil(() => ev("!document.querySelector('[data-testid=\"legacy-ambiguous-hint\"]')"), Boolean, 5000, "恢复成功后歧义提示解除");
  assert.equal(await ev("(window.__errs || []).length === 0"), true, "歧义恢复门控流程无页面异常");
}

const tests = [
  ["01 迟到 getState 不覆盖输入草稿", testInitialLoadDoesNotOverwriteDraft],
  ["02 保存互斥/在途禁用/失败重试", testSaveLockEditAndRetry],
  ["03 模式切换互斥/在途禁用/失败恢复", testModeSwitchLockAndEditDisable],
  ["04 配对遮罩/复制/失效/乱序/失败恢复", testPairingMaskIsolationAndInvalidation],
  ["05 冲突首次失败/刷新失败/逆序响应", testConflictFailureAndRefreshSemantics],
  ["06 冲突详情与解决流程", testConflictResolveFlow],
  ["07 地址草稿不配对", testAddressDraftBlocksPairing],
  ["08 令牌草稿不配对", testTokenDraftBlocksPairing],
  ["09 脏配置禁切云但切回本地可用", testDirtyBlocksCloudSwitchButKeepsLocalSwitch],
  ["10 脏配置禁立即镜像", testDirtyBlocksMirrorNow],
  ["11 保存失败仍保护并可重试", testSaveFailureKeepsDraftAndProtection],
  ["12 保存 B 成功后只配对 B", testSaveBThenPairOnlyB],
  ["13 改回 A 且清空令牌草稿才解除", testRevertDraftToSavedUnblocks],
  ["14 autoMirrorOnStartup 成功/失败/重试", testAutoMirrorOptionSaveFailureAndRetry],
  ["15 mirrorKeepCount 成功/失败/重试", testMirrorKeepCountOptionSaveFailureAndRetry],
  ["16 冲突 items:null 严格拒绝", testConflictStrictPayloadNullRejected],
  ["17 冲突缺字段/非法项严格拒绝", testConflictStrictPayloadMissingFieldsRejected],
  ["18 冲突合法空数组才显示空态", testConflictValidEmptyOnlyShowsEmptyState],
  ["19 冲突迟到详情在移除/身份变化后忽略", testConflictLateDetailAfterRemovalIgnored],
  ["20 冲突过期确认零 POST 且保留有效项", testConflictStaleConfirmZeroPostAndValidRetained],
  ["21 启动/关闭/删除失败分支替身与 pageSeq", testRunnerFailureBranchesWithStandIns],
  ["22 窄屏暗色布局复核", testNarrowDarkLayout],
  ["23 未加载状态阻断且重试恢复", testUnloadedStateBlocksSensitiveActionsAndRecovery],
  ["24 加载失败提示重试与草稿保护", testStateLoadFailureShowsRetryAndKeepsDraftProtection],
  ["25 同中枢等价地址保存保留令牌", testEquivalentHubAddressKeepsTokenOnSave],
  ["26 协议变化必须显式新令牌", testProtocolChangeRequiresNewToken],
  ["27 主机变化必须显式新令牌", testHostChangeRequiresNewToken],
  ["28 端口变化必须显式新令牌", testPortChangeRequiresNewToken],
  ["29 路径变化必须显式新令牌", testPathChangeRequiresNewToken],
  ["30 跨中枢显式令牌失败重试与解锁", testCrossHubExplicitTokenFailureRetryAndUnlock],
  ["31 自动镜像选项不携带未保存地址", testAutoMirrorOptionExcludesUnsavedAddress],
  ["32 保留份数选项不携带未保存地址", testMirrorKeepCountOptionExcludesUnsavedAddress],
  ["33 详情 mergeConflicts:[null] 拒绝重试", testConflictDetailMergeConflictsNullRejectedAndRetry],
  ["34 详情版本/预览/身份类型非法拒绝", testConflictDetailVersionAndPreviewTypesRejected],
  ["35 详情合并明细非法结构与合法渲染", testConflictDetailMergeConflictItemsRejected],
  ["36 删除冲突可选字段缺失正常渲染", testConflictDeleteDetailOptionalFieldsRender],
  ["37 无效配对串拒绝且可重试", testInvalidPairingStringRejectedAndRetryable],
  ["38 地址不符配对串拒绝且可重试", testPairingForDifferentHubRejectedAndRetryable],
  ["39 有效同中枢配对遮罩显示复制二维码", testValidSameHubPairingMaskShowCopyAndQr],
  ["40 配对真实乱序先新后旧", testPairingOutOfOrderNewFirst],
  ["41 配对真实乱序先旧后新", testPairingOutOfOrderOldFirst],
  ["42 解决流程多轮空列表与弹窗归零", testResolveFlowRepeatedBoundedDialogClose],
  ["43 设置界面同中枢 /yanfield 后缀归一", testSettingsNormalizesYanfieldSuffixAsSameHub],
  ["44 已保存地址无令牌跨中枢仍须新令牌", testCrossHubRequiresTokenEvenWithoutSavedToken],
  ["45 歧义历史配置提示与重新配置解除", testLegacyAmbiguousHintAndRescue],
  ["46 歧义恢复前端门控须新令牌", testLegacyRecoveryRequiresTokenFrontend],
];

async function runMain() {
  let tmpDir = "";
  let localServer = null;
  let localBrowser = null;
  let localCdp = null;
  const failures = [];
  let passedCount = 0;
  let fatalError = null;
  const cleanupErrors = [];

  try {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), TMP_PREFIX));
    fs.writeFileSync(path.join(tmpDir, "harness.tsx"), harnessSource, "utf8");
    await build({
      entryPoints: [path.join(tmpDir, "harness.tsx")],
      outfile: path.join(tmpDir, "harness.js"),
      bundle: true,
      format: "iife",
      platform: "browser",
      target: "chrome120",
      jsx: "automatic",
      nodePaths: [path.join(root, "node_modules")],
      define: { "process.env.NODE_ENV": '"production"' },
      alias: {
        "next/navigation": path.join(root, "client", "shims", "navigation.ts"),
        "next/link": path.join(root, "client", "shims", "link.tsx"),
      },
      plugins: [{
        name: "yf-alias-at",
        setup(task) {
          task.onResolve({ filter: /^@\// }, (args) => {
            const stem = path.join(root, "src", "yanfield", args.path.slice(2));
            const candidates = [stem, ...[".tsx", ".ts", ".jsx", ".js", ".mjs", ".css"].map((suffix) => stem + suffix),
              ...["index.tsx", "index.ts", "index.js"].map((name) => path.join(stem, name))];
            const hit = candidates.find((candidate) => fs.existsSync(candidate) && fs.statSync(candidate).isFile());
            return hit ? { path: hit } : { errors: [{ text: "无法解析 " + args.path }] };
          });
        },
      }],
      logLevel: "silent",
    });
    const cssCandidates = [
      path.join(root, "client", "styles.generated.css"),
      path.join(root, "dist", "standalone", "app.css"),
    ];
    let cssContent = "";
    for (const candidate of cssCandidates) {
      try { cssContent = fs.readFileSync(candidate, "utf8"); break; } catch { /* try next */ }
    }
    cssLoaded = cssContent.length > 0;
    const harnessHtml = "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><title>4b4b harness</title><link rel=\"stylesheet\" href=\"/styles.css\"><style>html,body{margin:0;padding:0}</style></head><body><div id=\"root\" class=\"yf-app\" style=\"padding:12px\"></div><script>window.__errs=[];addEventListener(\"error\",(e)=>window.__errs.push(String(e.error&&e.error.stack||e.message)));addEventListener(\"unhandledrejection\",(e)=>window.__errs.push(String(e.reason&&e.reason.stack||e.reason)));</script><script src=\"/harness.js\"></script></body></html>";
    fs.writeFileSync(path.join(tmpDir, "harness.html"), harnessHtml, "utf8");

    localServer = http.createServer((req, res) => {
      const pathname = new URL(req.url || "/", "http://127.0.0.1").pathname;
      if (pathname === "/styles.css") {
        res.writeHead(200, { "content-type": "text/css; charset=utf-8" });
        res.end(cssContent);
        return;
      }
      const file = pathname === "/harness.js" ? "harness.js" : pathname === "/harness.html" ? "harness.html" : null;
      if (!file) { res.writeHead(404); res.end("not found"); return; }
      const type = file.endsWith(".js") ? "text/javascript; charset=utf-8" : "text/html; charset=utf-8";
      res.writeHead(200, { "content-type": type });
      res.end(fs.readFileSync(path.join(tmpDir, file)));
    });
    await new Promise((resolve, reject) => { localServer.once("error", reject); localServer.listen(0, "127.0.0.1", resolve); });
    server = localServer;
    baseUrl = "http://127.0.0.1:" + server.address().port;

    const executable = findChromium();
    assert.ok(executable, "未找到本机 Chromium 浏览器");
    localBrowser = await launchChromium(executable, path.join(tmpDir, "profile"));
    browserHandle = localBrowser;
    localCdp = await connectCdp(localBrowser.pageWsUrl, { connectTimeoutMs: 10000, commandTimeoutMs: 15000 });
    cdp = localCdp;
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");

    for (const [label, run] of tests) {
      try {
        await run();
        const pageErrors = await ev("JSON.stringify(window.__errs || [])");
        if (pageErrors && pageErrors !== "[]") throw new Error("页面存在未捕获异常：" + pageErrors);
        passedCount += 1;
        console.log("  ✓ " + label);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        let pageErrors = "";
        try { pageErrors = await ev("JSON.stringify(window.__errs || [])"); } catch { /* 页面已不可用 */ }
        const detail = label + "：" + message + (pageErrors && pageErrors !== "[]" && !message.includes("页面存在未捕获异常") ? " · 页面错误=" + pageErrors : "");
        failures.push(detail);
        console.error("  ✗ " + detail);
      }
    }
    console.log("[4b4b-ui] " + passedCount + "/" + tests.length + " passed");
  } catch (error) {
    fatalError = error instanceof Error ? error : new Error(String(error));
  } finally {
    if (localBrowser) {
      try {
        const report = await shutdownBrowser({ child: localBrowser.child }, localCdp, { gracefulWaitMs: 6000 });
        console.log("[4b4b-ui] browser shutdown: graceful=" + report.graceful + " exited=" + report.exited);
        if (report.exited !== true) cleanupErrors.push("浏览器子进程未在超时内确认退出");
      } catch (error) {
        cleanupErrors.push("浏览器关闭异常：" + (error instanceof Error ? error.message : String(error)));
      }
      localBrowser = null;
      localCdp = null;
    } else if (localCdp) {
      try { await localCdp.close(); } catch (error) { cleanupErrors.push("CDP 连接关闭失败：" + (error instanceof Error ? error.message : String(error))); }
      localCdp = null;
    }
    if (localServer) {
      try {
        await withTimeout(new Promise((resolve) => localServer.close(() => resolve())), 5000, "关闭静态服务");
      } catch (error) {
        cleanupErrors.push("静态服务关闭失败：" + (error instanceof Error ? error.message : String(error)));
      }
      localServer = null;
      server = null;
    }
    if (tmpDir) {
      try {
        const report = await removeTempDir(tmpDir);
        console.log("[4b4b-ui] temp dir removed: attempts=" + report.attempts + " retries=" + report.retries);
      } catch (error) {
        cleanupErrors.push("临时目录清理失败：" + (error instanceof Error ? error.message : String(error)));
      }
    }
    const code = reportOutcome({ failures, fatalError, cleanupErrors });
    if (code !== 0) process.exitCode = 1;
  }
}

if (process.argv.includes("--self-check-report")) {
  process.exitCode = reportOutcome({
    failures: ["mock-assert 失败"],
    fatalError: new Error("mock-fatal 运行错误"),
    cleanupErrors: ["mock-cleanup 清理错误"],
  });
} else {
  await runMain();
}
