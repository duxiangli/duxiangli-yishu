/**
 * 阶段 4b-2 真实浏览器专项回归（Edge headless + CDP，零外网、零真实数据库）：
 *  - 使用生产 EditorialOptionsPopover / AgentReview 与真实 React 渲染；
 *  - 覆盖编审浮层定位、禁用、退出动画、Shadow DOM、键盘与生命周期（01-12）；
 *  - 覆盖审阅导航映射、手动批改、多章节循环、精确滚动与隔离（13-24）；
 *  - 所有几何坐标与命中均来自真实 DOM；不依赖固定 sleep 决定时序。
 */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const abs = (rel) => path.join(root, rel);
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-remediation-4b2-ui-"));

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

async function terminateOwnedChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return true;
  try {
    child.kill();
  } catch {
    /* 进程可能已退出，继续等待确认 */
  }
  if (await waitForChildExit(child, 4000)) return true;
  try {
    child.kill("SIGKILL");
  } catch {
    /* 进程可能已退出，继续等待确认 */
  }
  return waitForChildExit(child, 2000);
}

async function removeTempDir(dir) {
  const resolved = path.resolve(dir);
  const tmpRoot = path.resolve(os.tmpdir());
  if (!resolved.startsWith(tmpRoot + path.sep) || !path.basename(resolved).startsWith("yanfield-remediation-4b2-ui-")) {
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
  let lastError = null;
  for (const headless of ["--headless=new", "--headless"]) {
    const child = spawn(executable, [headless, ...args], { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
    try {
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
      return { child, pageWsUrl: page.webSocketDebuggerUrl };
    } catch (error) {
      lastError = error;
      const cleaned = await terminateOwnedChild(child);
      if (!cleaned) throw new Error("浏览器启动失败且自有子进程清理失败：" + (error?.message ?? String(error)));
    }
  }
  throw lastError ?? new Error("浏览器启动失败");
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
  socket.addEventListener("error", () => rejectPending("CDP 连接错误"));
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

async function shutdownBrowser(handle, connection) {
  if (!handle) return { graceful: false, exited: true };
  let graceful = false;
  if (connection) {
    try {
      await connection.send("Browser.close", {}, 3000);
      graceful = true;
    } catch (error) {
      console.error("[remediation-4b2-ui] Browser.close 未完成：" + (error instanceof Error ? error.message : String(error)));
    }
    try {
      await connection.close();
    } catch {
      /* 连接关闭失败由子进程退出兜底 */
    }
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
      await delay(50);
    }
    throw new Error(label + " 超时（" + ms + "ms），最后状态：" + JSON.stringify(last));
  })();
}

/* ------------------------------ 页面夹具源码 ------------------------------ */

const harnessSource = `
import * as React from "react";
import { createRoot } from "react-dom/client";
import { EditorialOptionsPopover } from "@/components/ai/EditorialOptionsPopover";
import { AgentReview } from "@/components/editor/AgentReview";
import { useAgentReview } from "@/components/editor/use-agent-review";
import { setYanfieldPortal } from "@/lib/ui/portal";
import { installAppLocaleBridge, setAppLocale } from "@/lib/i18n/app-locale";

installAppLocaleBridge();
const api = (window.__4b2 = {});

const nativeRaf = window.requestAnimationFrame.bind(window);
const nativeCancelRaf = window.cancelAnimationFrame.bind(window);
const rafState = { hold: false, next: 1, entries: new Map() };
window.requestAnimationFrame = (callback) => {
  if (!rafState.hold) return nativeRaf(callback);
  const id = -rafState.next;
  rafState.next += 1;
  rafState.entries.set(id, callback);
  return id;
};
window.cancelAnimationFrame = (id) => {
  if (id < 0 && rafState.entries.has(id)) {
    rafState.entries.delete(id);
    return;
  }
  nativeCancelRaf(id);
};
api.raf = {
  hold() { rafState.hold = true; return true; },
  release() {
    rafState.hold = false;
    const callbacks = [...rafState.entries.values()];
    rafState.entries.clear();
    for (const callback of callbacks) callback(performance.now());
    return callbacks.length;
  },
  pending() { return rafState.entries.size; },
};

const json = (body, status) => new Response(JSON.stringify(body), {
  status: status || 200,
  headers: { "content-type": "application/json" },
});
const makeGate = () => { let resolve; let reject; const promise = new Promise((res, rej) => { resolve = res; reject = rej; }); return { promise, resolve, reject }; };
const net = (window.__net = {
  gates: [],
  calls: [],
  applies: [],
  rejects: [],
  failApply: false,
  failReject: false,
  networkFail: false,
  holding: { apply: false, reject: false },
  held: [],
  lockItems: [],
  reset() {
    this.gates = [];
    this.calls = [];
    this.applies = [];
    this.rejects = [];
    this.failApply = false;
    this.failReject = false;
    this.networkFail = false;
    this.holding = { apply: false, reject: false };
    this.held = [];
    this.lockItems = [];
    return true;
  },
});
// 生命周期夹具专用 run 仓库：apply / reject 必须按实际选择更新 change.state，未提交章节保持 pending。
const runStore = (window.__runs = {
  map: new Map(),
  set(run) { this.map.set(run.id, run); return true; },
  get(id) { return this.map.get(id) || null; },
  clear() { this.map.clear(); return true; },
});
const bumpStamp = (value) => new Date(Date.parse(value || "2026-01-01T00:00:00.000Z") + 1000).toISOString();
// 受控在途：请求先被登记并挂起，释放时才决定成功 / 失败 / 网络异常，用于验证提交期间的输入保护。
const maybeHold = (kind, respond) => {
  if (!net.holding[kind]) return respond();
  return new Promise((resolve, reject) => {
    net.held.push({
      kind,
      run: () => {
        try {
          Promise.resolve(respond()).then(resolve, reject);
        } catch (error) {
          reject(error);
        }
      },
    });
  });
};
api.net = {
  hold(kind) { net.holding[kind] = true; return true; },
  release(kind) {
    net.holding[kind] = false;
    const picked = net.held.filter((entry) => entry.kind === kind);
    net.held = net.held.filter((entry) => entry.kind !== kind);
    for (const entry of picked) entry.run();
    return picked.length;
  },
  heldCount() { return net.held.length; },
  state() {
    return {
      applies: net.applies.length,
      rejects: net.rejects.length,
      held: net.held.length,
      failApply: net.failApply,
      failReject: net.failReject,
      networkFail: net.networkFail,
    };
  },
};
window.fetch = (input, init) => {
  const options = init || {};
  const raw = typeof input === "string" ? input : (input && input.url) || "";
  const u = new URL(raw, window.location.href);
  const pathname = u.pathname.startsWith("/yanfield/") ? u.pathname.slice("/yanfield".length) : u.pathname;
  const method = String(options.method || (input && input.method) || "GET").toUpperCase();
  let parsedBody = null;
  try { parsedBody = options.body ? JSON.parse(String(options.body)) : null; } catch { parsedBody = null; }
  net.calls.push({ method, path: pathname + u.search, body: parsedBody });
  const applyMatch = pathname.match(/^\\/api\\/ai\\/agent\\/([^/]+)\\/apply$/);
  if (method === "POST" && applyMatch) {
    net.applies.push({ path: pathname, body: parsedBody });
    return maybeHold("apply", () => {
      if (net.networkFail) return Promise.reject(new TypeError("Failed to fetch"));
      if (net.failApply) return Promise.resolve(json({ error: "模拟提交失败" }, 500));
      const stored = runStore.get(applyMatch[1]);
      if (!stored) {
        const current = api.agentRun ? api.agentRun() : null;
        return Promise.resolve(json(current || {}));
      }
      const picked = new Set(((parsedBody && parsedBody.selections) || []).map((item) => item && item.id));
      const next = {
        ...stored,
        updatedAt: bumpStamp(stored.updatedAt),
        changes: stored.changes.map((change) => (picked.has(change.id)
          ? { ...change, state: "applied", saved: { content: (change.after && change.after.content) || "" } }
          : change)),
      };
      runStore.set(next);
      return Promise.resolve(json(next));
    });
  }
  if (method === "GET" && /^\\/api\\/ai\\/agent\\/[^/]+$/.test(pathname)) {
    const runId = pathname.split("/").pop();
    const current = runStore.get(runId) || (api.agentRun ? api.agentRun() : null);
    if (current) return Promise.resolve(json(current));
    return Promise.resolve(json({}));
  }
  const rejectMatch = pathname.match(/^\\/api\\/ai\\/agent\\/([^/]+)$/);
  if (method === "PATCH" && rejectMatch) {
    if (parsedBody && parsedBody.op === "reject") {
      net.rejects.push({ path: pathname, body: parsedBody });
      return maybeHold("reject", () => {
        if (net.networkFail) return Promise.reject(new TypeError("Failed to fetch"));
        if (net.failReject) return Promise.resolve(json({ error: "模拟还原失败" }, 500));
        const stored = runStore.get(rejectMatch[1]);
        if (!stored) return Promise.resolve(json({ ok: true }));
        const next = {
          ...stored,
          updatedAt: bumpStamp(stored.updatedAt),
          changes: stored.changes.map((change) => (change.id === parsedBody.changeId ? { ...change, state: "reverted" } : change)),
        };
        runStore.set(next);
        return Promise.resolve(json(next));
      });
    }
    return Promise.resolve(json({ ok: true }));
  }
  if (method === "GET" && /^\\/api\\/chapters\\/[^/]+\\/locks$/.test(pathname)) return Promise.resolve(json({ items: net.lockItems }));
  if (method === "PATCH" || method === "POST" || method === "DELETE") return Promise.resolve(json({ ok: true }));
  return Promise.resolve(json({}));
};

/* ---------- Shadow DOM 编审浮层宿主 ---------- */
const editorialHost = document.createElement("div");
editorialHost.id = "editorial-host";
editorialHost.style.cssText = "position:fixed;left:650px;top:150px;width:320px;height:410px;z-index:20;";
document.body.appendChild(editorialHost);
const editorialShadow = editorialHost.attachShadow({ mode: "open" });
const editorialLink = document.createElement("link");
editorialLink.rel = "stylesheet";
editorialLink.href = "/styles.css";
editorialLink.onload = () => { api.shadowStylesReady = true; };
editorialShadow.appendChild(editorialLink);
const editorialRoot = document.createElement("div");
editorialRoot.id = "editorial-root";
editorialRoot.style.cssText = "position:absolute;inset:0;";
editorialShadow.appendChild(editorialRoot);
const editorialPortal = document.createElement("div");
editorialPortal.id = "editorial-portal";
editorialPortal.style.cssText = "position:absolute;left:0;top:0;width:0;height:0;overflow:visible;";
editorialShadow.appendChild(editorialPortal);
const shadowOutside = document.createElement("button");
shadowOutside.type = "button";
shadowOutside.id = "shadow-outside";
shadowOutside.textContent = "in-shadow-outside";
shadowOutside.style.cssText = "position:fixed;left:18px;top:18px;z-index:5;";
editorialShadow.appendChild(shadowOutside);
const pageOutside = document.createElement("button");
pageOutside.type = "button";
pageOutside.id = "page-outside";
pageOutside.textContent = "page-outside";
pageOutside.style.cssText = "position:fixed;left:18px;top:64px;z-index:5;";
document.body.appendChild(pageOutside);
const pageTall = document.createElement("div");
pageTall.id = "page-tall";
pageTall.style.cssText = "position:absolute;left:0;top:0;width:8px;height:2200px;pointer-events:none;";
document.body.appendChild(pageTall);

const editorialInitial = { novelId: "n1", chapterId: "c1", enableBeatPlan: false, enableCritic: true, allowMcp: false, disabled: false, showPlaybook: true };
api.editorial = {};
function EditorialApp() {
  const [props, setProps] = React.useState(editorialInitial);
  const [corner, setCorner] = React.useState("bottom-right");
  const [mounted, setMounted] = React.useState(true);
  const [epoch, setEpoch] = React.useState(0);
  const propsRef = React.useRef(props);
  propsRef.current = props;
  const calls = React.useRef({ beat: 0, critic: 0, mcp: 0, playbook: 0 });
  const patch = (next) => setProps((prev) => ({ ...prev, ...next }));
  Object.assign(api.editorial, {
    set(next) { patch(next); return true; },
    state() { return propsRef.current; },
    calls() { return { ...calls.current }; },
    clearCalls() { calls.current = { beat: 0, critic: 0, mcp: 0, playbook: 0 }; return true; },
    setCorner(next) { setCorner(next); return true; },
    mount(next) { setMounted(true); return true; },
    unmount() { setMounted(false); return true; },
    reset() {
      calls.current = { beat: 0, critic: 0, mcp: 0, playbook: 0 };
      setProps(editorialInitial);
      setCorner("bottom-right");
      setMounted(true);
      setEpoch((value) => value + 1);
      return true;
    },
  });
  const justify = corner === "top-left" || corner === "bottom-left" ? "flex-start" : corner === "center" ? "center" : "flex-end";
  const align = corner === "top-left" || corner === "top-right" ? "flex-start" : corner === "center" ? "center" : "flex-end";
  return (
    <div style={{ width: "100%", height: "100%", display: "flex", justifyContent: justify, alignItems: align, padding: "10px", boxSizing: "border-box" }}>
      {mounted ? (
        <EditorialOptionsPopover
          key={epoch}
          novelId={props.novelId}
          chapterId={props.chapterId}
          enableBeatPlan={props.enableBeatPlan}
          onEnableBeatPlanChange={(next) => { calls.current.beat += 1; setProps((prev) => ({ ...prev, enableBeatPlan: next })); }}
          enableCritic={props.enableCritic}
          onEnableCriticChange={(next) => { calls.current.critic += 1; setProps((prev) => ({ ...prev, enableCritic: next })); }}
          allowMcp={props.allowMcp}
          onAllowMcpChange={(next) => { calls.current.mcp += 1; setProps((prev) => ({ ...prev, allowMcp: next })); }}
          onOpenPlaybook={props.showPlaybook ? () => { calls.current.playbook += 1; } : undefined}
          disabled={props.disabled}
        />
      ) : null}
    </div>
  );
}

/* ---------- AgentReview 宿主持久挂载点 ---------- */
const agentPortalHost = document.createElement("div");
agentPortalHost.id = "agent-portal-host";
agentPortalHost.style.cssText = "position:fixed;left:0;top:0;width:100vw;height:100vh;z-index:40;pointer-events:none;";
document.body.appendChild(agentPortalHost);
const portalStyle = document.createElement("style");
portalStyle.textContent = "#agent-portal-host > * { pointer-events: auto; }";
document.head.appendChild(portalStyle);
const agentFrame = document.createElement("div");
agentFrame.id = "agent-frame";
agentFrame.style.cssText = "position:fixed;left:0;top:0;width:100vw;height:100vh;z-index:10;";
const agentScroller = document.createElement("div");
agentScroller.id = "agent-scroller";
agentScroller.setAttribute("data-prose-scroll", "");
agentScroller.style.cssText = "position:absolute;inset:0;overflow-y:auto;overflow-x:hidden;";
const agentRoot = document.createElement("div");
agentRoot.id = "agent-root";
agentScroller.appendChild(agentRoot);
agentFrame.appendChild(agentScroller);
document.body.appendChild(agentFrame);
const otherScroller = document.createElement("div");
otherScroller.id = "other-scroller";
otherScroller.setAttribute("data-prose-scroll", "");
otherScroller.style.cssText = "position:fixed;left:0;top:0;width:120px;height:120px;overflow:auto;z-index:1;pointer-events:none;";
const otherInner = document.createElement("div");
otherInner.style.cssText = "width:100%;height:900px;";
otherScroller.appendChild(otherInner);
document.body.appendChild(otherScroller);

let agentRunRef = null;
api.agentRun = () => agentRunRef;
api.agent = {};
function AgentApp() {
  const [session, setSession] = React.useState({ key: 0, run: null, changeId: "", focus: undefined, mounted: false });
  const sessionRef = React.useRef(session);
  sessionRef.current = session;
  const closeCount = React.useRef(0);
  Object.assign(api.agent, {
    mount(input) {
      agentRunRef = input.run;
      setSession((prev) => ({ key: prev.key + 1, run: input.run, changeId: input.changeId, focus: input.focus, mounted: true }));
      return true;
    },
    setFocus(focus) { setSession((prev) => ({ ...prev, focus })); return true; },
    unmount() { setSession((prev) => ({ ...prev, mounted: false })); agentRunRef = null; return true; },
    state() { const s = sessionRef.current; return { key: s.key, mounted: s.mounted, hasRun: Boolean(s.run), closeCount: closeCount.current, focus: s.focus }; },
    closeCount() { return closeCount.current; },
    setTopPad(value) { agentRoot.style.setProperty("--yf-top-pad", value + "px"); return true; },
    setFrameWidth(px) { agentFrame.style.width = px ? px + "px" : "100vw"; return true; },
    setPanelWidth(px) { agentPortalHost.style.width = px ? px + "px" : "100vw"; window.dispatchEvent(new Event("resize")); return true; },
    resetOtherScroll() { otherScroller.scrollTop = 0; window.scrollTo(0, 0); return true; },
  });
  return session.mounted && session.run ? (
    <AgentReview
      key={session.key}
      initial={session.run}
      changeId={session.changeId}
      focus={session.focus}
      onClose={() => { closeCount.current += 1; }}
    />
  ) : null;
}

/* ---------- 生产 useAgentReview 生命周期宿主：真实关闭 / 卸载 / 重新打开 ---------- */
const lifecycleRoot = document.createElement("div");
lifecycleRoot.id = "lifecycle-root";
agentScroller.appendChild(lifecycleRoot);
api.lifecycle = {};
function LifecycleApp() {
  const [chapterId, setChapterId] = React.useState(null);
  const chapterRef = React.useRef(null);
  chapterRef.current = chapterId;
  const { review, closeReview } = useAgentReview({
    novelId: "novel-4b2",
    chapterId,
    currentChapterRef: chapterRef,
    isDesktop: true,
    flush: async () => {},
    actions: { refresh: async () => {} },
    setChapterId,
    setTab: () => {},
    setLeftOpen: () => {},
    dispatchNarrowDrawer: () => {},
    syncChapterRoute: () => {},
  });
  const reviewRef = React.useRef(review);
  reviewRef.current = review;
  const closeRef = React.useRef(closeReview);
  closeRef.current = closeReview;
  Object.assign(api.lifecycle, {
    open(input) {
      runStore.set(input.run);
      window.dispatchEvent(new CustomEvent("yanfield:agent-review", { detail: { run: input.run, changeId: input.changeId, focus: input.focus } }));
      return true;
    },
    close() { closeRef.current(); return true; },
    state() {
      const current = reviewRef.current;
      return {
        mounted: Boolean(current),
        changeId: current ? current.changeId : null,
        runId: current ? current.run.id : null,
        chapterId: chapterRef.current,
        changes: current ? current.run.changes.map((change) => ({ id: change.id, state: change.state })) : [],
      };
    },
  });
  return review ? (
    <AgentReview
      key={review.run.id + ":" + review.changeId}
      initial={review.run}
      changeId={review.changeId}
      focus={review.focus}
      onClose={() => closeRef.current()}
    />
  ) : <div data-testid="lifecycle-closed" />;
}

api.activate = (mode) => {
  if (mode === "editorial") {
    editorialHost.style.display = "block";
    agentFrame.style.display = "none";
    otherScroller.style.display = "none";
    setYanfieldPortal(editorialPortal);
  } else {
    editorialHost.style.display = "none";
    agentFrame.style.display = "block";
    otherScroller.style.display = "block";
    setYanfieldPortal(agentPortalHost);
  }
  return true;
};
api.editorial.hostRect = (rect) => {
  if (rect.left !== undefined) editorialHost.style.left = rect.left + "px";
  if (rect.top !== undefined) editorialHost.style.top = rect.top + "px";
  if (rect.width !== undefined) editorialHost.style.width = rect.width + "px";
  if (rect.height !== undefined) editorialHost.style.height = rect.height + "px";
  return true;
};
api.editorial.hostPosition = (position) => { editorialHost.style.position = position; return true; };
api.setLocale = (locale) => { setAppLocale(locale); return true; };
api.setDark = (on) => {
  document.documentElement.classList.toggle("dark", on);
  document.body.classList.toggle("yf-app", on);
  if (on) document.body.setAttribute("data-theme", "dark");
  else document.body.removeAttribute("data-theme");
  return true;
};

const eroot = createRoot(editorialRoot);
eroot.render(<EditorialApp />);
const aroot = createRoot(agentRoot);
aroot.render(<AgentApp />);
const lroot = createRoot(lifecycleRoot);
lroot.render(<LifecycleApp />);
api.ready = true;
`;

const passes = [];
const failures = [];
let browserHandle = null;
let cdp = null;
let staticServer = null;
let closeServer = null;
const pageErrors = [];
const consoleErrors = [];

let evaluate;
let waitPage;
let flushFrames;
let mouseClick;
let clickExpr;
let pressKey;
let clickElement;
let setViewport;
let setMedia;

async function evalPage(expression, awaitPromise = true) {
  const res = await cdp.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise });
  if (res.exceptionDetails) {
    throw new Error("页面求值异常：" + (res.exceptionDetails.exception?.description ?? res.exceptionDetails.text));
  }
  return res.result.value;
}

const ONLY_SCENARIO = process.env.AUDIT_4B2_ONLY || "";
const BASELINE_REF = process.env.AUDIT_4B2_BASELINE_REF || "";
async function runScenario(name, fn) {
  if (ONLY_SCENARIO && !ONLY_SCENARIO.split(",").some((prefix) => name.startsWith(prefix))) return;
  try {
    const detail = await fn();
    passes.push(name);
    console.log("  ✓ " + name + (detail ? " · " + JSON.stringify(detail) : ""));
  } catch (error) {
    failures.push({ name, message: error instanceof Error ? error.stack || error.message : String(error) });
    console.error("  ✗ " + name + " · " + (error instanceof Error ? error.message : String(error)));
  }
}

/* ------------------------------ 页面侧查询表达式 ------------------------------ */

const SHADOW = "document.querySelector('#editorial-host').shadowRoot";
const TRIGGER_EXPR = `(${SHADOW}.querySelector('button[aria-label="编审选项"]') || ${SHADOW}.querySelector('button[aria-haspopup="dialog"]'))`;
const PANEL_EXPR = `(${SHADOW}.querySelector('[data-yf-editorial-panel]') || ${SHADOW}.querySelector('[role="dialog"][aria-label="编审选项"]'))`;

async function editorialReset(scenario, props = {}) {
  await evalPage(`(() => {
    window.__4b2.activate("editorial");
    window.__4b2.editorial.reset();
    window.__4b2.editorial.hostRect({ left: 650, top: 150, width: 320, height: 410 });
    window.__4b2.editorial.hostPosition("fixed");
    window.__4b2.editorial.set(${JSON.stringify(props)});
    window.__4b2.setLocale("zh");
    window.__4b2.setDark(false);
    window.scrollTo(0, 0);
    return true;
  })()`);
  await flushFrames(2);
  await waitPage(`!!(${TRIGGER_EXPR})`, scenario + " 编审触发按钮挂载", 5000);
}

async function openEditorialPanel(scenario) {
  await clickElement(TRIGGER_EXPR, scenario + " 打开的编审触发按钮");
  await waitPage(`(() => {
    const p = ${PANEL_EXPR};
    if (!p) return false;
    const overlay = p.getAttribute("data-yf-motion-state");
    const r = p.getBoundingClientRect();
    return overlay === "open" && r.width > 0 && r.height > 0;
  })()`, scenario + " 编审浮层展开", 5000);
}

async function waitEditorialClosed(scenario) {
  await waitPage(`!${PANEL_EXPR}`, scenario + " 编审浮层卸载完成", 5000);
}

async function panelGeometry() {
  return evalPage(`(() => {
    const host = document.querySelector('#editorial-host').getBoundingClientRect();
    const panel = ${PANEL_EXPR};
    const pr = panel ? panel.getBoundingClientRect() : null;
    return {
      viewport: { w: window.innerWidth, h: window.innerHeight },
      host: { left: host.left, top: host.top, right: host.right, bottom: host.bottom, width: host.width, height: host.height },
      panel: pr ? { left: pr.left, top: pr.top, right: pr.right, bottom: pr.bottom, width: pr.width, height: pr.height } : null,
      motion: panel ? panel.getAttribute("data-yf-motion-state") : null,
      side: panel ? panel.getAttribute("data-yf-editorial-side") : null,
    };
  })()`);
}

/* ------------------------------ AgentReview 夹具 ------------------------------ */

const REVIEW_ISO = "2026-01-01T00:00:00.000Z";

function buildParagraphs(count, transform) {
  const items = [];
  for (let index = 0; index < count; index += 1) {
    const base = "第" + String(index + 1).padStart(2, "0") + "段：标记" + index + "号原文，山雨落在青石板上，檐下灯火摇动，旧书页被风翻到下一页。";
    items.push(transform ? transform(index, base) : base);
  }
  return items;
}

function toHtml(paragraphs) {
  return paragraphs.map((text) => "<p>" + text + "</p>").join("\n");
}

function makeRun({ id = "run-4b2", novelId = "novel-4b2", changes, textPatches = [], textPatchMerged }) {
  return {
    id,
    novelId,
    chapterId: "chapter-1",
    request: "审阅测试",
    status: "ready",
    summary: "",
    error: "",
    steps: [],
    changes,
    references: [],
    usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
    model: "test-model",
    provider: "test-provider",
    preview: "",
    createdAt: REVIEW_ISO,
    updatedAt: REVIEW_ISO,
    textPatches,
    ...(textPatchMerged === undefined ? {} : { textPatchMerged }),
  };
}

function makeSingleFixture({
  paragraphs = 45,
  edits = [[4, "标记4号原文", "标记4号修订"], [29, "标记29号原文", "标记29号修订"]],
  patchReasons = ["第一处修订原因", "第二处修订原因"],
} = {}) {
  const beforeParas = buildParagraphs(paragraphs);
  const afterParas = beforeParas.slice();
  for (const [index, from, to] of edits) afterParas[index] = afterParas[index].replace(from, to);
  const beforeHtml = toHtml(beforeParas);
  const afterHtml = toHtml(afterParas);
  const textPatches = edits.map(([index, from, to], idx) => ({
    chapterId: "chapter-1",
    paragraphIndex: index + 1,
    anchorQuote: from,
    replacementText: to,
    reason: patchReasons[idx] ?? "修订原因",
    lockConflict: false,
  }));
  const change = {
    kind: "chapter",
    id: "change-4b2",
    targetId: null,
    appliedId: "chapter-1",
    title: "第一章 听雨",
    reason: "测试审阅",
    state: "pending",
    before: { content: beforeHtml, title: "第一章 听雨" },
    after: { content: afterHtml, title: "第一章 听雨" },
  };
  return { run: makeRun({ changes: [change], textPatches }), changeId: change.id };
}

function makeMultiChapterFixture() {
  const makeSection = (seed, count) => {
    const beforeParas = buildParagraphs(count, (index, base) => "卷" + seed + "第" + String(index + 1).padStart(2, "0") + "段：" + base);
    const afterParas = beforeParas.slice();
    const edits = [[1, "山雨落在", "细雨落在"], [count - 2, "旧书页被风", "旧纸页被风"]];
    for (const [index, from, to] of edits) afterParas[index] = afterParas[index].replace(from, to);
    return { before: toHtml(beforeParas), after: toHtml(afterParas) };
  };
  const sections = [
    { id: "ch-a", title: "第一章 甲卷", ...makeSection("A", 6) },
    { id: "ch-b", title: "第二章 乙卷", ...makeSection("B", 6) },
    { id: "ch-c", title: "第三章 丙卷", ...makeSection("C", 6) },
  ];
  const change = {
    kind: "chapter",
    id: "batch-4b2",
    targetId: null,
    title: "整卷批量修订",
    reason: "批量测试",
    state: "pending",
    before: null,
    after: { content: "" },
    chapterBatch: {
      volumeId: "vol-1",
      orderBefore: [],
      orderAfter: [],
      titles: {},
      entries: sections.map((section) => ({
        before: { id: section.id, title: section.title, content: section.before },
        after: { title: section.title, content: section.after },
      })),
    },
  };
  const textPatches = [
    { chapterId: "ch-a", anchorQuote: "山雨落在", replacementText: "细雨落在", reason: "卷甲修补", lockConflict: false },
  ];
  return { run: makeRun({ changes: [change], textPatches }), changeId: change.id };
}

function makeTwoIndependentChapterFixture(initialChangeId = "change-two") {
  const buildChapter = (seed, id, title) => {
    const beforeParas = buildParagraphs(6, (index, base) => "卷" + seed + "第" + String(index + 1).padStart(2, "0") + "段：" + base);
    const afterParas = beforeParas.slice();
    const edits = [[1, "标记1号原文", "标记1号修订"], [4, "标记4号原文", "标记4号修订"]];
    for (const [index, from, to] of edits) afterParas[index] = afterParas[index].replace(from, to);
    return { id, title, before: toHtml(beforeParas), after: toHtml(afterParas) };
  };
  const first = buildChapter("A", "chapter-1", "第一章 甲卷");
  const second = buildChapter("B", "chapter-2", "第二章 乙卷");
  const makeChange = (chapter, id) => ({
    kind: "chapter",
    id,
    targetId: null,
    appliedId: chapter.id,
    title: chapter.title,
    reason: "独立章节测试",
    state: "pending",
    before: { content: chapter.before, title: chapter.title },
    after: { content: chapter.after, title: chapter.title },
  });
  const textPatches = [
    { chapterId: "chapter-1", paragraphIndex: 2, anchorQuote: "标记1号原文", replacementText: "标记1号修订", reason: "独立一甲", lockConflict: false },
    { chapterId: "chapter-1", paragraphIndex: 5, anchorQuote: "标记4号原文", replacementText: "标记4号修订", reason: "独立一乙", lockConflict: false },
    { chapterId: "chapter-2", paragraphIndex: 2, anchorQuote: "标记1号原文", replacementText: "标记1号修订", reason: "独立二甲", lockConflict: false },
    { chapterId: "chapter-2", paragraphIndex: 5, anchorQuote: "标记4号原文", replacementText: "标记4号修订", reason: "独立二乙", lockConflict: false },
  ];
  return { run: makeRun({ changes: [makeChange(first, "change-one"), makeChange(second, "change-two")], textPatches }), changeId: initialChangeId };
}

async function agentActivateAndReset(scenario) {
  await evalPage(`(() => {
    window.__4b2.activate("agent");
    window.__4b2.agent.unmount();
    window.__4b2.agent.setTopPad(0);
    window.__4b2.agent.setFrameWidth(0);
    window.__4b2.agent.setPanelWidth(0);
    window.__4b2.agent.resetOtherScroll();
    const scroller = document.querySelector('#agent-scroller');
    scroller.scrollTop = 0;
    scroller.__calls = [];
    window.__net.applies = [];
    return true;
  })()`);
  await flushFrames(2);
}

async function agentMount(scenario, fixture, options = {}) {
  await agentActivateAndReset(scenario);
  await evalPage(`(() => {
    window.__4b2.agent.setTopPad(${options.topPad ?? 0});
    ${options.frameWidth ? `window.__4b2.agent.setFrameWidth(${options.frameWidth});` : ""}
    ${options.panelWidth ? `window.__4b2.agent.setPanelWidth(${options.panelWidth});` : ""}
    window.__4b2.agent.mount(${JSON.stringify({ run: fixture.run, changeId: fixture.changeId, focus: options.focus })});
    return true;
  })()`);
  await waitPage(`!!document.querySelector('[data-testid="agent-inline-review"]')`, scenario + " AgentReview 挂载", 6000);
  await flushFrames(2);
}

/* ---------- 生产 useAgentReview 生命周期夹具（49-58） ---------- */

const LIFECYCLE_RUN_ID = "run-4b2-life";
const GUARD_CANCEL = "返回处理";
const GUARD_KEEP = "仅提交本章并保留其他章节编辑";
const GUARD_DISCARD = "放弃其他章节编辑并提交本章";
const GUARD_KEEP_REJECT = "仅还原当前章节并保留其他章节编辑";
const GUARD_DISCARD_REJECT = "放弃其他章节编辑并还原当前章节";
const MANUAL_TEXTAREA = `document.querySelector('[data-testid="agent-inline-review"] textarea[aria-label="微调上下文段落"]')`;
const ADD_AFTER_TEXTAREA = `document.querySelector('[data-testid="agent-inline-review"] textarea[aria-label="段后新增段落"]')`;
const INLINE_TEXTAREA = `document.querySelector('[data-testid="agent-inline-review"] textarea[aria-label="原地微调修订稿"]')`;

function makeLifecycleFixture(initialChangeId = "change-one", overrides = {}) {
  const fixture = makeTwoIndependentChapterFixture(initialChangeId);
  fixture.run = {
    ...fixture.run,
    id: overrides.runId ?? LIFECYCLE_RUN_ID,
    ...(overrides.novelId ? { novelId: overrides.novelId } : {}),
  };
  return fixture;
}

// R5 场景使用独立 runId，避免生产 commitAgent 的 inFlight 锁跨场景污染。
function makeR5Fixture(tag, initialChangeId = "change-one") {
  return makeLifecycleFixture(initialChangeId, { runId: "run-4b2-life-" + tag });
}

async function lifecycleOpen(scenario, fixture, options = {}) {
  await agentActivateAndReset(scenario);
  await evalPage(`window.__4b2.lifecycle.close()`);
  await waitPage(`!document.querySelector('[data-testid="agent-inline-review"]')`, scenario + " 生命周期审阅清理", 6000);
  // 先释放上一场景可能遗留的受控在途请求，避免生产 commitAgent 的 inFlight 锁残留污染下一场景。
  await evalPage(`(() => { window.__4b2.net.release("apply"); window.__4b2.net.release("reject"); return true; })()`);
  await flushFrames(2);
  await evalPage(`(() => {
    const host = document.querySelector('#agent-portal-host');
    if (host) host.style.width = '100vw';
    const frame = document.querySelector('#agent-frame');
    if (frame) frame.style.width = '100vw';
    window.dispatchEvent(new Event('resize'));
    window.__runs.clear();
    window.__net.reset();
    ${options.setup ?? ""}
    window.__4b2.lifecycle.open(${JSON.stringify({ run: fixture.run, changeId: fixture.changeId, focus: options.focus })});
    return true;
  })()`);
  await waitPage(`!!document.querySelector('[data-testid="agent-inline-review"]')`, scenario + " 生命周期审阅挂载", 8000);
  await waitPage(`document.querySelector('[data-testid="agent-inline-review"]').getAttribute('data-touch-mode') === "false"`, scenario + " 恢复桌面模式", 6000);
  await flushFrames(2);
}

async function lifecycleReopen(scenario, fixture, options = {}) {
  await evalPage(`(() => {
    window.__4b2.lifecycle.open(${JSON.stringify({ run: fixture.run, changeId: fixture.changeId, focus: options.focus })});
    return true;
  })()`);
  await waitPage(`!!document.querySelector('[data-testid="agent-inline-review"]')`, scenario + " 重新打开审阅", 8000);
  await flushFrames(2);
}

async function lifecycleClose(scenario) {
  await evalPage(`window.__4b2.lifecycle.close()`);
  await waitPage(`!document.querySelector('[data-testid="agent-inline-review"]')`, scenario + " 审阅组件真实卸载", 6000);
}

async function lifecycleState() {
  return evalPage(`window.__4b2.lifecycle.state()`);
}

async function storedRun(runId) {
  return evalPage(`window.__runs.get(${JSON.stringify(runId)})`);
}

async function crossScopeSnapshot() {
  return evalPage(`(() => {
    const rootEl = document.querySelector('[data-testid="agent-inline-review"]');
    const guard = document.querySelector('[data-testid="agent-cross-scope-guard"]');
    return {
      mounted: !!rootEl,
      guard: !!guard,
      guardText: guard ? (guard.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 240) : null,
      applies: window.__net.applies.length,
      lastApply: window.__net.applies.length ? window.__net.applies[window.__net.applies.length - 1] : null,
      lifecycle: window.__4b2.lifecycle.state(),
      title: rootEl ? ((rootEl.querySelector('.truncate') || {}).textContent || '').trim() : null,
    };
  })()`);
}

async function clickGuardButton(label) {
  await clickElement(`(() => { const guard = document.querySelector('[data-testid="agent-cross-scope-guard"]'); if (!guard) return null; return [...guard.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === ${JSON.stringify(label)}) || null; })()`, "跨章节确认按钮：" + label);
}

async function reviewContextBlockText(blockIndex) {
  return evalPage(`(() => { const block = document.querySelector('[data-testid="agent-inline-review"] [data-context-block-index="${blockIndex}"]'); return block ? (block.textContent || '') : ''; })()`);
}

async function addAfterEditorValue() {
  return evalPage(`(() => { const ta = document.querySelector('[data-testid="agent-inline-review"] textarea[aria-label="段后新增段落"]'); return ta ? ta.value : null; })()`);
}

async function startInlineUnitEdit(unitIndex) {
  await clickElement(`(() => { const rootEl = document.querySelector('[data-testid="agent-inline-review"]'); const item = rootEl ? rootEl.querySelector('[data-change-index="${unitIndex}"]') : null; return item ? [...item.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === '微调') || null : null; })()`, "AI 原地微调入口 " + unitIndex);
  await waitPage(`!!document.querySelector('[data-testid="agent-inline-review"] textarea[aria-label="原地微调修订稿"]')`, "AI 原地微调输入框出现", 5000);
}

async function setInlineEditorValue(nextText) {
  await evalPage(`(() => {
    const ta = document.querySelector('[data-testid="agent-inline-review"] textarea[aria-label="原地微调修订稿"]');
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(ta, ${JSON.stringify(nextText)});
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await waitPage(`document.querySelector('[data-testid="agent-inline-review"] textarea[aria-label="原地微调修订稿"]').value === ${JSON.stringify(nextText)}`, "AI 原地微调内容写入", 5000);
}

async function inlineEditorValue() {
  return evalPage(`(() => { const ta = document.querySelector('[data-testid="agent-inline-review"] textarea[aria-label="原地微调修订稿"]'); return ta ? ta.value : null; })()`);
}

async function chooseUnit(unitIndex, label) {
  await clickElement(`(() => { const rootEl = document.querySelector('[data-testid="agent-inline-review"]'); const item = rootEl ? rootEl.querySelector('[data-change-index="${unitIndex}"]') : null; return item ? [...item.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === ${JSON.stringify(label)}) || null : null; })()`, "修订选择 " + unitIndex + " " + label);
  await flushFrames(2);
}

async function createSelectionMarkup(blockIndex) {
  await scrollToContextBlock(blockIndex);
  const info = await evalPage(`(() => {
    const rootEl = document.querySelector('[data-testid="agent-inline-review"]');
    const block = rootEl ? rootEl.querySelector('[data-context-block-index="${blockIndex}"]') : null;
    if (!block) return { ok: false };
    const plain = block.querySelector('[data-seg-type="plain"]');
    if (!plain || !plain.firstChild) return { ok: false };
    const textNode = plain.firstChild;
    const length = textNode.textContent.length;
    const range = document.createRange();
    range.setStart(textNode, Math.max(0, length - 18));
    range.setEnd(textNode, Math.max(1, length - 14));
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    const p = block.querySelector('p');
    p.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    return { ok: true, selected: String(sel) };
  })()`);
  assert.equal(info.ok, true, "应能在上下文段落创建选区");
  await waitPage(`!!document.querySelector('[data-testid="agent-inline-review"] [data-markup-toolbar]')`, "划词工具栏出现", 5000);
  await clickElement(`(() => { const bar = document.querySelector('[data-testid="agent-inline-review"] [data-markup-toolbar]'); return bar ? [...bar.querySelectorAll('button')].find((b) => (b.textContent || '').includes('划线删除')) || null : null; })()`, "划线删除");
  await waitPage(`!!document.querySelector('[data-testid="agent-inline-review"] [data-markup-op]')`, "划词批改生成", 5000);
  return info;
}

/* ---------- R5：受控在途、失败注入与真实输入保护 ---------- */

function makeLockFixture() {
  return [{
    id: "lock-4b2",
    novelId: "novel-4b2",
    chapterId: "chapter-1",
    status: "active",
    quote: "标记0号原文",
    chapterHash: "hash-4b2",
    prefix: "",
    ambiguous: false,
    suffix: "",
    startOffset: -1,
    endOffset: -1,
    quoteHash: "quote-hash-4b2",
    createdAt: REVIEW_ISO,
    updatedAt: REVIEW_ISO,
    paragraphIndex: 1,
    occurrenceIndex: 0,
  }];
}

async function netState() {
  return evalPage(`window.__4b2.net.state()`);
}

async function holdNet(kind) {
  await evalPage(`window.__4b2.net.hold(${JSON.stringify(kind)})`);
}

async function releaseNet(kind) {
  return evalPage(`window.__4b2.net.release(${JSON.stringify(kind)})`);
}

async function waitHeld(label) {
  await waitPage(`window.__4b2.net.heldCount() >= 1`, label + " 请求进入在途", 8000);
}

async function setNetFlag(name, value) {
  await evalPage(`window.__net[${JSON.stringify(name)}] = ${JSON.stringify(value)}; true`);
}

async function rejectsSnapshot() {
  return evalPage(`window.__net.rejects`);
}

async function guardPanelText() {
  return evalPage(`(() => { const guard = document.querySelector('[data-testid="agent-cross-scope-guard"]'); return guard ? (guard.textContent || '').replace(/\\s+/g, ' ').trim() : null; })()`);
}

async function guardButtonLabels() {
  return evalPage(`(() => { const guard = document.querySelector('[data-testid="agent-cross-scope-guard"]'); return guard ? [...guard.querySelectorAll('button')].map((b) => (b.textContent || '').trim()) : []; })()`);
}

async function clickRejectAllButton() {
  await clickElement(`(() => { const rootEl = document.querySelector('[data-testid="agent-inline-review"]'); if (!rootEl) return null; return [...rootEl.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === '全部还原') || null; })()`, "全部还原");
}

// 真实坐标点击：不做 disabled 校验，用于验证在途期间重复点击不得重复提交。
async function rawClickByText(text, label) {
  const rect = await evalPage(`(() => {
    const rootEl = document.querySelector('[data-testid="agent-inline-review"]');
    if (!rootEl) return null;
    const el = [...rootEl.querySelectorAll('button')].find((b) => (b.textContent || '').replace(/\\s+/g, '').includes(${JSON.stringify(text)}));
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, disabled: !!el.disabled };
  })()`);
  if (!rect) throw new Error(label + " 按钮不存在");
  await mouseClick(rect.x, rect.y);
  await flushFrames(2);
  return rect;
}

// 真实 CDP 输入：先真实点击聚焦，再用 Input.insertText 写入，不经过 React 受控值。
async function insertTextIntoEditor(selectorExpr, text, label) {
  const before = await evalPage(`(() => {
    const el = ${selectorExpr};
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, value: el.value, disabled: !!el.disabled, readOnly: !!el.readOnly };
  })()`);
  if (!before) throw new Error(label + " 输入框不存在");
  await mouseClick(before.x, before.y);
  await cdp.send("Input.insertText", { text });
  await flushFrames(2);
  const after = await evalPage(`(() => { const el = ${selectorExpr}; return el ? { value: el.value, disabled: !!el.disabled, readOnly: !!el.readOnly } : null; })()`);
  return { before, after };
}

async function pressCtrlEnter() {
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, modifiers: 2 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, modifiers: 2 });
  await flushFrames(2);
}

async function waitReviewAlert(label) {
  await waitPage(`!!document.querySelector('[data-testid="agent-inline-review"] [role="alert"]')`, label, 6000);
  return evalPage(`(() => { const el = document.querySelector('[data-testid="agent-inline-review"] [role="alert"]'); return el ? (el.textContent || '') : null; })()`);
}

async function reviewNavLabel() {
  return evalPage(`(() => {
    const rootEl = document.querySelector('[data-testid="agent-inline-review"]');
    if (!rootEl) return null;
    const spans = [...rootEl.querySelectorAll("span")].map((el) => (el.textContent || "").trim());
    const counter = spans.find((text) => /^\\d+\\/\\d+$/.test(text)) || null;
    const titleLine = spans.find((text) => text.includes("卷")) || null;
    const prev = [...rootEl.querySelectorAll("button")].find((b) => (b.textContent || "").includes("上一处"));
    const next = [...rootEl.querySelectorAll("button")].find((b) => (b.textContent || "").includes("下一处"));
    const locate = [...rootEl.querySelectorAll("button")].find((b) => (b.textContent || "").includes("定位改动"));
    const stops = [...rootEl.querySelectorAll("[data-review-stop]")].map((el) => ({
      stop: el.getAttribute("data-review-stop"),
      changeIndex: el.getAttribute("data-change-index"),
      contextIndex: el.getAttribute("data-context-block-index"),
    }));
    return { counter, next: Boolean(next), prev: Boolean(prev), locate: Boolean(locate), stops, titleLine };
  })()`);
}

async function reviewScrollGeometry(slotOverride) {
  return evalPage(`(() => {
    const rootEl = document.querySelector('[data-testid="agent-inline-review"]');
    const scroller = document.querySelector('#agent-scroller');
    const toolbar = rootEl ? rootEl.querySelector('.sticky') : null;
    const activeIndex = rootEl ? (() => {
      const counter = [...rootEl.querySelectorAll('span')].map((el) => (el.textContent || '').trim()).find((text) => /^\\d+\\/\\d+$/.test(text));
      return counter || null;
    })() : null;
    const targetSlot = ${slotOverride === undefined ? `(() => {
      if (activeIndex) {
        const parts = activeIndex.split('/');
        return parts[0] ? String(Number(parts[0]) - 1) : null;
      }
      const single = rootEl ? rootEl.querySelector('[data-review-stop]') : null;
      return single ? single.getAttribute('data-review-stop') : null;
    })()` : JSON.stringify(String(slotOverride))};
    const target = targetSlot !== null && rootEl ? rootEl.querySelector('[data-review-stop="' + targetSlot + '"]') : null;
    const sr = scroller ? scroller.getBoundingClientRect() : null;
    const tr = toolbar ? toolbar.getBoundingClientRect() : null;
    const gr = target ? target.getBoundingClientRect() : null;
    const rootRect = rootEl ? rootEl.getBoundingClientRect() : null;
    return {
      counter: activeIndex,
      scrollTop: scroller ? scroller.scrollTop : null,
      scroller: sr ? { left: sr.left, top: sr.top, right: sr.right, bottom: sr.bottom, width: sr.width, height: sr.height } : null,
      toolbar: tr ? { left: tr.left, top: tr.top, right: tr.right, bottom: tr.bottom, width: tr.width, height: tr.height } : null,
      target: gr ? { left: gr.left, top: gr.top, right: gr.right, bottom: gr.bottom, width: gr.width, height: gr.height } : null,
      root: rootRect ? { top: rootRect.top, height: rootRect.height } : null,
      overlap: tr && gr ? Math.max(0, Math.min(tr.bottom, gr.bottom) - Math.max(tr.top, gr.top)) : null,
      topGap: tr && gr ? gr.top - tr.bottom : null,
      windowScrollY: window.scrollY,
      otherScrollTop: document.querySelector('#other-scroller') ? document.querySelector('#other-scroller').scrollTop : null,
    };
  })()`);
}

async function clickReviewButton(text) {
  await clickElement(`(() => { const rootEl = document.querySelector('[data-testid="agent-inline-review"]'); if (!rootEl) return null; return [...rootEl.querySelectorAll('button')].find((b) => (b.textContent || '').replace(/\\s+/g, '').includes(${JSON.stringify(text)})) || null; })()`, "审阅按钮：" + text);
}

async function setReviewFocus(focus) {
  await evalPage(`window.__4b2.agent.setFocus(${JSON.stringify(focus)}); true`);
}

async function waitReviewCounter(expected, label, ms = 6000) {
  const deadline = Date.now() + ms;
  let lastTexts = [];
  while (Date.now() < deadline) {
    const info = await evaluate(`(() => { const rootEl = document.querySelector('[data-testid="agent-inline-review"]'); if (!rootEl) return { ok: false, texts: [] }; const spans = [...rootEl.querySelectorAll("span")].map((el) => (el.textContent || "").trim()); return { ok: spans.some((text) => text === ${JSON.stringify(expected)}), texts: spans.filter((text) => /\\/\\d/.test(text)).slice(0, 6), title: (rootEl.querySelector(".truncate") || {}).textContent || "" }; })()`);
    lastTexts = info;
    if (info && info.ok) return;
    await delay(50);
  }
  throw new Error(label + " 期望计数 " + expected + " 超时（" + ms + "ms），最后状态：" + JSON.stringify(lastTexts));
}

async function waitScrollSettled(slot, label, ms = 6000) {
  const probe = `(() => {
    const rootEl = document.querySelector('[data-testid="agent-inline-review"]');
    const scroller = document.querySelector('#agent-scroller');
    const toolbar = rootEl ? rootEl.querySelector('.sticky') : null;
    const target = rootEl ? rootEl.querySelector('[data-review-stop="${slot}"]') : null;
    if (!rootEl || !scroller || !toolbar || !target) return { visible: false };
    const tr = target.getBoundingClientRect();
    const sr = scroller.getBoundingClientRect();
    const br = toolbar.getBoundingClientRect();
    return { visible: tr.top < sr.bottom && tr.bottom > sr.top, top: tr.top, toolbarBottom: br.bottom, scrollTop: scroller.scrollTop };
  })()`;
  const deadline = Date.now() + ms;
  let last = null;
  let stable = 0;
  while (Date.now() < deadline) {
    const current = await evaluate(probe);
    if (current && current.visible) {
      if (last && Math.abs(current.top - last.top) < 0.5 && Math.abs(current.scrollTop - last.scrollTop) < 0.5) {
        stable += 1;
        if (stable >= 2) return current;
      } else {
        stable = 0;
      }
      last = current;
    } else {
      last = null;
      stable = 0;
    }
    await delay(50);
  }
  throw new Error(label + " 滚动未稳定（" + ms + "ms），最后状态：" + JSON.stringify(last));
}

async function waitTargetAligned(slot, label, ms = 6000) {
  const probe = `(() => {
    const rootEl = document.querySelector('[data-testid="agent-inline-review"]');
    const scroller = document.querySelector('#agent-scroller');
    const toolbar = rootEl ? rootEl.querySelector('.sticky') : null;
    const target = rootEl ? rootEl.querySelector('[data-review-stop="${slot}"]') : null;
    if (!rootEl || !scroller || !toolbar) return { valid: false, reason: 'missing-root' };
    if (!target) return { valid: false, reason: 'missing-target', stops: [...rootEl.querySelectorAll('[data-review-stop]')].map((el) => el.getAttribute('data-review-stop')) };
    const tr = target.getBoundingClientRect();
    const br = toolbar.getBoundingClientRect();
    const sr = scroller.getBoundingClientRect();
    return { valid: tr.top >= br.bottom - 0.5 && tr.top < sr.bottom - 8 && tr.bottom > sr.top, top: tr.top, bottom: tr.bottom, toolbarBottom: br.bottom, scrollerBottom: sr.bottom, scrollTop: scroller.scrollTop };
  })()`;
  const deadline = Date.now() + ms;
  let last = null;
  let stable = 0;
  while (Date.now() < deadline) {
    const current = await evaluate(probe);
    last = current;
    if (current && current.valid) {
      if (last && Math.abs(current.top - last.top) < 0.5 && Math.abs(current.scrollTop - last.scrollTop) < 0.5) {
        stable += 1;
        if (stable >= 2) return current;
      } else {
        stable = 0;
      }
    } else {
      stable = 0;
    }
    await delay(50);
  }
  throw new Error(label + " 滚动未稳定（" + ms + "ms），最后状态：" + JSON.stringify(last));
}

async function manualEditBlockViaTextarea(blockIndex, nextText) {
  const blockExpr = `document.querySelector('[data-testid="agent-inline-review"] [data-context-block-index="${blockIndex}"]')`;
  const paragraphExpr = `document.querySelector('[data-testid="agent-inline-review"] [data-context-block-index="${blockIndex}"] p')`;
  await waitPage(`!!${paragraphExpr}`, "上下文段落出现 " + blockIndex, 5000);
  await evalPage(`(() => { const block = ${blockExpr}; if (block) block.scrollIntoView({ block: 'center' }); return true; })()`);
  await flushFrames(3);
  const rect = await evalPage(`(() => { const p = ${paragraphExpr}; const r = p.getBoundingClientRect(); return { x: r.left + Math.min(40, Math.max(10, r.width / 2)), y: r.top + r.height / 2 }; })()`);
  await mouseClick(rect.x, rect.y);
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: rect.x, y: rect.y, button: "left", clickCount: 2 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: rect.x, y: rect.y, button: "left", clickCount: 2 });
  await waitPage(`!!document.querySelector('[data-testid="agent-inline-review"] textarea[aria-label="微调上下文段落"]')`, "手动微调输入框出现", 5000);
  await evalPage(`(() => {
    const ta = document.querySelector('[data-testid="agent-inline-review"] textarea[aria-label="微调上下文段落"]');
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(ta, ${JSON.stringify(nextText)});
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await waitPage(`document.querySelector('[data-testid="agent-inline-review"] textarea[aria-label="微调上下文段落"]').value === ${JSON.stringify(nextText)}`, "手动微调内容写入", 5000);
  await clickElement(`(() => { const rootEl = document.querySelector('[data-testid="agent-inline-review"]'); const wrap = rootEl.querySelector('[data-context-block-index="${blockIndex}"]'); return wrap ? [...wrap.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === '完成') || null : null; })()`, "完成手动微调");
  await waitPage(`!document.querySelector('[data-testid="agent-inline-review"] textarea[aria-label="微调上下文段落"]')`, "手动微调提交", 5000);
}

async function scrollToContextBlock(blockIndex) {
  const blockExpr = `document.querySelector('[data-testid="agent-inline-review"] [data-context-block-index="${blockIndex}"]')`;
  await waitPage(`!!${blockExpr}`, "上下文段落出现 " + blockIndex, 5000);
  await flushFrames(2);
  await evalPage(`(() => {
    const block = ${blockExpr};
    if (!block) return true;
    block.scrollIntoView({ block: "center" });
    const scroller = block.closest("[data-prose-scroll]");
    const rootEl = document.querySelector('[data-testid="agent-inline-review"]');
    const bar = rootEl ? rootEl.querySelector(".sticky") : null;
    if (scroller && bar) {
      const br = bar.getBoundingClientRect();
      const r = block.getBoundingClientRect();
      if (r.top < br.bottom + 12) {
        scroller.scrollTop = Math.max(0, scroller.scrollTop - (br.bottom + 12 - r.top));
      }
    }
    return true;
  })()`);
  await flushFrames(3);
}

async function openManualBlockEditor(blockIndex) {
  await scrollToContextBlock(blockIndex);
  const paragraphExpr = `document.querySelector('[data-testid="agent-inline-review"] [data-context-block-index="${blockIndex}"] p')`;
  const rect = await evalPage(`(() => { const p = ${paragraphExpr}; const r = p.getBoundingClientRect(); return { x: r.left + Math.min(40, Math.max(10, r.width / 2)), y: r.top + r.height / 2 }; })()`);
  await mouseClick(rect.x, rect.y);
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: rect.x, y: rect.y, button: "left", clickCount: 2 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: rect.x, y: rect.y, button: "left", clickCount: 2 });
  await waitPage(`!!document.querySelector('[data-testid="agent-inline-review"] textarea[aria-label="微调上下文段落"]')`, "手动微调输入框出现", 5000);
}

async function setManualTextareaValue(nextText) {
  await evalPage(`(() => {
    const ta = document.querySelector('[data-testid="agent-inline-review"] textarea[aria-label="微调上下文段落"]');
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(ta, ${JSON.stringify(nextText)});
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await waitPage(`document.querySelector('[data-testid="agent-inline-review"] textarea[aria-label="微调上下文段落"]').value === ${JSON.stringify(nextText)}`, "手动微调内容写入", 5000);
}

async function openAddAfterEditor(blockIndex) {
  await scrollToContextBlock(blockIndex);
  await clickElement(`(() => { const block = document.querySelector('[data-testid="agent-inline-review"] [data-context-block-index="${blockIndex}"]'); return block ? [...block.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === '段后加段') || null : null; })()`, "段后加段 " + blockIndex);
  await waitPage(`!!document.querySelector('[data-testid="agent-inline-review"] textarea[aria-label="段后新增段落"]')`, "段后新增输入框出现", 5000);
}

async function setAddAfterValue(nextText) {
  await evalPage(`(() => {
    const ta = document.querySelector('[data-testid="agent-inline-review"] textarea[aria-label="段后新增段落"]');
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(ta, ${JSON.stringify(nextText)});
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await waitPage(`document.querySelector('[data-testid="agent-inline-review"] textarea[aria-label="段后新增段落"]').value === ${JSON.stringify(nextText)}`, "段后新增内容写入", 5000);
}

async function scopeTitle() {
  return evalPage(`(() => { const node = document.querySelector('[data-testid="agent-inline-review"] .truncate'); return node ? (node.textContent || '').trim() : null; })()`);
}

async function waitScopeTitle(target, label, ms = 6000) {
  await waitPage(`(() => { const node = document.querySelector('[data-testid="agent-inline-review"] .truncate'); return !!node && (node.textContent || '').includes(${JSON.stringify(target)}); })()`, label + " 期望章节 " + target, ms);
}

async function navigateUntilScope(target, buttonText, label) {
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const title = await scopeTitle();
    if (title && title.includes(target)) return title;
    await clickReviewButton(buttonText);
    await flushFrames(2);
  }
  throw new Error(label + " 未到达章节 " + target + "，最后章节：" + JSON.stringify(await scopeTitle()));
}

async function manualEditorValue() {
  return evalPage(`(() => { const ta = document.querySelector('[data-testid="agent-inline-review"] textarea[aria-label="微调上下文段落"]'); return ta ? ta.value : null; })()`);
}

async function clickManualEditorAction(blockIndex, label) {
  const targetExpr = `(() => { const block = document.querySelector('[data-testid="agent-inline-review"] [data-context-block-index="${blockIndex}"]'); return block ? [...block.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === ${JSON.stringify(label)}) || null : null; })()`;
  // 真实几何：先把操作按钮滚到粘性工具栏下方，避免点击落在工具栏图例上。
  await evalPage(`(() => {
    const el = ${targetExpr};
    if (!el) return false;
    const scroller = el.closest('[data-prose-scroll]');
    const rootEl = document.querySelector('[data-testid="agent-inline-review"]');
    const bar = rootEl ? rootEl.querySelector('.sticky') : null;
    if (scroller && bar) {
      const br = bar.getBoundingClientRect();
      const sr = scroller.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      if (r.top < br.bottom + 12 || r.bottom > sr.bottom - 8) el.scrollIntoView({ block: 'center' });
    } else if (el.scrollIntoView) {
      el.scrollIntoView({ block: 'center' });
    }
    return true;
  })()`);
  await flushFrames(2);
  await clickElement(targetExpr, "手动编辑操作 " + label);
}

async function clickManualEditorActionUntil(blockIndex, label, condition, description) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await clickManualEditorAction(blockIndex, label);
    // 真实点击后先让浏览器完成输入框失焦/焦点事件，再检查 DOM；不使用固定 sleep。
    await evalPage("document.activeElement ? document.activeElement.tagName : null");
    await flushFrames(2);
    if (await evaluate(condition)) return;
    if (attempt === 2) throw new Error(description + " 未生效");
  }
}

// 手动批改块的有效文本：重新打开编辑框读取真实草稿值后取消，避免 diff 片段化导致文本断言失真。
async function manualBlockEffectiveText(blockIndex) {
  await openManualBlockEditor(blockIndex);
  const value = await manualEditorValue();
  await clickManualEditorAction(blockIndex, "取消");
  await waitPage(`!document.querySelector('[data-testid="agent-inline-review"] textarea[aria-label="微调上下文段落"]')`, "取消手动编辑", 5000);
  return value;
}

async function clickFinishButton() {
  await clickElement(`(() => { const rootEl = document.querySelector('[data-testid="agent-inline-review"]'); if (!rootEl) return null; return [...rootEl.querySelectorAll('button')].find((b) => ['确认审阅结果', '全部保留', '应用此项'].some((label) => (b.textContent || '').includes(label))) || null; })()`, "提交审阅结果");
}

async function waitApplyRequest(label = "apply 请求") {
  await waitPage(`window.__net.applies.length >= 1`, label, 6000);
  return evalPage(`window.__net.applies[window.__net.applies.length - 1]`);
}

async function manualBlockRect(blockIndex) {
  return evalPage(`(() => {
    const scroller = document.querySelector('#agent-scroller');
    const block = document.querySelector('[data-testid="agent-inline-review"] [data-context-block-index="${blockIndex}"]');
    const ta = document.querySelector('[data-testid="agent-inline-review"] textarea[aria-label="微调上下文段落"]');
    const p = block ? block.querySelector('p') : null;
    const rect = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height }; };
    return {
      scrollTop: scroller ? scroller.scrollTop : null,
      viewport: { width: window.innerWidth, height: window.innerHeight },
      block: rect(block), paragraph: rect(p), textarea: rect(ta),
      focused: !!ta && document.activeElement === ta,
      taRows: ta ? ta.rows : null,
    };
  })()`);
}

async function manualToggleDelete(blockIndex) {
  await scrollToContextBlock(blockIndex);
  await clickElement(`(() => { const block = document.querySelector('[data-testid="agent-inline-review"] [data-context-block-index="${blockIndex}"]'); return block ? [...block.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === '删此段') || null : null; })()`, "删此段 " + blockIndex);
  await waitPage(`(() => { const block = document.querySelector('[data-testid="agent-inline-review"] [data-context-block-index="${blockIndex}"]'); return !!block && (block.textContent || '').includes('已标记删段'); })()`, "手动删除标记生效", 5000);
}

async function manualRestoreDeletedBlock(blockIndex) {
  await scrollToContextBlock(blockIndex);
  await clickElement(`(() => { const block = document.querySelector('[data-testid="agent-inline-review"] [data-context-block-index="${blockIndex}"]'); return block ? [...block.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === '还原') || null : null; })()`, "还原删段 " + blockIndex);
  await waitPage(`(() => { const block = document.querySelector('[data-testid="agent-inline-review"] [data-context-block-index="${blockIndex}"]'); return !!block && !(block.textContent || '').includes('已标记删段'); })()`, "删段还原生效", 5000);
}

async function manualInsertAfter(blockIndex, text) {
  await scrollToContextBlock(blockIndex);
  await clickElement(`(() => { const block = document.querySelector('[data-testid="agent-inline-review"] [data-context-block-index="${blockIndex}"]'); return block ? [...block.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === '段后加段') || null : null; })()`, "段后加段 " + blockIndex);
  await waitPage(`!!document.querySelector('[data-testid="agent-inline-review"] textarea[aria-label="段后新增段落"]')`, "段后新增输入框出现", 5000);
  await evalPage(`(() => {
    const ta = document.querySelector('[data-testid="agent-inline-review"] textarea[aria-label="段后新增段落"]');
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(ta, ${JSON.stringify(text)});
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await waitPage(`document.querySelector('[data-testid="agent-inline-review"] textarea[aria-label="段后新增段落"]').value === ${JSON.stringify(text)}`, "新增段落内容写入", 5000);
  await evalPage(`(() => {
    const ta = document.querySelector('[data-testid="agent-inline-review"] textarea[aria-label="段后新增段落"]');
    const wrap = ta ? ta.closest('[data-context-block-index]') : null;
    const btn = wrap ? [...wrap.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === '添加段落') : null;
    if (btn) btn.scrollIntoView({ block: 'center' });
    return true;
  })()`);
  await flushFrames(2);
  await clickElement(`(() => { const ta = document.querySelector('[data-testid="agent-inline-review"] textarea[aria-label="段后新增段落"]'); if (!ta) return null; const wrap = ta.closest('[data-context-block-index]'); return wrap ? [...wrap.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === '添加段落') || null : null; })()`, "添加段落提交");
  await waitPage(`!document.querySelector('[data-testid="agent-inline-review"] textarea[aria-label="段后新增段落"]')`, "新增段落提交完成", 5000);
  await waitPage(`(() => { const block = document.querySelector('[data-testid="agent-inline-review"] [data-context-block-index="${blockIndex}"]'); return !!block && (block.textContent || '').includes(${JSON.stringify(text)}); })()`, "新增段落显示", 5000);
}

async function waitCounterChange(previous, label, ms = 5000) {
  const deadline = Date.now() + ms;
  let last = null;
  while (Date.now() < deadline) {
    const info = await reviewNavLabel();
    last = info ? info.counter : null;
    if (last && last !== previous) return last;
    await delay(40);
  }
  throw new Error(label + " 计数未变化（仍为 " + previous + "）");
}

/* ---------- 4b-3：英文环境、暗色与窄屏辅助 ---------- */

const EN_GUARD = {
  promptSubmit: "Other chapters have unsubmitted edits. Only confirmed revisions in this chapter will be saved.",
  promptReject: "Other chapters have unsubmitted edits. Reverting this chapter will discard all its revisions and restore the original text.",
  cancel: "Go back",
  keepSubmit: "Submit this chapter and keep other edits",
  discardSubmit: "Discard other edits and submit this chapter",
  keepReject: "Revert this chapter and keep other edits",
  discardReject: "Discard other edits and revert this chapter",
  descCancel: "Go back without submitting. All edits will be kept.",
  descKeepReject: "Revert this chapter and keep other edits. Only revisions in this chapter will be discarded.",
  descKeepSubmit: "Submit this chapter and keep other edits. Only revisions in this chapter will be submitted.",
  descCannotKeep: "This action ends the review. Go back and review the other chapters first to keep your edits.",
  descDiscardReject: "Discard the edits listed above and revert all revisions in this chapter.",
  descDiscardSubmit: "Discard the edits listed above and submit revisions in this chapter only.",
  noticeSubmit: "Chapter submitted. Your edits to other chapters are still available for review.",
  noticeProcessed: "Review complete for this chapter. Your edits to other chapters are still available for review.",
};

const ZH_GUARD_SYSTEM_COPY = [
  "返回处理",
  "仅提交本章并保留其他章节编辑",
  "放弃其他章节编辑并提交本章",
  "仅还原当前章节并保留其他章节编辑",
  "放弃其他章节编辑并还原当前章节",
  "其他章节仍有未提交的编辑",
  "手动批改与删段",
  "未完成的手动编辑",
  "本次操作会结束本轮审阅",
];

async function setAppLocale4b3(locale) {
  await evalPage(`window.__4b2.setLocale(${JSON.stringify(locale)}); true`);
  await flushFrames(2);
}

async function setDark4b3(on) {
  await evalPage(`window.__4b2.setDark(${JSON.stringify(Boolean(on))}); true`);
  await flushFrames(2);
}

async function clickFinishButtonEn() {
  await clickElement(`(() => {
    const rootEl = document.querySelector('[data-testid="agent-inline-review"]');
    if (!rootEl) return null;
    return [...rootEl.querySelectorAll('button')].find((b) => ['Confirm review', 'Keep all', 'Apply this item'].some((label) => (b.textContent || '').includes(label))) || null;
  })()`, "提交审阅结果 (EN)");
}

async function clickRejectAllButtonEn() {
  await clickElement(`(() => {
    const rootEl = document.querySelector('[data-testid="agent-inline-review"]');
    if (!rootEl) return null;
    return [...rootEl.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === 'Revert all') || null;
  })()`, "全部还原 (EN)");
}

async function waitReviewNotice4b3(label) {
  await waitPage(`!!document.querySelector('[data-testid="agent-review-notice"]')`, label, 6000);
  return evalPage(`(() => { const el = document.querySelector('[data-testid="agent-review-notice"]'); return el ? (el.textContent || '').trim() : null; })()`);
}

function assertNoChineseGuardCopy(text, label) {
  for (const zh of ZH_GUARD_SYSTEM_COPY) {
    assert.equal(text.includes(zh), false, `${label} 不得残留中文系统文案「${zh}」：${text}`);
  }
}

async function restore4b3Environment() {
  try {
    await evalPage(`(() => {
      if (window.__4b2 && window.__4b2.lifecycle) window.__4b2.lifecycle.close();
      if (window.__4b2 && window.__4b2.net) {
        window.__4b2.net.release("apply");
        window.__4b2.net.release("reject");
      }
      window.__4b2.setLocale("zh");
      window.__4b2.setDark(false);
      const host = document.querySelector('#agent-portal-host');
      if (host) host.style.width = '100vw';
      const frame = document.querySelector('#agent-frame');
      if (frame) frame.style.width = '100vw';
      window.dispatchEvent(new Event('resize'));
      return true;
    })()`);
    await flushFrames(2);
  } catch (error) {
    console.error("[remediation-4b2-ui] restore4b3Environment failed: " + (error instanceof Error ? error.message : String(error)));
  }
}

/* ------------------------------ 主流程 ------------------------------ */

try {
  const build = await esbuild.build({
    stdin: { contents: harnessSource, resolveDir: root, loader: "tsx", sourcefile: "remediation-4b2-ui-harness.tsx" },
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
    plugins: BASELINE_REF ? [{
      name: "isolated-baseline-agent-review",
      setup(build) {
        build.onLoad({ filter: /src[\\/]yanfield[\\/]components[\\/]editor[\\/]AgentReview\.tsx$/ }, () => ({
          contents: execFileSync("git", ["show", `${BASELINE_REF}:src/yanfield/components/editor/AgentReview.tsx`], { cwd: root, encoding: "utf8", maxBuffer: 4 * 1024 * 1024 }),
          loader: "tsx",
        }));
      },
    }] : [],
    write: false,
    logLevel: "silent",
  });
  const bundleJs = build.outputFiles[0].text;
  const stylesCss = fs.readFileSync(abs("client/styles.generated.css"), "utf8");
  const html = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>4b2 harness</title><link rel="stylesheet" href="/styles.css"><style>html,body{min-height:100%;margin:0;padding:0}#root{min-height:100%}</style></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>`;
  staticServer = http.createServer((req, res) => {
    if (req.url === "/" || req.url === "/index.html") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(html);
    } else if (req.url === "/styles.css") {
      res.writeHead(200, { "content-type": "text/css; charset=utf-8" });
      res.end(stylesCss);
    } else if (req.url === "/bundle.js") {
      res.writeHead(200, { "content-type": "application/javascript; charset=utf-8" });
      res.end(bundleJs);
    } else {
      res.writeHead(404);
      res.end("not found");
    }
  });
  await new Promise((resolve) => staticServer.listen(0, "127.0.0.1", resolve));
  const port = staticServer.address().port;
  closeServer = () => new Promise((resolve) => {
    staticServer.close(() => resolve());
    staticServer.closeAllConnections?.();
  });

  const executable = findChromium();
  assert.ok(executable, "未找到本机 Edge/Chrome");
  browserHandle = await launchChromium(executable, path.join(tmpDir, "chrome-profile"));
  cdp = await connectCdp(browserHandle.pageWsUrl);
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  cdp.on("Runtime.exceptionThrown", (params) => {
    pageErrors.push(params.exceptionDetails?.exception?.description ?? params.exceptionDetails?.text ?? "unknown");
  });
  cdp.on("Runtime.consoleAPICalled", (params) => {
    if (params.type !== "error" && params.type !== "warning") return;
    const text = (params.args || []).map((arg) => arg.value ?? arg.description ?? "").join(" ");
    if (text) consoleErrors.push(text.slice(0, 500));
  });
  const versionInfo = await cdp.send("Browser.getVersion");
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await cdp.send("Page.navigate", { url: "http://127.0.0.1:" + port + "/" }, 45000);

  evaluate = (expression, awaitPromise = true) => evalPage(expression, awaitPromise);
  waitPage = (expression, label, ms = 8000) => pollUntil(() => evaluate(expression), Boolean, ms, label);
  flushFrames = async (count = 2) => {
    await evaluate(`new Promise((resolve) => {
      let left = ${Math.max(1, count)};
      const step = () => { left -= 1; if (left <= 0) resolve(true); else requestAnimationFrame(step); };
      requestAnimationFrame(step);
    })`);
  };
  mouseClick = async (x, y) => {
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
  };
  clickElement = async (expression, label) => {
    const probe = `(() => {
      const el = ${expression};
      if (!el) return { ok: false, state: 'missing' };
      if (el.disabled) return { ok: false, state: 'disabled' };
      const r = el.getBoundingClientRect();
      if (!(r.width > 0 && r.height > 0)) return { ok: false, state: 'size' };
      if (r.left < 0 || r.top < 0 || r.right > window.innerWidth || r.bottom > window.innerHeight) return { ok: false, state: 'viewport', rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom } };
      const overlay = el.closest('[data-yf-overlay]');
      if (overlay && overlay.getAttribute('data-yf-motion-state') && overlay.getAttribute('data-yf-motion-state') !== 'open') return { ok: false, state: 'motion' };
      let cursor = el;
      while (cursor) {
        const anims = cursor.getAnimations ? cursor.getAnimations() : [];
        if (anims.some((a) => a.playState === 'running')) return { ok: false, state: 'animation' };
        cursor = cursor.parentElement;
      }
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      const hit = document.elementFromPoint(x, y);
      const hitOk = hit ? (hit === el || el.contains(hit) || (hit.shadowRoot ? hit === el : false)) : false;
      const shadowHit = hit && hit.shadowRoot && hit.shadowRoot.elementFromPoint(x, y);
      const finalHit = shadowHit || hit;
      if (!finalHit || !(finalHit === el || el.contains(finalHit))) return { ok: false, state: "hit", hitTag: finalHit ? finalHit.tagName : null, hitText: finalHit ? (finalHit.textContent || "").trim().slice(0, 24) : null, rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom }, hitRect: finalHit ? (() => { const hr = finalHit.getBoundingClientRect(); return { left: hr.left, top: hr.top, right: hr.right, bottom: hr.bottom }; })() : null, scrollTop: document.querySelector("#agent-scroller") ? document.querySelector("#agent-scroller").scrollTop : null };
      return { ok: true, x, y, w: r.width, h: r.height };
    })()`;
    let last = null;
    const deadline = Date.now() + 6000;
    while (Date.now() < deadline) {
      last = await evaluate(probe);
      if (last && last.ok) {
        const next = await evaluate(probe);
        if (next && next.ok && next.x === last.x && next.y === last.y && next.w === last.w && next.h === last.h) {
          await mouseClick(next.x, next.y);
          return next;
        }
      }
      await delay(50);
    }
    throw new Error("点击目标未稳定可点：" + label + " · " + JSON.stringify(last));
  };
  clickExpr = async (expression, label) => clickElement(expression, label || expression);
  pressKey = async (key, code, vk) => {
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
  };
  setMedia = async (features) => {
    await cdp.send("Emulation.setEmulatedMedia", { features: features || [] });
  };

  await waitPage(`!!(window.__4b2 && window.__4b2.ready && window.__4b2.editorial && window.__4b2.agent)`, "4b2 夹具挂载", 10000);
  await waitPage(`window.__4b2.shadowStylesReady === true`, "Shadow DOM 样式加载", 8000);
  await waitPage(`window.innerWidth === 1280 && window.innerHeight === 800`, "视口固定 1280×800", 5000);
  console.log("[remediation-4b2-ui] browser=" + executable + " product=" + versionInfo.product + " revision=" + versionInfo.revision + " viewport=" + await evaluate(`window.innerWidth + "x" + window.innerHeight`));

  /* ============ 编审选项浮层 01-12 ============ */

  await runScenario("01 编审浮层正常打开及关闭", async () => {
    await editorialReset("01");
    await openEditorialPanel("01");
    const info = await evalPage(`(() => {
      const panel = ${PANEL_EXPR};
      const boxes = panel ? panel.querySelectorAll('input[type="checkbox"]').length : -1;
      const playbook = panel ? Boolean([...panel.querySelectorAll('button')].find((b) => (b.textContent || '').includes('本书编审铁律'))) : false;
      const trigger = ${TRIGGER_EXPR};
      return { boxes, playbook, expanded: trigger ? trigger.getAttribute('aria-expanded') : null, label: trigger ? (trigger.textContent || '').trim() : '' };
    })()`);
    assert.equal(info.boxes, 3, "浮层应包含三个开关");
    assert.equal(info.playbook, true, "浮层应包含本书编审铁律入口");
    assert.equal(info.expanded, "true");
    assert.ok(info.label.includes("编审 · 1"), "初始激活数量应为 1（自动自检默认开启）");
    await clickElement(TRIGGER_EXPR, "再次点击编审触发按钮关闭");
    await waitEditorialClosed("01");
    const after = await evalPage(`(() => { const t = ${TRIGGER_EXPR}; return { expanded: t.getAttribute('aria-expanded'), text: (t.textContent || '').trim() }; })()`);
    assert.equal(after.expanded, "false");
    return { ...info, after };
  });

  await runScenario("02 三个开关独立切换与计数（含英文与暗色主题）", async () => {
    await editorialReset("02");
    await openEditorialPanel("02");
    const clickBox = async (index) => {
      await clickElement(`(() => { const panel = ${PANEL_EXPR}; return panel ? panel.querySelectorAll('input[type="checkbox"]')[${index}] : null; })()`, "开关 " + index);
      await flushFrames(2);
    };
    await clickBox(0);
    let state = await evalPage(`({ state: window.__4b2.editorial.state(), calls: window.__4b2.editorial.calls() })`);
    assert.equal(state.state.enableBeatPlan, true);
    assert.equal(state.calls.beat, 1);
    assert.equal(state.calls.critic, 0);
    await waitPage(`(${TRIGGER_EXPR}.textContent || '').includes('编审 · 2')`, "计数变为 2", 4000);
    await clickBox(1);
    state = await evalPage(`({ state: window.__4b2.editorial.state(), calls: window.__4b2.editorial.calls() })`);
    assert.equal(state.state.enableCritic, false);
    assert.equal(state.calls.critic, 1);
    assert.equal(state.calls.beat, 1);
    await waitPage(`(${TRIGGER_EXPR}.textContent || '').includes('编审 · 1')`, "计数变为 1", 4000);
    await clickBox(2);
    state = await evalPage(`({ state: window.__4b2.editorial.state(), calls: window.__4b2.editorial.calls() })`);
    assert.equal(state.state.allowMcp, true);
    assert.equal(state.calls.mcp, 1);
    await waitPage(`(${TRIGGER_EXPR}.textContent || '').includes('编审 · 2')`, "计数变为 2", 4000);
    await evalPage(`window.__4b2.setLocale("en"); window.__4b2.setDark(true); true`);
    await flushFrames(3);
    const themed = await evalPage(`(() => {
      const panel = ${PANEL_EXPR};
      const trigger = ${TRIGGER_EXPR};
      const label = trigger ? trigger.getAttribute('aria-label') : null;
      return { label, dark: document.documentElement.classList.contains('dark'), panelText: panel ? (panel.textContent || '') : '', visible: panel ? panel.getBoundingClientRect().width > 0 : false };
    })()`);
    assert.equal(themed.dark, true);
    assert.notEqual(themed.label, "编审选项", "英文环境下 aria-label 应切换");
    assert.equal(themed.panelText.includes("节拍规划"), false, "英文环境下不再显示中文开关标签");
    assert.equal(themed.visible, true);
    await evalPage(`window.__4b2.setLocale("zh"); window.__4b2.setDark(false); true`);
    await flushFrames(2);
    return { calls: state.calls, enLabel: themed.label, dark: themed.dark };
  });

  await runScenario("03 编审铁律入口只触发一次", async () => {
    await editorialReset("03");
    await openEditorialPanel("03");
    await evalPage(`(() => { const panel = ${PANEL_EXPR}; if (panel) { panel.style.setProperty('--yf-close-duration', '900ms'); } return true; })()`);
    const playbookExpr = `(() => { const panel = ${PANEL_EXPR}; return panel ? [...panel.querySelectorAll('button')].find((b) => (b.textContent || '').includes('本书编审铁律')) || null : null; })()`;
    await clickElement(playbookExpr, "本书编审铁律入口");
    await waitPage(`window.__4b2.editorial.calls().playbook === 1`, "铁律入口回调一次", 4000);
    await evaluate(`(() => { const panel = ${PANEL_EXPR}; if (panel) panel.getAnimations().forEach((a) => a.pause()); return true; })()`);
    await evaluate(`(() => { const panel = ${PANEL_EXPR}; const btn = panel ? [...panel.querySelectorAll('button')].find((b) => (b.textContent || '').trim().length > 0) : null; if (btn) btn.click(); return true; })()`);
    await evaluate(`(() => { const btn = ${playbookExpr}; if (btn) btn.click(); return true; })()`);
    await flushFrames(1);
    const calls = await evalPage(`window.__4b2.editorial.calls()`);
    assert.equal(calls.playbook, 1, "退出动画期间旧入口不得重复触发回调");
    await evaluate(`(() => { document.getAnimations().forEach((a) => { try { a.finish(); } catch {} }); return true; })()`);
    await waitEditorialClosed("03");
    return { playbookCalls: calls.playbook };
  });

  await runScenario("04 打开后 disabled=true 全部操作失效", async () => {
    await editorialReset("04");
    await openEditorialPanel("04");
    const before = await panelGeometry();
    const mcpBoxRect = await evalPage(`(() => { const panel = ${PANEL_EXPR}; const box = panel ? panel.querySelectorAll('input[type="checkbox"]')[2] : null; if (!box) return null; const r = box.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await evalPage(`window.__4b2.editorial.set({ disabled: true }); true`);
    await flushFrames(2);
    const disabledState = await evalPage(`(() => {
      const trigger = ${TRIGGER_EXPR};
      const panel = ${PANEL_EXPR};
      return {
        triggerDisabled: trigger ? trigger.disabled : null,
        panelPresent: Boolean(panel),
        motion: panel ? panel.getAttribute('data-yf-motion-state') : null,
        checkboxesDisabled: panel ? [...panel.querySelectorAll('input[type="checkbox"]')].every((el) => el.disabled) : null,
      };
    })()`);
    assert.equal(disabledState.triggerDisabled, true, "禁用后入口按钮必须禁用");
    assert.ok(disabledState.panelPresent === false || disabledState.motion === "closed", "打开时进入禁用应关闭浮层");
    assert.ok(disabledState.checkboxesDisabled === null || disabledState.checkboxesDisabled === true, "内部开关不得可操作");
    if (mcpBoxRect) {
      await mouseClick(mcpBoxRect.x, mcpBoxRect.y);
      await flushFrames(2);
    }
    const calls = await evalPage(`window.__4b2.editorial.calls()`);
    assert.equal(calls.mcp, 0, "disabled=true 后真实点击不得触发 mcp 回调");
    assert.equal(calls.beat, 0);
    assert.equal(calls.playbook, 0);
    await waitEditorialClosed("04");
    return { geometry: before, disabledState, calls };
  });

  await runScenario("05 退出动画期间禁止重复触发", async () => {
    await editorialReset("05");
    await openEditorialPanel("05");
    const playbookExpr = `(() => { const panel = ${PANEL_EXPR}; return panel ? [...panel.querySelectorAll('button')].find((b) => (b.textContent || '').includes('本书编审铁律')) || null : null; })()`;
    await evalPage(`(() => { const panel = ${PANEL_EXPR}; if (!panel) return false; const btn = [...panel.querySelectorAll('button')].find((b) => (b.textContent || '').includes('本书编审铁律')); if (!btn) return false; window.__exitAnim = panel.animate([{ opacity: 1 }, { opacity: 0.9 }], { duration: 60000 }); btn.click(); return true; })()`);
    await waitPage(`window.__4b2.editorial.calls().playbook === 1`, "第一次铁律回调", 4000);
    const exiting = await evalPage(`(() => { const panel = ${PANEL_EXPR}; return { present: Boolean(panel), motion: panel ? panel.getAttribute('data-yf-motion-state') : null, inert: panel ? panel.inert : null }; })()`);
    assert.equal(exiting.present, true, "退场动画期间节点应保留");
    assert.equal(exiting.motion, "closed", "退场动画状态应为 closed");
    await evaluate(`(() => { const panel = ${PANEL_EXPR}; const btn = panel ? [...panel.querySelectorAll('button')].find((b) => (b.textContent || '').includes('本书编审铁律')) : null; if (btn) btn.click(); const box = panel ? panel.querySelector('input[type="checkbox"]') : null; if (box) box.click(); return true; })()`);
    await flushFrames(1);
    const calls = await evalPage(`window.__4b2.editorial.calls()`);
    assert.equal(calls.playbook, 1, "退出动画期间不得再次触发铁律入口");
    assert.equal(calls.beat + calls.critic + calls.mcp, 0, "退出动画期间不得触发开关回调");
    await evalPage(`(() => { if (window.__exitAnim) { window.__exitAnim.cancel(); window.__exitAnim = null; } document.getAnimations().forEach((a) => { try { a.finish(); } catch {} }); return true; })()`);
    await waitEditorialClosed("05");
    return { exiting, calls };
  });

  await runScenario("06 Esc 关闭与键盘焦点", async () => {
    await editorialReset("06");
    await openEditorialPanel("06");
    await clickElement(`(() => { const panel = ${PANEL_EXPR}; return panel ? panel.querySelector('input[type="checkbox"]') : null; })()`, "聚焦浮层内开关");
    await flushFrames(2);
    await pressKey("Escape", "Escape", 27);
    await waitEditorialClosed("06");
    const focusState = await evalPage(`(() => {
      const host = document.querySelector('#editorial-host');
      const active = host.shadowRoot.activeElement;
      const trigger = ${TRIGGER_EXPR};
      return { activeIsTrigger: active === trigger, activeTag: active ? active.tagName : null, expanded: trigger ? trigger.getAttribute('aria-expanded') : null };
    })()`);
    assert.equal(focusState.expanded, "false");
    assert.equal(focusState.activeIsTrigger, true, "Esc 关闭后焦点应回到触发按钮");
    return focusState;
  });

  await runScenario("07 Shadow DOM 内部点击不误关", async () => {
    await editorialReset("07");
    await openEditorialPanel("07");
    const before = await evaluate(`window.__4b2.editorial.state()`);
    await clickElement(`(() => { const panel = ${PANEL_EXPR}; return panel ? panel.querySelectorAll('input[type="checkbox"]')[2] : null; })()`, "Shadow DOM 内部开关");
    await flushFrames(3);
    const after = await evalPage(`({ panelPresent: !!${PANEL_EXPR}, state: window.__4b2.editorial.state(), calls: window.__4b2.editorial.calls() })`);
    assert.equal(after.panelPresent, true, "Shadow DOM 内部点击不得误关浮层");
    assert.notEqual(after.state.allowMcp, before.allowMcp, "内部开关应正常切换");
    assert.equal(after.calls.mcp, 1);
    return { beforeMcp: before.allowMcp, afterMcp: after.state.allowMcp, panelPresent: after.panelPresent };
  });

  await runScenario("08 外部点击正常关闭", async () => {
    await editorialReset("08");
    await openEditorialPanel("08");
    await clickElement(`(${SHADOW}.querySelector('#shadow-outside') || null)`, "Shadow DOM 外部按钮");
    await waitEditorialClosed("08");
    await openEditorialPanel("08");
    await clickElement(`document.querySelector('#page-outside')`, "页面外部按钮");
    await waitEditorialClosed("08");
    return { shadowOutsideClosed: true, pageOutsideClosed: true };
  });

  await runScenario("09 切换章节及作品关闭", async () => {
    await editorialReset("09");
    await openEditorialPanel("09");
    await evalPage(`window.__4b2.editorial.set({ novelId: "n2" }); true`);
    await waitEditorialClosed("09");
    await openEditorialPanel("09");
    await evalPage(`window.__4b2.editorial.set({ chapterId: "c3" }); true`);
    await waitEditorialClosed("09");
    const state = await evalPage(`window.__4b2.editorial.state()`);
    assert.equal(state.novelId, "n2");
    assert.equal(state.chapterId, "c3");
    return state;
  });

  await runScenario("10 宿主右下角定位不得越界", async () => {
    await editorialReset("10");
    await evalPage(`window.__4b2.editorial.hostRect({ left: 650, top: 150, width: 320, height: 410 }); window.__4b2.editorial.setCorner("bottom-right"); true`);
    await flushFrames(2);
    await openEditorialPanel("10");
    const geo = await panelGeometry();
    assert.ok(geo.panel, "浮层应存在");
    assert.ok(geo.panel.left >= geo.host.left - 0.5, "浮层不得越过宿主左边界");
    assert.ok(geo.panel.right <= geo.host.right + 0.5, "浮层不得越过宿主右边界：" + JSON.stringify(geo));
    assert.ok(geo.panel.top >= geo.host.top - 0.5, "浮层不得越过宿主上边界");
    assert.ok(geo.panel.bottom <= geo.host.bottom + 0.5, "浮层不得越过宿主下边界");
    assert.ok(geo.panel.right <= geo.viewport.w && geo.panel.left >= 0);
    assert.ok(geo.panel.bottom <= geo.viewport.h && geo.panel.top >= 0);
    assert.ok(geo.host.right - geo.panel.right >= 0, "宿主右边界不得被越出");
    return geo;
  });

  await runScenario("11 宿主左上角及空间不足时正确定位", async () => {
    await editorialReset("11");
    await evalPage(`window.__4b2.editorial.hostRect({ left: 30, top: 30, width: 260, height: 200 }); window.__4b2.editorial.setCorner("top-left"); true`);
    await flushFrames(2);
    await openEditorialPanel("11");
    const geo = await panelGeometry();
    assert.ok(geo.panel.left >= geo.host.left - 0.5 && geo.panel.right <= geo.host.right + 0.5, "空间不足宿主内仍不得横向越界：" + JSON.stringify(geo));
    assert.ok(geo.panel.top >= geo.host.top - 0.5 && geo.panel.bottom <= geo.host.bottom + 0.5, "空间不足宿主内仍不得纵向越界：" + JSON.stringify(geo));
    assert.ok(geo.panel.height <= geo.host.height);
    assert.ok(geo.panel.width <= geo.host.width);
    return geo;
  });

  await runScenario("12 resize、滚动和卸载清理", async () => {
    await editorialReset("12");
    await openEditorialPanel("12");
    const before = await panelGeometry();
    await evalPage(`(() => {
      window.__4b2.editorial.hostRect({ left: 180, top: 80, width: 520, height: 320 });
      window.dispatchEvent(new Event("resize"));
      return true;
    })()`);
    await waitPage(`(() => {
      const host = document.querySelector('#editorial-host').getBoundingClientRect();
      const panel = ${PANEL_EXPR};
      if (!panel) return false;
      const r = panel.getBoundingClientRect();
      return r.left >= host.left - 0.5 && r.right <= host.right + 0.5 && r.top >= host.top - 0.5 && r.bottom <= host.bottom + 0.5 && Math.abs(host.left - 180) < 1;
    })()`, "宿主 resize 后浮层重新适配", 5000);
    const resized = await panelGeometry();
    await evalPage(`(() => { const host = document.querySelector('#editorial-host'); host.style.position = "absolute"; host.style.left = "120px"; host.style.top = "420px"; window.scrollTo(0, 120); window.dispatchEvent(new Event("scroll")); return true; })()`);
    await waitPage(`(() => {
      const host = document.querySelector('#editorial-host').getBoundingClientRect();
      const panel = ${PANEL_EXPR};
      if (!panel) return false;
      const r = panel.getBoundingClientRect();
      return r.left >= host.left - 0.5 && r.right <= host.right + 0.5 && r.top >= host.top - 0.5 && r.bottom <= host.bottom + 0.5 && Math.abs(window.scrollY - 120) < 2;
    })()`, "滚动后浮层重新定位", 5000);
    const scrolled = await panelGeometry();
    await evalPage(`(() => { window.__4b2.editorial.unmount(); window.dispatchEvent(new Event("resize")); window.dispatchEvent(new Event("scroll")); document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); return true; })()`);
    await flushFrames(3);
    const cleaned = await evalPage(`({ panelPresent: !!${PANEL_EXPR}, triggerPresent: !!${TRIGGER_EXPR} })`);
    assert.equal(cleaned.panelPresent, false);
    assert.equal(cleaned.triggerPresent, false);
    await evalPage(`(() => { window.scrollTo(0, 0); return true; })()`);
    return { before, resized, scrolled, cleaned };
  });

  /* ============ AgentReview 导航与滚动 13-24 ============ */

  await runScenario("13 单个 AI 修订定位", async () => {
    const fixture = makeSingleFixture({ edits: [[4, "标记4号原文", "标记4号修订"]], patchReasons: ["单处修订"] });
    await agentMount("13", fixture);
    const nav = await reviewNavLabel();
    assert.equal(nav.stops.filter((item) => item.stop !== null).length, 1, "单个 AI 修订应有一个导航位置");
    assert.equal(await evalPage(`document.querySelectorAll('[data-testid="agent-inline-review"] [data-change-index]').length`), 1);
    const beforeAuto = await reviewScrollGeometry();
    await clickReviewButton("定位改动");
    await waitTargetAligned(0, "定位改动后目标位于工具栏下方");
    const geo = await reviewScrollGeometry();
    assert.ok(geo.target, "目标段落应存在");
    assert.ok(geo.topGap >= -0.5, "目标不应被工具栏遮挡");
    return { nav, auto: beforeAuto.scrollTop, after: geo.scrollTop, geometry: geo };
  });

  await runScenario("14 多个 AI 修订上一处与下一处", async () => {
    const fixture = makeSingleFixture();
    await agentMount("14", fixture);
    await waitReviewCounter("1/2", "初始多个修订");
    await clickReviewButton("下一处");
    await waitReviewCounter("2/2", "下一处");
    let geo = await reviewScrollGeometry();
    assert.ok(geo.topGap >= -0.5);
    await clickReviewButton("下一处");
    await waitReviewCounter("1/2", "下一处首尾循环");
    await clickReviewButton("上一处");
    await waitReviewCounter("2/2", "上一处首尾循环");
    await clickReviewButton("上一处");
    await waitReviewCounter("1/2", "上一处回到首处");
    await waitTargetAligned(0, "首处目标位于工具栏下方");
    geo = await reviewScrollGeometry();
    return { counter: geo.counter, scrollTop: geo.scrollTop, stops: (await reviewNavLabel()).stops.filter((s) => s.stop !== null) };
  });

  await runScenario("15 手动批改插入后 patchIndex 精确定位", async () => {
    const fixture = makeSingleFixture();
    await agentMount("15", fixture);
    const manualIndex = 1;
    const originalText = buildParagraphs(45)[1];
    await manualEditBlockViaTextarea(manualIndex, originalText + "（手动批改）");
    await waitReviewCounter("1/3", "手动批改插入后形成三个导航位置");
    await setReviewFocus({ patchIndex: 1 });
    await flushFrames(4);
    await waitReviewCounter("3/3", "patchIndex=1 应映射到第三个统一导航位置");
    await waitTargetAligned(2, "patchIndex 目标定位完成");
    await flushFrames(3);
    const nav = await reviewNavLabel();
    const targetStop = nav.stops.find((item) => item.stop === "2");
    assert.ok(targetStop, "第三个位置应为 data-review-stop=2");
    assert.equal(targetStop.changeIndex, "1", "第三个位置应对应第二个 AI 修订单元");
    const geo = await reviewScrollGeometry();
    assert.equal(geo.counter, "3/3");
    assert.ok(geo.topGap >= -0.5, "目标不得被工具栏遮挡");
    const fills = await evalPage(`(() => { const rootEl = document.querySelector('[data-testid="agent-inline-review"]'); return [...rootEl.querySelectorAll('span')].map((el) => (el.textContent || '').trim()).find((t) => t.includes('/3')) || null; })()`);
    return { counter: geo.counter, fills, targetStop, geometry: geo };
  });

  await runScenario("16 手动批改还原后的导航映射", async () => {
    const fixture = makeSingleFixture();
    await agentMount("16", fixture);
    const manualIndex = 1;
    const originalText = buildParagraphs(45)[1];
    await manualEditBlockViaTextarea(manualIndex, originalText + "（待还原）");
    await waitReviewCounter("1/3", "手动批改后三位置");
    await setReviewFocus({ patchIndex: 1 });
    await waitReviewCounter("3/3", "定位第二 AI 修订");
    await waitTargetAligned(2, "定位第二 AI 修订滚动完成");
    await evalPage(`(() => { const block = document.querySelector('[data-testid="agent-inline-review"] [data-context-block-index="${manualIndex}"]'); if (block) block.scrollIntoView({ block: "center" }); return true; })()`);
    await flushFrames(3);
    await clickElement(`(() => { const rootEl = document.querySelector('[data-testid="agent-inline-review"]'); const block = rootEl.querySelector('[data-context-block-index="${manualIndex}"]'); if (!block) return null; return [...block.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === '还原') || null; })()`, "还原手动批改");
    await waitReviewCounter("2/2", "还原手动批改后导航恢复两处且活动项保持");
    await waitTargetAligned(1, "还原后目标位于工具栏下方");
    const nav = await reviewNavLabel();
    assert.equal(nav.stops.filter((item) => item.stop !== null).length, 2, "手动批改还原后应恢复两个导航位置");
    const geo = await reviewScrollGeometry();
    assert.equal(geo.counter, "2/2");
    assert.ok(geo.topGap >= -0.5);
    await clickReviewButton("上一处");
    await waitReviewCounter("1/2", "还原后上一处");
    await clickReviewButton("下一处");
    await waitReviewCounter("2/2", "还原后下一处");
    return { nav: nav.stops.filter((s) => s.stop !== null), geometry: geo };
  });

  await runScenario("17 多章节之间定位及首尾循环", async () => {
    const fixture = makeMultiChapterFixture();
    await agentMount("17", fixture);
    await waitReviewCounter("1/6", "三章节共六个导航位置");
    await clickReviewButton("上一处");
    await waitReviewCounter("6/6", "首处上一处循环到末章节末位");
    await waitTargetAligned(1, "多章节末位目标可见");
    const lastScope = await reviewScrollGeometry(1);
    await clickReviewButton("下一处");
    await waitReviewCounter("1/6", "末章节末位下一处循环回首章节首位");
    await waitTargetAligned(0, "多章节首位目标可见");
    const firstScope = await reviewScrollGeometry(0);
    await clickReviewButton("下一处");
    await waitReviewCounter("2/6", "第二位置");
    await clickReviewButton("下一处");
    await waitReviewCounter("3/6", "跨章节到第二章节");
    await waitTargetAligned(0, "跨章节目标可见");
    const secondScope = await reviewScrollGeometry(0);
    assert.ok(lastScope.target && firstScope.target && secondScope.target, "跨章节目标均应存在");
    return { first: firstScope.counter, second: secondScope.counter, last: lastScope.counter };
  });

  await runScenario("18 同一任务重新请求定位", async () => {
    const fixture = makeSingleFixture();
    await agentMount("18", fixture);
    await waitReviewCounter("1/2", "初始");
    await clickReviewButton("下一处");
    await waitReviewCounter("2/2", "跳至第二处");
    await clickReviewButton("下一处");
    await waitReviewCounter("1/2", "循环回第一处");
    await setReviewFocus({ patchIndex: 1 });
    await flushFrames(4);
    await waitReviewCounter("2/2", "再次请求定位 patchIndex=1");
    await clickReviewButton("上一处");
    await waitReviewCounter("1/2", "手动上一处");
    await setReviewFocus({ patchIndex: 1 });
    await waitReviewCounter("2/2", "同一任务再次新请求定位 patchIndex=1");
    await waitTargetAligned(1, "再次定位目标滚动完成");
    const geo = await reviewScrollGeometry();
    assert.ok(geo.topGap >= -0.5);
    return { counter: geo.counter, geometry: geo };
  });

  await runScenario("19 无效 patchIndex 安全处理", async () => {
    const fixture = makeSingleFixture();
    await agentMount("19", fixture);
    await waitReviewCounter("1/2", "初始");
    await clickReviewButton("下一处");
    await waitReviewCounter("2/2", "先定位第二处");
    const before = await reviewScrollGeometry();
    await setReviewFocus({ patchIndex: 999 });
    await flushFrames(4);
    assert.equal((await reviewScrollGeometry()).counter, "2/2", "超出范围 patchIndex 不得跳转");
    await setReviewFocus({ patchIndex: -1 });
    await flushFrames(4);
    assert.equal((await reviewScrollGeometry()).counter, "2/2", "负数 patchIndex 不得跳转");
    await setReviewFocus({ patchIndex: 1.5 });
    await flushFrames(4);
    assert.equal((await reviewScrollGeometry()).counter, "2/2", "非整数 patchIndex 不得跳转");
    await setReviewFocus({ patchIndex: 0 });
    await waitReviewCounter("1/2", "随后有效 patchIndex=0 应正常定位");
    const after = await reviewScrollGeometry();
    assert.ok(after.target);
    return { before: before.counter, after: after.counter };
  });

  await runScenario("20 64px 顶部安全区不得遮挡目标", async () => {
    const fixture = makeSingleFixture();
    await agentMount("20", fixture, { topPad: 64 });
    await waitReviewCounter("1/2", "初始");
    await clickReviewButton("下一处");
    await waitReviewCounter("2/2", "定位第二处");
    await waitScrollSettled(1, "安全区定位滚动稳定");
    const geo = await reviewScrollGeometry();
    assert.ok(geo.toolbar && geo.target, "工具栏与目标均应存在");
    assert.ok(geo.toolbar.top >= 60, "工具栏应位于 64px 安全区附近");
    assert.ok(geo.overlap === 0, "工具栏不得遮挡目标：" + JSON.stringify(geo));
    assert.ok(geo.topGap >= 0, "目标顶部应在工具栏下方");
    return geo;
  });

  await runScenario("21 工具栏换行后的定位", async () => {
    const fixture = makeSingleFixture();
    await agentMount("21", fixture, { topPad: 64, frameWidth: 330 });
    await waitReviewCounter("1/2", "窄容器初始");
    const wideToolbar = await reviewScrollGeometry();
    await clickReviewButton("下一处");
    await waitReviewCounter("2/2", "窄容器定位第二处");
    await waitTargetAligned(1, "工具栏换行后目标不遮挡");
    const geo = await reviewScrollGeometry();
    assert.ok(geo.toolbar.height > 150, "窄容器工具栏应换行增高：" + JSON.stringify(geo));
    assert.ok(geo.overlap === 0, "换行工具栏不得遮挡目标");
    assert.ok(geo.target.right <= geo.scroller.right + 1, "窄容器内容不得横向越界");
    await evalPage(`window.__4b2.agent.setFrameWidth(0); true`);
    return { foldedToolbar: geo.toolbar, geometry: geo };
  });

  await runScenario("22 快速连续跳转以最新目标为准", async () => {
    const fixture = makeSingleFixture({ edits: [[2, "标记2号原文", "标记2号修订"], [10, "标记10号原文", "标记10号修订"], [20, "标记20号原文", "标记20号修订"], [34, "标记34号原文", "标记34号修订"]] });
    await agentMount("22", fixture);
    await waitReviewCounter("1/4", "四位置初始");
    await evalPage(`window.__4b2.raf.hold(); true`);
    await clickReviewButton("下一处");
    await clickReviewButton("下一处");
    await clickReviewButton("下一处");
    const pending = await evalPage(`window.__4b2.raf.pending()`);
    assert.equal(pending, 1, "连续快速跳转只应保留最新一次动画帧");
    await evalPage(`window.__4b2.raf.release(); true`);
    await waitReviewCounter("4/4", "最终停在最新目标 4/4");
    await waitTargetAligned(3, "最新目标滚动生效");
    const geo = await reviewScrollGeometry();
    return { pendingFrames: pending, counter: geo.counter, geometry: geo };
  });

  await runScenario("23 reduced-motion 与滚动容器隔离", async () => {
    const fixture = makeSingleFixture();
    await agentMount("23", fixture);
    await waitReviewCounter("1/2", "初始");
    await evalPage(`(() => {
      const scroller = document.querySelector('#agent-scroller');
      if (!scroller.__origScrollTo) scroller.__origScrollTo = scroller.scrollTo.bind(scroller);
      scroller.__scrollCalls = [];
      scroller.scrollTo = (...args) => {
        const [opts, y] = args;
        const value = opts && typeof opts === 'object' ? opts : { top: y };
        scroller.__scrollCalls.push({ top: value.top, behavior: value.behavior });
        return scroller.__origScrollTo(...args);
      };
      window.__4b2.agent.resetOtherScroll();
      return true;
    })()`);
    try {
      await setMedia([{ name: "prefers-reduced-motion", value: "reduce" }]);
      await waitPage(`window.matchMedia('(prefers-reduced-motion: reduce)').matches === true`, "reduced-motion 已模拟", 4000);
      await clickReviewButton("下一处");
      await waitReviewCounter("2/2", "reduced-motion 定位");
      await waitPage(`document.querySelector('#agent-scroller').__scrollCalls.length >= 1`, "reduced-motion 滚动调用", 5000);
      const reduced = await evalPage(`(() => { const s = document.querySelector('#agent-scroller'); return { last: s.__scrollCalls[s.__scrollCalls.length - 1], otherTop: document.querySelector('#other-scroller').scrollTop, windowY: window.scrollY }; })()`);
      assert.equal(reduced.last.behavior, "auto", "prefers-reduced-motion 时必须使用 auto 滚动");
      assert.equal(reduced.otherTop, 0, "不得滚动其他编辑器滚动容器");
      assert.equal(reduced.windowY, 0, "不得滚动外层页面");
      await setMedia([{ name: "prefers-reduced-motion", value: "no-preference" }]);
      await waitPage(`window.matchMedia('(prefers-reduced-motion: reduce)').matches === false`, "正常动效偏好已模拟", 4000);
      await flushFrames(2);
      await evalPage(`document.querySelector('#agent-scroller').__scrollCalls = []; true`);
      await clickReviewButton("上一处");
      await waitReviewCounter("1/2", "恢复正常动效定位");
      await waitPage(`document.querySelector('#agent-scroller').__scrollCalls.length >= 1`, "正常滚动调用", 5000);
      const normal = await evalPage(`(() => { const s = document.querySelector('#agent-scroller'); return { last: s.__scrollCalls[s.__scrollCalls.length - 1], otherTop: document.querySelector('#other-scroller').scrollTop, windowY: window.scrollY }; })()`);
      assert.equal(normal.last.behavior, "smooth", "未开启 reduced-motion 时恢复平滑滚动");
      assert.equal(normal.otherTop, 0);
      assert.equal(normal.windowY, 0);
      return { reduced, normal };
    } finally {
      await setMedia([]);
      await evalPage(`(() => { const s = document.querySelector('#agent-scroller'); if (s && s.__origScrollTo) { s.scrollTo = s.__origScrollTo; delete s.__origScrollTo; delete s.__scrollCalls; } return true; })()`);
    }
  });

  await runScenario("24 真实手动批改、触屏入口及原业务回归", async () => {
    const fixture = makeSingleFixture();
    await agentMount("24", fixture);
    await waitReviewCounter("1/2", "初始审阅");
    // 真实划词批改：选区 + mouseup 调出工具栏 + 真实点击划线删除
    await evalPage(`(() => { const block = document.querySelector('[data-testid="agent-inline-review"] [data-context-block-index="2"]'); if (block) block.scrollIntoView({ block: 'center' }); return true; })()`);
    await flushFrames(3);
    const selectionInfo = await evalPage(`(() => {
      const rootEl = document.querySelector('[data-testid="agent-inline-review"]');
      const block = rootEl.querySelector('[data-context-block-index="2"]');
      if (!block) return { ok: false };
      const plain = block.querySelector('[data-seg-type="plain"]');
      if (!plain || !plain.firstChild) return { ok: false };
      const textNode = plain.firstChild;
      const textLength = textNode.textContent.length;
      const range = document.createRange();
      range.setStart(textNode, Math.max(0, textLength - 18));
      range.setEnd(textNode, Math.max(1, textLength - 14));
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      const p = block.querySelector('p');
      p.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      return { ok: true, selected: String(sel) };
    })()`);
    assert.equal(selectionInfo.ok, true, "应能在上下文段落创建选区");
    await waitPage(`!!document.querySelector('[data-testid="agent-inline-review"] [data-markup-toolbar]')`, "真实选区工具栏出现", 5000);
    const deleteToolbarExpr = `(() => { const bar = document.querySelector('[data-testid="agent-inline-review"] [data-markup-toolbar]'); return bar ? [...bar.querySelectorAll('button')].find((b) => (b.textContent || '').includes('划线删除')) || null : null; })()`;
    await clickElement(deleteToolbarExpr, "划线删除");
    await waitPage(`!!document.querySelector('[data-testid="agent-inline-review"] [data-markup-op]')`, "手动批改片段生成", 5000);
    const markupCount = await evalPage(`document.querySelectorAll('[data-testid="agent-inline-review"] [data-markup-op]').length`);
    assert.equal(markupCount, 1, "真实手动批改应生成一条批改操作");
    const markupExpr = `document.querySelector('[data-testid="agent-inline-review"] [data-markup-op]')`;
    await clickElement(markupExpr, "点击批改片段撤销（桌面端）");
    await waitPage(`!document.querySelector('[data-testid="agent-inline-review"] [data-markup-op]')`, "桌面端手动批改撤销", 5000);
    // 原业务回归：保留 / 重新审阅 / 还原
    await clickElement(`(() => { const rootEl = document.querySelector('[data-testid="agent-inline-review"]'); const item = rootEl.querySelector('[data-change-index="0"]'); return item ? [...item.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === '保留') || null : null; })()`, "保留第一处 AI 修订");
    await waitPage(`(() => { const rootEl = document.querySelector('[data-testid="agent-inline-review"]'); const item = rootEl.querySelector('[data-change-index="0"]'); return !!item && (item.textContent || '').includes('已保留 · 重新审阅'); })()`, "保留状态回写", 5000);
    await clickElement(`(() => { const rootEl = document.querySelector('[data-testid="agent-inline-review"]'); const item = rootEl.querySelector('[data-change-index="0"]'); return item ? [...item.querySelectorAll('button')].find((b) => (b.textContent || '').includes('重新审阅')) || null : null; })()`, "重新审阅");
    await waitPage(`(() => { const rootEl = document.querySelector('[data-testid="agent-inline-review"]'); const item = rootEl.querySelector('[data-change-index="0"]'); return !!item && [...item.querySelectorAll('button')].some((b) => (b.textContent || '').trim() === '还原'); })()`, "重新展开修订操作", 5000);
    await clickElement(`(() => { const rootEl = document.querySelector('[data-testid="agent-inline-review"]'); const item = rootEl.querySelector('[data-change-index="0"]'); return item ? [...item.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === '还原') || null : null; })()`, "还原第一处修订");
    await waitPage(`(() => { const rootEl = document.querySelector('[data-testid="agent-inline-review"]'); const item = rootEl.querySelector('[data-change-index="0"]'); return !!item && (item.textContent || '').includes('已还原 · 重新审阅'); })()`, "还原状态回写", 5000);
    // 触屏入口：窄面板触发面板 compact -> 数据触屏模式
    await evalPage(`window.__4b2.agent.setPanelWidth(340); window.__4b2.agent.setFrameWidth(340); true`);
    await waitPage(`document.querySelector('[data-testid="agent-inline-review"]').getAttribute('data-touch-mode') === "true"`, "进入触屏模式", 5000);
    const touchEntry = await evalPage(`(() => { const el = document.querySelector('[data-testid="agent-inline-review"] [data-touch-markup-entry]'); return el ? { present: true, text: (el.textContent || '').trim() } : { present: false }; })()`);
    assert.equal(touchEntry.present, true, "触屏模式应显示批改入口");
    await scrollToContextBlock(0);
    await clickElement(`document.querySelector('[data-testid="agent-inline-review"] [data-touch-markup-entry]')`, "触屏批改入口");
    await waitPage(`!!document.querySelector('[data-testid="agent-touch-sheet"]')`, "触屏批改抽屉打开", 5000);
    const sheet = await evalPage(`(() => { const sheetEl = document.querySelector('[data-testid="agent-touch-sheet"]'); return { present: !!sheetEl, blockIndex: sheetEl ? sheetEl.getAttribute('data-touch-block-index') : null, text: sheetEl ? (sheetEl.textContent || '').slice(0, 60) : '' }; })()`);
    assert.ok(sheet.text.includes("批改此段"), "触屏抽屉应包含批改标题");
    await clickElement(`document.querySelector('[data-testid="agent-touch-sheet"] button[aria-label="关闭"]')`, "关闭触屏抽屉");
    await waitPage(`!document.querySelector('[data-testid="agent-touch-sheet"]')`, "触屏抽屉关闭", 5000);
    await evalPage(`window.__4b2.agent.setPanelWidth(0); window.__4b2.agent.setFrameWidth(0); true`);
    return { selection: selectionInfo.selected, markupCount, touchEntry, sheet };
  });

  /* ============ 4b-2-R2 新增 25-36 ============ */

  await runScenario("25 多章节同文补丁按 chapterId 与 paragraphIndex 精确定位", async () => {
    const fixture = makeMultiChapterFixture();
    fixture.run.textPatches[0] = { ...fixture.run.textPatches[0], chapterId: "ch-c", paragraphIndex: 2 };
    await agentMount("25", fixture, { focus: { patchIndex: 0 } });
    await waitReviewCounter("5/6", "三章同文补丁应定位到第三章第一处");
    await waitTargetAligned(0, "第三章第一处目标对齐");
    const geo = await reviewScrollGeometry();
    const title = await evalPage(`(() => { const rootEl = document.querySelector('[data-testid="agent-inline-review"]'); const node = rootEl ? rootEl.querySelector('.truncate') : null; return node ? (node.textContent || '').trim() : null; })()`);
    assert.ok(title && title.includes("第三章"), "当前审阅章节应为第三章：" + title);
    return { counter: geo.counter, title, geometry: geo };
  });

  await runScenario("26 独立章节同文候选保持第二章第二处 4/4", async () => {
    const fixture = makeTwoIndependentChapterFixture();
    await agentMount("26", fixture, { focus: { patchIndex: 3 } });
    await waitReviewCounter("4/4", "第二章第二处修订应保持 4/4");
    await waitTargetAligned(1, "第二章第二处目标对齐");
    const geo = await reviewScrollGeometry();
    const title = await evalPage(`(() => { const rootEl = document.querySelector('[data-testid="agent-inline-review"]'); const node = rootEl ? rootEl.querySelector('.truncate') : null; return node ? (node.textContent || '').trim() : null; })()`);
    assert.ok(title && title.includes("第二章"), "应保持在第二章：" + title);
    assert.equal(geo.counter, "4/4");
    return { counter: geo.counter, title, geometry: geo };
  });

  await runScenario("27 同章重复修改文字按 paragraphIndex 定位第二处", async () => {
    const fixture = makeSingleFixture({
      edits: [[4, "山雨落在", "细雨落在"], [29, "山雨落在", "细雨落在"]],
      patchReasons: ["同文理由一", "同文理由二"],
    });
    await agentMount("27", fixture, { focus: { patchIndex: 1 } });
    await waitReviewCounter("2/2", "第二处同文修订应定位 2/2");
    await waitTargetAligned(1, "第二处同文目标对齐");
    const geo = await reviewScrollGeometry();
    const targetInfo = await evalPage(`(() => { const rootEl = document.querySelector('[data-testid="agent-inline-review"]'); const target = rootEl ? rootEl.querySelector('[data-review-stop="1"]') : null; return target ? { stop: target.getAttribute('data-review-stop'), changeIndex: target.getAttribute('data-change-index') } : null; })()`);
    assert.ok(targetInfo && targetInfo.changeIndex === "1", "第二位置应命中第二个修订单元：" + JSON.stringify(targetInfo));
    return { counter: geo.counter, targetInfo, geometry: geo };
  });

  await runScenario("28 同文重复补丁各自只显示所属理由与来源", async () => {
    const fixture = makeSingleFixture({
      edits: [[4, "山雨落在", "细雨落在"], [29, "山雨落在", "细雨落在"]],
      patchReasons: ["逻辑修订专属理由", "改写修订专属理由"],
    });
    fixture.run.textPatches[0].origin = "logic_fix";
    fixture.run.textPatches[1].origin = "rewrite";
    await agentMount("28", fixture);
    await waitReviewCounter("1/2", "重复文字两处修订");
    const sections = await evalPage(`(() => {
      const rootEl = document.querySelector('[data-testid="agent-inline-review"]');
      if (!rootEl) return [];
      return [...rootEl.querySelectorAll('[data-change-index]')].map((el) => ({
        index: el.getAttribute('data-change-index'),
        text: el.textContent || '',
      }));
    })()`);
    assert.equal(sections.filter((item) => item.index !== null).length, 2, "应渲染两个修订单元");
    const first = sections.find((item) => item.index === "0");
    const second = sections.find((item) => item.index === "1");
    assert.ok(first && second, "两处修订单元应存在");
    assert.ok(first.text.includes("逻辑修订专属理由"), "第一处应显示自身理由");
    assert.ok(first.text.includes("逻辑修复"), "第一处应显示 logic_fix 来源");
    assert.equal(first.text.includes("改写修订专属理由"), false, "第一处不得显示第二处理由");
    assert.equal(first.text.includes("改写"), false, "第一处不得显示 rewrite 来源");
    assert.ok(second.text.includes("改写修订专属理由"), "第二处应显示自身理由");
    assert.ok(second.text.includes("改写"), "第二处应显示 rewrite 来源");
    assert.equal(second.text.includes("逻辑修订专属理由"), false, "第二处不得显示第一处理由");
    assert.equal(second.text.includes("逻辑修复"), false, "第二处不得显示 logic_fix 来源");
    return { first: first.text.replace(/\s+/g, " ").slice(0, 100), second: second.text.replace(/\s+/g, " ").slice(0, 100) };
  });

  await runScenario("29 无效章节/段落与缺失标识安全降级", async () => {
    // 1) 明确 chapterId 但无对应章节：不得跳到其他章节同文修订
    const multi = makeMultiChapterFixture();
    multi.run.textPatches[0] = { ...multi.run.textPatches[0], chapterId: "ch-missing", paragraphIndex: 2 };
    await agentMount("29a", multi);
    await waitReviewCounter("1/6", "29a 初始");
    await clickReviewButton("下一处");
    await waitReviewCounter("2/6", "29a 第二位置");
    await clickReviewButton("下一处");
    await waitReviewCounter("3/6", "29a 第三位置");
    await setReviewFocus({ patchIndex: 0 });
    await flushFrames(4);
    assert.equal((await reviewNavLabel()).counter, "3/6", "chapterId 无对应章节时不得跳到其他章节");
    // 2) chapterId 有效但 paragraphIndex 未命中真实修订段落：不得按同文误关联
    multi.run.textPatches[0] = { ...multi.run.textPatches[0], chapterId: "ch-a", paragraphIndex: 3 };
    await agentMount("29b", multi);
    await waitReviewCounter("1/6", "29b 初始");
    await clickReviewButton("下一处");
    await waitReviewCounter("2/6", "29b 第二位置");
    await clickReviewButton("下一处");
    await waitReviewCounter("3/6", "29b 第三位置");
    await setReviewFocus({ patchIndex: 0 });
    await flushFrames(4);
    assert.equal((await reviewNavLabel()).counter, "3/6", "paragraphIndex 未命中真实修订段落时不得误关联");
    // 3) 缺失 chapterId 与 paragraphIndex 且文本存在歧义：不得静默误关联
    const repeated = makeSingleFixture({
      edits: [[4, "山雨落在", "细雨落在"], [29, "山雨落在", "细雨落在"]],
      patchReasons: ["重复一", "重复二"],
    });
    repeated.run.textPatches.push({ chapterId: null, anchorQuote: "山雨落在", replacementText: "细雨落在", reason: "缺省标识", lockConflict: false });
    await agentMount("29c", repeated);
    await waitReviewCounter("1/2", "29c 初始");
    await clickReviewButton("下一处");
    await waitReviewCounter("2/2", "29c 第二位置");
    await setReviewFocus({ patchIndex: 2 });
    await flushFrames(4);
    assert.equal((await reviewNavLabel()).counter, "2/2", "缺失章节/段落标识且存在歧义时不得定位");
    // 4) 缺失段落编号但章节和文本唯一：安全回退按唯一文本关联
    const uniqueFallback = makeSingleFixture();
    uniqueFallback.run.textPatches.push({ chapterId: "chapter-1", anchorQuote: "标记4号原文", replacementText: "标记4号修订", reason: "缺段号唯一", lockConflict: false });
    await agentMount("29d", uniqueFallback);
    await waitReviewCounter("1/2", "29d 初始");
    await clickReviewButton("下一处");
    await waitReviewCounter("2/2", "29d 第二位置");
    await setReviewFocus({ patchIndex: 2 });
    await waitReviewCounter("1/2", "章节与文本唯一时缺段号应安全回退定位首处");
    return { noChapter: "3/6", wrongParagraph: "3/6", ambiguous: "2/2", uniqueFallback: "1/2" };
  });

  await runScenario("30 两章各两处 AI 修订加首章手动微调连续导航 5 处", async () => {
    const fixture = makeTwoIndependentChapterFixture("change-one");
    await agentMount("30", fixture);
    await waitReviewCounter("1/4", "两章四位置初始");
    await manualEditBlockViaTextarea(0, "卷A第01段手动微调内容用于新增导航位置");
    await waitReviewCounter("1/5", "首章前方手动微调后总数 5");
    const sequence = ["1/5"];
    for (const expected of ["2/5", "3/5", "4/5", "5/5"]) {
      await clickReviewButton("下一处");
      await waitReviewCounter(expected, "连续导航到 " + expected);
      sequence.push(expected);
    }
    const geometry = await reviewScrollGeometry();
    assert.equal(geometry.counter, "5/5");
    return { sequence, geometry };
  });

  await runScenario("31 两章手动批改场景反向导航及首尾循环", async () => {
    const fixture = makeTwoIndependentChapterFixture("change-one");
    await agentMount("31", fixture);
    await waitReviewCounter("1/4", "初始");
    await manualEditBlockViaTextarea(0, "卷A第01段反向导航手动微调内容");
    await waitReviewCounter("1/5", "手动批改后 5 处");
    for (const expected of ["2/5", "3/5", "4/5"]) {
      await clickReviewButton("下一处");
      await waitReviewCounter(expected, "前进到 " + expected);
    }
    await clickReviewButton("上一处");
    await waitReviewCounter("3/5", "第二章第一处上一处应回到第一章最后一处 3/5");
    await waitTargetAligned(2, "第一章最后一处手动导航目标对齐");
    await clickReviewButton("上一处");
    await waitReviewCounter("2/5", "继续上一处 2/5");
    await clickReviewButton("上一处");
    await waitReviewCounter("1/5", "继续上一处 1/5");
    await clickReviewButton("上一处");
    await waitReviewCounter("5/5", "首处上一处循环到末位 5/5");
    await clickReviewButton("下一处");
    await waitReviewCounter("1/5", "末位下一处循环回首处 1/5");
    const geo = await reviewScrollGeometry();
    return { counter: geo.counter, geometry: geo };
  });

  await runScenario("32 多章节手动批改插入删除微调还原与全局导航", async () => {
    const fixture = makeTwoIndependentChapterFixture("change-one");
    await agentMount("32", fixture);
    await waitReviewCounter("1/4", "初始");
    // 第一章：微调 + 段后插入
    await manualEditBlockViaTextarea(0, "第一卷首段手动微调内容");
    await waitReviewCounter("1/5", "第一章微调后总数 5");
    await manualInsertAfter(3, "第一章段后插入的新段落");
    await waitReviewCounter("1/6", "第一章插入后总数 6");
    for (const expected of ["2/6", "3/6", "4/6", "5/6"]) {
      await clickReviewButton("下一处");
      await waitReviewCounter(expected, "跨章到 " + expected);
    }
    await waitTargetAligned(0, "跨章到第二章首处目标对齐");
    // 第二章：删除 + 插入 + 还原
    await manualToggleDelete(0);
    await waitReviewCounter("6/7", "第二章删除后总数 7 且活动目标保持");
    await manualInsertAfter(3, "第二章段后插入的新段落");
    await waitReviewCounter("6/8", "第二章插入后总数 8 且活动目标保持");
    await manualRestoreDeletedBlock(0);
    await waitReviewCounter("5/7", "第二章还原删除后总数 7 且活动目标保持");
    const activeAfterRestore = await evalPage(`(() => { const rootEl = document.querySelector('[data-testid="agent-inline-review"]'); const item = rootEl ? rootEl.querySelector('[data-change-index="0"]') : null; const title = rootEl ? rootEl.querySelector('.truncate') : null; return { stop: item ? item.getAttribute('data-review-stop') : null, title: title ? (title.textContent || '').trim() : null }; })()`);
    assert.equal(activeAfterRestore.stop, "0", "还原后当前目标仍应为第二章第一处 AI 修订");
    assert.ok(activeAfterRestore.title && activeAfterRestore.title.includes("第二章"), "应仍位于第二章：" + activeAfterRestore.title);
    // 离开并返回：第一章偏移 4，第二章偏移 4，手动批改不得丢失
    await clickReviewButton("上一处");
    await waitReviewCounter("4/7", "返回第一章最后位置 4/7");
    await waitTargetAligned(3, "第一章最后位置目标对齐");
    const ch1Title = await evalPage(`(() => { const node = document.querySelector('[data-testid="agent-inline-review"] .truncate'); return node ? (node.textContent || '').trim() : null; })()`);
    assert.ok(ch1Title && ch1Title.includes("第一章"), "离开第二章后应回到第一章：" + ch1Title);
    await clickReviewButton("下一处");
    await waitReviewCounter("5/7", "再次进入第二章首处 5/7");
    await clickReviewButton("下一处");
    await waitReviewCounter("6/7", "第二章手动插入位置 6/7");
    await clickReviewButton("下一处");
    await waitReviewCounter("7/7", "第二章末处 7/7");
    await clickReviewButton("下一处");
    await waitReviewCounter("1/7", "末位循环回第一章首处 1/7");
    const geometry = await reviewScrollGeometry();
    return { activeAfterRestore, ch1Title, geometry };
  });
  await runScenario("33 真实手动编辑视口保护不强制滚回 AI 修订", async () => {
    const fixture = makeSingleFixture();
    await agentMount("33", fixture);
    await waitReviewCounter("1/2", "初始第一处 AI 修订活动");
    const initialGeo = await reviewScrollGeometry();
    await scrollToContextBlock(18);
    const beforeOpen = await manualBlockRect(18);
    assert.ok(beforeOpen.scrollTop > initialGeo.scrollTop + 100, "用户已主动滚动离开首处 AI 修订");
    await openManualBlockEditor(18);
    await flushFrames(4);
    const afterOpen = await manualBlockRect(18);
    assert.ok(afterOpen.textarea && afterOpen.textarea.height > 0, "编辑框应存在：" + JSON.stringify(afterOpen));
    assert.equal(afterOpen.focused, true, "编辑框必须获得焦点");
    assert.ok(Math.abs(afterOpen.scrollTop - beforeOpen.scrollTop) < 2, "进入手动编辑不得抢占滚动位置：" + beforeOpen.scrollTop + " -> " + afterOpen.scrollTop);
    assert.ok(afterOpen.textarea.top >= 0 && afterOpen.textarea.bottom <= afterOpen.viewport.height, "编辑框必须位于可视区域：" + JSON.stringify(afterOpen));
    assert.ok(afterOpen.scrollTop > initialGeo.scrollTop + 100, "不得强制滚回首处 AI 修订");
    return { initialScrollTop: initialGeo.scrollTop, beforeScrollTop: beforeOpen.scrollTop, afterOpen };
  });

  await runScenario("34 手动编辑连续多行、高度变化、取消及完成保持位置", async () => {
    const fixture = makeSingleFixture();
    await agentMount("34", fixture);
    await waitReviewCounter("1/2", "初始");
    const aiBefore = await reviewScrollGeometry();
    await scrollToContextBlock(18);
    await openManualBlockEditor(18);
    const initial = await manualBlockRect(18);
    assert.ok(initial.textarea && initial.focused, "初始编辑框存在且聚焦");
    const chunks = [
      "\n追加第一行内容用于拉高文本框",
      "\n追加第二行内容继续增加高度并保持光标",
      "\n追加第三行内容触发更多行数变化",
      "\n追加第四行内容确认布局变化稳定",
      "\n追加第五行内容完成连续多行输入",
    ];
    let previousHeight = initial.textarea.height;
    let grew = false;
    for (const chunk of chunks) {
      await evalPage(`(() => {
        const ta = document.querySelector('[data-testid="agent-inline-review"] textarea[aria-label="微调上下文段落"]');
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
        setter.call(ta, ta.value + ${JSON.stringify(chunk)});
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()`);
      await flushFrames(1);
      const state = await manualBlockRect(18);
      if (state.textarea && state.textarea.height > previousHeight + 0.5) grew = true;
      assert.equal(state.focused, true, "连续输入期间输入框保持焦点");
      assert.ok(Math.abs(state.scrollTop - initial.scrollTop) < 2, "连续输入多行不得抢占滚动位置：" + initial.scrollTop + " -> " + state.scrollTop);
      assert.ok(state.textarea && state.textarea.top >= 0 && state.textarea.bottom <= state.viewport.height, "输入框保持可见：" + JSON.stringify(state));
      if (state.textarea) previousHeight = state.textarea.height;
    }
    assert.equal(grew, true, "多行输入应使 textarea 高度变化");
    await clickElement(`(() => { const ta = document.querySelector('[data-testid="agent-inline-review"] textarea[aria-label="微调上下文段落"]'); if (!ta) return null; const block = ta.closest('[data-context-block-index]'); return block ? [...block.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === '取消') || null : null; })()`, "取消手动微调");
    await waitPage(`!document.querySelector('[data-testid="agent-inline-review"] textarea[aria-label="微调上下文段落"]')`, "手动微调取消完成", 5000);
    await flushFrames(3);
    const afterCancel = await manualBlockRect(18);
    assert.ok(afterCancel.scrollTop > aiBefore.scrollTop + 100, "取消编辑后不得滚回首处 AI 修订");
    assert.ok(Math.abs(afterCancel.scrollTop - initial.scrollTop) < 80, "取消后滚动位置保持稳定：" + initial.scrollTop + " -> " + afterCancel.scrollTop);
    const editedText = "第19段：手动编辑最终完成内容包含多行布局\n第二行最终内容\n第三行最终内容用于验证完成提交";
    await openManualBlockEditor(18);
    await setManualTextareaValue(editedText);
    await flushFrames(2);
    const beforeCommit = await manualBlockRect(18);
    await clickElement(`(() => { const ta = document.querySelector('[data-testid="agent-inline-review"] textarea[aria-label="微调上下文段落"]'); if (!ta) return null; const block = ta.closest('[data-context-block-index]'); return block ? [...block.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === '完成') || null : null; })()`, "完成多行手动微调");
    await waitPage(`!document.querySelector('[data-testid="agent-inline-review"] textarea[aria-label="微调上下文段落"]')`, "多行手动微调提交", 5000);
    await flushFrames(3);
    const afterCommit = await manualBlockRect(18);
    assert.ok(afterCommit.scrollTop > aiBefore.scrollTop + 100, "完成编辑后不得滚回首处 AI 修订");
    assert.ok(Math.abs(afterCommit.scrollTop - beforeCommit.scrollTop) < 120, "完成后滚动位置保持稳定：" + beforeCommit.scrollTop + " -> " + afterCommit.scrollTop);
    assert.ok(afterCommit.block && afterCommit.block.top >= 0 && afterCommit.block.top < afterCommit.viewport.height, "完成后的正文仍位于可视区域：" + JSON.stringify(afterCommit));
    const committedText = await evalPage(`(() => { const block = document.querySelector('[data-testid="agent-inline-review"] [data-context-block-index="18"]'); return block ? (block.textContent || '') : ''; })()`);
    assert.ok(committedText.includes("最终完成内容"), "完成后的正文应包含提交的编辑内容");
    return { aiBefore: aiBefore.scrollTop, initialScrollTop: initial.scrollTop, afterCancel, afterCommit };
  });

  await runScenario("35 用户滚动后内容高度变化不抢滚，几何变化仍对齐", async () => {
    const fixture = makeSingleFixture();
    await agentMount("35", fixture);
    await waitReviewCounter("1/2", "初始");
    const aiBefore = await reviewScrollGeometry();
    await scrollToContextBlock(18);
    const beforeEdit = await manualBlockRect(18);
    await openManualBlockEditor(18);
    await setManualTextareaValue("第19段：用户主动滚动后手动扩展的长段内容，用于验证普通正文高度变化不会抢占滚动位置\n附加内容第一行\n附加内容第二行\n附加内容第三行");
    await flushFrames(2);
    await clickElement(`(() => { const ta = document.querySelector('[data-testid="agent-inline-review"] textarea[aria-label="微调上下文段落"]'); if (!ta) return null; const block = ta.closest('[data-context-block-index]'); return block ? [...block.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === '完成') || null : null; })()`, "完成高度变化手动批改");
    await waitPage(`!document.querySelector('[data-testid="agent-inline-review"] textarea[aria-label="微调上下文段落"]')`, "高度变化批改提交", 5000);
    await flushFrames(4);
    const afterEdit = await manualBlockRect(18);
    assert.ok(afterEdit.scrollTop > aiBefore.scrollTop + 100, "用户主动滚动后不得抢回首处 AI 修订");
    assert.ok(Math.abs(afterEdit.scrollTop - beforeEdit.scrollTop) < 120, "普通正文高度变化不得抢占滚动位置：" + beforeEdit.scrollTop + " -> " + afterEdit.scrollTop);
    // 工具栏真正换行 + 容器真实 resize
    await evalPage(`window.__4b2.agent.setFrameWidth(330); true`);
    await waitPage(`(() => { const rootEl = document.querySelector('[data-testid="agent-inline-review"]'); const bar = rootEl ? rootEl.querySelector('.sticky') : null; return !!bar && bar.getBoundingClientRect().height > 150; })()`, "窄容器工具栏换行", 5000);
    await waitTargetAligned(0, "工具栏换行后活动目标不遮挡");
    const wrapped = await reviewScrollGeometry();
    assert.ok(wrapped.toolbar && wrapped.overlap === 0 && wrapped.topGap >= 0, "换行后目标不应被工具栏遮挡：" + JSON.stringify(wrapped));
    await evalPage(`window.__4b2.agent.setFrameWidth(720); true`);
    await waitPage(`(() => { const sc = document.querySelector('#agent-scroller'); return !!sc && Math.abs(sc.getBoundingClientRect().width - 720) < 2; })()`, "容器真实 resize 到 720", 5000);
    await waitTargetAligned(0, "容器 resize 后活动目标不遮挡");
    const resized = await reviewScrollGeometry();
    assert.ok(resized.overlap === 0 && resized.topGap >= 0, "容器 resize 后目标不应被遮挡：" + JSON.stringify(resized));
    await evalPage(`window.__4b2.agent.setFrameWidth(0); true`);
    await waitPage(`Math.abs(document.querySelector('#agent-scroller').getBoundingClientRect().width - window.innerWidth) < 2`, "容器恢复全宽", 5000);
    // 安全区变化
    await evalPage(`window.__4b2.agent.setTopPad(64); true`);
    await waitPage(`(() => { const rootEl = document.querySelector('[data-testid="agent-inline-review"]'); const bar = rootEl ? rootEl.querySelector('.sticky') : null; return !!bar && bar.getBoundingClientRect().top >= 60; })()`, "安全区变为 64px", 5000);
    await waitTargetAligned(0, "安全区变化后活动目标不遮挡");
    const padded = await reviewScrollGeometry();
    assert.ok(padded.toolbar && padded.toolbar.top >= 60, "工具栏应服从 64px 安全区");
    assert.ok(padded.overlap === 0 && padded.topGap >= 0, "安全区变化后目标不应被遮挡：" + JSON.stringify(padded));
    return { beforeEdit: beforeEdit.scrollTop, afterEdit: afterEdit.scrollTop, wrapped: wrapped.geometry || wrapped, resized, padded };
  });

  await runScenario("36 重复定位跨章跳转与手动修改及 resize 交错", async () => {
    const fixture = makeTwoIndependentChapterFixture("change-one");
    await agentMount("36", fixture);
    await waitReviewCounter("1/4", "初始四位置");
    // 快速跨章跳转后紧接最新 focus 请求（受控 rAF 保持待执行）
    await evalPage(`window.__4b2.raf.hold(); true`);
    await clickReviewButton("下一处");
    await clickReviewButton("下一处");
    await clickReviewButton("下一处");
    await setReviewFocus({ patchIndex: 2 });
    const pending = await evalPage(`window.__4b2.raf.pending()`);
    assert.ok(pending >= 1, "应存在最新定位产生的待执行动画帧");
    await evalPage(`window.__4b2.raf.release(); true`);
    await waitReviewCounter("3/4", "最新有效定位请求应停在第二章第一处 3/4");
    await waitTargetAligned(0, "第二章第一处目标对齐");
    const focusedTitle = await evalPage(`(() => { const node = document.querySelector('[data-testid="agent-inline-review"] .truncate'); return node ? (node.textContent || '').trim() : null; })()`);
    assert.ok(focusedTitle && focusedTitle.includes("第二章"), "最新请求应定位第二章：" + focusedTitle);
    // 手动修改与 resize 交错：编辑期间 resize 不得抢回 AI 目标
    await scrollToContextBlock(3);
    await openManualBlockEditor(3);
    const editingStart = await manualBlockRect(3);
    await evalPage(`window.__4b2.agent.setFrameWidth(360); true`);
    await flushFrames(3);
    const duringEdit = await manualBlockRect(3);
    assert.equal(duringEdit.focused, true, "手动编辑期间焦点保持");
    assert.ok(duringEdit.textarea && duringEdit.textarea.top >= 0 && duringEdit.textarea.bottom <= duringEdit.viewport.height, "resize 交错时编辑框保持可见：" + JSON.stringify(duringEdit));
    assert.ok(duringEdit.scrollTop > 150 && Math.abs(duringEdit.scrollTop - editingStart.scrollTop) < 260, "编辑期间 resize 不得把编辑位置抢回 AI 目标：" + editingStart.scrollTop + " -> " + duringEdit.scrollTop + " start=" + JSON.stringify(editingStart) + " during=" + JSON.stringify(duringEdit));
    await setManualTextareaValue("第二章第四段手动微调补充内容用于新增手动导航位置");
    await flushFrames(1);
    await clickElement(`(() => { const ta = document.querySelector('[data-testid="agent-inline-review"] textarea[aria-label="微调上下文段落"]'); if (!ta) return null; const block = ta.closest('[data-context-block-index]'); return block ? [...block.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === '完成') || null : null; })()`, "完成交错手动微调");
    await waitPage(`!document.querySelector('[data-testid="agent-inline-review"] textarea[aria-label="微调上下文段落"]')`, "交错手动微调提交", 5000);
    await flushFrames(2);
    await waitReviewCounter("3/5", "手动批改后活动目标保持 3/5");
    await evalPage(`window.__4b2.agent.setFrameWidth(0); true`);
    await evalPage(`window.__4b2.raf.hold(); true`);
    await setReviewFocus({ patchIndex: 1 });
    await setReviewFocus({ patchIndex: 3 });
    await evalPage(`window.__4b2.raf.release(); true`);
    await waitReviewCounter("5/5", "最新有效定位请求应获胜并到达 5/5");
    await waitTargetAligned(2, "手动批改后第二处 AI 修订目标对齐");
    const finalGeo = await reviewScrollGeometry(2);
    assert.equal(finalGeo.counter, "5/5");
    assert.ok(finalGeo.overlap === 0 && finalGeo.topGap >= 0, "最终目标不得被工具栏遮挡：" + JSON.stringify(finalGeo));
    return { pending, editingStart, duringEdit, finalGeo };
  });

  /* ============ 4b-2-R3 新增 37-48 ============ */

  await runScenario("37 微调未完成通过上一处跨章目标章节无污染", async () => {
    const fixture = makeTwoIndependentChapterFixture("change-one");
    await agentMount("37", fixture);
    await waitReviewCounter("1/4", "初始");
    await openManualBlockEditor(0);
    await setManualTextareaValue("FIRST CHAPTER ONLY");
    await clickReviewButton("上一处");
    await waitScopeTitle("第二章", "37 上一处跨章");
    const state = await evalPage(`(() => {
      const rootEl = document.querySelector('[data-testid="agent-inline-review"]');
      const block = rootEl ? rootEl.querySelector('[data-context-block-index="0"]') : null;
      return { textarea: !!document.querySelector('[data-testid="agent-inline-review"] textarea[aria-label="微调上下文段落"]'), text: block ? (block.textContent || '') : '' };
    })()`);
    assert.equal(state.textarea, false, "目标章节不得出现第一章未完成编辑框");
    assert.equal(state.text.includes("FIRST CHAPTER ONLY"), false, "目标章节不得获得第一章编辑内容");
    return { title: await scopeTitle(), state };
  });

  await runScenario("38 微调未完成通过下一处跨章目标章节无污染", async () => {
    const fixture = makeTwoIndependentChapterFixture("change-one");
    await agentMount("38", fixture);
    await waitReviewCounter("1/4", "初始");
    await openManualBlockEditor(0);
    await setManualTextareaValue("FIRST CHAPTER ONLY");
    const title = await navigateUntilScope("第二章", "下一处", "38 下一处跨章");
    const state = await evalPage(`(() => {
      const rootEl = document.querySelector('[data-testid="agent-inline-review"]');
      const block = rootEl ? rootEl.querySelector('[data-context-block-index="0"]') : null;
      return { textarea: !!document.querySelector('[data-testid="agent-inline-review"] textarea[aria-label="微调上下文段落"]'), text: block ? (block.textContent || '') : '' };
    })()`);
    assert.equal(state.textarea, false, "目标章节不得出现第一章未完成编辑框");
    assert.equal(state.text.includes("FIRST CHAPTER ONLY"), false, "目标章节不得获得第一章编辑内容");
    return { title, state };
  });

  await runScenario("39 微调未完成通过外部 focus 跨章无污染", async () => {
    const fixture = makeTwoIndependentChapterFixture("change-one");
    await agentMount("39", fixture);
    await waitReviewCounter("1/4", "初始");
    await openManualBlockEditor(0);
    await setManualTextareaValue("FIRST CHAPTER ONLY");
    await setReviewFocus({ patchIndex: 2 });
    await waitScopeTitle("第二章", "39 focus 跨章");
    const state = await evalPage(`(() => {
      const rootEl = document.querySelector('[data-testid="agent-inline-review"]');
      const block = rootEl ? rootEl.querySelector('[data-context-block-index="0"]') : null;
      return { textarea: !!document.querySelector('[data-testid="agent-inline-review"] textarea[aria-label="微调上下文段落"]'), text: block ? (block.textContent || '') : '' };
    })()`);
    assert.equal(state.textarea, false, "focus 目标章节不得出现第一章未完成编辑框");
    assert.equal(state.text.includes("FIRST CHAPTER ONLY"), false, "focus 目标章节不得获得第一章编辑内容");
    return { title: await scopeTitle(), state };
  });

  await runScenario("40 段后插入未完成通过上一处跨章无污染", async () => {
    const fixture = makeTwoIndependentChapterFixture("change-one");
    await agentMount("40", fixture);
    await waitReviewCounter("1/4", "初始");
    await openAddAfterEditor(0);
    await setAddAfterValue("FIRST INSERT ONLY");
    await clickReviewButton("上一处");
    await waitScopeTitle("第二章", "40 上一处跨章");
    const state = await evalPage(`(() => {
      const rootEl = document.querySelector('[data-testid="agent-inline-review"]');
      const block = rootEl ? rootEl.querySelector('[data-context-block-index="0"]') : null;
      return { textarea: !!document.querySelector('[data-testid="agent-inline-review"] textarea[aria-label="段后新增段落"]'), text: block ? (block.textContent || '') : '' };
    })()`);
    assert.equal(state.textarea, false, "目标章节不得出现第一章未完成插入框");
    assert.equal(state.text.includes("FIRST INSERT ONLY"), false, "目标章节不得获得第一章插入内容");
    return { title: await scopeTitle(), state };
  });

  await runScenario("41 段后插入未完成通过外部 focus 跨章无污染", async () => {
    const fixture = makeTwoIndependentChapterFixture("change-one");
    await agentMount("41", fixture);
    await waitReviewCounter("1/4", "初始");
    await openAddAfterEditor(0);
    await setAddAfterValue("FIRST INSERT ONLY");
    await setReviewFocus({ patchIndex: 2 });
    await waitScopeTitle("第二章", "41 focus 跨章");
    const state = await evalPage(`(() => {
      const rootEl = document.querySelector('[data-testid="agent-inline-review"]');
      const block = rootEl ? rootEl.querySelector('[data-context-block-index="0"]') : null;
      return { textarea: !!document.querySelector('[data-testid="agent-inline-review"] textarea[aria-label="段后新增段落"]'), text: block ? (block.textContent || '') : '' };
    })()`);
    assert.equal(state.textarea, false, "focus 目标章节不得出现第一章未完成插入框");
    assert.equal(state.text.includes("FIRST INSERT ONLY"), false, "focus 目标章节不得获得第一章插入内容");
    return { title: await scopeTitle(), state };
  });

  await runScenario("42 两章相同段落序号独立草稿往返恢复", async () => {
    const fixture = makeTwoIndependentChapterFixture("change-one");
    await agentMount("42", fixture);
    await waitReviewCounter("1/4", "初始");
    await openManualBlockEditor(0);
    await setManualTextareaValue("CHAPTER ONE DRAFT");
    await setReviewFocus({ patchIndex: 2 });
    await waitScopeTitle("第二章", "42 切到第二章");
    assert.equal(await manualEditorValue(), null, "第二章不得继承第一章未完成编辑框");
    await openManualBlockEditor(0);
    await setManualTextareaValue("CHAPTER TWO DRAFT");
    await setReviewFocus({ patchIndex: 0 });
    await waitScopeTitle("第一章", "42 返回第一章");
    const firstValue = await manualEditorValue();
    assert.equal(firstValue, "CHAPTER ONE DRAFT", "返回第一章必须恢复原未完成输入");
    await setReviewFocus({ patchIndex: 2 });
    await waitScopeTitle("第二章", "42 再次到第二章");
    const secondValue = await manualEditorValue();
    assert.equal(secondValue, "CHAPTER TWO DRAFT", "第二章独立草稿不得被第一章覆盖");
    return { firstValue, secondValue };
  });

  await runScenario("43 返回原章节完成或取消编辑另一章不受影响", async () => {
    const fixture = makeTwoIndependentChapterFixture("change-one");
    await agentMount("43", fixture);
    await waitReviewCounter("1/4", "初始");
    await openManualBlockEditor(0);
    await setManualTextareaValue("⟦ΩΨΦ⟧");
    await setReviewFocus({ patchIndex: 2 });
    await waitScopeTitle("第二章", "43 切到第二章");
    assert.equal(await manualEditorValue(), null, "第二章不得继承第一章未完成编辑框");
    await openManualBlockEditor(0);
    await setManualTextareaValue("⟦ΔΘΛ⟧");
    await setReviewFocus({ patchIndex: 0 });
    await waitScopeTitle("第一章", "43 返回第一章");
    assert.equal(await manualEditorValue(), "⟦ΩΨΦ⟧", "返回第一章必须恢复原草稿");
    await clickManualEditorActionUntil(0, "完成", `!document.querySelector('[data-testid="agent-inline-review"] textarea[aria-label="微调上下文段落"]')`, "第一章编辑完成");
    const firstText = await evalPage(`(() => { const block = document.querySelector('[data-testid="agent-inline-review"] [data-context-block-index="0"]'); return block ? (block.textContent || '') : ''; })()`);
    assert.ok(firstText.includes("⟦ΩΨΦ⟧"), "第一章完成内容应写入第一章：" + JSON.stringify(firstText));
    await setReviewFocus({ patchIndex: 2 });
    await waitScopeTitle("第二章", "43 再次到第二章");
    assert.equal(await manualEditorValue(), "⟦ΔΘΛ⟧", "第一章完成不得清除第二章草稿");
    await clickManualEditorActionUntil(0, "取消", `!document.querySelector('[data-testid="agent-inline-review"] textarea[aria-label="微调上下文段落"]')`, "第二章编辑取消");

    const secondText = await evalPage(`(() => { const block = document.querySelector('[data-testid="agent-inline-review"] [data-context-block-index="0"]'); return block ? (block.textContent || '') : ''; })()`);
    assert.equal(secondText.includes("⟦ΔΘΛ⟧"), false, "取消第二章草稿不得写入正文");
    return { firstText: firstText.slice(0, 80), secondText: secondText.slice(0, 80) };
  });

  await runScenario("44 跨章确认审阅拦截 apply 请求且不包含其他章节手动草稿", async () => {
    const fixture = makeTwoIndependentChapterFixture("change-one");
    await agentMount("44", fixture);
    await waitReviewCounter("1/4", "初始");
    await openManualBlockEditor(0);
    await setManualTextareaValue("FIRST CHAPTER ONLY");
    await setReviewFocus({ patchIndex: 2 });
    await waitScopeTitle("第二章", "44 切到第二章");
    await clickFinishButton();
    await flushFrames(4);
    const guarded = await crossScopeSnapshot();
    assert.equal(guarded.guard, true, "其他章节存在未完成微调时必须先确认：" + JSON.stringify(guarded));
    assert.equal(guarded.applies, 0, "确认前不得发送 apply 请求：" + JSON.stringify(guarded));
    await clickGuardButton(GUARD_KEEP);
    const request = await waitApplyRequest("44 apply 请求");
    const selection = request.body && request.body.selections ? request.body.selections[0] : null;
    assert.ok(selection, "apply 请求必须包含 selections");
    assert.equal(selection.id, "change-two", "提交必须属于当前第二章 change");
    const overrides = JSON.stringify(selection.manualBlockOverrides || {});
    assert.equal(overrides.includes("FIRST CHAPTER ONLY"), false, "manualBlockOverrides 不得包含第一章草稿");
    return { path: request.path, selectionId: selection.id, manualBlockOverrides: selection.manualBlockOverrides || {}, requestBody: request.body };
  });

  await runScenario("45 跨章确认审阅拦截 apply 请求且不包含其他章节段后插入", async () => {
    const fixture = makeTwoIndependentChapterFixture("change-one");
    await agentMount("45", fixture);
    await waitReviewCounter("1/4", "初始");
    await openAddAfterEditor(0);
    await setAddAfterValue("FIRST INSERT ONLY");
    await setReviewFocus({ patchIndex: 2 });
    await waitScopeTitle("第二章", "45 切到第二章");
    await clickFinishButton();
    await flushFrames(4);
    const guarded = await crossScopeSnapshot();
    assert.equal(guarded.guard, true, "其他章节存在未完成段后插入时必须先确认：" + JSON.stringify(guarded));
    assert.equal(guarded.applies, 0, "确认前不得发送 apply 请求：" + JSON.stringify(guarded));
    await clickGuardButton(GUARD_KEEP);
    const request = await waitApplyRequest("45 apply 请求");
    const selection = request.body && request.body.selections ? request.body.selections[0] : null;
    assert.ok(selection, "apply 请求必须包含 selections");
    assert.equal(selection.id, "change-two", "提交必须属于当前第二章 change");
    const inserted = JSON.stringify(selection.manualInsertAfter || {});
    assert.equal(inserted.includes("FIRST INSERT ONLY"), false, "manualInsertAfter 不得包含第一章草稿");
    return { path: request.path, selectionId: selection.id, manualInsertAfter: selection.manualInsertAfter || {}, requestBody: request.body };
  });

  await runScenario("46 textPatchMerged 失败补丁共享锚点不污染 reason/origin", async () => {
    const fixture = makeSingleFixture({ edits: [[4, "标记4号原文", "标记4号修订"], [29, "标记29号原文", "标记29号修订"]], patchReasons: ["有效理由一", "有效理由二"] });
    fixture.run.textPatches[0].origin = "logic_fix";
    fixture.run.textPatches[1].origin = "polish";
    fixture.run.textPatches.push({ chapterId: "chapter-1", paragraphIndex: 5, anchorQuote: "标记4号原文", replacementText: "标记4号修订", reason: "失败补丁专属理由", origin: "rewrite", lockConflict: true });
    fixture.run.textPatchMerged = [true, true, false];
    await agentMount("46", fixture);
    await waitReviewCounter("1/2", "初始");
    const sections = await evalPage(`(() => { const rootEl = document.querySelector('[data-testid="agent-inline-review"]'); return [...rootEl.querySelectorAll('[data-change-index]')].map((el) => ({ index: el.getAttribute('data-change-index'), text: el.textContent || '' })); })()`);
    const first = sections.find((item) => item.index === "0");
    const second = sections.find((item) => item.index === "1");
    assert.ok(first && second, "两个修订单元应存在");
    assert.ok(first.text.includes("有效理由一"), "第一处应显示有效理由");
    assert.equal(first.text.includes("失败补丁专属理由"), false, "失败补丁不得污染第一处理由");
    assert.equal(first.text.includes("改写"), false, "失败补丁不得污染第一处 origin");
    assert.equal(second.text.includes("失败补丁专属理由"), false, "失败补丁不得污染第二处理由");
    return { first: first.text.replace(/\s+/g, " ").slice(0, 90), second: second.text.replace(/\s+/g, " ").slice(0, 90) };
  });

  await runScenario("47 失败补丁 focus 不跳转后续有效补丁仍可定位", async () => {
    const fixture = makeSingleFixture({ edits: [[4, "标记4号原文", "标记4号修订"], [29, "标记29号原文", "标记29号修订"]], patchReasons: ["有效理由一", "有效理由二"] });
    fixture.run.textPatches.push({ chapterId: "chapter-1", paragraphIndex: 5, anchorQuote: "标记4号原文", replacementText: "标记4号修订", reason: "失败补丁专属理由", origin: "rewrite", lockConflict: true });
    fixture.run.textPatchMerged = [true, true, false];
    await agentMount("47", fixture);
    await waitReviewCounter("1/2", "初始");
    await clickReviewButton("下一处");
    await waitReviewCounter("2/2", "先到第二处");
    await setReviewFocus({ patchIndex: 2 });
    await flushFrames(4);
    assert.equal((await reviewNavLabel()).counter, "2/2", "失败补丁 focus 不得跳转");
    await setReviewFocus({ patchIndex: 1 });
    await waitReviewCounter("2/2", "后续有效补丁应保持正确索引并定位第二处");
    return { afterFailed: "2/2", afterValid: (await reviewNavLabel()).counter };
  });

  await runScenario("48 缺失 textPatchMerged 兼容且中间 false 不偏移后续索引", async () => {
    const legacy = makeSingleFixture({ edits: [[4, "标记4号原文", "标记4号修订"], [29, "标记29号原文", "标记29号修订"], [40, "标记40号原文", "标记40号修订"]], patchReasons: ["旧数据理由一", "旧数据理由二", "旧数据理由三"] });
    await agentMount("48a", legacy);
    await setReviewFocus({ patchIndex: 2 });
    await waitReviewCounter("3/3", "缺失 textPatchMerged 的旧数据应按原索引定位");
    const legacyText = await evalPage(`(() => { const item = document.querySelector('[data-testid="agent-inline-review"] [data-change-index="2"]'); return item ? (item.textContent || '') : ''; })()`);
    assert.ok(legacyText.includes("旧数据理由三"), "旧数据第三补丁应保持原索引");
    const flagged = makeSingleFixture({ edits: [[4, "标记4号原文", "标记4号修订"], [29, "标记29号原文", "标记29号修订"], [40, "标记40号原文", "标记40号修订"]], patchReasons: ["有效理由一", "失败中间理由", "有效理由三"] });
    flagged.run.textPatches[0].origin = "logic_fix";
    flagged.run.textPatches[1].origin = "rewrite";
    flagged.run.textPatches[2].origin = "polish";
    flagged.run.textPatchMerged = [true, false, true];
    await agentMount("48b", flagged);
    await setReviewFocus({ patchIndex: 2 });
    await waitReviewCounter("3/3", "中间 false 不得造成后续补丁索引偏移");
    const sections = await evalPage(`(() => { const rootEl = document.querySelector('[data-testid="agent-inline-review"]'); return [...rootEl.querySelectorAll('[data-change-index]')].map((el) => ({ index: el.getAttribute('data-change-index'), text: el.textContent || '' })); })()`);
    const middle = sections.find((item) => item.index === "1");
    const last = sections.find((item) => item.index === "2");
    assert.ok(last && last.text.includes("有效理由三"), "第三补丁应仍显示自身理由");
    assert.equal(middle.text.includes("失败中间理由"), false, "中间失败补丁不得显示理由");
    assert.equal(middle.text.includes("改写"), false, "中间失败补丁不得显示 origin");
    return { legacy: "3/3", flagged: "3/3", last: last.text.replace(/\s+/g, " ").slice(0, 80) };
  });

  /* ============ 4b-2-R4 新增 49-58（生产 useAgentReview 真实关闭 / 卸载 / 重新打开） ============ */

  await runScenario("49 未完成微调提交另一章后不静默丢失", async () => {
    const fixture = makeLifecycleFixture("change-one");
    await lifecycleOpen("49", fixture);
    await waitReviewCounter("1/4", "49 初始四位置");
    await openManualBlockEditor(0);
    await setManualTextareaValue("第一章未完成微调内容");
    await navigateUntilScope("第二章", "下一处", "49 切到第二章");
    await clickFinishButton();
    await flushFrames(4);
    const snap = await crossScopeSnapshot();
    assert.equal(snap.guard, true, "其他章节存在未提交编辑时必须出现提交前确认：" + JSON.stringify(snap));
    assert.ok(snap.guardText && snap.guardText.includes("第一章"), "确认必须明确告知受影响章节：" + JSON.stringify(snap));
    assert.equal(snap.applies, 0, "确认前不得发送 apply 请求：" + JSON.stringify(snap));
    assert.equal(snap.mounted, true, "审阅组件不得被卸载：" + JSON.stringify(snap));
    await clickGuardButton(GUARD_CANCEL);
    await waitPage(`!document.querySelector('[data-testid="agent-cross-scope-guard"]')`, "49 取消确认", 4000);
    await navigateUntilScope("第一章", "上一处", "49 返回第一章");
    const value = await manualEditorValue();
    assert.equal(value, "第一章未完成微调内容", "取消提交后第一章未完成微调必须完整保留");
    const after = await crossScopeSnapshot();
    assert.equal(after.applies, 0, "取消后不得补发请求：" + JSON.stringify(after));
    assert.ok(after.lifecycle.changes.every((item) => item.state === "pending"), "两章必须保持 pending：" + JSON.stringify(after.lifecycle));
    return { guard: snap.guardText, value };
  });

  await runScenario("50 未完成段后插入提交另一章后不静默丢失", async () => {
    const fixture = makeLifecycleFixture("change-one");
    await lifecycleOpen("50", fixture);
    await waitReviewCounter("1/4", "50 初始四位置");
    await openAddAfterEditor(0);
    await setAddAfterValue("第一章未完成插入内容");
    await navigateUntilScope("第二章", "下一处", "50 切到第二章");
    await clickFinishButton();
    await flushFrames(4);
    const snap = await crossScopeSnapshot();
    assert.equal(snap.guard, true, "其他章节存在未完成段后插入时必须出现提交前确认：" + JSON.stringify(snap));
    assert.equal(snap.applies, 0, "确认前不得发送 apply 请求：" + JSON.stringify(snap));
    assert.equal(snap.mounted, true, "审阅组件不得被卸载：" + JSON.stringify(snap));
    await clickGuardButton(GUARD_CANCEL);
    await waitPage(`!document.querySelector('[data-testid="agent-cross-scope-guard"]')`, "50 取消确认", 4000);
    await navigateUntilScope("第一章", "上一处", "50 返回第一章");
    const value = await addAfterEditorValue();
    assert.equal(value, "第一章未完成插入内容", "取消提交后第一章未完成段后插入必须完整保留");
    const after = await crossScopeSnapshot();
    assert.equal(after.applies, 0);
    assert.ok(after.lifecycle.changes.every((item) => item.state === "pending"), "两章必须保持 pending");
    return { guard: snap.guardText, value };
  });

  await runScenario("51 已点击完成的微调提交另一章后不静默丢失", async () => {
    const fixture = makeLifecycleFixture("change-one");
    await lifecycleOpen("51", fixture);
    await waitReviewCounter("1/4", "51 初始四位置");
    await manualEditBlockViaTextarea(0, "第一章已完成微调内容");
    await navigateUntilScope("第二章", "下一处", "51 切到第二章");
    await clickFinishButton();
    await flushFrames(4);
    const snap = await crossScopeSnapshot();
    assert.equal(snap.guard, true, "其他章节存在已完成未提交微调时必须出现提交前确认：" + JSON.stringify(snap));
    assert.equal(snap.applies, 0, "确认前不得发送 apply 请求：" + JSON.stringify(snap));
    assert.equal(snap.mounted, true, "审阅组件不得被卸载：" + JSON.stringify(snap));
    await clickGuardButton(GUARD_CANCEL);
    await waitPage(`!document.querySelector('[data-testid="agent-cross-scope-guard"]')`, "51 取消确认", 4000);
    await navigateUntilScope("第一章", "上一处", "51 返回第一章");
    const value = await manualBlockEffectiveText(0);
    assert.equal(value, "第一章已完成微调内容", "取消提交后第一章已完成微调必须完整保留");
    const after = await crossScopeSnapshot();
    assert.equal(after.applies, 0);
    assert.ok(after.lifecycle.changes.every((item) => item.state === "pending"), "两章必须保持 pending");
    return { guard: snap.guardText, value };
  });

  await runScenario("52 已添加段落手动删除及划词批改保护", async () => {
    const fixture = makeLifecycleFixture("change-one");
    await lifecycleOpen("52", fixture);
    await waitReviewCounter("1/4", "52 初始四位置");
    await manualInsertAfter(0, "第一章新增段落内容");
    await manualToggleDelete(3);
    const selection = await createSelectionMarkup(5);
    await navigateUntilScope("第二章", "下一处", "52 切到第二章");
    await clickFinishButton();
    await flushFrames(4);
    const snap = await crossScopeSnapshot();
    assert.equal(snap.guard, true, "其他章节存在新增段落/删段/划词批改时必须出现提交前确认：" + JSON.stringify(snap));
    assert.equal(snap.applies, 0, "确认前不得发送 apply 请求：" + JSON.stringify(snap));
    assert.equal(snap.mounted, true, "审阅组件不得被卸载：" + JSON.stringify(snap));
    await clickGuardButton(GUARD_CANCEL);
    await waitPage(`!document.querySelector('[data-testid="agent-cross-scope-guard"]')`, "52 取消确认", 4000);
    await navigateUntilScope("第一章", "上一处", "52 返回第一章");
    const inserted = await reviewContextBlockText(0);
    const deleted = await reviewContextBlockText(3);
    const markup = await evalPage(`document.querySelectorAll('[data-testid="agent-inline-review"] [data-markup-op]').length`);
    assert.ok(inserted.includes("第一章新增段落内容"), "已添加段落必须保留：" + JSON.stringify(inserted.slice(0, 120)));
    assert.ok(deleted.includes("已标记删段"), "手动删段必须保留：" + JSON.stringify(deleted.slice(0, 120)));
    assert.equal(markup, 1, "划词批改必须保留");
    const after = await crossScopeSnapshot();
    assert.equal(after.applies, 0);
    return { selection: selection.selected, markup, guard: snap.guardText };
  });

  await runScenario("53 AI 原地微调与修订选择状态保护", async () => {
    const fixture = makeLifecycleFixture("change-one");
    await lifecycleOpen("53", fixture);
    await waitReviewCounter("1/4", "53 初始四位置");
    await chooseUnit(1, "保留");
    await startInlineUnitEdit(0);
    await setInlineEditorValue("第一章 AI 微调未完成内容");
    await navigateUntilScope("第二章", "下一处", "53 切到第二章");
    await clickFinishButton();
    await flushFrames(4);
    const snap = await crossScopeSnapshot();
    assert.equal(snap.guard, true, "其他章节存在 AI 微调/修订选择时必须出现提交前确认：" + JSON.stringify(snap));
    assert.equal(snap.applies, 0, "确认前不得发送 apply 请求：" + JSON.stringify(snap));
    assert.equal(snap.mounted, true, "审阅组件不得被卸载：" + JSON.stringify(snap));
    await clickGuardButton(GUARD_CANCEL);
    await waitPage(`!document.querySelector('[data-testid="agent-cross-scope-guard"]')`, "53 取消确认", 4000);
    await navigateUntilScope("第一章", "上一处", "53 返回第一章");
    const inline = await inlineEditorValue();
    assert.equal(inline, "第一章 AI 微调未完成内容", "AI 原地微调草稿必须保留");
    const kept = await evalPage(`(() => { const item = document.querySelector('[data-testid="agent-inline-review"] [data-change-index="1"]'); return item ? (item.textContent || '') : ''; })()`);
    assert.ok(kept.includes("已保留"), "修订选择状态必须保留：" + JSON.stringify(kept.slice(0, 120)));
    const after = await crossScopeSnapshot();
    assert.equal(after.applies, 0);
    return { guard: snap.guardText, inline };
  });

  await runScenario("54 两章均有独立编辑可依次完成审阅且无死锁", async () => {
    const fixture = makeLifecycleFixture("change-one");
    await lifecycleOpen("54", fixture);
    await waitReviewCounter("1/4", "54 初始四位置");
    await manualEditBlockViaTextarea(0, "第一章独立编辑内容");
    await navigateUntilScope("第二章", "下一处", "54 切到第二章");
    await manualEditBlockViaTextarea(0, "第二章独立编辑内容");
    await clickFinishButton();
    await flushFrames(4);
    const guarded = await crossScopeSnapshot();
    assert.equal(guarded.guard, true, "两章均有编辑时必须先确认：" + JSON.stringify(guarded));
    await clickGuardButton(GUARD_KEEP);
    const first = await waitApplyRequest("54 第二章 apply 请求");
    const firstSelection = first.body.selections[0];
    assert.equal(firstSelection.id, "change-two", "第一次提交必须属于第二章");
    assert.equal(JSON.stringify(firstSelection.manualBlockOverrides || {}).includes("第一章独立编辑内容"), false, "第二章提交不得携带第一章草稿");
    await waitPage(`!!document.querySelector('[data-testid="agent-inline-review"]')`, "54 提交第二章后审阅必须保持打开", 6000);
    await waitScopeTitle("第一章", "54 保留第一章待处理", 6000);
    const firstValue = await manualBlockEffectiveText(0);
    assert.equal(firstValue, "第一章独立编辑内容", "提交第二章后第一章编辑必须保留");
    const mid = await crossScopeSnapshot();
    assert.equal(mid.applies, 1, "此时只应有一次提交请求");
    const midStates = mid.lifecycle.changes;
    assert.equal(midStates.find((item) => item.id === "change-one").state, "pending", "第一章必须仍为 pending");
    await clickFinishButton();
    const second = await waitApplyRequest("54 第一章 apply 请求");
    const secondSelection = second.body.selections[0];
    assert.equal(secondSelection.id, "change-one", "第二次提交必须属于第一章");
    assert.equal(JSON.stringify(secondSelection.manualBlockOverrides || {}).includes("第二章独立编辑内容"), false, "第一章提交不得携带第二章草稿");
    await waitPage(`!document.querySelector('[data-testid="agent-inline-review"]')`, "54 全部提交后审阅组件真实卸载", 8000);
    const end = await lifecycleState();
    assert.equal(end.mounted, false, "两章提交完成后审阅必须关闭");
    const stored = await storedRun(LIFECYCLE_RUN_ID);
    assert.deepEqual(stored.changes.map((change) => ({ id: change.id, state: change.state })), [
      { id: "change-one", state: "applied" },
      { id: "change-two", state: "applied" },
    ], "两章必须依次应用成功");
    const applyCount = await evalPage(`window.__net.applies.length`);
    assert.equal(applyCount, 2, "必须恰好两次提交请求");
    return { firstBody: first.body, secondBody: second.body, states: stored.changes.map((change) => change.state) };
  });

  await runScenario("55 提交失败时所有章节编辑均保留", async () => {
    const fixture = makeLifecycleFixture("change-one");
    await lifecycleOpen("55", fixture);
    await waitReviewCounter("1/4", "55 初始四位置");
    await manualEditBlockViaTextarea(0, "第一章失败保留内容");
    await navigateUntilScope("第二章", "下一处", "55 切到第二章");
    await manualEditBlockViaTextarea(0, "第二章失败保留内容");
    await evalPage(`window.__net.failApply = true; true`);
    await clickFinishButton();
    await flushFrames(4);
    const guarded = await crossScopeSnapshot();
    assert.equal(guarded.guard, true, "两章均有编辑时必须先确认：" + JSON.stringify(guarded));
    await clickGuardButton(GUARD_KEEP);
    await waitPage(`window.__net.applies.length >= 1`, "55 失败提交请求", 6000);
    await waitPage(`!!document.querySelector('[data-testid="agent-inline-review"] [role="alert"]')`, "55 失败提示出现", 6000);
    const after = await crossScopeSnapshot();
    assert.equal(after.mounted, true, "提交失败后审阅组件不得卸载：" + JSON.stringify(after));
    assert.ok(after.lifecycle.changes.every((item) => item.state === "pending"), "失败后两章必须仍为 pending：" + JSON.stringify(after.lifecycle));
    const secondValue = await manualBlockEffectiveText(0);
    assert.equal(secondValue, "第二章失败保留内容", "当前章节编辑必须保留");
    await navigateUntilScope("第一章", "上一处", "55 返回第一章");
    const firstValue = await manualBlockEffectiveText(0);
    assert.equal(firstValue, "第一章失败保留内容", "其他章节编辑必须保留");
    await evalPage(`window.__net.failApply = false; true`);
    return { error: await evalPage(`(() => { const el = document.querySelector('[data-testid="agent-inline-review"] [role="alert"]'); return el ? (el.textContent || '') : null; })()`), applies: after.applies };
  });

  await runScenario("56 已提交章节不得恢复已经应用的旧草稿", async () => {
    const fixture = makeLifecycleFixture("change-one");
    await lifecycleOpen("56", fixture);
    await waitReviewCounter("1/4", "56 初始四位置");
    await manualEditBlockViaTextarea(0, "第一章提交前内容");
    await navigateUntilScope("第二章", "下一处", "56 切到第二章");
    await manualEditBlockViaTextarea(0, "第二章已提交内容");
    await clickFinishButton();
    await flushFrames(4);
    await clickGuardButton(GUARD_KEEP);
    await waitApplyRequest("56 第二章 apply 请求");
    await waitPage(`!!document.querySelector('[data-testid="agent-inline-review"]')`, "56 提交后审阅保持打开", 6000);
    await lifecycleClose("56");
    const closed = await lifecycleState();
    assert.equal(closed.mounted, false, "关闭后审阅必须真实卸载");
    const stored = await storedRun(LIFECYCLE_RUN_ID);
    assert.equal(stored.changes.find((change) => change.id === "change-two").state, "applied", "第二章必须已应用");
    await lifecycleReopen("56", { run: stored, changeId: "change-two" });
    const reopened = await crossScopeSnapshot();
    assert.equal(reopened.mounted, true, "已提交章节重新打开审阅应可查看存档");
    const text = await evalPage(`(() => { const rootEl = document.querySelector('[data-testid="agent-inline-review"]'); return rootEl ? (rootEl.textContent || '') : ''; })()`);
    assert.equal(text.includes("第二章已提交内容"), false, "已提交章节不得恢复已应用的旧草稿");
    assert.equal(text.includes("第一章提交前内容"), false, "其他章节草稿不得串入已提交章节");
    const editors = await evalPage(`document.querySelectorAll('[data-testid="agent-inline-review"] textarea').length`);
    assert.equal(editors, 0, "重新打开不得恢复任何未完成编辑框");
    return { reopenedTitle: reopened.title, states: stored.changes.map((change) => change.state) };
  });

  await runScenario("57 不同作品任务章节之间不得恢复错误内容", async () => {
    const fixture = makeLifecycleFixture("change-one");
    await lifecycleOpen("57", fixture);
    await waitReviewCounter("1/4", "57 初始四位置");
    await manualEditBlockViaTextarea(0, "原任务第一章草稿");
    await lifecycleClose("57");
    const foreign = makeLifecycleFixture("change-one", { runId: "run-4b2-foreign", novelId: "novel-other" });
    await evalPage(`(() => { window.dispatchEvent(new CustomEvent("yanfield:agent-review", { detail: ${JSON.stringify({ run: foreign.run, changeId: foreign.changeId })} })); return true; })()`);
    await flushFrames(4);
    const foreignState = await lifecycleState();
    assert.equal(foreignState.mounted, false, "其他作品的审阅请求不得打开当前作品审阅");
    const otherTask = makeLifecycleFixture("change-one", { runId: "run-4b2-other-task" });
    await lifecycleOpen("57b", otherTask);
    const otherText = await evalPage(`(() => { const rootEl = document.querySelector('[data-testid="agent-inline-review"]'); return rootEl ? (rootEl.textContent || '') : ''; })()`);
    assert.equal(otherText.includes("原任务第一章草稿"), false, "不同任务不得恢复其他任务草稿");
    const otherEditors = await evalPage(`document.querySelectorAll('[data-testid="agent-inline-review"] textarea').length`);
    assert.equal(otherEditors, 0, "不同任务不得恢复未完成编辑框");
    await lifecycleClose("57b");
    const stored = await storedRun("run-4b2-other-task");
    await lifecycleReopen("57c", { run: stored, changeId: "change-two" });
    const chapterText = await evalPage(`(() => { const rootEl = document.querySelector('[data-testid="agent-inline-review"]'); return rootEl ? (rootEl.textContent || '') : ''; })()`);
    assert.equal(chapterText.includes("原任务第一章草稿"), false, "不同章节不得恢复其他章节内容");
    assert.ok(chapterText.includes("第二章"), "重新打开的必须是第二章");
    return { foreignMounted: foreignState.mounted, otherTaskText: otherText.slice(0, 60) };
  });

  await runScenario("58 无其他章节编辑时原有提交与关闭行为保持", async () => {
    const fixture = makeLifecycleFixture("change-one");
    await lifecycleOpen("58", fixture);
    await waitReviewCounter("1/4", "58 初始四位置");
    await navigateUntilScope("第二章", "下一处", "58 切到第二章");
    await clickFinishButton();
    const request = await waitApplyRequest("58 apply 请求");
    const selection = request.body.selections[0];
    assert.equal(selection.id, "change-two", "提交必须属于当前第二章");
    await waitPage(`!document.querySelector('[data-testid="agent-inline-review"]')`, "58 无其他编辑时保持原有卸载行为", 8000);
    const state = await lifecycleState();
    assert.equal(state.mounted, false, "无其他章节编辑时提交后必须关闭审阅");
    const stored = await storedRun(LIFECYCLE_RUN_ID);
    assert.equal(stored.changes.find((change) => change.id === "change-two").state, "applied");
    assert.equal(stored.changes.find((change) => change.id === "change-one").state, "pending", "未提交章节必须保持 pending");
    const guardSeen = await evalPage(`document.querySelector('[data-testid="agent-cross-scope-guard"]') ? true : false`);
    assert.equal(guardSeen, false, "无其他章节编辑时不得出现提交前确认");
    return { body: request.body, states: stored.changes.map((change) => change.state) };
  });

  /* ============ 4b-2-R5 新增 59-70（失败保留、确认时效、在途输入保护） ============ */

  await runScenario("59 初始章节放弃其他章节编辑提交失败时全部编辑保留", async () => {
    const fixture = makeR5Fixture("59");
    await lifecycleOpen("59", fixture);
    await waitReviewCounter("1/4", "59 初始四位置");
    await manualEditBlockViaTextarea(0, "第一章编辑内容");
    await navigateUntilScope("第二章", "下一处", "59 切到第二章");
    await manualEditBlockViaTextarea(0, "第二章编辑内容");
    await navigateUntilScope("第一章", "上一处", "59 回到第一章");
    await setNetFlag("failApply", true);
    await clickFinishButton();
    await flushFrames(4);
    const labels = await guardButtonLabels();
    assert.ok(labels.includes(GUARD_CANCEL) && labels.includes(GUARD_DISCARD), "必须提供返回处理与放弃提交：" + JSON.stringify(labels));
    assert.equal(labels.includes(GUARD_KEEP), false, "提交本轮初始章节时不得提供保留其他章节的选项");
    await clickGuardButton(GUARD_DISCARD);
    await waitPage(`window.__net.applies.length >= 1`, "59 提交请求已发出", 8000);
    const alertText = await waitReviewAlert("59 失败提示");
    const after = await crossScopeSnapshot();
    assert.equal(after.mounted, true, "提交失败后审阅组件不得卸载：" + JSON.stringify(after));
    assert.ok(after.lifecycle.changes.every((item) => item.state === "pending"), "失败后两章必须仍为 pending");
    const first = await manualBlockEffectiveText(0);
    assert.equal(first, "第一章编辑内容", "当前章节编辑必须保留");
    await navigateUntilScope("第二章", "下一处", "59 返回第二章");
    const second = await manualBlockEffectiveText(0);
    assert.equal(second, "第二章编辑内容", "放弃路径失败后其他章节编辑必须完整保留");
    await setNetFlag("failApply", false);
    return { labels, alertText, first, second, applies: after.applies };
  });

  await runScenario("60 非初始章节放弃其他章节编辑提交失败时全部编辑保留", async () => {
    const fixture = makeR5Fixture("60");
    await lifecycleOpen("60", fixture);
    await waitReviewCounter("1/4", "60 初始四位置");
    await manualEditBlockViaTextarea(0, "第一章编辑内容");
    await navigateUntilScope("第二章", "下一处", "60 切到第二章");
    await manualEditBlockViaTextarea(0, "第二章编辑内容");
    await setNetFlag("failApply", true);
    await clickFinishButton();
    await flushFrames(4);
    const labels = await guardButtonLabels();
    assert.ok(labels.includes(GUARD_KEEP), "非初始章节必须提供保留其他章节编辑的选项：" + JSON.stringify(labels));
    await clickGuardButton(GUARD_DISCARD);
    await waitPage(`window.__net.applies.length >= 1`, "60 提交请求已发出", 8000);
    await waitReviewAlert("60 失败提示");
    const second = await manualBlockEffectiveText(0);
    assert.equal(second, "第二章编辑内容", "当前章节编辑必须保留");
    await navigateUntilScope("第一章", "上一处", "60 返回第一章");
    const first = await manualBlockEffectiveText(0);
    assert.equal(first, "第一章编辑内容", "放弃路径失败后其他章节编辑必须完整保留");
    const state = await lifecycleState();
    assert.ok(state.changes.every((item) => item.state === "pending"), "失败后两章必须仍为 pending");
    await setNetFlag("failApply", false);
    return { labels, first, second };
  });

  await runScenario("61 保留其他章节编辑的还原请求失败时全部编辑保留", async () => {
    const fixture = makeR5Fixture("61");
    await lifecycleOpen("61", fixture);
    await waitReviewCounter("1/4", "61 初始四位置");
    await manualEditBlockViaTextarea(0, "第一章编辑内容");
    await navigateUntilScope("第二章", "下一处", "61 切到第二章");
    await manualEditBlockViaTextarea(0, "第二章编辑内容");
    await setNetFlag("failReject", true);
    await clickRejectAllButton();
    await flushFrames(4);
    const labels = await guardButtonLabels();
    assert.ok(labels.includes(GUARD_KEEP_REJECT), "还原确认必须提供保留其他章节编辑的选项：" + JSON.stringify(labels));
    await clickGuardButton(GUARD_KEEP_REJECT);
    await waitPage(`window.__net.rejects.length >= 1`, "61 还原请求已发出", 8000);
    await waitReviewAlert("61 还原失败提示");
    const second = await manualBlockEffectiveText(0);
    assert.equal(second, "第二章编辑内容", "还原失败后当前章节编辑必须保留");
    await navigateUntilScope("第一章", "上一处", "61 返回第一章");
    const first = await manualBlockEffectiveText(0);
    assert.equal(first, "第一章编辑内容", "还原失败后其他章节编辑必须保留");
    const state = await lifecycleState();
    assert.ok(state.changes.every((item) => item.state === "pending"), "还原失败后两章必须仍为 pending");
    const net = await netState();
    assert.equal(net.applies, 0, "还原路径不得发送 apply");
    await setNetFlag("failReject", false);
    return { labels, first, second, net };
  });

  await runScenario("62 放弃其他章节编辑的还原请求失败时全部编辑保留", async () => {
    const fixture = makeR5Fixture("62");
    await lifecycleOpen("62", fixture);
    await waitReviewCounter("1/4", "62 初始四位置");
    await manualEditBlockViaTextarea(0, "第一章编辑内容");
    await navigateUntilScope("第二章", "下一处", "62 切到第二章");
    await manualEditBlockViaTextarea(0, "第二章编辑内容");
    await setNetFlag("failReject", true);
    await clickRejectAllButton();
    await flushFrames(4);
    const labels = await guardButtonLabels();
    assert.ok(labels.includes(GUARD_DISCARD_REJECT), "还原确认必须提供放弃其他章节的选项：" + JSON.stringify(labels));
    await clickGuardButton(GUARD_DISCARD_REJECT);
    await waitPage(`window.__net.rejects.length >= 1`, "62 还原请求已发出", 8000);
    await waitReviewAlert("62 还原失败提示");
    const second = await manualBlockEffectiveText(0);
    assert.equal(second, "第二章编辑内容", "还原失败后当前章节编辑必须保留");
    await navigateUntilScope("第一章", "上一处", "62 返回第一章");
    const first = await manualBlockEffectiveText(0);
    assert.equal(first, "第一章编辑内容", "放弃路径还原失败后其他章节编辑必须保留");
    const state = await lifecycleState();
    assert.ok(state.changes.every((item) => item.state === "pending"), "还原失败后两章必须仍为 pending");
    await setNetFlag("failReject", false);
    return { labels, first, second };
  });

  await runScenario("63 请求前校验失败与网络异常时全部编辑保留", async () => {
    const fixture = makeR5Fixture("63");
    await lifecycleOpen("63", fixture, { setup: `window.__net.lockItems = ${JSON.stringify(makeLockFixture())};` });
    await waitReviewCounter("1/4", "63 初始四位置");
    await manualEditBlockViaTextarea(0, "第一章锁金句校验内容");
    await navigateUntilScope("第二章", "下一处", "63 切到第二章");
    await manualEditBlockViaTextarea(0, "第二章锁金句校验内容");
    await navigateUntilScope("第一章", "上一处", "63 回到第一章");
    await clickFinishButton();
    await flushFrames(4);
    await clickGuardButton(GUARD_DISCARD);
    await flushFrames(4);
    const locked = await crossScopeSnapshot();
    assert.equal(locked.applies, 0, "锁金句校验失败不得发送请求：" + JSON.stringify(locked));
    const lockAlert = await waitReviewAlert("63 锁金句提示");
    const first = await manualBlockEffectiveText(0);
    assert.equal(first, "第一章锁金句校验内容", "锁金句校验失败不得清空当前章节编辑");
    await navigateUntilScope("第二章", "下一处", "63 返回第二章");
    const second = await manualBlockEffectiveText(0);
    assert.equal(second, "第二章锁金句校验内容", "锁金句校验失败不得清空其他章节编辑");
    // 网络异常：请求发出后底层失败，同样不得清空任何章节编辑
    const networkFixture = makeR5Fixture("63b");
    await lifecycleOpen("63b", networkFixture);
    await waitReviewCounter("1/4", "63b 初始四位置");
    await manualEditBlockViaTextarea(0, "第一章网络异常内容");
    await setNetFlag("networkFail", true);
    await clickFinishButton();
    await waitPage(`window.__net.applies.length >= 1`, "63b 请求已发出", 8000);
    await waitReviewAlert("63b 网络异常提示");
    const afterNet = await crossScopeSnapshot();
    assert.equal(afterNet.mounted, true, "网络异常后审阅不得卸载");
    const retained = await manualBlockEffectiveText(0);
    assert.equal(retained, "第一章网络异常内容", "网络异常不得清空编辑");
    await setNetFlag("networkFail", false);
    return { lockAlert, first, second, retained };
  });

  await runScenario("64 确认面板打开后修改修订选择不得按过期模式额外应用", async () => {
    const fixture = makeR5Fixture("64");
    await lifecycleOpen("64", fixture);
    await waitReviewCounter("1/4", "64 初始四位置");
    await openManualBlockEditor(0);
    await setManualTextareaValue("第一章未完成微调");
    await navigateUntilScope("第二章", "下一处", "64 切到第二章");
    await clickFinishButton();
    await flushFrames(4);
    const panelBefore = await guardPanelText();
    assert.ok(panelBefore, "必须出现提交前确认");
    await chooseUnit(0, "保留");
    await flushFrames(2);
    const stillThere = await evalPage(`!!document.querySelector('[data-testid="agent-cross-scope-guard"]')`);
    if (stillThere) {
      await clickGuardButton(GUARD_KEEP);
    } else {
      await clickFinishButton();
      await flushFrames(4);
      await clickGuardButton(GUARD_KEEP);
    }
    const request = await waitApplyRequest("64 apply 请求");
    const selection = request.body.selections[0];
    assert.equal(selection.id, "change-two", "提交必须属于当前第二章");
    assert.equal(selection.blocks.length, 1, "只应应用已选择的一处修订：" + JSON.stringify(selection.blocks));
    return { panelBefore, blocks: selection.blocks, reopened: !stillThere };
  });

  await runScenario("65 确认面板打开后编辑变化必须重新确认", async () => {
    const fixture = makeR5Fixture("65");
    await lifecycleOpen("65", fixture);
    await waitReviewCounter("1/4", "65 初始四位置");
    await openManualBlockEditor(0);
    await setManualTextareaValue("第一章未完成微调");
    await navigateUntilScope("第二章", "下一处", "65 切到第二章");
    await clickFinishButton();
    await flushFrames(4);
    assert.ok(await guardPanelText(), "必须出现提交前确认");
    await openManualBlockEditor(0);
    await setManualTextareaValue("第二章面板期间新增内容");
    await flushFrames(2);
    const stale = await evalPage(`!!document.querySelector('[data-testid="agent-cross-scope-guard"]')`);
    assert.equal(stale, false, "编辑状态变化后旧确认必须被撤销并要求重新确认");
    await clickFinishButton();
    await flushFrames(4);
    const labels = await guardButtonLabels();
    assert.ok(labels.includes(GUARD_KEEP), "重新确认必须提供保留其他章节编辑的选项：" + JSON.stringify(labels));
    await clickGuardButton(GUARD_KEEP);
    const request = await waitApplyRequest("65 apply 请求");
    const body = JSON.stringify(request.body);
    assert.ok(body.includes("第二章面板期间新增内容"), "重新确认后的请求必须包含最新编辑内容：" + body);
    return { labels, body: request.body };
  });

  await runScenario("66 全部还原确认文案与实际 PATCH reject 一致", async () => {
    const fixture = makeR5Fixture("66");
    await lifecycleOpen("66", fixture);
    await waitReviewCounter("1/4", "66 初始四位置");
    await manualEditBlockViaTextarea(0, "第一章编辑内容");
    await navigateUntilScope("第二章", "下一处", "66 切到第二章");
    await manualEditBlockViaTextarea(0, "第二章编辑内容");
    await clickRejectAllButton();
    await flushFrames(4);
    const text = await guardPanelText();
    assert.ok(text && text.includes("还原"), "还原确认必须使用明确的还原文案：" + text);
    assert.equal(text.includes("卸载"), false, "不得展示内部技术术语：" + text);
    assert.equal(text.includes("组件"), false, "不得展示内部技术术语：" + text);
    await clickGuardButton(GUARD_KEEP_REJECT);
    await waitPage(`window.__net.rejects.length >= 1`, "66 还原请求", 8000);
    const rejects = await rejectsSnapshot();
    assert.equal(rejects.length, 1, "必须恰好一次 PATCH reject");
    assert.equal(rejects[0].body.op, "reject");
    assert.equal(rejects[0].body.changeId, "change-two", "还原必须针对当前第二章");
    const net = await netState();
    assert.equal(net.applies, 0, "还原路径不得发送 apply");
    await waitPage(`!!document.querySelector('[data-testid="agent-inline-review"]')`, "66 还原成功后审阅保持打开", 8000);
    const stored = await storedRun("run-4b2-life-66");
    assert.equal(stored.changes.find((change) => change.id === "change-two").state, "reverted");
    assert.equal(stored.changes.find((change) => change.id === "change-one").state, "pending");
    const first = await manualBlockEffectiveText(0);
    assert.equal(first, "第一章编辑内容", "还原当前章节不得影响其他章节编辑");
    return { text, rejects: rejects.length, states: stored.changes.map((change) => change.state), first };
  });

  await runScenario("67 手动微调提交挂起期间真实输入保护", async () => {
    const fixture = makeR5Fixture("67");
    await lifecycleOpen("67", fixture);
    await waitReviewCounter("1/4", "67 初始四位置");
    await openManualBlockEditor(0);
    await setManualTextareaValue("B-USER-TEXT");
    await holdNet("apply");
    await clickFinishButton();
    await waitHeld("67");
    const inserted = await insertTextIntoEditor(MANUAL_TEXTAREA, "LATE-TEXT", "67 手动微调输入框");
    assert.equal(inserted.after.value, "B-USER-TEXT", "在途期间不得产生无法保存的新输入：" + JSON.stringify(inserted));
    await releaseNet("apply");
    const request = await waitApplyRequest("67 apply 请求");
    const body = JSON.stringify(request.body);
    assert.ok(body.includes("B-USER-TEXT"), "提交内容必须是提交时内容：" + body);
    assert.equal(body.includes("LATE-TEXT"), false, "在途新增内容不得进入请求：" + body);
    return { inserted, body: request.body };
  });

  await runScenario("68 段后新增与 AI 原地微调提交挂起期间输入保护", async () => {
    const addFixture = makeR5Fixture("68a");
    await lifecycleOpen("68a", addFixture);
    await waitReviewCounter("1/4", "68a 初始四位置");
    await openAddAfterEditor(0);
    await setAddAfterValue("A-USER-TEXT");
    await holdNet("apply");
    await clickFinishButton();
    await waitHeld("68a");
    const addInserted = await insertTextIntoEditor(ADD_AFTER_TEXTAREA, "LATE-TEXT", "68a 段后新增输入框");
    assert.equal(addInserted.after.value, "A-USER-TEXT", "在途期间段后新增不得产生新输入：" + JSON.stringify(addInserted));
    await releaseNet("apply");
    const addRequest = await waitApplyRequest("68a apply 请求");
    const addBody = JSON.stringify(addRequest.body);
    assert.ok(addBody.includes("A-USER-TEXT"), "段后新增提交内容必须为提交时内容：" + addBody);
    assert.equal(addBody.includes("LATE-TEXT"), false, "在途新增内容不得进入段后新增请求");

    const inlineFixture = makeR5Fixture("68b");
    await lifecycleOpen("68b", inlineFixture);
    await waitReviewCounter("1/4", "68b 初始四位置");
    await startInlineUnitEdit(0);
    await setInlineEditorValue("C-USER-TEXT");
    await holdNet("apply");
    await clickFinishButton();
    await waitHeld("68b");
    const inlineInserted = await insertTextIntoEditor(INLINE_TEXTAREA, "LATE-TEXT", "68b AI 原地微调输入框");
    assert.equal(inlineInserted.after.value, "C-USER-TEXT", "在途期间 AI 原地微调不得产生新输入：" + JSON.stringify(inlineInserted));
    await releaseNet("apply");
    const inlineRequest = await waitApplyRequest("68b apply 请求");
    const inlineBody = JSON.stringify(inlineRequest.body);
    assert.ok(inlineBody.includes("C-USER-TEXT"), "AI 原地微调提交内容必须为提交时内容：" + inlineBody);
    assert.equal(inlineBody.includes("LATE-TEXT"), false, "在途新增内容不得进入 AI 微调请求");
    return { addInserted, inlineInserted, addBody: addRequest.body, inlineBody: inlineRequest.body };
  });

  await runScenario("69 提交期间重复点击快捷键与触屏编辑不得重复提交", async () => {
    const fixture = makeR5Fixture("69a");
    await lifecycleOpen("69a", fixture);
    await waitReviewCounter("1/4", "69a 初始四位置");
    await openManualBlockEditor(0);
    await setManualTextareaValue("第一章在途内容");
    await holdNet("apply");
    await clickFinishButton();
    await waitHeld("69a");
    const repeat = await rawClickByText("确认审阅结果", "69a 重复点击提交");
    const focus = await evalPage(`(() => { const ta = ${MANUAL_TEXTAREA}; if (!ta) return null; const r = ta.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    if (focus) await mouseClick(focus.x, focus.y);
    await pressCtrlEnter();
    await rawClickByText("删此段", "69a 在途删段");
    const unitKeep = await evalPage(`(() => { const item = document.querySelector('[data-testid="agent-inline-review"] [data-change-index="0"]'); if (!item) return null; const el = [...item.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === '保留'); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    if (unitKeep) await mouseClick(unitKeep.x, unitKeep.y);
    await flushFrames(3);
    const during = await netState();
    assert.equal(during.applies, 1, "在途期间不得产生重复提交：" + JSON.stringify(during));
    const deleted = await reviewContextBlockText(0);
    assert.equal(deleted.includes("已标记删段"), false, "在途期间不得产生新的删段编辑");
    const value = await manualEditorValue();
    assert.equal(value, "第一章在途内容", "在途期间输入内容不得变化");
    await releaseNet("apply");
    await waitPage(`window.__4b2.net.heldCount() === 0`, "69a 请求释放", 8000);
    const after = await netState();
    assert.equal(after.applies, 1, "释放后仍只应有一次提交请求");

    // 触屏批改入口：在途期间点击不得打开抽屉，也不得产生第二次提交
    const touchFixture = makeR5Fixture("69b");
    await lifecycleOpen("69b", touchFixture);
    await waitReviewCounter("1/4", "69b 初始四位置");
    await evalPage(`(() => { const host = document.querySelector('#agent-portal-host'); if (host) host.style.width = '340px'; const frame = document.querySelector('#agent-frame'); if (frame) frame.style.width = '340px'; window.dispatchEvent(new Event('resize')); return true; })()`);
    await waitPage(`document.querySelector('[data-testid="agent-inline-review"]').getAttribute('data-touch-mode') === "true"`, "69b 进入触屏模式", 6000);
    await holdNet("apply");
    await clickFinishButton();
    await waitHeld("69b");
    const touchEntry = await evalPage(`(() => { const el = document.querySelector('[data-testid="agent-inline-review"] [data-touch-markup-entry]'); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    assert.ok(touchEntry, "触屏模式应提供批改入口");
    await mouseClick(touchEntry.x, touchEntry.y);
    await flushFrames(3);
    const sheetOpen = await evalPage(`!!document.querySelector('[data-testid="agent-touch-sheet"]')`);
    assert.equal(sheetOpen, false, "在途期间不得打开触屏批改抽屉");
    const touchDuring = await netState();
    assert.equal(touchDuring.applies, 1, "触屏点击不得产生重复提交：" + JSON.stringify(touchDuring));
    await releaseNet("apply");
    await waitPage(`window.__4b2.net.heldCount() === 0`, "69b 请求释放", 8000);
    const touchAfter = await netState();
    assert.equal(touchAfter.applies, 1, "释放后仍只应有一次提交请求");
    return { repeat, during, after, value, touchDuring, touchAfter };
  });

  await runScenario("70 提交失败恢复编辑后重试成功且请求与章节状态正确", async () => {
    const fixture = makeR5Fixture("70");
    await lifecycleOpen("70", fixture);
    await waitReviewCounter("1/4", "70 初始四位置");
    await manualEditBlockViaTextarea(0, "第一章重试内容");
    await setNetFlag("failApply", true);
    await clickFinishButton();
    await waitPage(`window.__net.applies.length >= 1`, "70 首次请求已发出", 8000);
    const alertText = await waitReviewAlert("70 失败提示");
    const failed = await crossScopeSnapshot();
    assert.equal(failed.mounted, true, "失败后审阅不得卸载");
    const retained = await manualBlockEffectiveText(0);
    assert.equal(retained, "第一章重试内容", "失败后编辑必须完整保留");
    await setNetFlag("failApply", false);
    await clickFinishButton();
    const request = await waitApplyRequest("70 重试请求");
    const body = JSON.stringify(request.body);
    assert.ok(body.includes("第一章重试内容"), "重试请求必须使用当前内容：" + body);
    const net = await netState();
    assert.equal(net.applies, 2, "必须恰好两次请求（一次失败一次成功）");
    await waitPage(`!document.querySelector('[data-testid="agent-inline-review"]')`, "70 重试成功后审阅关闭", 8000);
    const stored = await storedRun("run-4b2-life-70");
    assert.equal(stored.changes.find((change) => change.id === "change-one").state, "applied");
    assert.equal(stored.changes.find((change) => change.id === "change-two").state, "pending");
    return { alertText, body: request.body, states: stored.changes.map((change) => change.state) };
  });

  /* ============ 4b-3 英文环境新增 71-78 ============ */

  await runScenario("71 英文环境提交确认面板", async () => {
    try {
      const fixture = makeR5Fixture("71");
      await lifecycleOpen("71", fixture);
      await waitReviewCounter("1/4", "71 初始四位置");
      await manualEditBlockViaTextarea(0, "第一章英文确认草稿");
      await navigateUntilScope("第二章", "下一处", "71 切到第二章");
      await setAppLocale4b3("en");
      await waitPage(`(() => { const rootEl = document.querySelector('[data-testid="agent-inline-review"]'); return !!rootEl && [...rootEl.querySelectorAll('button')].some((b) => (b.textContent || '').trim() === 'Keep all'); })()`, "71 英文按钮渲染", 5000);
      await clickFinishButtonEn();
      await waitPage(`!!document.querySelector('[data-testid="agent-cross-scope-guard"]')`, "71 英文确认面板出现", 5000);
      await flushFrames(2);
      const labels = await guardButtonLabels();
      const text = await guardPanelText();
      assert.deepEqual(labels, [EN_GUARD.cancel, EN_GUARD.keepSubmit, EN_GUARD.discardSubmit], "英文提交确认按钮顺序与文案必须正确：" + JSON.stringify(labels));
      for (const piece of [EN_GUARD.promptSubmit, EN_GUARD.descCancel, EN_GUARD.descKeepSubmit, EN_GUARD.descDiscardSubmit, "Manual edits and paragraph deletions", "第一章 甲卷"]) {
        assert.ok(text.includes(piece), "英文提交确认面板缺少文案：" + piece + " · 实际：" + text);
      }
      assertNoChineseGuardCopy(text, "71 英文提交确认面板");
      const state = await crossScopeSnapshot();
      const net = await netState();
      assert.equal(net.applies, 0, "确认前不得发送 apply 请求：" + JSON.stringify(net));
      assert.equal(state.mounted, true, "确认面板打开期间审阅必须保持挂载");
      return { labels, applies: net.applies, text: text.slice(0, 170) };
    } finally {
      await restore4b3Environment();
    }
  });

  await runScenario("72 英文环境还原确认面板", async () => {
    try {
      const fixture = makeR5Fixture("72");
      await lifecycleOpen("72", fixture);
      await waitReviewCounter("1/4", "72 初始四位置");
      await manualEditBlockViaTextarea(0, "第一章英文还原保留");
      await navigateUntilScope("第二章", "下一处", "72 切到第二章");
      await manualEditBlockViaTextarea(0, "第二章英文还原内容");
      await setAppLocale4b3("en");
      await clickRejectAllButtonEn();
      await waitPage(`!!document.querySelector('[data-testid="agent-cross-scope-guard"]')`, "72 英文还原确认面板出现", 5000);
      await flushFrames(2);
      const labels = await guardButtonLabels();
      const text = await guardPanelText();
      assert.deepEqual(labels, [EN_GUARD.cancel, EN_GUARD.keepReject, EN_GUARD.discardReject], "英文还原确认按钮顺序与文案必须正确：" + JSON.stringify(labels));
      for (const piece of [EN_GUARD.promptReject, EN_GUARD.descCancel, EN_GUARD.descKeepReject, EN_GUARD.descDiscardReject, "Manual edits and paragraph deletions", "第一章 甲卷"]) {
        assert.ok(text.includes(piece), "英文还原确认面板缺少文案：" + piece + " · 实际：" + text);
      }
      assertNoChineseGuardCopy(text, "72 英文还原确认面板");
      let state = await crossScopeSnapshot();
      let net = await netState();
      assert.equal(net.applies, 0, "还原确认前不得发送 apply");
      assert.equal(net.rejects, 0, "还原确认前不得发送 reject");
      assert.equal(state.mounted, true);
      await clickGuardButton(EN_GUARD.cancel);
      await waitPage(`!document.querySelector('[data-testid="agent-cross-scope-guard"]')`, "72 英文返回处理关闭面板", 4000);
      net = await netState();
      assert.equal(net.rejects, 0, "取消后不得发送 reject");
      assert.equal(net.applies, 0, "取消后不得发送 apply");
      await clickRejectAllButtonEn();
      await waitPage(`!!document.querySelector('[data-testid="agent-cross-scope-guard"]')`, "72 再次打开英文还原确认", 5000);
      await clickGuardButton(EN_GUARD.keepReject);
      await waitPage(`window.__net.rejects.length === 1`, "72 英文还原请求已发出", 8000);
      const requests = await rejectsSnapshot();
      assert.equal(requests.length, 1, "必须恰好一次 PATCH reject");
      assert.equal(requests[0].body.op, "reject");
      assert.equal(requests[0].body.changeId, "change-two", "还原必须针对当前第二章");
      const notice = await waitReviewNotice4b3("72 英文还原保留提示");
      assert.equal(notice, EN_GUARD.noticeProcessed, "还原成功后必须显示英文保留提示");
      const stored = await storedRun("run-4b2-life-72");
      assert.equal(stored.changes.find((change) => change.id === "change-two").state, "reverted");
      assert.equal(stored.changes.find((change) => change.id === "change-one").state, "pending");
      const end = await crossScopeSnapshot();
      assert.equal(end.mounted, true, "还原成功后审阅应保持挂载以处理其他章节");
      net = await netState();
      assert.equal(net.applies, 0, "还原路径不得发送 apply");
      await setAppLocale4b3("zh");
      const firstDraft = await manualBlockEffectiveText(0);
      assert.equal(firstDraft, "第一章英文还原保留", "还原当前章节并保留其他章节后，其他章节草稿必须保留");
      return { labels, notice, firstDraft, rejects: requests.length };
    } finally {
      await restore4b3Environment();
    }
  });

  await runScenario("73 英文环境放弃其他章节编辑的操作说明", async () => {
    try {
      const fixture = makeR5Fixture("73");
      await lifecycleOpen("73", fixture);
      await waitReviewCounter("1/4", "73 初始四位置");
      await manualEditBlockViaTextarea(0, "第一章英文说明草稿");
      await navigateUntilScope("第二章", "下一处", "73 切到第二章");
      await manualEditBlockViaTextarea(0, "第二章英文说明草稿");
      await navigateUntilScope("第一章", "上一处", "73 回到第一章");
      await setAppLocale4b3("en");
      await clickFinishButtonEn();
      await waitPage(`!!document.querySelector('[data-testid="agent-cross-scope-guard"]')`, "73 英文确认面板出现", 5000);
      await flushFrames(2);
      const labels = await guardButtonLabels();
      const text = await guardPanelText();
      assert.deepEqual(labels, [EN_GUARD.cancel, EN_GUARD.discardSubmit], "初始章节无法保留其他章节时必须只提供返回与放弃提交：" + JSON.stringify(labels));
      assert.equal(labels.includes(EN_GUARD.keepSubmit), false, "初始章节不得展示无法兑现的保留选项");
      for (const piece of [EN_GUARD.promptSubmit, EN_GUARD.descCancel, EN_GUARD.descCannotKeep, EN_GUARD.descDiscardSubmit, "Manual edits and paragraph deletions", "第二章 乙卷"]) {
        assert.ok(text.includes(piece), "英文放弃说明缺少文案：" + piece + " · 实际：" + text);
      }
      assertNoChineseGuardCopy(text, "73 英文放弃说明");
      const state = await crossScopeSnapshot();
      const net = await netState();
      assert.equal(net.applies, 0, "确认前不得发送 apply");
      assert.equal(state.mounted, true);
      await clickGuardButton(EN_GUARD.cancel);
      await waitPage(`!document.querySelector('[data-testid="agent-cross-scope-guard"]')`, "73 英文返回处理", 4000);
      const after = await netState();
      assert.equal(after.applies, 0, "取消后不得发送 apply");
      await setAppLocale4b3("zh");
      const firstDraft = await manualBlockEffectiveText(0);
      assert.equal(firstDraft, "第一章英文说明草稿", "取消放弃后第一章编辑必须保留");
      await navigateUntilScope("第二章", "下一处", "73 中文复检第二章");
      const secondDraft = await manualBlockEffectiveText(0);
      assert.equal(secondDraft, "第二章英文说明草稿", "取消放弃后第二章编辑必须保留");
      return { labels, firstDraft, secondDraft, applies: after.applies };
    } finally {
      await restore4b3Environment();
    }
  });

  await runScenario("74 提交成功后的英文保留提示", async () => {
    try {
      const fixture = makeR5Fixture("74");
      await lifecycleOpen("74", fixture);
      await waitReviewCounter("1/4", "74 初始四位置");
      await manualEditBlockViaTextarea(0, "第一章保留草稿");
      await navigateUntilScope("第二章", "下一处", "74 切到第二章");
      await manualEditBlockViaTextarea(0, "第二章提交草稿");
      await setAppLocale4b3("en");
      await clickFinishButtonEn();
      await waitPage(`!!document.querySelector('[data-testid="agent-cross-scope-guard"]')`, "74 英文确认面板出现", 5000);
      await clickGuardButton(EN_GUARD.keepSubmit);
      const request = await waitApplyRequest("74 英文保留提交请求");
      const selection = request.body.selections[0];
      assert.equal(selection.id, "change-two", "提交必须属于当前第二章");
      const bodyText = JSON.stringify(selection);
      assert.ok(bodyText.includes("第二章提交草稿"), "提交请求必须包含当前章节内容：" + bodyText);
      assert.equal(bodyText.includes("第一章保留草稿"), false, "提交请求不得夹带其他章节草稿：" + bodyText);
      const notice = await waitReviewNotice4b3("74 英文提交保留提示");
      assert.equal(notice, EN_GUARD.noticeSubmit, "提交成功后必须显示英文保留提示");
      await waitScopeTitle("第一章", "74 提交后落到第一章", 6000);
      const mid = await crossScopeSnapshot();
      assert.equal(mid.mounted, true, "保留其他章节编辑时审阅不得卸载");
      const net = await netState();
      assert.equal(net.applies, 1, "必须恰好一次提交请求");
      const stored = await storedRun("run-4b2-life-74");
      assert.equal(stored.changes.find((change) => change.id === "change-two").state, "applied");
      assert.equal(stored.changes.find((change) => change.id === "change-one").state, "pending");
      const body = (await crossScopeSnapshot()).lifecycle;
      assert.equal(body.mounted, true);
      await setAppLocale4b3("zh");
      const firstDraft = await manualBlockEffectiveText(0);
      assert.equal(firstDraft, "第一章保留草稿", "提交第二章后第一章草稿必须保留");
      return { notice, selectionId: selection.id, states: stored.changes.map((change) => change.state), firstDraft };
    } finally {
      await restore4b3Environment();
    }
  });

  await runScenario("75 面板打开期间中英文切换", async () => {
    try {
      const fixture = makeR5Fixture("75");
      await lifecycleOpen("75", fixture);
      await waitReviewCounter("1/4", "75 初始四位置");
      await manualEditBlockViaTextarea(0, "第一章切换语言草稿");
      await navigateUntilScope("第二章", "下一处", "75 切到第二章");
      await clickFinishButton();
      await waitPage(`!!document.querySelector('[data-testid="agent-cross-scope-guard"]')`, "75 中文确认面板出现", 5000);
      await flushFrames(2);
      const zhLabels = await guardButtonLabels();
      const zhText = await guardPanelText();
      assert.ok(zhLabels.includes("返回处理") && zhLabels.includes("仅提交本章并保留其他章节编辑"), "中文面板按钮应正确：" + JSON.stringify(zhLabels));
      assert.ok(zhText.includes("其他章节仍有未提交的编辑。提交当前章节只会写入本章已确认的修订。"));
      assert.ok(zhText.includes("手动批改与删段"), "中文面板应显示中文编辑类型");
      await setAppLocale4b3("en");
      await waitPage(`(() => { const guard = document.querySelector('[data-testid="agent-cross-scope-guard"]'); return !!guard && (guard.textContent || '').includes(${JSON.stringify(EN_GUARD.promptSubmit)}); })()`, "75 切换英文后确认面板更新", 5000);
      const enLabels = await guardButtonLabels();
      const enText = await guardPanelText();
      assert.deepEqual(enLabels, [EN_GUARD.cancel, EN_GUARD.keepSubmit, EN_GUARD.discardSubmit], "切换英文后按钮文案必须更新且面板保持打开");
      for (const piece of [EN_GUARD.promptSubmit, EN_GUARD.descCancel, EN_GUARD.descKeepSubmit, EN_GUARD.descDiscardSubmit, "Manual edits and paragraph deletions", "第一章 甲卷"]) {
        assert.ok(enText.includes(piece), "切换英文后面板缺少文案：" + piece + " · 实际：" + enText);
      }
      assertNoChineseGuardCopy(enText, "75 英文切换面板");
      await setAppLocale4b3("zh");
      await waitPage(`(() => { const guard = document.querySelector('[data-testid="agent-cross-scope-guard"]'); return !!guard && (guard.textContent || '').includes("其他章节仍有未提交的编辑。提交当前章节只会写入本章已确认的修订。"); })()`, "75 切回中文后确认面板更新", 5000);
      const backLabels = await guardButtonLabels();
      assert.ok(backLabels.includes("返回处理") && backLabels.includes("仅提交本章并保留其他章节编辑"), "切回中文后按钮必须恢复中文：" + JSON.stringify(backLabels));
      await setAppLocale4b3("en");
      await waitPage(`(() => { const guard = document.querySelector('[data-testid="agent-cross-scope-guard"]'); return !!guard && (guard.textContent || '').includes(${JSON.stringify(EN_GUARD.descDiscardSubmit)}); })()`, "75 再次切英文", 5000);
      await clickGuardButton(EN_GUARD.cancel);
      await waitPage(`!document.querySelector('[data-testid="agent-cross-scope-guard"]')`, "75 英文返回处理关闭面板", 4000);
      const net = await netState();
      assert.equal(net.applies, 0, "语言切换及取消不得发送提交请求");
      const end = await crossScopeSnapshot();
      assert.equal(end.mounted, true);
      await setAppLocale4b3("zh");
      await navigateUntilScope("第一章", "上一处", "75 中文返回第一章");
      const firstDraft = await manualBlockEffectiveText(0);
      assert.equal(firstDraft, "第一章切换语言草稿", "语言切换后取消提交必须保留第一章草稿");
      return { zhLabels, enLabels, backLabels, applies: net.applies };
    } finally {
      await restore4b3Environment();
    }
  });

  await runScenario("76 英文窄屏长按钮换行可见性与真实点击", async () => {
    try {
      const fixture = makeR5Fixture("76");
      await lifecycleOpen("76", fixture);
      await waitReviewCounter("1/4", "76 初始四位置");
      await manualEditBlockViaTextarea(0, "第一章窄屏草稿");
      await navigateUntilScope("第二章", "下一处", "76 切到第二章");
      await setAppLocale4b3("en");
      await evalPage(`(() => {
        const host = document.querySelector('#agent-portal-host');
        if (host) host.style.width = '250px';
        const frame = document.querySelector('#agent-frame');
        if (frame) frame.style.width = '250px';
        const scroller = document.querySelector('#agent-scroller');
        if (scroller) scroller.scrollTop = 0;
        window.dispatchEvent(new Event('resize'));
        return true;
      })()`);
      await flushFrames(4);
      await clickFinishButtonEn();
      await waitPage(`!!document.querySelector('[data-testid="agent-cross-scope-guard"]')`, "76 窄屏英文确认面板出现", 5000);
      await flushFrames(2);
      await evalPage(`(() => { const guard = document.querySelector('[data-testid="agent-cross-scope-guard"]'); if (!guard) return false; guard.scrollIntoView({ block: 'center' }); return true; })()`);
      await flushFrames(3);
      const metrics = await evalPage(`(() => {
        const guard = document.querySelector('[data-testid="agent-cross-scope-guard"]');
        const frame = document.querySelector('#agent-frame');
        const rootEl = document.querySelector('[data-testid="agent-inline-review"]');
        if (!guard || !frame || !rootEl) return null;
        const gr = guard.getBoundingClientRect();
        const fr = frame.getBoundingClientRect();
        const rr = rootEl.getBoundingClientRect();
        const buttons = [...guard.querySelectorAll('button')].map((b) => {
          const rect = b.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(b);
          const lineTops = [...new Set([...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0).map((r) => Math.round(r.top)))];
          const cs = getComputedStyle(b);
          return {
            text: (b.textContent || '').trim(),
            left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height,
            scrollWidth: b.scrollWidth, clientWidth: b.clientWidth, scrollHeight: b.scrollHeight, clientHeight: b.clientHeight,
            lineCount: Math.max(1, lineTops.length), whiteSpace: cs.whiteSpace, lineHeight: cs.lineHeight, fontSize: cs.fontSize,
          };
        });
        return {
          frame: { left: fr.left, right: fr.right, width: fr.width },
          root: { left: rr.left, right: rr.right, width: rr.width },
          guard: { left: gr.left, right: gr.right, top: gr.top, bottom: gr.bottom, width: gr.width, height: gr.height },
          viewport: { w: window.innerWidth, h: window.innerHeight },
          buttons,
        };
      })()`);
      assert.ok(metrics, "必须能读取窄屏确认面板几何");
      assert.ok(metrics.frame.width <= 251, "必须处于窄屏宽度：" + metrics.frame.width);
      assert.deepEqual(metrics.buttons.map((button) => button.text), [EN_GUARD.cancel, EN_GUARD.keepSubmit, EN_GUARD.discardSubmit], "窄屏英文按钮文案必须完整：" + JSON.stringify(metrics.buttons.map((b) => b.text)));
      for (const button of metrics.buttons) {
        assert.ok(button.left >= Math.max(0, metrics.guard.left - 0.5), "按钮不得溢出确认面板左侧：" + JSON.stringify(button));
        assert.ok(button.right <= metrics.guard.right + 0.5, "按钮不得溢出确认面板右侧：" + JSON.stringify(button));
        assert.ok(button.right <= metrics.frame.right + 0.5, "按钮不得溢出宿主：" + JSON.stringify(button));
        assert.ok(button.top >= 0 && button.bottom <= metrics.viewport.h, "按钮必须位于可视区域内：" + JSON.stringify(button));
        assert.ok(button.scrollWidth <= button.clientWidth + 1, "按钮不得横向溢出：" + JSON.stringify(button));
        assert.ok(button.scrollHeight <= button.clientHeight + 1, "按钮文字不得垂直溢出：" + JSON.stringify(button));
      }
      for (let i = 0; i < metrics.buttons.length; i += 1) {
        for (let j = i + 1; j < metrics.buttons.length; j += 1) {
          const a = metrics.buttons[i];
          const b = metrics.buttons[j];
          const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
          const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
          assert.equal(overlapX > 0.5 && overlapY > 0.5, false, "按钮之间不得重叠：" + JSON.stringify([a, b]));
        }
      }
      const wrapped = metrics.buttons.filter((button) => button.lineCount >= 2 || button.height > 34);
      assert.ok(wrapped.length >= 1, "窄屏英文长按钮必须换行而非单行溢出：" + JSON.stringify(metrics.buttons));
      await clickGuardButton(EN_GUARD.keepSubmit);
      const request = await waitApplyRequest("76 窄屏英文提交请求");
      assert.equal(request.body.selections[0].id, "change-two", "窄屏真实点击提交必须属于第二章");
      const notice = await waitReviewNotice4b3("76 窄屏英文保留提示");
      assert.equal(notice, EN_GUARD.noticeSubmit);
      const end = await crossScopeSnapshot();
      assert.equal(end.mounted, true, "窄屏保留提交后审阅必须保持挂载");
      return {
        width: metrics.frame.width,
        buttons: metrics.buttons.map((button) => ({ text: button.text, h: Math.round(button.height * 10) / 10, lines: button.lineCount, sh: button.scrollHeight, ch: button.clientHeight })),
        notification: notice,
      };
    } finally {
      await restore4b3Environment();
    }
  });

  await runScenario("77 英文暗色模式下的确认取消及还原", async () => {
    try {
      const fixture = makeR5Fixture("77");
      await lifecycleOpen("77", fixture);
      await waitReviewCounter("1/4", "77 初始四位置");
      await manualEditBlockViaTextarea(0, "第一章暗色草稿");
      await navigateUntilScope("第二章", "下一处", "77 切到第二章");
      await manualEditBlockViaTextarea(0, "第二章暗色草稿");
      await setAppLocale4b3("en");
      await setDark4b3(true);
      const darkOn = await evalPage(`document.documentElement.classList.contains('dark')`);
      assert.equal(darkOn, true, "必须进入暗色模式");
      await clickFinishButtonEn();
      await waitPage(`!!document.querySelector('[data-testid="agent-cross-scope-guard"]')`, "77 暗色英文确认面板出现", 5000);
      await flushFrames(2);
      const confirmState = await evalPage(`(() => {
        const guard = document.querySelector('[data-testid="agent-cross-scope-guard"]');
        if (!guard) return null;
        const cs = getComputedStyle(guard);
        return {
          dark: document.documentElement.classList.contains('dark'),
          bg: cs.backgroundColor,
          color: cs.color,
          text: (guard.textContent || '').replace(/\\s+/g, ' ').trim(),
          labels: [...guard.querySelectorAll('button')].map((b) => (b.textContent || '').trim()),
        };
      })()`);
      assert.ok(confirmState, "暗色模式必须显示确认面板");
      assert.equal(confirmState.dark, true);
      assert.notEqual(confirmState.bg, "rgba(0, 0, 0, 0)", "暗色确认面板必须有可见背景");
      assert.deepEqual(confirmState.labels, [EN_GUARD.cancel, EN_GUARD.keepSubmit, EN_GUARD.discardSubmit]);
      assert.ok(confirmState.text.includes(EN_GUARD.promptSubmit));
      assertNoChineseGuardCopy(confirmState.text, "77 暗色英文确认面板");
      await clickGuardButton(EN_GUARD.cancel);
      await waitPage(`!document.querySelector('[data-testid="agent-cross-scope-guard"]')`, "77 暗色英文返回处理", 4000);
      let net = await netState();
      assert.equal(net.applies, 0, "暗色取消不得发送 apply");
      assert.equal(net.rejects, 0, "暗色取消不得发送 reject");
      const afterCancel = await crossScopeSnapshot();
      assert.equal(afterCancel.mounted, true);
      assert.ok(afterCancel.lifecycle.changes.every((change) => change.state === "pending"), "暗色取消后两章必须保持 pending");
      await clickRejectAllButtonEn();
      await waitPage(`!!document.querySelector('[data-testid="agent-cross-scope-guard"]')`, "77 暗色英文还原确认面板出现", 5000);
      await flushFrames(2);
      const rejectState = await evalPage(`(() => {
        const guard = document.querySelector('[data-testid="agent-cross-scope-guard"]');
        if (!guard) return null;
        const cs = getComputedStyle(guard);
        return {
          dark: document.documentElement.classList.contains('dark'),
          bg: cs.backgroundColor,
          color: cs.color,
          text: (guard.textContent || '').replace(/\\s+/g, ' ').trim(),
          labels: [...guard.querySelectorAll('button')].map((b) => (b.textContent || '').trim()),
        };
      })()`);
      assert.ok(rejectState, "暗色模式必须显示还原确认面板");
      assert.equal(rejectState.dark, true);
      assert.notEqual(rejectState.bg, "rgba(0, 0, 0, 0)", "暗色还原确认面板必须有可见背景");
      assert.deepEqual(rejectState.labels, [EN_GUARD.cancel, EN_GUARD.keepReject, EN_GUARD.discardReject]);
      for (const piece of [EN_GUARD.promptReject, EN_GUARD.descCancel, EN_GUARD.descKeepReject, EN_GUARD.descDiscardReject]) {
        assert.ok(rejectState.text.includes(piece), "暗色英文还原确认缺少文案：" + piece + " · 实际：" + rejectState.text);
      }
      assertNoChineseGuardCopy(rejectState.text, "77 暗色英文还原确认面板");
      await clickGuardButton(EN_GUARD.discardReject);
      await waitPage(`window.__net.rejects.length === 1`, "77 暗色英文还原请求已发出", 8000);
      const rejects = await rejectsSnapshot();
      assert.equal(rejects.length, 1, "必须恰好一次 PATCH reject");
      assert.equal(rejects[0].body.op, "reject");
      assert.equal(rejects[0].body.changeId, "change-two", "还原必须针对当前第二章");
      const stored = await storedRun("run-4b2-life-77");
      assert.equal(stored.changes.find((change) => change.id === "change-two").state, "reverted");
      assert.equal(stored.changes.find((change) => change.id === "change-one").state, "pending");
      net = await netState();
      assert.equal(net.applies, 0, "暗色还原路径不得发送 apply");
      await waitPage(`!document.querySelector('[data-testid="agent-inline-review"]')`, "77 暗色放弃还原后审阅结束卸载", 8000);
      const end = await crossScopeSnapshot();
      assert.equal(end.mounted, false, "放弃其他章节编辑并还原当前章节后本轮审阅结束");
      return { confirmLabels: confirmState.labels, rejectLabels: rejectState.labels, rejects: rejects.length, states: stored.changes.map((change) => change.state) };
    } finally {
      await restore4b3Environment();
    }
  });

  await runScenario("78 中文章节标题用户正文与AI修订内容保持原样", async () => {
    try {
      const fixture = makeR5Fixture("78");
      await lifecycleOpen("78", fixture);
      await waitReviewCounter("1/4", "78 初始四位置");
      await manualEditBlockViaTextarea(3, "作者手动改写的中文正文段落");
      const beforeDraft = await manualBlockEffectiveText(3);
      assert.equal(beforeDraft, "作者手动改写的中文正文段落", "用户手动编辑的中文正文草稿必须可读回");
      const probe = `(() => {
        const rootEl = document.querySelector('[data-testid="agent-inline-review"]');
        if (!rootEl) return null;
        const titleEl = rootEl.querySelector('.truncate');
        const block0 = rootEl.querySelector('[data-context-block-index="0"]');
        const block3 = rootEl.querySelector('[data-context-block-index="3"]');
        const change0 = rootEl.querySelector('[data-change-index="0"]');
        return {
          title: titleEl ? (titleEl.textContent || '').trim() : null,
          p0: block0 && block0.querySelector('p') ? (block0.querySelector('p').textContent || '') : null,
          p3: block3 && block3.querySelector('p') ? (block3.querySelector('p').textContent || '') : null,
          edit0: change0 ? (change0.textContent || '') : null,
          chrome: rootEl.textContent || '',
        };
      })()`;
      const before = await evalPage(probe);
      assert.ok(before, "必须能读取中文原文");
      assert.equal(before.title, "第一章 甲卷", "中文章节标题初始值正确");
      assert.ok(before.p0 && before.p0.includes("卷A第01段") && before.p0.includes("标记0号原文") && before.p0.includes("山雨落在青石板上"), "中文原文段落应存在：" + before.p0);
      assert.ok(before.edit0 && before.edit0.includes("标记1号原文") && before.edit0.includes("标记1号修订") && before.edit0.includes("独立一甲"), "AI 修订内容与理由应为中文：" + before.edit0.slice(0, 160));
      assert.ok(before.p3 && before.p3.includes("第04段"), "中文原文段落应存在：" + before.p3);
      assert.ok(before.chrome.includes("审阅修订"), "中文环境系统文案应为中文");
      await setAppLocale4b3("en");
      await waitPage(`(() => { const rootEl = document.querySelector('[data-testid="agent-inline-review"]'); return !!rootEl && (rootEl.textContent || '').includes('Review changes'); })()`, "78 英文系统界面", 5000);
      const after = await evalPage(probe);
      assert.ok(after, "切换英文后必须能读取内容");
      assert.equal(after.title, "第一章 甲卷", "中文章节标题必须保持原样");
      assert.equal(after.p0, before.p0, "作者原文段落必须在英文环境保持完全一致");
      assert.equal(after.p3, before.p3, "作者手动编辑的中文正文显示必须在英文环境保持完全一致");
      assert.ok(after.edit0 && after.edit0.includes("标记1号原文") && after.edit0.includes("标记1号修订") && after.edit0.includes("独立一甲"), "AI 修订前后内容与中文理由必须保持原样：" + after.edit0.slice(0, 200));
      assert.ok(after.chrome.includes("Review changes"), "系统界面文案应切换为英文");
      assert.ok(after.chrome.includes("Manual tweak"), "手动微调系统徽标应切换为英文");
      assert.equal(after.chrome.includes("审阅修订"), false, "系统文案不得残留中文（作者内容除外）");
      assert.ok(after.chrome.includes("第一章 甲卷") && after.chrome.includes("第04段"), "不得通过过滤全部中文字符误判作者内容");
      await setAppLocale4b3("zh");
      const afterDraft = await manualBlockEffectiveText(3);
      assert.equal(afterDraft, "作者手动改写的中文正文段落", "语言切换后用户手动编辑的中文正文必须保持原样");
      return { title: after.title, p0: after.p0.slice(0, 40), p3Sample: after.p3.slice(0, 60), edit0Sample: after.edit0.slice(0, 80), afterDraft };
    } finally {
      await restore4b3Environment();
    }
  });

  assert.deepEqual(pageErrors, [], "页面不得出现未捕获异常：" + pageErrors.join(" | "));
  console.log("[remediation-4b2-ui] scenarios passed=" + passes.length + " failed=" + failures.length);
  if (failures.length > 0) {
    for (const failure of failures) console.error("[remediation-4b2-ui] FAILED SCENARIO " + failure.name + "\n" + failure.message);
    process.exitCode = 1;
  }
} catch (error) {
  console.error("[remediation-4b2-ui] FAILED:", error);
  if (pageErrors.length > 0) console.error("[remediation-4b2-ui] pageErrors:", pageErrors);
  if (consoleErrors.length > 0) console.error("[remediation-4b2-ui] consoleErrors:", consoleErrors.slice(-8));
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
  if (browserReport) console.log("[remediation-4b2-ui] browser shutdown: graceful=" + browserReport.graceful + " exited=" + browserReport.exited);
  if (browserReport && browserReport.exited !== true) cleanupErrors.push("浏览器子进程未在超时内退出");
  try {
    if (closeServer) await withTimeout(closeServer(), 5000, "关闭静态服务");
  } catch (error) {
    cleanupErrors.push("静态服务关闭失败：" + (error instanceof Error ? error.message : String(error)));
  }
  try {
    const report = await removeTempDir(tmpDir);
    console.log("[remediation-4b2-ui] temp dir removed: attempts=" + report.attempts + " retries=" + report.retries);
  } catch (error) {
    cleanupErrors.push("临时目录清理失败：" + (error instanceof Error ? error.message : String(error)));
  }
  for (const message of cleanupErrors) console.error("[remediation-4b2-ui] CLEANUP ERROR:", message);
  if (cleanupErrors.length > 0 && !process.exitCode) process.exitCode = 1;
}
