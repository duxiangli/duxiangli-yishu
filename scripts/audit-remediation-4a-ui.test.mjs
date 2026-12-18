/**
 * 阶段 4a-R1 真实浏览器回归测试（无头 Chromium + CDP，零外网）：
 *  - P1-01 会话历史抽屉在 busySessionId 非空时仍可 Esc / 遮罩 / X 关闭，不中止生成、busy 会话仍禁删；
 *  - P1-02 公共 Button / IconButton 透传显式 type，真实表单 submit / reset / 默认 button 行为正确；
 *  - P1-03 ConfirmDialog loading 期间所有关闭路径与重复确认均被拦截，loading=false 后恢复，多浮层仅顶层响应 Esc；
 *  - P2-01 AiPanelHeader 会话关闭按钮鼠标 / Enter / Space 只触发关闭，不误触标签选择，键盘聚焦可见；
 *  - 标签自身 Enter / Space 仍可切换。
 *
 * 通过 esbuild 打包最小 React 夹具页并用现有 Chromium 启动与 CDP 求值模式验证。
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
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-remediation-4a-ui-"));

/* ---------------- 浏览器查找 / 启动 / CDP（复用现有 E2E 模式） ---------------- */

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
    "/usr/local/bin/chrome",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
  ].filter(Boolean);
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? "";
}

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

/** 仅终止本次测试自己 spawn 的浏览器子进程（绝不按进程名批量结束用户浏览器）。 */
async function terminateOwnedChild(child) {
  if (child.exitCode !== null || child.signalCode !== null) return true;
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

async function shutdownBrowser(browserHandle, cdpConn, helpers = { waitForChildExit, terminateOwnedChild }) {
  if (!browserHandle) return { graceful: false, exited: true };
  let graceful = false;
  if (cdpConn) {
    try {
      await cdpConn.send("Browser.close", {}, 3000);
      graceful = true;
    } catch (error) {
      console.error("[remediation-4a-ui] Browser.close 未完成（继续等待子进程退出）：" + (error instanceof Error ? error.message : String(error)));
    }
    try {
      await cdpConn.close();
    } catch (error) {
      console.error("[remediation-4a-ui] 关闭 CDP 连接失败：" + (error instanceof Error ? error.message : String(error)));
    }
  }
  let exited = false;
  if (graceful) exited = await helpers.waitForChildExit(browserHandle.child, 6000);
  if (!exited) exited = await helpers.terminateOwnedChild(browserHandle.child);
  return { graceful, exited: Boolean(exited) };
}

/** 受控替身验证：不涉及任何真实进程，仅验证关闭分支的等待与布尔契约。 */
async function runShutdownSelfTests() {
  let fallbackFinished = false;
  const stubConn = { send: async () => ({}), close: async () => {} };
  const fakeHandle = { child: { exitCode: null, signalCode: null } };
  const recovered = await shutdownBrowser(fakeHandle, stubConn, {
    waitForChildExit: async () => false,
    terminateOwnedChild: async () => {
      await delay(10);
      fallbackFinished = true;
      return true;
    },
  });
  assert.equal(recovered.graceful, true);
  assert.equal(recovered.exited, true, "优雅关闭等待超时后兜底退出成功必须返回布尔 true");
  assert.equal(typeof recovered.exited, "boolean");
  assert.equal(fallbackFinished, true, "必须等待兜底 terminateOwnedChild 完成");

  let failedFinished = false;
  const failed = await shutdownBrowser(fakeHandle, stubConn, {
    waitForChildExit: async () => false,
    terminateOwnedChild: async () => {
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
    terminateOwnedChild: async () => {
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

const TEMP_PREFIX = "yanfield-remediation-4a-ui-";

async function removeTempDir(dir) {
  const resolved = path.resolve(dir);
  const tmpRoot = path.resolve(os.tmpdir());
  if (!resolved.startsWith(tmpRoot + path.sep) || !path.basename(resolved).startsWith(TEMP_PREFIX)) {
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

async function pollUntil(read, accept, ms, label) {
  const deadline = Date.now() + ms;
  let last;
  while (Date.now() < deadline) {
    last = await read();
    if (accept(last)) return last;
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
  throw new Error(label + " 超时（" + ms + "ms），最后状态：" + JSON.stringify(last));
}

/* ---------------- 夹具打包与静态服务 ---------------- */

const harnessSource = `
import * as React from "react";
import { createRoot } from "react-dom/client";
import { Button, IconButton, ConfirmDialog, Dialog, ToastProvider } from "@/components/ui/kit";
import { AiPanelOverlays } from "@/components/ai/AiPanelOverlays";
import { AiPanelHeader } from "@/components/ai/AiPanelHeader";
import { ChatHistorySheet } from "@/components/ai/ChatHistorySheet";
import { useAiChat } from "@/components/ai/use-ai-chat";
import { AGENTS, DEFAULT_CONTEXT_CONFIG } from "@/lib/types";

const api = (window.__4a = window.__4a || {});
const ISO = "2026-01-01T00:00:00.000Z";

function ButtonHarness() {
  const [counts, setCounts] = React.useState({ submit: 0, reset: 0 });
  const ref = React.useRef(counts);
  ref.current = counts;
  React.useEffect(() => {
    api.button = { counts: () => ({ ...ref.current }) };
  }, []);
  return (
    <form
      id="btn-form"
      onSubmit={(event) => {
        event.preventDefault();
        setCounts((prev) => ({ ...prev, submit: prev.submit + 1 }));
      }}
      onReset={() => setCounts((prev) => ({ ...prev, reset: prev.reset + 1 }))}
    >
      <input id="btn-input" defaultValue="初始值" />
      <Button id="b-submit" type="submit" variant="primary" icon={<span data-icon="star">★</span>}>提交</Button>
      <Button id="b-reset" type="reset">重置</Button>
      <Button id="b-default">默认</Button>
      <Button id="b-loading" type="submit" loading>加载中</Button>
      <Button id="b-disabled" type="submit" disabled>禁用</Button>
      <IconButton id="ib-submit" type="submit" label="图标提交">★</IconButton>
      <Button id="b-style" size="sm" variant="danger" fullWidth className="custom-btn" aria-label="带标签">样式按钮</Button>
    </form>
  );
}

function ConfirmHarness() {
  const [ui, setUi] = React.useState({ open: false, loading: false, layers: 0 });
  const counts = React.useRef({ close: 0, confirm: 0, bottom: 0, top: 0 }).current;
  React.useEffect(() => {
    api.confirm = {
      set(next) {
        setUi((prev) => ({ ...prev, ...next }));
      },
      counts,
      reset() {
        counts.close = 0;
        counts.confirm = 0;
        counts.bottom = 0;
        counts.top = 0;
      },
    };
  }, [counts]);
  return (
    <ToastProvider>
      <ConfirmDialog
        open={ui.open}
        loading={ui.loading}
        title="确认删除"
        description="删除后不可恢复"
        onClose={() => {
          counts.close += 1;
        }}
        onConfirm={() => {
          counts.confirm += 1;
          setUi((prev) => ({ ...prev, loading: true }));
        }}
      />
      {ui.layers >= 2 ? (
        <>
          <Dialog open onClose={() => { counts.bottom += 1; }} title="底层弹窗">底层</Dialog>
          <Dialog open onClose={() => { counts.top += 1; }} title="顶层弹窗">顶层</Dialog>
        </>
      ) : null}
    </ToastProvider>
  );
}

function HistoryHarness() {
  const [open, setOpen] = React.useState(false);
  const counts = React.useRef({ close: 0, open: 0, create: 0, abort: 0 }).current;
  const opened = React.useRef(null);
  const created = React.useRef(null);
  const abortRef = React.useRef({ abort: () => { counts.abort += 1; } });
  React.useEffect(() => {
    api.history = {
      open() {
        setOpen(true);
      },
      close() {
        setOpen(false);
      },
      counts,
      opened: () => opened.current,
      created: () => created.current,
      reset() {
        counts.close = 0;
        counts.open = 0;
        counts.create = 0;
        counts.abort = 0;
        opened.current = null;
        created.current = null;
      },
    };
  }, [counts]);
  const agentId = AGENTS[0].id;
  return (
    <ToastProvider>
      <AiPanelOverlays
        novelId="n1"
        chapterId="c1"
        bridge={null}
        agents={AGENTS}
        activeAgentId={agentId}
        activeSessionId="s1"
        busySessionId="s1"
        maxTabsReached={false}
        onSelectAgent={() => {}}
        agentSheetOpen={false}
        onCloseAgentSheet={() => {}}
        onOpenAgentSettings={() => {}}
        historyOpen={open}
        onCloseHistory={() => {
          counts.close += 1;
          setOpen(false);
        }}
        onOpenSession={(session) => {
          counts.open += 1;
          opened.current = session;
          setOpen(false);
        }}
        onCreateSession={(session) => {
          counts.create += 1;
          created.current = session;
          setOpen(false);
        }}
        onDeletedSession={() => {}}
        contextOpen={false}
        onCloseContext={() => {}}
        previewData={null}
        previewLoading={false}
        previewError={null}
        onRefreshPreview={() => {}}
        contextConfig={DEFAULT_CONTEXT_CONFIG}
        onContextConfigChange={() => {}}
        budget={0}
        onBudgetChange={() => {}}
        pendingAction={null}
        onClosePendingAction={() => {}}
        onApplyPendingAction={() => {}}
        diffState={null}
        onCloseDiff={() => {}}
        onApplyDiff={() => {}}
        compareOpen={false}
        onCloseCompare={() => {}}
        mentions={[]}
        draft=""
        onCompareStreamingChange={() => {}}
        compareAbortRef={abortRef}
      />
    </ToastProvider>
  );
}

function HeaderHarness() {
  const counts = React.useRef({ select: 0, close: 0, selected: "", closed: "" }).current;
  React.useEffect(() => {
    api.header = {
      counts,
      reset() {
        counts.select = 0;
        counts.close = 0;
        counts.selected = "";
        counts.closed = "";
      },
    };
  }, [counts]);
  const tabs = React.useMemo(
    () => [
      { key: "t1", agentId: "supervisor", title: "", messages: [], sessionId: null, createdAt: ISO },
      { key: "t2", agentId: "supervisor", title: "第二会话", messages: [], sessionId: "s2", createdAt: ISO },
    ],
    [],
  );
  return (
    <ToastProvider>
      <AiPanelHeader
        chapterTitle="第一章 听雨"
        noProvider={false}
        onCompare={() => {}}
        onHistory={() => {}}
        onClose={() => {}}
        tabs={tabs}
        activeKey="t1"
        settings={null}
        onSelectTab={(key) => {
          counts.select += 1;
          counts.selected = key;
        }}
        onCloseTab={(key) => {
          counts.close += 1;
          counts.closed = key;
        }}
        onNewTab={() => {}}
      />
    </ToastProvider>
  );
}

function StreamingHarness() {
  const chat = useAiChat({ defaultAgentId: AGENTS[0].id, chapterId: null, novelId: "n1" });
  const [historyOpen, setHistoryOpen] = React.useState(false);
  const chatRef = React.useRef(chat);
  chatRef.current = chat;
  const counters = React.useRef({ historyClose: 0 }).current;
  React.useEffect(() => {
    api.streamChat = {
      send(text) {
        return chatRef.current.send({ text, mode: "chat", mentions: [], context: {} });
      },
      stop() {
        chatRef.current.stop();
      },
      openHistory() {
        setHistoryOpen(true);
      },
      closeHistory() {
        setHistoryOpen(false);
      },
      snapshot() {
        const active = chatRef.current.activeTab;
        return {
          streaming: chatRef.current.streaming,
          streamingTabKey: chatRef.current.streamingTabKey,
          historyCloseCount: counters.historyClose,
          messages: active ? active.messages.map((m) => ({ id: m.id, role: m.role, content: m.content, status: m.status, error: m.error })) : [],
        };
      },
      records() {
        return streamState.records.map((record) => ({
          aborted: record.aborted,
          cancelled: record.cancelled,
          chunkCount: record.chunks.length,
          pushError: record.pushError || null,
          closeError: record.closeError || null,
          abortError: record.abortError || null,
        }));
      },
      push(index, chunk) {
        streamState.records[index].push(chunk);
      },
      end(index) {
        streamState.records[index].end();
      },
    };
  }, [counters]);
  return (
    <ToastProvider>
      <ChatHistorySheet
        open={historyOpen}
        onClose={() => {
          counters.historyClose += 1;
          setHistoryOpen(false);
        }}
        novelId="n1"
        activeSessionId="s1"
        busySessionId="s1"
        defaultAgentId={AGENTS[0].id}
        maxTabsReached={false}
        onOpenSession={() => {}}
        onCreateSession={() => {}}
        onDeleted={() => {}}
      />
    </ToastProvider>
  );
}

const sessionRows = [
  { id: "s1", title: "正在生成的会话", agentId: "supervisor", mode: "chat", novelId: "n1", chapterId: null, createdAt: ISO, updatedAt: ISO },
  { id: "s2", title: "旧会话", agentId: "supervisor", mode: "chat", novelId: "n1", chapterId: null, createdAt: ISO, updatedAt: ISO },
];
let sessionSeq = 3;
const apiLog = (window.__apiLog = []);
const streamState = (window.__streamState = { records: [] });

const originalFetch = window.fetch.bind(window);
window.fetch = async (input, init = {}) => {
  const rawUrl = typeof input === "string" ? input : input && input.url ? input.url : "";
  const url = new URL(rawUrl, window.location.href);
  const method = String(init.method || (input && input.method) || "GET").toUpperCase();
  const headers = { "content-type": "application/json" };
  if (url.pathname.includes("historyRows")) {
    apiLog.push({ method, url: rawUrl, status: 404, bad: true, body: "" });
    return new Response(JSON.stringify({ error: "不存在的接口" }), { status: 404, headers });
  }
  if (url.pathname.endsWith("/api/chat/sessions") && method === "GET") {
    const valid = url.searchParams.get("novelId") === "n1" && !url.searchParams.has("bookId");
    apiLog.push({ method, url: rawUrl, status: valid ? 200 : 400, bad: !valid, body: "" });
    if (!valid) return new Response(JSON.stringify({ error: "缺少 novelId 或使用了错误参数" }), { status: 400, headers });
    return new Response(JSON.stringify({ items: sessionRows.map((row) => ({ ...row })) }), { status: 200, headers });
  }
  if (url.pathname.endsWith("/api/chat/sessions") && method === "POST") {
    let body = {};
    try {
      body = JSON.parse(String(init.body || "{}"));
    } catch {
      body = {};
    }
    const valid = body.novelId === "n1" && body.bookId === undefined;
    apiLog.push({ method, url: rawUrl, status: valid ? 201 : 400, bad: !valid, body: String(init.body || "") });
    if (!valid) return new Response(JSON.stringify({ error: "缺少 novelId 或使用了错误字段" }), { status: 400, headers });
    const created = { id: "s" + sessionSeq++, title: "新建的会话", agentId: body.agentId || "supervisor", mode: "chat", novelId: "n1", chapterId: null, createdAt: ISO, updatedAt: ISO };
    sessionRows.push(created);
    return new Response(JSON.stringify(created), { status: 201, headers });
  }
  const sessionPrefix = "/api/chat/sessions/";
  const sessionPathIndex = url.pathname.indexOf(sessionPrefix);
  const sessionRest = sessionPathIndex >= 0 ? url.pathname.slice(sessionPathIndex + sessionPrefix.length) : "";
  if (sessionRest && !sessionRest.includes("/") && method === "DELETE") {
    const delTargetId = decodeURIComponent(sessionRest);
    const valid = url.searchParams.get("novelId") === "n1" && !url.searchParams.has("bookId");
    apiLog.push({ method, url: rawUrl, status: valid ? 200 : 400, bad: !valid, body: "" });
    if (!valid) return new Response(JSON.stringify({ error: "缺少 novelId 或使用了错误参数" }), { status: 400, headers });
    const index = sessionRows.findIndex((row) => row.id === delTargetId);
    if (index < 0) return new Response(JSON.stringify({ error: "会话不存在" }), { status: 404, headers });
    sessionRows.splice(index, 1);
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers });
  }
  if (url.pathname.endsWith("/api/ai/chat") && method === "POST") {
    const signal = init.signal;
    let controller;
    const encoder = new TextEncoder();
    const record = { signal, aborted: Boolean(signal?.aborted), cancelled: false, chunks: [], pushError: null, closeError: null, abortError: null };
    const body = new ReadableStream({
      start(next) {
        controller = next;
      },
      cancel() {
        record.cancelled = true;
      },
    });
    record.push = (chunk) => {
      record.chunks.push(chunk);
      try {
        controller.enqueue(encoder.encode(chunk));
      } catch (error) {
        record.pushError = error instanceof Error ? error.message : String(error);
      }
    };
    record.end = () => {
      try {
        controller.close();
      } catch (error) {
        record.closeError = error instanceof Error ? error.message : String(error);
      }
    };
    if (signal) {
      signal.addEventListener("abort", () => {
        record.aborted = true;
        try {
          controller.error(new DOMException("The operation was aborted.", "AbortError"));
        } catch (error) {
          record.abortError = error instanceof Error ? error.message : String(error);
        }
      }, { once: true });
    }
    streamState.records.push(record);
    return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
  }
  return originalFetch(input, init);
};

const rootEl = document.getElementById("root");
if (!rootEl) throw new Error("missing root");
createRoot(rootEl).render(
  <>
    <div id="btn-host"><ButtonHarness /></div>
    <div id="confirm-host"><ConfirmHarness /></div>
    <div id="history-host"><HistoryHarness /></div>
    <div id="header-host"><HeaderHarness /></div>
    <div id="stream-host"><StreamingHarness /></div>
  </>,
);
`;

let browser;
let cdp;
let server;
let closeServer;
const pageErrors = [];

try {
  await runShutdownSelfTests();
  console.log("[remediation-4a-ui] shutdown self-tests passed (controlled doubles: graceful-timeout fallback success/failure, no real process)");
  await runLaunchSelfTests();
  console.log("[remediation-4a-ui] launch self-tests passed (controlled doubles A-E: cleanup true allows retry, false/throw blocks retry, first success no cleanup, both fail recorded)");

  /* 打包 */
  const build = await esbuild.build({
    stdin: { contents: harnessSource, resolveDir: root, loader: "tsx", sourcefile: "remediation-4a-ui-harness.tsx" },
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
  const html = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>4a-R1 harness</title><link rel="stylesheet" href="/styles.css"><style>html,body,#root{min-height:100%;margin:0;padding:0}body{padding:8px}</style></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>`;
  server = http.createServer((req, res) => {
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
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  closeServer = () => new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections?.();
  });

  const executable = findChromium();
  assert.ok(executable, "未找到本机 Edge/Chrome，无法执行真实 DOM 回归测试");
  browser = await launchChromium(executable, path.join(tmpDir, "chrome-profile"));
  cdp = await connectCdp(browser.pageWsUrl);
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  cdp.on("Runtime.exceptionThrown", (params) => {
    pageErrors.push(params.exceptionDetails?.exception?.description ?? params.exceptionDetails?.text ?? "unknown");
  });
  const versionInfo = await cdp.send("Browser.getVersion");
  await cdp.send("Page.navigate", { url: `http://127.0.0.1:${port}/` });

  const evaluate = async (expression) => {
    const res = await cdp.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (res.exceptionDetails) {
      throw new Error("页面求值异常：" + (res.exceptionDetails.exception?.description ?? res.exceptionDetails.text));
    }
    return res.result.value;
  };
  const waitFor = (expression, label, ms = 8000) => pollUntil(() => evaluate(expression), Boolean, ms, label);

  await waitFor("!!(window.__4a && window.__4a.button && window.__4a.confirm && window.__4a.history && window.__4a.header && window.__4a.streamChat && window.__streamState)", "夹具挂载");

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
  const pressKey = async (key, code, vk, text) => {
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, ...(text ? { text } : {}) });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
  };
  const pressTab = async () => {
    await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 });
  };
  const pressEscape = () => pressKey("Escape", "Escape", 27);

  console.log("[remediation-4a-ui] browser executable=" + executable);
  console.log("[remediation-4a-ui] browser product=" + versionInfo.product + " revision=" + versionInfo.revision + " userAgent=" + versionInfo.userAgent);

  const passes = [];
  const pass = (name, detail) => {
    passes.push(name);
    console.log("  ✓ " + name + (detail ? " · " + JSON.stringify(detail) : ""));
  };

  /* ================= P1-02 Button / IconButton ================= */
  {
    const attrs = await evaluate(`(() => {
      const get = (id) => document.getElementById(id);
      const style = get("b-style");
      return {
        submit: get("b-submit").getAttribute("type"),
        reset: get("b-reset").getAttribute("type"),
        def: get("b-default").getAttribute("type"),
        loading: get("b-loading").getAttribute("type"),
        loadingDisabled: get("b-loading").disabled,
        disabledType: get("b-disabled").getAttribute("type"),
        disabled: get("b-disabled").disabled,
        iconSubmit: get("ib-submit").getAttribute("type"),
        iconLabel: get("ib-submit").getAttribute("aria-label"),
        iconTitle: get("ib-submit").getAttribute("title"),
        styleTag: style.tagName,
        styleClass: style.className,
        styleAria: style.getAttribute("aria-label"),
        submitText: get("b-submit").textContent,
        hasIcon: !!document.querySelector("#b-submit [data-icon=star]"),
      };
    })()`);
    assert.equal(attrs.submit, "submit");
    assert.equal(attrs.reset, "reset");
    assert.equal(attrs.def, "button");
    assert.equal(attrs.loading, "submit");
    assert.equal(attrs.loadingDisabled, true);
    assert.equal(attrs.disabled, true);
    assert.equal(attrs.iconSubmit, "submit");
    assert.equal(attrs.iconLabel, "图标提交");
    assert.equal(attrs.iconTitle, "图标提交");
    assert.match(attrs.styleClass, /custom-btn/);
    assert.match(attrs.styleClass, /w-full/);
    assert.match(attrs.styleClass, /bg-danger\/10/);
    assert.equal(attrs.styleAria, "带标签");
    assert.match(attrs.submitText, /提交/);
    assert.equal(attrs.hasIcon, true);
    pass("P1-02 DOM type/属性透传", attrs);

    // 真实鼠标点击 submit：仅触发一次 onSubmit
    await clickExpr(`document.getElementById("b-submit")`);
    await pollUntil(() => evaluate(`window.__4a.button.counts()`), (c) => c.submit === 1, 4000, "submit 点击计数");
    const afterSubmit = await evaluate(`window.__4a.button.counts()`);
    assert.deepEqual(afterSubmit, { submit: 1, reset: 0 });

    // 修改输入后点击 reset：恢复默认值并触发 onReset
    await evaluate(`(() => { document.getElementById("btn-input").value = "已改动"; })()`);
    await clickExpr(`document.getElementById("b-reset")`);
    await pollUntil(() => evaluate(`window.__4a.button.counts()`), (c) => c.reset === 1, 4000, "reset 点击计数");
    const resetValue = await evaluate(`document.getElementById("btn-input").value`);
    assert.equal(resetValue, "初始值");
    assert.deepEqual(await evaluate(`window.__4a.button.counts()`), { submit: 1, reset: 1 });

    // 默认 button 不误提交
    await clickExpr(`document.getElementById("b-default")`);
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.deepEqual(await evaluate(`window.__4a.button.counts()`), { submit: 1, reset: 1 });

    // loading / disabled 不允许触发提交
    await evaluate(`document.getElementById("b-loading").click(); document.getElementById("b-disabled").click();`);
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.deepEqual(await evaluate(`window.__4a.button.counts()`), { submit: 1, reset: 1 });

    // IconButton 显式 submit 也触发提交
    await clickExpr(`document.getElementById("ib-submit")`);
    await pollUntil(() => evaluate(`window.__4a.button.counts()`), (c) => c.submit === 2, 4000, "IconButton submit 计数");
    pass("P1-02 真实表单 submit/reset/default/loading/disabled 行为");
  }

  /* ================= P1-03 ConfirmDialog loading 守卫 ================= */
  {
    const dialogTitleExpr = `(() => { const ds = [...document.querySelectorAll('[data-yf-overlay] [role="dialog"]')]; const d = ds.find((x) => (x.textContent || "").includes("确认删除")); return !!d; })()`;
    const confirmState = () => evaluate(`window.__4a.confirm.counts`);
    const resetConfirm = () => evaluate(`window.__4a.confirm.reset()`);
    const setConfirm = (next) => evaluate(`window.__4a.confirm.set(${JSON.stringify(next)})`);
    const dialogButtonClickExpr = (text) => `(() => { const d = [...document.querySelectorAll('[data-yf-overlay] [role="dialog"]')].find((x) => (x.textContent || "").includes("确认删除")); if (!d) return null; return [...d.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === ${JSON.stringify(text)}) || null; })()`;
    const dialogCloseBtnExpr = `(() => { const d = [...document.querySelectorAll('[data-yf-overlay] [role="dialog"]')].find((x) => (x.textContent || "").includes("确认删除")); return d ? d.querySelector('button[aria-label="关闭"]') : null; })()`;

    // loading=true：Esc / 遮罩 / X / 取消 / 确认 全部无效
    await setConfirm({ open: true, loading: true, layers: 0 });
    await pollUntil(() => evaluate(dialogTitleExpr), Boolean, 5000, "确认弹窗出现(loading)");
    await new Promise((resolve) => setTimeout(resolve, 120));
    const disabledState = await evaluate(`(() => { const d = [...document.querySelectorAll('[data-yf-overlay] [role="dialog"]')].find((x) => (x.textContent || "").includes("确认删除")); const btns = [...d.querySelectorAll("button")]; return { cancelDisabled: btns.find((b) => (b.textContent || "").trim() === "取消")?.disabled, confirmDisabled: btns.find((b) => (b.textContent || "").trim() === "确认")?.disabled }; })()`);
    assert.equal(disabledState.cancelDisabled, true);
    assert.equal(disabledState.confirmDisabled, true);

    // loading=true：真实点击确认按钮也不得提交（禁用 + 守卫双重拦截）
    await resetConfirm();
    await clickExpr(dialogButtonClickExpr("确认"));
    await evaluate(`(() => { const d = [...document.querySelectorAll('[data-yf-overlay] [role="dialog"]')].find((x) => (x.textContent || "").includes("确认删除")); const confirmBtn = [...d.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "确认"); confirmBtn.click(); return confirmBtn.disabled; })()`);
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal((await confirmState()).confirm, 0, "loading=true 点击确认不得提交");
    assert.equal((await confirmState()).close, 0, "loading=true 点击确认不得关闭");

    await resetConfirm();
    await pressEscape();
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal((await confirmState()).close, 0, "loading=true Esc 不得关闭");

    const overlayRect = await rectOf(`document.querySelector('[data-yf-overlay]')`);
    assert.ok(overlayRect);
    await mouseClick(10, 10);
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal((await confirmState()).close, 0, "loading=true 点击遮罩不得关闭");

    await clickExpr(dialogCloseBtnExpr);
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal((await confirmState()).close, 0, "loading=true 点击 X 不得关闭");

    await evaluate(`(() => { const d = [...document.querySelectorAll('[data-yf-overlay] [role="dialog"]')].find((x) => (x.textContent || "").includes("确认删除")); const cancel = [...d.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "取消"); cancel.click(); return cancel.disabled; })()`);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal((await confirmState()).close, 0, "loading=true 取消不得关闭");
    assert.equal((await confirmState()).confirm, 0, "loading=true 点击确认不得提交");

    // loading=false：正常关闭恢复
    await resetConfirm();
    await setConfirm({ loading: false });
    await new Promise((resolve) => setTimeout(resolve, 150));

    await pressEscape();
    await pollUntil(confirmState, (c) => c.close === 1, 4000, "loading=false Esc 关闭");
    await resetConfirm();
    await mouseClick(10, 10);
    await pollUntil(confirmState, (c) => c.close === 1, 4000, "loading=false 遮罩关闭");

    await resetConfirm();
    await clickExpr(dialogCloseBtnExpr);
    await pollUntil(confirmState, (c) => c.close === 1, 4000, "loading=false X 关闭");

    await resetConfirm();
    await clickExpr(dialogButtonClickExpr("取消"));
    await pollUntil(confirmState, (c) => c.close === 1, 4000, "loading=false 取消关闭");

    await resetConfirm();
    await clickExpr(dialogButtonClickExpr("确认"));
    await pollUntil(confirmState, (c) => c.confirm === 1, 4000, "loading=false 确认提交");
    assert.equal((await confirmState()).close, 0);
    assert.equal((await confirmState()).confirm, 1);

    // loading=false：首次确认后进入 loading，快速连续点击同一确认位置三次仅提交一次
    await resetConfirm();
    await setConfirm({ open: true, loading: false });
    await pollUntil(() => evaluate(dialogTitleExpr), Boolean, 5000, "确认弹窗出现(重复确认)");
    await new Promise((resolve) => setTimeout(resolve, 120));
    const confirmRect = await rectOf(dialogButtonClickExpr("确认"));
    assert.ok(confirmRect && confirmRect.w > 0 && confirmRect.h > 0, "确认按钮应可见");
    await mouseClick(confirmRect.x, confirmRect.y);
    await mouseClick(confirmRect.x, confirmRect.y);
    await mouseClick(confirmRect.x, confirmRect.y);
    await pollUntil(confirmState, (c) => c.confirm === 1, 4000, "首次确认提交");
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal((await confirmState()).confirm, 1, "连续点击同一确认位置只允许一次提交");
    const confirmDisabled = await evaluate(`(() => { const d = [...document.querySelectorAll('[data-yf-overlay] [role="dialog"]')].find((x) => (x.textContent || "").includes("确认删除")); const btn = d ? [...d.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "确认") : null; return btn ? btn.disabled : null; })()`);
    assert.equal(confirmDisabled, true, "首次确认后弹窗必须进入 loading（确认按钮禁用）");
    await setConfirm({ open: false, loading: false });
    await pollUntil(() => evaluate(`!document.querySelector('[data-yf-overlay]')`), Boolean, 5000, "重复确认弹窗清理");
    pass("P1-03 ConfirmDialog loading 守卫与恢复", disabledState);

    // 多层浮层只允许最顶层响应 Esc
    await resetConfirm();
    await setConfirm({ open: false, loading: false, layers: 2 });
    await pollUntil(() => evaluate(`(() => { const titles = [...document.querySelectorAll('[data-yf-overlay] [role="dialog"]')].map((d) => d.textContent || ""); return titles.some((t) => t.includes("顶层弹窗")) && titles.some((t) => t.includes("底层弹窗")); })()`), Boolean, 5000, "双层弹窗出现");
    await new Promise((resolve) => setTimeout(resolve, 120));
    await pressEscape();
    await pollUntil(confirmState, (c) => c.top === 1, 4000, "顶层 Esc 关闭");
    assert.equal((await confirmState()).bottom, 0, "底层不得响应 Esc");
    await setConfirm({ layers: 0 });
    await pollUntil(() => evaluate(`document.querySelectorAll('[data-yf-overlay]').length === 0`), Boolean, 5000, "弹层清理");
    pass("P1-03 多浮层 Esc 仅顶层生效");
  }

  /* ================= P2-01 AiPanelHeader 键盘与关闭 ================= */
  {
    const headerCounts = () => evaluate(`window.__4a.header.counts`);
    const resetHeader = () => evaluate(`window.__4a.header.reset()`);
    const closeBtnExpr = `document.querySelector('#header-host button[aria-label="关闭会话"]')`;
    const activeTabExpr = `document.querySelector('#header-host [role="button"][aria-pressed="true"]')`;

    await resetHeader();
    await clickExpr(closeBtnExpr);
    await pollUntil(headerCounts, (c) => c.close === 1, 4000, "鼠标关闭会话");
    assert.equal((await headerCounts()).select, 0);
    assert.equal((await headerCounts()).closed, "t1");

    // 键盘聚焦关闭按钮 + 可见性
    await resetHeader();
    await evaluate(`document.querySelector('#header-host [role="button"][aria-pressed="true"]').focus()`);
    await pressTab();
    const focusInfo = await pollUntil(
      () => evaluate(`(() => { const el = document.activeElement; if (!el) return null; const cs = getComputedStyle(el); return { tag: el.tagName, aria: el.getAttribute("aria-label"), opacity: cs.opacity, focusVisible: el.matches(":focus-visible") }; })()`),
      (info) => !!info && info.aria === "关闭会话" && info.focusVisible === true && info.opacity === "1",
      2500,
      "键盘聚焦关闭按钮并过渡为可见",
    );
    assert.equal(focusInfo.aria, "关闭会话");
    assert.equal(focusInfo.focusVisible, true);
    assert.equal(focusInfo.opacity, "1", "键盘聚焦时关闭按钮必须可见");

    await pressKey("Enter", "Enter", 13, "\r");
    await pollUntil(headerCounts, (c) => c.close === 1, 4000, "Enter 关闭会话");
    assert.equal((await headerCounts()).select, 0, "Enter 关闭不得触发标签选择");
    assert.equal((await headerCounts()).closed, "t1");

    await resetHeader();
    await evaluate(closeBtnExpr + ".focus()");
    await pressKey(" ", "Space", 32, " ");
    await pollUntil(headerCounts, (c) => c.close === 1, 4000, "Space 关闭会话");
    assert.equal((await headerCounts()).select, 0, "Space 关闭不得触发标签选择");

    // 标签自身 Enter / Space 仍可选择
    await resetHeader();
    await evaluate(activeTabExpr + ".focus()");
    await pressKey("Enter", "Enter", 13, "\r");
    await pollUntil(headerCounts, (c) => c.select === 1, 4000, "标签 Enter 选择");
    assert.equal((await headerCounts()).selected, "t1");
    assert.equal((await headerCounts()).close, 0);

    await resetHeader();
    await evaluate(activeTabExpr + ".focus()");
    await pressKey(" ", "Space", 32, " ");
    await pollUntil(headerCounts, (c) => c.select === 1, 4000, "标签 Space 选择");
    assert.equal((await headerCounts()).selected, "t1");
    assert.equal((await headerCounts()).close, 0);
    pass("P2-01 会话关闭按钮 鼠标/Enter/Space/焦点可见 与标签键盘选择", focusInfo);
  }

  /* ================= P1-01 会话历史抽屉 busy 关闭 ================= */
  {
    const histCounts = () => evaluate(`window.__4a.history.counts`);
    const resetHist = () => evaluate(`window.__4a.history.reset()`);
    const openHist = async () => {
      await evaluate(`window.__4a.history.open()`);
      await pollUntil(() => evaluate(`(() => { const d = document.querySelector('[data-yf-drawer-side]'); return !!d && (d.textContent || "").includes("正在生成的会话") && (d.textContent || "").includes("旧会话"); })()`), Boolean, 6000, "历史抽屉与行数据出现");
      await new Promise((resolve) => setTimeout(resolve, 260));
    };
    const waitHistClosed = () => pollUntil(() => evaluate(`!document.querySelector('[data-yf-drawer-side]')`), Boolean, 6000, "历史抽屉关闭");
    const drawerCloseBtn = `(() => { const d = document.querySelector('[data-yf-drawer-side]'); return d ? d.querySelector('button[aria-label="关闭"]') : null; })()`;
    const drawerOpenRowBtn = (title) => `(() => { const d = document.querySelector('[data-yf-drawer-side]'); if (!d) return null; return [...d.querySelectorAll("button")].find((b) => (b.textContent || "").includes(${JSON.stringify(title)})) || null; })()`;

    await resetHist();
    await openHist();
    const delInfo = await evaluate(`(() => {
      const d = document.querySelector('[data-yf-drawer-side]');
      const rows = [...d.querySelectorAll("div")].filter((r) => (r.textContent || "").includes("正在生成的会话") && r.textContent.includes("旧会话") === false);
      const busyRow = rows[rows.length - 1];
      const busyBtn = busyRow ? [...busyRow.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") || "").includes("停止")) : null;
      const normalRows = [...d.querySelectorAll("div")].filter((r) => (r.textContent || "").includes("旧会话") && r.querySelector("button[aria-label]"));
      const normalRow = normalRows[normalRows.length - 1];
      const normalBtn = normalRow ? [...normalRow.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") || "").includes("删除会话")) : null;
      return { busyDisabled: busyBtn ? busyBtn.disabled : null, busyLabel: busyBtn ? busyBtn.getAttribute("aria-label") : null, normalDisabled: normalBtn ? normalBtn.disabled : null, normalLabel: normalBtn ? normalBtn.getAttribute("aria-label") : null };
    })()`);
    assert.equal(delInfo.busyDisabled, true, "正在生成的会话删除按钮必须禁用");
    assert.equal(delInfo.busyLabel, "请先停止此会话的生成，再删除");
    assert.equal(delInfo.normalDisabled, false);
    assert.equal(delInfo.normalLabel, "删除会话");

    // busySessionId 非空：Esc 关闭
    await pressEscape();
    await pollUntil(histCounts, (c) => c.close === 1, 4000, "busy 时 Esc 关闭历史抽屉");
    await waitHistClosed();
    assert.equal((await histCounts()).abort, 0, "关闭历史抽屉不得中止生成");

    // busySessionId 非空：遮罩关闭
    await resetHist();
    await openHist();
    await mouseClick(100, 400);
    await pollUntil(histCounts, (c) => c.close === 1, 4000, "busy 时遮罩关闭历史抽屉");
    await waitHistClosed();
    assert.equal((await histCounts()).abort, 0);

    // busySessionId 非空：X 关闭
    await resetHist();
    await openHist();
    await clickExpr(drawerCloseBtn);
    await pollUntil(histCounts, (c) => c.close === 1, 4000, "busy 时 X 关闭历史抽屉");
    await waitHistClosed();
    assert.equal((await histCounts()).abort, 0);

    // 打开历史会话不退化
    await resetHist();
    await openHist();
    await evaluate(drawerOpenRowBtn("旧会话") + ".click()");
    await pollUntil(() => evaluate(`({ counts: window.__4a.history.counts, opened: window.__4a.history.opened() })`), (v) => v.counts.open === 1 && v.opened && v.opened.id === "s2", 4000, "打开历史会话");
    await waitHistClosed();

    // 新建会话不退化
    await resetHist();
    await openHist();
    await evaluate(`(() => { const d = document.querySelector('[data-yf-drawer-side]'); const btn = [...d.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "新建会话"); btn.click(); })()`);
    await pollUntil(() => evaluate(`({ counts: window.__4a.history.counts, created: window.__4a.history.created() })`), (v) => v.counts.create === 1 && v.created && v.created.id === "s3", 4000, "新建会话");
    await waitHistClosed();

    // 删除普通会话：使用真实契约 DELETE /api/chat/sessions/{id}?novelId=
    await resetHist();
    await openHist();
    const clickedDelete = await evaluate(`(() => { const d = document.querySelector('[data-yf-drawer-side]'); const rows = [...d.querySelectorAll("div")].filter((r) => (r.textContent || "").includes("旧会话") && r.querySelector('button[aria-label="删除会话"]') && !(r.textContent || "").includes("正在生成的会话")); const row = rows[rows.length - 1]; const btn = row ? row.querySelector('button[aria-label="删除会话"]') : null; if (!btn) return false; btn.click(); return true; })()`);
    assert.equal(clickedDelete, true, "应找到普通会话删除按钮");
    await pollUntil(() => evaluate(`(() => { const d = [...document.querySelectorAll('[data-yf-overlay] [role="dialog"]')].find((x) => (x.textContent || "").includes("删除会话") && (x.textContent || "").includes("将删除「旧会话」")); return !!d; })()`), Boolean, 5000, "删除确认弹窗出现");
    await new Promise((resolve) => setTimeout(resolve, 120));
    const confirmDelExpr = `(() => { const d = [...document.querySelectorAll('[data-yf-overlay] [role="dialog"]')].find((x) => (x.textContent || "").includes("删除会话") && (x.textContent || "").includes("将删除「旧会话」")); return d ? [...d.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "删除") : null; })()`;
    await clickExpr(confirmDelExpr);
    await pollUntil(() => evaluate(`(() => { const d = document.querySelector('[data-yf-drawer-side]'); const text = d ? (d.textContent || "") : ""; return !text.includes("旧会话") && text.includes("正在生成的会话"); })()`), Boolean, 5000, "普通会话从列表消失");
    const apiLog = await evaluate(`window.__apiLog`);
    assert.ok(apiLog.some((entry) => entry.method === "GET" && entry.url.includes("/api/chat/sessions?novelId=n1") && entry.status === 200), "会话列表必须调用 GET /api/chat/sessions?novelId=");
    assert.ok(apiLog.some((entry) => entry.method === "POST" && entry.url.endsWith("/api/chat/sessions") && entry.status === 201 && JSON.parse(entry.body).novelId === "n1"), "新建会话必须 POST /api/chat/sessions 且字段为 novelId");
    assert.ok(apiLog.some((entry) => entry.method === "DELETE" && entry.url.includes("/api/chat/sessions/s2?novelId=n1") && entry.status === 200), "删除会话必须 DELETE /api/chat/sessions/{id}?novelId=");
    assert.equal(apiLog.some((entry) => entry.url.includes("historyRows") || entry.bad), false, "不得请求错误接口或使用错误参数：" + JSON.stringify(apiLog.filter((entry) => entry.url.includes("historyRows") || entry.bad)));
    await pressEscape();
    await waitHistClosed();
    assert.equal((await histCounts()).abort, 0, "整个流程不得触发任何生成中止");
    pass("P1-01 busySessionId 下历史抽屉 Esc/遮罩/X 关闭、busy 禁删、打开/新建/删除不退化", delInfo);
  }

  /* ================= 4a-R2 真实 useAiChat 双段 SSE 与抽屉关闭 ================= */
  {
    const snapshot = () => evaluate(`window.__4a.streamChat.snapshot()`);
    const records = () => evaluate(`window.__4a.streamChat.records()`);
    const lastAssistant = (snap) => [...snap.messages].reverse().find((item) => item.role === "assistant") || null;
    const waitStreamDrawerOpen = () => pollUntil(() => evaluate(`(() => { const d = document.querySelector('[data-yf-drawer-side]'); return !!d && (d.textContent || "").includes("正在生成的会话"); })()`), Boolean, 6000, "流式期间历史抽屉出现");
    const waitStreamDrawerClosed = () => pollUntil(() => evaluate(`!document.querySelector('[data-yf-drawer-side]')`), Boolean, 6000, "流式期间历史抽屉关闭");
    const openStreamDrawer = async () => {
      await evaluate(`window.__4a.streamChat.openHistory()`);
      await waitStreamDrawerOpen();
      await delay(260);
    };

    assert.equal((await records()).length, 0, "流式夹具初始无记录");
    await evaluate(`(() => { window.__4a.streamChat.send("请继续写"); return true; })()`);
    await pollUntil(records, (list) => list.length === 1, 5000, "真实 /api/ai/chat 请求建立");
    await pollUntil(snapshot, (s) => {
      const msg = lastAssistant(s);
      return Boolean(msg && msg.status === "streaming");
    }, 5000, "流式助手消息出现");
    await evaluate(`window.__4a.streamChat.push(0, ${JSON.stringify('data: {"type":"meta","provider":"demo","model":"demo-chat"}\n\n')})`);
    await evaluate(`window.__4a.streamChat.push(0, ${JSON.stringify('data: {"type":"delta","text":"前"}\n\n')})`);
    await pollUntil(snapshot, (s) => {
      const msg = lastAssistant(s);
      return Boolean(msg && msg.content === "前" && msg.status === "streaming");
    }, 5000, "第一段内容到达");

    // Esc 关闭抽屉：真实请求信号不得中止，聊天保持流式
    await openStreamDrawer();
    await pressEscape();
    await pollUntil(snapshot, (s) => s.historyCloseCount === 1, 4000, "流式中 Esc 关闭历史抽屉");
    await waitStreamDrawerClosed();
    assert.equal((await snapshot()).streaming, true, "Esc 关闭抽屉后聊天仍在流式");
    assert.equal((await records())[0].aborted, false, "Esc 关闭抽屉不得中止真实聊天请求");

    // 遮罩关闭
    await openStreamDrawer();
    await mouseClick(100, 400);
    await pollUntil(snapshot, (s) => s.historyCloseCount === 2, 4000, "流式中遮罩关闭历史抽屉");
    await waitStreamDrawerClosed();
    assert.equal((await snapshot()).streaming, true, "遮罩关闭抽屉后聊天仍在流式");
    assert.equal((await records())[0].aborted, false, "遮罩关闭抽屉不得中止真实聊天请求");

    // X 关闭按钮
    await openStreamDrawer();
    const streamDrawerClose = `(() => { const d = document.querySelector('[data-yf-drawer-side]'); return d ? d.querySelector('button[aria-label="关闭"]') : null; })()`;
    await clickExpr(streamDrawerClose);
    await pollUntil(snapshot, (s) => s.historyCloseCount === 3, 4000, "流式中 X 关闭历史抽屉");
    await waitStreamDrawerClosed();
    assert.equal((await snapshot()).streaming, true, "X 关闭抽屉后聊天仍在流式");
    assert.equal((await records())[0].aborted, false, "X 关闭抽屉不得中止真实聊天请求");

    // 第二段 + 终态：消息完整拼接且状态 complete
    await evaluate(`window.__4a.streamChat.push(0, ${JSON.stringify('data: {"type":"delta","text":"后"}\n\n')})`);
    await evaluate(`window.__4a.streamChat.push(0, ${JSON.stringify('data: {"type":"done","usage":null}\n\n')})`);
    await evaluate(`window.__4a.streamChat.push(0, ${JSON.stringify("data: [DONE]\n\n")})`);
    await evaluate(`window.__4a.streamChat.end(0)`);
    const completed = await pollUntil(snapshot, (s) => {
      const msg = lastAssistant(s);
      return Boolean(!s.streaming && msg && msg.status === "complete");
    }, 6000, "双段流式正常完成");
    const completedMsg = lastAssistant(completed);
    assert.equal(completedMsg.content, "前后", "关闭抽屉后第二段应完整拼接");
    assert.equal(completedMsg.error, "");
    const afterFirst = await records();
    assert.equal(afterFirst[0].aborted, false);
    assert.equal(afterFirst[0].pushError, null);
    assert.equal(afterFirst[0].closeError, null);

    // 正对照：主动 stop() 必须真实触发 AbortSignal，仅保留第一段且状态 aborted
    await evaluate(`(() => { window.__4a.streamChat.send("第二问"); return true; })()`);
    await pollUntil(records, (list) => list.length === 2, 5000, "第二次真实 /api/ai/chat 请求建立");
    await evaluate(`window.__4a.streamChat.push(1, ${JSON.stringify('data: {"type":"delta","text":"前"}\n\n')})`);
    await pollUntil(snapshot, (s) => {
      const msg = lastAssistant(s);
      return Boolean(msg && msg.content === "前" && msg.status === "streaming");
    }, 5000, "第二问第一段到达");
    await evaluate(`window.__4a.streamChat.stop()`);
    const abortedSnap = await pollUntil(snapshot, (s) => {
      const msg = lastAssistant(s);
      return Boolean(!s.streaming && msg && msg.status === "aborted");
    }, 5000, "主动停止后状态 aborted");
    const abortedMsg = lastAssistant(abortedSnap);
    assert.equal(abortedMsg.content, "前", "主动停止后仅保留第一段");
    const afterAbort = await records();
    assert.equal(afterAbort[1].aborted, true, "主动停止必须真实触发 AbortSignal");
    assert.equal(afterAbort[0].aborted, false, "第一问请求仍未被中止");
    assert.equal(afterAbort[1].pushError, null);
    pass("4a-R2 真实 useAiChat 双段 SSE 抽屉 Esc/遮罩/X 不中止 + 主动停止对照", { completed: completedMsg.content, aborted: abortedMsg.content, historyCloses: abortedSnap.historyCloseCount });
  }

  assert.deepEqual(pageErrors, [], "页面不得出现未捕获异常：" + pageErrors.join(" | "));
  console.log("[remediation-4a-ui] ALL " + passes.length + " CHECKS PASSED");
} catch (error) {
  console.error("[remediation-4a-ui] FAILED:", error);
  process.exitCode = 1;
} finally {
  const cleanupErrors = [];
  let browserReport = null;
  try {
    browserReport = await shutdownBrowser(browser, cdp);
    cdp = null;
    browser = null;
  } catch (error) {
    cleanupErrors.push("浏览器关闭失败：" + (error instanceof Error ? error.message : String(error)));
  }
  if (browserReport) {
    console.log("[remediation-4a-ui] browser shutdown: graceful=" + browserReport.graceful + " exited=" + browserReport.exited);
    if (browserReport.exited !== true) cleanupErrors.push("浏览器子进程未在超时内退出（exited=" + String(browserReport.exited) + "）");
  }
  try {
    if (closeServer) await withTimeout(closeServer(), 5000, "关闭静态服务");
  } catch (error) {
    cleanupErrors.push("静态服务关闭失败：" + (error instanceof Error ? error.message : String(error)));
  }
  try {
    const report = await removeTempDir(tmpDir);
    console.log("[remediation-4a-ui] temp dir removed: prefix=" + TEMP_PREFIX + " attempts=" + report.attempts + " retries=" + report.retries);
  } catch (error) {
    cleanupErrors.push("临时目录清理失败：" + (error instanceof Error ? error.message : String(error)));
  }
  if (cleanupErrors.length > 0) {
    for (const message of cleanupErrors) console.error("[remediation-4a-ui] CLEANUP ERROR:", message);
    if (!process.exitCode) process.exitCode = 1;
  }
}
