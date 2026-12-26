/**
 * 阶段 4a-R2 P1-05 / P1-06 真实后端集成测试（零外网、零请求模拟）：
 *  - 启动真实 dist/standalone/server.mjs（独立临时目录 + 临时 SQLite + 动态回环端口）；
 *  - 使用服务真实打印的本地会话令牌，经同源代理把浏览器中生产 API 客户端的 `/yanfield/api/*`
 *    请求原样转发到真实后端（不拦截、不伪造任何响应）；
 *  - 使用真实 POST /api/novels 创建两本隔离作品，POST /api/chat/sessions 创建真实会话；
 *  - 挂载真实 ChatHistorySheet 组件验证：加载、新建、打开、删除、刷新不复活、跨作品隔离、
 *    生成中会话禁删、HTTP 状态码与明确错误路径。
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
const serverBundle = abs("dist/standalone/server.mjs");
const stylesPath = abs("client/styles.generated.css");

assert.ok(fs.existsSync(serverBundle), "缺少 dist/standalone/server.mjs：请先运行 npm run build:standalone");
assert.ok(fs.existsSync(stylesPath), "缺少 client/styles.generated.css：请先运行 npm run build");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-remediation-4a-int-"));
const dbPath = path.join(tmpDir, "yanfield.db");

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function withTimeout(promise, ms, label) {
  let timer;
  const guard = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(label + " 超时（" + ms + "ms）")), ms);
  });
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
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/snap/bin/chromium",
    "/snap/bin/chromium",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  ].filter(Boolean);
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? "";
}

function waitForChildExit(child, ms) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    let timer;
    const onExit = () => {
      clearTimeout(timer);
      resolve(true);
    };
    timer = setTimeout(() => {
      child.removeListener("exit", onExit);
      resolve(false);
    }, ms);
    child.once("exit", onExit);
  });
}

async function stopOwnedChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return true;
  try {
    child.kill("SIGTERM");
  } catch {
    /* 进程可能已退出，继续等待确认 */
  }
  if (await waitForChildExit(child, 5000)) return true;
  try {
    child.kill("SIGKILL");
  } catch {
    /* 进程可能已退出，继续等待确认 */
  }
  return waitForChildExit(child, 3000);
}

async function removeTempDir(dir) {
  const resolved = path.resolve(dir);
  const tmpRoot = path.resolve(os.tmpdir());
  if (!resolved.startsWith(tmpRoot + path.sep) || !path.basename(resolved).startsWith("yanfield-remediation-4a-int-")) {
    throw new Error("拒绝清理非本次测试创建的目录：" + resolved);
  }
  const retryable = new Set(["EPERM", "EBUSY", "ENOTEMPTY"]);
  let lastError = null;
  for (let attempt = 1; attempt <= 12; attempt += 1) {
    try {
      fs.rmSync(resolved, { recursive: true, force: true });
      return { removed: true, attempts: attempt, retries: attempt - 1 };
    } catch (error) {
      lastError = error;
      if (!retryable.has(error?.code)) throw error;
      if (attempt < 12) await delay(120 * attempt);
    }
  }
  const error = new Error("临时目录清理失败（12 次尝试）：" + (lastError?.message ?? "未知错误"));
  error.cause = lastError;
  error.code = lastError?.code;
  throw error;
}

/* ---------------- 启动真实 standalone 服务 ---------------- */

const childEnv = { ...process.env };
for (const key of ["YANFIELD_HOST", "YANFIELD_ACCESS_TOKEN", "YANFIELD_CORS_ORIGINS", "YANFIELD_TRUST_PROXY"]) {
  delete childEnv[key];
}
childEnv.YANFIELD_DB_PATH = dbPath;
childEnv.YANFIELD_PORT = "0";
childEnv.DEEPSEEK_API_KEY = "";

const serverChild = spawn(process.execPath, [serverBundle], {
  cwd: tmpDir,
  env: childEnv,
  stdio: ["ignore", "pipe", "pipe"],
  windowsHide: true,
});

let serverStdout = "";
let serverStderr = "";
serverChild.stdout.on("data", (chunk) => {
  serverStdout += String(chunk);
});
serverChild.stderr.on("data", (chunk) => {
  serverStderr += String(chunk);
});

function waitForServerReady(timeoutMs) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("独立版服务未就绪（" + timeoutMs + "ms）\n" + serverStdout + "\n" + serverStderr));
    }, timeoutMs);
    const scan = () => {
      for (const line of serverStdout.split(/\r?\n/)) {
        if (!line.startsWith("{")) continue;
        try {
          const parsed = JSON.parse(line);
          if (parsed.event === "yanfield-standalone-ready" && parsed.url && parsed.token) {
            clearTimeout(timer);
            serverChild.stdout.removeListener("data", scan);
            resolve(parsed);
            return;
          }
        } catch {
          /* 不是 ready 行 */
        }
      }
    };
    serverChild.stdout.on("data", scan);
    serverChild.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error("独立版服务提前退出（code " + code + "）：" + serverStderr));
    });
    scan();
  });
}

/* ---------------- 真实 API 调用工具（Node 侧，直连 + 令牌头） ---------------- */

let serverUrl = "";
let serverToken = "";
const errorPathLog = [];
const normalProxyLog = [];
const pageErrors = [];
const passes = [];

function apiFetch(pathname, init = {}) {
  return fetch(serverUrl + pathname, {
    ...init,
    headers: {
      "x-yanfield-token": serverToken,
      ...(init.body ? { "content-type": "application/json" } : {}),
      ...(init.headers ?? {}),
    },
  });
}

async function readJson(response) {
  const text = await response.text();
  try {
    return { status: response.status, json: text ? JSON.parse(text) : null };
  } catch {
    return { status: response.status, json: null, text };
  }
}

/* ---------------- 浏览器夹具与代理（所有 /yanfield 请求透传真实后端） ---------------- */

const harnessSource = `
import * as React from "react";
import { createRoot } from "react-dom/client";
import { ToastProvider } from "@/components/ui/kit";
import { ChatHistorySheet } from "@/components/ai/ChatHistorySheet";

const api = (window.__int = {
  state: { open: false, novelId: "", busySessionId: null },
  actions: { opened: null, created: null, deleted: [], closes: 0 },
});

function mount() {
  const rootEl = document.getElementById("root");
  if (!rootEl) throw new Error("missing root");
  createRoot(rootEl).render(<Harness />);
}

function Harness() {
  const [state, setState] = React.useState(api.state);
  const actionsRef = React.useRef(api.actions);
  React.useEffect(() => {
    api.open = (novelId, busySessionId) => setState({ open: true, novelId, busySessionId });
    api.close = () => setState((prev) => ({ ...prev, open: false }));
    api.setBusy = (busySessionId) => setState((prev) => ({ ...prev, busySessionId }));
    api.snapshot = () => ({ state, actions: actionsRef.current });
    api.actionsRef = actionsRef.current;
  }, [state]);
  return (
    <ToastProvider>
      <ChatHistorySheet
        open={state.open}
        onClose={() => {
          actionsRef.current.closes += 1;
          setState((prev) => ({ ...prev, open: false }));
        }}
        novelId={state.novelId}
        activeSessionId={null}
        busySessionId={state.busySessionId}
        defaultAgentId="supervisor"
        maxTabsReached={false}
        onOpenSession={(session) => {
          actionsRef.current.opened = { id: session.id, title: session.title, novelId: session.novelId };
        }}
        onCreateSession={(session) => {
          actionsRef.current.created = session ? { id: session.id, title: session.title, novelId: session.novelId, agentId: session.agentId } : null;
        }}
        onDeleted={(sessionId) => {
          actionsRef.current.deleted.push(sessionId);
        }}
      />
    </ToastProvider>
  );
}

mount();
`;

let browserHandle = null;
let cdp = null;
let proxyServer = null;
let closeProxy = null;
let serverReady = null;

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
    cleanup: stopOwnedChild,
  });
}

/** 受控替身验证：不创建真实进程，覆盖 A-E 启动失败清理分支与严格门禁。 */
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

  // A. 首次启动失败、清理成功（true）→ 允许第二次启动并成功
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
    try {
      await launchChromiumCore("fake-exe", "fake-dir", deps);
    } catch (error) {
      caught = error;
    }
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
    try {
      await launchChromiumCore("fake-exe", "fake-dir", deps);
    } catch (error) {
      caught = error;
    }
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

  // E. 两次启动均失败：分别确认两次清理结果；第二次清理失败仍禁止继续
  {
    const { deps, events } = makeDeps({
      connect: [new Error("首次失败E1"), new Error("二次失败E2")],
      cleanup: [true, true],
    });
    let caught = null;
    try {
      await launchChromiumCore("fake-exe", "fake-dir", deps);
    } catch (error) {
      caught = error;
    }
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
    try {
      await launchChromiumCore("fake-exe", "fake-dir", second.deps);
    } catch (error) {
      caught2 = error;
    }
    assert.ok(caught2 instanceof Error);
    assert.equal(second.events.starts.length, 2);
    assert.deepEqual(second.events.cleanups.map((entry) => entry.step), [true, false]);
    assert.match(caught2.message, /二次失败E4/);
    assert.match(caught2.message, /清理返回 false/);
    assert.equal(caught2.cleanupError.message, "清理返回 false（未严格为 true）");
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
    socket.addEventListener("open", () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
    socket.addEventListener("error", () => {
      clearTimeout(timer);
      reject(new Error("CDP 连接失败：" + wsUrl));
    }, { once: true });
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
    try {
      message = JSON.parse(String(event.data));
    } catch {
      return;
    }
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
  socket.addEventListener("close", () => {
    closed = true;
    rejectPending("CDP 连接已关闭");
  });
  socket.addEventListener("error", () => {
    rejectPending("CDP 连接错误");
  });
  return {
    send(method, params = {}, timeoutMs = 15000) {
      if (closed) return Promise.reject(new Error(method + " 失败：CDP 连接已关闭"));
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          if (pending.delete(id)) reject(new Error(method + " 超时（" + timeoutMs + "ms）"));
        }, timeoutMs);
        pending.set(id, { resolve, reject, method, timer });
        try {
          socket.send(JSON.stringify({ id, method, params }));
        } catch (error) {
          clearTimeout(timer);
          pending.delete(id);
          reject(error);
        }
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
        socket.addEventListener("close", () => {
          clearTimeout(timer);
          resolve();
        }, { once: true });
        try {
          socket.close();
        } catch {
          clearTimeout(timer);
          resolve();
        }
      });
    },
  };
}

async function shutdownBrowser(handle, connection, helpers = { waitForChildExit, stopOwnedChild }) {
  if (!handle) return { graceful: false, exited: true };
  let graceful = false;
  if (connection) {
    try {
      await connection.send("Browser.close", {}, 3000);
      graceful = true;
    } catch (error) {
      console.error("[remediation-4a-int] Browser.close 未完成：" + (error instanceof Error ? error.message : String(error)));
    }
    try {
      await connection.close();
    } catch (error) {
      console.error("[remediation-4a-int] 关闭 CDP 连接失败：" + (error instanceof Error ? error.message : String(error)));
    }
  }
  let exited = false;
  if (graceful) exited = await helpers.waitForChildExit(handle.child, 6000);
  if (!exited) exited = await helpers.stopOwnedChild(handle.child);
  return { graceful, exited: Boolean(exited) };
}

/** 受控替身验证：不涉及任何真实进程，仅验证关闭分支的等待与布尔契约。 */
async function runShutdownSelfTests() {
  let fallbackFinished = false;
  const stubConn = { send: async () => ({}), close: async () => {} };
  const fakeHandle = { child: { exitCode: null, signalCode: null } };
  const recovered = await shutdownBrowser(fakeHandle, stubConn, {
    waitForChildExit: async () => false,
    stopOwnedChild: async () => {
      await delay(10);
      fallbackFinished = true;
      return true;
    },
  });
  assert.equal(recovered.graceful, true);
  assert.equal(recovered.exited, true, "优雅关闭等待超时后兜底退出成功必须返回布尔 true");
  assert.equal(typeof recovered.exited, "boolean");
  assert.equal(fallbackFinished, true, "必须等待兜底 stopOwnedChild 完成");

  let failedFinished = false;
  const failed = await shutdownBrowser(fakeHandle, stubConn, {
    waitForChildExit: async () => false,
    stopOwnedChild: async () => {
      await delay(10);
      failedFinished = true;
      return false;
    },
  });
  assert.equal(failed.graceful, true);
  assert.equal(failed.exited, false, "兜底退出失败必须返回布尔 false");
  assert.equal(typeof failed.exited, "boolean");
  assert.equal(failedFinished, true, "失败分支也必须等待兜底完成");

  let fallbackOnlyFinished = false;
  const fallbackOnly = await shutdownBrowser(fakeHandle, {
    send: async () => {
      throw new Error("Browser.close 失败");
    },
    close: async () => {},
  }, {
    waitForChildExit: async () => {
      throw new Error("优雅关闭失败时不应先等待");
    },
    stopOwnedChild: async () => {
      await delay(10);
      fallbackOnlyFinished = true;
      return true;
    },
  });
  assert.equal(fallbackOnly.graceful, false);
  assert.equal(fallbackOnly.exited, true);
  assert.equal(typeof fallbackOnly.exited, "boolean");
  assert.equal(fallbackOnlyFinished, true);
}

function pollUntil(read, accept, ms, label) {
  const deadline = Date.now() + ms;
  return (async () => {
    let last;
    while (Date.now() < deadline) {
      last = await read();
      if (accept(last)) return last;
      await delay(60);
    }
    throw new Error(label + " 超时（" + ms + "ms），最后状态：" + JSON.stringify(last));
  })();
}

try {
  await runShutdownSelfTests();
  console.log("[remediation-4a-int] shutdown self-tests passed (controlled doubles: graceful-timeout fallback success/failure, no real process)");
  await runLaunchSelfTests();
  console.log("[remediation-4a-int] launch self-tests passed (controlled doubles A-E: cleanup true allows retry, false/throw blocks retry, first success no cleanup, both fail recorded)");
  const ready = await waitForServerReady(30000);
  serverReady = ready;
  serverUrl = ready.url;
  serverToken = ready.token;
  assert.ok(serverUrl.startsWith("http://127.0.0.1:"), "独立版服务必须只绑定回环地址");

  /* ---------------- 真实后端准备：两本隔离作品 + 三个会话 ---------------- */

  const novelARes = await apiFetch("/yanfield/api/novels", {
    method: "POST",
    body: JSON.stringify({ title: "集成测试作品甲" }),
  });
  const novelA = await readJson(novelARes);
  assert.equal(novelA.status, 201, "创建作品甲必须 201：" + JSON.stringify(novelA.json));
  const novelAId = novelA.json?.id;
  assert.ok(typeof novelAId === "string" && novelAId.length > 0, "作品甲必须返回真实 id");

  const novelBRes = await apiFetch("/yanfield/api/novels", {
    method: "POST",
    body: JSON.stringify({ title: "集成测试作品乙" }),
  });
  const novelB = await readJson(novelBRes);
  assert.equal(novelB.status, 201, "创建作品乙必须 201：" + JSON.stringify(novelB.json));
  const novelBId = novelB.json?.id;
  assert.ok(typeof novelBId === "string" && novelBId.length > 0, "作品乙必须返回真实 id");
  assert.notEqual(novelAId, novelBId);

  const sessionSpecs = [
    { key: "busyA", novelId: novelAId, title: "忙碌生成会话" },
    { key: "normalA", novelId: novelAId, title: "普通会话" },
    { key: "otherB", novelId: novelBId, title: "别的作品会话" },
  ];
  const sessions = {};
  for (const spec of sessionSpecs) {
    const res = await apiFetch("/yanfield/api/chat/sessions", {
      method: "POST",
      body: JSON.stringify({ novelId: spec.novelId, agentId: "supervisor", title: spec.title }),
    });
    const parsed = await readJson(res);
    assert.equal(parsed.status, 201, "真实创建会话必须 201：" + JSON.stringify(parsed.json));
    assert.ok(parsed.json?.id, "真实会话必须有 id");
    assert.equal(parsed.json.novelId, spec.novelId);
    sessions[spec.key] = parsed.json;
  }
  const busyId = sessions.busyA.id;
  const normalId = sessions.normalA.id;
  const otherId = sessions.otherB.id;

  const listA0 = await readJson(await apiFetch("/yanfield/api/chat/sessions?novelId=" + encodeURIComponent(novelAId)));
  assert.equal(listA0.status, 200);
  assert.equal(listA0.json.items.length, 2, "作品甲初始应有 2 个真实会话");
  const listB0 = await readJson(await apiFetch("/yanfield/api/chat/sessions?novelId=" + encodeURIComponent(novelBId)));
  assert.equal(listB0.status, 200);
  assert.equal(listB0.json.items.length, 1, "作品乙初始应有 1 个真实会话");

  /* ---------------- 打包浏览器夹具 + 同源透传代理 ---------------- */

  const build = await esbuild.build({
    stdin: { contents: harnessSource, resolveDir: root, loader: "tsx", sourcefile: "remediation-4a-int-harness.tsx" },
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
  const stylesCss = fs.readFileSync(stylesPath, "utf8");
  const html = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>4a-R2 integration harness</title><link rel="stylesheet" href="/styles.css"><style>html,body,#root{min-height:100%;margin:0;padding:0}body{padding:8px}</style></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>`;

  const target = new URL(serverUrl);
  proxyServer = http.createServer(async (req, res) => {
    try {
      const urlPath = req.url ?? "/";
      if (urlPath.startsWith("/yanfield/")) {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = chunks.length ? Buffer.concat(chunks) : undefined;
        const headers = {};
        for (const [key, value] of Object.entries(req.headers)) {
          if (["host", "origin", "connection", "content-length", "accept-encoding"].includes(key)) continue;
          if (value === undefined) continue;
          headers[key] = Array.isArray(value) ? value.join(", ") : value;
        }
        headers.host = target.host;
        headers.origin = serverUrl;
        headers["x-yanfield-token"] = serverToken;
        if (body) headers["content-length"] = String(body.length);
        const upstream = http.request({
          hostname: target.hostname,
          port: target.port,
          path: urlPath,
          method: req.method,
          headers,
        }, (upstreamRes) => {
          normalProxyLog.push({ method: req.method, path: urlPath, status: upstreamRes.statusCode ?? 0 });
          res.writeHead(upstreamRes.statusCode ?? 502, {
            "content-type": upstreamRes.headers["content-type"] ?? "application/json; charset=utf-8",
          });
          upstreamRes.pipe(res);
        });
        upstream.on("error", (error) => {
          normalProxyLog.push({ method: req.method, path: urlPath, status: 0, error: error.message });
          res.writeHead(502, { "content-type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ error: error.message }));
        });
        if (body) upstream.write(body);
        upstream.end();
        return;
      }
      if (urlPath === "/" || urlPath === "/index.html") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(html);
        return;
      }
      if (urlPath === "/styles.css") {
        res.writeHead(200, { "content-type": "text/css; charset=utf-8" });
        res.end(stylesCss);
        return;
      }
      if (urlPath === "/bundle.js") {
        res.writeHead(200, { "content-type": "application/javascript; charset=utf-8" });
        res.end(bundleJs);
        return;
      }
      res.writeHead(404);
      res.end("not found");
    } catch (error) {
      res.writeHead(500, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
    }
  });
  await new Promise((resolve) => proxyServer.listen(0, "127.0.0.1", resolve));
  const proxyPort = proxyServer.address().port;
  closeProxy = () => new Promise((resolve) => {
    proxyServer.close(() => resolve());
    proxyServer.closeAllConnections?.();
  });

  const executable = findChromium();
  assert.ok(executable, "未找到本机 Edge/Chrome，无法执行真实集成测试");
  browserHandle = await launchChromium(executable, path.join(tmpDir, "chrome-profile"));
  cdp = await connectCdp(browserHandle.pageWsUrl);
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  cdp.on("Runtime.exceptionThrown", (params) => {
    pageErrors.push(params.exceptionDetails?.exception?.description ?? params.exceptionDetails?.text ?? "unknown");
  });
  const versionInfo = await cdp.send("Browser.getVersion");
  await cdp.send("Page.navigate", { url: `http://127.0.0.1:${proxyPort}/` });

  const evaluate = async (expression) => {
    const res = await cdp.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (res.exceptionDetails) {
      throw new Error("页面求值异常：" + (res.exceptionDetails.exception?.description ?? res.exceptionDetails.text));
    }
    return res.result.value;
  };
  const waitFor = (expression, label, ms = 8000) => pollUntil(() => evaluate(expression), Boolean, ms, label);
  await waitFor("!!(window.__int && window.__int.open && window.__int.snapshot)", "集成夹具挂载");

  const rectOf = async (expression) => evaluate(`(() => { const el = ${expression}; if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height }; })()`);
  const mouseClick = async (x, y) => {
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
  };
  const clickExpr = async (expression) => {
    const rect = await rectOf(expression);
    assert.ok(rect && rect.w > 0 && rect.h > 0, "待点击元素不可见或不存在：" + expression);
    await mouseClick(rect.x, rect.y);
  };
  const pressEscape = async () => {
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  };
  const drawerText = () => evaluate(`(() => { const d = document.querySelector('[data-yf-drawer-side]'); return d ? (d.textContent || "") : ""; })()`);
  const waitDrawerHas = (needle, ms = 6000) => pollUntil(drawerText, (text) => text.includes(needle), ms, "历史抽屉包含「" + needle + "」");
  const waitDrawerGone = () => pollUntil(() => evaluate(`!document.querySelector('[data-yf-drawer-side]')`), Boolean, 6000, "历史抽屉关闭");
  const openDrawer = async (novelId, busySessionId) => {
    await evaluate(`window.__int.open(${JSON.stringify(novelId)}, ${JSON.stringify(busySessionId)})`);
    await waitDrawerHas(novelId === novelAId ? "忙碌生成会话" : "别的作品会话");
    await delay(260);
  };
  const clickDrawerDelete = async (title) => {
    const clicked = await evaluate(`(() => {
      const d = document.querySelector('[data-yf-drawer-side]');
      if (!d) return false;
      const rows = [...d.querySelectorAll("div")].filter((row) => (row.textContent || "").includes(${JSON.stringify(title)}) && row.querySelector('button[aria-label="删除会话"], button[aria-label="请先停止此会话的生成，再删除"]'));
      const row = rows[rows.length - 1];
      const btn = row ? [...row.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") || "").includes("删除")) : null;
      if (!btn) return false;
      btn.click();
      return true;
    })()`);
    assert.equal(clicked, true, "未找到要删除的会话行：" + title);
  };

  console.log("[remediation-4a-int] server=" + serverUrl + " proxy=http://127.0.0.1:" + proxyPort);
  console.log("[remediation-4a-int] browser executable=" + executable);
  console.log("[remediation-4a-int] browser product=" + versionInfo.product + " revision=" + versionInfo.revision + " userAgent=" + versionInfo.userAgent);

  /* ---------------- A. 已有真实会话加载（不能错误显示 0 条）+ G. busy 禁删 ---------------- */
  {
    await openDrawer(novelAId, busyId);
    const text = await drawerText();
    assert.ok(text.includes("忙碌生成会话"), "抽屉应显示真实 busy 会话");
    assert.ok(text.includes("普通会话"), "抽屉应显示真实普通会话");
    assert.ok(/共\s*2\s*个会话/.test(text), "抽屉应显示真实数量 2 而不是 0 条：" + text);
    const delInfo = await evaluate(`(() => {
      const d = document.querySelector('[data-yf-drawer-side]');
      const rows = [...d.querySelectorAll("div")].filter((r) => (r.textContent || "").includes("忙碌生成会话") && r.querySelector("button[aria-label]") && !(r.textContent || "").includes("普通会话"));
      const busyRow = rows[rows.length - 1];
      const busyBtn = busyRow ? [...busyRow.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") || "").includes("删除")) : null;
      if (busyBtn) busyBtn.click();
      const normalRows = [...d.querySelectorAll("div")].filter((r) => (r.textContent || "").includes("普通会话") && r.querySelector("button[aria-label]") && !(r.textContent || "").includes("忙碌生成会话"));
      const normalRow = normalRows[normalRows.length - 1];
      const normalBtn = normalRow ? [...normalRow.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") || "").includes("删除会话")) : null;
      return {
        busyDisabled: busyBtn ? busyBtn.disabled : null,
        busyLabel: busyBtn ? busyBtn.getAttribute("aria-label") : null,
        normalDisabled: normalBtn ? normalBtn.disabled : null,
        normalLabel: normalBtn ? normalBtn.getAttribute("aria-label") : null,
      };
    })()`);
    assert.equal(delInfo.busyDisabled, true, "正在生成的会话删除按钮必须禁用");
    assert.equal(delInfo.busyLabel, "请先停止此会话的生成，再删除");
    assert.equal(delInfo.normalDisabled, false);
    assert.equal(delInfo.normalLabel, "删除会话");
    await delay(200);
    assert.equal(await evaluate(`document.querySelectorAll('[data-yf-overlay] [role="dialog"]').length`), 1, "点击禁用的 busy 删除按钮不得弹出确认框（仅有抽屉本身）");
    passes.push("A/G 加载真实会话(共 2 个) + busy 会话删除禁用");
  }

  /* ---------------- C. 新建会话：真实 201 + 回调拿到真实 id + 数据库数量 +1 ---------------- */
  let createdId = "";
  {
    await evaluate(`(() => { const d = document.querySelector('[data-yf-drawer-side]'); const btn = [...d.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "新建会话"); if (!btn) throw new Error("missing create button"); btn.click(); })()`);
    const created = await pollUntil(() => evaluate(`window.__int.actionsRef.created`), (value) => Boolean(value && typeof value.id === "string" && value.id.length > 0), 6000, "新建会话回调返回真实会话对象");
    createdId = created.id;
    assert.equal(created.novelId, novelAId, "新建会话应归属作品甲");
    assert.equal(created.agentId, "supervisor");
    await waitDrawerGone();
    const listA1 = await readJson(await apiFetch("/yanfield/api/chat/sessions?novelId=" + encodeURIComponent(novelAId)));
    assert.equal(listA1.status, 200);
    assert.equal(listA1.json.items.length, 3, "新建后真实数据库应有 3 个会话");
    assert.ok(listA1.json.items.some((item) => item.id === createdId), "新建会话必须真实持久化");
    passes.push("C 新建会话真实持久化(2→3) 且回调含真实 session.id=" + createdId);
  }

  /* ---------------- B. 打开已有会话 ---------------- */
  {
    await openDrawer(novelAId, busyId);
    await waitDrawerHas("普通会话");
    await evaluate(`(() => { const d = document.querySelector('[data-yf-drawer-side]'); const rows = [...d.querySelectorAll("div")].filter((r) => (r.textContent || "").includes("普通会话") && r.querySelector("button") && !(r.textContent || "").includes("忙碌生成会话")); const row = rows[rows.length - 1]; const btn = row ? [...row.querySelectorAll("button")].find((b) => (b.textContent || "").includes("普通会话")) : null; if (!btn) throw new Error("missing row open button"); btn.click(); })()`);
    const opened = await pollUntil(() => evaluate(`window.__int.actionsRef.opened`), (value) => Boolean(value && value.id === normalId), 6000, "打开已有会话回调");
    assert.equal(opened.title, "普通会话");
    assert.equal(opened.novelId, novelAId);
    passes.push("B 打开已有真实会话 id=" + opened.id);
  }

  /* ---------------- D. 删除普通会话：真实 DELETE 200 + 数据库记录消失 ---------------- */
  {
    await openDrawer(novelAId, busyId);
    await waitDrawerHas("普通会话");
    await clickDrawerDelete("普通会话");
    await pollUntil(() => evaluate(`(() => { const d = [...document.querySelectorAll('[data-yf-overlay] [role="dialog"]')].find((x) => (x.textContent || "").includes("删除会话") && (x.textContent || "").includes("将删除「普通会话」")); return !!d; })()`), Boolean, 5000, "删除确认弹窗出现");
    await delay(120);
    const confirmExpr = `(() => { const d = [...document.querySelectorAll('[data-yf-overlay] [role="dialog"]')].find((x) => (x.textContent || "").includes("删除会话") && (x.textContent || "").includes("将删除「普通会话」")); return d ? [...d.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "删除") : null; })()`;
    await clickExpr(confirmExpr);
    await pollUntil(() => evaluate(`window.__int.actionsRef.deleted.slice()`), (ids) => ids.includes(normalId), 6000, "删除回调收到会话 id");
    await pollUntil(drawerText, (text) => !text.includes("普通会话") && text.includes("忙碌生成会话"), 6000, "已删除会话从抽屉列表消失");
    const listA2 = await readJson(await apiFetch("/yanfield/api/chat/sessions?novelId=" + encodeURIComponent(novelAId)));
    assert.equal(listA2.status, 200);
    assert.equal(listA2.json.items.length, 2, "删除后真实数据库应剩 2 个会话");
    assert.equal(listA2.json.items.some((item) => item.id === normalId), false, "已删除会话不得仍在数据库");
    assert.ok(listA2.json.items.some((item) => item.id === busyId), "busy 会话不得被误删");
    passes.push("D 删除普通会话真实持久化(3→2)，busy 会话保留");
  }

  /* ---------------- E. 关闭并重新打开抽屉：已删除会话不复活 ---------------- */
  {
    await pressEscape();
    await waitDrawerGone();
    const getBefore = normalProxyLog.filter((entry) => entry.method === "GET" && entry.path.includes("/api/chat/sessions?novelId=" + encodeURIComponent(novelAId))).length;
    await openDrawer(novelAId, busyId);
    await pollUntil(
      () => Promise.resolve(normalProxyLog.filter((entry) => entry.method === "GET" && entry.path.includes("/api/chat/sessions?novelId=" + encodeURIComponent(novelAId))).length),
      (count) => count > getBefore,
      5000,
      "重新打开抽屉触发真实 GET 刷新",
    );
    await waitDrawerHas("忙碌生成会话");
    const text = await drawerText();
    assert.equal(text.includes("普通会话"), false, "重新打开抽屉后已删除会话不得复活");
    assert.ok(text.includes("忙碌生成会话"), "重新加载后 busy 会话仍在");
    assert.ok(/共\s*2\s*个会话/.test(text), "重新加载后数量应为 2");
    passes.push("E 关闭并重开抽屉后已删除会话不复活");
  }

  /* ---------------- F. 作品隔离：作品乙只看到自己的会话 ---------------- */
  {
    await evaluate(`window.__int.open(${JSON.stringify(novelBId)}, null)`);
    await waitDrawerHas("别的作品会话");
    const text = await drawerText();
    assert.ok(text.includes("别的作品会话"), "作品乙应显示自己的会话");
    assert.equal(text.includes("忙碌生成会话"), false, "作品乙不得看到作品甲会话（busy）");
    assert.equal(text.includes("未命名会话"), false, "作品乙不得看到作品甲新建会话");
    assert.ok(/共\s*1\s*个会话/.test(text), "作品乙应显示 1 个会话：" + text);
    const listB1 = await readJson(await apiFetch("/yanfield/api/chat/sessions?novelId=" + encodeURIComponent(novelBId)));
    assert.equal(listB1.status, 200);
    assert.equal(listB1.json.items.length, 1);
    assert.equal(listB1.json.items[0].id, otherId);
    await pressEscape();
    await waitDrawerGone();
    passes.push("F 跨作品会话隔离（乙仅见 1 条，看不到甲）");
  }

  /* ---------------- H. 正常路径真实 HTTP 状态码（无 400/401/404/500） ---------------- */
  {
    assert.ok(normalProxyLog.length >= 6, "应记录到真实代理请求");
    const badStatus = normalProxyLog.filter((entry) => ![200, 201].includes(entry.status));
    assert.deepEqual(badStatus, [], "正常路径不得出现意外状态码：" + JSON.stringify(badStatus));
    assert.equal(normalProxyLog.some((entry) => entry.path.includes("historyRows")), false, "不得请求不存在的 historyRows 接口");
    assert.ok(normalProxyLog.some((entry) => entry.method === "GET" && entry.path.includes("/api/chat/sessions?novelId=" + encodeURIComponent(novelAId)) && entry.status === 200));
    assert.ok(normalProxyLog.some((entry) => entry.method === "POST" && entry.path.endsWith("/api/chat/sessions") && entry.status === 201));
    assert.ok(normalProxyLog.some((entry) => entry.method === "DELETE" && entry.path.includes("/api/chat/sessions/" + encodeURIComponent(normalId) + "?novelId=" + encodeURIComponent(novelAId)) && entry.status === 200));
    console.log("[remediation-4a-int] normal HTTP log=" + JSON.stringify(normalProxyLog));
    passes.push("H 正常路径真实 HTTP 状态码全部 200/201（共 " + normalProxyLog.length + " 次请求）");
  }

  /* ---------------- I. 明确设计的错误路径：独立断言预期状态，不混入正常统计 ---------------- */
  {
    const ownershipSnapshot = (payload) => {
      assert.ok(payload && Array.isArray(payload.items), "会话列表必须返回 items");
      return payload.items.map((item) => ({ id: item.id, novelId: item.novelId })).sort((a, b) => a.id.localeCompare(b.id));
    };
    const beforeA = await readJson(await apiFetch("/yanfield/api/chat/sessions?novelId=" + encodeURIComponent(novelAId)));
    const beforeB = await readJson(await apiFetch("/yanfield/api/chat/sessions?novelId=" + encodeURIComponent(novelBId)));
    assert.equal(beforeA.status, 200);
    assert.equal(beforeB.status, 200);
    const beforeSnapshotA = ownershipSnapshot(beforeA.json);
    const beforeSnapshotB = ownershipSnapshot(beforeB.json);
    assert.ok(beforeSnapshotA.every((item) => item.novelId === novelAId), "作品甲会话归属必须一致");
    assert.ok(beforeSnapshotB.every((item) => item.novelId === novelBId), "作品乙会话归属必须一致");

    const cases = [
      { label: "GET 缺少 novelId", run: () => apiFetch("/yanfield/api/chat/sessions"), status: 400 },
      { label: "POST 缺少 novelId", run: () => apiFetch("/yanfield/api/chat/sessions", { method: "POST", body: JSON.stringify({ agentId: "supervisor" }) }), status: 400 },
      { label: "POST 非法 agentId", run: () => apiFetch("/yanfield/api/chat/sessions", { method: "POST", body: JSON.stringify({ novelId: novelAId, agentId: "not-an-agent" }) }), status: 400 },
      { label: "DELETE 缺少 novelId", run: () => apiFetch("/yanfield/api/chat/sessions/" + encodeURIComponent(busyId), { method: "DELETE" }), status: 404 },
      { label: "DELETE 错误作品 novelId", run: () => apiFetch("/yanfield/api/chat/sessions/" + encodeURIComponent(busyId) + "?novelId=" + encodeURIComponent(novelBId), { method: "DELETE" }), status: 404 },
      { label: "旧错误路由 historyRows", run: () => apiFetch("/yanfield/api/chat/historyRows?bookId=" + encodeURIComponent(novelAId)), status: 404 },
      { label: "旧参数 bookId", run: () => apiFetch("/yanfield/api/chat/sessions?bookId=" + encodeURIComponent(novelAId)), status: 400 },
      { label: "POST 仅 bookId 不含 novelId", run: () => apiFetch("/yanfield/api/chat/sessions", { method: "POST", body: JSON.stringify({ bookId: novelAId, agentId: "supervisor" }) }), status: 400 },
      { label: "DELETE 使用 bookId 参数", run: () => apiFetch("/yanfield/api/chat/sessions/" + encodeURIComponent(busyId) + "?bookId=" + encodeURIComponent(novelAId), { method: "DELETE" }), status: 404 },
    ];
    for (const item of cases) {
      const response = await item.run();
      await response.text();
      errorPathLog.push({ label: item.label, status: response.status, expected: item.status });
      assert.equal(response.status, item.status, item.label + " 预期 HTTP " + item.status + "，实际 " + response.status);
    }
    const afterA = await readJson(await apiFetch("/yanfield/api/chat/sessions?novelId=" + encodeURIComponent(novelAId)));
    const afterB = await readJson(await apiFetch("/yanfield/api/chat/sessions?novelId=" + encodeURIComponent(novelBId)));
    assert.equal(afterA.status, 200);
    assert.equal(afterB.status, 200);
    assert.deepEqual(ownershipSnapshot(afterA.json), beforeSnapshotA, "错误路径后作品甲会话 ID 集合与归属必须保持不变");
    assert.deepEqual(ownershipSnapshot(afterB.json), beforeSnapshotB, "错误路径后作品乙会话 ID 集合与归属必须保持不变");
    assert.ok(afterA.json.items.every((item) => item.novelId === novelAId));
    assert.ok(afterB.json.items.every((item) => item.novelId === novelBId));
    assert.deepEqual([...afterA.json.items, ...afterB.json.items].map((item) => item.id).sort(), [...beforeA.json.items, ...beforeB.json.items].map((item) => item.id).sort(), "全部原始会话必须仍存在且无新增/丢失");
    console.log("[remediation-4a-int] error path HTTP log=" + JSON.stringify(errorPathLog));
    passes.push("I 明确错误路径状态码断言通过（" + errorPathLog.length + " 项，单列统计；原始会话与归属不变）");
  }

  assert.deepEqual(pageErrors, [], "页面不得出现未捕获异常：" + pageErrors.join(" | "));
  for (const item of passes) console.log("  ✓ " + item);
  console.log("[remediation-4a-int] ALL " + passes.length + " CHECKS PASSED");
} catch (error) {
  console.error("[remediation-4a-int] FAILED:", error);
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
  if (browserReport) {
    console.log("[remediation-4a-int] browser shutdown: graceful=" + browserReport.graceful + " exited=" + browserReport.exited);
    if (browserReport.exited !== true) cleanupErrors.push("浏览器子进程未在超时内退出（exited=" + String(browserReport.exited) + "）");
  }
  try {
    if (closeProxy) await withTimeout(closeProxy(), 5000, "关闭代理服务");
  } catch (error) {
    cleanupErrors.push("代理服务关闭失败：" + (error instanceof Error ? error.message : String(error)));
  }
  try {
    const exited = await stopOwnedChild(serverChild);
    if (!exited) cleanupErrors.push("独立版服务未在超时内退出");
  } catch (error) {
    cleanupErrors.push("独立版服务关闭失败：" + (error instanceof Error ? error.message : String(error)));
  }
  try {
    const report = await removeTempDir(tmpDir);
    console.log("[remediation-4a-int] temp dir removed: attempts=" + report.attempts + " retries=" + report.retries);
  } catch (error) {
    cleanupErrors.push("临时目录清理失败：" + (error instanceof Error ? error.message : String(error)));
  }
  if (cleanupErrors.length > 0) {
    for (const message of cleanupErrors) console.error("[remediation-4a-int] CLEANUP ERROR:", message);
    if (!process.exitCode) process.exitCode = 1;
  }
}
