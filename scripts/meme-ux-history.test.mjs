/**
 * M-2 自动化验收测试：
 * - Group 1: 过期热梗归档留存（非硬删除）、tab=history 检索与一键恢复；
 * - Group 2: GET /api/memes/history + POST /api/memes/history/pull (catalog 批量选入去重 + 401 鉴权)；
 * - Group 3: remote_archive 按日期模板拉取（preview + commit）与 SSRF 私网拦截；
 * - Group 4: 真实 Headless Chromium (Electron) 240px 窄侧栏 / 390px / 1440px 布局防挤压、
 *            零横向溢出、三页签切换、Portal 详情浮卡、历史梗勾选导入与 0 console.error / 0 pageerror。
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import electronPath from "electron";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = await mkdtemp(path.join(tmpdir(), "yanfield-m2-ux-history-"));
const dbPath = path.join(dir, "yanfield.db");

// 1. Local mock server for live feed & date-templated remote archive
let archiveHits = [];
const mockServer = http.createServer((req, res) => {
  const url = new URL(req.url || "/", "http://127.0.0.1");
  if (url.pathname === "/live-bili") {
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(
      JSON.stringify({
        code: 0,
        list: [
          {
            keyword: "这是一条专门测试超窄侧栏绝对不能被挤压成竖排一两个字的爆款热梗标题",
            show_name: "这是一条专门测试超窄侧栏绝对不能被挤压成竖排一两个字的爆款热梗标题",
            hot_id: 9001,
            icon: "",
          },
          {
            keyword: "过期归档测试热梗一号",
            show_name: "过期归档测试热梗一号",
            hot_id: 8002,
            icon: "",
          },
        ],
      }),
    );
    return;
  }

  const archiveMatch = url.pathname.match(/^\/archive\/(\d{4})\/(\d{2})\/(\d{4}-\d{2}-\d{2})\.json$/);
  if (archiveMatch) {
    archiveHits.push(url.pathname);
    const [, year, month, date] = archiveMatch;
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(
      JSON.stringify({
        items: [
          {
            title: `历史归档测试梗(${date})`,
            summary: `拉取自 ${year} 年 ${month} 月归档快照的经典热点`,
            heat: 95000,
            tags: ["历史快照", `${year}-${month}`],
          },
          {
            title: "另一条日期归档备用梗",
            summary: "第二条远程历史归档条目",
            heat: 62000,
            tags: ["往期热搜"],
          },
        ],
      }),
    );
    return;
  }

  res.writeHead(404);
  res.end("not found");
});

await new Promise((resolve) => mockServer.listen(0, "127.0.0.1", resolve));
const mockPort = mockServer.address().port;
const mockBase = `http://127.0.0.1:${mockPort}`;

// 2. Start standalone server on isolated dbPath
const serverProc = spawn(process.execPath, [path.join(root, "dist/standalone/server.mjs")], {
  env: {
    ...process.env,
    YANFIELD_DB_PATH: dbPath,
    YANFIELD_PORT: "0",
    DEEPSEEK_API_KEY: "",
    YANFIELD_ALLOW_LOCAL_FEED_FOR_TEST: "1",
  },
  stdio: ["ignore", "pipe", "pipe"],
});

let serverOut = "";
let serverErr = "";
serverProc.stdout.on("data", (d) => { serverOut += String(d); });
serverProc.stderr.on("data", (d) => { serverErr += String(d); });

async function stopProc(child) {
  if (!child || child.exitCode !== null) return;
  child.kill();
  await new Promise((resolve) => {
    const t = setTimeout(resolve, 3000);
    child.once("exit", () => { clearTimeout(t); resolve(); });
  });
}

let browserProc = null;
let failed = true;

try {
  const ready = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`standalone timeout\n${serverOut}\n${serverErr}`)), 30000);
    const check = () => {
      for (const line of serverOut.split(/\r?\n/)) {
        try {
          const parsed = JSON.parse(line);
          if (parsed.event === "yanfield-standalone-ready") {
            clearTimeout(timer);
            resolve(parsed);
            return;
          }
        } catch {
          /* ignore */
        }
      }
    };
    serverProc.stdout.on("data", check);
    check();
  });

  const baseUrl = ready.url;
  const token = ready.token;
  const authHeaders = { "x-yanfield-token": token, "Content-Type": "application/json" };

  async function api(routePath, init = {}) {
    const res = await fetch(`${baseUrl}/yanfield${routePath}`, {
      ...init,
      headers: { ...authHeaders, ...(init.headers || {}) },
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* ignore */ }
    return { status: res.status, json, rawText: text };
  }

  // ---------------------------------------------------------------------------
  // Group 2a: 401 auth guard on new history endpoints
  // ---------------------------------------------------------------------------
  const unauthHistory = await fetch(`${baseUrl}/yanfield/api/memes/history`);
  assert.equal(unauthHistory.status, 401, "Unauthenticated GET /api/memes/history must return 401");
  const unauthPull = await fetch(`${baseUrl}/yanfield/api/memes/history/pull`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mode: "catalog", catalogIds: ["hist_2010s_zhenxiang"] }),
  });
  assert.equal(unauthPull.status, 401, "Unauthenticated POST /api/memes/history/pull must return 401");

  // ---------------------------------------------------------------------------
  // Group 1: Expired synced meme -> lifecycle='archived' (NOT deleted), queryable in tab=history, restorable
  // ---------------------------------------------------------------------------
  // Point only builtin_bilibili to local mock, disable other builtins
  for (const id of ["builtin_weibo", "builtin_zhihu", "builtin_douyin", "builtin_tieba"]) {
    await api("/api/memes/sources", { method: "PATCH", body: JSON.stringify({ sourceId: id, enabled: false }) });
  }
  await api("/api/memes/sources", {
    method: "PATCH",
    body: JSON.stringify({
      sourceId: "builtin_bilibili",
      enabled: true,
      primaryUrl: `${mockBase}/live-bili`,
    }),
  });

  const syncRes = await api("/api/memes/sync", { method: "POST", body: JSON.stringify({ mode: "manual" }) });
  assert.equal(syncRes.status, 200);
  assert.ok(syncRes.json.inserted >= 2);

  const liveBefore = await api("/api/memes?tab=live");
  const expTarget = liveBefore.json.items.find((m) => m.phrase === "过期归档测试热梗一号");
  assert.ok(expTarget, "Expected synced meme before aging");

  // Age ONLY expTarget to 10 days ago on disk, then re-sync with disabled bilibili (so expTarget isn't refreshed)
  const liveStatePath = path.join(dir, "memes-live-sync.json");
  const stateJson = JSON.parse(await readFile(liveStatePath, "utf8"));
  stateJson.memeMeta[expTarget.id].lastSeenAt = new Date(Date.now() - 10 * 86_400_000).toISOString();
  await writeFile(liveStatePath, JSON.stringify(stateJson, null, 2));

  await api("/api/memes/sources", { method: "PATCH", body: JSON.stringify({ sourceId: "builtin_bilibili", enabled: false }) });
  const archiveSync = await api("/api/memes/sync", { method: "POST", body: JSON.stringify({ mode: "manual" }) });
  assert.equal(archiveSync.status, 200);
  assert.equal(archiveSync.json.archived, 1, "Expired synced meme must be archived instead of deleted");

  const liveAfter = await api("/api/memes?tab=live");
  assert.equal(
    liveAfter.json.items.some((m) => m.id === expTarget.id),
    false,
    "Archived meme must not appear in tab=live",
  );

  const historyTab = await api("/api/memes?tab=history");
  const archivedItem = historyTab.json.items.find((m) => m.id === expTarget.id);
  assert.ok(archivedItem, "Archived meme MUST remain queryable in tab=history");
  assert.equal(archivedItem.lifecycle, "archived");
  assert.equal(archivedItem.enabled, false);

  // One-click restore via PATCH /api/memes/:id { lifecycle: "active" }
  const restoreRes = await api(`/api/memes/${expTarget.id}`, {
    method: "PATCH",
    body: JSON.stringify({ lifecycle: "active" }),
  });
  assert.equal(restoreRes.status, 200);
  assert.equal(restoreRes.json.lifecycle, "active");
  assert.equal(restoreRes.json.enabled, true);

  const enabledAfterRestore = await api("/api/memes?tab=enabled");
  assert.ok(
    enabledAfterRestore.json.items.some((m) => m.id === expTarget.id),
    "Restored meme must appear in tab=enabled",
  );
  console.log("[meme-ux-history] Group 1 passed (retention -> archived, tab=history query, one-click restore)");

  // ---------------------------------------------------------------------------
  // Group 2b: GET /api/memes/history + POST /api/memes/history/pull (catalog dedupe)
  // ---------------------------------------------------------------------------
  const histBrowse = await api("/api/memes/history");
  assert.equal(histBrowse.status, 200);
  const groups = new Set(histBrowse.json.catalogItems.map((i) => i.group));
  for (const g of ["internet_2010s", "trending_2020_2025", "ancient_idiom", "webnovel_trope"]) {
    assert.ok(groups.has(g), `Built-in history catalog must include group ${g}`);
  }

  const pullCatalog1 = await api("/api/memes/history/pull", {
    method: "POST",
    body: JSON.stringify({
      mode: "catalog",
      catalogIds: ["hist_2010s_zhenxiang", "hist_idiom_moxuyou", "hist_trope_kongburusi"],
    }),
  });
  assert.equal(pullCatalog1.status, 200);
  assert.equal(pullCatalog1.json.inserted, 3);
  assert.equal(pullCatalog1.json.items.every((m) => m.source === "history_catalog" && m.enabled === true), true);

  // Dedupe on repeat import
  const pullCatalog2 = await api("/api/memes/history/pull", {
    method: "POST",
    body: JSON.stringify({
      mode: "catalog",
      catalogIds: ["hist_2010s_zhenxiang", "hist_idiom_moxuyou"],
    }),
  });
  assert.equal(pullCatalog2.status, 200);
  assert.equal(pullCatalog2.json.inserted, 0);
  assert.equal(pullCatalog2.json.skipped, 2);

  const histBrowseAfter = await api("/api/memes/history?q=真香");
  assert.equal(histBrowseAfter.json.catalogItems[0]?.alreadyImported, true);
  console.log("[meme-ux-history] Group 2 passed (401 auth + 4-group offline catalog + deduped batch import)");

  // ---------------------------------------------------------------------------
  // Group 3: Remote date-archive pull + SSRF private IP rejection
  // ---------------------------------------------------------------------------
  const badArchive1 = await api("/api/memes/sources", {
    method: "PATCH",
    body: JSON.stringify({ sourceId: "builtin_bilibili", historyArchiveUrl: "https://10.0.0.1/archive/{date}.json" }),
  });
  assert.equal(badArchive1.status, 400, "Private IP historyArchiveUrl must be blocked");

  const badArchive2 = await api("/api/memes/sources", {
    method: "PATCH",
    body: JSON.stringify({ sourceId: "builtin_bilibili", historyArchiveUrl: "https://169.254.169.254/latest/{date}.json" }),
  });
  assert.equal(badArchive2.status, 400, "Cloud metadata historyArchiveUrl must be blocked");

  const customArchiveSrc = await api("/api/memes/sources", {
    method: "POST",
    body: JSON.stringify({
      name: "本地历史归档源",
      kind: "custom_json",
      primaryUrl: `${mockBase}/live-bili`,
      historyArchiveUrl: `${mockBase}/archive/{year}/{month}/{date}.json`,
    }),
  });
  assert.equal(customArchiveSrc.status, 201);
  const archiveSourceId = customArchiveSrc.json.source.id;

  const previewRes = await api("/api/memes/history/pull", {
    method: "POST",
    body: JSON.stringify({
      mode: "remote_archive",
      sourceId: archiveSourceId,
      date: "2025-11-15",
      previewOnly: true,
    }),
  });
  assert.equal(previewRes.status, 200);
  assert.equal(previewRes.json.previewItems.length, 2);
  assert.ok(archiveHits.includes("/archive/2025/11/2025-11-15.json"));

  const commitRes = await api("/api/memes/history/pull", {
    method: "POST",
    body: JSON.stringify({
      mode: "remote_archive",
      sourceId: archiveSourceId,
      date: "2025-11-15",
      selectedTitles: ["历史归档测试梗(2025-11-15)"],
    }),
  });
  assert.equal(commitRes.status, 200);
  assert.equal(commitRes.json.inserted, 1);
  assert.equal(commitRes.json.items[0].era, "2025-11");
  assert.equal(commitRes.json.items[0].firstSeenDate, "2025-11-15");
  console.log("[meme-ux-history] Group 3 passed (SSRF guard + {year}/{month}/{date} remote archive preview & commit)");

  // ---------------------------------------------------------------------------
  // Group 4: Real Headless Chromium (Electron) narrow-sidebar (240px / 390px / 1440px) layout & UX assertions
  // ---------------------------------------------------------------------------
  // Enable memes feature and seed a novel + chapter so the editor & MemePanel open immediately
  await api("/api/settings", { method: "PATCH", body: JSON.stringify({ memes: { enabled: true } }) });
  const novelRes = await api("/api/novels", {
    method: "POST",
    body: JSON.stringify({ title: "M-2 窄侧栏热梗验收书", synopsis: "自动化界面验证" }),
  });
  assert.equal(novelRes.status, 201);
  const novelId = novelRes.json.id;
  const chRes = await api("/api/chapters", {
    method: "POST",
    body: JSON.stringify({ novelId, title: "第一章 窄栏测试", content: "<p>正文初始化。</p>" }),
  });
  assert.equal(chRes.status, 201);

  const runnerScriptPath = path.join(dir, "m2-electron-runner.cjs");
  const electronProfile = path.join(dir, "electron-profile");
  const runnerSource = `
const { app, BrowserWindow, session } = require("electron");

const targetUrl = process.env.M2_TARGET_URL;
const novelUrl = process.env.M2_NOVEL_URL;
const profile = process.env.M2_PROFILE;
if (profile) app.setPath("userData", profile);
app.commandLine.appendSwitch("lang", "zh-CN");
app.disableHardwareAcceleration();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.whenReady().then(async () => {
  const externalRequests = [];
  const consoleErrors = [];
  const pageErrors = [];
  const win = new BrowserWindow({
    show: false,
    width: 1440,
    height: 900,
    useContentSize: true,
    enableLargerThanScreen: true,
    frame: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, offscreen: true },
  });

  session.defaultSession.webRequest.onBeforeRequest({ urls: ["http://*/*", "https://*/*"] }, (details, cb) => {
    try {
      const h = new URL(details.url).hostname;
      if (h === "127.0.0.1" || h === "localhost" || h === "[::1]" || h === "::1") return cb({ cancel: false });
      externalRequests.push(details.url);
      return cb({ cancel: true });
    } catch { return cb({ cancel: false }); }
  });

  win.webContents.on("page-error", (_e, err) => pageErrors.push(err.message));
  win.webContents.on("console-message", (_e, level, message) => {
    if (level >= 3) consoleErrors.push(message);
  });

  const evalJs = (code) => win.webContents.executeJavaScript(code, true);

  async function waitFor(fnCode, timeoutMs = 15000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const val = await evalJs(fnCode);
      if (val) return val;
      await sleep(120);
    }
    throw new Error("waitFor timeout: " + fnCode.slice(0, 120));
  }

  try {
    // Authenticate session cookie via authUrl, dismiss onboarding if shown, open novel & MemePanel
    await win.loadURL(targetUrl);
    await sleep(700);
    await evalJs(\`(() => {
      function all(root = document, out = []) { for (const el of root.querySelectorAll('*')) { out.push(el); if (el.shadowRoot) all(el.shadowRoot, out); } return out; }
      const skip = all().find((el) => el.tagName === "BUTTON" && ((el.textContent || "").includes("跳过，稍后配置") || (el.textContent || "").includes("Skip for now")));
      if (skip) skip.click();
    })()\`);
    await sleep(400);
    // Open our seeded novel by clicking its title card, then click "打开编辑器"
    await waitFor(\`(() => {
      function all(root = document, out = []) { for (const el of root.querySelectorAll('*')) { out.push(el); if (el.shadowRoot) all(el.shadowRoot, out); } return out; }
      const target = all().find((el) => el.tagName === "A" && (el.textContent || "").includes("M-2 窄侧栏热梗验收书"));
      if (target) { target.click(); return true; }
      return false;
    })()\`);
    await sleep(400);
    await waitFor(\`(() => {
      function all(root = document, out = []) { for (const el of root.querySelectorAll('*')) { out.push(el); if (el.shadowRoot) all(el.shadowRoot, out); } return out; }
      const editorLink = all().find((el) => el.tagName === "A" && ((el.textContent || "").includes("打开编辑器") || (el.textContent || "").includes("Open editor")));
      if (editorLink) { editorLink.click(); return true; }
      return false;
    })()\`);
    await sleep(600);

    // Wait for editor shell and open MemePanel via dock button (aria-label / title / text containing 热梗)
    await waitFor(\`(() => {
      function all(root = document, out = []) { for (const el of root.querySelectorAll('*')) { out.push(el); if (el.shadowRoot) all(el.shadowRoot, out); } return out; }
      const existing = all().find((el) => el.getAttribute && el.getAttribute("data-yf-layout") === "memes");
      if (existing) return true;
      const btns = all().filter((el) => el.tagName === "BUTTON");
      const memeBtn = btns.find((b) => (b.getAttribute("aria-label") || b.getAttribute("title") || b.textContent || "").includes("热梗"));
      if (memeBtn) { memeBtn.click(); return true; }
      return false;
    })()\`);

    await waitFor(\`(() => {
      function all(root = document, out = []) { for (const el of root.querySelectorAll('*')) { out.push(el); if (el.shadowRoot) all(el.shadowRoot, out); } return out; }
      const panel = all().find((el) => el.getAttribute && el.getAttribute("data-yf-layout") === "memes");
      return Boolean(panel && panel.querySelector("[data-meme-title]"));
    })()\`);

    async function measureAt(label, viewportW, viewportH, forceSidebar240) {
      win.setContentSize(viewportW, viewportH);
      await sleep(300);
      await evalJs(\`(() => {
        function all(root = document, out = []) { for (const el of root.querySelectorAll('*')) { out.push(el); if (el.shadowRoot) all(el.shadowRoot, out); } return out; }
        const existing = all().find((el) => el.getAttribute && el.getAttribute("data-yf-layout") === "memes");
        if (existing) return;
        const tocBtn = all().find((el) => el.tagName === "BUTTON" && el.getAttribute("aria-label") === "切换目录栏");
        if (tocBtn) tocBtn.click();
      })()\`);
      await sleep(250);
      await evalJs(\`(() => {
        function all(root = document, out = []) { for (const el of root.querySelectorAll('*')) { out.push(el); if (el.shadowRoot) all(el.shadowRoot, out); } return out; }
        const existing = all().find((el) => el.getAttribute && el.getAttribute("data-yf-layout") === "memes");
        if (existing) return;
        const btn = all().find((el) => el.tagName === "BUTTON" && (el.getAttribute("aria-label") || el.getAttribute("title") || el.textContent || "").includes("热梗"));
        if (btn) btn.click();
      })()\`);
      await sleep(300);
      return evalJs(\`(() => {
        function all(root = document, out = []) { for (const el of root.querySelectorAll('*')) { out.push(el); if (el.shadowRoot) all(el.shadowRoot, out); } return out; }
        const panel = all().find((el) => el.getAttribute && el.getAttribute("data-yf-layout") === "memes");
        if (!panel) return { ok: false, label: \${JSON.stringify(label)}, reason: "no panel" };
        const host = panel.parentElement;
        const prevW = host ? host.style.width : "";
        const prevMinW = host ? host.style.minWidth : "";
        const prevMaxW = host ? host.style.maxWidth : "";
        if (\${forceSidebar240 ? "true" : "false"} && host) {
          host.style.width = "240px";
          host.style.minWidth = "240px";
          host.style.maxWidth = "240px";
        }
        panel.getBoundingClientRect();
        const titles = [...panel.querySelectorAll('[data-meme-title]')].map((el) => {
          const r = el.getBoundingClientRect();
          return { text: (el.textContent || "").trim().slice(0, 20), width: Math.round(r.width), height: Math.round(r.height) };
        });
        const overflow = panel.scrollWidth > panel.clientWidth + 1;
        const panelWidth = Math.round(panel.getBoundingClientRect().width);
        const scrollWidth = panel.scrollWidth;
        const clientWidth = panel.clientWidth;
        if (\${forceSidebar240 ? "true" : "false"} && host) {
          host.style.width = prevW;
          host.style.minWidth = prevMinW;
          host.style.maxWidth = prevMaxW;
        }
        return { ok: true, label: \${JSON.stringify(label)}, panelWidth, scrollWidth, clientWidth, overflow, titles };
      })()\`);
    }

    const m1440 = await measureAt("1440px", 1440, 900, false);
    const m240 = await measureAt("240px-sidebar", 1440, 900, true);
    const m390 = await measureAt("390px-mobile", 390, 844, false);

    // Restore 1440x900 for interactive tab/detail/history import assertions
    win.setContentSize(1440, 900);
    await sleep(200);

    // Open Portal detail popover on first meme title
    await evalJs(\`(() => {
      function all(root = document, out = []) { for (const el of root.querySelectorAll('*')) { out.push(el); if (el.shadowRoot) all(el.shadowRoot, out); } return out; }
      const panel = all().find((el) => el.getAttribute && el.getAttribute("data-yf-layout") === "memes");
      panel?.querySelector('[data-meme-title]')?.click();
    })()\`);
    const detailOpened = await waitFor(\`(() => {
      function all(root = document, out = []) { for (const el of root.querySelectorAll('*')) { out.push(el); if (el.shadowRoot) all(el.shadowRoot, out); } return out; }
      return Boolean(all().find((el) => el.getAttribute && el.getAttribute("data-meme-detail-popover") === "true"));
    })()\`);
    await evalJs(\`(() => {
      function all(root = document, out = []) { for (const el of root.querySelectorAll('*')) { out.push(el); if (el.shadowRoot) all(el.shadowRoot, out); } return out; }
      const pop = all().find((el) => el.getAttribute && el.getAttribute("data-meme-detail-popover") === "true");
      pop?.click();
    })()\`);
    await sleep(150);

    // Switch to History tab -> verify catalog cards -> check one unimported item -> click bottom confirm bar
    await evalJs(\`(() => {
      function all(root = document, out = []) { for (const el of root.querySelectorAll('*')) { out.push(el); if (el.shadowRoot) all(el.shadowRoot, out); } return out; }
      const tab = all().find((el) => el.getAttribute && el.getAttribute("data-meme-tab") === "history");
      tab?.click();
    })()\`);
    await waitFor(\`(() => {
      function all(root = document, out = []) { for (const el of root.querySelectorAll('*')) { out.push(el); if (el.shadowRoot) all(el.shadowRoot, out); } return out; }
      const panel = all().find((el) => el.getAttribute && el.getAttribute("data-yf-layout") === "memes");
      return Boolean(panel && panel.querySelector('[data-meme-card^="hist_"]'));
    })()\`);

    const importedTitle = await evalJs(\`(() => {
      function all(root = document, out = []) { for (const el of root.querySelectorAll('*')) { out.push(el); if (el.shadowRoot) all(el.shadowRoot, out); } return out; }
      const panel = all().find((el) => el.getAttribute && el.getAttribute("data-yf-layout") === "memes");
      const cards = [...(panel?.querySelectorAll('[data-meme-card^="hist_"]') || [])];
      for (const card of cards) {
        const cb = card.querySelector('input[type="checkbox"]');
        if (cb && !cb.disabled) {
          cb.click();
          return card.querySelector('[data-meme-title]')?.textContent?.trim() || "";
        }
      }
      return "";
    })()\`);
    await sleep(150);

    await evalJs(\`(() => {
      function all(root = document, out = []) { for (const el of root.querySelectorAll('*')) { out.push(el); if (el.shadowRoot) all(el.shadowRoot, out); } return out; }
      const panel = all().find((el) => el.getAttribute && el.getAttribute("data-yf-layout") === "memes");
      const btns = [...(panel?.querySelectorAll('button') || [])];
      const confirm = btns.find((b) => (b.textContent || "").includes("加入本书并启用"));
      if (confirm) confirm.click();
    })()\`);
    await sleep(400);

    // Switch to Enabled tab and verify newly imported history meme is visible
    await evalJs(\`(() => {
      function all(root = document, out = []) { for (const el of root.querySelectorAll('*')) { out.push(el); if (el.shadowRoot) all(el.shadowRoot, out); } return out; }
      const tab = all().find((el) => el.getAttribute && el.getAttribute("data-meme-tab") === "enabled");
      tab?.click();
    })()\`);
    const foundInEnabled = await waitFor(\`(() => {
      function all(root = document, out = []) { for (const el of root.querySelectorAll('*')) { out.push(el); if (el.shadowRoot) all(el.shadowRoot, out); } return out; }
      const panel = all().find((el) => el.getAttribute && el.getAttribute("data-yf-layout") === "memes");
      const titles = [...(panel?.querySelectorAll('[data-meme-title]') || [])].map((el) => (el.textContent || "").trim());
      return titles.some((t) => t.includes(\${JSON.stringify(importedTitle)}));
    })()\`);

    console.log(JSON.stringify({
      event: "m2-ux-result",
      ok: true,
      m1440,
      m240,
      m390,
      detailOpened,
      importedTitle,
      foundInEnabled,
      externalRequests,
      consoleErrors,
      pageErrors,
    }));
    app.exit(0);
  } catch (err) {
    console.log(JSON.stringify({
      event: "m2-ux-result",
      ok: false,
      error: err instanceof Error ? (err.stack || err.message) : String(err),
      externalRequests,
      consoleErrors,
      pageErrors,
    }));
    app.exit(1);
  }
});
`;
  await writeFile(runnerScriptPath, runnerSource, "utf8");

  browserProc = spawn(electronPath, [runnerScriptPath], {
    env: {
      ...process.env,
      DEEPSEEK_API_KEY: "",
      M2_TARGET_URL: ready.authUrl || ready.url,
      M2_NOVEL_URL: `${ready.url}/yanfield/novels/${novelId}`,
      M2_PROFILE: electronProfile,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let bOut = "";
  let bErr = "";
  browserProc.stdout.on("data", (d) => { bOut += String(d); });
  browserProc.stderr.on("data", (d) => { bErr += String(d); });

  const bCode = await new Promise((resolve) => {
    const t = setTimeout(() => { browserProc.kill(); resolve(-1); }, 90000);
    browserProc.on("exit", (code) => { clearTimeout(t); resolve(code ?? -1); });
  });

  let uxResult = null;
  for (const line of bOut.split(/\r?\n/)) {
    try {
      const p = JSON.parse(line);
      if (p.event === "m2-ux-result") uxResult = p;
    } catch {
      /* ignore */
    }
  }
  assert.equal(bCode, 0, `Electron UX runner failed (code=${bCode}):\n${bOut}\n${bErr}`);
  assert.ok(uxResult && uxResult.ok, `UX result failed: ${JSON.stringify(uxResult)}`);

  // Assert zero console errors, zero page errors, zero external requests
  assert.deepEqual(uxResult.consoleErrors, [], `Console errors detected: ${JSON.stringify(uxResult.consoleErrors)}`);
  assert.deepEqual(uxResult.pageErrors, [], `Page errors detected: ${JSON.stringify(uxResult.pageErrors)}`);
  assert.deepEqual(uxResult.externalRequests, [], `External requests detected: ${JSON.stringify(uxResult.externalRequests)}`);

  // Assert 240px narrow sidebar + 1440px + 390px layout invariants
  for (const sample of [uxResult.m240, uxResult.m1440, uxResult.m390]) {
    assert.equal(sample.ok, true, `Measure failed for ${sample.label}`);
    assert.equal(sample.overflow, false, `Horizontal overflow at ${sample.label}: scrollWidth=${sample.scrollWidth} > clientWidth=${sample.clientWidth}`);
    assert.ok(sample.titles.length >= 2, `Expected >=2 meme cards rendered at ${sample.label}`);
    for (const t of sample.titles) {
      assert.ok(
        t.width >= 120,
        `Title crushed horizontally at ${sample.label}: "${t.text}" width=${t.width}px < 120px`,
      );
      assert.ok(
        t.height <= 64,
        `Title stacked vertically at ${sample.label}: "${t.text}" height=${t.height}px > 64px`,
      );
    }
  }
  assert.equal(uxResult.detailOpened, true, "Portal detail popover must open on title click");
  assert.equal(uxResult.foundInEnabled, true, "Checked history catalog meme must appear in Enabled tab after import");

  console.log(
    `[meme-ux-history] Group 4 passed (240px/390px/1440px zero overflow, title>=120px & <=64px, tabs+portal+history import, 0 errors)`,
  );
  console.log("[meme-ux-history] ALL 4 GROUPS PASSED");
  failed = false;
} catch (err) {
  console.error(err instanceof Error ? (err.stack || err.message) : String(err));
} finally {
  await stopProc(browserProc);
  await stopProc(serverProc);
  await new Promise((resolve) => mockServer.close(resolve));
  await rm(dir, { recursive: true, force: true }).catch(() => {});
  if (failed) process.exit(1);
}
