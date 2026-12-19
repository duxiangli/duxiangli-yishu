/**
 * 阶段 4b-1 真实浏览器专项回归（Edge headless + CDP，零外网）：
 *  1. 用生产 useAiChat 与实际 React 19.3.1 状态更新驱动 18 项并发/竞态场景；
 *  2. 用生产 AiPanel + ChatHistorySheet 验证历史抽屉异步关闭竞态、旧请求失败提示与
 *     最大标签提示保留；
 *  3. 所有网络由受控 fetch 模拟，并发顺序完全由可手工释放的 Promise 控制，不以固定
 *     sleep 决定胜负；每个场景后都断言标签上限、非空 sessionId 唯一、activeKey 存在。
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
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-remediation-4b1-ui-"));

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
  if (!resolved.startsWith(tmpRoot + path.sep) || !path.basename(resolved).startsWith("yanfield-remediation-4b1-ui-")) {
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
      console.error("[remediation-4b1-ui] Browser.close 未完成：" + (error instanceof Error ? error.message : String(error)));
    }
    try {
      await connection.close();
    } catch {
      /* 连接关闭失败会在下方子进程退出分支兜底 */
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
      await delay(60);
    }
    throw new Error(label + " 超时（" + ms + "ms），最后状态：" + JSON.stringify(last));
  })();
}

/* ---------------- 测试夹具（生产 Hook + 生产 AiPanel） ---------------- */

const harnessSource = `
import * as React from "react";
import { createRoot } from "react-dom/client";
import { ToastProvider } from "@/components/ui/kit";
import { useAiChat } from "@/components/ai/use-ai-chat";
import { AiPanel } from "@/components/ai/AiPanel";
import * as cacheStore from "@/lib/ui/session-cache";
import { AGENTS, DEFAULT_APP_SETTINGS } from "@/lib/types";

const api = (window.__4b = {});
const net = (window.__net = {});
const ISO = "2026-01-01T00:00:00.000Z";
const nativeRequestFrame = window.requestAnimationFrame.bind(window);
const nativeCancelFrame = window.cancelAnimationFrame.bind(window);
const frameState = { hold: false, next: 1, entries: new Map() };
window.requestAnimationFrame = (callback) => {
  if (!frameState.hold) return nativeRequestFrame(callback);
  const id = -frameState.next;
  frameState.next += 1;
  frameState.entries.set(id, callback);
  return id;
};
window.cancelAnimationFrame = (id) => {
  if (id < 0 && frameState.entries.has(id)) {
    frameState.entries.delete(id);
    return;
  }
  nativeCancelFrame(id);
};
api.raf = {
  hold() { frameState.hold = true; return true; },
  release() {
    frameState.hold = false;
    const callbacks = [...frameState.entries.values()];
    frameState.entries.clear();
    for (const callback of callbacks) callback(performance.now());
    return callbacks.length;
  },
  pending() { return frameState.entries.size; },
};

const json = (body, status) => new Response(JSON.stringify(body), {
  status: status || 200,
  headers: { "content-type": "application/json" },
});

const makeGate = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

net.reset = () => {
  for (const gate of net.gates || []) {
    if (!gate.done) {
      gate.done = true;
      gate.reject(new Error("测试重置中止未释放请求"));
    }
  }
  for (const gate of net.listGates || []) {
    if (!gate.done) {
      gate.done = true;
      gate.reject(new Error("测试重置中止未释放列表请求"));
    }
  }
  for (const gate of net.createGates || []) {
    if (!gate.done) {
      gate.done = true;
      gate.reject(new Error("测试重置中止未释放创建请求"));
    }
  }
  net.gates = [];
  net.calls = [];
  net.deferred = new Map();
  net.messagePayloads = new Map();
  net.listDeferred = 0;
  net.listGates = [];
  net.createDeferred = 0;
  net.createGates = [];
  net.aiStreams = [];
  net.chatHoldAbort = false;
  net.agentStreams = [];
  net.agentHoldAbort = false;
  net.deleted = [];
  net.createdSeq = 0;
  net.sessionList = [];
  net.settings = DEFAULT_APP_SETTINGS;
  net.panelNovelId = "panel-init";
  return true;
};
net.reset();

net.deferList = (count) => {
  net.listDeferred += count || 1;
  return net.listDeferred;
};
net.pendingLists = () => (net.listGates || []).filter((gate) => !gate.done).length;
net.respondList = (index, items) => {
  const gate = net.listGates[index];
  if (!gate || gate.done) throw new Error("没有可释放的列表请求：" + index);
  gate.done = true;
  gate.resolve(json({ items: items || net.sessionList || [] }));
  return true;
};
net.failList = (index, message) => {
  const gate = net.listGates[index];
  if (!gate || gate.done) throw new Error("没有可失败的列表请求：" + index);
  gate.done = true;
  gate.reject(new TypeError(message || "list fetch failed"));
  return true;
};
net.deferCreate = (count) => {
  net.createDeferred += count || 1;
  return net.createDeferred;
};
net.pendingCreates = (channel) => (net.createGates || []).filter((gate) => !gate.done && (!channel || gate.channel === channel)).length;
net.createIndex = (channel, ordinal) => {
  const indices = [];
  net.createGates.forEach((gate, index) => { if (!gate.done && (!channel || gate.channel === channel)) indices.push(index); });
  return indices[ordinal || 0];
};
net.respondCreate = (index, id) => {
  const gate = net.createGates[index];
  if (!gate || gate.done) throw new Error("没有可创建的请求：" + index);
  gate.done = true;
  net.createdSeq += 1;
  gate.resolve(json({
    id: id || ("created-" + net.createdSeq),
    title: gate.body.title || "",
    agentId: gate.body.agentId || "supervisor",
    mode: "chat",
    novelId: gate.body.novelId || "",
    chapterId: null,
    createdAt: ISO,
    updatedAt: ISO,
  }, 201));
  return true;
};
net.failCreate = (index, message) => {
  const gate = net.createGates[index];
  if (!gate || gate.done) throw new Error("没有可失败的创建请求：" + index);
  gate.done = true;
  gate.reject(new TypeError(message || "create fetch failed"));
  return true;
};
net.releaseAgentAbort = (index) => {
  const rec = net.agentStreams[index];
  if (!rec || typeof rec.releaseAbort !== "function") return false;
  const fn = rec.releaseAbort;
  rec.releaseAbort = null;
  fn();
  return true;
};
net.releaseChatAbort = (index) => {
  const rec = net.aiStreams[index];
  if (!rec || typeof rec.releaseAbort !== "function") return false;
  const fn = rec.releaseAbort;
  rec.releaseAbort = null;
  fn();
  return true;
};

net.defer = (sid, count) => {
  const next = (net.deferred.get(sid) || 0) + (count || 1);
  net.deferred.set(sid, next);
  return next;
};
net.gatesFor = (sid) => (net.gates || []).filter((gate) => gate.sid === sid);
net.pendingGates = (sid) => net.gatesFor(sid).filter((gate) => !gate.done).length;
net.respond = (sid, payload, index) => {
  const gate = net.gatesFor(sid)[index || 0];
  if (!gate || gate.done) throw new Error("没有可释放的请求：" + sid + "#" + (index || 0));
  gate.done = true;
  gate.resolve(json(payload || { items: [], hasMore: false, beforeId: null }));
  return true;
};
net.fail = (sid, message, index) => {
  const gate = net.gatesFor(sid)[index || 0];
  if (!gate || gate.done) throw new Error("没有可失败的请求：" + sid + "#" + (index || 0));
  gate.done = true;
  gate.reject(new TypeError(message || "fetch failed"));
  return true;
};
net.releaseMany = (actions) => {
  for (const action of actions || []) {
    if (action.fail) net.fail(action.sid, action.message, action.index);
    else net.respond(action.sid, action.payload, action.index);
  }
  return true;
};
net.setMessages = (sid, payload) => {
  net.messagePayloads.set(sid, payload);
  return true;
};

window.fetch = (input, init) => {
  const options = init || {};
  const rawUrl = typeof input === "string" ? input : (input && input.url) || "";
  const full = new URL(rawUrl, window.location.href);
  let pathname = full.pathname;
  if (pathname.startsWith("/yanfield/")) pathname = pathname.slice("/yanfield".length);
  const method = String(options.method || (input && input.method) || "GET").toUpperCase();
  net.calls.push({ method, path: pathname + full.search });

  const messageMatch = /^\\/api\\/chat\\/sessions\\/([^/]+)\\/messages$/.exec(pathname);
  if (messageMatch && method === "GET") {
    const sid = decodeURIComponent(messageMatch[1]);
    const remaining = net.deferred.get(sid) || 0;
    if (remaining > 0) {
      net.deferred.set(sid, remaining - 1);
      const gate = makeGate();
      gate.sid = sid;
      gate.done = false;
      net.gates.push(gate);
      return gate.promise;
    }
    if (net.messagePayloads.has(sid)) return Promise.resolve(json(net.messagePayloads.get(sid)));
    return Promise.resolve(json({ items: [], hasMore: false, beforeId: null }));
  }
  if (messageMatch && method === "POST") return Promise.resolve(json({ ok: true }));

  if (pathname === "/api/chat/sessions" && method === "GET") {
    if (net.listDeferred > 0) {
      net.listDeferred -= 1;
      const gate = makeGate();
      gate.sid = "LIST";
      gate.kind = "list";
      gate.done = false;
      net.listGates.push(gate);
      return gate.promise;
    }
    return Promise.resolve(json({ items: net.sessionList || [] }));
  }
  if (pathname === "/api/chat/sessions" && method === "POST") {
    let body = {};
    try { body = JSON.parse(String(options.body || "{}")); } catch { body = {}; }
    if (net.createDeferred > 0) {
      net.createDeferred -= 1;
      const gate = makeGate();
      gate.sid = "CREATE";
      gate.kind = "create";
      gate.done = false;
      gate.body = body;
      gate.channel = Object.prototype.hasOwnProperty.call(body, "chapterId") ? "hook" : "sheet";
      net.createGates.push(gate);
      return gate.promise;
    }
    net.createdSeq += 1;
    return Promise.resolve(json({
      id: "created-" + net.createdSeq,
      title: body.title || "",
      agentId: body.agentId || "supervisor",
      mode: "chat",
      novelId: body.novelId || "",
      chapterId: null,
      createdAt: ISO,
      updatedAt: ISO,
    }, 201));
  }
  const sessionDelete = /^\\/api\\/chat\\/sessions\\/([^/]+)$/.exec(pathname);
  if (sessionDelete && method === "DELETE") {
    const deletedId = decodeURIComponent(sessionDelete[1]);
    net.deleted.push(deletedId);
    net.sessionList = (net.sessionList || []).filter((row) => row.id !== deletedId);
    return Promise.resolve(json({ ok: true }));
  }
  if (pathname === "/api/ai/agent" && method === "POST") {
    const recorder = { aborted: false, cancelled: false, chunks: [], controller: null, abortPending: false, releaseAbort: null, body: null };
    try { recorder.body = JSON.parse(String(options.body || "{}")); } catch { recorder.body = null; }
    const stream = new ReadableStream({
      start(controller) { recorder.controller = controller; },
      cancel() { recorder.cancelled = true; },
    });
    recorder.push = (text) => {
      recorder.chunks.push(text);
      try { recorder.controller.enqueue(new TextEncoder().encode(text)); } catch { /* 已关闭 */ }
    };
    recorder.close = () => {
      try { recorder.controller.close(); } catch { /* 已关闭 */ }
    };
    const finishAbort = () => {
      recorder.abortPending = false;
      try { recorder.controller.error(new DOMException("Aborted", "AbortError")); } catch { /* 已关闭 */ }
    };
    if (options.signal) {
      options.signal.addEventListener("abort", () => {
        recorder.aborted = true;
        if (net.agentHoldAbort) {
          recorder.abortPending = true;
          recorder.releaseAbort = finishAbort;
        } else {
          finishAbort();
        }
      }, { once: true });
    }
    net.agentStreams.push(recorder);
    return Promise.resolve(new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } }));
  }

  if (pathname === "/api/ai/chat" && method === "POST") {
    const recorder = { aborted: Boolean(options.signal && options.signal.aborted), cancelled: false, chunks: [], controller: null, body: null, abortPending: false, releaseAbort: null };
    try { recorder.body = JSON.parse(String(options.body || "{}")); } catch { recorder.body = null; }
    const stream = new ReadableStream({
      start(controller) { recorder.controller = controller; },
      cancel() { recorder.cancelled = true; },
    });
    recorder.push = (text) => {
      recorder.chunks.push(text);
      try { recorder.controller.enqueue(new TextEncoder().encode(text)); } catch { /* 已关闭 */ }
    };
    recorder.close = () => {
      try { recorder.controller.close(); } catch { /* 已关闭 */ }
    };
    const finishChatAbort = () => {
      recorder.abortPending = false;
      try { recorder.controller.error(new DOMException("Aborted", "AbortError")); } catch { /* 已关闭 */ }
    };
    if (options.signal) {
      options.signal.addEventListener("abort", () => {
        recorder.aborted = true;
        if (net.chatHoldAbort) {
          recorder.abortPending = true;
          recorder.releaseAbort = finishChatAbort;
        } else {
          finishChatAbort();
        }
      }, { once: true });
    }
    net.aiStreams.push(recorder);
    return Promise.resolve(new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } }));
  }

  if (pathname === "/api/settings" && (method === "GET" || method === "PATCH" || method === "POST")) {
    return Promise.resolve(json(net.settings || {}));
  }
  if (pathname === "/api/providers" && method === "GET") return Promise.resolve(json({ items: [] }));
  if (pathname === "/api/ai/providers" && method === "GET") {
    return Promise.resolve(json({ profiles: [], defaultProfileId: "", roleAssignments: {} }));
  }
  if (pathname === "/api/stats" && method === "GET") {
    return Promise.resolve(json({
      totalWords: 0, weekWords: 0, doneChapters: 0, aiTokens: 0, todayWords: 0, chapterCount: 0,
      aiPromptTokens: 0, aiCompletionTokens: 0, aiCalls: 0, todayAiCalls: 0, todayPromptTokens: 0,
      todayCompletionTokens: 0, streakDays: 0, novelCount: 0, daily: [],
      aiPricing: { inputPerMillion: 0, outputPerMillion: 0 }, recentNovels: [],
    }));
  }
  if (pathname === "/api/ai/context" && method === "POST") {
    return Promise.resolve(json({ sections: [], totalTokens: 0, budget: 0 }));
  }
  if (pathname.indexOf("/api/memory/diffs/") === 0) return Promise.resolve(json({ diff: null }));
  if (pathname === "/api/memory/conflicts") {
    return Promise.resolve(json({ gate: { blocked: false, unresolvedCount: 0, threshold: 5 } }));
  }
  if (pathname === "/api/ai/agent/runs" || pathname.indexOf("/api/ai/agent/") === 0) {
    return Promise.resolve(json({ id: "run-0", status: "done", changes: [], steps: [], thoughts: [], references: [] }));
  }
  if (method === "GET") return Promise.resolve(json({}));
  return Promise.resolve(json({ ok: true }));
};

function snapshotOf(chat, novelId) {
  const tabs = chat.tabs.map((tab) => ({
    key: tab.key,
    sessionId: tab.sessionId,
    title: tab.title,
    messages: tab.messages.map((message) => ({
      id: message.id,
      role: message.role,
      content: message.content,
      reasoning: message.reasoning ?? "",
      status: message.status,
      error: message.error,
      actions: Array.isArray(message.actions) ? message.actions.length : 0,
    })),
    hasOlderMessages: Boolean(tab.hasOlderMessages),
    loadingOlderMessages: Boolean(tab.loadingOlderMessages),
    olderMessagesCursor: tab.olderMessagesCursor ?? null,
  }));
  const active = chat.activeTab;
  return {
    novelId,
    tabs,
    activeKey: chat.activeKey,
    activeKeyExists: tabs.some((tab) => tab.key === chat.activeKey),
    activeTabKey: active ? active.key : null,
    activeSessionId: active ? active.sessionId : null,
    streaming: chat.streaming,
    streamingTabKey: chat.streamingTabKey,
    modelLabel: chat.modelLabel,
  };
}

const sessionOf = (id, novelId, overrides) => ({
  id,
  title: "会话 " + id,
  agentId: "supervisor",
  mode: "chat",
  novelId,
  chapterId: null,
  createdAt: ISO,
  updatedAt: ISO,
  ...(overrides || {}),
});

api.cache = {
  write(key, value) { cacheStore.writeSession(key, value); return true; },
};
api.defaultAgentId = AGENTS[0].id;

function HookInner({ novelId, register }) {
  const chat = useAiChat({ defaultAgentId: AGENTS[0].id, chapterId: null, novelId });
  register(chat, novelId);
  return null;
}

function HookHost() {
  const [novelId, setNovelId] = React.useState("hook-init");
  const [generation, setGeneration] = React.useState(0);
  const entryRef = React.useRef(null);
  const requestsRef = React.useRef([]);
  const register = React.useCallback((chat, currentNovel) => {
    entryRef.current = { chat, novelId: currentNovel };
  }, []);
  React.useEffect(() => {
    const results = () => requestsRef.current.map((rec) => ({
      sessionId: rec.sessionId,
      settled: rec.settled,
      result: rec.result,
      error: rec.error,
    }));
    api.hook = {
      reset(nextNovel) {
        requestsRef.current = [];
        api.prepared = undefined;
        setNovelId(nextNovel);
        setGeneration((value) => value + 1);
        return true;
      },
      state() {
        const entry = entryRef.current;
        return entry ? snapshotOf(entry.chat, entry.novelId) : null;
      },
      open(id, overrides) {
        const entry = entryRef.current;
        const record = { sessionId: id, settled: false, result: null, error: null, promise: null };
        const raw = entry.chat.openSession(sessionOf(id, entry.novelId, overrides));
        record.promise = raw.then((result) => {
          record.settled = true;
          record.result = result;
          return result;
        }, (error) => {
          record.settled = true;
          record.error = error && error.message ? error.message : String(error);
          throw error;
        });
        record.promise.catch(() => undefined);
        requestsRef.current.push(record);
        return requestsRef.current.length - 1;
      },
      prepare() {
        api.prepared = undefined;
        return entryRef.current.chat.prepareSession().then((id) => {
          api.prepared = id;
          return id;
        });
      },
      results,
      clearRequests() { requestsRef.current = []; return true; },
      allSettled() {
        return Promise.allSettled(requestsRef.current.map((rec) => rec.promise)).then(results);
      },
      selectTab(key) { entryRef.current.chat.selectTab(key); return true; },
      closeTab(key) { entryRef.current.chat.closeTab(key); return true; },
      closeSession(id) { entryRef.current.chat.closeSession(id); return true; },
      newTab() { return entryRef.current.chat.newTab(); },
      setNovel(nextNovel) { setNovelId(nextNovel); return true; },
      remount() { setGeneration((value) => value + 1); return true; },
      startStream(text) { return entryRef.current.chat.send({ text: text || "请继续", mode: "chat", mentions: [], context: {} }); },
      stop() { entryRef.current.chat.stop(); return true; },
      beginExchange(text) { return entryRef.current.chat.beginExchange(text); },
      patchExchange(id, patch) { entryRef.current.chat.patchExchange(id, patch); return true; },
      endExchange(options) { return entryRef.current.chat.endExchange(options); },
    };
  }, []);
  return <HookInner key={novelId + "-" + generation} novelId={novelId} register={register} />;
}

function PanelHost() {
  const [novelId, setNovelId] = React.useState("panel-init");
  const [generation, setGeneration] = React.useState(0);
  React.useEffect(() => {
    api.panel = {
      reset(nextNovel) {
        setNovelId(nextNovel);
        setGeneration((value) => value + 1);
        return true;
      },
      remount() {
        setGeneration((value) => value + 1);
        return true;
      },
    };
  }, []);
  return (
    <ToastProvider>
      <div id="panel-host" data-panel-novel={novelId} data-panel-gen={generation}>
        <AiPanel key={novelId + "-" + generation} novelId={novelId} chapterId="chapter-1" chapterTitle="第一章 听雨" defaultAgentId="supervisor" />
      </div>
    </ToastProvider>
  );
}

const rootEl = document.getElementById("root");
if (!rootEl) throw new Error("missing root");
createRoot(rootEl).render(
  <>
    <HookHost />
    <PanelHost />
  </>,
);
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

async function evalPage(expression, awaitPromise = true) {
  const res = await cdp.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise });
  if (res.exceptionDetails) {
    throw new Error("页面求值异常：" + (res.exceptionDetails.exception?.description ?? res.exceptionDetails.text));
  }
  return res.result.value;
}

function assertInvariants(state, label) {
  assert.ok(state, label + "：应存在 hook 状态");
  if (state.tabs.length > 3) throw new Error(label + "：标签数 " + state.tabs.length + " 超过 3");
  const keys = state.tabs.map((tab) => tab.key);
  if (new Set(keys).size !== keys.length) throw new Error(label + "：标签 key 重复");
  const ids = state.tabs.map((tab) => tab.sessionId).filter((id) => typeof id === "string" && id.length > 0);
  if (new Set(ids).size !== ids.length) throw new Error(label + "：非空 sessionId 重复 " + JSON.stringify(ids));
  if (!state.activeKeyExists) throw new Error(label + "：activeKey 不存在 " + state.activeKey);
  if (state.activeTabKey !== state.activeKey) throw new Error(label + "：activeTab 与 activeKey 不一致");
  if (state.streamingTabKey && !state.tabs.some((tab) => tab.key === state.streamingTabKey)) {
    throw new Error(label + "：streamingTabKey 指向不存在的标签");
  }
}

function assertResultsConsistency(state, results, label, options = {}) {
  assert.equal(results.length > 0, true, label + "：应有请求结果");
  const finalIds = new Set(state.tabs.map((tab) => tab.sessionId).filter(Boolean));
  for (const rec of results) {
    assert.equal(rec.settled, true, label + "：请求 " + rec.sessionId + " 未完成");
    assert.equal(rec.error, null, label + "：请求 " + rec.sessionId + " 抛出异常 " + rec.error);
    assert.ok(rec.result && typeof rec.result.ok === "boolean", label + "：请求结果格式非法");
    if (rec.result.ok) {
      if (rec.sessionId && !finalIds.has(rec.sessionId) && !(options.allowOkAbsent || []).includes(rec.sessionId)) {
        throw new Error(label + "：返回 ok 但最终标签中没有 " + rec.sessionId);
      }
    } else {
      if (options.strictFailAbsent !== false && rec.sessionId && finalIds.has(rec.sessionId) && !options.allowPresentOnFail) {
        throw new Error(label + "：返回失败但最终标签中存在 " + rec.sessionId);
      }
      if (rec.sessionId === options.failedId && !["max-tabs", "load-failed", "context-changed", "cancelled"].includes(rec.result.reason)) {
        throw new Error(label + "：非法失败原因 " + rec.result.reason);
      }
    }
  }
}

async function resetHook(scenario, novelId) {
  await evalPage(`(() => { window.__net.reset(); window.__4b.hook.reset(${JSON.stringify(novelId)}); return true; })()`);
  await waitPage(`(() => {
    const state = window.__4b.hook.state();
    return !!state && state.novelId === ${JSON.stringify(novelId)} && state.tabs.length === 1 && state.tabs[0].sessionId === null && state.activeKeyExists;
  })()`, scenario + " hook 重置", 6000);
}

async function openImmediate(id, overrides) {
  await evalPage(`window.__4b.hook.open(${JSON.stringify(id)}, ${JSON.stringify(overrides || {})})`);
  const results = await evalPage(`window.__4b.hook.allSettled()`);
  const state = await evalPage(`window.__4b.hook.state()`);
  assertInvariants(state, "openImmediate " + id);
  return { state, results };
}

async function seedTabs(novelId, scenario, ids) {
  await resetHook(scenario, novelId);
  for (const id of ids) {
    const { results } = await openImmediate(id);
    const state = await evalPage(`window.__4b.hook.state()`);
    assertInvariants(state, scenario + " seed " + id);
    const rec = results.find((item) => item.sessionId === id);
    assert.equal(rec?.result?.ok, true, scenario + "：种子会话 " + id + " 应打开成功");
  }
  await waitPage(`window.__4b.hook.state().tabs.length === ${ids.length + 1}`, scenario + " 种子标签数量", 5000);
  await evalPage(`window.__4b.hook.clearRequests()`);
  return evalPage(`window.__4b.hook.state()`);
}

async function startDeferred(specs) {
  await evalPage(`(() => { ${specs.map(([sid, count]) => `window.__net.defer(${JSON.stringify(sid)}, ${count || 1});`).join(" ")} return true; })()`);
  for (const [sid, count, opens] of specs) {
    const times = opens ?? count ?? 1;
    for (let i = 0; i < times; i += 1) {
      await evalPage(`window.__4b.hook.open(${JSON.stringify(sid)})`);
    }
  }
  for (const [sid, count] of specs) {
    const expected = count || 1;
    await waitPage(`window.__net.pendingGates(${JSON.stringify(sid)}) === ${expected}`, "等待 " + sid + " 的 " + expected + " 个受控请求", 6000);
  }
}

async function settleAll() {
  const results = await evalPage(`window.__4b.hook.allSettled()`);
  await flushFrames(2);
  return results;
}

async function runScenario(name, fn, options = {}) {
  try {
    const detail = await fn();
    if (!options.skipHookInvariant) {
      const state = await evalPage(`window.__4b.hook.state()`);
      assertInvariants(state, name);
    }
    passes.push(name);
    console.log("  ✓ " + name + (detail ? " · " + JSON.stringify(detail) : ""));
  } catch (error) {
    failures.push({ name, message: error instanceof Error ? error.stack || error.message : String(error) });
    console.error("  ✗ " + name + " · " + (error instanceof Error ? error.message : String(error)));
  }
}

async function clearToasts() {
  await evalPage(`(() => {
    for (const button of document.querySelectorAll('[role="status"] button[aria-label="关闭提示"]')) button.click();
    return true;
  })()`);
  await flushFrames(2);
}

async function drawerState() {
  return evalPage(`(() => {
    const drawer = document.querySelector('[data-yf-drawer-side]');
    if (!drawer) return { present: false, motion: null, text: '' };
    const overlay = drawer.closest('[data-yf-overlay]');
    return { present: true, motion: overlay ? overlay.getAttribute('data-yf-motion-state') : null, text: drawer.textContent || '' };
  })()`);
}

async function panelReset(scenario, novelId) {
  await evalPage(`(() => { window.__net.reset(); window.__4b.panel.reset(${JSON.stringify(novelId)}); return true; })()`);
  await waitPage(`(() => { const root = document.getElementById('panel-host'); return !!root && root.getAttribute('data-panel-novel') === ${JSON.stringify(novelId)} && !!root.querySelector('button[aria-label="历史会话"]'); })()`, scenario + " 面板挂载", 8000);
  await flushFrames(2);
  await clearToasts();
}

async function panelSetSessions(sessions) {
  await evalPage(`(() => { window.__net.sessionList = ${JSON.stringify(sessions)}; return true; })()`);
}

async function panelOpenDrawer(scenario) {
  await clickExpr(`document.querySelector('#panel-host button[aria-label="历史会话"]')`);
  await waitPage(`(() => {
    const d = document.querySelector('[data-yf-drawer-side]');
    const overlay = d ? d.closest('[data-yf-overlay]') : null;
    if (!d || !overlay || overlay.getAttribute('data-yf-motion-state') !== 'open') return false;
    if (!(d.textContent || '').includes('会话历史')) return false;
    const r = d.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0)) return false;
    if (r.left < -1 || r.top < -1 || r.right > window.innerWidth + 1 || r.bottom > window.innerHeight + 1) return false;
    const chain = [d, overlay];
    for (const el of chain) {
      const anims = el.getAnimations ? el.getAnimations() : [];
      if (anims.some((a) => a.playState === 'running')) return false;
    }
    return true;
  })()`, scenario + " 历史抽屉打开并完成入场", 6000);
}

function rowButtonExpr(title) {
  return `([...document.querySelectorAll('[data-yf-drawer-side] button')].find((b) => (b.textContent || '').includes(${JSON.stringify(title)})) || null)`;
}

async function panelClickRow(title) {
  await clickElement(rowButtonExpr(title), "抽屉行：" + title);
}

async function panelTabSnapshot() {
  return evalPage(`(() => {
    const tabs = [...document.querySelectorAll('#panel-host header [role="button"][aria-pressed]')].map((el) => ({
      label: (el.textContent || '').trim(),
      active: el.getAttribute('aria-pressed') === 'true',
    }));
    return { count: tabs.length, tabs, activeIndex: tabs.findIndex((tab) => tab.active), activeLabel: (tabs.find((tab) => tab.active) || {}).label || '' };
  })()`);
}

async function panelSetDraft(text) {
  await evalPage(`(() => {
    const ta = document.querySelector('#panel-host textarea');
    if (!ta) throw new Error('missing panel textarea');
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(ta, ${JSON.stringify(text)});
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await waitPage(`(() => { const ta = document.querySelector('#panel-host textarea'); return !!ta && ta.value === ${JSON.stringify(text)}; })()`, "面板草稿写入", 5000);
}

async function panelComposer() {
  return evalPage(`(() => {
    const ta = document.querySelector('#panel-host textarea');
    const buttons = [...document.querySelectorAll('#panel-host button')];
    const norm = (b) => (b.textContent || '').replace(/\\s+/g, '');
    const sendBtn = buttons.find((b) => norm(b) === '发送');
    const busyBtn = buttons.find((b) => norm(b).includes('准备中'));
    return {
      draft: ta ? ta.value : null,
      hasSend: !!sendBtn,
      sendEnabled: !!sendBtn && !sendBtn.disabled,
      preparing: !!busyBtn,
      stopping: buttons.some((b) => norm(b).includes('停止')),
      tabs: document.querySelectorAll('#panel-host header [role="button"][aria-pressed]').length,
    };
  })()`);
}

async function panelClickSend() {
  await waitPage(`([...document.querySelectorAll('#panel-host button')].some((b) => (b.textContent || '').replace(/\\s+/g, '') === '发送' && !b.disabled))`, "面板发送按钮可用", 5000);
  await clickElement(`([...document.querySelectorAll('#panel-host button')].find((b) => (b.textContent || '').replace(/\\s+/g, '') === '发送' && !b.disabled) || null)`, "发送面板消息");
}

async function panelCloseActiveTab() {
  await clickElement(`document.querySelector('#panel-host header [role="button"][aria-pressed="true"] button[aria-label="关闭会话"]')`, "关闭当前标签");
}

async function panelDeleteRow(title) {
  await clickElement(`(() => { const d = document.querySelector('[data-yf-drawer-side]'); if (!d) return null; const titleBtn = [...d.querySelectorAll('button')].find((b) => (b.textContent || '').includes(${JSON.stringify(title)})); return titleBtn && titleBtn.parentElement ? titleBtn.parentElement.querySelector('button[aria-label="删除会话"]') : null; })()`, "删除会话图标：" + title);
  await waitPage(`(() => { const dialogs = [...document.querySelectorAll('[role="dialog"]')]; return dialogs.some((d) => (d.textContent || '').includes('删除会话')); })()`, "删除确认框出现", 5000);
  await clickElement(`([...document.querySelectorAll('[role="dialog"] button')].find((b) => (b.textContent || '').trim() === '删除') || null)`, "确认删除会话");
}

async function panelRemount(scenario) {
  const before = await evalPage(`document.querySelector('#panel-host').getAttribute('data-panel-gen')`);
  await evalPage(`window.__4b.panel.remount(); true`);
  await waitPage(`document.querySelector('#panel-host').getAttribute('data-panel-gen') !== ${JSON.stringify(before)} && !!document.querySelector('#panel-host textarea')`, scenario + " 面板重挂载", 5000);
  await flushFrames(2);
}

async function finishAgentStream(index) {
  await evalPage(`window.__net.agentStreams[${index}].push('data: {"type":"done","usage":null}\\n\\n'); true`);
  await evalPage(`window.__net.agentStreams[${index}].close(); true`);
  await waitPage(`![...document.querySelectorAll('#panel-host button')].some((b) => (b.textContent || '').replace(/\\s+/g, '').includes('停止'))`, "Agent 流式结束", 6000);
}

async function drawerClosedWait() {
  await waitPage(`!document.querySelector('[data-yf-drawer-side]')`, "抽屉关闭完成", 5000);
}

async function panelHeaderHas(text) {
  return evalPage(`(() => { const root = document.getElementById('panel-host'); return !!root && !!root.querySelector('header') && (root.querySelector('header').textContent || '').includes(${JSON.stringify(text)}); })()`);
}

try {
  /* 打包与静态服务 */
  const build = await esbuild.build({
    stdin: { contents: harnessSource, resolveDir: root, loader: "tsx", sourcefile: "remediation-4b1-ui-harness.tsx" },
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
  const html = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>4b1 harness</title><link rel="stylesheet" href="/styles.css"><style>html,body,#root{min-height:100%;margin:0;padding:0}body{padding:8px}</style></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>`;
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
    if (text) consoleErrors.push(text.slice(0, 600));
  });
  const versionInfo = await cdp.send("Browser.getVersion");
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await cdp.send("Page.navigate", { url: "http://127.0.0.1:" + port + "/" }, 45000);

  evaluate = (expression, awaitPromise = true) => evalPage(expression, awaitPromise);
  waitPage = (expression, label, ms = 8000) => pollUntil(() => evaluate(expression), Boolean, ms, label);
  await waitPage(`document.readyState === 'complete'`, "页面文档加载完成", 20000);
  flushFrames = async (count = 2) => {
    await evaluate(`new Promise((resolve) => {
      let left = ${Math.max(1, count)};
      const step = () => { left -= 1; if (left <= 0) resolve(true); else requestAnimationFrame(step); };
      requestAnimationFrame(step);
    })`);
  };
  const rectOf = async (expression) => evaluate(`(() => {
    const el = ${expression};
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
  })()`);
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
      if (r.left < 0 || r.top < 0 || r.right > window.innerWidth || r.bottom > window.innerHeight) {
        return { ok: false, state: 'viewport', rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom } };
      }
      const overlay = el.closest('[data-yf-overlay]');
      if (overlay && overlay.getAttribute('data-yf-motion-state') !== 'open') {
        return { ok: false, state: 'motion', motion: overlay.getAttribute('data-yf-motion-state') };
      }
      let cursor = el;
      while (cursor) {
        const anims = cursor.getAnimations ? cursor.getAnimations() : [];
        if (anims.some((a) => a.playState === 'running')) return { ok: false, state: 'animation' };
        cursor = cursor.parentElement;
      }
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      const hit = document.elementFromPoint(x, y);
      if (!hit || !(hit === el || el.contains(hit))) {
        return { ok: false, state: 'hit', hitTag: hit ? hit.tagName : null, hitText: hit ? (hit.textContent || '').slice(0, 40) : null };
      }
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
      await delay(60);
    }
    throw new Error("点击目标未稳定可点：" + label + " · " + JSON.stringify(last));
  };
  clickExpr = async (expression) => clickElement(expression, expression);
  pressKey = async (key, code, vk) => {
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
  };

  await waitPage(`!!(window.__4b && window.__4b.hook && window.__4b.panel && window.__net && window.__4b.hook.state && document.querySelector('#panel-host'))`, "夹具挂载", 10000);
  await waitPage(`window.innerWidth === 1280 && window.innerHeight === 800`, "视口固定为 1280×800", 5000);
  console.log("[remediation-4b1-ui] browser=" + executable + " product=" + versionInfo.product + " revision=" + versionInfo.revision + " ua=" + versionInfo.userAgent + " viewport=" + await evaluate(`window.innerWidth + "x" + window.innerHeight`));

  /* ============ 并发打开会话 18 项 ============ */

  await runScenario("01 两个已有标签并发打开 A/A", async () => {
    const novel = "hook-s01";
    await seedTabs(novel, "01", ["seed1"]);
    await startDeferred([["A", 2]]);
    await waitPage(`window.__net.pendingGates("A") === 2`, "A/A 两个受控请求");
    await evalPage(`window.__net.releaseMany([{ sid: "A", index: 0 }, { sid: "A", index: 1 }]); true`);
    const results = await settleAll();
    const state = await evalPage(`window.__4b.hook.state()`);
    assert.equal(state.tabs.length, 3, "A/A 后标签数必须为 3");
    assert.equal(state.tabs.filter((tab) => tab.sessionId === "A").length, 1, "A 只允许一个标签");
    assert.equal(state.tabs.some((tab) => tab.sessionId === "A"), true);
    assertResultsConsistency(state, results, "01");
    return { tabs: state.tabs.map((tab) => tab.sessionId), results };
  });

  await runScenario("02 两个已有标签并发打开 A/B", async () => {
    const novel = "hook-s02";
    await seedTabs(novel, "02", ["seed1"]);
    await startDeferred([["A", 1], ["B", 1]]);
    await waitPage(`window.__net.pendingGates("A") === 1 && window.__net.pendingGates("B") === 1`, "A/B 受控请求");
    await evalPage(`window.__net.releaseMany([{ sid: "A", index: 0 }, { sid: "B", index: 0 }]); true`);
    const results = await settleAll();
    const state = await evalPage(`window.__4b.hook.state()`);
    assert.equal(state.tabs.length, 3, "A/B 后标签数必须保持 3");
    const opened = state.tabs.filter((tab) => tab.sessionId === "A" || tab.sessionId === "B");
    assert.equal(opened.length, 1, "容量只允许 A/B 之一打开");
    const okIds = results.filter((r) => r.result.ok).map((r) => r.sessionId);
    const failIds = results.filter((r) => !r.result.ok && r.result.reason === "max-tabs").map((r) => r.sessionId);
    assert.deepEqual(okIds, [opened[0].sessionId], "ok 结果必须与最终打开的会话一致");
    assert.equal(failIds.length, 1, "另一个请求必须返回 max-tabs");
    assertResultsConsistency(state, results, "02");
    return { tabs: state.tabs.map((tab) => tab.sessionId), results };
  });

  await runScenario("03 一个已有标签并发打开 A/B/C", async () => {
    const novel = "hook-s03";
    await resetHook("03", novel);
    await startDeferred([["A", 1], ["B", 1], ["C", 1]]);
    await waitPage(`window.__net.pendingGates("A") === 1 && window.__net.pendingGates("B") === 1 && window.__net.pendingGates("C") === 1`, "A/B/C 受控请求");
    await evalPage(`window.__net.releaseMany([{ sid: "A", index: 0 }, { sid: "B", index: 0 }, { sid: "C", index: 0 }]); true`);
    const results = await settleAll();
    const state = await evalPage(`window.__4b.hook.state()`);
    assert.equal(state.tabs.length, 3, "1 已有 + A/B/C 必须截断为 3 且只成功两个");
    const sessionIds = state.tabs.map((tab) => tab.sessionId).filter(Boolean).sort();
    assert.equal(sessionIds.length, 2, "应有两个非空会话标签");
    const okIds = results.filter((r) => r.result.ok).map((r) => r.sessionId).sort();
    assert.deepEqual(okIds, sessionIds, "成功返回必须与最终打开集合一致");
    const maxTabs = results.filter((r) => !r.result.ok && r.result.reason === "max-tabs");
    assert.equal(maxTabs.length, 1);
    assertResultsConsistency(state, results, "03");
    return { sessionIds, results };
  });

  await runScenario("04 满三个标签后打开新会话", async () => {
    const novel = "hook-s04";
    await seedTabs(novel, "04", ["seed1", "seed2"]);
    const before = await evalPage(`window.__4b.hook.state()`);
    assert.equal(before.tabs.length, 3);
    const started = await evalPage(`(() => { const rec = window.__4b.hook.open("D"); return window.__4b.hook.results()[rec]; })()`);
    await flushFrames(2);
    const results = await evalPage(`window.__4b.hook.results()`);
    const state = await evalPage(`window.__4b.hook.state()`);
    assert.equal(results[results.length - 1].settled, true, "满额打开应同步/尽快返回");
    assert.equal(results[results.length - 1].result.ok, false);
    assert.equal(results[results.length - 1].result.reason, "max-tabs");
    assert.equal(state.tabs.length, 3);
    assert.equal(state.tabs.some((tab) => tab.sessionId === "D"), false);
    assert.equal(await evalPage(`window.__4b.hook.newTab()`), false, "满额时 newTab 必须拒绝");
    assertInvariants(state, "04");
    void started;
    return { result: results[results.length - 1].result };
  });

  await runScenario("05 满三个标签后切换已有会话", async () => {
    const novel = "hook-s05";
    await seedTabs(novel, "05", ["seed1", "seed2"]);
    await evalPage(`window.__4b.hook.selectTab(window.__4b.hook.state().tabs[0].key)`);
    await flushFrames(1);
    const before = await evalPage(`window.__4b.hook.state()`);
    const targetKey = before.tabs.find((tab) => tab.sessionId === "seed2").key;
    const idx = await evalPage(`window.__4b.hook.open("seed2")`);
    await flushFrames(2);
    const results = await evalPage(`window.__4b.hook.results()`);
    const state = await evalPage(`window.__4b.hook.state()`);
    assert.equal(results[idx].result.ok, true, "已有标签切换应成功");
    assert.equal(state.activeKey, targetKey, "activeKey 应切到已有标签");
    assert.equal(state.tabs.length, 3, "不得新增标签");
    assert.equal(state.tabs.filter((tab) => tab.sessionId === "seed2").length, 1);
    assert.equal(state.activeSessionId, "seed2");
    assertInvariants(state, "05");
    return { activeKey: state.activeKey };
  });

  await runScenario("06 同一会话连续快速点击五次", async () => {
    const novel = "hook-s06";
    await seedTabs(novel, "06", ["seed1"]);
    await startDeferred([["A", 5, 5]]);
    await waitPage(`window.__net.pendingGates("A") === 5`, "五次并发请求");
    await evalPage(`window.__net.releaseMany([0, 1, 2, 3, 4].map((index) => ({ sid: "A", index }))); true`);
    const results = await settleAll();
    const state = await evalPage(`window.__4b.hook.state()`);
    assert.equal(state.tabs.length, 3, "五次同会话点击只能产生一个 A 标签");
    assert.equal(state.tabs.filter((tab) => tab.sessionId === "A").length, 1);
    assert.equal(results.length, 5);
    assert.ok(results.every((rec) => rec.result.ok === true), "同一会话重复打开应均返回 ok");
    assert.equal(state.activeSessionId, "A");
    assertResultsConsistency(state, results, "06");
    return { tabs: state.tabs.map((tab) => tab.sessionId), okCount: results.filter((rec) => rec.result.ok).length };
  });

  await runScenario("07 两个请求逆序返回", async () => {
    const novel = "hook-s07";
    await seedTabs(novel, "07", ["seed1"]);
    await startDeferred([["A", 1], ["B", 1]]);
    await waitPage(`window.__net.pendingGates("A") === 1 && window.__net.pendingGates("B") === 1`, "A/B 受控请求");
    await evalPage(`window.__net.respond("B"); true`);
    await waitPage(`(() => { const rec = window.__4b.hook.results().find((item) => item.sessionId === "B"); return !!rec && rec.settled === true; })()`, "B 请求完成", 5000);
    const recB = await evalPage(`window.__4b.hook.results().find((item) => item.sessionId === "B")`);
    assert.equal(recB.result.ok, true, "B 先返回应成功");
    await waitPage(`window.__4b.hook.state().tabs.some((tab) => tab.sessionId === "B")`, "B 标签渲染");
    await evalPage(`window.__net.respond("A"); true`);
    const results = await settleAll();
    const state = await evalPage(`window.__4b.hook.state()`);
    assert.equal(state.tabs.length, 3);
    assert.equal(state.tabs.some((tab) => tab.sessionId === "A"), false, "逆序后 A 应被容量拒绝");
    const recA = results.find((r) => r.sessionId === "A");
    assert.equal(recA.result.ok, false);
    assert.equal(recA.result.reason, "max-tabs");
    assertResultsConsistency(state, results, "07");
    return { tabs: state.tabs.map((tab) => tab.sessionId), results };
  });

  await runScenario("08 两个请求同一 React 批次返回", async () => {
    const novel = "hook-s08";
    await seedTabs(novel, "08", ["seed1"]);
    await startDeferred([["A", 1], ["B", 1]]);
    await waitPage(`window.__net.pendingGates("A") === 1 && window.__net.pendingGates("B") === 1`, "A/B 受控请求");
    await evalPage(`window.__net.releaseMany([{ sid: "A", index: 0 }, { sid: "B", index: 0 }]); true`);
    const results = await settleAll();
    const state = await evalPage(`window.__4b.hook.state()`);
    assert.equal(state.tabs.length, 3, "同批次返回后标签数不得超过 3");
    const nonSeedIds = state.tabs.map((tab) => tab.sessionId).filter((id) => id && !id.startsWith("seed"));
    assert.equal(nonSeedIds.length, 1, "同一批次只允许一个请求占据最后一个标签");
    const okIds = results.filter((r) => r.result.ok).map((r) => r.sessionId);
    assert.deepEqual(okIds, nonSeedIds, "成功结果必须与最终标签一致");
    assert.equal(results.filter((r) => !r.result.ok && r.result.reason === "max-tabs").length, 1);
    assertResultsConsistency(state, results, "08");
    return { tabs: state.tabs.map((tab) => tab.sessionId), results };
  });

  await runScenario("09 一次成功、一次失败", async () => {
    const novel = "hook-s09";
    await seedTabs(novel, "09", ["seed1"]);
    await startDeferred([["A", 1], ["B", 1]]);
    await waitPage(`window.__net.pendingGates("A") === 1 && window.__net.pendingGates("B") === 1`, "A/B 受控请求");
    await evalPage(`window.__net.releaseMany([{ sid: "A", index: 0 }, { sid: "B", index: 0, fail: true, message: "网络失败" }]); true`);
    const results = await settleAll();
    const state = await evalPage(`window.__4b.hook.state()`);
    assert.equal(state.tabs.length, 3);
    assert.equal(state.tabs.some((tab) => tab.sessionId === "A"), true);
    assert.equal(state.tabs.some((tab) => tab.sessionId === "B"), false, "失败的 B 不得留下标签");
    const recA = results.find((r) => r.sessionId === "A");
    const recB = results.find((r) => r.sessionId === "B");
    assert.equal(recA.result.ok, true);
    assert.equal(recB.result.ok, false);
    assert.equal(recB.result.reason, "load-failed");
    assert.equal(state.activeSessionId, "A", "当前活动标签应为成功的 A");
    assertResultsConsistency(state, results, "09");
    return { results };
  });

  await runScenario("10 请求期间切换作品", async () => {
    const novel = "hook-s10";
    await seedTabs(novel, "10", ["seed1"]);
    await startDeferred([["A", 1]]);
    await waitPage(`window.__net.pendingGates("A") === 1`, "A 受控请求");
    const nextNovel = "hook-s10-next";
    await evalPage(`window.__4b.hook.setNovel(${JSON.stringify(nextNovel)}); true`);
    await waitPage(`(() => { const state = window.__4b.hook.state(); return state.novelId === ${JSON.stringify(nextNovel)} && state.tabs.length === 1 && state.tabs[0].sessionId === null; })()`, "切换作品后重置标签", 6000);
    await evalPage(`window.__net.respond("A"); true`);
    const results = await settleAll();
    const state = await evalPage(`window.__4b.hook.state()`);
    assert.equal(results[results.length - 1].result.ok, false);
    assert.equal(results[results.length - 1].result.reason, "context-changed");
    assert.equal(state.tabs.length, 1);
    assert.equal(state.tabs[0].sessionId, null);
    assertInvariants(state, "10");
    return { results, tabs: state.tabs.map((tab) => tab.sessionId) };
  });

  await runScenario("11 请求期间关闭标签", async () => {
    const novel = "hook-s11";
    await resetHook("11", novel);
    await openImmediate("X");
    await flushFrames(1);
    await evalPage(`window.__4b.hook.clearRequests()`);
    await startDeferred([["A", 1], ["B", 1], ["C", 1]]);
    await waitPage(`window.__net.pendingGates("A") === 1 && window.__net.pendingGates("B") === 1 && window.__net.pendingGates("C") === 1`, "A/B/C 受控请求");
    const before = await evalPage(`window.__4b.hook.state()`);
    const xKey = before.tabs.find((tab) => tab.sessionId === "X").key;
    await evalPage(`(() => { window.__4b.hook.closeTab(${JSON.stringify(xKey)}); window.__net.releaseMany([{ sid: "A", index: 0 }, { sid: "B", index: 0 }, { sid: "C", index: 0 }]); return true; })()`);
    const results = await settleAll();
    const state = await evalPage(`window.__4b.hook.state()`);
    assert.equal(state.tabs.some((tab) => tab.key === xKey), false, "已关闭标签不得复活");
    assert.equal(state.tabs.length, 3, "关闭释放容量后最多保留 3 个标签");
    assert.equal(state.tabs[0].sessionId, null, "初始空标签保留");
    assert.equal(state.tabs.filter((tab) => ["A", "B", "C"].includes(tab.sessionId)).length, 2, "1 个空标签 + 2 个新会话");
    const okIds = results.filter((r) => r.result.ok).map((r) => r.sessionId).sort();
    const openedIds = state.tabs.map((tab) => tab.sessionId).filter((id) => id && id !== "X").sort();
    assert.deepEqual(okIds, openedIds);
    assertResultsConsistency(state, results, "11");
    return { tabs: state.tabs.map((tab) => tab.sessionId), results };
  });

  /* ============ 抽屉竞态（生产 AiPanel） ============ */

  await runScenario("12 请求完成前重新打开历史抽屉", async () => {
    const novel = "panel-12";
    const sid = "pA12";
    await panelReset("12", novel);
    await panelSetSessions([{ id: sid, title: "甲会话", agentId: "supervisor", mode: "chat", novelId: novel, chapterId: null, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }]);
    await evalPage(`window.__net.defer(${JSON.stringify(sid)}, 1); true`);
    await panelOpenDrawer("12");
    await panelClickRow("甲会话");
    await pollUntil(() => evalPage(`({ pending: window.__net.pendingGates(${JSON.stringify(sid)}), deferred: window.__net.deferred.get(${JSON.stringify(sid)}) || 0, calls: window.__net.calls.slice(-8), drawer: (() => { const d = document.querySelector('[data-yf-drawer-side]'); return d ? (d.textContent || '').slice(0, 80) : null; })() })`), (v) => v.pending === 1, 5000, "点击行后消息请求建立");
    await drawerClosedWait();
    await panelOpenDrawer("12-reopen");
    const reopened = await drawerState();
    assert.equal(reopened.present, true, "旧请求未完成前应可重新打开抽屉");
    assert.equal(reopened.motion, "open", "请求未完成时重新打开的抽屉应保持 open");
    return { drawer: { present: reopened.present, motion: reopened.motion } };
  }, { skipHookInvariant: true });

  await runScenario("13 旧请求成功后新抽屉保持打开", async () => {
    const novel = "panel-13";
    const sid = "pA13";
    await panelReset("13", novel);
    await panelSetSessions([{ id: sid, title: "甲会话", agentId: "supervisor", mode: "chat", novelId: novel, chapterId: null, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }]);
    await evalPage(`window.__net.defer(${JSON.stringify(sid)}, 1); true`);
    await panelOpenDrawer("13");
    await panelClickRow("甲会话");
    await pollUntil(() => evalPage(`({ pending: window.__net.pendingGates(${JSON.stringify(sid)}), deferred: window.__net.deferred.get(${JSON.stringify(sid)}) || 0, calls: window.__net.calls.slice(-8), drawer: (() => { const d = document.querySelector('[data-yf-drawer-side]'); return d ? (d.textContent || '').slice(0, 80) : null; })() })`), (v) => v.pending === 1, 5000, "点击行后消息请求建立");
    await drawerClosedWait();
    await panelOpenDrawer("13-reopen");
    await evalPage(`window.__net.respond(${JSON.stringify(sid)}); true`);
    await waitPage(`(() => { const root = document.getElementById('panel-host'); return !!root && !!root.querySelector('header') && (root.querySelector('header').textContent || '').includes('甲会话'); })()`, "旧请求成功后标签渲染", 5000);
    await flushFrames(4);
    const after = await drawerState();
    assert.equal(after.present, true, "旧请求成功后新抽屉必须保持打开");
    assert.equal(after.motion, "open", "新抽屉动效状态必须保持 open，不得被旧请求关闭");
    return { drawer: { present: after.present, motion: after.motion } };
  }, { skipHookInvariant: true });

  await runScenario("14 旧请求失败后的提示与抽屉状态", async () => {
    const novel = "panel-14";
    const sid = "pA14";
    await panelReset("14", novel);
    await panelSetSessions([{ id: sid, title: "失败会话", agentId: "supervisor", mode: "chat", novelId: novel, chapterId: null, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }]);
    await evalPage(`window.__net.defer(${JSON.stringify(sid)}, 1); true`);
    await panelOpenDrawer("14");
    await panelClickRow("失败会话");
    await pollUntil(() => evalPage(`({ pending: window.__net.pendingGates(${JSON.stringify(sid)}), deferred: window.__net.deferred.get(${JSON.stringify(sid)}) || 0, calls: window.__net.calls.slice(-8), drawer: (() => { const d = document.querySelector('[data-yf-drawer-side]'); return d ? (d.textContent || '').slice(0, 80) : null; })() })`), (v) => v.pending === 1, 5000, "失败请求建立");
    await drawerClosedWait();
    await panelOpenDrawer("14-reopen");
    await evalPage(`window.__net.fail(${JSON.stringify(sid)}, "网络错误"); true`);
    await waitPage(`(() => { const status = document.querySelector('[role="status"]'); return !!status && (status.textContent || '').includes('历史消息加载失败') && (status.textContent || '').includes('未打开该会话'); })()`, "失败提示显示", 5000);
    await flushFrames(4);
    const after = await drawerState();
    assert.equal(after.present, true, "旧请求失败后重新打开的抽屉必须保持打开");
    assert.equal(after.motion, "open");
    const headerHasFailed = await panelHeaderHas("失败会话");
    assert.equal(headerHasFailed, false, "加载失败不得把会话加入标签");
    return { drawer: { present: after.present, motion: after.motion } };
  }, { skipHookInvariant: true });

  await runScenario("14b 最大标签提示保留且不超限", async () => {
    const novel = "panel-14b";
    await panelReset("14b", novel);
    for (let i = 0; i < 2; i += 1) {
      await clickExpr(`document.querySelector('#panel-host button[aria-label="新建会话"]')`);
      await flushFrames(2);
    }
    const tabCount = await evalPage(`document.querySelectorAll('#panel-host header [role="button"][aria-pressed]').length`);
    assert.equal(tabCount, 3, "应已打开 3 个标签");
    const sid = "pA14b";
    await panelSetSessions([{ id: sid, title: "超限会话", agentId: "supervisor", mode: "chat", novelId: novel, chapterId: null, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }]);
    await panelOpenDrawer("14b");
    await panelClickRow("超限会话");
    await waitPage(`(() => { const status = document.querySelector('[role="status"]'); return !!status && (status.textContent || '').includes('最多同时打开 3 个会话') && (status.textContent || '').includes('请先关闭一个会话，再打开历史会话'); })()`, "最大标签提示显示", 5000);
    const after = await evalPage(`document.querySelectorAll('#panel-host header [role="button"][aria-pressed]').length`);
    assert.equal(after, 3, "最大标签提示后仍不得超过 3 个标签");
    await clearToasts();
    return { tabs: after };
  }, { skipHookInvariant: true });

  /* ============ 15-17 恢复 / 流式切换 / 主动停止 ============ */

  await runScenario("15 重新挂载后标签与 activeKey 一致", async () => {
    const novel = "hook-s15";
    await seedTabs(novel, "15", ["seed1", "seed2"]);
    const before = await evalPage(`window.__4b.hook.state()`);
    await evalPage(`window.__4b.hook.selectTab(window.__4b.hook.state().tabs[1].key); true`);
    await flushFrames(3);
    const chosen = await evalPage(`window.__4b.hook.state()`);
    await evalPage(`window.__4b.hook.remount(); true`);
    await waitPage(`(() => { const state = window.__4b.hook.state(); return !!state && state.novelId === ${JSON.stringify(novel)} && state.tabs.length === ${before.tabs.length}; })()`, "重新挂载后缓存恢复", 6000);
    const after = await evalPage(`window.__4b.hook.state()`);
    assert.deepEqual(after.tabs.map((tab) => tab.sessionId), before.tabs.map((tab) => tab.sessionId), "恢复后会话标签一致");
    assert.equal(after.activeKey, after.tabs.find((tab) => tab.sessionId === chosen.activeSessionId).key, "activeKey 仍指向恢复的会话");
    assert.equal(after.activeKeyExists, true);
    assertInvariants(after, "15");
    return { tabs: after.tabs.map((tab) => tab.sessionId), activeKey: after.activeKey };
  });

  await runScenario("16 流式生成过程中切换历史会话", async () => {
    const novel = "hook-s16";
    await resetHook("16", novel);
    await evalPage(`(() => { void window.__4b.hook.startStream("请写一章"); return true; })()`);
    await waitPage(`window.__net.aiStreams.length === 1 && window.__4b.hook.state().streaming === true`, "流式请求建立", 5000);
    await flushFrames(2);
    const startState = await evalPage(`window.__4b.hook.state()`);
    const streamingKey = startState.streamingTabKey;
    assert.ok(streamingKey, "应有 streamingTabKey");
    await evalPage(`window.__net.aiStreams[0].push('data: {"type":"delta","text":"前"}\\n\\n'); true`);
    await waitPage(`(() => { const state = window.__4b.hook.state(); const tab = state.tabs.find((item) => item.key === ${JSON.stringify(streamingKey)}); const msg = tab && tab.messages.find((item) => item.role === 'assistant'); return !!msg && msg.content === '前'; })()`, "第一段流式内容到达", 5000);
    await startDeferred([["B", 1]]);
    await waitPage(`window.__net.pendingGates("B") === 1`, "打开历史会话 B 的请求建立");
    await evalPage(`window.__net.respond("B"); true`);
    const results = await settleAll();
    const state = await evalPage(`window.__4b.hook.state()`);
    assert.equal(results[results.length - 1].result.ok, true, "流式期间切换历史会话应成功");
    assert.equal(state.tabs.length, 2, "流式标签 + 历史会话 B");
    assert.equal(state.tabs.some((tab) => tab.sessionId === "B"), true);
    assert.equal(state.activeSessionId, "B", "应切到历史会话 B");
    assert.equal(state.streaming, true, "原会话流式不得被中止");
    assert.equal(state.streamingTabKey, streamingKey, "streamingTabKey 仍指向原标签");
    assert.equal(await evalPage(`window.__net.aiStreams[0].aborted`), false);
    await evalPage(`window.__net.aiStreams[0].push('data: {"type":"done","usage":null}\\n\\n'); window.__net.aiStreams[0].push('data: [DONE]\\n\\n'); window.__net.aiStreams[0].close(); true`);
    await waitPage(`window.__4b.hook.state().streaming === false`, "流式正常结束", 5000);
    await flushFrames(2);
    const finalState = await evalPage(`window.__4b.hook.state()`);
    const original = finalState.tabs.find((tab) => tab.key === streamingKey);
    const msg = original && original.messages.find((item) => item.role === "assistant");
    assert.equal(msg?.status, "complete");
    assert.equal(msg?.content, "前");
    assertInvariants(finalState, "16");
    return { activeSessionId: finalState.activeSessionId, streamingTabKey: streamingKey };
  });

  await runScenario("17 主动 stop 对照", async () => {
    const novel = "hook-s17";
    await resetHook("17", novel);
    await evalPage(`(() => { void window.__4b.hook.startStream("请写两段"); return true; })()`);
    await waitPage(`window.__net.aiStreams.length === 1 && window.__4b.hook.state().streaming === true`, "流式请求建立", 5000);
    await flushFrames(2);
    await evalPage(`window.__net.aiStreams[0].push('data: {"type":"delta","text":"前"}\\n\\n'); true`);
    await waitPage(`(() => { const state = window.__4b.hook.state(); const msg = state.tabs[0].messages.find((item) => item.role === 'assistant'); return !!msg && msg.content === '前'; })()`, "第一段流式内容到达", 5000);
    await evalPage(`window.__4b.hook.stop(); true`);
    const state = await pollUntil(() => evalPage(`window.__4b.hook.state()`), (next) => next.streaming === false, 5000, "主动停止后流式结束");
    const msg = state.tabs[0].messages.find((item) => item.role === "assistant");
    assert.equal(msg?.status, "aborted");
    assert.equal(msg?.content, "前");
    assert.equal(await evalPage(`window.__net.aiStreams[0].aborted`), true, "主动停止必须真实中止 AbortSignal");
    assertInvariants(state, "17");
    return { content: msg.content, status: msg.status };
  });

  /* ============ 4b-1-R2 新增 19-36 项 ============ */

  await runScenario("19 prepareSession 延迟返回与历史打开相同ID", async () => {
    const novel = "hook-s19";
    await resetHook("19", novel);
    await evalPage(`window.__net.deferCreate(1); true`);
    await evalPage(`(() => { void window.__4b.hook.prepare(); return true; })()`);
    await waitPage(`window.__net.pendingCreates("hook") === 1`, "prepareSession 创建请求挂起", 5000);
    await evalPage(`window.__4b.hook.open("S19"); true`);
    await waitPage(`window.__4b.hook.state().tabs.some((tab) => tab.sessionId === "S19")`, "历史会话 S19 已打开", 5000);
    const idx = await evalPage(`window.__net.createIndex("hook")`);
    await evalPage(`window.__net.respondCreate(${idx}, "S19"); true`);
    await waitPage(`window.__4b.prepared !== undefined`, "prepareSession 返回", 5000);
    const prepared = await evalPage(`window.__4b.prepared`);
    assert.equal(prepared, "S19", "prepareSession 必须返回已绑定的 S19");
    const results = await evalPage(`window.__4b.hook.results()`);
    const state = await evalPage(`window.__4b.hook.state()`);
    assert.equal(state.tabs.filter((tab) => tab.sessionId === "S19").length, 1, "S19 只能绑定一个标签");
    assert.ok(state.tabs.length <= 3);
    assert.equal(state.activeSessionId, "S19", "活动标签必须指向合并后的 S19");
    assertInvariants(state, "19");
    assertResultsConsistency(state, results, "19");
    return { tabs: state.tabs.map((tab) => tab.sessionId), prepared };
  });

  await runScenario("20 发送自动创建与历史打开相同ID", async () => {
    const novel = "hook-s20";
    const sid = "S20";
    await resetHook("20", novel);
    await evalPage(`window.__net.setMessages("${sid}", { items: [{ id: "hist-1", role: "user", content: "旧历史消息", status: "complete", createdAt: "2026-01-01T00:00:00.000Z", actions: [], error: "", usage: null, model: "", provider: "" }], hasMore: false, beforeId: null }); true`);
    await evalPage(`window.__net.deferCreate(1); true`);
    await evalPage(`(() => { void window.__4b.hook.startStream("请继续"); return true; })()`);
    await waitPage(`window.__net.pendingCreates("hook") === 1 && window.__4b.hook.state().streaming === true`, "发送自动创建请求挂起", 5000);
    await evalPage(`window.__4b.hook.open("${sid}"); true`);
    await waitPage(`window.__4b.hook.state().tabs.some((tab) => tab.sessionId === "${sid}")`, "历史会话 S20 已打开", 5000);
    const idx = await evalPage(`window.__net.createIndex("hook")`);
    await evalPage(`window.__net.respondCreate(${idx}, "${sid}"); true`);
    await waitPage(`window.__net.aiStreams.length === 1 && window.__4b.hook.state().streamingTabKey !== null`, "发送自动创建的流式请求建立", 6000);
    await flushFrames(3);
    const mid = await evalPage(`window.__4b.hook.state()`);
    assert.equal(mid.tabs.length, 1, "发送自动创建与历史合并后只保留一个会话标签");
    assert.equal(mid.tabs[0].sessionId, sid);
    const batch = mid.tabs[0].messages;
    assert.ok(batch.some((msg) => msg.role === "user" && msg.content.includes("旧历史消息")), "合并必须保留已有历史");
    assert.ok(batch.some((msg) => msg.role === "user" && msg.content.includes("请继续")), "合并必须保留用户输入");
    assert.ok(batch.some((msg) => msg.role === "assistant" && msg.status === "streaming"), "合并必须保留正在生成的回复");
    assert.equal(mid.activeSessionId, sid);
    assert.equal(mid.streamingTabKey, mid.tabs[0].key, "streamingTabKey 必须指向合并后的存活标签");
    assertInvariants(mid, "20");
    const bodySession = await evalPage(`window.__net.aiStreams[0].body && window.__net.aiStreams[0].body.sessionId`);
    assert.equal(bodySession, sid, "流式请求必须携带服务端返回的会话 ID");
    await evalPage(`window.__net.aiStreams[0].push('data: {"type":"delta","text":"回复"}\\n\\n'); true`);
    await waitPage(`(() => { const state = window.__4b.hook.state(); const tab = state.tabs.find((item) => item.sessionId === "${sid}"); const msg = tab && tab.messages.find((item) => item.role === 'assistant'); return !!msg && msg.content === '回复'; })()`, "合并标签收到流式内容", 5000);
    await evalPage(`window.__net.aiStreams[0].push('data: {"type":"done","usage":null}\\n\\n'); window.__net.aiStreams[0].push('data: [DONE]\\n\\n'); window.__net.aiStreams[0].close(); true`);
    await waitPage(`window.__4b.hook.state().streaming === false`, "发送流式结束", 5000);
    const results = await evalPage(`window.__4b.hook.results()`);
    const finalState = await evalPage(`window.__4b.hook.state()`);
    assertInvariants(finalState, "20");
    assertResultsConsistency(finalState, results, "20");
    return { tabs: finalState.tabs.map((tab) => tab.sessionId), messages: finalState.tabs[0].messages.length };
  });

  await runScenario("21 两个剩余空位，A/B逆序返回，B保持活动", async () => {
    const novel = "hook-s21";
    await resetHook("21", novel);
    await startDeferred([["A", 1], ["B", 1]]);
    await waitPage(`window.__net.pendingGates("A") === 1 && window.__net.pendingGates("B") === 1`, "A/B 受控请求");
    await evalPage(`window.__net.respond("B"); true`);
    await waitPage(`(() => { const state = window.__4b.hook.state(); return state.tabs.some((tab) => tab.sessionId === "B") && state.activeSessionId === "B"; })()`, "B 先完成并成为活动标签", 5000);
    await evalPage(`window.__net.respond("A"); true`);
    const results = await settleAll();
    const state = await evalPage(`window.__4b.hook.state()`);
    assert.equal(state.tabs.length, 3, "初始标签 + A + B 共 3 个");
    assert.equal(state.tabs.filter((tab) => tab.sessionId === "A").length, 1, "A 应在后台加载成功");
    assert.equal(state.tabs.filter((tab) => tab.sessionId === "B").length, 1);
    assert.equal(state.activeSessionId, "B", "逆序返回时后发起的 B 必须保持活动");
    assertResultsConsistency(state, results, "21");
    assertInvariants(state, "21");
    return { tabs: state.tabs.map((tab) => tab.sessionId), activeSessionId: state.activeSessionId, results };
  });

  await runScenario("22 请求等待期间用户主动切换已有标签", async () => {
    const novel = "hook-s22";
    await seedTabs(novel, "22", ["seed1"]);
    const before = await evalPage(`window.__4b.hook.state()`);
    const blankKey = before.tabs.find((tab) => tab.sessionId === null).key;
    await startDeferred([["A", 1]]);
    await waitPage(`window.__net.pendingGates("A") === 1`, "A 受控请求");
    await evalPage(`window.__4b.hook.selectTab(${JSON.stringify(blankKey)}); true`);
    await flushFrames(2);
    await evalPage(`window.__net.respond("A"); true`);
    const results = await settleAll();
    const state = await evalPage(`window.__4b.hook.state()`);
    assert.equal(state.tabs.some((tab) => tab.sessionId === "A"), true, "A 应后台加载成功");
    assert.equal(state.activeKey, blankKey, "用户主动切换的标签必须保持活动");
    assert.equal(state.activeSessionId, null);
    assertResultsConsistency(state, results, "22");
    assertInvariants(state, "22");
    return { activeKey: state.activeKey, tabs: state.tabs.map((tab) => tab.sessionId) };
  });

  await runScenario("23 请求等待期间用户主动新建标签", async () => {
    const novel = "hook-s23";
    await resetHook("23", novel);
    await startDeferred([["A", 1]]);
    await waitPage(`window.__net.pendingGates("A") === 1`, "A 受控请求");
    await evalPage(`window.__4b.hook.newTab(); true`);
    await flushFrames(2);
    const afterNew = await evalPage(`window.__4b.hook.state()`);
    assert.equal(afterNew.tabs.length, 2, "新建标签后应有 2 个标签");
    const newKey = afterNew.activeKey;
    await evalPage(`window.__net.respond("A"); true`);
    const results = await settleAll();
    const state = await evalPage(`window.__4b.hook.state()`);
    assert.equal(state.tabs.length, 3, "A 后台追加后共 3 个标签");
    assert.equal(state.activeKey, newKey, "用户主动新建的标签必须保持活动");
    assert.equal(state.activeSessionId, null);
    assert.equal(state.tabs.some((tab) => tab.sessionId === "A"), true);
    assertResultsConsistency(state, results, "23");
    assertInvariants(state, "23");
    return { activeKey: state.activeKey, tabs: state.tabs.map((tab) => tab.sessionId) };
  });

  await runScenario("24 A/A并发，首次完成后关闭A，再释放第二个请求", async () => {
    const novel = "hook-s24";
    await resetHook("24", novel);
    await startDeferred([["A", 2]]);
    await waitPage(`window.__net.pendingGates("A") === 2`, "A/A 两个受控请求");
    await evalPage(`window.__net.respond("A", { items: [], hasMore: false, beforeId: null }, 0); true`);
    await waitPage(`window.__4b.hook.state().tabs.some((tab) => tab.sessionId === "A")`, "首个 A 请求完成", 5000);
    const opened = await evalPage(`window.__4b.hook.state()`);
    const aKey = opened.tabs.find((tab) => tab.sessionId === "A").key;
    await evalPage(`window.__4b.hook.closeTab(${JSON.stringify(aKey)}); true`);
    await flushFrames(2);
    await evalPage(`window.__net.respond("A", { items: [], hasMore: false, beforeId: null }, 1); true`);
    const results = await settleAll();
    const state = await evalPage(`window.__4b.hook.state()`);
    assert.equal(state.tabs.some((tab) => tab.sessionId === "A"), false, "关闭 A 后迟到的第二个 A 请求不得复活标签");
    assert.equal(state.tabs.length, 1);
    const recSecond = results[1];
    assert.equal(recSecond.result.ok, false, "被关闭失效的请求不得返回 ok");
    assert.equal(recSecond.result.reason, "cancelled", "失效请求应返回 cancelled");
    assert.equal(results[0].result.ok, true);
    assertResultsConsistency(state, results, "24", { allowOkAbsent: ["A"] });
    assertInvariants(state, "24");
    return { tabs: state.tabs.map((tab) => tab.sessionId), results };
  });

  await runScenario("25 打开A未完成，删除A，再释放旧消息GET", async () => {
    const novel = "panel-s25";
    const sid = "pA25";
    const title = "待删除会话25";
    await panelReset("25", novel);
    await panelSetSessions([{ id: sid, title, agentId: "supervisor", mode: "chat", novelId: novel, chapterId: null, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }]);
    await evalPage(`window.__net.defer(${JSON.stringify(sid)}, 1); true`);
    await panelOpenDrawer("25");
    await panelClickRow(title);
    await waitPage(`window.__net.pendingGates(${JSON.stringify(sid)}) === 1`, "打开 A 的消息 GET 挂起", 5000);
    await drawerClosedWait();
    await panelOpenDrawer("25-reopen");
    await clickElement(`(() => { const d = document.querySelector('[data-yf-drawer-side]'); if (!d) return null; const titleBtn = [...d.querySelectorAll('button')].find((b) => (b.textContent || '').includes(${JSON.stringify(title)})); return titleBtn && titleBtn.parentElement ? titleBtn.parentElement.querySelector('button[aria-label="删除会话"]') : null; })()`, "删除 A 图标");
    await waitPage(`(() => { const dialogs = [...document.querySelectorAll('[role="dialog"]')]; return dialogs.some((d) => (d.textContent || '').includes('删除会话')); })()`, "删除确认框出现", 5000);
    await clickElement(`([...document.querySelectorAll('[role="dialog"] button')].find((b) => (b.textContent || '').trim() === '删除') || null)`, "确认删除 A");
    await waitPage(`window.__net.deleted.includes(${JSON.stringify(sid)})`, "DELETE 请求完成", 5000);
    await flushFrames(3);
    assert.equal(await evalPage(`window.__net.pendingGates(${JSON.stringify(sid)})`), 1, "旧消息 GET 仍应在删除完成后才释放");
    await evalPage(`window.__net.respond(${JSON.stringify(sid)}); true`);
    await waitPage(`window.__net.pendingGates(${JSON.stringify(sid)}) === 0`, "旧消息 GET 已释放", 5000);
    await flushFrames(4);
    const headerHasTitle = await panelHeaderHas(title);
    assert.equal(headerHasTitle, false, "已删除会话的迟到响应不得重新出现在标签栏");
    const tabs = await panelTabSnapshot();
    assert.equal(tabs.count, 1, "删除后仍应只有 1 个初始标签");
    return { tabs: tabs.count, headerHasTitle };
  }, { skipHookInvariant: true });

  await runScenario("26 删除A后检查缓存及重新挂载状态", async () => {
    const novel = "hook-s26";
    await resetHook("26", novel);
    await evalPage(`window.__net.defer("A", 1); true`);
    await evalPage(`window.__4b.hook.open("A"); true`);
    await waitPage(`window.__net.pendingGates("A") === 1`, "打开 A 的请求挂起", 5000);
    await evalPage(`window.__4b.hook.closeSession("A"); true`);
    await evalPage(`window.__net.respond("A"); true`);
    const results = await settleAll();
    assert.equal(results[0].result.ok, false);
    assert.equal(results[0].result.reason, "cancelled");
    const beforeRemount = await evalPage(`window.__4b.hook.state()`);
    assert.equal(beforeRemount.tabs.some((tab) => tab.sessionId === "A"), false);
    await evalPage(`window.__4b.hook.remount(); true`);
    await waitPage(`(() => { const state = window.__4b.hook.state(); return !!state && state.novelId === ${JSON.stringify(novel)} && state.tabs.length === 1; })()`, "删除后重新挂载", 5000);
    const after = await evalPage(`window.__4b.hook.state()`);
    assert.equal(after.tabs.some((tab) => tab.sessionId === "A"), false, "重新挂载后缓存中不得复活 A");
    assert.equal(after.tabs[0].sessionId, null);
    assertInvariants(after, "26");
    return { tabs: after.tabs.map((tab) => tab.sessionId) };
  });

  await runScenario("27 抽屉列表两次GET逆序成功返回", async () => {
    const novel = "panel-s27";
    await panelReset("27", novel);
    await evalPage(`window.__net.deferList(2); true`);
    await panelOpenDrawer("27");
    await waitPage(`window.__net.pendingLists() === 1`, "列表 GET#1 挂起", 5000);
    await clickExpr(`document.querySelector('[data-yf-drawer-side] button[aria-label="关闭"]')`);
    await drawerClosedWait();
    await panelOpenDrawer("27-reopen");
    await waitPage(`window.__net.pendingLists() === 2`, "列表 GET#2 挂起", 5000);
    const oldRows = [{ id: "old27", title: "旧会话27", agentId: "supervisor", mode: "chat", novelId: novel, chapterId: null, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }];
    const newRows = [{ id: "new27", title: "新会话27", agentId: "supervisor", mode: "chat", novelId: novel, chapterId: null, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }];
    await evalPage(`window.__net.respondList(1, ${JSON.stringify(newRows)}); true`);
    await waitPage(`(() => { const d = document.querySelector('[data-yf-drawer-side]'); return !!d && (d.textContent || '').includes('新会话27'); })()`, "新列表渲染", 5000);
    await evalPage(`window.__net.respondList(0, ${JSON.stringify(oldRows)}); true`);
    await flushFrames(5);
    const drawer = await drawerState();
    assert.ok(drawer.text.includes("新会话27"), "新 GET 结果不得被旧 GET 覆盖");
    assert.equal(drawer.text.includes("旧会话27"), false, "旧 GET 成功结果不得覆盖当前列表");
    assert.equal(drawer.text.includes("重新加载"), false, "不应进入失败态");
    return { text: "ok" };
  }, { skipHookInvariant: true });

  await runScenario("28 旧GET失败不得覆盖新GET成功结果", async () => {
    const novel = "panel-s28";
    await panelReset("28", novel);
    await evalPage(`window.__net.deferList(2); true`);
    await panelOpenDrawer("28");
    await waitPage(`window.__net.pendingLists() === 1`, "列表 GET#1 挂起", 5000);
    await clickExpr(`document.querySelector('[data-yf-drawer-side] button[aria-label="关闭"]')`);
    await drawerClosedWait();
    await panelOpenDrawer("28-reopen");
    await waitPage(`window.__net.pendingLists() === 2`, "列表 GET#2 挂起", 5000);
    const newRows = [{ id: "new28", title: "新会话28", agentId: "supervisor", mode: "chat", novelId: novel, chapterId: null, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }];
    await evalPage(`window.__net.respondList(1, ${JSON.stringify(newRows)}); true`);
    await waitPage(`(() => { const d = document.querySelector('[data-yf-drawer-side]'); return !!d && (d.textContent || '').includes('新会话28'); })()`, "新列表渲染", 5000);
    await evalPage(`window.__net.failList(0, "旧列表失败"); true`);
    await flushFrames(5);
    const drawer = await drawerState();
    assert.ok(drawer.text.includes("新会话28"), "旧 GET 失败不得清掉新 GET 成功结果");
    assert.equal(drawer.text.includes("旧列表失败"), false, "旧失败提示不得显示");
    assert.equal(drawer.text.includes("重新加载"), false, "不得回退到失败界面");
    return { text: "ok" };
  }, { skipHookInvariant: true });

  await runScenario("29 旧GET的finally不得提前解除新GET加载状态", async () => {
    const novel = "panel-s29";
    await panelReset("29", novel);
    await evalPage(`window.__net.deferList(2); true`);
    await panelOpenDrawer("29");
    await waitPage(`window.__net.pendingLists() === 1`, "列表 GET#1 挂起", 5000);
    await clickExpr(`document.querySelector('[data-yf-drawer-side] button[aria-label="关闭"]')`);
    await drawerClosedWait();
    await panelOpenDrawer("29-reopen");
    await waitPage(`window.__net.pendingLists() === 2`, "列表 GET#2 挂起", 5000);
    const oldRows = [{ id: "old29", title: "旧会话29", agentId: "supervisor", mode: "chat", novelId: novel, chapterId: null, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }];
    await evalPage(`window.__net.respondList(0, ${JSON.stringify(oldRows)}); true`);
    await flushFrames(5);
    let loading = await evalPage(`(() => { const d = document.querySelector('[data-yf-drawer-side]'); return { skeletons: d ? d.querySelectorAll('.skeleton-shimmer').length : 0, text: d ? (d.textContent || '') : '' }; })()`);
    assert.ok(loading.skeletons > 0, "旧请求 finally 后新 GET 仍应保持加载骨架");
    assert.equal(loading.text.includes("旧会话29"), false, "旧结果不得提前显示");
    const newRows = [{ id: "new29", title: "新会话29", agentId: "supervisor", mode: "chat", novelId: novel, chapterId: null, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }];
    await evalPage(`window.__net.respondList(1, ${JSON.stringify(newRows)}); true`);
    await waitPage(`(() => { const d = document.querySelector('[data-yf-drawer-side]'); return !!d && (d.textContent || '').includes('新会话29') && d.querySelectorAll('.skeleton-shimmer').length === 0; })()`, "新列表完成并结束加载", 5000);
    loading = await evalPage(`(() => { const d = document.querySelector('[data-yf-drawer-side]'); return { skeletons: d ? d.querySelectorAll('.skeleton-shimmer').length : 0, text: d ? (d.textContent || '') : '' }; })()`);
    assert.equal(loading.skeletons, 0);
    return { ok: true };
  }, { skipHookInvariant: true });

  await runScenario("30 创建POST延迟，重开抽屉后旧POST失败", async () => {
    const novel = "panel-s30";
    await panelReset("30", novel);
    await evalPage(`window.__net.deferCreate(1); true`);
    await panelOpenDrawer("30");
    await clickElement(`([...document.querySelectorAll('[data-yf-drawer-side] button')].find((b) => (b.textContent || '').includes('新建会话')) || null)`, "新建会话按钮");
    await waitPage(`window.__net.pendingCreates("sheet") === 1`, "新建会话 POST 挂起", 5000);
    await clickExpr(`document.querySelector('[data-yf-drawer-side] button[aria-label="关闭"]')`);
    await drawerClosedWait();
    await panelOpenDrawer("30-reopen");
    const createEnabled = await evalPage(`(() => { const d = document.querySelector('[data-yf-drawer-side]'); const b = d ? [...d.querySelectorAll('button')].find((item) => (item.textContent || '').includes('新建会话')) : null; return !!b && !b.disabled; })()`);
    assert.equal(createEnabled, true, "重开抽屉后旧创建请求不得永久禁用新建按钮");
    const idx = await evalPage(`window.__net.createIndex("sheet")`);
    await evalPage(`window.__net.failCreate(${idx}, "旧创建失败"); true`);
    await waitPage(`window.__net.pendingCreates("sheet") === 0`, "旧创建 POST 结束", 5000);
    await flushFrames(5);
    const drawer = await drawerState();
    assert.equal(drawer.present, true, "旧创建失败不得关闭重新打开的抽屉");
    assert.equal(drawer.motion, "open");
    const toastText = await evalPage(`([...document.querySelectorAll('[role="status"]')].map((el) => el.textContent || '').join(' | '))`);
    assert.equal(toastText.includes("已新开本地会话"), false, "失效创建请求失败不得提示成功");
    const tabs = await panelTabSnapshot();
    assert.equal(tabs.count, 1, "失效创建请求不得产生本地标签");
    return { drawer: drawer.present, tabs: tabs.count };
  }, { skipHookInvariant: true });

  await runScenario("31 创建POST延迟，重开抽屉后旧POST成功", async () => {
    const novel = "panel-s31";
    await panelReset("31", novel);
    await evalPage(`window.__net.deferCreate(1); true`);
    await panelOpenDrawer("31");
    await clickElement(`([...document.querySelectorAll('[data-yf-drawer-side] button')].find((b) => (b.textContent || '').includes('新建会话')) || null)`, "新建会话按钮");
    await waitPage(`window.__net.pendingCreates("sheet") === 1`, "新建会话 POST 挂起", 5000);
    await clickExpr(`document.querySelector('[data-yf-drawer-side] button[aria-label="关闭"]')`);
    await drawerClosedWait();
    await panelOpenDrawer("31-reopen");
    const idx = await evalPage(`window.__net.createIndex("sheet")`);
    await evalPage(`window.__net.respondCreate(${idx}, "late-31"); true`);
    await waitPage(`window.__net.pendingCreates("sheet") === 0`, "旧创建 POST 成功返回", 5000);
    await flushFrames(5);
    const drawer = await drawerState();
    assert.equal(drawer.present, true, "旧创建成功不得关闭重新打开的抽屉");
    assert.equal(drawer.motion, "open");
    const tabs = await panelTabSnapshot();
    assert.equal(tabs.count, 1, "失效创建请求不得打开新标签");
    const calledLate = await evalPage(`window.__net.calls.some((call) => call.path.includes("late-31"))`);
    assert.equal(calledLate, false, "失效创建成功不得请求或注册该会话");
    return { drawer: drawer.present, tabs: tabs.count };
  }, { skipHookInvariant: true });

  await runScenario("32 beginExchange期间关闭所属标签", async () => {
    const novel = "hook-s32";
    await resetHook("32", novel);
    await evalPage(`window.__4b.hook.newTab(); true`);
    await flushFrames(2);
    const before = await evalPage(`window.__4b.hook.state()`);
    assert.equal(before.tabs.length, 2);
    const targetKey = before.activeKey;
    const assistantId = await evalPage(`window.__4b.hook.beginExchange("关闭中的问题"); true`);
    await flushFrames(2);
    await evalPage(`window.__4b.hook.patchExchange(${JSON.stringify(assistantId)}, { content: "半截内容", agentReply: "半截内容" }); true`);
    const started = await evalPage(`window.__4b.hook.state()`);
    assert.equal(started.streaming, true, "beginExchange 应进入生成中");
    assert.equal(started.streamingTabKey, targetKey);
    await evalPage(`window.__4b.hook.closeTab(${JSON.stringify(targetKey)}); true`);
    await flushFrames(3);
    const state = await evalPage(`window.__4b.hook.state()`);
    assert.equal(state.tabs.length, 1, "关闭生成中的标签后应只剩原标签");
    assert.equal(state.tabs.some((tab) => tab.key === targetKey), false);
    assert.equal(state.streaming, false, "关闭生成中的标签必须同步结束 streaming");
    assert.equal(state.streamingTabKey, null, "streamingTabKey 不得指向已关闭标签");
    assert.equal(state.activeKeyExists, true);
    assert.equal(state.tabs[0].messages.length, 0, "关闭页面的用户消息不得污染其他标签");
    assertInvariants(state, "32");
    await evalPage(`window.__4b.hook.endExchange({ persist: true }); true`);
    await flushFrames(3);
    const after = await evalPage(`window.__4b.hook.state()`);
    assert.equal(after.streaming, false);
    assert.equal(after.streamingTabKey, null);
    assert.equal(after.tabs.length, 1);
    assertInvariants(after, "32-after");
    return { tabs: after.tabs.map((tab) => tab.key === targetKey), streaming: after.streaming };
  });

  await runScenario("33 SSE生成期间关闭所属标签", async () => {
    const novel = "hook-s33";
    await resetHook("33", novel);
    const before = await evalPage(`window.__4b.hook.state()`);
    const oldKey = before.tabs[0].key;
    await evalPage(`window.__net.chatHoldAbort = true; true`);
    await evalPage(`(() => { void window.__4b.hook.startStream("流式中关闭"); return true; })()`);
    await waitPage(`window.__net.aiStreams.length === 1 && window.__4b.hook.state().streaming === true`, "SSE 流式请求建立", 5000);
    await flushFrames(1);
    await evalPage(`window.__net.aiStreams[0].push('data: {"type":"delta","text":"前"}\\n\\n'); true`);
    await waitPage(`(() => { const state = window.__4b.hook.state(); const msg = state.tabs[0].messages.find((item) => item.role === 'assistant'); return !!msg && msg.content === '前'; })()`, "第一段内容到达", 5000);
    await evalPage(`window.__4b.hook.closeTab(${JSON.stringify(oldKey)}); true`);
    await flushFrames(2);
    const closed = await evalPage(`window.__4b.hook.state()`);
    assert.equal(closed.tabs[0].key !== oldKey, true, "关闭流式标签后应立即切换标签");
    assert.equal(closed.streaming, false, "关闭流式标签必须在渲染提交中同步复位 streaming");
    assert.equal(closed.streamingTabKey, null, "streamingTabKey 必须清空且不得指向已关闭标签");
    assert.equal(await evalPage(`window.__net.aiStreams[0].aborted`), true, "关闭标签必须中止原 SSE AbortSignal");
    assert.equal(await evalPage(`window.__net.aiStreams[0].abortPending`), true, "旧 SSE 中止延迟中");
    assert.equal(closed.tabs[0].messages.length, 0, "新标签不得残留旧用户消息");
    assertInvariants(closed, "33-closed");
    const newKey = closed.tabs[0].key;
    await evalPage(`(() => { void window.__4b.hook.startStream("新任务"); return true; })()`);
    await waitPage(`window.__net.aiStreams.length === 2 && window.__4b.hook.state().streaming === true`, "关闭后新 SSE 请求建立", 5000);
    await flushFrames(3);
    await evalPage(`window.__net.aiStreams[1].push('data: {"type":"delta","text":"新"}\\n\\n'); true`);
    await waitPage(`(() => { const state = window.__4b.hook.state(); const tab = state.tabs.find((item) => item.key === ${JSON.stringify(newKey)}); const msg = tab && tab.messages.find((item) => item.role === 'assistant'); return !!msg && msg.content === '新' && state.streaming === true; })()`, "新任务流式内容到达", 5000);
    const releaseOld = await evalPage(`window.__net.releaseChatAbort(0)`);
    assert.equal(releaseOld, true, "应能释放旧 SSE 中止延迟");
    await waitPage(`window.__net.aiStreams[0].abortPending === false`, "旧 SSE 中止迟到完成", 5000);
    await flushFrames(4);
    const stillMine = await evalPage(`(() => { const state = window.__4b.hook.state(); const tab = state.tabs.find((item) => item.key === ${JSON.stringify(newKey)}); const msg = tab && tab.messages.find((item) => item.role === 'assistant'); return { streaming: state.streaming, streamingTabKey: state.streamingTabKey, content: msg ? msg.content : null }; })()`);
    assert.equal(stillMine.streaming, true, "旧任务迟到清理不得清除新任务 streaming");
    assert.equal(stillMine.streamingTabKey, newKey, "旧任务清理不得干扰新任务 streamingTabKey");
    assert.equal(stillMine.content, "新", "旧任务收尾不得覆盖新任务消息");
    await evalPage(`window.__net.aiStreams[1].push('data: {"type":"done","usage":null}\\n\\n'); window.__net.aiStreams[1].push('data: [DONE]\\n\\n'); window.__net.aiStreams[1].close(); true`);
    await waitPage(`window.__4b.hook.state().streaming === false`, "新任务流式结束", 5000);
    const finalState = await evalPage(`window.__4b.hook.state()`);
    const msg = finalState.tabs.find((tab) => tab.key === newKey).messages.find((item) => item.role === "assistant");
    assert.equal(msg.status, "complete");
    assert.equal(msg.content, "新");
    assertInvariants(finalState, "33");
    return { content: msg.content, streamingTabKey: finalState.streamingTabKey };
  });

  await runScenario("34 Agent中止延迟期间检查标签状态和新任务隔离", async () => {
    const novel = "panel-s34";
    await panelReset("34", novel);
    await clickExpr(`document.querySelector('#panel-host header button[aria-label="新建会话"]')`);
    await waitPage(`document.querySelectorAll('#panel-host header [role="button"][aria-pressed]').length === 2`, "面板创建第二个标签", 5000);
    await evalPage(`window.__net.agentHoldAbort = true; true`);
    await evalPage(`(() => {
      const ta = document.querySelector('#panel-host textarea');
      if (!ta) throw new Error('missing composer textarea');
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, '触发真实 Agent 任务');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
    await waitPage(`([...document.querySelectorAll('#panel-host button')].some((b) => (b.textContent || '').includes('发送') && !b.disabled))`, "发送按钮可用", 5000);
    await clickElement(`([...document.querySelectorAll('#panel-host button')].find((b) => (b.textContent || '').includes('发送') && !b.disabled) || null)`, "发送 Agent 任务");
    await waitPage(`window.__net.agentStreams.length === 1 && [...document.querySelectorAll('#panel-host button')].some((b) => (b.textContent || '').includes('停止'))`, "真实 Agent 流建立", 6000);
    await clickElement(`document.querySelector('#panel-host header [role="button"][aria-pressed="true"] button[aria-label="关闭会话"]')`, "关闭正在生成 Agent 的标签");
    await waitPage(`document.querySelectorAll('#panel-host header [role="button"][aria-pressed]').length === 1`, "关闭后只剩一个标签", 5000);
    await waitPage(`![...document.querySelectorAll('#panel-host button')].some((b) => (b.textContent || '').includes('停止'))`, "关闭后界面退出生成中", 5000);
    await waitPage(`window.__net.agentStreams[0].aborted === true && window.__net.agentStreams[0].abortPending === true`, "Agent 中止进入延迟", 5000);
    await evalPage(`(() => {
      const ta = document.querySelector('#panel-host textarea');
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, '新的独立任务');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
    await waitPage(`([...document.querySelectorAll('#panel-host button')].some((b) => (b.textContent || '').includes('发送') && !b.disabled))`, "新任务发送按钮可用", 5000);
    await clickElement(`([...document.querySelectorAll('#panel-host button')].find((b) => (b.textContent || '').includes('发送') && !b.disabled) || null)`, "发送新 Agent 任务");
    await waitPage(`window.__net.agentStreams.length === 2 && [...document.querySelectorAll('#panel-host button')].some((b) => (b.textContent || '').includes('停止'))`, "新 Agent 流建立", 6000);
    const released = await evalPage(`window.__net.releaseAgentAbort(0)`);
    assert.equal(released, true, "应能释放旧 Agent 中止延迟");
    await waitPage(`window.__net.agentStreams[0].abortPending === false`, "旧 Agent 中止迟到完成", 5000);
    await flushFrames(4);
    const stillStreaming = await evalPage(`(() => ({ stop: [...document.querySelectorAll('#panel-host button')].some((b) => (b.textContent || '').includes('停止')), tabs: document.querySelectorAll('#panel-host header [role="button"][aria-pressed]').length }))()`);
    assert.equal(stillStreaming.stop, true, "旧 Agent 迟到清理不得清除新任务的生成状态");
    assert.equal(stillStreaming.tabs, 1, "新任务标签数量保持稳定");
    await evalPage(`window.__net.agentStreams[1].push('data: {"type":"done","usage":null}\\n\\n'); true`);
    await evalPage(`window.__net.agentStreams[1].close(); true`);
    await waitPage(`![...document.querySelectorAll('#panel-host button')].some((b) => (b.textContent || '').includes('停止'))`, "新 Agent 任务正常结束", 6000);
    return { stillStreaming, released };
  }, { skipHookInvariant: true });

  await runScenario("35 同一JS任务切换作品并释放旧请求", async () => {
    const novel = "hook-s35";
    const nextNovel = "hook-s35-next";
    await resetHook("35", novel);
    await evalPage(`window.__net.defer("A", 1); true`);
    await evalPage(`window.__4b.hook.open("A"); true`);
    await waitPage(`window.__net.pendingGates("A") === 1`, "旧作品 A 请求挂起", 5000);
    await evalPage(`(() => { window.__4b.hook.setNovel(${JSON.stringify(nextNovel)}); window.__net.respond("A"); return true; })()`);
    await waitPage(`(() => { const state = window.__4b.hook.state(); return !!state && state.novelId === ${JSON.stringify(nextNovel)} && state.tabs.length === 1 && state.tabs[0].sessionId === null; })()`, "切换作品后新作品状态干净", 6000);
    const results = await settleAll();
    assert.equal(results[results.length - 1].settled, true, "旧作品请求应已结算");
    assert.equal(results[results.length - 1].result.ok, false);
    assert.equal(results[results.length - 1].result.reason, "context-changed", "跨作品迟到响应必须标记 context-changed");
    const state = await evalPage(`window.__4b.hook.state()`);
    assert.equal(state.novelId, nextNovel);
    assert.equal(state.tabs.length, 1);
    assertInvariants(state, "35");
    return { results, tabs: state.tabs.map((tab) => tab.sessionId) };
  });

  await runScenario("36 重复sessionId缓存恢复及活动标签一致性", async () => {
    const novel = "hook-s36";
    await resetHook("36", novel);
    await evalPage(`(() => {
      const ISO = "2026-01-01T00:00:00.000Z";
      const message = (id, content) => ({ id, createdAt: ISO, role: "user", content, status: "complete", actions: [], error: "", usage: null, model: "", provider: "" });
      const tab = (key, sessionId, content) => ({
        key, createdAt: ISO, agentId: window.__4b.defaultAgentId, messages: [message("m-" + key, content)], title: content, sessionId,
      });
      const tabs = [
        tab("t1", "DUP", "重复一"),
        tab("t2", "DUP", "重复二"),
        tab("t3", "S2", "第二"),
        tab("t4", "S3", "第三"),
        tab("t5", "S4", "第四"),
      ];
      window.__4b.cache.write("ai:" + ${JSON.stringify(novel)} + ":" + window.__4b.defaultAgentId, { tabs, activeKey: "t2" });
      return true;
    })()`);
    await evalPage(`window.__4b.hook.remount(); true`);
    await waitPage(`(() => { const state = window.__4b.hook.state(); return !!state && state.novelId === ${JSON.stringify(novel)} && state.tabs.length > 0; })()`, "缓存恢复完成", 5000);
    const state = await evalPage(`window.__4b.hook.state()`);
    assert.ok(state.tabs.length <= 3, "缓存恢复不得超过 3 个标签");
    const ids = state.tabs.map((tab) => tab.sessionId).filter(Boolean);
    assert.equal(new Set(ids).size, ids.length, "缓存恢复后的非空 sessionId 必须唯一");
    assert.equal(state.tabs.filter((tab) => tab.sessionId === "DUP").length, 1, "重复 sessionId 只保留一个标签");
    assert.equal(state.activeKeyExists, true, "活动标签必须存在");
    assert.equal(state.activeTabKey, state.activeKey, "activeTab 必须与 activeKey 一致");
    assertInvariants(state, "36");
    return { tabs: state.tabs.map((tab) => ({ key: tab.key, sessionId: tab.sessionId })), activeKey: state.activeKey };
  });

  /* ============ 4b-1-R3 新增 37-48 项 ============ */

  await runScenario("37 prepareSession创建挂起，打开同ID历史会话，删除该会话，再释放旧创建响应", async () => {
    const novel = "hook-s37";
    const sid = "S37";
    await resetHook("37", novel);
    await evalPage(`window.__net.deferCreate(1); true`);
    await evalPage(`(() => { void window.__4b.hook.prepare(); return true; })()`);
    await waitPage(`window.__net.pendingCreates("hook") === 1`, "prepareSession 创建请求挂起", 5000);
    await evalPage(`window.__4b.hook.open(${JSON.stringify(sid)}); true`);
    await waitPage(`window.__4b.hook.state().tabs.some((tab) => tab.sessionId === ${JSON.stringify(sid)})`, "同 ID 历史会话已打开", 5000);
    await evalPage(`window.__4b.hook.closeSession(${JSON.stringify(sid)}); true`);
    await waitPage(`window.__4b.hook.state().tabs.every((tab) => tab.sessionId !== ${JSON.stringify(sid)})`, "同 ID 会话已删除", 5000);
    const idx = await evalPage(`window.__net.createIndex("hook")`);
    await evalPage(`window.__net.respondCreate(${idx}, ${JSON.stringify(sid)}); true`);
    await waitPage(`window.__4b.prepared !== undefined`, "旧 prepareSession 返回", 5000);
    await flushFrames(4);
    const prepared = await evalPage(`window.__4b.prepared`);
    const state = await evalPage(`window.__4b.hook.state()`);
    assert.equal(state.tabs.some((tab) => tab.sessionId === sid), false, "已删除会话 ID 不得被旧创建响应重新绑定");
    assert.equal(prepared, null, "被删除失效的创建请求不得返回可用 ID");
    assertInvariants(state, "37");
    return { prepared, tabs: state.tabs.map((tab) => tab.sessionId) };
  });

  await runScenario("38 真实AiPanel发送创建挂起，抽屉同ID会话删除后释放POST不得发送", async () => {
    const novel = "panel-s38";
    const sid = "S38";
    const title = "会话 " + sid;
    await panelReset("38", novel);
    await panelSetSessions([{ id: sid, title, agentId: "supervisor", mode: "chat", novelId: novel, chapterId: null, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }]);
    await evalPage(`window.__net.deferCreate(1); true`);
    await panelSetDraft("准备发送但会话被删除");
    await panelClickSend();
    await waitPage(`window.__net.pendingCreates("hook") === 1`, "Agent 创建请求挂起", 5000);
    await waitPage(`([...document.querySelectorAll('#panel-host button')].some((b) => (b.textContent || '').replace(/\\s+/g, '').includes('准备中')))`, "面板进入准备状态", 5000);
    await panelOpenDrawer("38");
    await waitPage(`(() => { const d = document.querySelector('[data-yf-drawer-side]'); return !!d && (d.textContent || '').includes(${JSON.stringify(title)}); })()`, "抽屉出现同 ID 会话", 5000);
    await panelDeleteRow(title);
    await waitPage(`window.__net.deleted.includes(${JSON.stringify(sid)})`, "同 ID 会话删除完成", 5000);
    const idx = await evalPage(`window.__net.createIndex("hook")`);
    await evalPage(`window.__net.respondCreate(${idx}, ${JSON.stringify(sid)}); true`);
    await waitPage(`window.__net.pendingCreates("hook") === 0`, "旧创建 POST 已返回", 5000);
    await flushFrames(5);
    const agentCount = await evalPage(`window.__net.agentStreams.length`);
    const chatCount = await evalPage(`window.__net.aiStreams.length`);
    assert.equal(agentCount, 0, "失效创建不得发起 Agent 请求");
    assert.equal(chatCount, 0, "失效创建不得发起普通聊天请求或本地降级发送");
    const composer = await panelComposer();
    assert.equal(composer.preparing, false, "失效创建后必须退出准备状态");
    assert.equal(composer.stopping, false, "失效创建不得残留生成状态");
    const tabs = await panelTabSnapshot();
    assert.equal(tabs.count, 1, "失效创建不得产生新标签");
    return { agentCount, chatCount, composer, tabs: tabs.count };
  }, { skipHookInvariant: true });

  await runScenario("39 输入非空草稿并发送，创建挂起，打开同ID历史会话后释放创建响应", async () => {
    const novel = "panel-s39";
    const sid = "S39";
    const title = "会话 " + sid;
    await panelReset("39", novel);
    await panelSetSessions([{ id: sid, title, agentId: "supervisor", mode: "chat", novelId: novel, chapterId: null, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }]);
    await evalPage(`window.__net.deferCreate(1); true`);
    await panelSetDraft("原始输入不可丢失");
    await panelClickSend();
    await waitPage(`window.__net.pendingCreates("hook") === 1`, "创建请求挂起", 5000);
    await panelOpenDrawer("39");
    await panelClickRow(title);
    await waitPage(`document.querySelectorAll('#panel-host header [role="button"][aria-pressed]').length === 2`, "历史会话打开为第二个标签", 5000);
    await waitPage(`(() => { const tabs = [...document.querySelectorAll('#panel-host header [role="button"][aria-pressed]')]; const active = tabs.find((tab) => tab.getAttribute('aria-pressed') === 'true'); return !!active && (active.textContent || '').includes(${JSON.stringify(title)}); })()`, "历史会话成为活动标签", 5000);
    const idx = await evalPage(`window.__net.createIndex("hook")`);
    await evalPage(`window.__net.respondCreate(${idx}, ${JSON.stringify(sid)}); true`);
    await waitPage(`window.__net.pendingCreates("hook") === 0`, "创建响应已释放", 5000);
    await flushFrames(5);
    const composer = await panelComposer();
    assert.ok(composer.draft.includes("原始输入不可丢失"), "原输入不得丢失或变得不可访问");
    assert.equal(composer.preparing, false, "合并后应退出准备状态");
    assert.equal(composer.sendEnabled, true, "保留非空草稿后发送按钮应可用");
    assert.equal(await evalPage(`window.__net.agentStreams.length`), 0, "被合并取消的旧任务不得发起 Agent 请求");
    assert.equal(await evalPage(`window.__net.aiStreams.length`), 0, "被合并取消的旧任务不得发起聊天请求");
    const tabs = await panelTabSnapshot();
    assert.equal(tabs.count, 1, "相同会话只保留一个标签");
    return { draft: composer.draft, tabs: tabs.count };
  }, { skipHookInvariant: true });

  await runScenario("40 合并双方均存在独立草稿，不得静默覆盖任何一侧", async () => {
    const novel = "panel-s40";
    const sid = "S40";
    const title = "会话 " + sid;
    await panelReset("40", novel);
    await panelSetSessions([{ id: sid, title, agentId: "supervisor", mode: "chat", novelId: novel, chapterId: null, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }]);
    await evalPage(`window.__net.deferCreate(1); true`);
    await panelSetDraft("甲侧独立草稿");
    await panelClickSend();
    await waitPage(`window.__net.pendingCreates("hook") === 1`, "创建请求挂起", 5000);
    await panelOpenDrawer("40");
    await panelClickRow(title);
    await waitPage(`document.querySelectorAll('#panel-host header [role="button"][aria-pressed]').length === 2`, "历史会话打开为第二个标签", 5000);
    await waitPage(`(() => { const active = document.querySelector('#panel-host header [role="button"][aria-pressed="true"]'); return !!active && (active.textContent || '').includes(${JSON.stringify(title)}); })()`, "历史会话成为活动标签", 5000);
    await panelSetDraft("乙侧独立草稿");
    const idx = await evalPage(`window.__net.createIndex("hook")`);
    await evalPage(`window.__net.respondCreate(${idx}, ${JSON.stringify(sid)}); true`);
    await waitPage(`window.__net.pendingCreates("hook") === 0`, "创建响应已释放", 5000);
    await flushFrames(5);
    const composer = await panelComposer();
    assert.ok(composer.draft.includes("甲侧独立草稿"), "甲侧草稿不得被静默覆盖");
    assert.ok(composer.draft.includes("乙侧独立草稿"), "乙侧草稿不得被静默覆盖");
    assert.equal(await evalPage(`window.__net.agentStreams.length`), 0, "合并取消的旧任务不得发送");
    const tabs = await panelTabSnapshot();
    assert.equal(tabs.count, 1, "相同会话只保留一个标签");
    return { draft: composer.draft, tabs: tabs.count };
  }, { skipHookInvariant: true });

  await runScenario("41 创建准备阶段关闭所属标签，不释放原POST立即退出准备状态", async () => {
    const novel = "panel-s41";
    await panelReset("41", novel);
    await clickExpr(`document.querySelector('#panel-host header button[aria-label="新建会话"]')`);
    await waitPage(`document.querySelectorAll('#panel-host header [role="button"][aria-pressed]').length === 2`, "准备标签创建完成", 5000);
    await evalPage(`window.__net.deferCreate(1); true`);
    await panelSetDraft("准备阶段草稿");
    await panelClickSend();
    await waitPage(`window.__net.pendingCreates("hook") === 1`, "准备阶段创建请求挂起", 5000);
    await waitPage(`([...document.querySelectorAll('#panel-host button')].some((b) => (b.textContent || '').replace(/\\s+/g, '').includes('准备中')))`, "进入准备状态", 5000);
    await panelCloseActiveTab();
    await waitPage(`document.querySelectorAll('#panel-host header [role="button"][aria-pressed]').length === 1`, "所属标签已关闭", 5000);
    await flushFrames(3);
    const closed = await panelComposer();
    assert.equal(closed.preparing, false, "不释放旧 POST 也必须立即退出准备状态");
    assert.equal(await evalPage(`window.__net.pendingCreates("hook")`), 1, "原创建 POST 仍未释放");
    await panelSetDraft("关闭后的新草稿");
    await flushFrames(2);
    const after = await panelComposer();
    assert.equal(after.draft, "关闭后的新草稿");
    assert.equal(after.sendEnabled, true, "输入新草稿后发送按钮必须可用");
    assert.equal(await evalPage(`window.__net.agentStreams.length`), 0, "关闭准备标签不得发送 Agent 请求");
    return { preparing: closed.preparing, sendEnabled: after.sendEnabled, pending: 1 };
  }, { skipHookInvariant: true });

  await runScenario("42 场景41后立即启动新任务，再释放旧创建POST", async () => {
    const novel = "panel-s42";
    await panelReset("42", novel);
    await clickExpr(`document.querySelector('#panel-host header button[aria-label="新建会话"]')`);
    await waitPage(`document.querySelectorAll('#panel-host header [role="button"][aria-pressed]').length === 2`, "准备标签创建完成", 5000);
    await evalPage(`window.__net.deferCreate(2); true`);
    await panelSetDraft("旧任务草稿");
    await panelClickSend();
    await waitPage(`window.__net.pendingCreates("hook") === 1`, "旧任务创建请求挂起", 5000);
    await waitPage(`([...document.querySelectorAll('#panel-host button')].some((b) => (b.textContent || '').replace(/\\s+/g, '').includes('准备中')))`, "旧任务进入准备", 5000);
    await panelCloseActiveTab();
    await waitPage(`document.querySelectorAll('#panel-host header [role="button"][aria-pressed]').length === 1`, "旧标签已关闭", 5000);
    await flushFrames(3);
    assert.equal((await panelComposer()).preparing, false);
    await panelSetDraft("新任务草稿");
    await panelClickSend();
    await waitPage(`window.__net.pendingCreates("hook") === 2`, "新任务创建请求挂起", 5000);
    const newPreparing = await panelComposer();
    assert.equal(newPreparing.preparing, true, "新任务应处于准备状态");
    const idxOld = await evalPage(`window.__net.createIndex("hook", 0)`);
    const idxNew = await evalPage(`window.__net.createIndex("hook", 1)`);
    await evalPage(`window.__net.respondCreate(${idxOld}, "old42"); true`);
    await waitPage(`window.__net.pendingCreates("hook") === 1`, "旧创建 POST 已释放", 5000);
    await flushFrames(5);
    const mid = await panelComposer();
    assert.equal(mid.draft, "新任务草稿", "旧任务返回不得修改新任务草稿");
    assert.equal(mid.preparing, true, "旧任务返回不得修改新任务 preparing");
    assert.equal(mid.stopping, false, "旧任务返回不得触发新任务 streaming");
    assert.equal(await evalPage(`window.__net.agentStreams.length`), 0, "旧任务返回不得发起 Agent 请求");
    assert.equal(await evalPage(`window.__net.aiStreams.length`), 0, "旧任务返回不得发起聊天请求");
    await evalPage(`window.__net.respondCreate(${idxNew}, "new42"); true`);
    await waitPage(`window.__net.pendingCreates("hook") === 0 && window.__net.agentStreams.length === 1`, "新任务 Agent 流建立", 6000);
    await waitPage(`([...document.querySelectorAll('#panel-host button')].some((b) => (b.textContent || '').replace(/\\s+/g, '').includes('停止')))`, "新任务进入 streaming", 5000);
    const body = await evalPage(`window.__net.agentStreams[0].body`);
    assert.equal(body.sessionId, "new42", "新任务必须使用自己的会话 ID");
    const live = await panelComposer();
    assert.equal(live.preparing, false, "新任务开始后准备状态结束");
    assert.equal(live.draft, "", "新任务 beginExchange 后才清空草稿");
    assert.ok(await evalPage(`document.querySelector('#panel-host').textContent.includes('新任务草稿')`), "新任务用户消息应属于新任务");
    await evalPage(`window.__net.agentStreams[0].push('data: {"type":"done","usage":null}\\n\\n'); true`);
    await evalPage(`window.__net.agentStreams[0].close(); true`);
    await waitPage(`![...document.querySelectorAll('#panel-host button')].some((b) => (b.textContent || '').replace(/\\s+/g, '').includes('停止'))`, "新任务正常结束", 6000);
    return { bodySession: body.sessionId, newTaskMessages: "ok" };
  }, { skipHookInvariant: true });

  await runScenario("43 缓存包含OTHER、S、S且两个S消息ID不同，恢复后保留两条并保持S活动", async () => {
    const novel = "hook-s43";
    await resetHook("43", novel);
    await evalPage(`(() => {
      const ISO = "2026-01-01T00:00:00.000Z";
      const msg = (id, content) => ({ id, createdAt: ISO, role: "user", content, status: "complete", actions: [], error: "", usage: null, model: "", provider: "" });
      const tab = (key, sessionId, messages) => ({ key, createdAt: ISO, agentId: window.__4b.defaultAgentId, messages, title: "标题-" + key, sessionId });
      const tabs = [
        tab("o1", "OTHER", [msg("mo", "其他会话消息")]),
        tab("s1", "S", [msg("m1", "第一条")]),
        tab("s2", "S", [msg("m2", "第二条")]),
      ];
      window.__4b.cache.write("ai:" + ${JSON.stringify(novel)} + ":" + window.__4b.defaultAgentId, { tabs, activeKey: "s2" });
      return true;
    })()`);
    await evalPage(`window.__4b.hook.remount(); true`);
    await waitPage(`(() => { const state = window.__4b.hook.state(); return !!state && state.novelId === ${JSON.stringify(novel)} && state.tabs.length > 0; })()`, "43 缓存恢复", 5000);
    const state = await evalPage(`window.__4b.hook.state()`);
    assert.ok(state.tabs.length <= 3, "恢复后最多 3 个标签");
    const dup = state.tabs.filter((tab) => tab.sessionId === "S");
    assert.equal(dup.length, 1, "重复会话 S 应合并为一个标签");
    const ids = dup[0].messages.map((message) => message.id);
    assert.equal(ids.length, 2, "两个 S 的消息必须保留两条");
    assert.ok(ids.includes("m1") && ids.includes("m2"), "两条不同消息 ID 都必须存在");
    assert.equal(state.activeSessionId, "S", "原活动会话仍应为 S");
    assert.equal(state.activeTabKey, state.activeKey, "活动标签必须一致");
    assertInvariants(state, "43");
    return { tabs: state.tabs.map((tab) => ({ sessionId: tab.sessionId, ids: tab.messages.map((m) => m.id) })), activeSessionId: state.activeSessionId };
  });

  await runScenario("44 重复缓存部分相同消息ID、独有消息与历史游标合并", async () => {
    const novel = "hook-s44";
    await resetHook("44", novel);
    await evalPage(`(() => {
      const base = "2026-01-01T00:00:0";
      const msg = (id, content, second) => ({ id, createdAt: base + second + ".000Z", role: "user", content, status: "complete", actions: [], error: "", usage: null, model: "", provider: "" });
      const tabs = [
        { key: "a", createdAt: base + "1.000Z", agentId: window.__4b.defaultAgentId, title: "旧页", sessionId: "S44", olderMessagesCursor: "cursor-old", hasOlderMessages: true, messages: [msg("m1", "一", 1), msg("m2", "二", 2), msg("m3", "三", 3)] },
        { key: "b", createdAt: base + "2.000Z", agentId: window.__4b.defaultAgentId, title: "新页", sessionId: "S44", olderMessagesCursor: "cursor-new", hasOlderMessages: false, messages: [msg("m2", "二", 2), msg("m4", "四", 4)] },
      ];
      window.__4b.cache.write("ai:" + ${JSON.stringify(novel)} + ":" + window.__4b.defaultAgentId, { tabs, activeKey: "b" });
      return true;
    })()`);
    await evalPage(`window.__4b.hook.remount(); true`);
    await waitPage(`(() => { const state = window.__4b.hook.state(); return !!state && state.novelId === ${JSON.stringify(novel)} && state.tabs.length > 0; })()`, "44 缓存恢复", 5000);
    const state = await evalPage(`window.__4b.hook.state()`);
    assert.equal(state.tabs.length, 1, "重复会话合并为一个标签");
    const tab = state.tabs[0];
    assert.deepEqual(tab.messages.map((message) => message.id), ["m1", "m2", "m3", "m4"], "消息去重、独有消息保留且顺序连续");
    assert.deepEqual(tab.messages.map((message) => message.content), ["一", "二", "三", "四"], "消息内容必须保全");
    assert.equal(tab.hasOlderMessages, true, "历史游标存在时必须保留可继续加载标记");
    assert.equal(tab.olderMessagesCursor, "cursor-old", "必须保留更早页的有效历史游标");
    assert.equal(state.activeSessionId, "S44");
    assertInvariants(state, "44");
    return { ids: tab.messages.map((m) => m.id), cursor: tab.olderMessagesCursor, hasOlder: tab.hasOlderMessages };
  });

  await runScenario("45 缓存超过三个标签且原活动会话位于截断位置之后", async () => {
    const novel = "hook-s45";
    await resetHook("45", novel);
    await evalPage(`(() => {
      const ISO = "2026-01-01T00:00:00.000Z";
      const msg = (id, content) => ({ id, createdAt: ISO, role: "user", content, status: "complete", actions: [], error: "", usage: null, model: "", provider: "" });
      const tab = (key, sessionId) => ({ key, createdAt: ISO, agentId: window.__4b.defaultAgentId, messages: [msg("m-" + key, "内容-" + sessionId)], title: "会话-" + sessionId, sessionId });
      const tabs = [tab("k1", "S1"), tab("k2", "S2"), tab("k3", "S3"), tab("k4", "S4"), tab("k5", "S5")];
      window.__4b.cache.write("ai:" + ${JSON.stringify(novel)} + ":" + window.__4b.defaultAgentId, { tabs, activeKey: "k4" });
      return true;
    })()`);
    await evalPage(`window.__4b.hook.remount(); true`);
    await waitPage(`(() => { const state = window.__4b.hook.state(); return !!state && state.novelId === ${JSON.stringify(novel)} && state.tabs.length > 0; })()`, "45 缓存恢复", 5000);
    const state = await evalPage(`window.__4b.hook.state()`);
    assert.equal(state.tabs.length, 3, "恢复后必须截断为最多 3 个标签");
    assert.equal(state.activeSessionId, "S4", "截断位置之后的原活动会话必须保留并可用");
    assert.equal(state.activeTabKey, state.activeKey, "活动标签与 activeKey 一致");
    const active = state.tabs.find((tab) => tab.key === state.activeKey);
    assert.equal(active.sessionId, "S4");
    assert.equal(active.messages[0].content, "内容-S4", "原活动会话消息必须保留");
    assertInvariants(state, "45");
    return { tabs: state.tabs.map((tab) => tab.sessionId), activeSessionId: state.activeSessionId };
  });

  await runScenario("46 普通聊天自动创建POST挂起期间stop", async () => {
    const novel = "hook-s46";
    await resetHook("46", novel);
    await evalPage(`window.__net.deferCreate(1); true`);
    await evalPage(`(() => { void window.__4b.hook.startStream("停止普通消息"); return true; })()`);
    await waitPage(`window.__net.pendingCreates("hook") === 1 && window.__4b.hook.state().streaming === true`, "普通聊天创建请求挂起", 5000);
    await evalPage(`window.__4b.hook.stop(); true`);
    await flushFrames(3);
    const stopped = await evalPage(`window.__4b.hook.state()`);
    const assistant = stopped.tabs[0].messages.find((message) => message.role === "assistant");
    assert.equal(assistant?.status, "aborted", "POST 尚未返回时 stop 必须立即标记助手消息 aborted");
    assert.equal(stopped.streaming, false, "POST 尚未返回时 stop 必须退出 streaming");
    assert.equal(stopped.streamingTabKey, null);
    assert.ok(stopped.tabs[0].messages.every((message) => message.status !== "streaming"), "停止后不得残留 streaming 消息");
    const idx = await evalPage(`window.__net.createIndex("hook")`);
    await evalPage(`window.__net.respondCreate(${idx}, "auto46"); true`);
    await waitPage(`window.__net.pendingCreates("hook") === 0`, "旧创建 POST 返回", 5000);
    await flushFrames(5);
    const finalState = await evalPage(`window.__4b.hook.state()`);
    const finalAssistant = finalState.tabs[0].messages.find((message) => message.role === "assistant");
    assert.equal(finalAssistant?.status, "aborted", "释放 POST 后助手消息仍为 aborted");
    assert.equal(finalState.streaming, false, "释放 POST 后不得恢复 streaming");
    assert.ok(finalState.tabs[0].messages.every((message) => message.status !== "streaming"), "最终状态不得残留 streaming 消息");
    assert.equal(await evalPage(`window.__net.aiStreams.length`), 0, "创建阶段 stop 后不得发起 AI 请求");
    const user = finalState.tabs[0].messages.find((message) => message.role === "user");
    assert.ok(user?.content.includes("停止普通消息"), "用户消息必须保留");
    assertInvariants(finalState, "46");
    return { assistantStatus: finalAssistant.status, aiStreams: 0 };
  });

  await runScenario("47 创建阶段stop后立即发起新任务，再释放旧POST", async () => {
    const novel = "hook-s47";
    await resetHook("47", novel);
    await evalPage(`window.__net.deferCreate(2); true`);
    await evalPage(`(() => { void window.__4b.hook.startStream("旧任务47"); return true; })()`);
    await waitPage(`window.__net.pendingCreates("hook") === 1 && window.__4b.hook.state().streaming === true`, "旧任务创建请求挂起", 5000);
    await evalPage(`window.__4b.hook.stop(); true`);
    await waitPage(`window.__4b.hook.state().streaming === false`, "旧任务停止状态生效", 5000);
    await flushFrames(2);
    const stopped = await evalPage(`window.__4b.hook.state()`);
    assert.ok(stopped.tabs[0].messages.some((message) => message.role === "assistant" && message.status === "aborted"));
    const tabKey = stopped.tabs[0].key;
    await evalPage(`(() => { void window.__4b.hook.startStream("新任务47"); return true; })()`);
    await waitPage(`window.__net.pendingCreates("hook") === 2 && window.__4b.hook.state().streaming === true`, "新任务创建请求建立", 5000);
    const idxOld = await evalPage(`window.__net.createIndex("hook", 0)`);
    const idxNew = await evalPage(`window.__net.createIndex("hook", 1)`);
    await evalPage(`window.__net.respondCreate(${idxOld}, "old47"); true`);
    await waitPage(`window.__net.pendingCreates("hook") === 1`, "旧创建 POST 返回", 5000);
    await flushFrames(5);
    const mid = await evalPage(`window.__4b.hook.state()`);
    assert.equal(mid.streaming, true, "旧任务返回不得清理新任务 streaming");
    assert.equal(mid.streamingTabKey, tabKey, "旧任务返回不得修改新任务 streamingTabKey");
    assert.equal(mid.tabs[0].messages.filter((message) => message.role === "assistant" && message.status === "streaming").length, 1, "只允许新任务一个 streaming 消息");
    assert.equal(mid.tabs[0].messages.filter((message) => message.role === "assistant" && message.status === "aborted").length, 1, "旧任务助手消息保持 aborted");
    assert.equal(await evalPage(`window.__net.aiStreams.length`), 0, "旧 POST 返回不得发起 AI 请求");
    await evalPage(`window.__net.respondCreate(${idxNew}, "new47"); true`);
    await waitPage(`window.__net.aiStreams.length === 1 && window.__net.aiStreams[0].body && window.__net.aiStreams[0].body.sessionId === "new47"`, "新任务 AI 请求建立", 6000);
    await evalPage(`window.__net.aiStreams[0].push('data: {"type":"delta","text":"新结果"}\\n\\n'); true`);
    await waitPage(`(() => { const state = window.__4b.hook.state(); const assistant = state.tabs[0].messages.find((message) => message.role === 'assistant' && message.status === 'streaming'); return !!assistant && assistant.content === '新结果'; })()`, "新任务流式内容到达", 5000);
    await evalPage(`window.__net.aiStreams[0].push('data: {"type":"done","usage":null}\\n\\n'); window.__net.aiStreams[0].push('data: [DONE]\\n\\n'); window.__net.aiStreams[0].close(); true`);
    await waitPage(`window.__4b.hook.state().streaming === false`, "新任务流式结束", 5000);
    const finalState = await evalPage(`window.__4b.hook.state()`);
    const assistants = finalState.tabs[0].messages.filter((message) => message.role === "assistant");
    assert.equal(assistants.length, 2);
    assert.equal(assistants.filter((message) => message.status === "aborted").length, 1, "旧任务必须保持中止状态");
    assert.equal(assistants.filter((message) => message.status === "complete").length, 1, "新任务必须正常完成");
    assert.equal(assistants.find((message) => message.status === "complete").content, "新结果");
    assert.ok(finalState.tabs[0].messages.every((message) => message.status !== "streaming"), "不得残留 streaming 消息");
    assert.equal(finalState.tabs[0].sessionId, "new47", "标签最终绑定新任务会话");
    assertInvariants(finalState, "47");
    return { assistants: assistants.map((message) => ({ status: message.status, content: message.content })), sessionId: finalState.tabs[0].sessionId };
  });

  await runScenario("48 删除使旧创建请求失效后，新合法会话操作不得被永久阻断", async () => {
    const novel = "hook-s48";
    const sid = "S48";
    await resetHook("48", novel);
    await evalPage(`window.__net.deferCreate(1); true`);
    await evalPage(`(() => { void window.__4b.hook.prepare(); return true; })()`);
    await waitPage(`window.__net.pendingCreates("hook") === 1`, "旧创建请求挂起", 5000);
    await evalPage(`window.__4b.hook.open(${JSON.stringify(sid)}); true`);
    await waitPage(`window.__4b.hook.state().tabs.some((tab) => tab.sessionId === ${JSON.stringify(sid)})`, "同 ID 历史会话打开", 5000);
    await evalPage(`window.__4b.hook.closeSession(${JSON.stringify(sid)}); true`);
    await waitPage(`window.__4b.hook.state().tabs.every((tab) => tab.sessionId !== ${JSON.stringify(sid)})`, "会话已删除", 5000);
    const idxOld = await evalPage(`window.__net.createIndex("hook")`);
    await evalPage(`window.__net.respondCreate(${idxOld}, ${JSON.stringify(sid)}); true`);
    await waitPage(`window.__4b.prepared !== undefined`, "旧创建响应返回", 5000);
    assert.equal(await evalPage(`window.__4b.prepared`), null, "旧创建请求已失效");
    await evalPage(`window.__net.deferCreate(1); true`);
    await evalPage(`(() => { void window.__4b.hook.prepare(); return true; })()`);
    await waitPage(`window.__net.pendingCreates("hook") === 1`, "新的合法创建请求挂起", 5000);
    const idxNew = await evalPage(`window.__net.createIndex("hook")`);
    await evalPage(`window.__net.respondCreate(${idxNew}, ${JSON.stringify(sid)}); true`);
    await waitPage(`window.__4b.prepared !== undefined && window.__4b.prepared !== null`, "新的合法创建请求返回", 5000);
    await flushFrames(4);
    const prepared = await evalPage(`window.__4b.prepared`);
    const state = await evalPage(`window.__4b.hook.state()`);
    assert.equal(prepared, sid, "删除失效标记不得永久阻断后续新请求");
    assert.equal(state.tabs.some((tab) => tab.sessionId === sid), true, "新请求应正常绑定会话");
    assertInvariants(state, "48");
    return { prepared, tabs: state.tabs.map((tab) => tab.sessionId) };
  });

  /* ============ 4b-1-R4 新增 49-54 项 ============ */

  await runScenario("49 创建挂起时替换为新草稿，释放请求后仅发送原始输入且新草稿保留可恢复", async () => {
    const novel = "panel-s49";
    const sid = "S49";
    const title = "会话 " + sid;
    await panelReset("49", novel);
    await panelSetSessions([{ id: sid, title, agentId: "supervisor", mode: "chat", novelId: novel, chapterId: null, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }]);
    await evalPage(`window.__net.deferCreate(1); true`);
    await panelSetDraft("FIRST PROMPT R4");
    await panelClickSend();
    await waitPage(`window.__net.pendingCreates("hook") === 1`, "创建请求挂起", 5000);
    await panelSetDraft("NEW UNSENT DRAFT R4");
    const idx = await evalPage(`window.__net.createIndex("hook")`);
    await evalPage(`window.__net.respondCreate(${idx}, ${JSON.stringify(sid)}); true`);
    await waitPage(`window.__net.pendingCreates("hook") === 0 && window.__net.agentStreams.length === 1`, "Agent 请求建立", 6000);
    const body = await evalPage(`window.__net.agentStreams[0].body`);
    assert.ok(String(body.message || "").includes("FIRST PROMPT R4"), "Agent 请求必须只发送原始输入");
    assert.equal(String(body.message || "").includes("NEW UNSENT DRAFT R4"), false, "Agent 请求不得夹带新草稿");
    await flushFrames(4);
    const during = await panelComposer();
    assert.equal(during.draft, "NEW UNSENT DRAFT R4", "释放创建请求后新草稿必须保留");
    await finishAgentStream(0);
    await flushFrames(3);
    assert.equal((await panelComposer()).draft, "NEW UNSENT DRAFT R4", "发送完成后新草稿仍应保留");
    await panelRemount("49");
    await waitPage(`(() => { const ta = document.querySelector('#panel-host textarea'); return !!ta && ta.value === 'NEW UNSENT DRAFT R4'; })()`, "重新挂载后草稿仍可恢复", 6000);
    return { sent: body.message, draft: await evalPage(`document.querySelector('#panel-host textarea').value`) };
  }, { skipHookInvariant: true });

  await runScenario("50 创建挂起期间追加输入保留，未修改的正常发送仍正确清理", async () => {
    const novelA = "panel-s50a";
    const sidA = "S50";
    const titleA = "会话 " + sidA;
    await panelReset("50a", novelA);
    await panelSetSessions([{ id: sidA, title: titleA, agentId: "supervisor", mode: "chat", novelId: novelA, chapterId: null, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }]);
    await evalPage(`window.__net.deferCreate(1); true`);
    await panelSetDraft("APPEND BASE R4");
    await panelClickSend();
    await waitPage(`window.__net.pendingCreates("hook") === 1`, "创建请求挂起", 5000);
    await panelSetDraft("APPEND BASE R4 + TAIL");
    const idx = await evalPage(`window.__net.createIndex("hook")`);
    await evalPage(`window.__net.respondCreate(${idx}, ${JSON.stringify(sidA)}); true`);
    await waitPage(`window.__net.pendingCreates("hook") === 0 && window.__net.agentStreams.length === 1`, "Agent 请求建立", 6000);
    const bodyA = await evalPage(`window.__net.agentStreams[0].body`);
    assert.ok(String(bodyA.message || "").includes("APPEND BASE R4"));
    assert.equal(String(bodyA.message || "").includes("TAIL"), false, "追加输入不得随旧发送任务发送");
    await flushFrames(4);
    assert.equal((await panelComposer()).draft, "APPEND BASE R4 + TAIL", "等待期间追加内容必须保留");
    await finishAgentStream(0);
    const novelB = "panel-s50b";
    await panelReset("50b", novelB);
    await panelSetDraft("NORMAL CLEAR R4");
    await panelClickSend();
    await waitPage(`window.__net.agentStreams.length === 1`, "正常发送 Agent 请求建立", 6000);
    await flushFrames(4);
    const normal = await panelComposer();
    assert.equal(normal.draft, "", "未修改输入的正常发送必须正确清空草稿");
    await finishAgentStream(0);
    return { preserved: "APPEND BASE R4 + TAIL", normalDraft: normal.draft };
  }, { skipHookInvariant: true });

  await runScenario("51 已有独立草稿时重试历史消息不得清空或发送当前草稿", async () => {
    const novel = "panel-s51";
    const sid = "S51";
    const title = "会话 " + sid;
    await panelReset("51", novel);
    await panelSetSessions([{ id: sid, title, agentId: "supervisor", mode: "chat", novelId: novel, chapterId: null, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }]);
    await evalPage(`window.__net.setMessages(${JSON.stringify(sid)}, {
      items: [
        { id: "hist-user-51", role: "user", content: "历史问题51", status: "complete", createdAt: "2026-01-01T00:00:00.000Z", actions: [], error: "", usage: null, model: "", provider: "" },
        { id: "hist-assistant-51", role: "assistant", content: "历史回答51", status: "complete", createdAt: "2026-01-01T00:00:01.000Z", actions: [], error: "", usage: null, model: "", provider: "" },
      ],
      hasMore: false,
      beforeId: null,
    }); true`);
    await panelOpenDrawer("51");
    await panelClickRow(title);
    await waitPage(`document.querySelectorAll('#panel-host header [role="button"][aria-pressed]').length === 2`, "历史会话打开", 5000);
    await waitPage(`!!document.querySelector('#panel-host button[aria-label="重新生成"]')`, "历史助手消息重试按钮出现", 6000);
    await panelSetDraft("当前独立草稿51");
    await clickElement(`document.querySelector('#panel-host button[aria-label="重新生成"]')`, "重试历史消息");
    await waitPage(`window.__net.agentStreams.length === 1`, "重试 Agent 请求建立", 6000);
    const body = await evalPage(`window.__net.agentStreams[0].body`);
    assert.ok(String(body.message || "").includes("历史问题51"), "重试必须发送历史原始问题");
    assert.equal(String(body.message || "").includes("当前独立草稿51"), false, "重试不得发送当前独立草稿");
    await flushFrames(4);
    assert.equal((await panelComposer()).draft, "当前独立草稿51", "重试不得清空当前独立草稿");
    await finishAgentStream(0);
    await flushFrames(3);
    assert.equal((await panelComposer()).draft, "当前独立草稿51", "重试结束后独立草稿仍保留");
    return { sent: body.message, draft: "当前独立草稿51" };
  }, { skipHookInvariant: true });

  await runScenario("52 第二段流式内容进入累积器未提交时stop必须保留并中止", async () => {
    const novel = "hook-s52";
    await resetHook("52", novel);
    await evalPage(`(() => { void window.__4b.hook.startStream("两段流式内容"); return true; })()`);
    await waitPage(`window.__net.aiStreams.length === 1 && window.__4b.hook.state().streaming === true`, "流式请求建立", 5000);
    await evalPage(`window.__net.aiStreams[0].push('data: {"type":"delta","text":"ONE"}\\n\\n'); true`);
    await waitPage(`(() => { const state = window.__4b.hook.state(); const msg = state.tabs[0].messages.find((m) => m.role === 'assistant'); return !!msg && msg.content === 'ONE'; })()`, "第一段已渲染", 5000);
    await evalPage(`window.__4b.raf.hold(); window.__net.aiStreams[0].push('data: {"type":"delta","text":" TWO"}\\n\\n'); true`);
    await waitPage(`window.__4b.raf.pending() >= 1`, "第二段进入累积器并排队动画帧", 5000);
    const beforeStop = await evalPage(`window.__4b.hook.state()`);
    const beforeMsg = beforeStop.tabs[0].messages.find((m) => m.role === "assistant");
    assert.equal(beforeMsg.content, "ONE", "停止前第二段尚未渲染");
    assert.equal(beforeMsg.status, "streaming");
    await evalPage(`window.__4b.hook.stop(); true`);
    await waitPage(`window.__4b.hook.state().streaming === false`, "停止状态生效", 5000);
    await evalPage(`window.__4b.raf.release(); true`);
    await flushFrames(2);
    const finalState = await evalPage(`window.__4b.hook.state()`);
    const msg = finalState.tabs[0].messages.find((m) => m.role === "assistant");
    assert.equal(msg.content, "ONE TWO", "stop 必须保留累积器中已接收但未渲染的内容");
    assert.equal(msg.status, "aborted", "最终助手消息必须为 aborted");
    assert.ok(finalState.tabs[0].messages.every((m) => m.status !== "streaming"), "不得残留 streaming 消息");
    assert.equal(await evalPage(`window.__net.aiStreams[0].aborted`), true, "stop 必须保持真实 AbortSignal");
    assertInvariants(finalState, "52");
    return { content: msg.content, status: msg.status };
  });

  await runScenario("53 流式推理内容未提交时stop必须保留推理且拒绝迟到数据", async () => {
    const novel = "hook-s53";
    await resetHook("53", novel);
    await evalPage(`window.__net.chatHoldAbort = true; true`);
    await evalPage(`(() => { void window.__4b.hook.startStream("推理流任务"); return true; })()`);
    await waitPage(`window.__net.aiStreams.length === 1 && window.__4b.hook.state().streaming === true`, "推理流请求建立", 5000);
    await evalPage(`window.__4b.raf.hold(); window.__net.aiStreams[0].push('data: {"type":"delta","text":"未提交正文"}\\n\\n'); window.__net.aiStreams[0].push('data: {"type":"reasoning","text":"未提交推理"}\\n\\n'); true`);
    await waitPage(`window.__4b.raf.pending() >= 1`, "正文与推理进入累积器并排队动画帧", 5000);
    const beforeStop = await evalPage(`window.__4b.hook.state()`);
    const beforeMsg = beforeStop.tabs[0].messages.find((m) => m.role === "assistant");
    assert.equal(beforeMsg.content, "", "停止前正文尚未渲染");
    assert.equal(beforeMsg.reasoning, "", "停止前推理尚未渲染");
    await evalPage(`window.__4b.hook.stop(); true`);
    await waitPage(`window.__4b.hook.state().streaming === false`, "停止状态生效", 5000);
    assert.equal(await evalPage(`window.__net.aiStreams[0].aborted`), true, "stop 必须中止 AbortSignal");
    assert.equal(await evalPage(`window.__net.aiStreams[0].abortPending`), true, "中止回调保持延迟以验证迟到数据隔离");
    await evalPage(`window.__4b.raf.release(); true`);
    await evalPage(`window.__net.aiStreams[0].push('data: {"type":"delta","text":"迟到正文"}\\n\\n'); window.__net.aiStreams[0].push('data: {"type":"reasoning","text":"迟到推理"}\\n\\n'); true`);
    const flushedFrames = await evalPage(`window.__4b.raf.pending()`);
    assert.equal(flushedFrames, 0, "停止后迟到数据不得重新调度动画帧");
    await evalPage(`window.__net.releaseChatAbort(0); true`);
    await waitPage(`window.__net.aiStreams[0].abortPending === false`, "旧中止迟到完成", 5000);
    await flushFrames(4);
    const finalState = await evalPage(`window.__4b.hook.state()`);
    const msg = finalState.tabs[0].messages.find((m) => m.role === "assistant");
    assert.equal(msg.content, "未提交正文", "已接收未提交正文必须保留且不得写入迟到正文");
    assert.equal(msg.reasoning, "未提交推理", "已接收未提交推理必须保留且不得写入迟到推理");
    assert.equal(msg.status, "aborted", "最终状态必须为 aborted");
    assert.ok(finalState.tabs[0].messages.every((m) => m.status !== "streaming"), "不得残留 streaming 消息");
    assert.equal(finalState.streaming, false);
    assertInvariants(finalState, "53");
    return { content: msg.content, reasoning: msg.reasoning, status: msg.status };
  });

  await runScenario("54 未提交流式内容停止后立即启动新任务，释放旧中止回调严格隔离", async () => {
    const novel = "hook-s54";
    await resetHook("54", novel);
    await evalPage(`window.__net.chatHoldAbort = true; true`);
    await evalPage(`(() => { void window.__4b.hook.startStream("旧任务54"); return true; })()`);
    await waitPage(`window.__net.aiStreams.length === 1 && window.__4b.hook.state().streaming === true`, "旧任务流建立", 5000);
    await evalPage(`window.__net.aiStreams[0].push('data: {"type":"delta","text":"旧前段"}\\n\\n'); true`);
    await waitPage(`(() => { const state = window.__4b.hook.state(); const msg = state.tabs[0].messages.find((m) => m.role === 'assistant'); return !!msg && msg.content === '旧前段'; })()`, "旧任务前段已渲染", 5000);
    await evalPage(`window.__4b.raf.hold(); window.__net.aiStreams[0].push('data: {"type":"delta","text":"旧后段"}\\n\\n'); true`);
    await waitPage(`window.__4b.raf.pending() >= 1`, "旧任务后段进入累积器", 5000);
    const beforeStop = await evalPage(`window.__4b.hook.state()`);
    assert.equal(beforeStop.tabs[0].messages.find((m) => m.role === "assistant").content, "旧前段");
    await evalPage(`window.__4b.hook.stop(); true`);
    await waitPage(`window.__4b.hook.state().streaming === false`, "旧任务停止生效", 5000);
    await evalPage(`window.__4b.raf.release(); true`);
    const stopped = await evalPage(`window.__4b.hook.state()`);
    const stoppedMsg = stopped.tabs[0].messages.find((m) => m.role === "assistant");
    assert.equal(stoppedMsg.content, "旧前段旧后段", "旧任务未提交内容必须完整保留");
    assert.equal(stoppedMsg.status, "aborted");
    const tabKey = stopped.tabs[0].key;
    assert.equal(await evalPage(`window.__net.aiStreams[0].aborted === true && window.__net.aiStreams[0].abortPending === true`), true, "旧任务中止保持延迟");
    await evalPage(`(() => { void window.__4b.hook.startStream("新任务54"); return true; })()`);
    await waitPage(`window.__net.aiStreams.length === 2 && window.__4b.hook.state().streaming === true && window.__4b.hook.state().streamingTabKey === ${JSON.stringify(tabKey)}`, "新任务流建立", 6000);
    await evalPage(`window.__net.aiStreams[1].push('data: {"type":"delta","text":"新正文"}\\n\\n'); true`);
    await waitPage(`(() => { const state = window.__4b.hook.state(); const streaming = state.tabs[0].messages.find((m) => m.role === 'assistant' && m.status === 'streaming'); return !!streaming && streaming.content === '新正文'; })()`, "新任务流式内容到达", 5000);
    const newSessionId = await evalPage(`window.__net.aiStreams[1].body && window.__net.aiStreams[1].body.sessionId`);
    assert.equal(typeof newSessionId, "string", "新任务必须使用已绑定会话发送");
    await evalPage(`window.__net.releaseChatAbort(0); true`);
    await waitPage(`window.__net.aiStreams[0].abortPending === false`, "旧任务迟到中止完成", 5000);
    await flushFrames(5);
    const mid = await evalPage(`window.__4b.hook.state()`);
    const assistantsMid = mid.tabs[0].messages.filter((m) => m.role === "assistant");
    assert.equal(assistantsMid.filter((m) => m.status === "streaming").length, 1, "旧任务清理后只能保留新任务一个 streaming");
    assert.equal(assistantsMid.filter((m) => m.status === "aborted").length, 1, "旧任务必须保持 aborted");
    const oldMsg = assistantsMid.find((m) => m.status === "aborted");
    const newMsg = assistantsMid.find((m) => m.status === "streaming");
    assert.equal(oldMsg.content, "旧前段旧后段", "旧任务迟到清理不得改写旧内容");
    assert.equal(newMsg.content, "新正文", "旧任务迟到清理不得影响新任务内容");
    assert.equal(mid.streaming, true);
    assert.equal(mid.streamingTabKey, tabKey);
    await evalPage(`window.__net.aiStreams[1].push('data: {"type":"delta","text":"续"}\\n\\n'); true`);
    await waitPage(`(() => { const state = window.__4b.hook.state(); const streaming = state.tabs[0].messages.find((m) => m.role === 'assistant' && m.status === 'streaming'); return !!streaming && streaming.content === '新正文续'; })()`, "新任务继续正常渲染", 5000);
    await evalPage(`window.__net.aiStreams[1].push('data: {"type":"done","usage":null}\\n\\n'); window.__net.aiStreams[1].push('data: [DONE]\\n\\n'); window.__net.aiStreams[1].close(); true`);
    await waitPage(`window.__4b.hook.state().streaming === false`, "新任务流式结束", 5000);
    const finalState = await evalPage(`window.__4b.hook.state()`);
    const assistants = finalState.tabs[0].messages.filter((m) => m.role === "assistant");
    assert.equal(assistants.length, 2);
    assert.equal(assistants.filter((m) => m.status === "complete").length, 1);
    assert.equal(assistants.find((m) => m.status === "complete").content, "新正文续");
    assert.equal(assistants.find((m) => m.status === "aborted").content, "旧前段旧后段");
    assert.ok(finalState.tabs[0].messages.every((m) => m.status !== "streaming"));
    assert.equal(finalState.tabs[0].sessionId, newSessionId);
    assertInvariants(finalState, "54");
    return { oldContent: "旧前段旧后段", newContent: "新正文续", sessionId: newSessionId };
  });

  assert.deepEqual(pageErrors, [], "页面不得出现未捕获异常：" + pageErrors.join(" | "));
  console.log("[remediation-4b1-ui] scenarios passed=" + passes.length + " failed=" + failures.length);
  if (failures.length > 0) {
    for (const failure of failures) console.error("[remediation-4b1-ui] FAILED SCENARIO " + failure.name + "\n" + failure.message);
    process.exitCode = 1;
  }
} catch (error) {
  console.error("[remediation-4b1-ui] FAILED:", error);
  if (pageErrors.length > 0) console.error("[remediation-4b1-ui] pageErrors:", pageErrors);
  if (consoleErrors.length > 0) console.error("[remediation-4b1-ui] consoleErrors:", consoleErrors.slice(-8));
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
  if (browserReport) console.log("[remediation-4b1-ui] browser shutdown: graceful=" + browserReport.graceful + " exited=" + browserReport.exited);
  if (browserReport && browserReport.exited !== true) cleanupErrors.push("浏览器子进程未在超时内退出");
  try {
    if (closeServer) await withTimeout(closeServer(), 5000, "关闭静态服务");
  } catch (error) {
    cleanupErrors.push("静态服务关闭失败：" + (error instanceof Error ? error.message : String(error)));
  }
  try {
    const report = await removeTempDir(tmpDir);
    console.log("[remediation-4b1-ui] temp dir removed: attempts=" + report.attempts + " retries=" + report.retries);
  } catch (error) {
    cleanupErrors.push("临时目录清理失败：" + (error instanceof Error ? error.message : String(error)));
  }
  for (const message of cleanupErrors) console.error("[remediation-4b1-ui] CLEANUP ERROR:", message);
  if (cleanupErrors.length > 0 && !process.exitCode) process.exitCode = 1;
}
