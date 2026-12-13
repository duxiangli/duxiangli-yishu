/**
 * Android 15（API 35）模拟器真机级验收流水线（adb + WebView DevTools CDP 硬断言）：
 * 1 顶底安全区/贴边/双倍留白/横向溢出；2 深浅色状态栏对比度与标志位；3 软键盘避让；
 * 4 返回手势三级优先级（边缘滑动 + keyevent 4）；5 单入口模型服务 + 本地写稿 + 强杀持久化。
 * 前置：node scripts/setup-android-avd.mjs 已 READY。运行：node scripts/verify-android-avd.mjs [apkPath]
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sdk = process.env.ANDROID_HOME ?? path.join(process.env.LOCALAPPDATA ?? "", "Android", "Sdk");
const adb = path.join(sdk, "platform-tools", "adb.exe");
const SERIAL = process.env.YANFIELD_AVD_SERIAL ?? "emulator-5554";
const APK = process.argv[2] ?? path.join(root, "mobile", "android", "app", "build", "outputs", "apk", "debug", "app-debug.apk");
const PKG = "com.yanfield.mobile";
const CDP_PORT = 9333;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-avd-verify-"));
process.on("unhandledRejection", (e) => { console.error("[verify-avd] unhandledRejection:", e); process.exitCode = 1; });
process.on("uncaughtException", (e) => { console.error("[verify-avd] uncaughtException:", e); process.exitCode = 1; });

function run(cmd, args, binary = false) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    const out = []; const err = [];
    child.stdout.on("data", (c) => out.push(c));
    child.stderr.on("data", (c) => err.push(c));
    child.on("exit", (code) => resolve({ code, out: binary ? Buffer.concat(out) : Buffer.concat(out).toString("utf8"), err: Buffer.concat(err).toString("utf8") }));
    child.on("error", reject);
  });
}
const adbRun = (args, binary = false) => run(adb, ["-s", SERIAL, ...args], binary);
const adbShell = (command) => adbRun(["shell", command]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function pollUntil(read, accept, ms, label) {
  const deadline = Date.now() + ms; let last;
  while (Date.now() < deadline) { try { last = await read(); if (accept(last)) return last; } catch { /* 瞬断重试 */ } await sleep(300); }
  throw new Error(label + " 超时（" + ms + "ms），最后状态：" + JSON.stringify(last));
}

/** 极简 CDP 客户端（Node >= 22 全局 WebSocket，与 stage4 同实现）。 */
let cdp = null;
async function connectCdp(wsUrl) {
  const socket = new WebSocket(wsUrl);
  const pending = new Map(); let nextId = 0; let closed = false;
  const failAll = (reason) => { closed = true; for (const entry of pending.values()) entry.reject(new Error(reason)); pending.clear(); };
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", () => reject(new Error("CDP 连接失败：" + wsUrl)), { once: true });
  });
  socket.addEventListener("close", () => failAll("CDP socket 已关闭（adb server 可能重启）"));
  socket.addEventListener("message", (event) => {
    let message; try { message = JSON.parse(String(event.data)); } catch { return; }
    if (typeof message.id === "number") {
      const entry = pending.get(message.id); if (!entry) return; pending.delete(message.id);
      if (message.error) entry.reject(new Error(entry.method + " 失败：" + message.error.message)); else entry.resolve(message.result);
    }
  });
  return {
    send(method, params = {}) {
      if (closed) return Promise.reject(new Error("CDP socket 已关闭"));
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { pending.delete(id); reject(new Error(method + " 超时（12s）")); }, 12000);
        pending.set(id, { resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); }, method });
        socket.send(JSON.stringify({ id, method, params }));
      });
    },
    close() { try { socket.close(); } catch { /* 已关闭 */ } },
  };
}

const shExpr = (body) => "(() => { const root = document.getElementById(\"root\"); const host = root && root.firstElementChild; const shadow = host ? host.shadowRoot : null; if (!shadow) return null; " + body + " })()";
const textExpr = shExpr("const m = shadow.querySelector(\".yf-app\"); return m ? m.innerText : \"\";");
const clickExpr = (label, last = false) => shExpr("const list = [...shadow.querySelectorAll(\"button, a, [role=button]\")].filter((b) => (b.innerText || \"\").includes(" + JSON.stringify(label) + ")); const btn = " + (last ? "list[list.length - 1]" : "list[0]") + "; if (!btn) return false; btn.click(); return true;");
const clickAriaExpr = (label) => shExpr("const el = shadow.querySelector(" + JSON.stringify("[aria-label=\"" + label + "\"]") + "); if (!el) return false; el.click(); return true;");
const rectExpr = (sel, portal = false) => shExpr("const el = shadow.querySelector(" + JSON.stringify((portal ? ".yf-portal " : "") + sel) + "); if (!el) return null; const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, height: r.height };");
const setValExpr = (sel, value, portal = false) => shExpr("const el = shadow.querySelector(" + JSON.stringify((portal ? ".yf-portal " : "") + sel) + "); if (!el) return false; const proto = el.tagName === \"TEXTAREA\" ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype; const setter = Object.getOwnPropertyDescriptor(proto, \"value\").set; setter.call(el, " + JSON.stringify(value) + "); el.dispatchEvent(new Event(\"input\", { bubbles: true })); el.focus(); return true;");
const tapExpr = (sel, portal = false) => shExpr("const el = shadow.querySelector(" + JSON.stringify((portal ? ".yf-portal " : "") + sel) + "); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + Math.min(r.height / 2, 20) };");
const varsExpr = "(() => { const s = getComputedStyle(document.documentElement); return { top: s.getPropertyValue(\"--yf-top-pad\").trim(), bottom: s.getPropertyValue(\"--yf-bottom-pad\").trim(), safeTop: s.getPropertyValue(\"--yf-safe-top\").trim() }; })()";
const insetsExpr = "(window.YFNativeInsets ? JSON.parse(window.YFNativeInsets.getInsetsJson()) : null)";
const vvExpr = "(() => { const v = window.visualViewport; return { h: v ? v.height : window.innerHeight, innerH: window.innerHeight }; })()";
const overflowExpr = shExpr("const m = shadow.querySelector(\".yf-app\"); return { sw: m.scrollWidth, cw: m.clientWidth };");
const toastExpr = shExpr("const t = shadow.querySelector(\".yf-portal [role=status]\"); return t ? t.innerText : \"\";");
const dialogOpenExpr = shExpr("return Boolean(shadow.querySelector(\".yf-portal [role=dialog]\"));");
const editableRectExpr = shExpr("const el = shadow.querySelector(\"[contenteditable=true], .prose-paper, textarea\"); if (!el) return null; const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom };");
const editableTextExpr = shExpr("const el = shadow.querySelector(\"[contenteditable=true]\"); return el ? (el.innerText || \"\") : \"\";");
const visibleEditableExpr = shExpr("const el = shadow.querySelector(\"[contenteditable=true]\"); if (!el) return null; const r = el.getBoundingClientRect(); return r.height > 0 ? { top: r.top, bottom: r.bottom } : null;");
const editorMarkerExpr = rectExpr("[aria-label=切换目录栏]");

async function rawEval(expression) {
  const result = await cdp.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error("页面求值失败：" + (result.exceptionDetails.exception?.description ?? result.exceptionDetails.text));
  return result.result.value;
}
async function evalPage(_cdp, expression) {
  try {
    return await rawEval(expression);
  } catch (error) {
    // CDP 瞬断（adb server 重启 / 模拟器崩溃等）：自愈后重连一次再求值。
    await recoverCdp();
    return await rawEval(expression);
  }
}
async function tap(_cdp, point) {
  try {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: point.x, y: point.y }] });
    await sleep(60);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  } catch {
    await recoverCdp();
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: point.x, y: point.y }] });
    await sleep(60);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  }
}

const emulatorExe = path.join(sdk, "emulator", "emulator.exe");
async function ensureEmulator() {
  const devices = await run(adb, ["devices"]);
  if (devices.out.includes(SERIAL + "\tdevice")) return;
  console.log("[verify-avd] emulator 不在运行，后台拉起并等 boot…");
  const child = spawn(emulatorExe, ["-avd", "yanfield_api35", "-no-window", "-no-audio", "-gpu", "swiftshader_indirect", "-no-snapshot", "-port", "5554"], { detached: true, stdio: "ignore", windowsHide: true });
  child.unref();
  await run(adb, ["-s", SERIAL, "wait-for-device"]);
  await pollUntil(async () => (await adbShell("getprop sys.boot_completed")).out.trim(), (v) => v === "1", 300000, "emulator boot");
  await adbShell("input keyevent 82");
  await adbShell("svc power stayon true");
  await adbShell("settings put system screen_off_timeout 2147483647");
}
async function recoverCdp() {
  await ensureEmulator();
  const pid = (await adbShell("pidof " + PKG)).out.trim();
  cdp = pid ? await attachWebView() : await launchApp();
}
async function attachWebView() {
  const pid = await pollUntil(async () => (await adbShell("pidof " + PKG)).out.trim(), Boolean, 30000, "app pid");
  const name = "webview_devtools_remote_" + pid;
  await adbRun(["forward", "--remove", "tcp:" + CDP_PORT]).catch(() => undefined);
  await adbRun(["forward", "tcp:" + CDP_PORT, "localabstract:" + name]);
  const page = await pollUntil(async () => {
    try {
      const targets = await (await fetch("http://127.0.0.1:" + CDP_PORT + "/json/list")).json();
      return targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl) ?? null;
    } catch { return null; }
  }, Boolean, 30000, "WebView page target");
  cdp = await connectCdp(page.webSocketDebuggerUrl);
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: "try { window.localStorage.setItem(\"yanfield:locale\", \"zh\"); if (!window.localStorage.getItem(\"yanfield:theme\")) window.localStorage.setItem(\"yanfield:theme\", \"light\"); } catch (e) {}" });
  // 注入只对后续导航生效：首帧文档已加载，强制 reload 让 locale/主题注入落地。
  await cdp.send("Page.reload").catch(() => undefined);
  return cdp;
}
async function launchApp() {
  await adbShell("am force-stop " + PKG);
  await adbShell("am start -n " + PKG + "/.MainActivity");
  const handle = await attachWebView();
  // 冷启动后等布局就绪（窗口非零尺寸），避免在 surface 未就绪时度量。
  await pollUntil(() => evalPage(handle, overflowExpr), (o) => o && o.cw > 0, 20000, "布局就绪");
  return handle;
}
const pidAlive = async () => ((await adbShell("pidof " + PKG)).out.trim().length > 0);

function samplePng(pngPath, points) {
  const script = "Add-Type -AssemblyName System.Drawing; $img = [System.Drawing.Image]::FromFile(" + JSON.stringify(pngPath) + "); " + points.map((p) => "$c = $img.GetPixel(" + p[0] + ", " + p[1] + "); Write-Output (" + JSON.stringify(p[0] + "," + p[1] + "=") + " + $c.R + \",\" + $c.G + \",\" + $c.B)").join("; ") + "; $img.Dispose()";
  const r = spawnSync("powershell", ["-NoProfile", "-Command", script], { encoding: "utf8" });
  const map = {};
  for (const line of String(r.stdout).split(/\r?\n/)) { const m = line.match(/^(\d+,\d+)=(\d+),(\d+),(\d+)$/); if (m) map[m[1]] = [Number(m[2]), Number(m[3]), Number(m[4])]; }
  return map;
}
const near = (a, b, tol = 10) => a && Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) <= tol && Math.abs(a[2] - b[2]) <= tol;
async function screencap() {
  const { out } = await adbRun(["exec-out", "screencap", "-p"], true);
  const p = path.join(tmpDir, "screen-" + Date.now() + ".png");
  fs.writeFileSync(p, out);
  return p;
}
async function lightFlag() {
  // API35 dumpsys 不暴露标志位：读原生接口记录的最近一次 setAppearanceLightStatusBars 值（同步链路），
  // 实际系统效果由状态栏像素网格的图标/背景对比度断言覆盖。
  try {
    return (await evalPage(cdp, "(window.YFNativeInsets && window.YFNativeInsets.getSystemBarsAppearance ? window.YFNativeInsets.getSystemBarsAppearance() : null)")) === "true";
  } catch { return null; }
}

const results = [];
const record = (name, ok, detail) => { results.push({ name, ok, detail }); console.log((ok ? "  ✓ " : "  ✗ ") + name + (detail ? " · " + detail : "")); };
const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];

async function main() {
  console.log("[verify-avd] APK=" + APK);
  await ensureEmulator();
  await adbShell("pm clear " + PKG);
  const installed = await adbRun(["install", "-r", "-d", APK]);
  if (installed.code !== 0 || !/Success/.test(installed.out)) throw new Error("安装失败：" + installed.out + installed.err);
  cdp = await launchApp();
  const first = await pollUntil(() => evalPage(cdp, textExpr), (t) => t && (t.includes("先本地离线使用") || t.includes("我的书架")), 30000, "首屏");
  if (first.includes("先本地离线使用")) await evalPage(cdp, clickExpr("先本地离线使用"));
  await pollUntil(() => evalPage(cdp, textExpr), (t) => t && (t.includes("我的书架") || t.includes("新建作品")), 20000, "书架挂载");

  /* ---- 5a 零输入建书 ---- */
  await evalPage(cdp, clickExpr("新建作品"));
  await pollUntil(() => evalPage(cdp, dialogOpenExpr), Boolean, 10000, "建书弹窗");
  await evalPage(cdp, setValExpr("input", "AVD 验收书", true));
  await evalPage(cdp, clickExpr("创建作品"));
  await pollUntil(() => evalPage(cdp, textExpr), (t) => t && t.includes("AVD 验收书"), 10000, "书已上架");
  record("5a 零输入建书", true, "AVD 验收书 已上架");

  /* ---- 1 安全区 sweep：library ---- */
  const insets = await pollUntil(() => evalPage(cdp, insetsExpr), (i) => i && i.top > 0 && i.bottom > 0, 15000, "原生 insets 就绪").catch(() => evalPage(cdp, insetsExpr));
  record("1a 原生 insets top>0/bottom>0", Boolean(insets && insets.top > 0 && insets.bottom > 0 && insets.nativePadding), JSON.stringify(insets));
  const densityOut = (await adbShell("wm density")).out;
  const scale = (Number((densityOut.match(/(\d+)/) || [0, 420])[1]) || 420) / 160;
  const measurePage = async (label, topSel) => {
    await pollUntil(() => evalPage(cdp, overflowExpr), (o) => o && o.cw > 0, 8000, label + " 布局就绪").catch(() => undefined);
    await sleep(400);
    const vars = await evalPage(cdp, varsExpr);
    const header = topSel ? await evalPage(cdp, rectExpr(topSel)) : ((await evalPage(cdp, rectExpr("header"))) || (await evalPage(cdp, rectExpr("h1"))));
    const overflow = await evalPage(cdp, overflowExpr);
    const ok = vars.top === "0px" && vars.safeTop === "0px" && header && header.height > 0 && header.top >= 0 && header.top <= 96 && overflow.sw <= overflow.cw;
    record("1b " + label + " 无贴边/无双倍/无横溢", ok, JSON.stringify({ vars, headerTop: header && header.top, sw: overflow.sw, cw: overflow.cw }));
    return { vars, header, overflow };
  };
  await measurePage("书架");

  /* ---- 5b 单入口 ---- */
  await evalPage(cdp, "(() => { sessionStorage.setItem(\"yanfield:dsh-path\", \"/settings\"); location.reload(); return true; })()");
  await pollUntil(() => evalPage(cdp, textExpr), (t) => t && t.includes("模型服务"), 20000, "设置页");
  await pollUntil(() => evalPage(cdp, shExpr("return [...shadow.querySelectorAll(\"button\")].filter((b) => (b.innerText || \"\").includes(\"新增模型档位\")).length;")), (n) => n >= 1, 10000, "网关卡片加载");
  const entryCount = await evalPage(cdp, shExpr("return [...shadow.querySelectorAll(\"button\")].filter((b) => (b.innerText || \"\").includes(\"新增模型档位\")).length;"));
  const settingsText = await evalPage(cdp, textExpr);
  record("5b 模型服务单入口/旧空态隐藏", entryCount === 1 && !settingsText.includes("还没有接入模型服务"), "entryCount=" + entryCount);
  await measurePage("设置");

  /* ---- 导航 novel → editor（堆栈用 UI 点击构建） ---- */
  await evalPage(cdp, "(() => { sessionStorage.setItem(\"yanfield:dsh-path\", \"/library\"); location.reload(); return true; })()");
  await pollUntil(() => evalPage(cdp, textExpr), (t) => t && t.includes("AVD 验收书"), 20000, "回书架");
  await evalPage(cdp, clickExpr("AVD 验收书"));
  await pollUntil(() => evalPage(cdp, textExpr), (t) => t && t.includes("AVD 验收书") && (t.includes("开始写作") || t.includes("继续写作") || t.includes("章节")), 15000, "书籍概览");
  await measurePage("书籍概览");
  let entered = false;
  for (const label of ["开始写作", "继续写作", "继续阅读"]) { if (await evalPage(cdp, clickExpr(label))) { entered = true; break; } }
  if (!entered) throw new Error("概览页没有写作入口按钮");
  await pollUntil(() => evalPage(cdp, editorMarkerExpr), (r) => r && r.height > 0, 15000, "编辑器挂载");
  await measurePage("编辑器", "[aria-label=切换目录栏]");

  /* ---- 5c 建章 + 写正文 ---- */
  let editable = await evalPage(cdp, visibleEditableExpr);
  if (!editable) {
    if (!(await evalPage(cdp, clickExpr("打开目录")))) await evalPage(cdp, clickAriaExpr("切换目录栏"));
    await pollUntil(() => evalPage(cdp, dialogOpenExpr), Boolean, 10000, "目录抽屉");
    await evalPage(cdp, clickExpr("新建章"));
    await pollUntil(() => evalPage(cdp, rectExpr("input", true)), (r) => r && r.height > 0, 10000, "建章对话框");
    await evalPage(cdp, setValExpr("input", "第一章 · 验收", true));
    await evalPage(cdp, clickExpr("创建"));
    editable = await pollUntil(() => evalPage(cdp, visibleEditableExpr), Boolean, 15000, "新章编辑器");
  }
  const point = await evalPage(cdp, tapExpr("[contenteditable=true]"));
  await tap(cdp, point);
  await sleep(400);
  await cdp.send("Input.insertText", { text: "第一段验收正文。" });
  await sleep(2500);
  const typed = await evalPage(cdp, editableTextExpr);
  record("5c 建章写正文", typed.includes("验收正文"), "len=" + typed.length);

  /* ---- 3 软键盘避让 ---- */
  const imeState = await pollUntil(async () => ({ insets: await evalPage(cdp, insetsExpr), vv: await evalPage(cdp, vvExpr), rect: await evalPage(cdp, visibleEditableExpr), dump: (await adbShell("dumpsys input_method")).out.includes("mInputShown=true") }), (s) => s.insets && s.insets.ime > 0 && s.dump, 10000, "软键盘弹起");
  record("3a 编辑器 ime>0 且输入区在键盘上方", imeState.rect.bottom <= imeState.vv.h + 1, JSON.stringify({ ime: imeState.insets.ime, rectBottom: imeState.rect.bottom, vvH: imeState.vv.h }));
  console.log("[step] hide editor keyboard");
  await adbShell("input keyevent 111");
  console.log("[step] keyevent111 sent");
  await pollUntil(async () => (await evalPage(cdp, insetsExpr)).ime, (v) => v === 0, 10000, "键盘收回");
  console.log("[step] keyboard hidden");
  await evalPage(cdp, "(() => { sessionStorage.setItem(\"yanfield:dsh-path\", \"/library\"); location.reload(); return true; })()");
  await pollUntil(() => evalPage(cdp, textExpr), (t) => t && t.includes("新建作品"), 15000, "回书架备弹窗键盘");
  await evalPage(cdp, clickExpr("新建作品"));
  await pollUntil(() => evalPage(cdp, dialogOpenExpr), Boolean, 10000, "建书弹窗二");
  const inputPoint = await evalPage(cdp, tapExpr("input", true));
  await tap(cdp, inputPoint);
  const dlgKb = await pollUntil(async () => ({ insets: await evalPage(cdp, insetsExpr), vv: await evalPage(cdp, vvExpr), input: await evalPage(cdp, rectExpr("input", true)), submit: await evalPage(cdp, rectExpr(".yf-portal button:last-of-type")) }), (s) => s.insets && s.insets.ime > 0, 10000, "弹窗键盘");
  record("3b 弹窗输入框/提交按钮在键盘上方", dlgKb.input.bottom <= dlgKb.vv.h + 1 && dlgKb.submit.bottom <= dlgKb.vv.h + 1, JSON.stringify({ ime: dlgKb.insets.ime, inputBottom: dlgKb.input.bottom, submitBottom: dlgKb.submit.bottom, vvH: dlgKb.vv.h }));
  await evalPage(cdp, clickExpr("取消"));
  console.log("[step] dialog cancelled");
  await adbShell("input keyevent 111");
  console.log("[step] dialog keyboard hidden");

  /* ---- 2 深浅色对比度 ---- */
  const stripY = Math.max(2, Math.round((insets.top * scale) / 2));
  const stripPoints = [];
  for (let x = 40; x <= 1040; x += 20) stripPoints.push([x, stripY]);
  const luma = (p) => (p[0] + p[1] + p[2]) / 3;
  const lightPng = await screencap();
  const lightPixels = samplePng(lightPng, stripPoints);
  const lightVals = Object.values(lightPixels);
  const lightBg = lightPixels["540," + stripY];
  const lightMin = Math.min(...lightVals.map(luma));
  const lightFlagVal = await lightFlag();
  record("2a 浅色状态栏背景同步+深色图标", near(lightBg, hex("#fbf8f1")) && lightMin < 120 && lightFlagVal === true, JSON.stringify({ bg: lightBg, iconMinLuma: Math.round(lightMin), lightFlag: lightFlagVal }));
  await evalPage(cdp, "(() => { localStorage.setItem(\"yanfield:theme\", \"dark\"); location.reload(); return true; })()");
  await pollUntil(() => evalPage(cdp, textExpr), (t) => t && t.includes("新建作品"), 15000, "深色重载");
  await sleep(600);
  const darkPng = await screencap();
  const darkPixels = samplePng(darkPng, stripPoints);
  const darkVals = Object.values(darkPixels);
  const darkBg = darkPixels["540," + stripY];
  const darkMax = Math.max(...darkVals.map(luma));
  const darkFlagVal = await lightFlag();
  record("2b 深色状态栏背景同步+浅色图标", near(darkBg, hex("#1b1e23")) && darkMax > 140 && darkFlagVal === false, JSON.stringify({ bg: darkBg, iconMaxLuma: Math.round(darkMax), lightFlag: darkFlagVal }));
  await evalPage(cdp, "(() => { localStorage.setItem(\"yanfield:theme\", \"light\"); location.reload(); return true; })()");
  await pollUntil(() => evalPage(cdp, textExpr), (t) => t && t.includes("AVD 验收书"), 15000, "浅色回书架");

  /* ---- 4 返回三级优先级（堆栈：书架→概览→编辑器→抽屉） ---- */
  await evalPage(cdp, clickExpr("AVD 验收书"));
  await pollUntil(() => evalPage(cdp, textExpr), (t) => t && (t.includes("开始写作") || t.includes("继续写作")), 15000, "概览二");
  for (const label of ["开始写作", "继续写作", "继续阅读"]) { if (await evalPage(cdp, clickExpr(label))) break; }
  await pollUntil(() => evalPage(cdp, editorMarkerExpr), (r) => r && r.height > 0, 15000, "编辑器二");
  await evalPage(cdp, clickAriaExpr("切换目录栏"));
  await pollUntil(() => evalPage(cdp, dialogOpenExpr), Boolean, 10000, "抽屉打开");
  const swipeBack = () => adbShell("input swipe 2 1170 480 1170 120");
  await swipeBack();
  const afterDrawer = await pollUntil(async () => ({ dlg: await evalPage(cdp, dialogOpenExpr), ed: await evalPage(cdp, editableRectExpr) }), (s) => !s.dlg, 8000, "关抽屉");
  record("4a 边缘手势先关浮层", Boolean(afterDrawer.ed), "drawerClosed=true");
  await swipeBack();
  await pollUntil(() => evalPage(cdp, textExpr), (t) => t && (t.includes("开始写作") || t.includes("继续写作")) && !t.includes("切换目录栏"), 8000, "回概览");
  record("4b 再返回回上一页(概览)", true, "swipe");
  await adbShell("input keyevent 4");
  await pollUntil(() => evalPage(cdp, textExpr), (t) => t && t.includes("我的书架"), 8000, "回书架");
  record("4c keyevent4 回书架", true, "");
  await adbShell("input keyevent 4");
  const toast1 = await pollUntil(() => evalPage(cdp, toastExpr), (t) => t && t.includes("再按一次返回键退出"), 8000, "根页首次返回 Toast");
  // Toast 能渲染即证明进程存活；立即二次返回，避免 adb 往返吃掉 2 秒确认窗口。
  await adbShell("input keyevent 4");
  record("4d 根页首次返回弹 Toast 且进程存活", Boolean(toast1), toast1.slice(0, 40));
  // exitApp 只 finish Activity，进程可能缓存存活：以窗口焦点离开 App 判定退出。
  const focusedPkg = async () => (((await adbShell("dumpsys window")).out.match(/mCurrentFocus=Window\{[^}]*\s([^\s/]+)\//) || [])[1] ?? "");
  await pollUntil(async () => (await focusedPkg()) !== PKG, Boolean, 8000, "二次返回退出");
  record("4e 2 秒内二次返回才退出", true, "focus left app");

  /* ---- 5d 强杀重开持久化 ---- */
  cdp = await launchApp();
  await pollUntil(() => evalPage(cdp, textExpr), (t) => t && t.includes("AVD 验收书"), 30000, "重开书架");
  await evalPage(cdp, clickExpr("AVD 验收书"));
  await pollUntil(() => evalPage(cdp, textExpr), (t) => t && (t.includes("开始写作") || t.includes("继续写作")), 15000, "重开概览");
  for (const label of ["开始写作", "继续写作", "继续阅读"]) { if (await evalPage(cdp, clickExpr(label))) break; }
  const persisted = await pollUntil(() => evalPage(cdp, editableTextExpr), (t) => t && t.includes("验收正文"), 15000, "正文持久化");
  record("5d 强杀重开数据保留", true, "len=" + persisted.length);
  cdp.close();

  const failed = results.filter((r) => !r.ok);
  console.log("\n[verify-avd] 实测数值对照表：");
  for (const r of results) console.log((r.ok ? "PASS " : "FAIL ") + r.name + " | " + (r.detail ?? ""));
  console.log("[verify-avd] " + (failed.length === 0 ? "ALL " + results.length + " CHECKS PASSED" : failed.length + " FAILED"));
  process.exitCode = failed.length === 0 ? 0 : 1;
}

main().catch((error) => { console.error("[verify-avd] FAILED:", error); process.exitCode = 1; });
