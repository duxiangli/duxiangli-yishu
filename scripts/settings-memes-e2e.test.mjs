/**
 * 设置「模型服务」统一面板 + 梗库编辑/删除 · 无头 Chromium 双视口 E2E（隔离临时库 · 零外网）：
 * - 桌面 1280×800 与 S25U 384×832 两视口；
 * - 模型服务：空态与含「离线演示模式」/历史记录态，新增按钮总数 === 1、统一主面板 === 1、
 *   零「添加模型服务 / 添加 DeepSeek」旧文案、384 无横向溢出；
 * - 梗库：卡片编辑/删除常驻可见、编辑保存后刷新持久化、删除取消仍在 / 确认后消失且刷新不复现、
 *   快捷筛选计数同步变化；全程 0 未捕获异常 / 0 >=400 请求。
 * 运行前置：npm run build:desktop（使用最新 dist/standalone 产物）。
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const serverEntry = path.join(root, "dist", "standalone", "server.mjs");
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-settings-memes-e2e-"));

/* ---------------- 服务端（隔离临时库） ---------------- */

function spawnServer(env) {
  const child = spawn(process.execPath, [serverEntry], {
    env: { ...process.env, YANFIELD_PORT: "0", DEEPSEEK_API_KEY: "", ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => { stdout += String(chunk); });
  child.stderr.on("data", (chunk) => { stderr += String(chunk); });
  const exited = new Promise((resolve) => { child.on("exit", (code) => resolve(code)); });
  return {
    child,
    exited,
    get stderr() { return stderr; },
    waitForReady(timeoutMs = 30000) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("服务未在 " + timeoutMs + "ms 内就绪\n" + stdout + "\n" + stderr)), timeoutMs);
        const check = () => {
          for (const line of stdout.split(/\r?\n/)) {
            if (!line.startsWith("{")) continue;
            try {
              const parsed = JSON.parse(line);
              if (parsed.event === "yanfield-standalone-ready") { clearTimeout(timer); resolve(parsed); return; }
            } catch { /* 不是就绪行 */ }
          }
        };
        child.stdout.on("data", check);
        check();
      });
    },
    async stop() { child.kill("SIGTERM"); await exited; },
  };
}

async function startServer(env, attempts = 6) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const port = 45000 + Math.floor(Math.random() * 900);
    const server = spawnServer({ ...env, YANFIELD_PORT: String(port) });
    try {
      const ready = await new Promise((resolve, reject) => {
        server.exited.then((code) => reject(new Error("服务提前退出（code " + code + "）：" + server.stderr)));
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

/* ---------------- 无头 Chromium + CDP ---------------- */

function findChromium() {
  const programFiles = process.env.ProgramFiles ?? "";
  const programFilesX86 = process.env["ProgramFiles(x86)"] ?? "";
  const localAppData = process.env.LOCALAPPDATA ?? "";
  const candidates = [
    process.env.YANFIELD_BROWSER,
    // Windows
    programFiles ? path.join(programFiles, "Microsoft", "Edge", "Application", "msedge.exe") : "",
    programFilesX86 ? path.join(programFilesX86, "Microsoft", "Edge", "Application", "msedge.exe") : "",
    programFiles ? path.join(programFiles, "Google", "Chrome", "Application", "chrome.exe") : "",
    localAppData ? path.join(localAppData, "Google", "Chrome", "Application", "chrome.exe") : "",
    // Linux（GitHub Actions ubuntu-latest 预装 Chrome/Chromium）
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/snap/bin/chromium",
    "/usr/local/bin/chrome",
    // macOS
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
  ].filter(Boolean);
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? "";
}

function withTimeout(promise, ms, label) {
  let timer;
  const guard = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(label + " 超时（" + ms + "ms）")), ms); });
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
    "--window-size=1280,800",
    "about:blank",
  ];
  let lastError = null;
  for (const headless of ["--headless=new", "--headless"]) {
    const child = spawn(executable, [headless, ...base], { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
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
      }), 30000, "等待 DevTools 监听地址");
      const port = new URL(wsUrl).port;
      const targets = await (await fetch("http://127.0.0.1:" + port + "/json/list")).json();
      const page = targets.find((target) => target.type === "page");
      if (!page || !page.webSocketDebuggerUrl) throw new Error("没有找到可用的页面 target");
      return {
        pageWsUrl: page.webSocketDebuggerUrl,
        kill() { try { child.kill(); } catch { /* 已退出 */ } },
      };
    } catch (error) {
      lastError = error;
      try { child.kill(); } catch { /* 已退出 */ }
    }
  }
  throw lastError ?? new Error("浏览器启动失败");
}

async function connectCdp(wsUrl) {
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
    try { message = JSON.parse(String(event.data)); } catch { return; }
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
    close() { try { socket.close(); } catch { /* 已关闭 */ } },
  };
}

/* ---------------- 页面求值表达式（应用渲染在 Shadow DOM 内，全部深度遍历） ---------------- */

const DEEP = "const __all = (sel, root) => { const out = []; const walk = (node) => { for (const el of node.querySelectorAll('*')) { if (el.matches && el.matches(sel)) out.push(el); if (el.shadowRoot) walk(el.shadowRoot); } }; walk(root || document); return out; };";
const visibleExpr = "(el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0)";
const clickTextExpr = (text) =>
  "(() => { " + DEEP + " const node = __all('button').find(el => (el.textContent || '').trim() === " + JSON.stringify(text) + " && " + visibleExpr + "); if (!node) return false; node.click(); return true; })()";
const clickAriaExpr = (label) =>
  "(() => { " + DEEP + " const node = __all('[aria-label]').find(el => el.getAttribute('aria-label') === " + JSON.stringify(label) + " && " + visibleExpr + "); if (!node) return false; node.click(); return true; })()";
const clickTabExpr = (label) =>
  "(() => { " + DEEP + " const node = __all('[role=tab]').find(el => (el.textContent || '').trim() === " + JSON.stringify(label) + "); if (!node) return false; node.click(); return true; })()";
const dialogClickExpr = (text) =>
  "(() => { " + DEEP + " const dialogs = __all('[role=dialog]').filter(d => !d.hasAttribute('data-yf-drawer-side') && " + visibleExpr.replace(/el/g, "d") + "); const dlg = dialogs[dialogs.length - 1]; if (!dlg) return false; const btn = [...dlg.querySelectorAll('button')].find(b => (b.textContent || '').trim() === " + JSON.stringify(text) + "); if (!btn) return false; btn.click(); return true; })()";
const dialogCountExpr =
  "(() => { " + DEEP + " return __all('[role=dialog]').filter(d => !d.hasAttribute('data-yf-drawer-side') && d.getBoundingClientRect().width > 0).length; })()";
const topDialogBoxExpr =
  "(() => { " + DEEP + " const dialogs = __all('[role=dialog]').filter(d => !d.hasAttribute('data-yf-drawer-side') && d.getBoundingClientRect().width > 0); const dlg = dialogs[dialogs.length - 1]; if (!dlg) return null; return { sw: dlg.scrollWidth, cw: dlg.clientWidth }; })()";
const diagDialogsExpr =
  "(() => { " + DEEP + " return __all('[role=dialog]').filter(d => !d.hasAttribute('data-yf-drawer-side')).map(d => ({ state: d.getAttribute('data-yf-motion-state'), inert: d.inert, w: d.getBoundingClientRect().width, anims: (d.getAnimations ? d.getAnimations() : []).map(a => ({ ps: a.playState, t: a.currentTime })) })); })()";
const confirmTextExpr =
  "(() => { " + DEEP + " const dialogs = __all('[role=dialog]').filter(d => !d.hasAttribute('data-yf-drawer-side')); const dlg = dialogs[dialogs.length - 1]; return dlg ? dlg.textContent : ''; })()";
const clickSectionExpr = (title) =>
  "(() => { " + DEEP + " const dialogs = __all('[role=dialog]').filter(d => !d.hasAttribute('data-yf-drawer-side')); const dlg = dialogs[dialogs.length - 1]; if (!dlg) return false; const btn = [...dlg.querySelectorAll('button')].find(b => (b.textContent || '').startsWith(" + JSON.stringify(title) + ")); if (!btn) return false; btn.click(); return true; })()";
const setInputExpr = (selector, value) =>
  "(() => { " + DEEP + " const el = __all(" + JSON.stringify(selector) + ")[0]; if (!el) return false; const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; setter.call(el, " + JSON.stringify(value) + "); el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()";
const setSelectExpr = (selector, value) =>
  "(() => { " + DEEP + " const el = __all(" + JSON.stringify(selector) + ")[0]; if (!el) return false; const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set; setter.call(el, " + JSON.stringify(value) + "); el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()";
const pickSelectExpr = (ariaLabel) =>
  "(() => { " + DEEP + " const anchor = __all('button[aria-haspopup=listbox]').find(b => b.getAttribute('aria-label') === " + JSON.stringify(ariaLabel) + "); if (!anchor) return 'NO_ANCHOR'; anchor.click(); return 'OPENED'; })()";
const pickOptionExpr = (optionText) =>
  "(() => { " + DEEP + " const menus = __all('[role=listbox]'); const menu = menus[menus.length - 1]; if (!menu) return false; const opt = [...menu.querySelectorAll('[role=option]')].find(o => (o.textContent || '').trim() === " + JSON.stringify(optionText) + "); if (!opt) return false; opt.click(); return true; })()";
const cardActionExpr = (phrase, label) =>
  "(() => { " + DEEP + " const items = __all('[data-yf-layout=memes] li'); const card = items.find(li => (li.textContent || '').includes(" + JSON.stringify(phrase) + ")); if (!card) return false; const btn = card.querySelector('[aria-label=" + JSON.stringify(label) + "]'); if (!btn) return false; btn.click(); return true; })()";
const cardVisibleExpr = (phrase) =>
  "(() => { " + DEEP + " return __all('[data-yf-layout=memes] li').some(li => (li.textContent || '').includes(" + JSON.stringify(phrase) + ")); })()";
const cardButtonsExpr =
  "(() => { " + DEEP + " const items = __all('[data-yf-layout=memes] li'); return items.map(li => ({ phrase: (li.querySelector('span.truncate') || {}).textContent || '', edit: !!li.querySelector('[aria-label=编辑梗条目]') && li.querySelector('[aria-label=编辑梗条目]').getBoundingClientRect().width > 0, del: !!li.querySelector('[aria-label=删除梗条目]') && li.querySelector('[aria-label=删除梗条目]').getBoundingClientRect().width > 0 })); })()";
const chipsExpr =
  "(() => { " + DEEP + " const panel = __all('[data-yf-layout=memes]')[0]; if (!panel) return []; return [...panel.querySelectorAll('button[aria-pressed]')].map(b => (b.textContent || '').trim()).filter(t => /^(待校准|待回收|有预警|入库待埋)/.test(t)); })()";
const overflowExpr = (selector) =>
  "(() => { " + DEEP + " const el = __all(" + JSON.stringify(selector) + ")[0]; if (!el) return null; return { sw: el.scrollWidth, cw: el.clientWidth }; })()";
// 行级定位：网关行含「删除模型档位」按钮；legacy 行含开关但无该按钮。避免祖先遍历越界到列表容器。
const rowSwitchExpr = (name, action, kind) =>
  "(() => { " + DEEP + " const panel = __all('[data-yf-providers-panel]')[0]; if (!panel) return 'NO_PANEL'; const rows = [...panel.querySelectorAll('div.rounded-md')].filter(r => " + JSON.stringify(kind) + " === 'gateway' ? !!r.querySelector('[aria-label=删除模型档位]') : (!!r.querySelector('[role=switch]') && !r.querySelector('[aria-label=删除模型档位]'))); const row = rows.find(r => (r.textContent || '').includes(" + JSON.stringify(name) + ")); if (!row) return 'NOT_FOUND'; const sw = row.querySelector('[role=switch]'); if (!sw) return 'NO_SWITCH'; if (" + JSON.stringify(action) + " === 'read') return sw.getAttribute('aria-checked'); sw.click(); return 'CLICKED'; })()";
const rowButtonExpr = (name, label, kind) =>
  "(() => { " + DEEP + " const panel = __all('[data-yf-providers-panel]')[0]; if (!panel) return false; const rows = [...panel.querySelectorAll('div.rounded-md')].filter(r => " + JSON.stringify(kind) + " === 'gateway' ? !!r.querySelector('[aria-label=删除模型档位]') : (!!r.querySelector('[role=switch]') && !r.querySelector('[aria-label=删除模型档位]'))); const row = rows.find(r => (r.textContent || '').includes(" + JSON.stringify(name) + ")); if (!row) return false; const btn = [...row.querySelectorAll('button')].find(b => (b.textContent || '').trim() === " + JSON.stringify(label) + " || b.getAttribute('aria-label') === " + JSON.stringify(label) + "); if (!btn) return false; btn.click(); return true; })()";
const demoCountExpr =
  "(() => { " + DEEP + " const panel = __all('[data-yf-providers-panel]')[0]; if (!panel) return -1; return [...panel.querySelectorAll('div.rounded-md')].filter(d => (d.textContent || '').includes('离线演示模式') && d.querySelector('[role=switch]') && !d.querySelector('[aria-label=删除模型档位]')).length; })()";
const addCountExpr =
  "(() => { " + DEEP + " return __all('button').filter(b => { const t = (b.textContent || '').trim(); return (t.includes('新增模型档位') || t === '新增模型') && b.getBoundingClientRect().width > 0; }).length; })()";
const panelCountExpr = "(() => { " + DEEP + " return __all('[data-yf-providers-panel]').length; })()";
const oldTitleCountExpr =
  "(() => { " + DEEP + " return __all('span,div,h3').filter(el => (el.textContent || '').trim() === '多平台协议网关（5 协议）').length; })()";
const bodyTextExpr = "(() => { " + DEEP + " const app = __all('.yf-app')[0]; return app ? app.innerText : document.body.innerText; })()";
const hasSelectorExpr = (selector) => "(() => { " + DEEP + " return __all(" + JSON.stringify(selector) + ").length > 0; })()";

/* ---------------- 主流程 ---------------- */

const results = [];
function pass(name, detail) {
  results.push({ name, detail: detail ?? "" });
  console.log("  ✓ " + name + (detail ? " · " + JSON.stringify(detail) : ""));
}

let server;
let browser;
let cdp;
const pageErrors = [];
const badRequests = [];

try {
  const executable = findChromium();
  assert.ok(executable, "未找到本机 Edge/Chrome，无法执行真实渲染 E2E");
  const started = await startServer({ YANFIELD_DB_PATH: path.join(tmpDir, "e2e.db") });
  server = started.server;
  const origin = started.ready.url.replace(/\/+$/, "");
  const authUrl = started.ready.authUrl;
  const sessionToken = started.ready.token;
  const api = async (method, p, body) => {
    const res = await fetch(origin + "/yanfield" + p, { method, headers: { "content-type": "application/json", "x-yanfield-token": sessionToken }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch { data = text; }
    if (res.status >= 400) throw new Error("种子接口失败 " + method + " " + p + " → " + res.status + " " + text.slice(0, 200));
    return data;
  };

  browser = await launchChromium(executable, path.join(tmpDir, "chromium-profile"));
  cdp = await connectCdp(browser.pageWsUrl);
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await cdp.send("Network.enable");
  await cdp.send("Log.enable");
  const consoleLogs = [];
  cdp.on("Runtime.consoleAPICalled", (p) => { consoleLogs.push(p.type + ": " + (p.args || []).map((a) => a.value ?? a.description ?? "").join(" ").slice(0, 300)); });
  cdp.on("Log.entryAdded", (p) => { consoleLogs.push("log/" + p.entry.level + ": " + p.entry.text); });
  cdp.on("Runtime.exceptionThrown", (params) => {
    pageErrors.push(params.exceptionDetails?.exception?.description ?? params.exceptionDetails?.text ?? "unknown");
  });
  cdp.on("Network.responseReceived", (params) => {
    if (params.response.status >= 400) badRequests.push(params.response.status + " " + params.response.url);
  });
  cdp.on("Network.loadingFailed", (params) => {
    if (params.canceled || params.errorText === "ERR_ABORTED" || params.errorText === "ERR_BLOCKED_BY_CLIENT") return;
    badRequests.push("FAILED " + params.errorText);
  });

  const evaluate = async (expression) => {
    const res = await cdp.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (res.exceptionDetails) throw new Error("页面求值异常：" + (res.exceptionDetails.exception?.description ?? res.exceptionDetails.text));
    return res.result.value;
  };
  const setViewport = async (width, height, mobile) => {
    await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });
  };
  const waitApp = async () => {
    await pollUntil(() => evaluate("document.readyState"), (s) => s === "complete", 20000, "页面加载");
    await pollUntil(() => evaluate("!!document.querySelector('#root') && document.querySelector('#root').children.length > 0"), Boolean, 20000, "应用挂载");
  };
  const goto = async (url) => { await cdp.send("Page.navigate", { url }); await waitApp(); };
  /** SPA 路由是内存 + sessionStorage（yanfield:dsh-path），无 URL 深链：写路径后重载即达。 */
  const gotoRoute = async (route) => {
    await evaluate("sessionStorage.setItem('yanfield:dsh-path', " + JSON.stringify(route) + ")");
    await cdp.send("Page.reload");
    await waitApp();
  };
  const openMemeTab = async (mobile) => {
    if (mobile) {
      // 移动端目录抽屉改由章节名按钮「打开章节目录」开启（旧「切换目录栏」已隐藏到 md+）
      let openedDir = await evaluate(clickAriaExpr("打开章节目录"));
      if (!openedDir) openedDir = await evaluate(clickAriaExpr("切换目录栏"));
      assert.equal(openedDir, true, "移动端必须能打开目录抽屉");
      await pollUntil(() => evaluate(clickTabExpr("梗库")), Boolean, 10000, "梗库页签（抽屉）");
    } else {
      const hasTab = await evaluate("(() => { " + DEEP + " return __all('[role=tab]').some(t => (t.textContent || '').trim() === '梗库' && t.getBoundingClientRect().width > 0); })()");
      if (!hasTab) {
        assert.equal(await evaluate(clickAriaExpr("切换目录栏")), true, "桌面端必须能展开左栏");
      }
      await pollUntil(() => evaluate(clickTabExpr("梗库")), Boolean, 10000, "梗库页签");
    }
    await pollUntil(() => evaluate(hasSelectorExpr('[data-yf-layout=memes]')), Boolean, 10000, "梗库面板挂载");
  };
  const chipNumbers = async () => {
    const chips = await evaluate(chipsExpr);
    const out = {};
    for (const chip of chips ?? []) {
      const m = chip.match(/^(待校准|待回收|有预警|入库待埋)\s*(\d+)$/);
      if (m) out[m[1]] = Number(m[2]);
    }
    return out;
  };
  const assertNoOverflow = async (label, selector) => {
    const box = await evaluate(overflowExpr(selector));
    assert.ok(box, label + " 容器必须存在");
    assert.ok(box.sw <= box.cw, label + " 横向溢出：scrollWidth=" + box.sw + " clientWidth=" + box.cw);
    return box;
  };

  /* ===== 阶段 0：空态 · 桌面 1280×800 ===== */
  await setViewport(1280, 800, false);
  await goto(authUrl);
  await gotoRoute("/settings");
  try {
    await pollUntil(() => evaluate(hasSelectorExpr("[data-yf-providers-panel]")), Boolean, 20000, "统一模型服务主面板");
  } catch (diagError) {
    console.error("P0 诊断 URL=", await evaluate("location.href"));
    console.error("P0 诊断 path=", await evaluate("sessionStorage.getItem('yanfield:dsh-path')"));
    console.error("P0 诊断 body=", String(await evaluate(bodyTextExpr)).slice(0, 600));
    console.error("P0 诊断 mountHTML=", String(await evaluate("(() => { const walk = (node) => { for (const el of node.querySelectorAll('*')) { if (el.classList && el.classList.contains('yf-app')) return el.innerHTML; if (el.shadowRoot) { const hit = walk(el.shadowRoot); if (hit) return hit; } } return null; }; return walk(document) || document.getElementById('root').innerHTML; })()")).slice(0, 1200));
    console.error("P0 诊断 console=", JSON.stringify(consoleLogs.slice(0, 25)));
    console.error("P0 诊断 resources=", JSON.stringify(await evaluate("performance.getEntriesByType('resource').map(r => r.name.slice(-60) + ' ' + r.responseStatus)")));
    throw diagError;
  }
  assert.equal(await evaluate(addCountExpr), 1, "空态：新增模型按钮总数必须 === 1");
  assert.equal(await evaluate(panelCountExpr), 1, "空态：统一主面板必须 === 1");
  assert.equal(await evaluate(oldTitleCountExpr), 0, "空态：不得残留独立网关面板标题");
  let bodyText = await evaluate(bodyTextExpr);
  assert.ok(!bodyText.includes("添加模型服务") && !bodyText.includes("添加 DeepSeek"), "空态：零旧文案");
  assert.ok(bodyText.includes("默认模型"), "默认模型选择区必须保留");
  assert.equal(await evaluate(hasSelectorExpr('[data-yf-providers-panel] [aria-label=刷新模型列表]')), true, "刷新模型列表必须收拢在主面板标题栏");
  assert.equal(await evaluate(hasSelectorExpr("[data-yf-providers-panel] details")), true, "环境变量配置必须收进主面板折叠区");
  await assertNoOverflow("空态桌面", "html");
  pass("P0 空态·桌面 1280×800", { addButtons: 1, panels: 1, oldText: 0 });

  /* ===== 种子数据（假密钥，仅测试用） ===== */
  await api("POST", "/api/providers", { name: "离线演示模式", kind: "demo", enabled: true });
  await api("POST", "/api/providers", {
    name: "DeepSeek 历史渠道", kind: "deepseek", baseUrl: "https://api.deepseek.com",
    apiKey: "sk-e2e-fake-…0001", models: [{ id: "deepseek-chat", label: "DeepSeek Chat" }], enabled: true,
  });
  await api("POST", "/api/ai/providers", {
    name: "E2E 网关档位", preset: "deepseek", protocol: "openai_chat", baseUrl: "https://api.deepseek.com",
    model: "deepseek-chat", models: ["deepseek-chat", "deepseek-reasoner"], contextWindow: 128000, maxOutputTokens: 8192,
    apiKey: "sk-e2e-fake-…0002", enabled: true,
  });
  const novel = await api("POST", "/api/novels", { title: "双视口验收书" });
  const chapter = await api("POST", "/api/chapters", { novelId: novel.id, title: "第一章", content: "退潮比账本上记的早了两刻。" });
  // 跳过首启向导（全屏 role=dialog 会污染弹窗计数）；梗库开启
  await api("PATCH", "/api/settings", { memes: { enabled: true }, standaloneSetupCompleted: true });
  const m1 = await api("POST", "/api/memes", { novelId: novel.id, phrase: "测试梗一", taxonomy: { sourceKind: "meme" } });
  const m2 = await api("POST", "/api/memes", { novelId: novel.id, phrase: "测试梗二", taxonomy: { sourceKind: "meme" } });
  const m3 = await api("POST", "/api/memes", { novelId: novel.id, phrase: "测试梗三", taxonomy: { sourceKind: "meme" } });
  const m4 = await api("POST", "/api/memes", { novelId: novel.id, phrase: "测试梗四", taxonomy: { sourceKind: "argot", audienceLayer: "L4", literalTransparency: "low" } });
  await api("POST", "/api/memes/" + m1.id + "/fermentation", { to: "seeded" });
  await api("POST", "/api/memes/" + m4.id + "/fermentation", { to: "inverted" });
  await api("POST", "/api/memes/" + m2.id + "/use", { novelId: novel.id, chapterId: chapter.id });
  pass("P1 种子数据", { providers: 2, gateway: 1, memes: 4 });

  /* ===== 阶段 2：含历史记录态 · 桌面 ===== */
  await gotoRoute("/settings");
  await pollUntil(() => evaluate(bodyTextExpr), (t) => String(t).includes("DeepSeek 历史渠道"), 20000, "历史渠道渲染");
  assert.equal(await evaluate(addCountExpr), 1, "记录态：新增模型按钮总数必须 === 1");
  assert.equal(await evaluate(panelCountExpr), 1, "记录态：统一主面板必须 === 1");
  assert.equal(await evaluate(oldTitleCountExpr), 0, "记录态：不得残留独立网关面板标题");
  bodyText = await evaluate(bodyTextExpr);
  assert.ok(!bodyText.includes("添加模型服务") && !bodyText.includes("添加 DeepSeek"), "记录态：零旧文案");
  assert.ok(bodyText.includes("离线演示模式"), "离线演示模式必须收纳进统一面板");
  assert.ok(bodyText.includes("E2E 网关档位"), "网关档位必须与历史记录同面板");
  assert.ok(bodyText.includes("历史服务记录"), "历史记录分组标签");
  assert.ok(bodyText.includes("sk-****0001"), "legacy 密钥掩码展示");
  assert.ok(bodyText.includes("已配密钥") || bodyText.includes("sk-****0002"), "网关档位密钥状态展示");
  assert.ok(bodyText.includes("sk-****0002"), "网关档位密钥掩码展示");
  await assertNoOverflow("记录态桌面", "html");
  pass("P2 记录态·桌面 1280×800", { addButtons: 1, panels: 1, maskedKey: "sk-****0001", gatewayMaskedKey: "sk-****0002" });

  /* ===== P2b 统一列表操作：开关 / 编辑 / 删除（桌面） ===== */
  assert.equal(await evaluate(rowSwitchExpr("DeepSeek 历史渠道", "read", "legacy")), "true", "legacy 初始启用");
  assert.equal(await evaluate(rowSwitchExpr("DeepSeek 历史渠道", "click", "legacy")), "CLICKED", "legacy 开关点击");
  await pollUntil(() => evaluate(rowSwitchExpr("DeepSeek 历史渠道", "read", "legacy")), (v) => v === "false", 10000, "legacy 停用生效");
  assert.equal(await evaluate(rowSwitchExpr("DeepSeek 历史渠道", "click", "legacy")), "CLICKED");
  await pollUntil(() => evaluate(rowSwitchExpr("DeepSeek 历史渠道", "read", "legacy")), (v) => v === "true", 10000, "legacy 重新启用");
  assert.equal(await evaluate(rowSwitchExpr("E2E 网关档位", "read", "gateway")), "true", "网关档位初始启用");
  assert.equal(await evaluate(rowSwitchExpr("E2E 网关档位", "click", "gateway")), "CLICKED", "网关档位开关点击");
  await pollUntil(() => evaluate(rowSwitchExpr("E2E 网关档位", "read", "gateway")), (v) => v === "false", 10000, "网关档位停用生效");
  assert.equal(await evaluate(rowSwitchExpr("E2E 网关档位", "click", "gateway")), "CLICKED");
  await pollUntil(() => evaluate(rowSwitchExpr("E2E 网关档位", "read", "gateway")), (v) => v === "true", 10000, "网关档位重新启用");
  assert.equal(await evaluate(rowButtonExpr("E2E 网关档位", "编辑", "gateway")), true, "网关档位编辑入口");
  await pollUntil(() => evaluate(bodyTextExpr), (t) => String(t).includes("保存档位"), 10000, "编辑表单展开");
  assert.equal(await evaluate(clickTextExpr("取消")), true, "编辑表单取消");
  await pollUntil(() => evaluate(bodyTextExpr), (t) => !String(t).includes("保存档位"), 10000, "编辑表单收起");
  assert.equal(await evaluate(rowButtonExpr("E2E 网关档位", "删除模型档位", "gateway")), true, "网关档位删除入口");
  try {
    await pollUntil(() => evaluate(bodyTextExpr), (t) => !String(t).includes("E2E 网关档位"), 15000, "网关档位已删除");
  } catch (diagError) {
    console.error("P2b 删除诊断 resources=", JSON.stringify(await evaluate("performance.getEntriesByType('resource').filter(r => r.name.includes('ai/providers')).map(r => r.name.slice(-70) + ' ' + r.responseStatus)")));
    console.error("P2b 删除诊断 pageGet=", JSON.stringify(await evaluate("fetch('/yanfield/api/ai/providers', { cache: 'no-store' }).then(r => r.json()).then(d => d.profiles.map(p => p.id + '/' + p.name))")));
    console.error("P2b 删除诊断 rowCount=", JSON.stringify(await evaluate("(() => { " + DEEP + " const p = __all('[data-yf-providers-panel]')[0]; return p ? p.innerText.split('E2E 网关档位').length - 1 : -1; })()")));
    console.error("P2b 删除诊断 toast=", JSON.stringify(await evaluate("(() => { " + DEEP + " return __all('[role=status]').map(t => (t.textContent || '').slice(0, 120)); })()")));
    console.error("P2b 删除诊断 panelText=", String(await evaluate("(() => { " + DEEP + " const p = __all('[data-yf-providers-panel]')[0]; return p ? p.innerText.slice(0, 900) : 'NO_PANEL'; })()")));
    throw diagError;
  }
  const demoBefore = await evaluate(demoCountExpr);
  assert.ok(demoBefore >= 1, "离线演示模式行存在");
  assert.equal(await evaluate(rowButtonExpr("离线演示模式", "删除", "legacy")), true, "legacy 删除入口");
  await pollUntil(() => evaluate(dialogCountExpr), (n) => n >= 1, 10000, "legacy 删除确认弹窗");
  assert.equal(await evaluate(dialogClickExpr("删除服务")), true, "确认删除服务");
  await pollUntil(() => evaluate(demoCountExpr), (n) => n === demoBefore - 1, 15000, "legacy 行已删除");
  assert.equal(await evaluate(addCountExpr), 1, "操作后新增按钮仍唯一");
  assert.equal(await evaluate(panelCountExpr), 1, "操作后主面板仍唯一");
  pass("P2b 统一列表操作·桌面", { legacyToggle: "on→off→on", gatewayToggle: "on→off→on", gatewayEditCancel: true, gatewayDeleted: true, legacyDeleted: true, demoRows: demoBefore + "→" + (demoBefore - 1) });

  /* ===== 阶段 3：模型服务 · 移动 384×832 ===== */
  await setViewport(384, 832, true);
  await gotoRoute("/settings");
  await pollUntil(() => evaluate(hasSelectorExpr("[data-yf-providers-panel]")), Boolean, 20000, "移动端统一面板");
  assert.equal(await evaluate(addCountExpr), 1, "移动端：新增按钮 === 1");
  assert.equal(await evaluate(panelCountExpr), 1, "移动端：统一面板 === 1");
  bodyText = await evaluate(bodyTextExpr);
  assert.ok(!bodyText.includes("添加模型服务") && !bodyText.includes("添加 DeepSeek"), "移动端：零旧文案");
  const htmlBox = await assertNoOverflow("移动端页面", "html");
  const panelBox = await assertNoOverflow("移动端主面板", "[data-yf-providers-panel]");
  pass("P3 模型服务·移动 384×832", { html: htmlBox, panel: panelBox, addButtons: 1 });

  /* ===== 阶段 4：梗库 · 桌面 ===== */
  await setViewport(1280, 800, false);
  await gotoRoute("/editor/" + novel.id);
  await pollUntil(() => evaluate(hasSelectorExpr('[aria-label=切换目录栏]')), Boolean, 20000, "编辑器挂载");
  await openMemeTab(false);
  await pollUntil(() => evaluate(cardVisibleExpr("测试梗一")), Boolean, 15000, "梗卡片渲染");
  let cards = await evaluate(cardButtonsExpr);
  assert.equal(cards.length, 4, "桌面梗卡片数量");
  assert.ok(cards.every((c) => c.edit && c.del), "编辑/删除按钮必须常驻可见（非 hover-only）");
  await assertNoOverflow("桌面梗面板", "[data-yf-layout=memes]");
  let chips = await chipNumbers();
  assert.equal(chips["待校准"], 1, "待校准计数 = seeded 1 条");
  assert.equal(chips["待回收"], 1, "待回收计数 = inverted 1 条");
  assert.equal(chips["入库待埋"], 2, "入库待埋计数 = 2 条");
  assert.equal(chips["有预警"], 1, "有预警计数 = L4 低透明度 1 条");
  pass("P4 梗库卡片·桌面", { cards: cards.length, editDelVisible: true, chips });

  /* 桌面编辑：改词条 + 分级 → 保存 → 刷新持久化 */
  assert.equal(await evaluate(cardActionExpr("测试梗一", "编辑梗条目")), true, "点击编辑");
  await pollUntil(() => evaluate(hasSelectorExpr('[role=dialog] input[placeholder=词条名]')), Boolean, 10000, "编辑弹窗");
  assert.equal(await evaluate(setInputExpr('[role=dialog] input[placeholder=词条名]', "测试梗一·桌面改")), true);
  assert.equal(await evaluate(clickSectionExpr("四维坐标")), true, "展开四维坐标节");
  try {
    await pollUntil(() => evaluate(hasSelectorExpr('button[aria-haspopup=listbox][aria-label=生命力分级]')), Boolean, 10000, "分级下拉可见");
  } catch (diagError) {
    console.error("P5 诊断 buttons=", JSON.stringify(await evaluate("(() => { " + DEEP + " const ds = __all('[role=dialog]').filter(d => !d.hasAttribute('data-yf-drawer-side')); const d = ds[ds.length - 1]; return d ? [...d.querySelectorAll('button')].map(b => ({ t: (b.textContent || '').slice(0, 24), exp: b.getAttribute('aria-expanded') })) : 'NO_DIALOG'; })()")));
    console.error("P5 诊断 selects=", JSON.stringify(await evaluate("(() => { " + DEEP + " const ds = __all('[role=dialog]').filter(d => !d.hasAttribute('data-yf-drawer-side')); const d = ds[ds.length - 1]; return d ? [...d.querySelectorAll('select')].map(s => s.getAttribute('aria-label')) : 'NO_DIALOG'; })()")));
    throw diagError;
  }
  assert.equal(await evaluate(pickSelectExpr("生命力分级")), "OPENED", "打开分级下拉");
  await pollUntil(() => evaluate(hasSelectorExpr("[role=listbox]")), Boolean, 10000, "分级菜单");
  assert.equal(await evaluate(pickOptionExpr("T2")), true, "选择 T2");
  assert.equal(await evaluate(dialogClickExpr("保存")), true, "保存");
  await pollUntil(() => evaluate(cardVisibleExpr("测试梗一·桌面改")), Boolean, 15000, "列表即时更新");
  await gotoRoute("/editor/" + novel.id);
  await openMemeTab(false);
  await pollUntil(() => evaluate(cardVisibleExpr("测试梗一·桌面改")), Boolean, 15000, "刷新后持久化");
  try {
    await pollUntil(() => evaluate(dialogCountExpr), (n) => n === 0, 10000, "P5 编辑弹窗完全退场");
  } catch (diagError) {
    console.error("P5 退场诊断=", JSON.stringify(await evaluate(diagDialogsExpr)));
    throw diagError;
  }
  pass("P5 梗编辑·桌面", { phrase: "测试梗一·桌面改", tier: "T2", persistedAfterReload: true });

  /* 桌面删除：取消仍在 → 确认消失 → 刷新不复现 → 计数同步 */
  assert.equal(await evaluate(cardActionExpr("测试梗二", "删除梗条目")), true, "点击删除");
  await pollUntil(() => evaluate("(() => { " + DEEP + " return __all('[role=dialog]').some(d => (d.textContent || '').includes('删除梗「测试梗二」')); })()"), Boolean, 10000, "删除确认弹窗");
  const confirmText = await evaluate(confirmTextExpr);
  assert.ok(confirmText.includes("章节引用"), "带引用数的条目确认文案必须提示引用");
  assert.equal(await evaluate(dialogClickExpr("取消")), true, "取消");
  try {
    await pollUntil(() => evaluate(dialogCountExpr), (n) => n === 0, 10000, "确认弹窗关闭");
  } catch (diagError) {
    console.error("P6 退场诊断=", JSON.stringify(await evaluate(diagDialogsExpr)));
    throw diagError;
  }
  assert.equal(await evaluate(cardVisibleExpr("测试梗二")), true, "取消后条目必须仍在");
  assert.equal(await evaluate(cardActionExpr("测试梗二", "删除梗条目")), true, "再次点击删除");
  await pollUntil(() => evaluate(dialogCountExpr), (n) => n >= 1, 10000, "删除确认弹窗（二次）");
  assert.equal(await evaluate(dialogClickExpr("删除条目")), true, "确认删除");
  await pollUntil(() => evaluate(cardVisibleExpr("测试梗二")), (v) => v === false, 15000, "条目立即消失");
  chips = await chipNumbers();
  assert.equal(chips["入库待埋"], 1, "删除后入库待埋计数 2→1");
  await gotoRoute("/editor/" + novel.id);
  await openMemeTab(false);
  await pollUntil(() => evaluate(cardVisibleExpr("测试梗一·桌面改")), Boolean, 15000, "刷新后列表就绪");
  assert.equal(await evaluate(cardVisibleExpr("测试梗二")), false, "刷新后不复活");
  pass("P6 梗删除·桌面", { cancelKept: true, confirmRemoved: true, persistedAfterReload: true, unplacedChip: "2→1" });

  /* ===== 阶段 7：梗库 · 移动 384×832 ===== */
  await setViewport(384, 832, true);
  await gotoRoute("/editor/" + novel.id);
  await pollUntil(() => evaluate(hasSelectorExpr('[aria-label=切换目录栏]')), Boolean, 20000, "移动端编辑器挂载");
  await openMemeTab(true);
  await pollUntil(() => evaluate(cardVisibleExpr("测试梗三")), Boolean, 15000, "移动端梗卡片");
  cards = await evaluate(cardButtonsExpr);
  assert.ok(cards.every((c) => c.edit && c.del), "移动端编辑/删除常驻可见");
  await assertNoOverflow("移动端页面", "html");
  await assertNoOverflow("移动端梗面板", "[data-yf-layout=memes]");
  const rowBoxes = await evaluate("(() => { " + DEEP + " return __all('[data-yf-layout=memes] li').map(li => ({ sw: li.scrollWidth, cw: li.clientWidth })); })()");
  assert.ok(rowBoxes.every((b) => b.sw <= b.cw), "卡片操作行不得横向溢出/折行挤压");
  pass("P7 梗库卡片·移动 384×832", { cards: cards.length, editDelVisible: true, rows: rowBoxes });

  /* 移动端编辑 */
  assert.equal(await evaluate(cardActionExpr("测试梗三", "编辑梗条目")), true);
  await pollUntil(() => evaluate(hasSelectorExpr('[role=dialog] input[placeholder=词条名]')), Boolean, 10000, "移动端编辑弹窗");
  const dlgBox = await evaluate(topDialogBoxExpr);
  assert.ok(dlgBox && dlgBox.sw <= dlgBox.cw, "移动端编辑弹窗不得横向溢出");
  assert.equal(await evaluate(setInputExpr('[role=dialog] input[placeholder=词条名]', "测试梗三·移动改")), true);
  assert.equal(await evaluate(clickSectionExpr("四维坐标")), true, "移动端展开四维坐标节");
  await pollUntil(() => evaluate(hasSelectorExpr('button[aria-haspopup=listbox][aria-label=生命力分级]')), Boolean, 10000, "移动端分级下拉可见");
  assert.equal(await evaluate(pickSelectExpr("生命力分级")), "OPENED", "移动端打开分级下拉");
  await pollUntil(() => evaluate(hasSelectorExpr("[role=listbox]")), Boolean, 10000, "移动端分级菜单");
  assert.equal(await evaluate(pickOptionExpr("T1")), true, "移动端选择 T1");
  assert.equal(await evaluate(dialogClickExpr("保存")), true);
  await pollUntil(() => evaluate(cardVisibleExpr("测试梗三·移动改")), Boolean, 15000, "移动端列表即时更新");
  await gotoRoute("/editor/" + novel.id);
  await openMemeTab(true);
  await pollUntil(() => evaluate(cardVisibleExpr("测试梗三·移动改")), Boolean, 15000, "移动端刷新后持久化");
  pass("P8 梗编辑·移动", { phrase: "测试梗三·移动改", tier: "T1", persistedAfterReload: true, dialog: dlgBox });

  /* 移动端删除 */
  assert.equal(await evaluate(cardActionExpr("测试梗四", "删除梗条目")), true);
  await pollUntil(() => evaluate(dialogCountExpr), (n) => n >= 1, 10000, "移动端删除确认");
  assert.equal(await evaluate(dialogClickExpr("取消")), true);
  await pollUntil(() => evaluate(dialogCountExpr), (n) => n === 0, 10000, "移动端取消关闭");
  assert.equal(await evaluate(cardVisibleExpr("测试梗四")), true, "移动端取消后仍在");
  assert.equal(await evaluate(cardActionExpr("测试梗四", "删除梗条目")), true);
  await pollUntil(() => evaluate(dialogCountExpr), (n) => n >= 1, 10000, "移动端二次确认");
  const mobileConfirmText = await evaluate(confirmTextExpr);
  assert.ok(mobileConfirmText.includes("防雷预警"), "带预警条目的确认文案必须提示防雷预警");
  assert.equal(await evaluate(dialogClickExpr("删除条目")), true);
  await pollUntil(() => evaluate(cardVisibleExpr("测试梗四")), (v) => v === false, 15000, "移动端条目消失");
  chips = await chipNumbers();
  assert.equal(chips["待回收"], 0, "移动端删除后待回收计数 1→0");
  await gotoRoute("/editor/" + novel.id);
  await openMemeTab(true);
  await pollUntil(() => evaluate(cardVisibleExpr("测试梗三·移动改")), Boolean, 15000, "移动端刷新就绪");
  assert.equal(await evaluate(cardVisibleExpr("测试梗四")), false, "移动端刷新后不复活");
  pass("P9 梗删除·移动", { cancelKept: true, confirmRemoved: true, persistedAfterReload: true, recallChip: "1→0" });

  /* ===== 阶段 10：全程健康 ===== */
  assert.deepEqual(pageErrors, [], "全程 0 未捕获页面异常");
  assert.deepEqual(badRequests, [], "全程 0 >=400 / 失败请求");
  pass("P10 全程健康", { pageErrors: 0, badRequests: 0 });

  console.log("[settings-memes-e2e] 实测数值对照表：");
  for (const row of results) console.log("PASS " + row.name + (row.detail ? " | " + JSON.stringify(row.detail) : ""));
  console.log("[settings-memes-e2e] ALL " + results.length + " CHECKS PASSED");
} catch (error) {
  console.error("[settings-memes-e2e] FAILED:", error && error.stack || error);
  if (pageErrors.length) console.error("页面异常：" + JSON.stringify(pageErrors.slice(0, 5)));
  if (badRequests.length) console.error("失败请求：" + JSON.stringify(badRequests.slice(0, 10)));
  process.exitCode = 1;
} finally {
  if (cdp) cdp.close();
  if (browser) browser.kill();
  if (server) await server.stop();
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* 清理失败不影响结论 */ }
}
