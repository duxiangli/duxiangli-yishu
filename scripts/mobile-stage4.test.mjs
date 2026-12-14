/**
 * 手机端方案 1 · 阶段 4 专项回归（0 外网）：
 * - Group 1: 配对串 + 真 Bearer 端到端闭环（REST / SSE / runId 恢复接口，对照阶段 1 真实云端服务）
 * - Group 2: 离线草稿箱与双端冲突防覆盖（断网暂存 → 自动回写 / 冲突拦截 / 三种解决策略）
 * - Group 3: 安卓返回键优先级状态机（关抽屉 → 关弹窗 → 子页回上一页含空历史栈 → 根页 2 秒内二次确认退出）
 * - Group 4: 主仓零回归（根 package-lock 未被污染、本机回环免登行为不变、桌面默认解析不变）
 * - Group 5: 真实构建产物 mobile/www 首屏渲染冒烟（真实 Chromium + CDP）：
 *   0 未捕获异常 / 0 useToast 越界 / #root 非空 / 配对引导页核心控件可见 / Toast 只有一层容器
 * - Group 6: local 态闭环冒烟（零输入入口真实点击 → 书架挂载 → 设置本地卡片 → 新增档位 POST 保存）。
 */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const serverEntry = path.join(root, "dist", "standalone", "server.mjs");
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-mobile-stage4-"));

/* ============================== 共享工具 ============================== */

function spawnServer(env) {
  const child = spawn(process.execPath, [serverEntry], {
    env: { ...process.env, YANFIELD_PORT: "0", DEEPSEEK_API_KEY: "", ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => { stdout += String(chunk); });
  child.stderr.on("data", (chunk) => { stderr += String(chunk); });
  const exited = new Promise((resolve) => {
    child.on("exit", (code) => resolve(code));
  });
  return {
    child,
    exited,
    get stderr() { return stderr; },
    waitForReady(timeoutMs = 30000) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`服务未在 ${timeoutMs}ms 内就绪\n${stdout}\n${stderr}`)), timeoutMs);
        const check = () => {
          for (const line of stdout.split(/\r?\n/)) {
            if (!line.startsWith("{")) continue;
            try {
              const parsed = JSON.parse(line);
              if (parsed.event === "yanfield-standalone-ready") {
                clearTimeout(timer);
                resolve(parsed);
                return;
              }
            } catch { /* 不是就绪行 */ }
          }
        };
        child.stdout.on("data", check);
        check();
      });
    },
    async stop() {
      child.kill("SIGTERM");
      await exited;
    },
  };
}

/** 显式端口 45000-45899：避开 Windows 动态端口段与 undici 禁用端口；被占自动重试。 */
async function startServer(env, attempts = 6) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const port = 45000 + Math.floor(Math.random() * 900);
    const server = spawnServer({ ...env, YANFIELD_PORT: String(port) });
    try {
      const ready = await new Promise((resolve, reject) => {
        server.exited.then((code) => reject(new Error(`服务提前退出（code ${code}）：${server.stderr}`)));
        server.waitForReady(30000).then(resolve, reject);
      });
      return { server, ready };
    } catch (error) {
      lastError = error;
      try { server.child.kill("SIGTERM"); } catch { /* 已退出 */ }
      await server.exited;
    }
  }
  throw lastError;
}

async function bundlePure(contents, name) {
  const outfile = path.join(tmpDir, `${name}.mjs`);
  await esbuild.build({
    stdin: { contents, resolveDir: root, sourcefile: `${name}-entry.ts` },
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node22",
    outfile,
    alias: { "@": path.join(root, "src/yanfield") },
    logLevel: "silent",
  });
  return import(pathToFileURL(outfile).href);
}

function fakeStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: (key) => { map.delete(key); },
    get size() { return map.size; },
  };
}

/* ============================== Group 5：真实渲染冒烟 ============================== */

/**
 * Toast 单容器探针：真实 React + 真实 kit，嵌套两层 <ToastProvider>，内外各弹一条。
 * 幂等实现下两条提示必须落在同一个 [role=status] 容器里；
 * 否则会出现两个互相重叠的 fixed 容器（外层与内层各渲染一个 portal）。
 */
const TOAST_PROBE_SOURCE = [
  'import * as React from "react";',
  'import { createRoot } from "react-dom/client";',
  'import { ToastProvider, useToast } from "@/components/ui/kit";',
  '',
  'function Probe({ label }: { label: string }) {',
  '  const { toast } = useToast();',
  '  React.useEffect(() => {',
  '    toast({ title: label });',
  '  }, [label, toast]);',
  '  return <span data-probe={label}>{label}</span>;',
  '}',
  '',
  'const container = document.getElementById("probe");',
  'if (container) {',
  '  createRoot(container).render(',
  '    <ToastProvider>',
  '      <Probe label="stage4-outer-toast" />',
  '      <ToastProvider>',
  '        <Probe label="stage4-inner-toast" />',
  '      </ToastProvider>',
  '    </ToastProvider>,',
  '  );',
  '}',
].join("\n");

const TOAST_PROBE_HTML =
  '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8" /><title>stage4 toast probe</title></head>' +
  '<body><div id="probe"></div><script src="/__stage4-toast-probe.js"></script></body></html>';

/** 首屏状态：必须穿过 shadow root 才算真的渲染出了东西（#root 永远有一个宿主 div）。 */
const FIRST_SCREEN_EXPR = [
  '(() => {',
  '  const root = document.getElementById("root");',
  '  const host = root ? root.firstElementChild : null;',
  '  const shadow = host ? host.shadowRoot : null;',
  '  const mount = shadow ? shadow.querySelector(".yf-app") : null;',
  '  const onboarding = shadow ? shadow.querySelector("[data-testid=hub-onboarding]") : null;',
  '  return {',
  '    mobile: globalThis.__YANFIELD_MOBILE__ === true,',
  '    rootChildren: root ? root.children.length : -1,',
  '    mountChildren: mount ? mount.children.length : -1,',
  '    portals: shadow ? shadow.querySelectorAll(".yf-portal").length : -1,',
  '    onboarding: Boolean(onboarding),',
  '    text: onboarding ? onboarding.innerText : "",',
  '  };',
  '})()',
].join("\n");

const TOAST_CONTAINER_EXPR = [
  '(() => {',
  '  const containers = [...document.querySelectorAll("[role=status]")];',
  '  return { count: containers.length, text: containers.map((node) => node.innerText).join(" | ") };',
  '})()',
].join("\n");

/** 找不到浏览器必须硬失败；YANFIELD_SKIP_BROWSER_SMOKE=1 是唯一有文档的豁免口。 */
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
    "/usr/bin/chromium",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ].filter(Boolean);
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? "";
}

function withTimeout(promise, ms, label) {
  let timer;
  const guard = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(label + " 超时（" + ms + "ms）")), ms);
  });
  return Promise.race([promise, guard]).finally(() => clearTimeout(timer));
}

async function pollUntil(read, accept, ms, label) {
  const deadline = Date.now() + ms;
  let last;
  while (Date.now() < deadline) {
    last = await read();
    if (accept(last)) return last;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(label + " 超时（" + ms + "ms），最后一次状态：" + JSON.stringify(last));
}

/** 白名单静态服务：只暴露 mobile/www 的入口文件与探针页，不存在路径穿越。 */
function startStaticServer(routes) {
  const server = http.createServer((req, res) => {
    let pathname = "/";
    try {
      pathname = decodeURIComponent(new URL(req.url ?? "/", "http://127.0.0.1").pathname);
    } catch {
      /* 非法地址按 404 处理 */
    }
    const route = routes.get(pathname);
    if (!route) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("not found");
      return;
    }
    if (route.status) {
      res.writeHead(route.status);
      res.end();
      return;
    }
    res.writeHead(200, {
      "content-type": route.type ?? "application/octet-stream",
      "cache-control": "no-store",
    });
    res.end(route.file ? fs.readFileSync(route.file) : route.body);
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        origin: "http://127.0.0.1:" + port,
        close: () =>
          new Promise((done) => {
            server.closeAllConnections?.();
            server.close(() => done());
          }),
      });
    });
  });
}

/** 独立 user-data-dir + 独立调试端口：绝不碰用户自己的浏览器 profile。 */
async function launchChromium(executable, userDataDir) {
  const base = [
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
    "--window-size=412,915",
    "about:blank",
  ];
  let lastError = null;
  for (const headless of ["--headless=new", "--headless"]) {
    const child = spawn(executable, [headless, ...base], {
      stdio: ["ignore", "ignore", "pipe"],
      windowsHide: true,
    });
    try {
      const wsUrl = await withTimeout(
        new Promise((resolve, reject) => {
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
        }),
        30000,
        "等待 DevTools 监听地址",
      );
      const port = new URL(wsUrl).port;
      const targets = await (await fetch("http://127.0.0.1:" + port + "/json/list")).json();
      const page = targets.find((target) => target.type === "page");
      if (!page?.webSocketDebuggerUrl) throw new Error("没有找到可用的页面 target");
      return {
        pageWsUrl: page.webSocketDebuggerUrl,
        kill() {
          try {
            child.kill();
          } catch {
            /* 已退出 */
          }
        },
      };
    } catch (error) {
      lastError = error;
      try {
        child.kill();
      } catch {
        /* 已退出 */
      }
    }
  }
  throw lastError ?? new Error("浏览器启动失败");
}

/** 极简 CDP 客户端：只用 Node 自带的全局 WebSocket，不引入任何新依赖。 */
async function connectCdp(wsUrl) {
  if (typeof WebSocket === "undefined") {
    throw new Error("当前 Node 没有全局 WebSocket（需要 Node >= 22），无法执行真实渲染冒烟");
  }
  const socket = new WebSocket(wsUrl);
  const pending = new Map();
  const handlers = new Map();
  let nextId = 0;
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", () => reject(new Error("CDP 连接失败：" + wsUrl)), { once: true });
  });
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
      if (message.error) entry.reject(new Error(entry.method + " 失败：" + message.error.message));
      else entry.resolve(message.result);
      return;
    }
    for (const handler of handlers.get(message.method) ?? []) handler(message.params ?? {});
  });
  return {
    send(method, params = {}) {
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject, method });
        socket.send(JSON.stringify({ id, method, params }));
      });
    },
    on(method, handler) {
      const list = handlers.get(method) ?? [];
      list.push(handler);
      handlers.set(method, list);
    },
    close() {
      for (const entry of pending.values()) entry.reject(new Error("CDP 连接已关闭"));
      pending.clear();
      try {
        socket.close();
      } catch {
        /* 已关闭 */
      }
    },
  };
}

async function navigate(cdp, url) {
  let settle;
  const loaded = new Promise((resolve) => {
    settle = resolve;
  });
  cdp.on("Page.loadEventFired", () => settle());
  const result = await cdp.send("Page.navigate", { url });
  if (result.errorText) throw new Error("导航失败：" + result.errorText);
  await withTimeout(loaded, 30000, "加载 " + url);
}

let failed = false;
let group5Skipped = false;

try {
  // =========================================================================
  // Group 1: 配对串 + 真 Bearer 端到端闭环（真实云端服务）
  // =========================================================================
  {
    const mod = await bundlePure(
      [
        'export * from "@/lib/pairing"',
        'export * from "@/lib/auth/paths"',
        'export * from "@/lib/mobile/hub-connection"',
        'export * from "@/lib/mobile/hub-preflight"',
      ].join("\n"),
      "stage4-hub",
    );
    const {
      encodePairing,
      decodePairing,
      authApiUrl,
      activateHubConnection,
      deactivateHubConnection,
      resolveApiUrl,
      resolveAuthHeaders,
      hubFetch,
      normalizeHubUrl,
      isCleartextHubAllowed,
      isPrivateOrLoopbackHost,
      readStoredHubConnection,
      writeStoredHubConnection,
      clearStoredHubConnection,
      preflightHub,
    } = mod;

    // 桌面 / 网页默认：没有任何激活连接时必须与阶段 3 完全一致。
    assert.equal(resolveApiUrl("/api/settings"), authApiUrl("/api/settings"), "未激活远程中枢时地址规则必须不变");
    assert.deepEqual(resolveAuthHeaders(), {}, "未激活远程中枢时不得注入任何鉴权头");

    const token = "stage4-access-token-0123456789";
    const { server, ready } = await startServer({
      YANFIELD_DB_PATH: path.join(tmpDir, "hub.db"),
      YANFIELD_ACCESS_TOKEN: token,
    });
    try {
      // 1) 配对串 → 连接配置 → Bearer 激活
      const pairingString = encodePairing({ v: 1, url: ready.url, token });
      const payload = decodePairing(pairingString);
      assert.ok(payload, "配对串必须能解码");
      assert.equal(payload.url, ready.url);
      assert.equal(payload.token, token);

      const hubUrl = normalizeHubUrl(payload.url);
      assert.equal(hubUrl, ready.url.replace(/\/+$/, ""), "中枢地址必须规范化");
      assert.equal(isCleartextHubAllowed(hubUrl), true, "本机回环允许明文 HTTP");
      assert.equal(isCleartextHubAllowed("http://yanfield.example.com"), false, "公网明文 HTTP 必须被拒");
      assert.equal(isCleartextHubAllowed("https://yanfield.example.com"), true);
      assert.equal(isPrivateOrLoopbackHost("100.64.0.7"), true, "Tailscale 网段必须识别为内网");
      assert.equal(isPrivateOrLoopbackHost("172.32.0.1"), false, "172.32 不属于 172.16/12");
      assert.equal(isPrivateOrLoopbackHost("8.8.8.8"), false);

      globalThis.__YANFIELD_MOBILE__ = true;
      assert.equal(activateHubConnection({ hubUrl, token }), true, "移动壳下必须能激活远程中枢");
      assert.equal(resolveApiUrl("/api/settings"), `${hubUrl}/yanfield/api/settings`);
      assert.deepEqual(resolveAuthHeaders(), { Authorization: `Bearer ${token}` });

      // 2) 预检：健康检查 + Bearer 鉴权
      const preflight = await preflightHub({ hubUrl, token });
      assert.equal(preflight.ok, true, `预检必须通过：${JSON.stringify(preflight)}`);
      assert.equal(preflight.schemaVersion, 19, "SCHEMA_VERSION 必须保持 19");
      assert.equal(preflight.authRequired, true);
      assert.equal(preflight.authenticated, true);

      // 3) REST：带 Bearer 通过，不带 Bearer 被 401 拦截
      const authorized = await hubFetch("/api/settings");
      assert.equal(authorized.status, 200, "带 Bearer 的受保护接口必须放行");
      const anonymous = await fetch(`${hubUrl}/yanfield/api/settings`);
      assert.equal(anonymous.status, 401, "不带 Bearer 的受保护接口必须 401");

      // 4) SSE：流式接口同样走 Bearer 通道
      const sse = await hubFetch("/api/ai/agent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ novelId: "missing", message: "stage4" }),
      });
      assert.notEqual(sse.status, 401, "SSE 接口必须接受 Bearer 鉴权");
      await sse.body?.cancel();
      const sseAnonymous = await fetch(`${hubUrl}/yanfield/api/ai/agent`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ novelId: "missing", message: "stage4" }),
      });
      assert.equal(sseAnonymous.status, 401, "SSE 接口不带 Bearer 必须 401");
      await sseAnonymous.body?.cancel();

      // 5) runId 恢复与显式取消接口
      const snapshot = await hubFetch("/api/ai/agent/runs/stage4-missing-run");
      assert.notEqual(snapshot.status, 401, "runId 快照接口必须接受 Bearer");
      const cancel = await hubFetch("/api/ai/agent/runs/stage4-missing-run/cancel", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      assert.notEqual(cancel.status, 401, "显式取消接口必须接受 Bearer");

      // 6) 篡改令牌：预检判 invalid-token，受保护接口 401
      const tampered = { hubUrl, token: `${token}-tampered` };
      const tamperedPreflight = await preflightHub(tampered);
      assert.equal(tamperedPreflight.ok, false);
      assert.equal(tamperedPreflight.code, "invalid-token", "篡改令牌必须被判为 invalid-token");
      const tamperedResponse = await fetch(`${hubUrl}/yanfield/api/settings`, {
        headers: { Authorization: `Bearer ${tampered.token}` },
      });
      assert.equal(tamperedResponse.status, 401, "篡改令牌必须 401");

      // 7) 公网明文地址不允许激活
      deactivateHubConnection();
      assert.equal(activateHubConnection({ hubUrl: "http://yanfield.example.com", token }), false, "公网明文地址不得激活");

      // 8) 本地持久化与彻底清除
      const storage = fakeStorage();
      assert.equal(writeStoredHubConnection(storage, { hubUrl, token }), true);
      assert.deepEqual(readStoredHubConnection(storage), { hubUrl, token });
      clearStoredHubConnection(storage);
      assert.equal(readStoredHubConnection(storage), null, "切换中枢 / 退出登录必须彻底清除本地令牌");

      deactivateHubConnection();
      console.log("[mobile-stage4] Group 1 passed (pairing decode -> Bearer REST / SSE / runId, tampered token rejected)");
    } finally {
      await server.stop();
      delete globalThis.__YANFIELD_MOBILE__;
    }
  }

  // =========================================================================
  // Group 2: 离线草稿箱与双端冲突防覆盖
  // =========================================================================
  {
    const drafts = await bundlePure(
      [
        'export * from "@/lib/mobile/offline-drafts"',
        'export * from "@/lib/mobile/draft-status"',
        'export * from "@/lib/mobile/draft-sync"',
        'export * from "@/lib/mobile/back-stack"',
        'export * from "@/lib/mobile/overlay-registry"',
      ].join("\n"),
      "stage4-drafts",
    );
    const {
      createMemoryDraftStorage,
      draftKey,
      listPendingDrafts,
      saveOfflineDraft,
      syncOfflineDraft,
      resolveDraftConflict,
      settlePushedDraft,
      syncPendingDrafts,
      getDraftStatus,
      pushDraftConflict,
      removeDraftConflict,
      resetDraftStatus,
    } = drafts;

    const hubOrigin = "https://yanfield.example.com";
    const storage = createMemoryDraftStorage();
    const baseUpdatedAt = "2026-12-11T10:00:00.000Z";
    const draft = await saveOfflineDraft(storage, {
      hubOrigin,
      bookId: "book-1",
      chapterId: "chapter-1",
      title: "第一章",
      content: "<p>手机地铁上写的稿子</p>",
      baseUpdatedAt,
      now: 1000,
    });
    assert.equal(draft.key, draftKey(hubOrigin, "book-1", "chapter-1"), "草稿必须按 (hubOrigin, bookId, chapterId) 分桶");
    assert.equal((await storage.get(draft.key))?.content, "<p>手机地铁上写的稿子</p>");

    // 另一个中枢的草稿不能混进来
    await saveOfflineDraft(storage, {
      hubOrigin: "https://other.example.com",
      bookId: "book-1",
      chapterId: "chapter-1",
      title: "第一章",
      content: "<p>别的中枢</p>",
      baseUpdatedAt,
      now: 1001,
    });
    assert.equal((await listPendingDrafts(storage, hubOrigin)).length, 1, "待同步列表必须按中枢来源过滤");

    // A) 云端未改：静默回写并清草稿
    const pushed = [];
    const unchangedDeps = {
      fetchServerChapter: async () => ({ updatedAt: baseUpdatedAt, content: "<p>云端旧稿</p>" }),
      pushDraft: async (item, expectedUpdatedAt) => {
        pushed.push({ key: item.key, expectedUpdatedAt });
        return { updatedAt: "2026-12-11T10:05:00.000Z" };
      },
    };
    const outcome = await syncOfflineDraft(storage, draft, unchangedDeps);
    assert.equal(outcome.status, "pushed", "云端未改时必须自动回写");
    assert.equal(pushed.length, 1);
    assert.equal(pushed[0].expectedUpdatedAt, baseUpdatedAt, "回写必须带云端当前 updatedAt 做乐观锁");
    assert.equal(await storage.get(draft.key), null, "回写成功后必须清除本地草稿");

    // B) 云端已被电脑端改过：必须拦截，绝不静默覆盖
    const conflictDraft = await saveOfflineDraft(storage, {
      hubOrigin,
      bookId: "book-1",
      chapterId: "chapter-2",
      title: "第二章",
      content: "<p>手机上的第二章</p>",
      baseUpdatedAt,
      now: 2000,
    });
    let pushCalled = false;
    const changedDeps = {
      fetchServerChapter: async () => ({
        updatedAt: "2026-12-11T11:00:00.000Z",
        content: "<p>电脑端改过的第二章</p>",
      }),
      pushDraft: async () => {
        pushCalled = true;
        return { updatedAt: "2026-12-11T11:01:00.000Z" };
      },
    };
    const conflict = await syncOfflineDraft(storage, conflictDraft, changedDeps);
    assert.equal(conflict.status, "conflict", "云端已改时必须判冲突");
    assert.equal(conflict.serverUpdatedAt, "2026-12-11T11:00:00.000Z");
    assert.equal(pushCalled, false, "冲突时严禁静默覆盖云端");
    assert.ok(await storage.get(conflictDraft.key), "冲突时本地草稿必须保留");

    // C) 三种冲突解决策略
    const overwrite = await resolveDraftConflict(storage, conflictDraft, "overwrite", changedDeps);
    assert.equal(overwrite.status, "pushed");
    assert.equal(overwrite.text, "<p>手机上的第二章</p>", "覆盖策略必须输出手机草稿文本");
    assert.equal(pushCalled, true, "覆盖策略才允许回写");
    assert.equal(await storage.get(conflictDraft.key), null, "覆盖后清草稿");

    const copyDraft = await saveOfflineDraft(storage, {
      hubOrigin,
      bookId: "book-1",
      chapterId: "chapter-3",
      title: "第三章",
      content: "<p>手机上的第三章</p>",
      baseUpdatedAt,
      now: 3000,
    });
    const copied = await resolveDraftConflict(storage, copyDraft, "copy", changedDeps);
    assert.equal(copied.status, "copied");
    assert.equal(copied.text, "<p>手机上的第三章</p>", "复制策略必须给出手机草稿文本");
    assert.ok(await storage.get(copyDraft.key), "复制策略不得删除草稿");

    const discardDraft = await saveOfflineDraft(storage, {
      hubOrigin,
      bookId: "book-1",
      chapterId: "chapter-4",
      title: "第四章",
      content: "<p>手机上的第四章</p>",
      baseUpdatedAt,
      now: 4000,
    });
    const discarded = await resolveDraftConflict(storage, discardDraft, "discard", changedDeps);
    assert.equal(discarded.status, "discarded");
    assert.equal(discarded.text, "<p>电脑端改过的第二章</p>", "放弃策略必须输出云端文本");
    assert.equal(await storage.get(discardDraft.key), null, "放弃后清草稿");

    // D) 云端章节不存在：不得误判成可回写
    const missing = await syncOfflineDraft(storage, copyDraft, {
      fetchServerChapter: async () => null,
      pushDraft: async () => ({ updatedAt: "x" }),
    });
    assert.equal(missing.status, "failed", "云端找不到章节时必须失败而不是回写");

    // E) 冲突卡片不得残留：保存成功 / 推送成功都要清掉该章的冲突条目
    //    （真机现象：草稿已回写云端，「云端这一章已被电脑端改过」卡片仍挂在页面上）
    //    本段用独立存储，避免前面复制策略刻意保留的草稿混进待同步列表。
    resetDraftStatus();
    const freshStorage = createMemoryDraftStorage();
    const settledKey = draftKey(hubOrigin, "book-1", "chapter-1");
    pushDraftConflict({ ...draft, key: settledKey });
    assert.equal(getDraftStatus().conflicts.length, 1, "冲突条目必须先登记到状态仓");
    await saveOfflineDraft(freshStorage, { ...draft, key: settledKey, baseUpdatedAt });
    await settlePushedDraft(freshStorage, settledKey);
    assert.deepEqual(getDraftStatus().conflicts, [], "编辑保存成功后必须清掉该章的冲突卡片");
    assert.equal(await freshStorage.get(settledKey), null, "编辑保存成功后本地暂存草稿必须删除");

    // 推送成功路径：只清被推送的那一章，别章的冲突必须原样保留
    resetDraftStatus();
    const pushDraft = await saveOfflineDraft(freshStorage, {
      hubOrigin,
      bookId: "book-1",
      chapterId: "chapter-5",
      title: "第五章",
      content: "<p>手机上的第五章</p>",
      baseUpdatedAt,
      now: 5000,
    });
    const otherDraft = await saveOfflineDraft(freshStorage, {
      hubOrigin,
      bookId: "book-1",
      chapterId: "chapter-6",
      title: "第六章",
      content: "<p>手机上的第六章</p>",
      baseUpdatedAt,
      now: 5001,
    });
    pushDraftConflict(pushDraft);
    pushDraftConflict(otherDraft);
    assert.equal(getDraftStatus().conflicts.length, 2, "两章的冲突条目都必须先登记");
    await syncPendingDrafts(freshStorage, hubOrigin, {
      fetchServerChapter: async (chapterId) => ({
        updatedAt: chapterId === "chapter-5" ? baseUpdatedAt : "2026-12-11T12:00:00.000Z",
        content: "<p>云端</p>",
      }),
      pushDraft: async () => ({ updatedAt: "2026-12-11T12:05:00.000Z" }),
    });
    const remaining = getDraftStatus().conflicts;
    assert.deepEqual(remaining.map((item) => item.key), [otherDraft.key], "推送成功必须清掉该章冲突卡片，其余章保留");
    assert.equal(await freshStorage.get(pushDraft.key), null, "推送成功后本地草稿必须删除");

    // 冲突登记路径不能被回归掉：云端已改仍要弹卡片，且草稿保留
    resetDraftStatus();
    await syncPendingDrafts(freshStorage, hubOrigin, changedDeps);
    assert.equal(getDraftStatus().conflicts.length, 1, "云端已改时必须登记冲突卡片");
    assert.equal(getDraftStatus().conflicts[0].chapterId, "chapter-6", "登记的必须是被拦截的那一章");
    assert.ok(await freshStorage.get(otherDraft.key), "冲突时本地草稿不得被删除");
    resetDraftStatus();

    console.log("[mobile-stage4] Group 2 passed (offline stash, silent push, conflict guard, three strategies, stale conflict cleared)");
  }

  // =========================================================================
  // Group 3: 安卓返回键优先级状态机
  // =========================================================================
  {
    const mod = await bundlePure(
      [
        'export * from "@/lib/mobile/back-stack"',
        'export * from "@/lib/mobile/overlay-registry"',
      ].join("\n"),
      "stage4-back",
    );
    const { EXIT_CONFIRM_WINDOW_MS, createBackState, resolveBackPress, registerOverlay, topOverlay, overlayCount, resetOverlayRegistry } = mod;

    // 抽屉优先于弹窗与路由
    let state = { ...createBackState(), sheetOpen: true, dialogOpen: true, canGoBack: true };
    assert.equal(resolveBackPress(state, 1000).target, "sheet", "抽屉打开时必须先关抽屉");

    state = { ...createBackState(), dialogOpen: true, canGoBack: true };
    assert.equal(resolveBackPress(state, 1000).target, "dialog", "其次关弹窗");

    state = { ...createBackState(), canGoBack: true };
    const route = resolveBackPress(state, 1000);
    assert.equal(route.target, "route", "再回退应用内路由");
    assert.equal(route.nextLastExitPromptAt, null, "非根页面不得记退出确认时间");

    // 子页空历史栈（深链启动等）：仍回上一页，绝不落入退出确认
    state = { ...createBackState(), atRoot: false, canGoBack: false };
    assert.equal(resolveBackPress(state, 1000).target, "route", "子页空历史栈必须回上一页而非退出确认");

    // 根页即使残留历史栈也走双击退出优先级
    state = { ...createBackState(), atRoot: true, canGoBack: true };
    assert.equal(resolveBackPress(state, 1000).target, "exit-confirm", "根页优先双击退出");

    // 根页面：第一次提示，2 秒内第二次才退出
    state = { ...createBackState(), atRoot: true };
    const first = resolveBackPress(state, 5000);
    assert.equal(first.target, "exit-confirm", "根页面第一次按键只提示");
    assert.equal(first.nextLastExitPromptAt, 5000);

    const second = resolveBackPress({ ...state, lastExitPromptAt: 5000 }, 5000 + EXIT_CONFIRM_WINDOW_MS);
    assert.equal(second.target, "exit", "2 秒内第二次按键才退出");

    const tooLate = resolveBackPress({ ...state, lastExitPromptAt: 5000 }, 5000 + EXIT_CONFIRM_WINDOW_MS + 1);
    assert.equal(tooLate.target, "exit-confirm", "超过 2 秒必须重新提示");

    const clockSkew = resolveBackPress({ ...state, lastExitPromptAt: 9000 }, 5000);
    assert.equal(clockSkew.target, "exit-confirm", "时钟回拨不得误判为二次确认");

    // 浮层登记表：后登记的更靠上，只关最上面那一个
    resetOverlayRegistry();
    let closed = "";
    const offSheet = registerOverlay("sheet", () => { closed = "sheet"; });
    const offDialog = registerOverlay("dialog", () => { closed = "dialog"; });
    assert.equal(overlayCount(), 2);
    assert.equal(topOverlay()?.kind, "dialog", "后打开的浮层在最上面");
    topOverlay()?.close();
    assert.equal(closed, "dialog");
    offDialog();
    assert.equal(topOverlay()?.kind, "sheet");
    offSheet();
    assert.equal(topOverlay(), null, "全部关闭后返回键应回到路由 / 退出逻辑");
    resetOverlayRegistry();

    console.log("[mobile-stage4] Group 3 passed (sheet -> dialog -> route -> double-press exit)");
  }

  // =========================================================================
  // Group 4: 主仓零回归
  // =========================================================================
  {
    const mod = await bundlePure(
      [
        'export * from "@/lib/auth/paths"',
        'export * from "@/lib/mobile/hub-connection"',
      ].join("\n"),
      "stage4-regression",
    );
    const { authApiUrl, resolveApiUrl, resolveAuthHeaders, activateHubConnection } = mod;

    // 1) 根目录依赖与锁文件不被 mobile/ 污染
    const rootPkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    const rootDeps = { ...(rootPkg.dependencies ?? {}), ...(rootPkg.devDependencies ?? {}) };
    for (const name of Object.keys(rootDeps)) {
      assert.ok(!name.startsWith("@capacitor"), `根目录不得引入 Capacitor 依赖：${name}`);
    }
    const lock = fs.readFileSync(path.join(root, "package-lock.json"), "utf8");
    assert.equal(lock.includes("@capacitor"), false, "根目录 package-lock.json 不得出现 Capacitor");
    const mobilePkg = JSON.parse(fs.readFileSync(path.join(root, "mobile", "package.json"), "utf8"));
    assert.ok(mobilePkg.dependencies["@capacitor/core"], "mobile/ 必须自带独立 Capacitor 依赖");
    assert.ok(mobilePkg.dependencies["jsqr"], "扫码解码必须是纯 JS 依赖（无 GMS）");
    assert.equal(mobilePkg.dependencies["@capacitor-mlkit/barcode-scanning"], undefined, "严禁引入依赖 Google Play Services 的 MLKit 插件");

    // 2) 桌面 / 网页默认解析行为不变；非移动壳不得激活远程中枢
    assert.equal(resolveApiUrl("/api/ai/agent"), authApiUrl("/api/ai/agent"));
    assert.deepEqual(resolveAuthHeaders(), {});
    assert.equal(activateHubConnection({ hubUrl: "https://yanfield.example.com", token: "x".repeat(20) }), false, "非移动壳不得激活远程中枢");

    // 3) 本机回环免登行为 100% 不变（真实服务，未设置访问令牌）
    //    阶段 1 的本机适配器仍用一次性会话令牌保护 /api/*：带上它就是免登直通，不带才 401。
    const { server, ready } = await startServer({ YANFIELD_DB_PATH: path.join(tmpDir, "loopback.db") });
    try {
      const localFetch = (input, init = {}) =>
        fetch(input, { ...init, headers: { ...(init.headers ?? {}), "x-yanfield-token": ready.token } });
      const status = await localFetch(`${ready.url}/yanfield/api/auth/status`);
      assert.equal(status.status, 200);
      const body = await status.json();
      assert.equal(body.authRequired, false, "本机回环默认模式必须免登直通");
      const settings = await localFetch(`${ready.url}/yanfield/api/settings`);
      assert.equal(settings.status, 200, "带本机会话令牌时受保护接口照常放行");
      const rawSettings = await fetch(`${ready.url}/yanfield/api/settings`);
      assert.equal(rawSettings.status, 401, "本机模式未带一次性会话令牌时仍应 401（阶段 1 既有行为）");
      const health = await localFetch(`${ready.url}/yanfield/api/health`);
      const healthBody = await health.json();
      assert.equal(healthBody.schemaVersion, 19, "SCHEMA_VERSION 必须保持 19");
    } finally {
      await server.stop();
    }

    console.log("[mobile-stage4] Group 4 passed (root lock untouched, loopback no-token unchanged, schema 19)");
  }

  // =========================================================================
  // Group 5: 真实构建产物 mobile/www 首屏渲染冒烟（真实 Chromium + CDP，0 新依赖）
  // =========================================================================
  {
    const skip = process.env.YANFIELD_SKIP_BROWSER_SMOKE === "1";
    const executable = findChromium();
    if (!executable) {
      const message = "找不到 Chromium 内核浏览器（Edge / Chrome），无法执行真实渲染冒烟；可用 YANFIELD_BROWSER 指定可执行文件路径";
      if (!skip) throw new Error(message);
      group5Skipped = true;
      console.warn("[mobile-stage4] Group 5 SKIPPED（YANFIELD_SKIP_BROWSER_SMOKE=1）：" + message);
    } else {
      const mobileRoot = path.join(root, "mobile");
      const wwwDir = path.join(mobileRoot, "www");

      // 1) 重新打包：被测的必须是当前源码的真实产物，而不是上一次遗留的 app.js
      const buildWeb = spawnSync(process.execPath, [path.join(mobileRoot, "scripts", "build-web.mjs")], {
        cwd: mobileRoot,
        encoding: "utf8",
      });
      assert.equal(
        buildWeb.status,
        0,
        "mobile/www 打包失败：\n" + (buildWeb.stdout ?? "") + "\n" + (buildWeb.stderr ?? ""),
      );
      for (const file of ["index.html", "app.js", "theme-init.js"]) {
        assert.ok(fs.existsSync(path.join(wwwDir, file)), "mobile/www/" + file + " 必须存在");
      }

      // 2) Toast 单容器探针：真实 React + 真实 kit，嵌套两层 ToastProvider
      const probeBundle = path.join(tmpDir, "stage4-toast-probe.js");
      await esbuild.build({
        stdin: {
          contents: TOAST_PROBE_SOURCE,
          resolveDir: root,
          sourcefile: "stage4-toast-probe.tsx",
          loader: "tsx",
        },
        outfile: probeBundle,
        bundle: true,
        format: "iife",
        platform: "browser",
        target: "chrome120",
        jsx: "automatic",
        alias: {
          "@": path.join(root, "src/yanfield"),
          "next/link": path.join(root, "client", "shims", "link.tsx"),
          "next/navigation": path.join(root, "client", "shims", "navigation.ts"),
        },
        loader: { ".css": "text" },
        logLevel: "silent",
      });
      assert.ok(fs.existsSync(probeBundle), "Toast 探针必须打包成功");

      const routes = new Map([
        ["/", { file: path.join(wwwDir, "index.html"), type: "text/html; charset=utf-8" }],
        ["/index.html", { file: path.join(wwwDir, "index.html"), type: "text/html; charset=utf-8" }],
        ["/app.js", { file: path.join(wwwDir, "app.js"), type: "text/javascript; charset=utf-8" }],
        ["/theme-init.js", { file: path.join(wwwDir, "theme-init.js"), type: "text/javascript; charset=utf-8" }],
        ["/icon.svg", { file: path.join(wwwDir, "icon.svg"), type: "image/svg+xml" }],
        ["/favicon.ico", { file: path.join(wwwDir, "favicon.ico"), type: "image/x-icon" }],
        ["/favicon.png", { file: path.join(wwwDir, "favicon.png"), type: "image/png" }],
        ["/apple-touch-icon.png", { file: path.join(wwwDir, "apple-touch-icon.png"), type: "image/png" }],
        ["/icon-192.png", { file: path.join(wwwDir, "icon-192.png"), type: "image/png" }],
        ["/icon-512.png", { file: path.join(wwwDir, "icon-512.png"), type: "image/png" }],
        ["/manifest.webmanifest", { file: path.join(wwwDir, "manifest.webmanifest"), type: "application/manifest+json; charset=utf-8" }],
        ["/__stage4-toast-probe.html", { body: TOAST_PROBE_HTML, type: "text/html; charset=utf-8" }],
        ["/__stage4-toast-probe.js", { file: probeBundle, type: "text/javascript; charset=utf-8" }],
      ]);

      const site = await startStaticServer(routes);
      const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-stage4-chrome-"));
      const exceptions = [];
      const consoleErrors = [];
      let browser = null;
      let cdp = null;
      try {
        browser = await launchChromium(executable, userDataDir);
        cdp = await connectCdp(browser.pageWsUrl);
        cdp.on("Runtime.exceptionThrown", (params) => {
          const details = params.exceptionDetails ?? {};
          exceptions.push(details.exception?.description ?? details.text ?? "未知异常");
        });
        cdp.on("Runtime.consoleAPICalled", (params) => {
          if (params.type !== "error" && params.type !== "assert") return;
          consoleErrors.push((params.args ?? []).map((arg) => arg.value ?? arg.description ?? "").join(" "));
        });
        cdp.on("Log.entryAdded", (params) => {
          if (params.entry?.level === "error") {
            consoleErrors.push((params.entry.source ?? "log") + ": " + (params.entry.text ?? ""));
          }
        });
        await cdp.send("Runtime.enable");
        await cdp.send("Log.enable");
        await cdp.send("Page.enable");
        // 引导页文案断言依赖中文：应用默认跟随 navigator.language，这里固定成 zh。
        await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
          source: 'try { window.localStorage.setItem("yanfield:locale", "zh"); } catch (error) { /* 忽略 */ }',
        });

        const evaluate = async (expression) => {
          const result = await cdp.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
          if (result.exceptionDetails) {
            throw new Error(
              "页面内求值失败：" + (result.exceptionDetails.exception?.description ?? result.exceptionDetails.text),
            );
          }
          return result.result.value;
        };

        // 3) 真实加载移动端入口：必须渲染出配对引导页，且 0 未捕获异常
        await navigate(cdp, site.origin + "/index.html");
        const firstScreen = await pollUntil(
          () => evaluate(FIRST_SCREEN_EXPR),
          (state) => state.onboarding,
          20000,
          "首屏渲染",
        );

        assert.equal(firstScreen.mobile, true, "必须以移动壳入口加载（__YANFIELD_MOBILE__ = true）");
        assert.ok(firstScreen.rootChildren >= 1, "#root 必须有渲染内容");
        assert.ok(firstScreen.mountChildren >= 1, "shadow root 内的 .yf-app 必须有渲染内容（不能是白屏）");
        assert.equal(firstScreen.portals, 1, "shadow root 内只能有 1 个浮层挂载点");
        for (const label of ["连接云端中枢", "扫码", "粘贴", "手动", "开始扫码"]) {
          assert.ok(
            firstScreen.text.includes(label),
            "配对引导页必须能看到「" + label + "」，实际文本：" + firstScreen.text,
          );
        }
        const toastErrors = [...exceptions, ...consoleErrors].filter((item) => item.includes("useToast"));
        assert.deepEqual(exceptions, [], "首屏不得有未捕获异常：" + exceptions.join(" | "));
        assert.deepEqual(toastErrors, [], "不得出现 useToast 越界报错：" + toastErrors.join(" | "));

        // 4) Toast 只允许一层容器：外层与内层 Provider 各弹一条，必须落在同一个容器里
        await navigate(cdp, site.origin + "/__stage4-toast-probe.html");
        const toasts = await pollUntil(
          () => evaluate(TOAST_CONTAINER_EXPR),
          (state) => state.text.includes("stage4-outer-toast") && state.text.includes("stage4-inner-toast"),
          10000,
          "Toast 探针",
        );
        assert.equal(toasts.count, 1, "嵌套 ToastProvider 只能有 1 个 Toast 容器，实际 " + toasts.count + " 个");
        assert.deepEqual(exceptions, [], "Toast 探针不得有未捕获异常：" + exceptions.join(" | "));
        if (consoleErrors.length > 0) {
          console.log("[mobile-stage4] 浏览器控制台 error（仅供参考）：\n  " + consoleErrors.join("\n  "));
        }
        console.log(
          "[mobile-stage4] Group 5 passed (mobile/www 首屏真实渲染 0 异常 / 0 useToast / 配对引导页可见 / Toast 单容器)",
        );
      } finally {
        cdp?.close();
        browser?.kill();
        await site.close();
        try {
          fs.rmSync(userDataDir, { recursive: true, force: true });
        } catch {
          /* 临时 profile 清理失败不影响结论 */
        }
      }
    }
  }

  /* ============================== Group 6: local 态闭环冒烟 ============================== */
  let group6Skipped = false;
  {
    const skip = process.env.YANFIELD_SKIP_BROWSER_SMOKE === "1";
    const executable = findChromium();
    if (!executable) {
      const message = "找不到 Chromium 内核浏览器（Edge / Chrome），无法执行 local 态冒烟；可用 YANFIELD_BROWSER 指定可执行文件路径";
      if (!skip) throw new Error(message);
      group6Skipped = true;
      console.warn("[mobile-stage4] Group 6 SKIPPED（YANFIELD_SKIP_BROWSER_SMOKE=1）：" + message);
    } else {
      const wwwDir = path.join(root, "mobile", "www");
      const routes = new Map([
        ["/", { file: path.join(wwwDir, "index.html"), type: "text/html; charset=utf-8" }],
        ["/index.html", { file: path.join(wwwDir, "index.html"), type: "text/html; charset=utf-8" }],
        ["/app.js", { file: path.join(wwwDir, "app.js"), type: "text/javascript; charset=utf-8" }],
        ["/theme-init.js", { file: path.join(wwwDir, "theme-init.js"), type: "text/javascript; charset=utf-8" }],
        ["/icon.svg", { file: path.join(wwwDir, "icon.svg"), type: "image/svg+xml" }],
        ["/favicon.ico", { file: path.join(wwwDir, "favicon.ico"), type: "image/x-icon" }],
        ["/favicon.png", { file: path.join(wwwDir, "favicon.png"), type: "image/png" }],
        ["/apple-touch-icon.png", { file: path.join(wwwDir, "apple-touch-icon.png"), type: "image/png" }],
        ["/icon-192.png", { file: path.join(wwwDir, "icon-192.png"), type: "image/png" }],
        ["/icon-512.png", { file: path.join(wwwDir, "icon-512.png"), type: "image/png" }],
        ["/manifest.webmanifest", { file: path.join(wwwDir, "manifest.webmanifest"), type: "application/manifest+json; charset=utf-8" }],
      ]);
      const site = await startStaticServer(routes);
      const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-stage4-local-"));
      const exceptions = [];
      let browser = null;
      let cdp = null;
      try {
        browser = await launchChromium(executable, userDataDir);
        cdp = await connectCdp(browser.pageWsUrl);
        cdp.on("Runtime.exceptionThrown", (params) => {
          const details = params.exceptionDetails ?? {};
          exceptions.push(details.exception?.description ?? details.text ?? "未知异常");
        });
        await cdp.send("Runtime.enable");
        await cdp.send("Page.enable");
        // 只固定语言；绝不预置 mobile-mode，Phase A 必须真实点击零输入入口。
        await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
          source: 'try { window.localStorage.setItem("yanfield:locale", "zh"); } catch (error) { /* 忽略 */ }',
        });
        const evaluate = async (expression) => {
          const result = await cdp.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
          if (result.exceptionDetails) {
            throw new Error("页面内求值失败：" + (result.exceptionDetails.exception?.description ?? result.exceptionDetails.text));
          }
          return result.result.value;
        };
        const SHADOW_TEXT = [
          '(() => {',
          '  const root = document.getElementById("root");',
          '  const shadow = root && root.firstElementChild ? root.firstElementChild.shadowRoot : null;',
          '  const mount = shadow ? shadow.querySelector(".yf-app") : null;',
          '  return mount ? mount.innerText : "";',
          '})()',
        ].join("\n");
        const clickByText = (label) => [
          '(() => {',
          '  const root = document.getElementById("root");',
          '  const shadow = root && root.firstElementChild ? root.firstElementChild.shadowRoot : null;',
          '  if (!shadow) return false;',
          '  const btn = [...shadow.querySelectorAll("button")].find((b) => (b.innerText || "").includes(' + JSON.stringify(label) + '));',
          '  if (!btn) return false;',
          '  btn.click();',
          '  return true;',
          '})()',
        ].join("\n");


        // Phase A：首屏引导 → 点击「先本地离线使用」→ 书架挂载
        await navigate(cdp, site.origin + "/index.html");
        const first = await pollUntil(() => evaluate(FIRST_SCREEN_EXPR), (s) => s.onboarding, 20000, "local 冒烟首屏");
        assert.ok(first.text.includes("先在手机离线写作"), "引导页必须可见零输入本地入口");
        assert.equal(await evaluate(clickByText("先在手机离线写作")), true, "零输入入口必须可点击");
        await pollUntil(() => evaluate(FIRST_SCREEN_EXPR), (s) => !s.onboarding && s.mountChildren >= 1, 20000, "local 书架挂载");
        // 窄屏页头已收敛，书架标识来自空态/卡片：等内容真正渲染（越过骨架态）再断言
        const libText = await pollUntil(() => evaluate(SHADOW_TEXT), (t) => t.includes("新建作品") || t.includes("书架"), 20000, "local 书架内容");
        assert.ok(libText.includes("新建作品") || libText.includes("书架"), "local 态必须挂载书架，实际文本：" + libText.slice(0, 200));

        // Phase B：设置页本地卡片 + 网关新增档位保存闭环（假密钥）
        await evaluate('(() => { try { sessionStorage.setItem("yanfield:dsh-path", "/settings"); } catch (error) { /* 忽略 */ } location.reload(); return true; })()');
        await pollUntil(() => evaluate(SHADOW_TEXT), (t) => t.includes("本地离线模式") && t.includes("绑定云端中枢") && t.includes("新增模型档位"), 20000, "设置页 local 卡片");
        const entryCount = await evaluate([
          '(() => {',
          '  const root = document.getElementById("root");',
          '  const shadow = root && root.firstElementChild ? root.firstElementChild.shadowRoot : null;',
          '  if (!shadow) return -1;',
          '  return [...shadow.querySelectorAll("button")].filter((b) => (b.innerText || "").includes("新增模型档位")).length;',
          '})()',
        ].join("\n"));
        assert.equal(entryCount, 1, "整页必须只有一个新增模型档位入口");
        const settingsText = await evaluate(SHADOW_TEXT);
        assert.ok(!settingsText.includes("还没有接入模型服务"), "legacy 空态卡片必须完全隐藏");
        assert.equal(await evaluate(clickByText("新增模型档位")), true, "唯一新增模型档位按钮必须可点击");
        await pollUntil(() => evaluate(SHADOW_TEXT), (t) => t.includes("保存档位"), 10000, "档位表单打开");
        const FILL = [
          '(() => {',
          '  const root = document.getElementById("root");',
          '  const shadow = root && root.firstElementChild ? root.firstElementChild.shadowRoot : null;',
          '  if (!shadow) return false;',
          '  const setVal = (el, value) => {',
          '    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;',
          '    setter.call(el, value);',
          '    el.dispatchEvent(new Event("input", { bubbles: true }));',
          '  };',
          '  const labels = [...shadow.querySelectorAll("label")];',
          '  const inputOf = (text) => { const lab = labels.find((l) => (l.innerText || "").includes(text)); return lab ? lab.querySelector("input") : null; };',
          '  const name = inputOf("档位名称");',
          '  const base = inputOf("接口 Base URL");',
          '  const model = shadow.querySelector(\'input[placeholder*="手动输入模型 ID"]\');',
          '  const key = shadow.querySelector(\'input[type="password"]\');',
          '  if (!name || !base || !model || !key) return false;',
          '  setVal(name, "Stage6 本地档位");',
          '  setVal(base, "https://api.deepseek.com");',
          '  setVal(model, "deepseek-chat");',
          '  setVal(key, "sk-stage6-fake-000000000000");',
          '  return true;',
          '})()',
        ].join("\n");
        assert.equal(await evaluate(FILL), true, "表单四要素必须可填写");
        assert.equal(await evaluate(clickByText("保存档位")), true, "保存档位按钮必须可点击");
        // 统一面板契约：密钥以掩码展示（sk-****0000），不再显示「已配密钥」文案
        await pollUntil(() => evaluate(SHADOW_TEXT), (t) => t.includes("Stage6 本地档位") && (t.includes("sk-****0000") || t.includes("已配密钥")), 10000, "档位保存闭环");
        assert.deepEqual(exceptions, [], "local 态冒烟不得有未捕获异常：" + exceptions.join(" | "));
        console.log("[mobile-stage4] Group 6 passed (local 零输入入口 → 书架 → 设置本地卡片 → 新增档位 POST 保存闭环 0 异常)");
      } finally {
        cdp?.close();
        browser?.kill();
        await site.close();
        try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch { /* 临时 profile 清理失败不影响结论 */ }
      }
    }
  }
  console.log(
    group5Skipped || group6Skipped
      ? "[mobile-stage4] ALL GROUPS PASSED（部分真实渲染冒烟被显式跳过）"
      : "[mobile-stage4] ALL 6 GROUPS PASSED",
  );
} catch (error) {
  failed = true;
  console.error("[mobile-stage4] FAILED");
  console.error(error);
} finally {
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* 临时目录清理失败不影响结论 */ }
}

process.exit(failed ? 1 : 0);
