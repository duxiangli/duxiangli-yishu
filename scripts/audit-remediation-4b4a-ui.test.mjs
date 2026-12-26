/**
 * 阶段 4b-4A 真实浏览器回归（Edge headless + CDP，隔离临时目录，零外网）：
 *  - 使用生产 StyleAssetsSection / SelectionToolbar / SparkInbox / SettingsDialog / useSettingsEditor；
 *  - 受控 fetch 模拟服务端原子金句操作与设置保存，验证并发、失败、重试、在途追加、关闭/离开；
 *  - 所有点击使用真实 CDP；等待使用 DOM 轮询，不靠固定睡眠决定时序。
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const abs = (rel) => path.join(root, rel);
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-remediation-4b4a-ui-"));

function delay(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }
function withTimeout(promise, ms, label) {
  let timer;
  const guard = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(label + " 超时（" + ms + "ms）")), ms); });
  return Promise.race([promise, guard]).finally(() => clearTimeout(timer));
}
function findChromium() {
  const programFiles = process.env.ProgramFiles ?? "";
  const programFilesX86 = process.env["ProgramFiles(x86)"] ?? "";
  const localAppData = process.env.LOCALAPPDATA ?? "";
  const candidates = [
    process.env.YANFIELD_BROWSER,
    programFiles ? path.join(programFiles, "Microsoft", "Edge", "Application", "msedge.exe") : "",
    programFilesX86 ? path.join(programFilesX86, "Microsoft", "Edge", "Application", "msedge.exe") : "",
    programFiles ? path.join(programFiles, "Google", "Chrome", "Application", "chrome.exe") : "",
    localAppData ? path.join(localAppData, "Google", "Chrome", "Application", "chrome.exe") : "",
    "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  ].filter(Boolean);
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? "";
}
function waitForChildExit(child, ms) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    let timer;
    const onExit = () => { clearTimeout(timer); resolve(true); };
    timer = setTimeout(() => { child.removeListener("exit", onExit); resolve(false); }, ms);
    child.once("exit", onExit);
  });
}
async function terminateOwnedChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return true;
  try { child.kill(); } catch { /* ignore */ }
  if (await waitForChildExit(child, 4000)) return true;
  try { child.kill("SIGKILL"); } catch { /* ignore */ }
  return waitForChildExit(child, 2000);
}
async function removeTempDir(dir) {
  const resolved = path.resolve(dir);
  const tmpRoot = path.resolve(os.tmpdir());
  if (!resolved.startsWith(tmpRoot + path.sep) || !path.basename(resolved).startsWith("yanfield-remediation-4b4a-ui-")) {
    throw new Error("拒绝清理非本次测试创建的目录：" + resolved);
  }
  const retryable = new Set(["EPERM", "EBUSY", "ENOTEMPTY"]);
  let lastError = null;
  for (let attempt = 1; attempt <= 12; attempt += 1) {
    try { fs.rmSync(resolved, { recursive: true, force: true }); return { removed: true, attempts: attempt, retries: attempt - 1 }; }
    catch (error) {
      lastError = error;
      if (!retryable.has(error?.code)) throw error;
      if (attempt < 12) await delay(120 * attempt);
    }
  }
  throw new Error("临时目录清理失败：" + (lastError?.message ?? "未知错误"));
}
function errorMessageOf(error) {
  return error instanceof Error ? error.message : String(error);
}
async function launchChromiumCore(executable, userDataDir, deps) {
  const modes = ["--headless=new", "--headless"];
  const attempts = [];
  const cleanups = [];
  let lastLaunchError = null;
  for (const mode of modes) {
    let child;
    try {
      child = deps.start(executable, mode, userDataDir);
    } catch (error) {
      lastLaunchError = error;
      throw error;
    }
    attempts.push({ mode, child });
    try {
      const pageWsUrl = await deps.connect(child);
      return { child, pageWsUrl };
    } catch (error) {
      lastLaunchError = error;
      let cleaned = false;
      let cleanupError = null;
      try {
        cleaned = await deps.cleanup(child);
      } catch (failure) {
        cleanupError = failure;
      }
      cleanups.push({ mode, child, result: cleaned, error: cleanupError });
      // 与 4a 对齐：必须确认自有子进程退出严格为 true 才允许重试；false / 抛错合并进错误并阻断。
      if (cleanupError !== null || cleaned !== true) {
        const cleanupText = cleanupError !== null
          ? "清理抛出异常：" + errorMessageOf(cleanupError)
          : "清理返回 " + String(cleaned) + "（未严格为 true）";
        const failure = new Error(
          "浏览器启动失败（" + mode + "）：" + errorMessageOf(error) + "；自有子进程" + cleanupText + "，已禁止启动第二次浏览器",
        );
        failure.launchError = error;
        failure.cleanupError = cleanupError ?? new Error(cleanupText);
        failure.attempts = attempts;
        failure.cleanups = cleanups;
        throw failure;
      }
    }
  }
  const failure = lastLaunchError instanceof Error ? lastLaunchError : new Error("浏览器启动失败");
  failure.launchError = lastLaunchError;
  failure.attempts = attempts;
  failure.cleanups = cleanups;
  throw failure;
}
async function launchChromium(executable, userDataDir) {
  const args = [
    "--remote-debugging-port=0",
    "--user-data-dir=" + userDataDir,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-sync",
    "--disable-gpu",
    "--hide-scrollbars",
    "--mute-audio",
    "--no-proxy-server",
    "--lang=zh-CN",
    "--accept-lang=zh-CN",
    "--window-size=1280,800",
    "about:blank",
  ];
  return launchChromiumCore(executable, userDataDir, {
    start: (exe, headless, dir) => spawn(exe, [headless, ...args], { stdio: ["ignore", "ignore", "pipe"], windowsHide: true }),
    connect: async (child) => {
      const wsUrl = await withTimeout(new Promise((resolve, reject) => {
        let buffer = "";
        const marker = "DevTools listening on ";
        child.stderr.on("data", (chunk) => {
          buffer += String(chunk);
          const index = buffer.indexOf(marker);
          if (index < 0) return;
          const rest = buffer.slice(index + marker.length);
          let end = 0;
          while (end < rest.length && rest[end] !== " " && rest[end] !== "\n" && rest[end] !== "\r") end += 1;
          resolve(rest.slice(0, end));
        });
        child.once("exit", (code) => reject(new Error("浏览器提前退出（code " + code + "）：" + buffer)));
        child.once("error", (error) => reject(new Error("浏览器进程错误：" + error.message)));
      }), 30000, "等待 DevTools 监听地址");
      const port = new URL(wsUrl).port;
      const targets = await (await fetch("http://127.0.0.1:" + port + "/json/list")).json();
      const page = targets.find((target) => target.type === "page");
      if (!page || !page.webSocketDebuggerUrl) throw new Error("没有找到可用的页面 target");
      return page.webSocketDebuggerUrl;
    },
    cleanup: terminateOwnedChild,
  });
}

/** 受控替身验证：不涉及真实进程，覆盖首次启动失败后清理成功/失败/抛错分支与重试门禁。 */
async function runLaunchSelfTests() {
  const makeDeps = (script) => {
    const events = { starts: [], connects: [], cleanups: [] };
    return {
      events,
      deps: {
        start: (exe, mode) => {
          const child = { id: "fake-child-" + (events.starts.length + 1), mode };
          events.starts.push(mode);
          return child;
        },
        connect: async (child) => {
          events.connects.push(child.id);
          const step = script.connect.shift();
          if (step === undefined) throw new Error("缺少 connect 桩");
          if (step instanceof Error) throw step;
          return step;
        },
        cleanup: async (child) => {
          const step = script.cleanup.shift();
          events.cleanups.push({ id: child.id, step });
          if (step === undefined) throw new Error("缺少 cleanup 桩");
          if (step instanceof Error) throw step;
          return step;
        },
      },
    };
  };

  // A. 首次启动失败、清理严格 true → 允许第二次启动并成功
  {
    const { deps, events } = makeDeps({ connect: [new Error("启动失败A1"), "ws://second-ok"], cleanup: [true] });
    const result = await launchChromiumCore("fake-exe", "fake-dir", deps);
    assert.equal(result.pageWsUrl, "ws://second-ok");
    assert.equal(events.starts.length, 2);
    assert.deepEqual(events.cleanups.map((entry) => entry.step), [true]);
  }

  // B. 首次启动失败、清理返回 false → 禁止第二次启动
  {
    const { deps, events } = makeDeps({ connect: [new Error("启动失败B1"), "ws://never"], cleanup: [false] });
    let caught = null;
    try { await launchChromiumCore("fake-exe", "fake-dir", deps); } catch (error) { caught = error; }
    assert.ok(caught instanceof Error);
    assert.equal(events.starts.length, 1, "清理返回 false 时不得启动第二次浏览器");
    assert.match(caught.message, /启动失败B1/);
    assert.match(caught.message, /清理返回 false/);
    assert.match(caught.message, /禁止启动第二次浏览器/);
    assert.equal(caught.launchError.message, "启动失败B1");
    assert.ok(caught.cleanupError);
  }

  // C. 首次启动失败、清理抛出异常 → 禁止第二次启动，并保留两侧错误
  {
    const { deps, events } = makeDeps({ connect: [new Error("启动失败C1"), "ws://never"], cleanup: [new Error("清理异常C1")] });
    let caught = null;
    try { await launchChromiumCore("fake-exe", "fake-dir", deps); } catch (error) { caught = error; }
    assert.ok(caught instanceof Error);
    assert.equal(events.starts.length, 1, "清理抛错时不得启动第二次浏览器");
    assert.match(caught.message, /启动失败C1/);
    assert.match(caught.message, /清理异常C1/);
    assert.equal(caught.launchError.message, "启动失败C1");
    assert.equal(caught.cleanupError.message, "清理异常C1");
  }

  // D. 首次启动成功 → 不触发失败清理
  {
    const { deps, events } = makeDeps({ connect: ["ws://first-ok"], cleanup: [] });
    const result = await launchChromiumCore("fake-exe", "fake-dir", deps);
    assert.equal(result.pageWsUrl, "ws://first-ok");
    assert.equal(events.starts.length, 1);
    assert.equal(events.cleanups.length, 0);
  }

  // E. 两次启动均失败：第二次连接失败后必须清理并严格确认，清理失败仍阻断
  {
    const { deps, events } = makeDeps({
      connect: [new Error("首次失败E1"), new Error("二次失败E2")],
      cleanup: [true, true],
    });
    let caught = null;
    try { await launchChromiumCore("fake-exe", "fake-dir", deps); } catch (error) { caught = error; }
    assert.ok(caught instanceof Error);
    assert.equal(events.starts.length, 2);
    assert.deepEqual(events.cleanups.map((entry) => entry.step), [true, true]);
    assert.equal(caught.launchError.message, "二次失败E2");
    assert.equal(caught.cleanups.length, 2);

    const second = makeDeps({
      connect: [new Error("首次失败E3"), new Error("二次失败E4")],
      cleanup: [true, false],
    });
    let caught2 = null;
    try { await launchChromiumCore("fake-exe", "fake-dir", second.deps); } catch (error) { caught2 = error; }
    assert.ok(caught2 instanceof Error);
    assert.equal(second.events.starts.length, 2);
    assert.deepEqual(second.events.cleanups.map((entry) => entry.step), [true, false]);
    assert.match(caught2.message, /二次失败E4/);
    assert.match(caught2.message, /清理返回 false/);
    assert.equal(caught2.cleanupError.message, "清理返回 false（未严格为 true）");
  }

  // F. 清理返回非布尔真值（如子进程对象/字符串）也必须阻断
  {
    const { deps, events } = makeDeps({ connect: [new Error("启动失败F1"), "ws://never"], cleanup: ["true"] });
    let caught = null;
    try { await launchChromiumCore("fake-exe", "fake-dir", deps); } catch (error) { caught = error; }
    assert.ok(caught instanceof Error);
    assert.equal(events.starts.length, 1, "非严格 true 的清理结果不得放行重试");
    assert.match(caught.message, /清理返回 true/);
  }
}

async function connectCdp(wsUrl) {
  const socket = new WebSocket(wsUrl);
  const pending = new Map();
  const handlers = new Map();
  let nextId = 0;
  let closed = false;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("CDP 连接超时：" + wsUrl)), 10000);
    socket.addEventListener("open", () => { clearTimeout(timer); resolve(); }, { once: true });
    socket.addEventListener("error", () => { clearTimeout(timer); reject(new Error("CDP 连接失败：" + wsUrl)); }, { once: true });
  });
  const rejectPending = (reason) => {
    for (const [id, entry] of pending) { clearTimeout(entry.timer); pending.delete(id); entry.reject(new Error(entry.method + " 失败：" + reason)); }
  };
  socket.addEventListener("message", (event) => {
    let message;
    try { message = JSON.parse(String(event.data)); } catch { return; }
    if (typeof message.id === "number") {
      const entry = pending.get(message.id);
      if (!entry) return;
      pending.delete(message.id);
      clearTimeout(entry.timer);
      if (message.error) entry.reject(new Error(entry.method + " 失败：" + message.error.message));
      else entry.resolve(message.result);
      return;
    }
    for (const handler of handlers.get(message.method) ?? []) handler(message.params ?? {});
  });
  socket.addEventListener("close", () => { closed = true; rejectPending("CDP 连接已关闭"); });
  socket.addEventListener("error", () => rejectPending("CDP 连接错误"));
  return {
    send(method, params = {}, timeoutMs = 15000) {
      if (closed) return Promise.reject(new Error(method + " 失败：CDP 连接已关闭"));
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { if (pending.delete(id)) reject(new Error(method + " 超时（" + timeoutMs + "ms）")); }, timeoutMs);
        pending.set(id, { resolve, reject, method, timer });
        try { socket.send(JSON.stringify({ id, method, params })); }
        catch (error) { clearTimeout(timer); pending.delete(id); reject(error); }
      });
    },
    on(method, handler) {
      const list = handlers.get(method) ?? [];
      list.push(handler);
      handlers.set(method, list);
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
async function shutdownBrowser(handle, connection) {
  if (!handle) return { graceful: false, exited: true };
  let graceful = false;
  if (connection) {
    try { await connection.send("Browser.close", {}, 3000); graceful = true; } catch (error) { console.error("[remediation-4b4a-ui] Browser.close 未完成：" + (error instanceof Error ? error.message : String(error))); }
    try { await connection.close(); } catch { /* ignore */ }
  }
  let exited = false;
  if (graceful) exited = await waitForChildExit(handle.child, 6000);
  if (!exited) exited = await terminateOwnedChild(handle.child);
  return { graceful, exited: Boolean(exited) };
}
function pollUntil(read, accept, ms, label) {
  const deadline = Date.now() + ms;
  return (async () => {
    let last;
    while (Date.now() < deadline) {
      last = await read();
      if (accept(last)) return last;
      await delay(40);
    }
    throw new Error(label + " 超时（" + ms + "ms），最后状态：" + JSON.stringify(last));
  })();
}

/* ------------------------------ 页面夹具 ------------------------------ */

const harnessSource = `
import * as React from "react";
import { createRoot } from "react-dom/client";
import { ToastProvider } from "@/components/ui/kit";
import { StyleAssetsSection } from "@/components/settings/StyleAssetsSection";
import { SettingsDialog } from "@/components/settings/SettingsDialog";
import { useSettingsEditor } from "@/components/settings/useSettingsEditor";
import { SelectionToolbar } from "@/components/editor/SelectionToolbar";
import { SparkInbox } from "@/components/spark/SparkInbox";
import { useApi, DATA_CHANGED_EVENT } from "@/lib/client/api";
import { DEFAULT_APP_SETTINGS } from "@/lib/types";
import { setYanfieldPortal } from "@/lib/ui/portal";
import { installAppLocaleBridge } from "@/lib/i18n/app-locale";
import { createIndexedDbLocalStore } from "@/lib/mobile/local-store";

installAppLocaleBridge();
const portalRoot = document.createElement("div");
portalRoot.id = "portal-root";
document.body.appendChild(portalRoot);
setYanfieldPortal(portalRoot);

const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
const jsonResponse = (body, status) => new Response(JSON.stringify(body), { status: status || 200, headers: { "content-type": "application/json" } });

/* ---------- 受控服务端状态 ---------- */
const server = { settings: clone(DEFAULT_APP_SETTINGS), sparkItems: [] };
const requests = [];
const rules = [];
const held = [];
let seq = 0;
let clock = 0;
let completedFetches = 0;
function trackFetch(promise) {
  return promise.finally(() => { completedFetches += 1; });
}
const speechInstances = [];
class FakeSpeechRecognition {
  constructor() {
    this.lang = "";
    this.continuous = false;
    this.interimResults = true;
    this.onresult = null;
    this.onerror = null;
    this.onend = null;
    this.started = false;
    this.stopped = false;
    speechInstances.push(this);
  }
  start() { this.started = true; }
  stop() { this.stopped = true; this.stopCalls = (this.stopCalls || 0) + 1; }
  abort() { this.aborted = true; }
}
Object.defineProperty(window, "SpeechRecognition", { value: FakeSpeechRecognition, configurable: true, writable: true });
Object.defineProperty(window, "webkitSpeechRecognition", { value: FakeSpeechRecognition, configurable: true, writable: true });
window.__speech = {
  emit(transcript) {
    const instance = speechInstances[speechInstances.length - 1];
    if (!instance || typeof instance.onresult !== "function") return false;
    instance.onresult({ resultIndex: 0, results: [{ 0: { transcript: transcript }, isFinal: true }] });
    return true;
  },
  emitAt(index, transcript) {
    const instance = speechInstances[index];
    if (!instance || typeof instance.onresult !== "function") return false;
    instance.onresult({ resultIndex: 0, results: [{ 0: { transcript: transcript }, isFinal: true }] });
    return true;
  },
  failAt(index, error) {
    const instance = speechInstances[index];
    if (!instance || typeof instance.onerror !== "function") return false;
    instance.onerror({ error: error || "network" });
    return true;
  },
  endAt(index) {
    const instance = speechInstances[index];
    if (!instance || typeof instance.onend !== "function") return false;
    instance.onend();
    return true;
  },
  instance(index) {
    const instance = speechInstances[index];
    return instance ? { started: instance.started, stopped: instance.stopped, stopCalls: instance.stopCalls || 0, aborted: Boolean(instance.aborted), hasResult: typeof instance.onresult === "function", hasError: typeof instance.onerror === "function", hasEnd: typeof instance.onend === "function" } : null;
  },
  count() { return speechInstances.length; },
  last() { return speechInstances[speechInstances.length - 1] || null; },
};
function nextStamp() {
  clock += 1;
  return new Date(Date.UTC(2026, 0, 1, 0, 0, 0) + clock * 1000).toISOString();
}
function canonicalSnippetText(raw, limit) {
  let text = String(raw).trim();
  if (text.length > limit) {
    let end = limit;
    const last = text.charCodeAt(end - 1);
    if (last >= 0xd800 && last <= 0xdbff) end -= 1;
    text = text.slice(0, end);
  }
  while (text.length > 0) {
    const tail = text.charCodeAt(text.length - 1);
    if (tail >= 0xd800 && tail <= 0xdbff) text = text.slice(0, -1);
    else break;
  }
  return text.trimEnd();
}
function normalizeSnippet(raw) {
  if (!raw || typeof raw !== "object") return null;
  if (typeof raw.id !== "string" || typeof raw.tag !== "string" || typeof raw.text !== "string") return null;
  const id = raw.id.slice(0, 200);
  const text = canonicalSnippetText(raw.text, 4000);
  if (!id || !text) return null;
  return { id: id, tag: canonicalSnippetText(raw.tag, 100), text: text, createdAt: typeof raw.createdAt === "string" ? raw.createdAt : new Date().toISOString() };
}
function applyGoldenOperation(current, op) {
  const list = Array.isArray(current) ? current : [];
  if (!op || typeof op !== "object") return list.slice();
  if (op.op === "add") {
    const snippet = normalizeSnippet(op.snippet);
    if (!snippet) return list.slice();
    if (list.some((item) => item.id === snippet.id)) return list.slice();
    return [snippet, ...list].slice(0, 200);
  }
  if (op.op === "remove") return list.filter((item) => item.id !== op.id);
  return list.slice();
}
function applyRequestDetailed(method, pathname, body) {
  if (pathname === "/api/settings" && method === "GET") return { status: 200, body: clone(server.settings) };
  if (pathname === "/api/settings" && method === "PATCH") {
    Object.assign(server.settings, clone(body || {}));
    return { status: 200, body: clone(server.settings) };
  }
  if (pathname === "/api/settings" && method === "POST") {
    const op = body && body.goldenSnippetsOp;
    server.settings.goldenSnippets = applyGoldenOperation(server.settings.goldenSnippets, op);
    return { status: 200, body: clone(server.settings) };
  }
  if (pathname === "/api/spark" && method === "GET") return { status: 200, body: { items: clone(server.sparkItems) } };
  const sparkMatch = pathname.match(/^\\/api\\/spark\\/([^/]+)$/);
  if (sparkMatch && method === "PATCH") {
    const item = server.sparkItems.find((entry) => entry.id === sparkMatch[1]);
    if (!item) return { status: 404, body: { error: "闪念不存在" } };
    if (body && body.expectedUpdatedAt !== undefined && body.expectedUpdatedAt !== item.updatedAt) {
      return { status: 409, body: { error: "闪念已被其他操作修改，请刷新后重试" } };
    }
    if (body && typeof body.content === "string") item.content = body.content;
    if (body && typeof body.status === "string") item.status = body.status;
    item.updatedAt = nextStamp();
    return { status: 200, body: clone(item) };
  }
  if (pathname === "/api/spark" && method === "POST") {
    const id = "spark-new-" + (++clock);
    const item = { id: id, novelId: body && body.novelId != null ? body.novelId : null, chapterId: body && body.chapterId != null ? body.chapterId : null, content: String((body && body.content) || "").trim(), source: (body && body.source) || "manual", status: "inbox", createdAt: nextStamp(), updatedAt: nextStamp() };
    server.sparkItems.unshift(item);
    return { status: 201, body: clone(item) };
  }
  if (pathname === "/api/stats" && method === "GET") return { status: 200, body: {} };
  if (method === "GET") return { status: 200, body: { items: [] } };
  return { status: 200, body: { ok: true } };
}
function takeRule(method, pathname) {
  const index = rules.findIndex((rule) => (rule.method === "*" || rule.method === method) && pathname.startsWith(rule.pathPrefix) && rule.remaining > 0);
  if (index < 0) return null;
  const rule = rules[index];
  rule.remaining -= 1;
  if (rule.remaining <= 0) rules.splice(index, 1);
  return rule;
}
const mock = (window.__mock = {
  server: server,
  requests: requests,
  reset(overrides, sparkItems) {
    server.settings = Object.assign(clone(DEFAULT_APP_SETTINGS), clone(overrides || {}));
    server.sparkItems = clone(sparkItems || []);
    requests.length = 0;
    rules.length = 0;
    held.length = 0;
    seq = 0;
    clock = 0;
    completedFetches = 0;
    speechInstances.length = 0;
    return true;
  },
  holdNext(method, pathPrefix, options) {
    rules.push({
      method: method,
      pathPrefix: pathPrefix,
      action: "hold",
      remaining: 1,
      freeze: Boolean(options && options.freeze),
      applyOnArrival: Boolean(options && options.applyOnArrival),
    });
    return true;
  },
  failNext(method, pathPrefix, status, message, count) {
    rules.push({ method: method, pathPrefix: pathPrefix, action: "fail", remaining: count || 1, status: status || 500, message: message || "模拟请求失败" });
    return true;
  },
  heldCount() { return held.length; },
  completedCount() { return completedFetches; },
  heldSummaries() {
    return held.map((entry, index) => ({ index: index, method: entry.method, path: entry.path, body: entry.body, keepalive: entry.keepalive }));
  },
  releaseHeld(index, outcome) {
    const entry = held[index];
    if (!entry) return false;
    held.splice(index, 1);
    entry.resolve(outcome || { ok: true });
    return true;
  },
  requestsSnapshot() { return clone(requests); },
  settingsSnapshot() { return clone(server.settings); },
  sparkSnapshot() { return clone(server.sparkItems); },
  dispatchSettingsChanged() {
    window.dispatchEvent(new CustomEvent(DATA_CHANGED_EVENT, { detail: { topic: "settings", at: Date.now() } }));
    return true;
  },
});
window.fetch = (input, init) => {
  const options = init || {};
  const raw = typeof input === "string" ? input : (input && input.url) || "";
  const u = new URL(raw, window.location.href);
  const pathname = u.pathname.startsWith("/yanfield/") ? u.pathname.slice("/yanfield".length) : u.pathname;
  const method = String(options.method || (input && input.method) || "GET").toUpperCase();
  let body = null;
  try { body = options.body ? JSON.parse(String(options.body)) : null; } catch { body = null; }
  const absolutePath = pathname + u.search;
  const record = { seq: ++seq, method: method, path: absolutePath, pathname: pathname, body: clone(body), keepalive: Boolean(options.keepalive) };
  requests.push(record);
  const rule = takeRule(method, pathname);
  if (rule && rule.action === "fail") {
    return trackFetch(Promise.resolve(jsonResponse({ error: rule.message }, rule.status)));
  }
  if (rule && rule.action === "hold") {
    let arrivalSnapshot = null;
    let arrivalResult = null;
    if (rule.applyOnArrival) arrivalResult = clone(applyRequestDetailed(method, pathname, body));
    else if (rule.freeze && method === "GET") arrivalSnapshot = clone(server.settings);
    return trackFetch(new Promise((resolve, reject) => {
      held.push({
        id: record.seq, method: method, path: absolutePath, pathname: pathname, body: clone(body), keepalive: record.keepalive,
        resolve(outcome) {
          const next = outcome || { ok: true };
          if (next.network) { reject(new TypeError("Failed to fetch")); return; }
          if (next.status && next.status >= 400) { resolve(jsonResponse({ error: next.message || "模拟请求失败" }, next.status)); return; }
          if (arrivalResult !== null) { resolve(jsonResponse(clone(arrivalResult.body), arrivalResult.status)); return; }
          if (arrivalSnapshot !== null) { resolve(jsonResponse(clone(arrivalSnapshot))); return; }
          const result = applyRequestDetailed(method, pathname, body);
          resolve(jsonResponse(clone(result.body), result.status));
        },
      });
    }));
  }
  const result = applyRequestDetailed(method, pathname, body);
  return trackFetch(Promise.resolve(jsonResponse(clone(result.body), result.status)));
};

/* ---------- 真实组件挂载 ---------- */
const roots = new Map();
let hostSeq = 0;
function createHost(node) {
  const id = "host-" + (++hostSeq);
  const container = document.createElement("div");
  container.id = id;
  document.getElementById("app").appendChild(container);
  const root = createRoot(container);
  root.render(<ToastProvider>{node}</ToastProvider>);
  roots.set(id, { root: root, container: container });
  return id;
}
const dialogControls = new Map();
function DialogHost(props) {
  const [open, setOpen] = React.useState(false);
  React.useLayoutEffect(() => {
    dialogControls.set(props.id, { setOpen: setOpen });
    return () => dialogControls.delete(props.id);
  }, [props.id]);
  return <SettingsDialog open={open} section="editor" onClose={() => setOpen(false)} />;
}
const probeCtl = (window.__probeCtl = {});
function HookProbe() {
  const publishCount = React.useRef(0);
  const editor = useSettingsEditor(clone(DEFAULT_APP_SETTINGS), () => { publishCount.current += 1; });
  probeCtl.publishCount = () => publishCount.current;
  probeCtl.update = editor.update;
  probeCtl.saveNow = editor.saveNow;
  probeCtl.saveForBackup = editor.saveForBackup;
  probeCtl.snapshot = {
    dirty: editor.dirty, saving: editor.saving, error: editor.saveError,
    editorFontSize: editor.settings ? editor.settings.editorFontSize : null,
    proseFont: editor.settings ? editor.settings.proseFont : null,
    dailyWordGoal: editor.settings ? editor.settings.dailyWordGoal : null,
    lastSavedAt: editor.lastSavedAt,
  };
  return <div data-testid="hook-probe" data-dirty={String(editor.dirty)} data-saving={String(editor.saving)} data-error={editor.saveError || ""}>
    {editor.settings ? editor.settings.editorFontSize : ""}
  </div>;
}
function SnippetsHost() {
  const query = useApi("/api/settings");
  const editor = useSettingsEditor(query.data, (next) => query.setData(next));
  if (!editor.settings) return <div data-testid="snippets-loading">loading</div>;
  return <StyleAssetsSection settings={editor.settings} update={editor.update} />;
}
function makeFakeEditor() {
  const dom = document.createElement("div");
  const chain = { focus() { return chain; }, toggleBold() { return chain; }, run() { return true; } };
  return {
    state: { selection: { from: 1, to: 7, empty: false }, doc: { textBetween() { return "收藏选区文本"; } } },
    view: { dom: dom, coordsAtPos() { return { left: 200, right: 330, top: 140, bottom: 162 }; } },
    isActive() { return false; }, chain() { return chain; }, on() {}, off() {},
  };
}
function SelectionHost() {
  const editor = React.useMemo(() => makeFakeEditor(), []);
  const selection = React.useMemo(() => ({ text: "收藏选区文本", from: 1, to: 7, empty: false }), []);
  return <SelectionToolbar editor={editor} selection={selection} chapterId="ch-1" novelId="nov-1" onAskAi={() => {}} />;
}
const sparkControls = new Map();
function SparkHost() {
  const [open, setOpen] = React.useState(true);
  React.useLayoutEffect(() => {
    sparkControls.set("spark", { setOpen });
    return () => sparkControls.delete("spark");
  }, []);
  return <SparkInbox open={open} onClose={() => setOpen(false)} novelId="nov-1" chapterId="ch-1" />;
}
window.__ui = {
  mountHook() { return createHost(<HookProbe />); },
  mountDialog() {
    const id = "host-" + (++hostSeq);
    const container = document.createElement("div");
    container.id = id;
    document.getElementById("app").appendChild(container);
    const root = createRoot(container);
    root.render(<ToastProvider><DialogHost id={id} /></ToastProvider>);
    roots.set(id, { root: root, container: container });
    return id;
  },
  setDialogOpen(id, value) { const control = dialogControls.get(id); if (!control) return false; control.setOpen(Boolean(value)); return true; },
  setSparkOpen(value) { const control = sparkControls.get("spark"); if (!control) return false; control.setOpen(Boolean(value)); return true; },
  mountSnippets() { return createHost(<SnippetsHost />); },
  mountSelection() { return createHost(<SelectionHost />); },
  mountSpark() { return createHost(<SparkHost />); },
  unmount(id) {
    const entry = roots.get(id);
    if (!entry) return false;
    roots.delete(id);
    entry.root.unmount();
    entry.container.remove();
    return true;
  },
  unmountAll() {
    for (const id of [...roots.keys()]) {
      const entry = roots.get(id);
      roots.delete(id);
      try { entry.root.unmount(); } catch (error) { /* ignore */ }
      entry.container.remove();
    }
    return true;
  },
  async testIndexedDbConcurrency() {
    const name = "yanfield-4b4a-idb-" + Date.now() + "-" + Math.floor(Math.random() * 100000);
    const store = createIndexedDbLocalStore(name);
    if (!store) throw new Error("IndexedDB 不可用");
    await Promise.all(Array.from({ length: 40 }, (_, index) => store.update("settings", "app", (current) => ({
      ...(current || {}),
      ["field" + index]: index,
    }))));
    const final = await store.get("settings", "app");
    const keys = final && typeof final === "object" ? Object.keys(final) : [];
    const valuesOk = keys.length === 40 && Array.from({ length: 40 }, (_, index) => final["field" + index] === index).every(Boolean);
    await new Promise((resolve) => {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = () => resolve(true);
      request.onerror = () => resolve(false);
      request.onblocked = () => resolve(false);
    });
    return { keys: keys.length, valuesOk: valuesOk };
  },
};
window.__mockReady = true;
`;

const passes = [];
const failures = [];
let browserHandle = null;
let cdp = null;
let staticServer = null;
let closeServer = null;
const pageErrors = [];
const consoleErrors = [];

async function evalPage(expression, awaitPromise = true) {
  const res = await cdp.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise });
  if (res.exceptionDetails) throw new Error("页面求值异常：" + (res.exceptionDetails.exception?.description ?? res.exceptionDetails.text));
  return res.result.value;
}
async function flushFrames(count = 2) {
  await evalPage(`new Promise((resolve) => { let left = ${Math.max(1, count)}; const step = () => { left -= 1; if (left <= 0) resolve(true); else requestAnimationFrame(step); }; requestAnimationFrame(step); })`);
}
function waitPage(expression, label, ms = 8000) {
  return pollUntil(() => evalPage(expression), Boolean, ms, label);
}
async function mouseClick(x, y) {
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
}
async function clickQuery(expression, label) {
  await evalPage(`(() => { const el = ${expression}; if (el && el.scrollIntoView) el.scrollIntoView({ block: "center" }); return Boolean(el); })()`);
  await flushFrames(2);
  const probe = await evalPage(`(() => {
    const el = ${expression};
    if (!el) return { ok: false, state: "missing" };
    if (el.disabled) return { ok: false, state: "disabled" };
    const r = el.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0)) return { ok: false, state: "size" };
    return { ok: true, x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  if (!probe || !probe.ok) throw new Error(label + " 无法点击：" + JSON.stringify(probe));
  await mouseClick(probe.x, probe.y);
  await flushFrames(1);
}
async function setInputByPlaceholder(placeholder, value) {
  const ok = await evalPage(`(() => {
    const el = [...document.querySelectorAll("input,textarea")].find((node) => node.getAttribute("placeholder") === ${JSON.stringify(placeholder)});
    if (!el) return false;
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
    setter.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  })()`);
  assert.equal(ok, true, "未找到输入框：" + placeholder);
  await flushFrames(1);
}
async function focusInputByPlaceholder(placeholder) {
  const ok = await evalPage(`(() => {
    const el = [...document.querySelectorAll("input,textarea")].find((node) => node.getAttribute("placeholder") === ${JSON.stringify(placeholder)});
    if (!el) return false;
    el.focus();
    return document.activeElement === el;
  })()`);
  assert.equal(ok, true, "无法聚焦输入框：" + placeholder);
  await flushFrames(1);
}
async function blurInputByPlaceholder(placeholder) {
  const ok = await evalPage(`(() => {
    const el = [...document.querySelectorAll("input,textarea")].find((node) => node.getAttribute("placeholder") === ${JSON.stringify(placeholder)});
    if (!el) return false;
    el.blur();
    return document.activeElement !== el;
  })()`);
  assert.equal(ok, true, "无法失焦输入框：" + placeholder);
  await flushFrames(1);
}
async function inputValueByPlaceholder(placeholder) {
  return evalPage(`(() => { const el = [...document.querySelectorAll("input,textarea")].find((node) => node.getAttribute("placeholder") === ${JSON.stringify(placeholder)}); return el ? el.value : null; })()`);
}
function selectTriggerExpr(label) {
  return `[...document.querySelectorAll("button")].find((node) => node.getAttribute("aria-label") === ${JSON.stringify(label)})`;
}
async function selectDisplayedText(label) {
  return evalPage(`(() => { const el = ${selectTriggerExpr(label)}; return el ? (el.textContent || "").trim() : null; })()`);
}
async function selectOptionByLabel(label, optionText) {
  await clickQuery(selectTriggerExpr(label), "打开下拉框 " + label);
  await waitPage(`!!document.querySelector('[role="listbox"]')`, "下拉框菜单展开", 3000);
  await clickQuery(`[...document.querySelectorAll('[role="listbox"] [role="option"], [role="listbox"] button')].find((b) => (b.textContent || "").trim() === ${JSON.stringify(optionText)})`, "选择下拉项 " + optionText);
  await waitPage(`(${selectTriggerExpr(label)} || {}).textContent?.trim() === ${JSON.stringify(optionText)}`, "下拉框显示 " + optionText, 3000);
  await flushFrames(1);
}
async function toastText() {
  return evalPage(`[...document.querySelectorAll('[role="status"]')].map((node) => node.textContent || "").join(" | ")`);
}
async function requestsSnapshot() {
  return evalPage("window.__mock.requestsSnapshot()");
}
async function mountUi(kind) {
  const map = { hook: "mountHook", dialog: "mountDialog", snippets: "mountSnippets", selection: "mountSelection", spark: "mountSpark" };
  return evalPage(`window.__ui.${map[kind]}()`);
}
async function cleanupUi() {
  await evalPage("window.__ui.unmountAll()");
  await flushFrames(2);
}
async function resetMock(settings, sparkItems) {
  await evalPage(`window.__mock.reset(${JSON.stringify(settings ?? {})}, ${JSON.stringify(sparkItems ?? [])})`);
}
async function requestCount(method, pathPrefix) {
  const list = await requestsSnapshot();
  return list.filter((item) => item.method === method && item.path.startsWith(pathPrefix)).length;
}
async function runScenario(name, fn) {
  try {
    const detail = await fn();
    passes.push(name);
    console.log("  ✓ " + name + (detail ? " · " + JSON.stringify(detail) : ""));
  } catch (error) {
    failures.push({ name, message: error instanceof Error ? error.stack || error.message : String(error) });
    console.error("  ✗ " + name + " · " + (error instanceof Error ? error.message : String(error)));
  } finally {
    try { await cleanupUi(); } catch (error) { console.error("[remediation-4b4a-ui] cleanup failed: " + (error instanceof Error ? error.message : String(error))); }
  }
}

const SNIPPET_TEXT_PLACEHOLDER = "粘贴或写下一句想保留的高光文本";
const TAG_PLACEHOLDER = "标签";
const FORBIDDEN_PLACEHOLDER = "用顿号分隔，例如：不禁、不由得、深吸一口气";
const SPARK_TEXT_PLACEHOLDER = "写下一句灵感、一个场景，或还没想好的对话…";

try {
  await runLaunchSelfTests();
  console.log("[remediation-4b4a-ui] launch cleanup self-tests passed");
  const build = await esbuild.build({
    stdin: { contents: harnessSource, resolveDir: root, loader: "tsx", sourcefile: "remediation-4b4a-ui-harness.tsx" },
    bundle: true,
    platform: "browser",
    format: "iife",
    jsx: "automatic",
    target: "chrome110",
    loader: { ".css": "empty" },
    define: { "process.env.NODE_ENV": '"production"' },
    alias: {
      "@": abs("src/yanfield"),
      "next/link": abs("client/shims/link.tsx"),
      "next/navigation": abs("client/shims/navigation.ts"),
      "next/server": abs("src/shims/next-server.ts"),
    },
    write: false,
    logLevel: "silent",
  });
  const bundleJs = build.outputFiles[0].text;
  const stylesCss = fs.readFileSync(abs("client/styles.generated.css"), "utf8");
  const html = '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>4b4a harness</title><link rel="stylesheet" href="/styles.css"><style>html,body{margin:0;padding:0;height:100%;width:100%}#app{min-height:100%}#portal-root{position:fixed;inset:0;z-index:40;pointer-events:none}#portal-root>*{pointer-events:auto}</style></head><body><div id="app"></div><script src="/bundle.js"></script></body></html>';
  staticServer = http.createServer((req, res) => {
    if (req.url === "/" || req.url === "/index.html") { res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); res.end(html); }
    else if (req.url === "/styles.css") { res.writeHead(200, { "content-type": "text/css; charset=utf-8" }); res.end(stylesCss); }
    else if (req.url === "/bundle.js") { res.writeHead(200, { "content-type": "application/javascript; charset=utf-8" }); res.end(bundleJs); }
    else { res.writeHead(404); res.end("not found"); }
  });
  await new Promise((resolve) => staticServer.listen(0, "127.0.0.1", resolve));
  const port = staticServer.address().port;
  closeServer = () => new Promise((resolve) => { staticServer.close(() => resolve()); staticServer.closeAllConnections?.(); });

  const executable = findChromium();
  assert.ok(executable, "未找到本机 Edge/Chrome");
  browserHandle = await launchChromium(executable, path.join(tmpDir, "chrome-profile"));
  cdp = await connectCdp(browserHandle.pageWsUrl);
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  cdp.on("Runtime.exceptionThrown", (params) => { pageErrors.push(params.exceptionDetails?.exception?.description ?? params.exceptionDetails?.text ?? "unknown"); });
  cdp.on("Runtime.consoleAPICalled", (params) => {
    if (params.type !== "error" && params.type !== "warning") return;
    const text = (params.args || []).map((arg) => arg.value ?? arg.description ?? "").join(" ");
    if (text) consoleErrors.push(text.slice(0, 500));
  });
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await cdp.send("Page.navigate", { url: "http://127.0.0.1:" + port + "/" }, 45000);
  await waitPage("window.__mockReady === true", "页面夹具就绪", 10000);
  await flushFrames(3);

  await runScenario("01 StyleAssets 新增成功后才提示，等待期间新输入不被清空", async () => {
    await resetMock({ goldenSnippets: [{ id: "s-existing", tag: "金句", text: "已有金句", createdAt: "2026-01-01T00:00:00.000Z" }] });
    const id = await mountUi("snippets");
    await waitPage(`!!document.querySelector('#${id} button') && (document.querySelector('#${id}').textContent || '').includes("已有金句")`, "金句设置加载", 5000);
    await evalPage('window.__mock.holdNext("POST", "/api/settings")');
    await setInputByPlaceholder(TAG_PLACEHOLDER, "标签一");
    await setInputByPlaceholder(SNIPPET_TEXT_PLACEHOLDER, "旧提交文本");
    await clickQuery(`[...document.querySelectorAll('#${id} button')].find((b) => (b.textContent || "").trim() === "添加")`, "添加金句按钮");
    await waitPage("window.__mock.heldCount() === 1", "金句写入请求挂起", 4000);
    const held = await evalPage("window.__mock.heldSummaries()");
    assert.equal(held[0].method, "POST");
    assert.equal(held[0].path, "/api/settings");
    assert.equal(held[0].body.goldenSnippetsOp.op, "add");
    assert.equal(held[0].body.goldenSnippetsOp.snippet.text, "旧提交文本");
    assert.match(held[0].body.goldenSnippetsOp.snippet.id, /^gs-/);
    assert.equal((await toastText()).includes("已存入金句库"), false, "持久化完成前不得提示成功");
    assert.equal(await inputValueByPlaceholder(SNIPPET_TEXT_PLACEHOLDER), "旧提交文本", "请求期间不得提前清空原输入");
    await setInputByPlaceholder(SNIPPET_TEXT_PLACEHOLDER, "等待期间的新输入");
    await evalPage("window.__mock.releaseHeld(0, { ok: true })");
    await waitPage("window.__mock.settingsSnapshot().goldenSnippets[0].text === '旧提交文本'", "金句落盘", 4000);
    await waitPage(`(document.querySelector('[role="status"]') || {}).textContent?.includes("已存入金句库") || [...document.querySelectorAll('[role="status"]')].some((n) => (n.textContent || "").includes("已存入金句库"))`, "成功后提示", 4000);
    await waitPage(`(document.querySelector('#${id}') || {}).textContent?.includes("旧提交文本")`, "列表刷新出旧提交文本", 5000);
    assert.equal(await inputValueByPlaceholder(SNIPPET_TEXT_PLACEHOLDER), "等待期间的新输入", "不得清空等待期间的新输入");
    assert.equal(await inputValueByPlaceholder(TAG_PLACEHOLDER), "", "未被改动的标签输入可在成功后清空");
    const requests = await requestsSnapshot();
    assert.equal(requests.filter((r) => r.method === "PATCH" && r.path.startsWith("/api/settings")).length, 0, "不得回退到整数组 PATCH");
    return { snippetId: held[0].body.goldenSnippetsOp.snippet.id, remainingInput: "等待期间的新输入" };
  });

  await runScenario("02 StyleAssets 失败保留原稿，同 ID 重试只落一条", async () => {
    await resetMock({ goldenSnippets: [] });
    const id = await mountUi("snippets");
    await waitPage(`!![...document.querySelectorAll('#${id} input')].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SNIPPET_TEXT_PLACEHOLDER)})`, "金句输入加载", 5000);
    await evalPage('window.__mock.failNext("POST", "/api/settings", 500, "模拟金句写入失败")');
    await setInputByPlaceholder(TAG_PLACEHOLDER, "失败标签");
    await setInputByPlaceholder(SNIPPET_TEXT_PLACEHOLDER, "失败重试文本");
    await clickQuery(`[...document.querySelectorAll('#${id} button')].find((b) => (b.textContent || "").trim() === "添加")`, "首次添加");
    await waitPage("window.__mock.requestsSnapshot().some((r) => r.method === 'POST' && r.path === '/api/settings')", "失败写入请求已发出", 4000);
    await waitPage(`[...document.querySelectorAll('[role="status"]')].some((n) => (n.textContent || "").includes("保存失败"))`, "失败提示", 4000);
    assert.equal(await inputValueByPlaceholder(SNIPPET_TEXT_PLACEHOLDER), "失败重试文本", "失败后原稿必须保留");
    assert.equal(await inputValueByPlaceholder(TAG_PLACEHOLDER), "失败标签", "失败后标签原稿必须保留");
    assert.deepEqual((await evalPage("window.__mock.settingsSnapshot()")).goldenSnippets, [], "失败请求不得写入服务端");
    assert.equal((await toastText()).includes("已存入金句库"), false, "失败不得提示成功");
    const firstPosts = (await requestsSnapshot()).filter((r) => r.method === "POST" && r.path === "/api/settings");
    const firstBody = firstPosts[0].body.goldenSnippetsOp;
    await clickQuery(`[...document.querySelectorAll('#${id} button')].find((b) => (b.textContent || "").trim() === "添加")`, "重试添加");
    await waitPage(`window.__mock.settingsSnapshot().goldenSnippets.length === 1 && window.__mock.settingsSnapshot().goldenSnippets[0].id === ${JSON.stringify(firstBody.snippet.id)}`, "重试成功落盘同 ID", 4000);
    await waitPage(`[...document.querySelectorAll('[role="status"]')].some((n) => (n.textContent || "").includes("已存入金句库"))`, "重试成功提示", 4000);
    const posts = (await requestsSnapshot()).filter((r) => r.method === "POST" && r.path === "/api/settings");
    assert.equal(posts.length, 2, "失败一次 + 成功一次");
    assert.equal(posts[1].body.goldenSnippetsOp.snippet.id, firstBody.snippet.id, "重试必须复用稳定 ID");
    assert.equal(posts[1].body.goldenSnippetsOp.snippet.createdAt, firstBody.snippet.createdAt, "重试必须复用同一 createdAt");
    assert.equal((await evalPage("window.__mock.settingsSnapshot()")).goldenSnippets.length, 1, "同 ID 重试不得重复落库");
    assert.equal(await inputValueByPlaceholder(SNIPPET_TEXT_PLACEHOLDER), "", "成功后才清空输入");
    return { id: firstBody.snippet.id, posts: posts.length };
  });

  await runScenario("03 StyleAssets 删除失败保留条目，同 ID 重试成功且不影响其他条目", async () => {
    await resetMock({ goldenSnippets: [
      { id: "keep", tag: "金句", text: "保留金句", createdAt: "2026-01-01T00:00:00.000Z" },
      { id: "drop", tag: "金句", text: "待删除金句", createdAt: "2026-01-01T00:00:00.000Z" },
    ] });
    const id = await mountUi("snippets");
    await waitPage(`(document.querySelector('#${id}') || {}).textContent?.includes("待删除金句")`, "金句列表加载", 5000);
    const deleteExpr = `[...document.querySelectorAll('#${id} button[aria-label="删除金句"]')].find((b) => (b.parentElement?.textContent || "").includes("待删除金句"))`;
    await evalPage('window.__mock.failNext("POST", "/api/settings", 500, "模拟删除失败")');
    await clickQuery(deleteExpr, "删除待删除金句");
    await waitPage("window.__mock.requestsSnapshot().some((r) => r.method === 'POST' && r.path === '/api/settings')", "删除请求已发出", 4000);
    await waitPage(`[...document.querySelectorAll('[role="status"]')].some((n) => (n.textContent || "").includes("删除失败"))`, "删除失败提示", 4000);
    assert.equal(await evalPage(`(document.querySelector('#${id}') || {}).textContent?.includes("待删除金句")`), true, "删除失败后条目必须保留");
    assert.equal((await evalPage("window.__mock.settingsSnapshot()")).goldenSnippets.length, 2, "失败不得改动服务端列表");
    await clickQuery(deleteExpr, "重试删除");
    await waitPage("window.__mock.settingsSnapshot().goldenSnippets.length === 1", "重试删除成功", 4000);
    await waitPage(`!((document.querySelector('#${id}') || {}).textContent?.includes("待删除金句"))`, "界面移除已删除条目", 5000);
    const removes = (await requestsSnapshot()).filter((r) => r.method === "POST" && r.path === "/api/settings" && r.body.goldenSnippetsOp.op === "remove");
    assert.equal(removes.length, 2);
    assert.deepEqual(removes.map((r) => r.body.goldenSnippetsOp.id), ["drop", "drop"], "删除重试必须使用同一稳定 ID");
    const finalSettings = await evalPage("window.__mock.settingsSnapshot()");
    assert.deepEqual(finalSettings.goldenSnippets.map((item) => item.id), ["keep"], "不得误删其他条目");
    return { removedId: "drop", remaining: ["keep"] };
  });

  await runScenario("04 StyleAssets 外部并发新增 A 与设置新增 B 同时保留，不按旧快照覆盖", async () => {
    await resetMock({ goldenSnippets: [{ id: "s", tag: "金句", text: "原有S", createdAt: "2026-01-01T00:00:00.000Z" }] });
    const id = await mountUi("snippets");
    await waitPage(`(document.querySelector('#${id}') || {}).textContent?.includes("原有S")`, "初始 S 加载", 5000);
    await evalPage(`(() => {
      window.__mock.server.settings.goldenSnippets = [{ id: "a", tag: "选区", text: "编辑器外部新增A", createdAt: "2026-01-02T00:00:00.000Z" }, ...window.__mock.server.settings.goldenSnippets];
      window.__mock.dispatchSettingsChanged();
      return true;
    })()`);
    await flushFrames(2);
    await setInputByPlaceholder(SNIPPET_TEXT_PLACEHOLDER, "设置新增B");
    await clickQuery(`[...document.querySelectorAll('#${id} button')].find((b) => (b.textContent || "").trim() === "添加")`, "添加 B");
    await waitPage("window.__mock.settingsSnapshot().goldenSnippets.some((item) => item.text === '设置新增B')", "B 已持久化", 4000);
    const finalSettings = await evalPage("window.__mock.settingsSnapshot()");
    const patches = (await requestsSnapshot()).filter((r) => r.method === "PATCH" && r.path.startsWith("/api/settings"));
    assert.equal(patches.length, 0, "不得使用整数组 PATCH 写金句");
    const adds = (await requestsSnapshot()).filter((r) => r.method === "POST" && r.path === "/api/settings");
    assert.equal(adds.length, 1);
    assert.equal(adds[0].body.goldenSnippetsOp.op, "add");
    const newBId = adds[0].body.goldenSnippetsOp.snippet.id;
    assert.match(newBId, /^gs-/);
    assert.deepEqual(finalSettings.goldenSnippets.map((item) => item.id), [newBId, "a", "s"], "必须最终保留 B/A/S，顺序为新→旧");
    assert.equal(finalSettings.goldenSnippets[0].text, "设置新增B");
    assert.equal(finalSettings.goldenSnippets[1].text, "编辑器外部新增A", "外部新增 A 不得被旧快照覆盖");
    return { ids: finalSettings.goldenSnippets.map((item) => item.id) };
  });

  await runScenario("05 划词收藏失败保留稳定 ID，重试成功只落一条且提示在响应后", async () => {
    await resetMock({ goldenSnippets: [] });
    const id = await mountUi("selection");
    await waitPage(`(() => { const b = document.querySelector('[data-yf-selection-toolbar] button[aria-label="收藏为金句"]'); if (!b) return false; const r = b.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(b).visibility !== "hidden"; })()`, "划词工具条出现", 5000);
    await evalPage('window.__mock.failNext("POST", "/api/settings", 500, "模拟划词写入失败")');
    const bookmarkExpr = `document.querySelector('[data-yf-selection-toolbar] button[aria-label="收藏为金句"]')`;
    await clickQuery(bookmarkExpr, "收藏为金句");
    await waitPage("window.__mock.requestsSnapshot().some((r) => r.method === 'POST' && r.path === '/api/settings')", "划词写入请求", 4000);
    await waitPage(`[...document.querySelectorAll('[role="status"]')].some((n) => (n.textContent || "").includes("保存失败"))`, "划词失败提示", 4000);
    assert.equal((await evalPage("window.__mock.settingsSnapshot()")).goldenSnippets.length, 0, "失败不得写入金句库");
    await clickQuery(bookmarkExpr, "重试收藏为金句");
    await waitPage("window.__mock.settingsSnapshot().goldenSnippets.length === 1", "划词重试成功", 4000);
    await waitPage(`[...document.querySelectorAll('[role="status"]')].some((n) => (n.textContent || "").includes("已存入金句库"))`, "划词成功提示", 4000);
    const posts = (await requestsSnapshot()).filter((r) => r.method === "POST" && r.path === "/api/settings");
    assert.equal(posts.length, 2);
    const first = posts[0].body.goldenSnippetsOp.snippet;
    const second = posts[1].body.goldenSnippetsOp.snippet;
    assert.equal(posts[0].body.goldenSnippetsOp.op, "add");
    assert.match(first.id, /^gs-sel-/);
    assert.equal(second.id, first.id, "同选区重试必须复用稳定 ID");
    assert.equal(second.text, "收藏选区文本");
    assert.equal(second.tag, "选区");
    assert.equal((await evalPage("window.__mock.settingsSnapshot()")).goldenSnippets.length, 1);
    const requests = await requestsSnapshot();
    assert.equal(requests.filter((r) => r.method === "GET" && r.path.startsWith("/api/settings")).length, 0, "不得先 GET /api/settings");
    assert.equal(requests.filter((r) => r.method === "PATCH" && r.path.startsWith("/api/settings")).length, 0, "不得 PATCH 整数组");
    return { id: first.id, posts: posts.length };
  });

  await runScenario("06 闪念转金句失败不标记 converted，重试稳定 ID 幂等后成功才标记", async () => {
    const note = { id: "sp-note-1", novelId: "nov-1", chapterId: "ch-1", content: "闪念转金句内容", source: "manual", status: "inbox", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };
    await resetMock({ goldenSnippets: [] }, [note]);
    const id = await mountUi("spark");
    await waitPage(`!!document.querySelector('button[aria-label="存入金句库"]') && document.body.textContent.includes("闪念转金句内容")`, "闪念列表加载", 5000);
    await evalPage('window.__mock.failNext("POST", "/api/settings", 500, "模拟金句写入失败")');
    await clickQuery(`document.querySelector('button[aria-label="存入金句库"]')`, "存入金句库");
    await waitPage("window.__mock.requestsSnapshot().some((r) => r.method === 'POST' && r.path === '/api/settings')", "闪念写入请求", 4000);
    await waitPage(`[...document.querySelectorAll('[role="status"]')].some((n) => (n.textContent || "").includes("保存失败"))`, "闪念保存失败提示", 4000);
    assert.equal((await evalPage("window.__mock.sparkSnapshot()"))[0].status, "inbox", "金句未持久化时不得标记 converted");
    assert.equal((await requestsSnapshot()).filter((r) => r.method === "PATCH" && r.path.startsWith("/api/spark/sp-note-1")).length, 0, "失败时不得 PATCH 闪念状态");
    assert.equal((await evalPage("window.__mock.settingsSnapshot()")).goldenSnippets.length, 0);
    await clickQuery(`document.querySelector('button[aria-label="存入金句库"]')`, "重试存入金句库");
    await waitPage("window.__mock.settingsSnapshot().goldenSnippets.length === 1", "闪念金句落盘", 4000);
    await waitPage("window.__mock.sparkSnapshot()[0].status === 'converted'", "闪念标记转换", 4000);
    await waitPage(`[...document.querySelectorAll('[role="status"]')].some((n) => (n.textContent || "").includes("已存入金句库"))`, "闪念成功提示", 4000);
    const posts = (await requestsSnapshot()).filter((r) => r.method === "POST" && r.path === "/api/settings");
    assert.equal(posts.length, 2);
    assert.equal(posts[0].body.goldenSnippetsOp.op, "add");
    assert.match(posts[0].body.goldenSnippetsOp.snippet.id, /^gs-spark-sp-note-1-[a-z0-9]+$/, "闪念金句 ID 必须包含版本身份");
    assert.equal(posts[1].body.goldenSnippetsOp.snippet.id, posts[0].body.goldenSnippetsOp.snippet.id, "同版闪念重试必须稳定 ID");
    const patchList = (await requestsSnapshot()).filter((r) => r.method === "PATCH" && r.path.startsWith("/api/spark/sp-note-1"));
    assert.equal(patchList.length, 1, "仅在金句成功持久化后标记一次转换");
    assert.equal(patchList[0].body.status, "converted");
    const snippets = (await evalPage("window.__mock.settingsSnapshot()")).goldenSnippets;
    assert.equal(snippets.length, 1);
    assert.equal(snippets[0].text, "闪念转金句内容");
    assert.equal(snippets[0].tag, "闪念");
    return { posts: posts.length, sparkStatus: "converted" };
  });

  await runScenario("07 打开设置时刷新最新有效响应", async () => {
    await resetMock({ proseFont: "serif", editorFontSize: 18 });
    const id = await mountUi("dialog");
    await waitPage("window.__mock.requestsSnapshot().some((r) => r.method === 'GET' && r.path.startsWith('/api/settings'))", "设置初始 GET", 6000);
    await evalPage('window.__mock.server.settings.proseFont = "sans"; window.__mock.server.settings.editorFontSize = 26; true');
    const getsBefore = await requestCount("GET", "/api/settings");
    await evalPage(`window.__ui.setDialogOpen(${JSON.stringify(id)}, true)`);
    await waitPage(`!!document.querySelector('[role="dialog"][aria-label="设置"]')`, "设置弹窗打开", 5000);
    await waitPage(`window.__mock.requestsSnapshot().filter((r) => r.method === "GET" && r.path.startsWith("/api/settings")).length > ${getsBefore}`, "打开时触发 GET 刷新", 5000);
    await waitPage(`(() => { const el = ${selectTriggerExpr("正文字体")}; return !!el && (el.textContent || "").trim() === "黑体（界面字体）"; })()`, "刷新后显示最新正文字体", 5000);
    const dialogText = await evalPage(`(document.querySelector('[role="dialog"][aria-label="设置"]') || {}).textContent || ""`);
    assert.ok(dialogText.includes("26px"), "打开刷新后必须显示最新字号 26px：" + dialogText.slice(0, 300));
    return { proseFont: "sans", editorFontSize: 26 };
  });

  await runScenario("08 外部变更通知保护 dirty 字段并刷新其他字段，自广播不循环 GET", async () => {
    await resetMock({ proseFont: "serif", editorFontSize: 20 });
    const id = await mountUi("dialog");
    await evalPage(`window.__ui.setDialogOpen(${JSON.stringify(id)}, true)`);
    await waitPage(`!!document.querySelector('[role="dialog"][aria-label="设置"]')`, "设置弹窗打开", 5000);
    await waitPage(`!!(${selectTriggerExpr("正文字体")})`, "设置加载", 6000);
    await selectOptionByLabel("正文字体", "黑体（界面字体）");
    await waitPage(`(document.querySelector('[role="dialog"][aria-label="设置"]') || {}).textContent?.includes("有未保存的改动")`, "出现未保存状态", 4000);
    const getsBefore = await requestCount("GET", "/api/settings");
    await evalPage('window.__mock.server.settings.editorFontSize = 26; window.__mock.dispatchSettingsChanged(); true');
    await waitPage(`window.__mock.requestsSnapshot().filter((r) => r.method === "GET" && r.path.startsWith("/api/settings")).length > ${getsBefore}`, "外部通知触发刷新", 4000);
    await waitPage(`(document.querySelector('[role="dialog"][aria-label="设置"]') || {}).textContent?.includes("26px")`, "刷新其他字段 26px", 5000);
    assert.equal(await selectDisplayedText("正文字体"), "黑体（界面字体）", "未保存的 dirty 字段不得被刷新覆盖");
    await waitPage("window.__mock.settingsSnapshot().proseFont === 'sans' && window.__mock.settingsSnapshot().editorFontSize === 26", "dirty 字段随后自动保存且其他字段保留", 5000);
    await waitPage(`!((document.querySelector('[role="dialog"][aria-label="设置"]') || {}).textContent?.includes("有未保存的改动"))`, "保存成功清除 dirty", 5000);
    const getsAfterSave = await requestCount("GET", "/api/settings");
    await flushFrames(4);
    assert.equal(await requestCount("GET", "/api/settings"), getsAfterSave, "自身保存广播不得触发额外自刷新 GET 循环");
    return { getsBefore, getsAfterSave, savedFont: "sans" };
  });

  await runScenario("09 旧 GET 响应晚到不得覆盖较新响应", async () => {
    await resetMock({ proseFont: "serif", editorFontSize: 18 });
    const id = await mountUi("dialog");
    await evalPage(`window.__ui.setDialogOpen(${JSON.stringify(id)}, true)`);
    await waitPage(`!!document.querySelector('[role="dialog"][aria-label="设置"]')`, "设置打开", 5000);
    await waitPage(`!!(${selectTriggerExpr("正文字体")})`, "设置加载", 6000);
    await flushFrames(2);
    await evalPage('window.__mock.holdNext("GET", "/api/settings", { freeze: true })');
    await evalPage("window.__mock.dispatchSettingsChanged()");
    await waitPage("window.__mock.heldCount() === 1", "旧 GET 请求已挂起", 4000);
    await evalPage('window.__mock.server.settings.proseFont = "sans"; true');
    await evalPage("window.__mock.dispatchSettingsChanged()");
    await waitPage(`(() => { const el = ${selectTriggerExpr("正文字体")}; return !!el && (el.textContent || "").trim() === "黑体（界面字体）"; })()`, "较新响应生效", 5000);
    await evalPage("window.__mock.releaseHeld(0, { ok: true })");
    await flushFrames(4);
    assert.equal(await selectDisplayedText("正文字体"), "黑体（界面字体）", "旧响应（serif）晚到不得覆盖最新 sans");
    return { finalFont: "sans" };
  });

  await runScenario("10 保存失败保留原稿，saveNow/saveForBackup 明确失败且可重试成功", async () => {
    await resetMock({ editorFontSize: 18, dailyWordGoal: 3000 });
    await mountUi("hook");
    await waitPage("window.__probeCtl && typeof window.__probeCtl.update === 'function'", "hook 探针就绪", 5000);
    await evalPage("window.__probeCtl.update({ editorFontSize: 24 }); true");
    await evalPage('window.__mock.failNext("PATCH", "/api/settings", 500, "模拟保存失败", 2)');
    const result1 = await evalPage('window.__probeCtl.saveNow().then(() => "resolved", (error) => "rejected:" + error.message)');
    assert.ok(result1.startsWith("rejected:"), "saveNow 失败必须 reject，不能当作成功：" + result1);
    assert.ok(result1.includes("模拟保存失败"), "失败原因必须保留：" + result1);
    let snap = await evalPage("window.__probeCtl.snapshot");
    assert.equal(snap.editorFontSize, 24, "失败后本地原稿必须保留");
    assert.equal(snap.dirty, true, "失败后必须仍为 dirty");
    assert.ok(snap.error && snap.error.length > 0, "失败后必须暴露错误");
    assert.equal((await evalPage("window.__mock.settingsSnapshot()")).editorFontSize, 18, "失败不得改服务端");
    const result2 = await evalPage('window.__probeCtl.saveForBackup().then(() => "resolved", (error) => "rejected:" + error.message)');
    assert.ok(result2.startsWith("rejected:"), "saveForBackup 遇到保存失败必须 reject：" + result2);
    snap = await evalPage("window.__probeCtl.snapshot");
    assert.equal(snap.editorFontSize, 24);
    const result3 = await evalPage('window.__probeCtl.saveNow().then(() => "resolved", (error) => "rejected:" + error.message)');
    assert.equal(result3, "resolved", "重试成功必须 resolve：" + result3);
    assert.equal((await evalPage("window.__mock.settingsSnapshot()")).editorFontSize, 24);
    snap = await evalPage("window.__probeCtl.snapshot");
    assert.equal(snap.dirty, false, "成功后清除 dirty");
    assert.equal(snap.error, null);

    await evalPage("window.__probeCtl.update({ editorFontSize: 26 }); true");
    const backupResult = await evalPage('window.__probeCtl.saveForBackup().then(() => "resolved", (error) => "rejected:" + error.message)');
    assert.equal(backupResult, "resolved", "备份前保存必须立即刷盘成功：" + backupResult);
    assert.equal((await evalPage("window.__mock.settingsSnapshot()")).editorFontSize, 26, "备份前保存必须等待最新修改落盘");
    return { result1, backupResult };
  });

  await runScenario("11 600ms 防抖、在途追加完整落盘，关闭立即 flush 且重开保留", async () => {
    await resetMock({ proseFont: "serif", editorFontSize: 18, dailyWordGoal: 3000 });
    const hookId = await mountUi("hook");
    await waitPage("window.__probeCtl && typeof window.__probeCtl.update === 'function'", "hook 探针就绪", 5000);
    await evalPage("window.__probeCtl.update({ editorFontSize: 24 }); true");
    await flushFrames(3);
    const immediate = await requestCount("PATCH", "/api/settings");
    assert.equal(immediate, 0, "更新后 600ms 防抖期间不得立即发送 PATCH");
    await evalPage('window.__mock.holdNext("PATCH", "/api/settings")');
    await evalPage('(() => { window.__savePromise = window.__probeCtl.saveNow().then(() => "resolved", (error) => "rejected:" + error.message); return true; })()');
    await waitPage("window.__mock.heldCount() === 1", "首次保存请求在途", 4000);
    await evalPage("window.__probeCtl.update({ dailyWordGoal: 4444 }); true");
    await evalPage("window.__mock.releaseHeld(0, { ok: true })");
    const saveResult = await evalPage("window.__savePromise");
    assert.equal(saveResult, "resolved", "saveNow 应在全部追加修改落盘后 resolve：" + saveResult);
    const serverAfter = await evalPage("window.__mock.settingsSnapshot()");
    assert.equal(serverAfter.editorFontSize, 24, "第一段修改必须落盘");
    assert.equal(serverAfter.dailyWordGoal, 4444, "在途追加的修改必须在 saveNow resolve 前落盘");
    const patchRequests = (await requestsSnapshot()).filter((r) => r.method === "PATCH" && r.path.startsWith("/api/settings"));
    assert.equal(patchRequests.length, 2, "在途追加必须串行发出两批 PATCH");
    assert.deepEqual(patchRequests[0].body, { editorFontSize: 24 });
    assert.deepEqual(patchRequests[1].body, { dailyWordGoal: 4444 });
    await evalPage(`window.__ui.unmount(${JSON.stringify(hookId)})`);

    await resetMock({ proseFont: "serif", editorFontSize: 18 });
    const dialogId = await mountUi("dialog");
    await evalPage(`window.__ui.setDialogOpen(${JSON.stringify(dialogId)}, true)`);
    await waitPage(`!!document.querySelector('[role="dialog"][aria-label="设置"]')`, "设置打开", 5000);
    await waitPage(`!!(${selectTriggerExpr("正文字体")})`, "设置加载", 6000);
    await selectOptionByLabel("正文字体", "黑体（界面字体）");
    await flushFrames(2);
    assert.equal(await requestCount("PATCH", "/api/settings"), 0, "关闭前仍处于防抖窗口");
    await evalPage(`window.__ui.setDialogOpen(${JSON.stringify(dialogId)}, false)`);
    await waitPage("window.__mock.requestsSnapshot().some((r) => r.method === 'PATCH' && r.path.startsWith('/api/settings'))", "关闭设置立即 flush PATCH", 450);
    await waitPage("window.__mock.settingsSnapshot().proseFont === 'sans'", "关闭 flush 已持久化", 4000);
    await flushFrames(3);
    await evalPage(`window.__ui.setDialogOpen(${JSON.stringify(dialogId)}, true)`);
    await waitPage(`!!document.querySelector('[role="dialog"][aria-label="设置"]')`, "重开设置", 5000);
    await waitPage(`(() => { const el = ${selectTriggerExpr("正文字体")}; return !!el && (el.textContent || "").trim() === "黑体（界面字体）"; })()`, "重开后保留已保存值", 5000);
    const reopenText = await evalPage(`(document.querySelector('[role="dialog"][aria-label="设置"]') || {}).textContent || ""`);
    assert.equal(reopenText.includes("有未保存的改动"), false, "重开后不得残留 dirty");
    return { patchBodies: patchRequests.length, closedFlush: "sans" };
  });

  await runScenario("12 页面离开保护：dirty 时阻止 beforeunload，卸载时仍尽力 keepalive 落盘", async () => {
    await resetMock({ editorFontSize: 18 });
    const id = await mountUi("hook");
    await waitPage("window.__probeCtl && typeof window.__probeCtl.update === 'function'", "hook 探针就绪", 5000);
    await evalPage("window.__probeCtl.update({ editorFontSize: 23 }); true");
    await waitPage("window.__probeCtl.snapshot.dirty === true", "hook 进入 dirty", 3000);
    const unload = await evalPage(`(() => { const event = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(event); return { prevented: event.defaultPrevented, returnValue: event.returnValue }; })()`);
    assert.equal(unload.prevented, true, "dirty 时 beforeunload 必须阻止离开：" + JSON.stringify(unload));
    await evalPage(`window.__ui.unmount(${JSON.stringify(id)})`);
    await waitPage("window.__mock.requestsSnapshot().some((r) => r.method === 'PATCH' && r.path.startsWith('/api/settings'))", "卸载时触发 keepalive 保存请求", 1000);
    const unloadPatches = (await requestsSnapshot()).filter((r) => r.method === "PATCH" && r.path.startsWith("/api/settings"));
    assert.equal(unloadPatches.length, 1, "卸载时仅有缓冲应仅发一笔离开批次");
    assert.equal(unloadPatches[0].keepalive, true, "卸载仅有缓冲时实际请求参数必须 keepalive=true：" + JSON.stringify(unloadPatches[0]));
    await waitPage("window.__mock.settingsSnapshot().editorFontSize === 23", "离开前保存请求已提交", 3000);
    return { unload, persisted: 23, keepalive: unloadPatches[0].keepalive };
  });

  await runScenario("13 关闭时保存失败，重开后保留原稿、错误与可重试", async () => {
    await resetMock({ proseFont: "serif", editorFontSize: 18 });
    const id = await mountUi("dialog");
    await evalPage(`window.__ui.setDialogOpen(${JSON.stringify(id)}, true)`);
    await waitPage(`!!document.querySelector('[role="dialog"][aria-label="设置"]')`, "设置打开", 5000);
    await waitPage(`!!(${selectTriggerExpr("正文字体")})`, "设置加载", 6000);
    await evalPage('window.__mock.failNext("PATCH", "/api/settings", 500, "模拟关闭保存失败")');
    await selectOptionByLabel("正文字体", "黑体（界面字体）");
    await evalPage(`window.__ui.setDialogOpen(${JSON.stringify(id)}, false)`);
    await waitPage("window.__mock.requestsSnapshot().some((r) => r.method === 'PATCH' && r.path.startsWith('/api/settings'))", "关闭立即保存请求", 450);
    await waitPage(`[...document.querySelectorAll('[role="status"]')].some((n) => (n.textContent || "").includes("设置保存失败"))`, "关闭保存失败提示", 4000);
    assert.equal((await evalPage("window.__mock.settingsSnapshot()")).proseFont, "serif", "失败不得写入服务端");
    await evalPage(`window.__ui.setDialogOpen(${JSON.stringify(id)}, true)`);
    await waitPage(`!!document.querySelector('[role="dialog"][aria-label="设置"]')`, "重开设置", 5000);
    await flushFrames(3);
    assert.equal(await selectDisplayedText("正文字体"), "黑体（界面字体）", "重开后必须保留未保存原稿");
    const text = await evalPage(`(document.querySelector('[role="dialog"][aria-label="设置"]') || {}).textContent || ""`);
    assert.ok(text.includes("保存失败"), "重开后必须显示保存失败状态：" + text.slice(0, 200));
    await clickQuery(`[...document.querySelectorAll('[role="dialog"][aria-label="设置"] button')].find((b) => (b.textContent || "").trim() === "重试")`, "重试保存按钮");
    await waitPage("window.__mock.settingsSnapshot().proseFont === 'sans'", "重试保存成功", 5000);
    await waitPage(`!((document.querySelector('[role="dialog"][aria-label="设置"]') || {}).textContent?.includes("保存失败"))`, "成功后清除失败状态", 5000);
    return { proseFont: "sans", retried: true };
  });

  await runScenario("00 真实 Chromium 临时 IndexedDB：createIndexedDbLocalStore 40 并发 update 各写不同键全部保留", async () => {
    const report = await evalPage("window.__ui.testIndexedDbConcurrency()");
    assert.equal(report.result?.keys ?? report.keys, 40, "40 个并发 update 必须全部保留：" + JSON.stringify(report));
    assert.equal(report.result?.valuesOk ?? report.valuesOk, true, "每个键写入的值必须正确：" + JSON.stringify(report));
    return report.result ?? report;
  });

  await runScenario("14 P1-26 卸载后停止 UI 回写但串行排空追加批次，末批成功前 saveNow 不得 resolve", async () => {
    await resetMock({ proseFont: "serif", editorFontSize: 18, dailyWordGoal: 3000 });
    const hookId = await mountUi("hook");
    await waitPage("window.__probeCtl && typeof window.__probeCtl.update === 'function'", "hook 探针就绪", 5000);
    await evalPage("window.__probeCtl.update({ editorFontSize: 24 }); true");
    await evalPage('window.__mock.holdNext("PATCH", "/api/settings")');
    await evalPage('(() => { window.__saveUnmount = window.__probeCtl.saveNow().then(() => "resolved", (error) => "rejected:" + error.message); return true; })()');
    await waitPage("window.__mock.heldCount() === 1", "首批 PATCH 在途挂起", 4000);
    const publishBefore = await evalPage("window.__probeCtl.publishCount()");
    await evalPage("window.__probeCtl.update({ dailyWordGoal: 4444 }); true");
    await evalPage(`window.__ui.unmount(${JSON.stringify(hookId)})`);
    await evalPage('window.__mock.holdNext("PATCH", "/api/settings")');
    await evalPage("window.__mock.releaseHeld(0, { ok: true })");
    await waitPage("window.__mock.heldCount() === 1", "卸载后第二批 PATCH 仍应串行发出并挂起", 4000);
    const summaries = await evalPage("window.__mock.heldSummaries()");
    assert.equal(summaries[0].body.dailyWordGoal, 4444, "卸载后发出的第二批必须是在途追加字段");
    const patches = (await requestsSnapshot()).filter((r) => r.method === "PATCH" && r.path.startsWith("/api/settings"));
    assert.equal(patches.length, 2, "两批必须依次发送");
    assert.deepEqual(patches.map((r) => r.body), [{ editorFontSize: 24 }, { dailyWordGoal: 4444 }]);
    const pending = await evalPage('Promise.race([window.__saveUnmount, new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve("pending"))))])');
    assert.equal(pending, "pending", "最后一批尚未成功前 saveNow 不得 resolve");
    await evalPage("window.__mock.releaseHeld(0, { ok: true })");
    const outcome = await evalPage("window.__saveUnmount");
    assert.equal(outcome, "resolved", "全部批次落盘后 saveNow 必须 resolve：" + outcome);
    const serverAfter = await evalPage("window.__mock.settingsSnapshot()");
    assert.equal(serverAfter.editorFontSize, 24);
    assert.equal(serverAfter.dailyWordGoal, 4444);
    await flushFrames(3);
    const publishAfter = await evalPage("window.__probeCtl.publishCount()");
    assert.equal(publishAfter, publishBefore, "卸载后不得再调用 React 回写 publish");
    return { patches: patches.length, publishCalls: publishAfter };
  });

  await runScenario("15 P1-26 卸载后第二批失败必须 reject，并保留首批已成功结果", async () => {
    await resetMock({ editorFontSize: 18, dailyWordGoal: 3000 });
    const hookId = await mountUi("hook");
    await waitPage("window.__probeCtl && typeof window.__probeCtl.update === 'function'", "hook 探针就绪", 5000);
    await evalPage("window.__probeCtl.update({ editorFontSize: 24 }); true");
    await evalPage('window.__mock.holdNext("PATCH", "/api/settings")');
    await evalPage('(() => { window.__saveUnmountFail = window.__probeCtl.saveNow().then(() => "resolved", (error) => "rejected:" + error.message); return true; })()');
    await waitPage("window.__mock.heldCount() === 1", "首批 PATCH 在途挂起", 4000);
    await evalPage("window.__probeCtl.update({ dailyWordGoal: 4444 }); true");
    await evalPage(`window.__ui.unmount(${JSON.stringify(hookId)})`);
    await evalPage('window.__mock.holdNext("PATCH", "/api/settings")');
    await evalPage("window.__mock.releaseHeld(0, { ok: true })");
    await waitPage("window.__mock.heldCount() === 1", "第二批 PATCH 挂起", 4000);
    await evalPage('window.__mock.releaseHeld(0, { status: 500, message: "第二批保存失败" })');
    const outcome = await evalPage("window.__saveUnmountFail");
    assert.ok(outcome.startsWith("rejected:"), "第二批失败必须 reject：" + outcome);
    assert.ok(outcome.includes("第二批保存失败"), "必须保留第二批失败原因：" + outcome);
    const serverAfter = await evalPage("window.__mock.settingsSnapshot()");
    assert.equal(serverAfter.editorFontSize, 24, "首批成功结果必须保留");
    assert.equal(serverAfter.dailyWordGoal, 3000, "失败批次不得写入服务端");
    return { outcome };
  });

  await runScenario("16 P1-26 在途同字段修改与 pagehide 交错：不并行重复发、不旧值倒灌、后续 keepalive", async () => {
    await resetMock({ editorFontSize: 18, dailyWordGoal: 3000 });
    await mountUi("hook");
    await waitPage("window.__probeCtl && typeof window.__probeCtl.update === 'function'", "hook 探针就绪", 5000);
    await evalPage("window.__probeCtl.update({ editorFontSize: 24 }); true");
    await evalPage('window.__mock.holdNext("PATCH", "/api/settings")');
    await evalPage('(() => { window.__saveInterleave = window.__probeCtl.saveNow().then(() => "resolved", (error) => "rejected:" + error.message); return true; })()');
    await waitPage("window.__mock.heldCount() === 1", "首批 PATCH 挂起", 4000);
    await evalPage("window.__probeCtl.update({ editorFontSize: 26, dailyWordGoal: 4444 }); true");
    await evalPage('window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: false })); true');
    await evalPage('window.__mock.holdNext("PATCH", "/api/settings")');
    const heldBeforeRelease = await evalPage("window.__mock.heldCount()");
    assert.equal(heldBeforeRelease, 1, "pagehide 期间不得并行发出第二笔 PATCH");
    await evalPage("window.__mock.releaseHeld(0, { ok: true })");
    await waitPage("window.__mock.heldCount() === 1", "第二批 PATCH 挂起", 4000);
    const summaries = await evalPage("window.__mock.heldSummaries()");
    assert.deepEqual(summaries[0].body, { editorFontSize: 26, dailyWordGoal: 4444 }, "同字段后续修改必须覆盖旧值进入下一批");
    assert.equal(summaries[0].keepalive, true, "pagehide 后剩余批次应以 keepalive 发送");
    const pending = await evalPage('Promise.race([window.__saveInterleave, new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve("pending"))))])');
    assert.equal(pending, "pending", "末批未完成前 saveNow 不得 resolve");
    await evalPage("window.__mock.releaseHeld(0, { ok: true })");
    assert.equal(await evalPage("window.__saveInterleave"), "resolved");
    const serverAfter = await evalPage("window.__mock.settingsSnapshot()");
    assert.equal(serverAfter.editorFontSize, 26, "同字段最终值必须为最新 26");
    assert.equal(serverAfter.dailyWordGoal, 4444);
    const patches = (await requestsSnapshot()).filter((r) => r.method === "PATCH" && r.path.startsWith("/api/settings"));
    assert.deepEqual(patches.map((r) => r.body), [{ editorFontSize: 24 }, { editorFontSize: 26, dailyWordGoal: 4444 }]);
    const snapshot = await evalPage("window.__probeCtl.snapshot");
    assert.equal(snapshot.editorFontSize, 26, "UI 状态不得被旧响应倒灌");
    return { patches: patches.length };
  });

  await runScenario("17 P1-27 禁用词独立草稿：编辑中外部刷新不清空，失败重试成功后才确认，干净时同步", async () => {
    await resetMock({ editorFontSize: 18, styleDna: { summary: "", forbiddenWords: [] }, goldenSnippets: [] });
    const id = await mountUi("snippets");
    await waitPage(`!![...document.querySelectorAll('#${id} input')].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(FORBIDDEN_PLACEHOLDER)})`, "禁用词输入加载", 5000);
    await focusInputByPlaceholder(FORBIDDEN_PLACEHOLDER);
    await setInputByPlaceholder(FORBIDDEN_PLACEHOLDER, "当前正在编辑");
    const getsBefore = await requestCount("GET", "/api/settings");
    await evalPage('window.__mock.server.settings.editorFontSize = 26; window.__mock.dispatchSettingsChanged(); true');
    await waitPage(`window.__mock.requestsSnapshot().filter((r) => r.method === "GET" && r.path.startsWith("/api/settings")).length > ${getsBefore}`, "外部刷新 GET", 4000);
    await flushFrames(4);
    assert.equal(await inputValueByPlaceholder(FORBIDDEN_PLACEHOLDER), "当前正在编辑", "编辑中派发外部刷新不得清空/回退草稿");
    await setInputByPlaceholder(FORBIDDEN_PLACEHOLDER, "当前正在编辑，后续新输入");
    await evalPage('window.__mock.server.settings.editorFontSize = 27; window.__mock.dispatchSettingsChanged(); true');
    await flushFrames(4);
    assert.equal(await inputValueByPlaceholder(FORBIDDEN_PLACEHOLDER), "当前正在编辑，后续新输入", "其他字段刷新不得覆盖未保存草稿");

    await evalPage('window.__mock.failNext("PATCH", "/api/settings", 500, "模拟禁用词保存失败")');
    await blurInputByPlaceholder(FORBIDDEN_PLACEHOLDER);
    await waitPage("window.__mock.requestsSnapshot().some((r) => r.method === 'PATCH' && r.path.startsWith('/api/settings'))", "首次保存 PATCH", 4000);
    await waitPage(`[...document.querySelectorAll('[role="status"]')].some((n) => (n.textContent || "").includes("设置保存失败"))`, "保存失败提示", 4000);
    assert.deepEqual((await evalPage("window.__mock.settingsSnapshot()")).styleDna.forbiddenWords, [], "失败不得写入服务端");
    assert.equal(await inputValueByPlaceholder(FORBIDDEN_PLACEHOLDER), "当前正在编辑，后续新输入", "失败后原稿必须保留");
    const getsAfterFail = await requestCount("GET", "/api/settings");
    await evalPage('window.__mock.server.settings.editorFontSize = 28; window.__mock.dispatchSettingsChanged(); true');
    await waitPage(`window.__mock.requestsSnapshot().filter((r) => r.method === "GET" && r.path.startsWith("/api/settings")).length > ${getsAfterFail}`, "失败后外部刷新", 4000);
    await flushFrames(3);
    assert.equal(await inputValueByPlaceholder(FORBIDDEN_PLACEHOLDER), "当前正在编辑，后续新输入", "失败未确认版本不得被外部刷新覆盖");

    await focusInputByPlaceholder(FORBIDDEN_PLACEHOLDER);
    await blurInputByPlaceholder(FORBIDDEN_PLACEHOLDER);
    await waitPage(`JSON.stringify(window.__mock.settingsSnapshot().styleDna.forbiddenWords) === JSON.stringify(["当前正在编辑", "后续新输入"])`, "重试保存成功", 5000);
    await waitPage(`([...document.querySelectorAll("input")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(FORBIDDEN_PLACEHOLDER)}) || {}).value === "当前正在编辑、后续新输入"`, "成功后确认对应版本并规范化", 4000);
    const patchesAfterRetry = await requestCount("PATCH", "/api/settings");
    assert.equal(patchesAfterRetry, 2, "失败一次 + 重试成功一次");

    await evalPage('window.__mock.server.settings.styleDna = Object.assign({}, window.__mock.server.settings.styleDna, { forbiddenWords: ["外部词"] }); window.__mock.dispatchSettingsChanged(); true');
    await waitPage(`([...document.querySelectorAll("input")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(FORBIDDEN_PLACEHOLDER)}) || {}).value === "外部词"`, "干净时同步外部最新值", 5000);
    await focusInputByPlaceholder(FORBIDDEN_PLACEHOLDER);
    await evalPage('window.__mock.server.settings.styleDna = Object.assign({}, window.__mock.server.settings.styleDna, { forbiddenWords: ["未修改同步"] }); window.__mock.dispatchSettingsChanged(); true');
    await waitPage(`([...document.querySelectorAll("input")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(FORBIDDEN_PLACEHOLDER)}) || {}).value === "未修改同步"`, "未修改聚焦时干净同步", 5000);
    await blurInputByPlaceholder(FORBIDDEN_PLACEHOLDER);
    await flushFrames(3);
    assert.equal(await requestCount("PATCH", "/api/settings"), patchesAfterRetry, "未修改失焦不得触发保存");
    return { patches: patchesAfterRetry, synced: "未修改同步" };
  });

  await runScenario("17b P1-27 失焦提交在途继续输入：提交版本成功后不得覆盖后续草稿", async () => {
    await resetMock({ styleDna: { summary: "", forbiddenWords: [] }, goldenSnippets: [] });
    const id = await mountUi("snippets");
    await waitPage(`!![...document.querySelectorAll('#${id} input')].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(FORBIDDEN_PLACEHOLDER)})`, "禁用词输入加载", 5000);
    await focusInputByPlaceholder(FORBIDDEN_PLACEHOLDER);
    await setInputByPlaceholder(FORBIDDEN_PLACEHOLDER, "提交版本");
    await evalPage('window.__mock.holdNext("PATCH", "/api/settings")');
    await blurInputByPlaceholder(FORBIDDEN_PLACEHOLDER);
    await waitPage("window.__mock.heldCount() === 1", "失焦保存 PATCH 挂起", 4000);
    await focusInputByPlaceholder(FORBIDDEN_PLACEHOLDER);
    await setInputByPlaceholder(FORBIDDEN_PLACEHOLDER, "后续草稿");
    await evalPage("window.__mock.releaseHeld(0, { ok: true })");
    await waitPage('JSON.stringify(window.__mock.settingsSnapshot().styleDna.forbiddenWords) === JSON.stringify(["提交版本"])', "提交版本落盘", 4000);
    await flushFrames(4);
    assert.equal(await inputValueByPlaceholder(FORBIDDEN_PLACEHOLDER), "后续草稿", "已提交旧版本成功返回不得覆盖期间新输入");
    await blurInputByPlaceholder(FORBIDDEN_PLACEHOLDER);
    await waitPage('JSON.stringify(window.__mock.settingsSnapshot().styleDna.forbiddenWords) === JSON.stringify(["后续草稿"])', "后续草稿保存成功", 5000);
    await waitPage(`([...document.querySelectorAll("input")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(FORBIDDEN_PLACEHOLDER)}) || {}).value === "后续草稿"`, "新草稿确认", 4000);
    const patches = (await requestsSnapshot()).filter((r) => r.method === "PATCH" && r.path.startsWith("/api/settings"));
    assert.equal(patches.length, 2, "两次提交分别保存");
    return { saved: ["提交版本", "后续草稿"] };
  });

  await runScenario("18 P1-28 闪念旧版已入库但阶段二失败，修改正文后再转换：新版本独立入库且不覆盖旧金句", async () => {
    const note = { id: "sp-note-2", novelId: "nov-1", chapterId: "ch-1", content: "old spark", source: "manual", status: "inbox", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };
    await resetMock({ goldenSnippets: [] }, [note]);
    await mountUi("spark");
    await waitPage('!!document.querySelector(\'button[aria-label="存入金句库"]\') && document.body.textContent.includes("old spark")', "闪念列表加载", 5000);
    await evalPage('window.__mock.failNext("PATCH", "/api/spark/sp-note-2", 500, "模拟标记转换失败")');
    await clickQuery('document.querySelector(\'button[aria-label="存入金句库"]\')', "首次存入金句库");
    await waitPage("window.__mock.settingsSnapshot().goldenSnippets.length === 1", "旧版金句落盘", 4000);
    await waitPage(`[...document.querySelectorAll('[role="status"]')].some((n) => (n.textContent || "").includes("保存失败"))`, "阶段二失败提示", 4000);
    assert.equal((await evalPage("window.__mock.sparkSnapshot()"))[0].status, "inbox", "阶段二失败不得标记 converted");
    const firstPosts = (await requestsSnapshot()).filter((r) => r.method === "POST" && r.path === "/api/settings");
    assert.equal(firstPosts.length, 1);
    const oldId = firstPosts[0].body.goldenSnippetsOp.snippet.id;
    assert.match(oldId, /^gs-spark-sp-note-2-[a-z0-9]+$/);

    await clickQuery('document.querySelector(\'button[aria-label="编辑闪念"]\')', "编辑闪念");
    await waitPage(`[...document.querySelectorAll("textarea")].some((el) => el.value === "old spark")`, "编辑框载入旧正文", 4000);
    await setInputByPlaceholder(SPARK_TEXT_PLACEHOLDER, "modified spark");
    await clickQuery(`[...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "保存修改")`, "保存修改闪念");
    await waitPage('window.__mock.sparkSnapshot()[0].content === "modified spark"', "闪念正文已修改", 5000);
    await waitPage('document.body.textContent.includes("modified spark")', "修改后刷新显示", 5000);
    const updatedAtAfterEdit = (await evalPage("window.__mock.sparkSnapshot()"))[0].updatedAt;
    assert.notEqual(updatedAtAfterEdit, note.updatedAt);

    await clickQuery('document.querySelector(\'button[aria-label="存入金句库"]\')', "修改后再转换");
    await waitPage("window.__mock.sparkSnapshot()[0].status === 'converted'", "修改后转换成功", 5000);
    await waitPage(`[...document.querySelectorAll('[role="status"]')].some((n) => (n.textContent || "").includes("已存入金句库"))`, "转换成功提示", 4000);
    const posts = (await requestsSnapshot()).filter((r) => r.method === "POST" && r.path === "/api/settings");
    assert.equal(posts.length, 2);
    const newId = posts[1].body.goldenSnippetsOp.snippet.id;
    assert.match(newId, /^gs-spark-sp-note-2-[a-z0-9]+$/);
    assert.notEqual(newId, oldId, "正文改变后必须使用新的版本操作身份，不能复用旧 ID 静默丢失");
    const snippets = (await evalPage("window.__mock.settingsSnapshot()")).goldenSnippets;
    assert.equal(snippets.length, 2, "旧版与修改版金句都应保留");
    assert.deepEqual(new Set(snippets.map((item) => item.text)), new Set(["old spark", "modified spark"]), "修改后的正文必须实际入库且不覆盖旧金句");
    const convertedPatches = (await requestsSnapshot()).filter((r) => r.method === "PATCH" && r.path === "/api/spark/sp-note-2" && r.body && r.body.status === "converted");
    assert.equal(convertedPatches.length, 2, "首次失败 + 修改后成功各一次");
    assert.equal(convertedPatches[0].body.expectedUpdatedAt, note.updatedAt, "首次转换必须携带当时版本 expectedUpdatedAt");
    assert.equal(convertedPatches[1].body.expectedUpdatedAt, updatedAtAfterEdit, "修改后转换必须携带最新 expectedUpdatedAt");
    return { oldId, newId, texts: snippets.map((item) => item.text) };
  });

  await runScenario("18b P1-28 阶段二失败重试：同版同 ID 幂等仅落一条，成功后才标记 converted", async () => {
    const note = { id: "sp-note-3", novelId: "nov-1", chapterId: "ch-1", content: "阶段二失败重试正文", source: "manual", status: "inbox", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };
    await resetMock({ goldenSnippets: [] }, [note]);
    await mountUi("spark");
    await waitPage('!!document.querySelector(\'button[aria-label="存入金句库"]\')', "闪念列表加载", 5000);
    await evalPage('window.__mock.failNext("PATCH", "/api/spark/sp-note-3", 500, "模拟一次状态失败")');
    await clickQuery('document.querySelector(\'button[aria-label="存入金句库"]\')', "首次转换");
    await waitPage("window.__mock.settingsSnapshot().goldenSnippets.length === 1", "金句已落盘", 4000);
    await waitPage(`[...document.querySelectorAll('[role="status"]')].some((n) => (n.textContent || "").includes("保存失败"))`, "状态失败提示", 4000);
    assert.equal((await evalPage("window.__mock.sparkSnapshot()"))[0].status, "inbox");
    await clickQuery('document.querySelector(\'button[aria-label="存入金句库"]\')', "重试转换");
    await waitPage("window.__mock.sparkSnapshot()[0].status === 'converted'", "重试后转换成功", 5000);
    const posts = (await requestsSnapshot()).filter((r) => r.method === "POST" && r.path === "/api/settings");
    assert.equal(posts.length, 2);
    const id = posts[0].body.goldenSnippetsOp.snippet.id;
    assert.match(id, /^gs-spark-sp-note-3-[a-z0-9]+$/);
    assert.equal(posts[1].body.goldenSnippetsOp.snippet.id, id, "同内容重试必须复用同一版本 ID");
    assert.equal(posts[1].body.goldenSnippetsOp.snippet.text, "阶段二失败重试正文");
    assert.equal((await evalPage("window.__mock.settingsSnapshot()")).goldenSnippets.length, 1, "同版重试只能有一条金句");
    return { id, posts: posts.length };
  });

  await runScenario("18c P1-28 同 ID 已被人工改写内容不一致：检查实际入库条目，明确失败且不标记 converted、不覆盖改写", async () => {
    const note = { id: "sp-note-4", novelId: "nov-1", chapterId: "ch-1", content: "人工改写前正文", source: "manual", status: "inbox", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };
    await resetMock({ goldenSnippets: [] }, [note]);
    await mountUi("spark");
    await waitPage('!!document.querySelector(\'button[aria-label="存入金句库"]\')', "闪念列表加载", 5000);
    await evalPage('window.__mock.failNext("PATCH", "/api/spark/sp-note-4", 500, "模拟首次状态失败")');
    await clickQuery('document.querySelector(\'button[aria-label="存入金句库"]\')', "首次转换");
    await waitPage("window.__mock.settingsSnapshot().goldenSnippets.length === 1", "首次金句写入", 4000);
    await waitPage(`[...document.querySelectorAll('[role="status"]')].some((n) => (n.textContent || "").includes("保存失败"))`, "首次状态失败提示", 4000);
    await evalPage('window.__mock.server.settings.goldenSnippets[0].text = "人工改写后的金句"; true');
    const patchesBefore = (await requestsSnapshot()).filter((r) => r.method === "PATCH" && r.path === "/api/spark/sp-note-4").length;
    await clickQuery('document.querySelector(\'button[aria-label="存入金句库"]\')', "重试转换撞上人工改写");
    await waitPage(`[...document.querySelectorAll('[role="status"]')].some((n) => (n.textContent || "").includes("未标记"))`, "明确提示未标记转换", 5000);
    await flushFrames(3);
    assert.equal((await evalPage("window.__mock.sparkSnapshot()"))[0].status, "inbox", "同 ID 内容不一致时不得标记 converted");
    const patchesAfter = (await requestsSnapshot()).filter((r) => r.method === "PATCH" && r.path === "/api/spark/sp-note-4").length;
    assert.equal(patchesAfter, patchesBefore, "内容不一致时不得发送 converted 状态 PATCH");
    const snippets = (await evalPage("window.__mock.settingsSnapshot()")).goldenSnippets;
    assert.equal(snippets.length, 1);
    assert.equal(snippets[0].text, "人工改写后的金句", "不得覆盖人工改写内容");
    return { status: "inbox", text: snippets[0].text };
  });

  await runScenario("18d P1-28 长正文按既有规范化验证并显式告知截断，不静默丢失", async () => {
    const longText = "长".repeat(4500);
    const note = { id: "sp-note-5", novelId: "nov-1", chapterId: "ch-1", content: longText, source: "manual", status: "inbox", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };
    await resetMock({ goldenSnippets: [] }, [note]);
    await mountUi("spark");
    await waitPage('!!document.querySelector(\'button[aria-label="存入金句库"]\')', "闪念列表加载", 8000);
    await clickQuery('document.querySelector(\'button[aria-label="存入金句库"]\')', "长正文转换");
    await waitPage("window.__mock.sparkSnapshot()[0].status === 'converted'", "长正文转换完成", 5000);
    await waitPage(`[...document.querySelectorAll('[role="status"]')].some((n) => (n.textContent || "").includes("已存入金句库"))`, "长正文成功提示", 4000);
    const posts = (await requestsSnapshot()).filter((r) => r.method === "POST" && r.path === "/api/settings");
    assert.equal(posts[0].body.goldenSnippetsOp.snippet.text.length, 4000, "长正文必须按既有规范化截为 4000 字");
    const snippets = (await evalPage("window.__mock.settingsSnapshot()")).goldenSnippets;
    assert.equal(snippets[0].text.length, 4000, "实际上库条目必须与提交的规范化值一致");
    assert.ok((await toastText()).includes("4000"), "超过 4000 字截断必须显式告知，不得静默丢失：" + (await toastText()));
    return { storedLength: snippets[0].text.length };
  });

  await runScenario("18e P1-28 转换在途原闪念被修改：旧版本不标记新正文为已转换，重试新版本才成功", async () => {
    const note = { id: "sp-note-6", novelId: "nov-1", chapterId: "ch-1", content: "在途原闪念", source: "manual", status: "inbox", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };
    await resetMock({ goldenSnippets: [] }, [note]);
    await mountUi("spark");
    await waitPage('!!document.querySelector(\'button[aria-label="存入金句库"]\') && document.body.textContent.includes("在途原闪念")', "闪念列表加载", 5000);
    await evalPage('window.__mock.holdNext("POST", "/api/settings")');
    await clickQuery('document.querySelector(\'button[aria-label="存入金句库"]\')', "开始转换并入队");
    await waitPage("window.__mock.heldCount() === 1", "金句写入挂起", 4000);
    // 在途期间通过真实编辑按钮修改原闪念正文
    await clickQuery('document.querySelector(\'button[aria-label="编辑闪念"]\')', "编辑原闪念");
    await waitPage(`[...document.querySelectorAll("textarea")].some((el) => el.value === "在途原闪念")`, "编辑框载入", 4000);
    await setInputByPlaceholder(SPARK_TEXT_PLACEHOLDER, "在途修改后的正文");
    await clickQuery(`[...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "保存修改")`, "保存在途修改");
    await waitPage('window.__mock.sparkSnapshot()[0].content === "在途修改后的正文"', "原闪念在途已修改", 5000);
    const modifiedStamp = (await evalPage("window.__mock.sparkSnapshot()"))[0].updatedAt;
    await evalPage("window.__mock.releaseHeld(0, { ok: true })");
    await waitPage(`[...document.querySelectorAll('[role="status"]')].some((n) => (n.textContent || "").includes("保存失败"))`, "旧版本转换不得标记成功", 5000);
    await waitPage("window.__mock.settingsSnapshot().goldenSnippets.length === 1", "旧版本金句已写入", 4000);
    await flushFrames(3);
    let spark = (await evalPage("window.__mock.sparkSnapshot()"))[0];
    assert.equal(spark.status, "inbox", "在途正文被修改后不得把修改后的闪念标记 converted");
    assert.equal(spark.content, "在途修改后的正文");
    const convertedAttempts = (await requestsSnapshot()).filter((r) => r.method === "PATCH" && r.path === "/api/spark/sp-note-6" && r.body && r.body.status === "converted");
    assert.equal(convertedAttempts.length, 1, "应尝试一次状态标记");
    assert.equal(convertedAttempts[0].body.expectedUpdatedAt, note.updatedAt, "状态标记必须携带发起转换时的 expectedUpdatedAt");
    assert.notEqual(modifiedStamp, note.updatedAt);
    assert.equal((await evalPage("window.__mock.settingsSnapshot()")).goldenSnippets[0].text, "在途原闪念", "已写入的是发起转换时的旧正文");
    // 用修改后的正文再次转换：新版本 ID 入库并成功标记
    await clickQuery('document.querySelector(\'button[aria-label="存入金句库"]\')', "修改后重新转换");
    await waitPage("window.__mock.sparkSnapshot()[0].status === 'converted'", "修改后转换成功", 5000);
    const posts = (await requestsSnapshot()).filter((r) => r.method === "POST" && r.path === "/api/settings");
    assert.equal(posts.length, 2);
    assert.notEqual(posts[1].body.goldenSnippetsOp.snippet.id, posts[0].body.goldenSnippetsOp.snippet.id, "修改后的正文必须使用新版本 ID");
    const snippets = (await evalPage("window.__mock.settingsSnapshot()")).goldenSnippets;
    assert.deepEqual(new Set(snippets.map((item) => item.text)), new Set(["在途原闪念", "在途修改后的正文"]), "新正文必须实际入库，旧金句保留");
    const finalConverted = (await requestsSnapshot()).filter((r) => r.method === "PATCH" && r.path === "/api/spark/sp-note-6" && r.body && r.body.status === "converted");
    assert.equal(finalConverted.length, 2);
    assert.equal(finalConverted[1].body.expectedUpdatedAt, modifiedStamp, "新版本转换携带修改后的 expectedUpdatedAt");
    return { status: "converted", texts: snippets.map((item) => item.text) };
  });

  await runScenario("19 P2-09 冻结的旧 PATCH 响应晚到不得覆盖较新 GET 显示的外部字段", async () => {
    await resetMock({ proseFont: "serif", editorFontSize: 18, dailyWordGoal: 3000 });
    await mountUi("hook");
    await waitPage("window.__probeCtl && typeof window.__probeCtl.update === 'function'", "hook 探针就绪", 5000);
    await evalPage("window.__probeCtl.update({ editorFontSize: 24 }); true");
    await evalPage('window.__mock.holdNext("PATCH", "/api/settings", { applyOnArrival: true })');
    await evalPage('(() => { window.__saveOrder = window.__probeCtl.saveNow().then(() => "resolved", (error) => "rejected:" + error.message); return true; })()');
    await waitPage("window.__mock.heldCount() === 1", "PATCH 写入并冻结响应", 4000);
    const afterApply = await evalPage("window.__mock.settingsSnapshot()");
    assert.equal(afterApply.editorFontSize, 24, "PATCH 已在服务端写入");
    assert.equal(afterApply.proseFont, "serif", "冻结响应体仍为写入时快照");
    await evalPage('window.__mock.server.settings.proseFont = "sans"; window.__mock.dispatchSettingsChanged(); true');
    await waitPage("window.__probeCtl.snapshot && window.__probeCtl.snapshot.proseFont === 'sans'", "GET 刷新显示外部 sans", 5000);
    assert.equal((await evalPage("window.__probeCtl.snapshot")).editorFontSize, 24);
    await evalPage("window.__mock.releaseHeld(0, { ok: true })");
    assert.equal(await evalPage("window.__saveOrder"), "resolved");
    await flushFrames(4);
    const final = await evalPage("window.__probeCtl.snapshot");
    assert.equal(final.proseFont, "sans", "冻结旧 PATCH 响应不得把外部最新字段回退为 serif：" + JSON.stringify(final));
    assert.equal(final.editorFontSize, 24, "本次提交字段应确认");
    const patches = (await requestsSnapshot()).filter((r) => r.method === "PATCH" && r.path.startsWith("/api/settings"));
    assert.deepEqual(patches.map((r) => r.body), [{ editorFontSize: 24 }]);
    const getCount = await requestCount("GET", "/api/settings");
    assert.equal(getCount, 2, "保存重叠外部刷新后队列排空须受控重取一次（外部 1 + 受控 1）：" + getCount);
    return { final, getCount };
  });

  await runScenario("19c P2-09 冻结旧 PATCH 晚到时保留外部最新字段与本地后续草稿，第二笔串行落盘", async () => {
    await resetMock({ proseFont: "serif", editorFontSize: 18, dailyWordGoal: 3000 });
    await mountUi("hook");
    await waitPage("window.__probeCtl && typeof window.__probeCtl.update === 'function'", "hook 探针就绪", 5000);
    await evalPage("window.__probeCtl.update({ editorFontSize: 24 }); true");
    await evalPage('window.__mock.holdNext("PATCH", "/api/settings", { applyOnArrival: true })');
    await evalPage('(() => { window.__saveOrderDraft = window.__probeCtl.saveNow().then(() => "resolved", (error) => "rejected:" + error.message); return true; })()');
    await waitPage("window.__mock.heldCount() === 1", "PATCH 写入并冻结响应", 4000);
    await evalPage("window.__probeCtl.update({ dailyWordGoal: 4444 }); true");
    await evalPage('window.__mock.server.settings.proseFont = "sans"; window.__mock.dispatchSettingsChanged(); true');
    await waitPage("window.__probeCtl.snapshot && window.__probeCtl.snapshot.proseFont === 'sans'", "GET 刷新显示外部 sans", 5000);
    const beforeRelease = await evalPage("window.__probeCtl.snapshot");
    assert.equal(beforeRelease.editorFontSize, 24);
    assert.equal(beforeRelease.dailyWordGoal, 4444, "GET 刷新期间本地后续草稿必须保留");
    await evalPage('window.__mock.holdNext("PATCH", "/api/settings")');
    await evalPage("window.__mock.releaseHeld(0, { ok: true })");
    await waitPage("window.__mock.heldCount() === 1", "第二笔 PATCH 挂起", 4000);
    await flushFrames(3);
    const mid = await evalPage("window.__probeCtl.snapshot");
    assert.equal(mid.proseFont, "sans", "第一笔旧响应确认时不得回退外部 sans，即使第二笔尚未成功：" + JSON.stringify(mid));
    assert.equal(mid.dailyWordGoal, 4444, "本地后续草稿不得被旧响应覆盖");
    assert.equal(await requestCount("GET", "/api/settings"), 1, "队列尚未排空不得提前受控重取");
    await evalPage("window.__mock.releaseHeld(0, { ok: true })");
    await waitPage("window.__mock.settingsSnapshot().dailyWordGoal === 4444", "后续草稿落盘", 5000);
    assert.equal(await evalPage("window.__saveOrderDraft"), "resolved");
    await waitPage("window.__mock.requestsSnapshot().filter((r) => r.method === 'GET' && r.path.startsWith('/api/settings')).length === 2", "排空后受控重取一次", 4000);
    const final = await evalPage("window.__probeCtl.snapshot");
    assert.equal(final.proseFont, "sans");
    assert.equal(final.dailyWordGoal, 4444);
    const patches = (await requestsSnapshot()).filter((r) => r.method === "PATCH" && r.path.startsWith("/api/settings"));
    assert.deepEqual(patches.map((r) => r.body), [{ editorFontSize: 24 }, { dailyWordGoal: 4444 }]);
    return { final };
  });

  await runScenario("19b P2-09 与保存重叠的旧 GET 被作废后受控重取最新字段，旧 GET 晚到不得倒灌", async () => {
    await resetMock({ proseFont: "serif", editorFontSize: 18 });
    await mountUi("hook");
    await waitPage("window.__probeCtl && typeof window.__probeCtl.update === 'function'", "hook 探针就绪", 5000);
    await evalPage("window.__probeCtl.update({ editorFontSize: 24 }); true");
    await evalPage('window.__mock.holdNext("PATCH", "/api/settings", { applyOnArrival: true })');
    await evalPage('(() => { window.__saveOverlap = window.__probeCtl.saveNow().then(() => "resolved", (error) => "rejected:" + error.message); return true; })()');
    await waitPage("window.__mock.heldCount() === 1", "PATCH 挂起", 4000);
    await evalPage('window.__mock.holdNext("GET", "/api/settings", { freeze: true })');
    await evalPage("window.__mock.dispatchSettingsChanged(); true");
    await waitPage("window.__mock.heldCount() === 2", "旧 GET 已挂起且冻结 serif 快照", 4000);
    await evalPage('window.__mock.server.settings.proseFont = "sans"; true');
    await evalPage("window.__mock.releaseHeld(0, { ok: true })");
    await waitPage("window.__probeCtl.snapshot && window.__probeCtl.snapshot.proseFont === 'sans'", "保存完成后受控重取到 sans", 5000);
    const held = await evalPage("window.__mock.heldSummaries()");
    assert.equal(held.length, 1, "旧 GET 仍挂起等待晚到");
    await evalPage("window.__mock.releaseHeld(0, { ok: true })");
    await flushFrames(4);
    const final = await evalPage("window.__probeCtl.snapshot");
    assert.equal(final.proseFont, "sans", "晚到旧 GET（serif 快照）不得覆盖受控重取的 sans：" + JSON.stringify(final));
    assert.equal(final.editorFontSize, 24);
    assert.equal(await evalPage("window.__saveOverlap"), "resolved");
    return { final };
  });

  await runScenario("20 P2-10 金句草稿按提交时修订身份消费：原样清空、同文重输/单改标签保留、删后重输同文改标签不丢失", async () => {
    await resetMock({ goldenSnippets: [] });
    const id = await mountUi("snippets");
    await waitPage(`!![...document.querySelectorAll('#${id} input')].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SNIPPET_TEXT_PLACEHOLDER)})`, "金句输入加载", 5000);
    const addExpr = `[...document.querySelectorAll('#${id} button')].find((b) => (b.textContent || "").trim() === "添加")`;

    // 原样提交：成功后清空
    await setInputByPlaceholder(TAG_PLACEHOLDER, "原样标签");
    await setInputByPlaceholder(SNIPPET_TEXT_PLACEHOLDER, "原样提交");
    await clickQuery(addExpr, "原样提交添加");
    await waitPage("window.__mock.settingsSnapshot().goldenSnippets.length === 1", "原样提交落盘", 4000);
    await waitPage(`([...document.querySelectorAll("input")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SNIPPET_TEXT_PLACEHOLDER)}) || {}).value === ""`, "原样提交清空文本", 4000);
    assert.equal(await inputValueByPlaceholder(TAG_PLACEHOLDER), "", "原样提交清空标签");

    // 同文重输：文本保留、未改标签清空
    await setInputByPlaceholder(TAG_PLACEHOLDER, "重输标签");
    await setInputByPlaceholder(SNIPPET_TEXT_PLACEHOLDER, "同文重输");
    await evalPage('window.__mock.holdNext("POST", "/api/settings")');
    await clickQuery(addExpr, "同文重输提交");
    await waitPage("window.__mock.heldCount() === 1", "同文重输写入挂起", 4000);
    await setInputByPlaceholder(SNIPPET_TEXT_PLACEHOLDER, "");
    await setInputByPlaceholder(SNIPPET_TEXT_PLACEHOLDER, "同文重输");
    await evalPage("window.__mock.releaseHeld(0, { ok: true })");
    await waitPage("window.__mock.settingsSnapshot().goldenSnippets.length === 2", "同文重输落盘", 4000);
    await waitPage(`([...document.querySelectorAll("input")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SNIPPET_TEXT_PLACEHOLDER)}) || {}).value === "同文重输"`, "同文重输草稿不得被清除", 4000);
    assert.equal(await inputValueByPlaceholder(TAG_PLACEHOLDER), "", "未改动的标签可在成功后清空");

    // 单改标签：标签保留、未改文本清空
    await setInputByPlaceholder(TAG_PLACEHOLDER, "标签一");
    await setInputByPlaceholder(SNIPPET_TEXT_PLACEHOLDER, "单改标签");
    await evalPage('window.__mock.holdNext("POST", "/api/settings")');
    await clickQuery(addExpr, "单改标签提交");
    await waitPage("window.__mock.heldCount() === 1", "单改标签写入挂起", 4000);
    await setInputByPlaceholder(TAG_PLACEHOLDER, "标签二");
    await evalPage("window.__mock.releaseHeld(0, { ok: true })");
    await waitPage("window.__mock.settingsSnapshot().goldenSnippets.some((item) => item.text === '单改标签')", "单改标签落盘", 4000);
    await waitPage(`([...document.querySelectorAll("input")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SNIPPET_TEXT_PLACEHOLDER)}) || {}).value === ""`, "未改文本成功后清空", 4000);
    assert.equal(await inputValueByPlaceholder(TAG_PLACEHOLDER), "标签二", "提交后改动的标签不得被清空");

    // 删除并重输完全相同文字 + 改标签：两者都保留，再提交生成第二条
    await setInputByPlaceholder(TAG_PLACEHOLDER, "旧标签");
    await setInputByPlaceholder(SNIPPET_TEXT_PLACEHOLDER, "删后重输同文");
    await evalPage('window.__mock.holdNext("POST", "/api/settings")');
    await clickQuery(addExpr, "删后重输提交");
    await waitPage("window.__mock.heldCount() === 1", "删后重输写入挂起", 4000);
    await setInputByPlaceholder(SNIPPET_TEXT_PLACEHOLDER, "");
    await setInputByPlaceholder(SNIPPET_TEXT_PLACEHOLDER, "删后重输同文");
    await setInputByPlaceholder(TAG_PLACEHOLDER, "新标签");
    await evalPage("window.__mock.releaseHeld(0, { ok: true })");
    await waitPage("window.__mock.settingsSnapshot().goldenSnippets.some((item) => item.text === '删后重输同文' && item.tag === '旧标签')", "旧提交落盘", 4000);
    await flushFrames(3);
    assert.equal(await inputValueByPlaceholder(SNIPPET_TEXT_PLACEHOLDER), "删后重输同文", "删后重输完全相同文字不得被当作同意图清空");
    assert.equal(await inputValueByPlaceholder(TAG_PLACEHOLDER), "新标签", "新标签草稿不得被清空");
    await clickQuery(addExpr, "再次添加新标签同文");
    await waitPage("window.__mock.settingsSnapshot().goldenSnippets.filter((item) => item.text === '删后重输同文').length === 2", "新标签同文作为新条目落盘", 5000);
    const sameText = (await evalPage("window.__mock.settingsSnapshot()")).goldenSnippets.filter((item) => item.text === "删后重输同文").map((item) => item.tag).sort();
    assert.deepEqual(sameText, ["新标签", "旧标签"], "同文不同标签的两条金句都必须保留");
    return { tags: sameText };
  });

  await runScenario("18f P2-14 边界截断幂等：3999 汉字+空格/换行/Emoji+尾文统一规范化，不误报人工改写且显式提示", async () => {
    const cases = [
      { id: "space", label: "空格", raw: "汉".repeat(3999) + " " + "尾文" },
      { id: "newline", label: "换行", raw: "汉".repeat(3999) + "\n" + "尾文" },
      { id: "emoji", label: "Emoji", raw: "汉".repeat(3999) + "😀" + "尾文" },
    ];
    const expected = "汉".repeat(3999);
    const results = [];
    for (const item of cases) {
      await evalPage("window.__ui.unmountAll()");
      const note = { id: "sp-note-b-" + item.id, novelId: "nov-1", chapterId: "ch-1", content: item.raw, source: "manual", status: "inbox", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };
      await resetMock({ goldenSnippets: [] }, [note]);
      await mountUi("spark");
      await waitPage('!!document.querySelector(\'button[aria-label="存入金句库"]\')', "长正文闪念加载 " + item.label, 8000);
      const convertClicked = await evalPage(`(() => { const b = document.querySelector('button[aria-label="存入金句库"]'); if (!b || b.disabled) return false; b.click(); return true; })()`);
      assert.equal(convertClicked, true, item.label + " 存入金句库按钮必须可用");
      await waitPage("window.__mock.sparkSnapshot()[0].status === 'converted'", "边界长正文转换完成 " + item.label, 5000);
      await waitPage(`[...document.querySelectorAll('[role="status"]')].some((n) => (n.textContent || "").includes("已存入金句库"))`, "转换成功提示 " + item.label, 4000);
      const snippets = (await evalPage("window.__mock.settingsSnapshot()")).goldenSnippets;
      assert.equal(snippets.length, 1, item.label + " 应仅入库一条：" + JSON.stringify(snippets.map((s) => ({ id: s.id, len: s.text.length }))));
      assert.equal(snippets[0].text, expected, item.label + " 规范化结果必须统一为 3999 汉字且尾空白归一：len=" + snippets[0].text.length);
      assert.equal(snippets[0].text.length, 3999, item.label + " 截断后尾空白/半代理必须归一");
      assert.equal(/[\uD800-\uDFFF]/.test(snippets[0].text), false, item.label + " 不得产生孤立代理项");
      const posts = (await requestsSnapshot()).filter((r) => r.method === "POST" && r.path === "/api/settings");
      assert.equal(posts.length, 1, item.label + " 不应因误报人工改写重试");
      assert.equal(posts[0].body.goldenSnippetsOp.snippet.text, expected, item.label + " POST 正文必须使用统一规范化结果");
      const toast = await toastText();
      assert.ok(toast.includes("已存入金句库") && toast.includes("4000"), item.label + " 截断必须显式告知：" + toast);
      const spark = (await evalPage("window.__mock.sparkSnapshot()"))[0];
      assert.equal(spark.content, item.raw, item.label + " 原闪念正文必须完整保留");
      results.push({ label: item.label, storedLength: snippets[0].text.length });
    }
    return { cases: results };
  });

  await runScenario("21 P1-30 保存 A 挂起时切换编辑 B 并输入，释放 A 不得清空 B 或退出编辑", async () => {
    const noteA = { id: "sp-a", novelId: "nov-1", chapterId: "ch-1", content: "原正文A", source: "manual", status: "inbox", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };
    const noteB = { id: "sp-b", novelId: "nov-1", chapterId: "ch-1", content: "原正文B", source: "manual", status: "inbox", createdAt: "2026-01-01T00:00:01.000Z", updatedAt: "2026-01-01T00:00:01.000Z" };
    await resetMock({ sparkItems: [] }, [noteA, noteB]);
    await mountUi("spark");
    await waitPage('document.querySelectorAll(\'button[aria-label="编辑闪念"]\').length === 2', "两条闪念加载", 5000);
    await clickQuery('document.querySelectorAll(\'button[aria-label="编辑闪念"]\')[0]', "编辑 A");
    await waitPage(`([...document.querySelectorAll("textarea")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SPARK_TEXT_PLACEHOLDER)}) || {}).value === "原正文A"`, "A 正文载入", 4000);
    await setInputByPlaceholder(SPARK_TEXT_PLACEHOLDER, "保存A正文");
    await evalPage('window.__mock.holdNext("PATCH", "/api/spark/sp-a")');
    await clickQuery(`[...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "保存修改")`, "保存 A");
    await waitPage("window.__mock.heldCount() === 1", "A 保存挂起", 4000);
    const firstPatch = (await requestsSnapshot()).filter((r) => r.method === "PATCH" && r.path === "/api/spark/sp-a");
    assert.equal(firstPatch.length, 1);
    assert.deepEqual(firstPatch[0].body, { content: "保存A正文" });
    // 在途切换编辑 B 并输入新正文
    await clickQuery('document.querySelectorAll(\'button[aria-label="编辑闪念"]\')[1]', "切换编辑 B");
    await waitPage(`([...document.querySelectorAll("textarea")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SPARK_TEXT_PLACEHOLDER)}) || {}).value === "原正文B"`, "B 正文载入", 4000);
    await setInputByPlaceholder(SPARK_TEXT_PLACEHOLDER, "B新正文");
    await flushFrames(2);
    assert.equal(await evalPage('!![...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "取消编辑")'), true, "B 应仍处于编辑态");
    await evalPage("window.__mock.releaseHeld(0, { ok: true })");
    await waitPage('window.__mock.sparkSnapshot().find((n) => n.id === "sp-a").content === "保存A正文"', "A 保存落盘", 5000);
    await flushFrames(4);
    assert.equal(await inputValueByPlaceholder(SPARK_TEXT_PLACEHOLDER), "B新正文", "释放 A 后不得清空 B 的新正文");
    assert.equal(await evalPage('!![...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "保存修改") && !![...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "取消编辑")'), true, "释放 A 后必须继续编辑 B");
    await clickQuery(`[...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "保存修改")`, "保存 B");
    await waitPage('window.__mock.sparkSnapshot().find((n) => n.id === "sp-b").content === "B新正文"', "B 保存落盘", 5000);
    await waitPage(`([...document.querySelectorAll("textarea")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SPARK_TEXT_PLACEHOLDER)}) || {}).value === ""`, "B 原样保存成功后清空", 5000);
    await waitPage('!![...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "保存闪念")', "B 保存后退出编辑态", 4000);
    const patches = (await requestsSnapshot()).filter((r) => r.method === "PATCH" && r.path.startsWith("/api/spark/"));
    assert.deepEqual(patches.map((r) => ({ path: r.path, body: r.body })), [
      { path: "/api/spark/sp-a", body: { content: "保存A正文" } },
      { path: "/api/spark/sp-b", body: { content: "B新正文" } },
    ]);
    return { patches: patches.length, finalA: "保存A正文", finalB: "B新正文" };
  });

  await runScenario("22 P1-30 新增保存挂起时继续输入与删除重输相同内容：均按修订保留，未改动对照清空", async () => {
    await resetMock({ sparkItems: [] }, []);
    await mountUi("spark");
    await waitPage(`!![...document.querySelectorAll("textarea")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SPARK_TEXT_PLACEHOLDER)})`, "闪念输入加载", 5000);
    await setInputByPlaceholder(SPARK_TEXT_PLACEHOLDER, "新增正文A");
    await evalPage('window.__mock.holdNext("POST", "/api/spark")');
    await clickQuery(`[...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "保存闪念")`, "保存新增 A");
    await waitPage("window.__mock.heldCount() === 1", "新增 A 保存挂起", 4000);
    const firstPost = (await requestsSnapshot()).find((r) => r.method === "POST" && r.path === "/api/spark");
    assert.deepEqual(firstPost.body, { content: "新增正文A", novelId: "nov-1", chapterId: "ch-1", source: "manual" });
    await setInputByPlaceholder(SPARK_TEXT_PLACEHOLDER, "新增后续输入");
    await evalPage("window.__mock.releaseHeld(0, { ok: true })");
    await waitPage("window.__mock.sparkSnapshot().length === 1 && window.__mock.sparkSnapshot()[0].content === '新增正文A'", "新增 A 落盘", 5000);
    await flushFrames(4);
    assert.equal(await inputValueByPlaceholder(SPARK_TEXT_PLACEHOLDER), "新增后续输入", "新增保存成功不得清空期间继续输入");
    assert.equal(await evalPage('!![...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "保存闪念")'), true, "新增成功后仍应为新增态");

    await setInputByPlaceholder(SPARK_TEXT_PLACEHOLDER, "重复正文");
    await evalPage('window.__mock.holdNext("POST", "/api/spark")');
    await clickQuery(`[...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "保存闪念")`, "保存重复正文");
    await waitPage("window.__mock.heldCount() === 1", "重复正文保存挂起", 4000);
    await setInputByPlaceholder(SPARK_TEXT_PLACEHOLDER, "");
    await setInputByPlaceholder(SPARK_TEXT_PLACEHOLDER, "重复正文");
    await evalPage("window.__mock.releaseHeld(0, { ok: true })");
    await waitPage("window.__mock.sparkSnapshot().length === 2 && window.__mock.sparkSnapshot()[0].content === '重复正文'", "重复正文首次落盘", 5000);
    await flushFrames(4);
    assert.equal(await inputValueByPlaceholder(SPARK_TEXT_PLACEHOLDER), "重复正文", "删除再重输完全相同内容必须按修订保留");
    assert.equal(await evalPage('!![...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "保存闪念")'), true, "重输同文后仍应为新增态");
    await clickQuery(`[...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "保存闪念")`, "再次保存重复正文");
    await waitPage("window.__mock.sparkSnapshot().length === 3 && window.__mock.sparkSnapshot()[0].content === '重复正文'", "重复正文第二次落盘", 5000);
    await waitPage(`([...document.querySelectorAll("textarea")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SPARK_TEXT_PLACEHOLDER)}) || {}).value === ""`, "未改动提交成功后清空", 5000);
    const posts = (await requestsSnapshot()).filter((r) => r.method === "POST" && r.path === "/api/spark");
    assert.deepEqual(posts.map((r) => r.body.content), ["新增正文A", "重复正文", "重复正文"]);
    assert.equal(posts.every((r) => r.body.novelId === "nov-1" && r.body.chapterId === "ch-1" && r.body.source === "manual"), true);
    return { posts: posts.length };
  });

  await runScenario("23 P1-30 保存挂起时取消再重编同文：旧响应不得消费新编辑会话，再次保存对象仍正确", async () => {
    const note = { id: "sp-c", novelId: "nov-1", chapterId: "ch-1", content: "同文草稿", source: "manual", status: "inbox", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };
    await resetMock({ sparkItems: [] }, [note]);
    await mountUi("spark");
    await waitPage('!!document.querySelector(\'button[aria-label="编辑闪念"]\')', "闪念加载", 5000);
    await clickQuery('document.querySelector(\'button[aria-label="编辑闪念"]\')', "编辑 C");
    await waitPage(`([...document.querySelectorAll("textarea")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SPARK_TEXT_PLACEHOLDER)}) || {}).value === "同文草稿"`, "C 正文载入", 4000);
    await evalPage('window.__mock.holdNext("PATCH", "/api/spark/sp-c")');
    await clickQuery(`[...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "保存修改")`, "保存 C");
    await waitPage("window.__mock.heldCount() === 1", "C 保存挂起", 4000);
    await clickQuery(`[...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "取消编辑")`, "取消编辑 C");
    await waitPage(`([...document.querySelectorAll("textarea")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SPARK_TEXT_PLACEHOLDER)}) || {}).value === ""`, "取消后清空", 4000);
    await clickQuery('document.querySelector(\'button[aria-label="编辑闪念"]\')', "重新编辑 C");
    await waitPage(`([...document.querySelectorAll("textarea")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SPARK_TEXT_PLACEHOLDER)}) || {}).value === "同文草稿"`, "重编 C 同文", 4000);
    await evalPage("window.__mock.releaseHeld(0, { ok: true })");
    await waitPage('window.__mock.sparkSnapshot()[0].content === "同文草稿"', "旧提交落盘", 5000);
    await flushFrames(4);
    assert.equal(await inputValueByPlaceholder(SPARK_TEXT_PLACEHOLDER), "同文草稿", "取消再重编同文后，旧提交成功不得清空新编辑会话");
    assert.equal(await evalPage('!![...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "保存修改") && !![...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "取消编辑")'), true, "重编后必须仍处于编辑态");
    await clickQuery(`[...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "保存修改")`, "再次保存 C");
    await waitPage("window.__mock.requestsSnapshot().filter((r) => r.method === 'PATCH' && r.path === '/api/spark/sp-c').length === 2", "再次保存 C 请求", 5000);
    await waitPage(`([...document.querySelectorAll("textarea")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SPARK_TEXT_PLACEHOLDER)}) || {}).value === ""`, "未改动再次保存成功后清空", 5000);
    const patches = (await requestsSnapshot()).filter((r) => r.method === "PATCH" && r.path === "/api/spark/sp-c");
    assert.deepEqual(patches.map((r) => r.body), [{ content: "同文草稿" }, { content: "同文草稿" }]);
    return { patches: patches.length };
  });

  await runScenario("24 P1-30 受控语音转写在保存挂起期间更新正文：保留新转写，后续来源仍为 voice", async () => {
    await resetMock({ sparkItems: [] }, []);
    await mountUi("spark");
    await waitPage(`!![...document.querySelectorAll("textarea")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SPARK_TEXT_PLACEHOLDER)})`, "闪念输入加载", 5000);
    const speechClicked = await evalPage(`(() => { const b = [...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "口述灵感"); if (!b || b.disabled) return false; b.click(); return true; })()`);
    assert.equal(speechClicked, true, "口述灵感按钮必须可用");
    await waitPage("window.__speech.count() >= 1 && window.__speech.last().started === true", "模拟语音启动", 4000);
    await evalPage('window.__speech.emit("语音初稿"); true');
    await waitPage(`([...document.querySelectorAll("textarea")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SPARK_TEXT_PLACEHOLDER)}) || {}).value === "语音初稿"`, "语音转写写入", 4000);
    await evalPage('window.__mock.holdNext("POST", "/api/spark")');
    await clickQuery(`[...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "保存闪念")`, "保存语音初稿");
    await waitPage("window.__mock.heldCount() === 1", "语音初稿保存挂起", 4000);
    const firstPost = (await requestsSnapshot()).find((r) => r.method === "POST" && r.path === "/api/spark");
    assert.deepEqual(firstPost.body, { content: "语音初稿", novelId: "nov-1", chapterId: "ch-1", source: "voice" });
    await evalPage('window.__speech.emit("新的转写内容"); true');
    await waitPage(`([...document.querySelectorAll("textarea")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SPARK_TEXT_PLACEHOLDER)}) || {}).value === "新的转写内容"`, "在途新转写写入", 4000);
    await evalPage("window.__mock.releaseHeld(0, { ok: true })");
    await waitPage("window.__mock.sparkSnapshot().length === 1 && window.__mock.sparkSnapshot()[0].content === '语音初稿'", "语音初稿落盘", 5000);
    await flushFrames(4);
    assert.equal(await inputValueByPlaceholder(SPARK_TEXT_PLACEHOLDER), "新的转写内容", "语音保存成功不得清空期间新转写");
    await clickQuery(`[...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "保存闪念")`, "保存新转写");
    await waitPage("window.__mock.sparkSnapshot().length === 2 && window.__mock.sparkSnapshot()[0].content === '新的转写内容'", "新转写落盘", 5000);
    await waitPage(`([...document.querySelectorAll("textarea")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SPARK_TEXT_PLACEHOLDER)}) || {}).value === ""`, "新转写未改动提交后清空", 5000);
    const posts = (await requestsSnapshot()).filter((r) => r.method === "POST" && r.path === "/api/spark");
    assert.deepEqual(posts.map((r) => ({ content: r.body.content, source: r.body.source })), [
      { content: "语音初稿", source: "voice" },
      { content: "新的转写内容", source: "voice" },
    ]);
    return { posts: posts.length };
  });

  await runScenario("25 P1-30 修改保存失败保留原稿与编辑对象，重试成功且未改动对照才清空", async () => {
    const note = { id: "sp-d", novelId: "nov-1", chapterId: "ch-1", content: "原D", source: "manual", status: "inbox", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };
    await resetMock({ sparkItems: [] }, [note]);
    await mountUi("spark");
    await waitPage('!!document.querySelector(\'button[aria-label="编辑闪念"]\')', "闪念加载", 5000);
    await clickQuery('document.querySelector(\'button[aria-label="编辑闪念"]\')', "编辑 D");
    await waitPage(`([...document.querySelectorAll("textarea")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SPARK_TEXT_PLACEHOLDER)}) || {}).value === "原D"`, "D 正文载入", 4000);
    await setInputByPlaceholder(SPARK_TEXT_PLACEHOLDER, "失败保留正文");
    await evalPage('window.__mock.failNext("PATCH", "/api/spark/sp-d", 500, "模拟保存闪念失败")');
    await clickQuery(`[...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "保存修改")`, "保存 D 失败");
    await waitPage(`[...document.querySelectorAll('[role="status"]')].some((n) => (n.textContent || "").includes("保存失败"))`, "保存失败提示", 5000);
    await flushFrames(3);
    assert.equal(await inputValueByPlaceholder(SPARK_TEXT_PLACEHOLDER), "失败保留正文", "失败后必须保留原稿");
    assert.equal(await evalPage('!![...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "保存修改") && !![...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "取消编辑")'), true, "失败后必须保持编辑对象 D");
    assert.equal((await evalPage("window.__mock.sparkSnapshot()"))[0].content, "原D", "失败不得写入服务端");
    await clickQuery(`[...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "保存修改")`, "重试保存 D");
    await waitPage('window.__mock.sparkSnapshot()[0].content === "失败保留正文"', "重试保存成功", 5000);
    await waitPage(`([...document.querySelectorAll("textarea")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SPARK_TEXT_PLACEHOLDER)}) || {}).value === ""`, "重试未改动成功后清空", 5000);
    await waitPage('!![...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "保存闪念")', "重试成功后退出编辑态", 4000);
    const patches = (await requestsSnapshot()).filter((r) => r.method === "PATCH" && r.path === "/api/spark/sp-d");
    assert.deepEqual(patches.map((r) => r.body), [{ content: "失败保留正文" }, { content: "失败保留正文" }]);
    return { patches: patches.length };
  });

  await runScenario("26 P2-15 同字段外部更新在 PATCH 响应挂起时完成 GET：排空后受控重取最终 26，请求有界", async () => {
    await resetMock({ editorFontSize: 18, proseFont: "serif" });
    await mountUi("hook");
    await waitPage("window.__probeCtl && typeof window.__probeCtl.update === 'function'", "hook 探针就绪", 5000);
    await evalPage("window.__probeCtl.update({ editorFontSize: 24 }); true");
    await evalPage('window.__mock.holdNext("PATCH", "/api/settings", { applyOnArrival: true })');
    await evalPage('(() => { window.__saveSameField = window.__probeCtl.saveNow().then(() => "resolved", (error) => "rejected:" + error.message); return true; })()');
    await waitPage("window.__mock.heldCount() === 1", "PATCH 写入并冻结响应", 4000);
    assert.equal((await evalPage("window.__mock.settingsSnapshot()")).editorFontSize, 24);
    await evalPage('window.__mock.server.settings.editorFontSize = 26; window.__mock.dispatchSettingsChanged(); true');
    await waitPage("window.__mock.requestsSnapshot().filter((r) => r.method === 'GET' && r.path.startsWith('/api/settings')).length === 1", "外部刷新 GET 已发出", 4000);
    await waitPage("window.__mock.completedCount() >= 1", "外部刷新 GET 已完成", 4000);
    await flushFrames(3);
    await evalPage("window.__mock.releaseHeld(0, { ok: true })");
    assert.equal(await evalPage("window.__saveSameField"), "resolved");
    await waitPage("window.__probeCtl.snapshot && window.__probeCtl.snapshot.editorFontSize === 26", "队列排空受控重取后 UI 为 26", 5000);
    await flushFrames(4);
    const final = await evalPage("window.__probeCtl.snapshot");
    assert.equal(final.editorFontSize, 26, "旧 PATCH 响应不得把同字段外部 26 回退成 24：" + JSON.stringify(final));
    assert.equal((await evalPage("window.__mock.settingsSnapshot()")).editorFontSize, 26);
    const patches = (await requestsSnapshot()).filter((r) => r.method === "PATCH" && r.path.startsWith("/api/settings"));
    const gets = (await requestsSnapshot()).filter((r) => r.method === "GET" && r.path.startsWith("/api/settings"));
    assert.equal(patches.length, 1, "仅一笔 PATCH");
    assert.equal(gets.length, 2, "外部 GET 已完成也必须受控重取一次（外部 1 + 受控 1）：" + gets.length);
    return { final: final.editorFontSize, gets: gets.length };
  });

  await runScenario("27 P2-15 受控重取失败保留已完成的同字段外部最新值，不循环重试", async () => {
    await resetMock({ editorFontSize: 18, proseFont: "serif" });
    await mountUi("hook");
    await waitPage("window.__probeCtl && typeof window.__probeCtl.update === 'function'", "hook 探针就绪", 5000);
    await evalPage("window.__probeCtl.update({ editorFontSize: 24 }); true");
    await evalPage('window.__mock.holdNext("PATCH", "/api/settings", { applyOnArrival: true })');
    await evalPage('(() => { window.__saveRefetchFail = window.__probeCtl.saveNow().then(() => "resolved", (error) => "rejected:" + error.message); return true; })()');
    await waitPage("window.__mock.heldCount() === 1", "PATCH 写入并冻结响应", 4000);
    await evalPage('window.__mock.server.settings.editorFontSize = 26; window.__mock.dispatchSettingsChanged(); true');
    await waitPage("window.__mock.completedCount() >= 1 && window.__mock.requestsSnapshot().filter((r) => r.method === 'GET' && r.path.startsWith('/api/settings')).length === 1", "外部刷新 GET 已完成", 4000);
    await flushFrames(3);
    await evalPage('window.__mock.failNext("GET", "/api/settings", 500, "模拟受控重取失败")');
    await evalPage("window.__mock.releaseHeld(0, { ok: true })");
    assert.equal(await evalPage("window.__saveRefetchFail"), "resolved");
    await waitPage("window.__mock.requestsSnapshot().filter((r) => r.method === 'GET' && r.path.startsWith('/api/settings')).length === 2", "受控重取已尝试且仅一次", 5000);
    await waitPage("window.__mock.completedCount() >= 3", "受控重取失败响应完成", 5000);
    await flushFrames(5);
    const final = await evalPage("window.__probeCtl.snapshot");
    assert.equal(final.editorFontSize, 26, "重取失败不得回退已确认的外部同字段最新值：" + JSON.stringify(final));
    assert.equal((await evalPage("window.__mock.settingsSnapshot()")).editorFontSize, 26);
    const gets = (await requestsSnapshot()).filter((r) => r.method === "GET" && r.path.startsWith("/api/settings"));
    assert.equal(gets.length, 2, "失败后不得循环重试 GET：" + gets.length);
    return { final: final.editorFontSize, gets: gets.length };
  });

  await runScenario("28 P2-15 连续多批在途+重复通知：队列排空后仅一次受控重取，保留草稿与外部最新值", async () => {
    await resetMock({ editorFontSize: 18, dailyWordGoal: 3000, proseFont: "serif" });
    await mountUi("hook");
    await waitPage("window.__probeCtl && typeof window.__probeCtl.update === 'function'", "hook 探针就绪", 5000);
    await evalPage("window.__probeCtl.update({ editorFontSize: 24 }); true");
    await evalPage('window.__mock.holdNext("PATCH", "/api/settings", { applyOnArrival: true })');
    await evalPage('(() => { window.__saveMulti = window.__probeCtl.saveNow().then(() => "resolved", (error) => "rejected:" + error.message); return true; })()');
    await waitPage("window.__mock.heldCount() === 1", "第一笔 PATCH 冻结挂起", 4000);
    await evalPage("window.__probeCtl.update({ dailyWordGoal: 4444 }); true");
    await evalPage('window.__mock.holdNext("PATCH", "/api/settings", { applyOnArrival: true })');
    await evalPage('window.__mock.server.settings.proseFont = "sans"; window.__mock.dispatchSettingsChanged(); window.__mock.dispatchSettingsChanged(); true');
    await waitPage("window.__mock.requestsSnapshot().filter((r) => r.method === 'GET' && r.path.startsWith('/api/settings')).length === 2", "重复通知两次 GET", 4000);
    await waitPage("window.__mock.completedCount() >= 2", "外部 GET 全部完成", 4000);
    await flushFrames(3);
    await evalPage("window.__mock.releaseHeld(0, { ok: true })");
    await waitPage("window.__mock.heldCount() === 1", "第二笔 PATCH 挂起", 4000);
    const secondPatch = (await requestsSnapshot()).filter((r) => r.method === "PATCH" && r.path.startsWith("/api/settings"));
    assert.deepEqual(secondPatch.map((r) => r.body), [{ editorFontSize: 24 }, { dailyWordGoal: 4444 }]);
    assert.equal(await requestCount("GET", "/api/settings"), 2, "队列未排空前不得提前受控重取");
    const pending = await evalPage('Promise.race([window.__saveMulti, new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve("pending"))))])');
    assert.equal(pending, "pending", "末批未完成前 saveNow 不得 resolve");
    await evalPage("window.__mock.releaseHeld(0, { ok: true })");
    assert.equal(await evalPage("window.__saveMulti"), "resolved");
    await waitPage("window.__mock.requestsSnapshot().filter((r) => r.method === 'GET' && r.path.startsWith('/api/settings')).length === 3", "排空后仅受控重取一次", 5000);
    await waitPage("window.__probeCtl.snapshot && window.__probeCtl.snapshot.proseFont === 'sans' && window.__probeCtl.snapshot.dailyWordGoal === 4444", "最终 UI 保留外部与草稿", 5000);
    await flushFrames(5);
    const final = await evalPage("window.__probeCtl.snapshot");
    assert.equal(final.editorFontSize, 24);
    assert.equal(final.dailyWordGoal, 4444);
    assert.equal(final.proseFont, "sans");
    const gets = (await requestsSnapshot()).filter((r) => r.method === "GET" && r.path.startsWith("/api/settings"));
    assert.equal(gets.length, 3, "两次外部通知 + 一次受控重取，有界请求：" + gets.length);
    return { gets: gets.length, final: { font: final.editorFontSize, goal: final.dailyWordGoal, prose: final.proseFont } };
  });

  await runScenario("29 P2-15 无重叠对照：普通保存不触发受控重取 GET", async () => {
    await resetMock({ editorFontSize: 18 });
    await mountUi("hook");
    await waitPage("window.__probeCtl && typeof window.__probeCtl.update === 'function'", "hook 探针就绪", 5000);
    await evalPage("window.__probeCtl.update({ editorFontSize: 24 }); true");
    assert.equal(await evalPage('window.__probeCtl.saveNow().then(() => "resolved", (error) => "rejected:" + error.message)'), "resolved");
    await waitPage("window.__mock.settingsSnapshot().editorFontSize === 24", "普通保存落盘", 4000);
    await flushFrames(5);
    assert.equal(await requestCount("GET", "/api/settings"), 0, "无外部刷新重叠不得额外 GET");
    assert.equal(await requestCount("PATCH", "/api/settings"), 1);
    assert.equal((await evalPage("window.__probeCtl.snapshot")).dirty, false);
    return { gets: 0 };
  });

  await runScenario("30 P2-16 pagehide 仅有缓冲：离开批次 keepalive=true，恢复后再编辑普通保存 keepalive=false", async () => {
    await resetMock({ editorFontSize: 18, dailyWordGoal: 3000, proseFont: "serif" });
    await mountUi("hook");
    await waitPage("window.__probeCtl && typeof window.__probeCtl.update === 'function'", "hook 探针就绪", 5000);
    await evalPage("window.__probeCtl.update({ editorFontSize: 24 }); true");
    await waitPage("window.__probeCtl.snapshot.dirty === true", "dirty 生效", 3000);
    await evalPage('window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })); true');
    await waitPage("window.__mock.requestsSnapshot().some((r) => r.method === 'PATCH' && r.path.startsWith('/api/settings'))", "pagehide 立即 flush 离开批次", 450);
    const first = (await requestsSnapshot()).filter((r) => r.method === "PATCH" && r.path.startsWith("/api/settings"))[0];
    assert.equal(first.keepalive, true, "pagehide 离开批次必须 keepalive=true");
    assert.deepEqual(first.body, { editorFontSize: 24 });
    await waitPage("window.__mock.settingsSnapshot().editorFontSize === 24", "离开批次落盘", 4000);
    await evalPage("window.__probeCtl.update({ dailyWordGoal: 4444 }); true");
    await waitPage("window.__mock.requestsSnapshot().filter((r) => r.method === 'PATCH' && r.path.startsWith('/api/settings')).length === 2", "恢复后再编辑普通保存", 2500);
    const patches = (await requestsSnapshot()).filter((r) => r.method === "PATCH" && r.path.startsWith("/api/settings"));
    assert.equal(patches[1].keepalive, false, "离开批次之后的普通保存必须复位 keepalive=false");
    assert.deepEqual(patches[1].body, { dailyWordGoal: 4444 });
    await waitPage("window.__mock.settingsSnapshot().dailyWordGoal === 4444", "普通保存落盘", 4000);
    return { keepalive: patches.map((r) => r.keepalive) };
  });

  await runScenario("30b P2-16 pagehide 时有首笔在途并追加：串行等待首笔，仅离开批次 keepalive，恢复后再编辑复位", async () => {
    await resetMock({ editorFontSize: 18, dailyWordGoal: 3000, proseFont: "serif" });
    await mountUi("hook");
    await waitPage("window.__probeCtl && typeof window.__probeCtl.update === 'function'", "hook 探针就绪", 5000);
    await evalPage("window.__probeCtl.update({ editorFontSize: 24 }); true");
    await evalPage('window.__mock.holdNext("PATCH", "/api/settings")');
    await evalPage('(() => { window.__saveLeaveAppend = window.__probeCtl.saveNow().then(() => "resolved", (error) => "rejected:" + error.message); return true; })()');
    await waitPage("window.__mock.heldCount() === 1", "首笔 PATCH 在途挂起", 4000);
    await evalPage("window.__probeCtl.update({ dailyWordGoal: 4444 }); true");
    await evalPage('window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })); true');
    await flushFrames(2);
    assert.equal(await evalPage("window.__mock.heldCount()"), 1, "pagehide 不得在首笔在途时并行发出追加批次");
    await evalPage('window.__mock.holdNext("PATCH", "/api/settings")');
    await evalPage("window.__mock.releaseHeld(0, { ok: true })");
    await waitPage("window.__mock.heldCount() === 1", "追加批次挂起", 4000);
    const summaries = await evalPage("window.__mock.heldSummaries()");
    assert.deepEqual(summaries[0].body, { dailyWordGoal: 4444 });
    assert.equal(summaries[0].keepalive, true, "在途追加的离开批次必须 keepalive=true");
    const pending = await evalPage('Promise.race([window.__saveLeaveAppend, new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve("pending"))))])');
    assert.equal(pending, "pending");
    await evalPage("window.__mock.releaseHeld(0, { ok: true })");
    assert.equal(await evalPage("window.__saveLeaveAppend"), "resolved");
    await evalPage("window.__probeCtl.update({ proseFont: 'sans' }); true");
    await waitPage("window.__mock.requestsSnapshot().filter((r) => r.method === 'PATCH' && r.path.startsWith('/api/settings')).length === 3", "恢复后再编辑普通保存", 2500);
    await waitPage("window.__mock.settingsSnapshot().proseFont === 'sans'", "普通保存落盘", 4000);
    const patches = (await requestsSnapshot()).filter((r) => r.method === "PATCH" && r.path.startsWith("/api/settings"));
    assert.deepEqual(patches.map((r) => r.keepalive), [false, true, false], "首笔在途 false、离开批次 true、后续普通保存复位 false");
    assert.deepEqual(patches.map((r) => r.body), [{ editorFontSize: 24 }, { dailyWordGoal: 4444 }, { proseFont: "sans" }]);
    return { keepalive: patches.map((r) => r.keepalive) };
  });

  await runScenario("30c P2-16 pagehide 离开批次失败后：保留草稿重试，重试普通保存 keepalive=false 且末笔完整落盘", async () => {
    await resetMock({ editorFontSize: 18, dailyWordGoal: 3000 });
    await mountUi("hook");
    await waitPage("window.__probeCtl && typeof window.__probeCtl.update === 'function'", "hook 探针就绪", 5000);
    await evalPage("window.__probeCtl.update({ editorFontSize: 23 }); true");
    await waitPage("window.__probeCtl.snapshot.dirty === true", "dirty 生效", 3000);
    await evalPage('window.__mock.failNext("PATCH", "/api/settings", 500, "模拟离开保存失败")');
    await evalPage('window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })); true');
    await waitPage("window.__mock.requestsSnapshot().filter((r) => r.method === 'PATCH' && r.path.startsWith('/api/settings')).length === 1", "离开批次已发", 450);
    const failedReq = (await requestsSnapshot()).find((r) => r.method === "PATCH" && r.path.startsWith("/api/settings"));
    assert.equal(failedReq.keepalive, true);
    await waitPage("window.__probeCtl.snapshot.error && window.__probeCtl.snapshot.error.includes('模拟离开保存失败')", "失败状态暴露", 4000);
    assert.equal((await evalPage("window.__probeCtl.snapshot")).editorFontSize, 23, "失败保留原稿");
    await evalPage("window.__probeCtl.update({ dailyWordGoal: 4444 }); true");
    const retryResult = await evalPage('window.__probeCtl.saveNow().then(() => "resolved", (error) => "rejected:" + error.message)');
    assert.equal(retryResult, "resolved", "重试必须成功：" + retryResult);
    await waitPage("window.__mock.settingsSnapshot().editorFontSize === 23 && window.__mock.settingsSnapshot().dailyWordGoal === 4444", "重试全部落盘", 4000);
    const patches = (await requestsSnapshot()).filter((r) => r.method === "PATCH" && r.path.startsWith("/api/settings"));
    assert.equal(patches.length, 2);
    assert.equal(patches[1].keepalive, false, "离开批次失败后的重试属于普通保存，keepalive 必须复位");
    assert.deepEqual(patches.map((r) => r.body), [{ editorFontSize: 23 }, { editorFontSize: 23, dailyWordGoal: 4444 }]);
    const snap = await evalPage("window.__probeCtl.snapshot");
    assert.equal(snap.dirty, false);
    assert.equal(snap.error, null);
    return { keepalive: patches.map((r) => r.keepalive) };
  });

  await runScenario("31 P1-31 口述串稿：编辑 A 开始口述，切换编辑 B 后 A 迟到转写/错误/结束不得覆盖 B，B 保存请求体正确", async () => {
    const noteA = { id: "sp-voice-a", novelId: "nov-1", chapterId: "ch-1", content: "原正文A", source: "manual", status: "inbox", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };
    const noteB = { id: "sp-voice-b", novelId: "nov-1", chapterId: "ch-1", content: "原正文B", source: "manual", status: "inbox", createdAt: "2026-01-01T00:00:01.000Z", updatedAt: "2026-01-01T00:00:01.000Z" };
    await resetMock({ sparkItems: [] }, [noteA, noteB]);
    await mountUi("spark");
    await waitPage('document.querySelectorAll(\'button[aria-label="编辑闪念"]\').length === 2', "两条闪念加载", 5000);
    await clickQuery('document.querySelectorAll(\'button[aria-label="编辑闪念"]\')[0]', "编辑 A");
    await waitPage(`([...document.querySelectorAll("textarea")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SPARK_TEXT_PLACEHOLDER)}) || {}).value === "原正文A"`, "A 正文载入", 4000);
    const startA = await evalPage(`(() => { const b = [...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "口述灵感"); if (!b || b.disabled) return false; b.click(); return true; })()`);
    assert.equal(startA, true, "A 口述按钮必须可用");
    await waitPage("window.__speech.count() === 1 && window.__speech.last().started === true", "A 口述识别实例启动", 4000);
    await evalPage('window.__speech.emitAt(0, "A口述初稿"); true');
    await waitPage(`([...document.querySelectorAll("textarea")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SPARK_TEXT_PLACEHOLDER)}) || {}).value === "原正文A A口述初稿"`, "A 当前转写正常写入", 4000);
    // 切换到编辑 B
    await clickQuery('document.querySelectorAll(\'button[aria-label="编辑闪念"]\')[1]', "切换编辑 B");
    await waitPage(`([...document.querySelectorAll("textarea")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SPARK_TEXT_PLACEHOLDER)}) || {}).value === "原正文B"`, "B 正文载入", 4000);
    // A 的迟到转写、错误、结束均不得影响 B
    await evalPage('window.__speech.emitAt(0, "A迟到转写"); true');
    await evalPage('window.__speech.failAt(0, "network"); true');
    await evalPage('window.__speech.endAt(0); true');
    await flushFrames(3);
    assert.equal(await inputValueByPlaceholder(SPARK_TEXT_PLACEHOLDER), "原正文B", "A 迟到转写不得覆盖正在编辑的 B");
    assert.equal(await evalPage('window.__speech.instance(0).stopped === true || window.__speech.instance(0).aborted === true'), true, "切换编辑对象后必须停止旧口述实例");
    assert.equal((await toastText()).includes("口述识别失败"), false, "A 迟到错误不得影响 B 界面");
    // 手动修改 B 正文后保存，请求体必须是 B 的内容
    await setInputByPlaceholder(SPARK_TEXT_PLACEHOLDER, "B保存正文");
    await clickQuery(`[...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "保存修改")`, "保存 B");
    await waitPage('window.__mock.sparkSnapshot().find((n) => n.id === "sp-voice-b").content === "B保存正文"', "B 正文落盘", 5000);
    const bPatches = (await requestsSnapshot()).filter((r) => r.method === "PATCH" && r.path === "/api/spark/sp-voice-b");
    assert.deepEqual(bPatches.map((r) => r.body), [{ content: "B保存正文" }], "B 的 PATCH 请求体不得携带 A 的正文");
    assert.equal((await requestsSnapshot()).filter((r) => r.method === "PATCH" && r.path === "/api/spark/sp-voice-a").length, 0, "不得误保存 A");
    assert.equal((await evalPage("window.__mock.sparkSnapshot()")).find((n) => n.id === "sp-voice-a").content, "原正文A", "A 原正文保持不变");
    return { patches: bPatches.map((r) => r.body) };
  });

  await runScenario("31b P1-31 编辑 B 新口述实例正常转写；旧实例错误/结束不得破坏新会话，手动输入后旧转写失效", async () => {
    const note = { id: "sp-voice-c", novelId: "nov-1", chapterId: "ch-1", content: "原正文C", source: "manual", status: "inbox", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };
    await resetMock({ sparkItems: [] }, [note]);
    await mountUi("spark");
    await waitPage('!!document.querySelector(\'button[aria-label="编辑闪念"]\')', "闪念加载", 5000);
    await clickQuery('document.querySelector(\'button[aria-label="编辑闪念"]\')', "编辑 C");
    await waitPage(`([...document.querySelectorAll("textarea")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SPARK_TEXT_PLACEHOLDER)}) || {}).value === "原正文C"`, "C 正文载入", 4000);
    await evalPage(`(() => { const b = [...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "口述灵感"); if (!b || b.disabled) return false; b.click(); return true; })()`);
    await waitPage("window.__speech.count() === 1 && window.__speech.last().started === true", "首个口述实例启动", 4000);
    await evalPage('window.__speech.emitAt(0, "首轮口述"); true');
    await waitPage(`([...document.querySelectorAll("textarea")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SPARK_TEXT_PLACEHOLDER)}) || {}).value === "原正文C 首轮口述"`, "首轮转写写入", 4000);
    // 重新开始新口述实例（旧实例 0 仍在）
    await clickQuery(`[...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "停止口述")`, "停止首轮口述");
    await clickQuery(`[...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "口述灵感")`, "开始第二轮口述");
    await waitPage("window.__speech.count() === 2 && window.__speech.last().started === true", "第二个口述实例启动", 4000);
    await evalPage('window.__speech.emitAt(1, "第二轮口述"); true');
    await waitPage(`([...document.querySelectorAll("textarea")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SPARK_TEXT_PLACEHOLDER)}) || {}).value === "原正文C 首轮口述 第二轮口述"`, "第二轮转写写入", 4000);
    // 旧实例错误和结束不得影响新实例
    await evalPage('window.__speech.failAt(0, "not-allowed"); true');
    await evalPage('window.__speech.endAt(0); true');
    await flushFrames(3);
    assert.equal((await toastText()).includes("口述权限未开启") || (await toastText()).includes("口述识别失败"), false, "旧实例错误不得展示到新会话");
    assert.equal(await evalPage('[...document.querySelectorAll("button")].some((b) => (b.textContent || "").trim() === "停止口述")'), true, "旧实例结束不得把新口述置为未监听");
    // 手动输入使当前口述失效
    await setInputByPlaceholder(SPARK_TEXT_PLACEHOLDER, "手动输入正文");
    await evalPage('window.__speech.emitAt(1, "手动后迟到口述"); true');
    await flushFrames(3);
    assert.equal(await inputValueByPlaceholder(SPARK_TEXT_PLACEHOLDER), "手动输入正文", "手动输入后旧转写不得覆盖手动正文");
    return { instances: await evalPage("window.__speech.count()") };
  });

  await runScenario("31c P1-31 取消编辑与关闭弹层使口述转写失效，迟到结果不得写回草稿", async () => {
    const note = { id: "sp-voice-d", novelId: "nov-1", chapterId: "ch-1", content: "取消前正文", source: "manual", status: "inbox", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };
    await resetMock({ sparkItems: [] }, [note]);
    await mountUi("spark");
    await waitPage('!!document.querySelector(\'button[aria-label="编辑闪念"]\')', "闪念加载", 5000);
    await clickQuery('document.querySelector(\'button[aria-label="编辑闪念"]\')', "编辑 D");
    await waitPage(`([...document.querySelectorAll("textarea")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SPARK_TEXT_PLACEHOLDER)}) || {}).value === "取消前正文"`, "D 正文载入", 4000);
    await evalPage(`(() => { const b = [...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "口述灵感"); if (!b || b.disabled) return false; b.click(); return true; })()`);
    await waitPage("window.__speech.count() === 1 && window.__speech.last().started === true", "口述实例启动", 4000);
    await clickQuery(`[...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "取消编辑")`, "取消编辑");
    await waitPage(`([...document.querySelectorAll("textarea")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SPARK_TEXT_PLACEHOLDER)}) || {}).value === ""`, "取消后清空", 4000);
    await evalPage('window.__speech.emitAt(0, "取消后迟到转写"); true');
    await evalPage('window.__speech.failAt(0, "network"); true');
    await flushFrames(3);
    assert.equal(await inputValueByPlaceholder(SPARK_TEXT_PLACEHOLDER), "", "取消编辑后旧转写不得写回草稿");
    assert.equal(await evalPage('[...document.querySelectorAll("button")].some((b) => (b.textContent || "").trim() === "保存闪念")'), true, "取消后保持新增态");
    // 打开编辑并开始口述，然后关闭弹层
    await clickQuery('document.querySelector(\'button[aria-label="编辑闪念"]\')', "再次编辑 D");
    await waitPage(`([...document.querySelectorAll("textarea")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SPARK_TEXT_PLACEHOLDER)}) || {}).value === "取消前正文"`, "D 再次载入", 4000);
    await evalPage(`(() => { const b = [...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "口述灵感"); if (!b || b.disabled) return false; b.click(); return true; })()`);
    await waitPage("window.__speech.count() === 2 && window.__speech.last().started === true", "第二次口述实例启动", 4000);
    await evalPage("window.__ui.setSparkOpen(false)");
    await flushFrames(3);
    await evalPage('window.__speech.emitAt(1, "关闭后迟到转写"); true');
    await flushFrames(3);
    await evalPage("window.__ui.setSparkOpen(true)");
    await waitPage(`!![...document.querySelectorAll("textarea")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SPARK_TEXT_PLACEHOLDER)})`, "重新打开弹层", 4000);
    assert.equal(await inputValueByPlaceholder(SPARK_TEXT_PLACEHOLDER), "取消前正文", "关闭弹层后旧转写不得写回草稿，原草稿保持不变");
    return { closed: true };
  });

  await runScenario("32 P2-17 首笔普通保存在途挂起→追加→pagehide→首笔失败→恢复普通重试 keepalive=false，失败保留草稿", async () => {
    await resetMock({ editorFontSize: 18, dailyWordGoal: 3000, proseFont: "serif" });
    await mountUi("hook");
    await waitPage("window.__probeCtl && typeof window.__probeCtl.update === 'function'", "hook 探针就绪", 5000);
    await evalPage("window.__probeCtl.update({ editorFontSize: 24 }); true");
    await evalPage('window.__mock.holdNext("PATCH", "/api/settings")');
    await evalPage('(() => { window.__saveFailThenRetry = window.__probeCtl.saveNow().then(() => "resolved", (error) => "rejected:" + error.message); return true; })()');
    await waitPage("window.__mock.heldCount() === 1", "首笔普通保存挂起", 4000);
    const firstSummary = (await evalPage("window.__mock.heldSummaries()"))[0];
    assert.deepEqual(firstSummary.body, { editorFontSize: 24 });
    assert.equal(firstSummary.keepalive, false, "首笔普通保存 keepalive=false");
    await evalPage("window.__probeCtl.update({ dailyWordGoal: 4444 }); true");
    await evalPage('window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })); true');
    await flushFrames(2);
    assert.equal(await evalPage("window.__mock.heldCount()"), 1, "pagehide 时首笔在途不得并行发第二笔");
    await evalPage('window.__mock.releaseHeld(0, { status: 500, message: "模拟首笔保存失败" })');
    const firstOutcome = await evalPage("window.__saveFailThenRetry");
    assert.ok(firstOutcome.startsWith("rejected:") && firstOutcome.includes("模拟首笔保存失败"), "首笔失败必须 reject：" + firstOutcome);
    await waitPage("window.__probeCtl.snapshot && window.__probeCtl.snapshot.error && window.__probeCtl.snapshot.error.includes('模拟首笔保存失败')", "失败状态保留", 4000);
    const afterFail = await evalPage("window.__probeCtl.snapshot");
    assert.equal(afterFail.editorFontSize, 24, "失败后保留字号草稿");
    assert.equal(afterFail.dailyWordGoal, 4444, "失败后保留追加草稿");
    assert.equal((await evalPage("window.__mock.settingsSnapshot()")).editorFontSize, 18, "失败不得写入服务端");
    await evalPage('window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })); true');
    // 恢复页面后的普通重试
    await evalPage('(() => { window.__saveRecovered = window.__probeCtl.saveNow().then(() => "resolved", (error) => "rejected:" + error.message); return true; })()');
    await waitPage("window.__mock.settingsSnapshot().editorFontSize === 24 && window.__mock.settingsSnapshot().dailyWordGoal === 4444", "恢复后普通重试落盘", 5000);
    assert.equal(await evalPage("window.__saveRecovered"), "resolved");
    const patches = (await requestsSnapshot()).filter((r) => r.method === "PATCH" && r.path.startsWith("/api/settings"));
    assert.equal(patches.length, 2, "首笔失败 + 恢复重试共两笔");
    assert.equal(patches[1].keepalive, false, "首笔失败后恢复页面的普通重试 keepalive 必须复位为 false：" + JSON.stringify(patches.map((r) => r.keepalive)));
    assert.deepEqual(patches.map((r) => r.body), [{ editorFontSize: 24 }, { editorFontSize: 24, dailyWordGoal: 4444 }], "重试必须携带失败批次与追加草稿合并正文");
    const finalSnap = await evalPage("window.__probeCtl.snapshot");
    assert.equal(finalSnap.dirty, false);
    assert.equal(finalSnap.error, null);
    // 再追加普通保存也保持 keepalive=false
    await evalPage("window.__probeCtl.update({ proseFont: 'sans' }); true");
    await waitPage("window.__mock.settingsSnapshot().proseFont === 'sans'", "后续普通保存落盘", 5000);
    const allPatches = (await requestsSnapshot()).filter((r) => r.method === "PATCH" && r.path.startsWith("/api/settings"));
    assert.equal(allPatches.length, 3);
    assert.equal(allPatches[2].keepalive, false, "后续普通保存不得继承离开标记");
    return { keepalive: allPatches.map((r) => r.keepalive) };
  });

  await runScenario("33a P1-33 无临时结果→停止（重复停止只调用一次）→最终转写正常写入", async () => {
    const note = { id: "sp-stop-a", novelId: "nov-1", chapterId: "ch-1", content: "原正文", source: "manual", status: "inbox", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };
    await resetMock({ sparkItems: [] }, [note]);
    await mountUi("spark");
    await waitPage('!!document.querySelector(\'button[aria-label="编辑闪念"]\')', "闪念加载", 5000);
    await clickQuery('document.querySelector(\'button[aria-label="编辑闪念"]\')', "编辑闪念");
    await waitPage(`([...document.querySelectorAll("textarea")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SPARK_TEXT_PLACEHOLDER)}) || {}).value === "原正文"`, "正文载入", 4000);
    await evalPage(`(() => { const b = [...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "口述灵感"); if (!b || b.disabled) return false; b.click(); return true; })()`);
    await waitPage("window.__speech.count() === 1 && window.__speech.last().started === true", "口述实例启动", 4000);
    // 同步连点两次停止：重复停止只允许调用一次 recognition.stop()
    const doubleStop = await evalPage(`(() => { const b = [...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "停止口述"); if (!b || b.disabled) return false; b.click(); b.click(); return true; })()`);
    assert.equal(doubleStop, true, "停止口述按钮必须可用");
    await waitPage("window.__speech.instance(0).stopped === true", "识别实例收到停止", 4000);
    const afterStop = await evalPage("window.__speech.instance(0)");
    assert.equal(afterStop.stopCalls, 1, "等待最终转写期间重复停止不得重复调用 stop：" + JSON.stringify(afterStop));
    assert.equal(afterStop.hasResult, true, "正常停止必须保留 onresult 等待最终转写");
    await evalPage('window.__speech.emitAt(0, "最终完整正文"); true');
    await waitPage(`([...document.querySelectorAll("textarea")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SPARK_TEXT_PLACEHOLDER)}) || {}).value === "原正文 最终完整正文"`, "停止后最终转写写入", 4000);
    await evalPage("window.__speech.endAt(0); true");
    await flushFrames(3);
    assert.equal(await inputValueByPlaceholder(SPARK_TEXT_PLACEHOLDER), "原正文 最终完整正文", "结束后最终转写仍保留");
    assert.equal(await evalPage('[...document.querySelectorAll("button")].some((b) => (b.textContent || "").trim() === "口述灵感")'), true, "结束后可重新口述");
    return { stopCalls: afterStop.stopCalls };
  });

  await runScenario("33b P1-33 临时文字→停止→最终文字正确替换", async () => {
    const note = { id: "sp-stop-b", novelId: "nov-1", chapterId: "ch-1", content: "原正文B", source: "manual", status: "inbox", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };
    await resetMock({ sparkItems: [] }, [note]);
    await mountUi("spark");
    await waitPage('!!document.querySelector(\'button[aria-label="编辑闪念"]\')', "闪念加载", 5000);
    await clickQuery('document.querySelector(\'button[aria-label="编辑闪念"]\')', "编辑 B");
    await waitPage(`([...document.querySelectorAll("textarea")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SPARK_TEXT_PLACEHOLDER)}) || {}).value === "原正文B"`, "正文载入", 4000);
    await evalPage(`(() => { const b = [...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "口述灵感"); if (!b || b.disabled) return false; b.click(); return true; })()`);
    await waitPage("window.__speech.count() === 1 && window.__speech.last().started === true", "口述实例启动", 4000);
    await evalPage('window.__speech.emitAt(0, "临时文字"); true');
    await waitPage(`([...document.querySelectorAll("textarea")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SPARK_TEXT_PLACEHOLDER)}) || {}).value === "原正文B 临时文字"`, "临时文字写入", 4000);
    await clickQuery(`[...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "停止口述")`, "停止口述");
    await waitPage("window.__speech.instance(0).stopped === true", "收到停止", 4000);
    await evalPage('window.__speech.emitAt(0, "最终文字"); true');
    await waitPage(`([...document.querySelectorAll("textarea")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SPARK_TEXT_PLACEHOLDER)}) || {}).value === "原正文B 最终文字"`, "最终文字替换临时文字", 4000);
    await evalPage("window.__speech.endAt(0); true");
    await flushFrames(3);
    const value = await inputValueByPlaceholder(SPARK_TEXT_PLACEHOLDER);
    assert.equal(value, "原正文B 最终文字", "最终文字必须正确替换临时文字：" + value);
    assert.equal(value.includes("临时文字"), false, "不得残留临时文字");
    return { value };
  });

  await runScenario("33c P1-33 停止后切换闪念→旧最终文字不得污染新对象", async () => {
    const noteA = { id: "sp-stop-c1", novelId: "nov-1", chapterId: "ch-1", content: "对象A正文", source: "manual", status: "inbox", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };
    const noteB = { id: "sp-stop-c2", novelId: "nov-1", chapterId: "ch-1", content: "对象B正文", source: "manual", status: "inbox", createdAt: "2026-01-01T00:00:01.000Z", updatedAt: "2026-01-01T00:00:01.000Z" };
    await resetMock({ sparkItems: [] }, [noteA, noteB]);
    await mountUi("spark");
    await waitPage('document.querySelectorAll(\'button[aria-label="编辑闪念"]\').length === 2', "两条闪念加载", 5000);
    await clickQuery('document.querySelectorAll(\'button[aria-label="编辑闪念"]\')[0]', "编辑 A");
    await waitPage(`([...document.querySelectorAll("textarea")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SPARK_TEXT_PLACEHOLDER)}) || {}).value === "对象A正文"`, "A 正文载入", 4000);
    await evalPage(`(() => { const b = [...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "口述灵感"); if (!b || b.disabled) return false; b.click(); return true; })()`);
    await waitPage("window.__speech.count() === 1 && window.__speech.last().started === true", "A 口述实例启动", 4000);
    await evalPage('window.__speech.emitAt(0, "A临时"); true');
    await waitPage(`([...document.querySelectorAll("textarea")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SPARK_TEXT_PLACEHOLDER)}) || {}).value === "对象A正文 A临时"`, "A 临时转写写入", 4000);
    await clickQuery(`[...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "停止口述")`, "停止 A 口述");
    await waitPage("window.__speech.instance(0).stopped === true", "A 实例已停止", 4000);
    await clickQuery('document.querySelectorAll(\'button[aria-label="编辑闪念"]\')[1]', "切换编辑 B");
    await waitPage(`([...document.querySelectorAll("textarea")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SPARK_TEXT_PLACEHOLDER)}) || {}).value === "对象B正文"`, "B 正文载入", 4000);
    const aborted = await evalPage("window.__speech.instance(0).aborted");
    assert.equal(aborted, true, "切换编辑必须强制中止旧口述实例");
    await evalPage('window.__speech.emitAt(0, "A最终迟到"); true');
    await flushFrames(3);
    assert.equal(await inputValueByPlaceholder(SPARK_TEXT_PLACEHOLDER), "对象B正文", "停止后切换闪念，A 的最终文字不得污染 B");
    await setInputByPlaceholder(SPARK_TEXT_PLACEHOLDER, "B最终保存正文");
    await clickQuery(`[...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "保存修改")`, "保存 B");
    await waitPage('window.__mock.sparkSnapshot().find((n) => n.id === "sp-stop-c2").content === "B最终保存正文"', "B 保存落盘", 5000);
    const patches = (await requestsSnapshot()).filter((r) => r.method === "PATCH" && r.path.startsWith("/api/spark/"));
    assert.deepEqual(patches.map((r) => ({ path: r.path, body: r.body })), [{ path: "/api/spark/sp-stop-c2", body: { content: "B最终保存正文" } }], "不得保存到 A 或混入 A 文字");
    assert.equal((await evalPage("window.__mock.sparkSnapshot()")).find((n) => n.id === "sp-stop-c1").content, "对象A正文");
    return { aborted: aborted };
  });

  await runScenario("33d P1-33 停止后手动输入→保留新输入，旧最终转写不得覆盖", async () => {
    const note = { id: "sp-stop-d", novelId: "nov-1", chapterId: "ch-1", content: "原正文D", source: "manual", status: "inbox", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };
    await resetMock({ sparkItems: [] }, [note]);
    await mountUi("spark");
    await waitPage('!!document.querySelector(\'button[aria-label="编辑闪念"]\')', "闪念加载", 5000);
    await clickQuery('document.querySelector(\'button[aria-label="编辑闪念"]\')', "编辑 D");
    await waitPage(`([...document.querySelectorAll("textarea")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SPARK_TEXT_PLACEHOLDER)}) || {}).value === "原正文D"`, "D 正文载入", 4000);
    await evalPage(`(() => { const b = [...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "口述灵感"); if (!b || b.disabled) return false; b.click(); return true; })()`);
    await waitPage("window.__speech.count() === 1 && window.__speech.last().started === true", "D 口述实例启动", 4000);
    await evalPage('window.__speech.emitAt(0, "口述临时稿"); true');
    await waitPage(`([...document.querySelectorAll("textarea")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SPARK_TEXT_PLACEHOLDER)}) || {}).value === "原正文D 口述临时稿"`, "口述临时稿写入", 4000);
    await clickQuery(`[...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "停止口述")`, "停止口述");
    await waitPage("window.__speech.instance(0).stopped === true", "收到停止", 4000);
    await setInputByPlaceholder(SPARK_TEXT_PLACEHOLDER, "手动输入新正文");
    const aborted = await evalPage("window.__speech.instance(0).aborted");
    assert.equal(aborted, true, "手动输入必须强制中止并失效旧口述实例");
    await evalPage('window.__speech.emitAt(0, "停止后旧最终转写"); true');
    await evalPage('window.__speech.failAt(0, "network"); true');
    await flushFrames(3);
    assert.equal(await inputValueByPlaceholder(SPARK_TEXT_PLACEHOLDER), "手动输入新正文", "手动输入后必须保留新输入");
    assert.equal((await toastText()).includes("口述识别失败"), false, "旧实例错误不得展示");
    return { aborted: aborted };
  });

  await runScenario("33e P1-33 停止后重新口述→旧实例不得影响新实例", async () => {
    const note = { id: "sp-stop-e", novelId: "nov-1", chapterId: "ch-1", content: "原正文E", source: "manual", status: "inbox", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };
    await resetMock({ sparkItems: [] }, [note]);
    await mountUi("spark");
    await waitPage('!!document.querySelector(\'button[aria-label="编辑闪念"]\')', "闪念加载", 5000);
    await clickQuery('document.querySelector(\'button[aria-label="编辑闪念"]\')', "编辑 E");
    await waitPage(`([...document.querySelectorAll("textarea")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SPARK_TEXT_PLACEHOLDER)}) || {}).value === "原正文E"`, "E 正文载入", 4000);
    await evalPage(`(() => { const b = [...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "口述灵感"); if (!b || b.disabled) return false; b.click(); return true; })()`);
    await waitPage("window.__speech.count() === 1 && window.__speech.last().started === true", "首个实例启动", 4000);
    await evalPage('window.__speech.emitAt(0, "第一段"); true');
    await waitPage(`([...document.querySelectorAll("textarea")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SPARK_TEXT_PLACEHOLDER)}) || {}).value === "原正文E 第一段"`, "第一段写入", 4000);
    await clickQuery(`[...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "停止口述")`, "停止第一段口述");
    await waitPage("window.__speech.instance(0).stopped === true", "首个实例停止", 4000);
    // 尚未收到最终转写/结束前立即重新口述
    await clickQuery(`[...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "口述灵感")`, "重新开始口述");
    await waitPage("window.__speech.count() === 2 && window.__speech.last().started === true", "第二个实例启动", 4000);
    const firstAfterRestart = await evalPage("window.__speech.instance(0)");
    assert.equal(firstAfterRestart.aborted, true, "重新开始口述必须强制中止旧实例：" + JSON.stringify(firstAfterRestart));
    await evalPage('window.__speech.emitAt(0, "旧实例最终转写"); true');
    await evalPage('window.__speech.endAt(0); true');
    await evalPage('window.__speech.failAt(0, "network"); true');
    await flushFrames(3);
    assert.equal(await inputValueByPlaceholder(SPARK_TEXT_PLACEHOLDER), "原正文E 第一段", "旧实例迟到结果不得影响新实例草稿");
    assert.equal((await toastText()).includes("口述识别失败"), false, "旧实例错误不得影响新实例");
    assert.equal(await evalPage('[...document.querySelectorAll("button")].some((b) => (b.textContent || "").trim() === "停止口述")'), true, "旧实例回调不得把新实例置为未监听");
    await evalPage('window.__speech.emitAt(1, "第二段最终"); true');
    await waitPage(`([...document.querySelectorAll("textarea")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SPARK_TEXT_PLACEHOLDER)}) || {}).value === "原正文E 第一段 第二段最终"`, "新实例转写正常写入", 4000);
    await clickQuery(`[...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "停止口述")`, "停止第二段口述");
    await evalPage('window.__speech.endAt(1); true');
    await flushFrames(3);
    assert.equal(await inputValueByPlaceholder(SPARK_TEXT_PLACEHOLDER), "原正文E 第一段 第二段最终");
    return { instances: await evalPage("window.__speech.count()") };
  });

  await runScenario("33f P1-33 停止并等待最终转写后保存：请求体包含完整正文", async () => {
    const note = { id: "sp-stop-f", novelId: "nov-1", chapterId: "ch-1", content: "原正文F", source: "manual", status: "inbox", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };
    await resetMock({ sparkItems: [] }, [note]);
    await mountUi("spark");
    await waitPage('!!document.querySelector(\'button[aria-label="编辑闪念"]\')', "闪念加载", 5000);
    await clickQuery('document.querySelector(\'button[aria-label="编辑闪念"]\')', "编辑 F");
    await waitPage(`([...document.querySelectorAll("textarea")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SPARK_TEXT_PLACEHOLDER)}) || {}).value === "原正文F"`, "F 正文载入", 4000);
    await evalPage(`(() => { const b = [...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "口述灵感"); if (!b || b.disabled) return false; b.click(); return true; })()`);
    await waitPage("window.__speech.count() === 1 && window.__speech.last().started === true", "口述实例启动", 4000);
    await evalPage('window.__speech.emitAt(0, "口述中的临时片段"); true');
    await waitPage(`([...document.querySelectorAll("textarea")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SPARK_TEXT_PLACEHOLDER)}) || {}).value === "原正文F 口述中的临时片段"`, "临时片段写入", 4000);
    await clickQuery(`[...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "停止口述")`, "停止口述");
    await waitPage("window.__speech.instance(0).stopped === true", "收到停止", 4000);
    await evalPage('window.__speech.emitAt(0, "口述最终完整正文"); true');
    await waitPage(`([...document.querySelectorAll("textarea")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SPARK_TEXT_PLACEHOLDER)}) || {}).value === "原正文F 口述最终完整正文"`, "最终完整正文写入", 4000);
    await evalPage("window.__speech.endAt(0); true");
    await flushFrames(2);
    await clickQuery(`[...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "保存修改")`, "保存最终正文");
    await waitPage('window.__mock.sparkSnapshot().find((n) => n.id === "sp-stop-f").content === "原正文F 口述最终完整正文"', "最终正文落盘", 5000);
    const patches = (await requestsSnapshot()).filter((r) => r.method === "PATCH" && r.path === "/api/spark/sp-stop-f");
    assert.deepEqual(patches.map((r) => r.body), [{ content: "原正文F 口述最终完整正文" }], "保存请求体必须包含停止后返回的完整最终正文");
    return { body: patches[0].body };
  });

  await runScenario("34a P1-33补充 临时文字→停止→立即保存被守卫拦截且无请求→最终文字返回→保存完整正文", async () => {
    const note = { id: "sp-hold-a", novelId: "nov-1", chapterId: "ch-1", content: "原34A", source: "manual", status: "inbox", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };
    await resetMock({ sparkItems: [] }, [note]);
    await mountUi("spark");
    await waitPage('!!document.querySelector(\'button[aria-label="编辑闪念"]\')', "闪念加载", 5000);
    await clickQuery('document.querySelector(\'button[aria-label="编辑闪念"]\')', "编辑 34A");
    await waitPage(`([...document.querySelectorAll("textarea")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SPARK_TEXT_PLACEHOLDER)}) || {}).value === "原34A"`, "正文载入", 4000);
    await evalPage(`(() => { const b = [...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "口述灵感"); if (!b || b.disabled) return false; b.click(); return true; })()`);
    await waitPage("window.__speech.count() === 1 && window.__speech.last().started === true", "口述实例启动", 4000);
    await evalPage('window.__speech.emitAt(0, "临时34A"); true');
    await waitPage(`([...document.querySelectorAll("textarea")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SPARK_TEXT_PLACEHOLDER)}) || {}).value === "原34A 临时34A"`, "临时文字写入", 4000);
    // 同一 tick 内点击停止后立即点击保存：按钮渲染尚未更新时保存函数入口也必须拦截
    const syncClick = await evalPage(`(() => {
      const stop = [...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "停止口述");
      const save = [...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "保存修改");
      if (!stop || !save) return false;
      stop.click();
      save.click();
      return true;
    })()`);
    assert.equal(syncClick, true, "停止与保存按钮必须存在");
    await waitPage("window.__speech.instance(0).stopped === true", "识别实例收到停止", 4000);
    await flushFrames(3);
    assert.equal(await requestCount("PATCH", "/api/spark/"), 0, "等待最终转写期间保存函数入口必须拦截，不得提前发送 PATCH");
    const saveDisabled = await evalPage(`(() => { const save = [...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "保存修改"); return save ? save.disabled : null; })()`);
    assert.equal(saveDisabled, true, "等待最终转写期间保存按钮必须禁用");
    await evalPage('window.__speech.emitAt(0, "最终完整34A"); true');
    await waitPage(`([...document.querySelectorAll("textarea")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SPARK_TEXT_PLACEHOLDER)}) || {}).value === "原34A 最终完整34A"`, "最终文字写入草稿", 4000);
    await waitPage(`(() => { const save = [...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "保存修改"); return !!save && !save.disabled; })()`, "最终文字写入后恢复保存按钮", 4000);
    await clickQuery(`[...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "保存修改")`, "保存最终正文");
    await waitPage('window.__mock.sparkSnapshot().find((n) => n.id === "sp-hold-a").content === "原34A 最终完整34A"', "最终正文落盘", 5000);
    const patches = (await requestsSnapshot()).filter((r) => r.method === "PATCH" && r.path === "/api/spark/sp-hold-a");
    assert.deepEqual(patches.map((r) => r.body), [{ content: "原34A 最终完整34A" }], "最终转写后保存请求体必须包含完整正文且仅一次");
    await evalPage("window.__speech.endAt(0); true");
    return { body: patches[0].body };
  });

  await runScenario("34b P1-33补充 停止后等待超时：恢复保存能力，已有正文保留并可保存", async () => {
    const note = { id: "sp-hold-b", novelId: "nov-1", chapterId: "ch-1", content: "原34B", source: "manual", status: "inbox", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };
    await resetMock({ sparkItems: [] }, [note]);
    await mountUi("spark");
    await waitPage('!!document.querySelector(\'button[aria-label="编辑闪念"]\')', "闪念加载", 5000);
    await clickQuery('document.querySelector(\'button[aria-label="编辑闪念"]\')', "编辑 34B");
    await waitPage(`([...document.querySelectorAll("textarea")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SPARK_TEXT_PLACEHOLDER)}) || {}).value === "原34B"`, "正文载入", 4000);
    await evalPage(`(() => { const b = [...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "口述灵感"); if (!b || b.disabled) return false; b.click(); return true; })()`);
    await waitPage("window.__speech.count() === 1 && window.__speech.last().started === true", "口述实例启动", 4000);
    await evalPage('window.__speech.emitAt(0, "超时前正文"); true');
    await waitPage(`([...document.querySelectorAll("textarea")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SPARK_TEXT_PLACEHOLDER)}) || {}).value === "原34B 超时前正文"`, "临时正文写入", 4000);
    await clickQuery(`[...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "停止口述")`, "停止口述");
    await waitPage("window.__speech.instance(0).stopped === true", "识别实例收到停止", 4000);
    assert.equal(await evalPage(`(() => { const save = [...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "保存修改"); return save ? save.disabled : null; })()`), true, "超时前保存按钮保持禁用");
    // 不返回最终文字/onend，等待 3 秒兜底超时恢复
    await waitPage(`(() => { const save = [...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "保存修改"); return !!save && !save.disabled; })()`, "超时后恢复保存按钮", 6000);
    const instanceAfterTimeout = await evalPage("window.__speech.instance(0)");
    assert.equal(instanceAfterTimeout.aborted, true, "超时后必须中止并清理旧实例：" + JSON.stringify(instanceAfterTimeout));
    assert.equal(await inputValueByPlaceholder(SPARK_TEXT_PLACEHOLDER), "原34B 超时前正文", "超时后已有正文必须保留");
    await evalPage('window.__speech.emitAt(0, "超时后迟到最终"); true');
    await flushFrames(3);
    assert.equal(await inputValueByPlaceholder(SPARK_TEXT_PLACEHOLDER), "原34B 超时前正文", "超时后迟到结果不得覆盖");
    await clickQuery(`[...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "保存修改")`, "超时后保存");
    await waitPage('window.__mock.sparkSnapshot().find((n) => n.id === "sp-hold-b").content === "原34B 超时前正文"', "超时后保存落盘", 5000);
    const patches = (await requestsSnapshot()).filter((r) => r.method === "PATCH" && r.path === "/api/spark/sp-hold-b");
    assert.deepEqual(patches.map((r) => r.body), [{ content: "原34B 超时前正文" }]);
    return { aborted: instanceAfterTimeout.aborted };
  });

  await runScenario("34c P1-33补充 停止后手动编辑：旧转写不覆盖、立即恢复保存并保存新正文", async () => {
    const note = { id: "sp-hold-c", novelId: "nov-1", chapterId: "ch-1", content: "原34C", source: "manual", status: "inbox", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };
    await resetMock({ sparkItems: [] }, [note]);
    await mountUi("spark");
    await waitPage('!!document.querySelector(\'button[aria-label="编辑闪念"]\')', "闪念加载", 5000);
    await clickQuery('document.querySelector(\'button[aria-label="编辑闪念"]\')', "编辑 34C");
    await waitPage(`([...document.querySelectorAll("textarea")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SPARK_TEXT_PLACEHOLDER)}) || {}).value === "原34C"`, "正文载入", 4000);
    await evalPage(`(() => { const b = [...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "口述灵感"); if (!b || b.disabled) return false; b.click(); return true; })()`);
    await waitPage("window.__speech.count() === 1 && window.__speech.last().started === true", "口述实例启动", 4000);
    await evalPage('window.__speech.emitAt(0, "临时34C"); true');
    await waitPage(`([...document.querySelectorAll("textarea")].find((el) => el.getAttribute("placeholder") === ${JSON.stringify(SPARK_TEXT_PLACEHOLDER)}) || {}).value === "原34C 临时34C"`, "临时文字写入", 4000);
    await clickQuery(`[...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "停止口述")`, "停止口述");
    await waitPage("window.__speech.instance(0).stopped === true", "识别实例收到停止", 4000);
    assert.equal(await evalPage(`(() => { const save = [...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "保存修改"); return save ? save.disabled : null; })()`), true, "停止等待期间保存禁用");
    await setInputByPlaceholder(SPARK_TEXT_PLACEHOLDER, "手动34C正文");
    await waitPage(`(() => { const save = [...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "保存修改"); return !!save && !save.disabled; })()`, "手动编辑后恢复保存按钮", 4000);
    assert.equal((await evalPage("window.__speech.instance(0)")).aborted, true, "手动输入必须立即失效并中止旧口述实例");
    await evalPage('window.__speech.emitAt(0, "旧最终34C"); true');
    await flushFrames(3);
    assert.equal(await inputValueByPlaceholder(SPARK_TEXT_PLACEHOLDER), "手动34C正文", "旧转写不得覆盖手动新正文");
    await clickQuery(`[...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "保存修改")`, "保存手动正文");
    await waitPage('window.__mock.sparkSnapshot().find((n) => n.id === "sp-hold-c").content === "手动34C正文"', "手动正文落盘", 5000);
    const patches = (await requestsSnapshot()).filter((r) => r.method === "PATCH" && r.path === "/api/spark/sp-hold-c");
    assert.deepEqual(patches.map((r) => r.body), [{ content: "手动34C正文" }]);
    return { body: patches[0].body };
  });

  assert.deepEqual(pageErrors, [], "页面不得出现未捕获异常：" + pageErrors.join(" | "));
  console.log("[remediation-4b4a-ui] scenarios passed=" + passes.length + " failed=" + failures.length);
  if (failures.length > 0) {
    for (const failure of failures) console.error("[remediation-4b4a-ui] FAILED SCENARIO " + failure.name + "\n" + failure.message);
    process.exitCode = 1;
  }
} catch (error) {
  console.error("[remediation-4b4a-ui] FAILED:", error);
  if (pageErrors.length > 0) console.error("[remediation-4b4a-ui] pageErrors:", pageErrors);
  if (consoleErrors.length > 0) console.error("[remediation-4b4a-ui] consoleErrors:", consoleErrors.slice(-8));
  process.exitCode = 1;
} finally {
  const cleanupErrors = [];
  let browserReport = null;
  try {
    browserReport = await shutdownBrowser(browserHandle, cdp);
    cdp = null;
    browserHandle = null;
  } catch (error) {
    cleanupErrors.push("浏览器关闭失败：" + (error instanceof Error ? error.message : String(error)));
  }
  if (browserReport) console.log("[remediation-4b4a-ui] browser shutdown: graceful=" + browserReport.graceful + " exited=" + browserReport.exited);
  if (browserReport && browserReport.exited !== true) cleanupErrors.push("浏览器子进程未在超时内退出");
  try { if (closeServer) await withTimeout(closeServer(), 5000, "关闭静态服务"); } catch (error) { cleanupErrors.push("静态服务关闭失败：" + (error instanceof Error ? error.message : String(error))); }
  try {
    const report = await removeTempDir(tmpDir);
    console.log("[remediation-4b4a-ui] temp dir removed: attempts=" + report.attempts + " retries=" + report.retries);
  } catch (error) { cleanupErrors.push("临时目录清理失败：" + (error instanceof Error ? error.message : String(error))); }
  for (const message of cleanupErrors) console.error("[remediation-4b4a-ui] CLEANUP ERROR:", message);
  if (cleanupErrors.length > 0 && !process.exitCode) process.exitCode = 1;
}
