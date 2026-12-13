/**
 * M2 桌面双向同步双夹具集成（0 外网）：
 * hub = spawned standalone（临时库 A + 访问令牌）；local = 进程内 repo（临时库 B）。
 * - G1  decide 纯决策矩阵单测（base/local/remote 全分支）
 * - G2  初次同步 create-local（书/卷/章 + 基线落盘 + 双库 SCHEMA_VERSION=19）
 * - G3  无变更 noop
 * - G4  远端变更 fast-forward pull
 * - G5  本地变更 push（expectedUpdatedAt 乐观锁）
 * - G6  双端变更 conflict 标记绝不覆盖 + 冲突工件
 * - G7  远端删除 → 本地删除；G8 本地删除 → 远端删除
 * - G9  本地新章 → create-remote 同 ID
 * - G10 push 409 → 重拉裁决（冲突保双端）
 * - G11 卷重排兄弟 updatedAt 噪声 → noop（结构判等）
 * - G12 worker 启用/禁用状态机
 * - G13 非同段双改自动合并回写双端；G14 同段双改冲突预览；G15 删除 vs 编辑；G16 字段级三方
 * - G17 keep-local；G18 keep-remote；G19 use-merged+copy-remote；G20 冲突路由往返+遍历防护；G21 卷字段合并/重建/本地缺失
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const serverEntry = path.join(root, "dist", "standalone", "server.mjs");
if (!fs.existsSync(serverEntry)) {
  console.error("[desktop-sync] 缺少 dist/standalone/server.mjs：请先运行 npm run build:standalone");
  process.exit(1);
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-desktop-sync-"));
const localDbPath = path.join(tmpDir, "local.db");
const hubDbPath = path.join(tmpDir, "hub.db");
const baselineDir = tmpDir; // 与路由 dataDir=dirname(dbPath) 一致，路由/引擎共享基线目录
process.env.YANFIELD_DB_PATH = localDbPath;

/* ------------------------------ 本地侧打包 ------------------------------ */

const entryPath = path.join(tmpDir, "desktop-sync-entry.ts");
const outPath = path.join(tmpDir, "desktop-sync-bundle.mjs");
fs.writeFileSync(
  entryPath,
  [
    `export * as repo from ${JSON.stringify(path.join(root, "src/yanfield/lib/repo.ts"))};`,
    `export * as dbMod from ${JSON.stringify(path.join(root, "src/yanfield/lib/db/index.ts"))};`,
    `export * as engine from ${JSON.stringify(path.join(root, "src/yanfield/lib/sync/engine.ts"))};`,
    `export * as decide from ${JSON.stringify(path.join(root, "src/yanfield/lib/sync/decide.ts"))};`,
    `export * as baseline from ${JSON.stringify(path.join(root, "src/yanfield/lib/sync/baseline.ts"))};`,
    `export * as worker from ${JSON.stringify(path.join(root, "desktop/sync-worker.ts"))};`,
    `export * as conflictsRoute from ${JSON.stringify(path.join(root, "src/yanfield/app/api/sync/conflicts/route.ts"))};`,
    `export * as conflictDetailRoute from ${JSON.stringify(path.join(root, "src/yanfield/app/api/sync/conflicts/[file]/route.ts"))};`,
    `export * as conflictResolveRoute from ${JSON.stringify(path.join(root, "src/yanfield/app/api/sync/conflicts/[file]/resolve/route.ts"))};`,
  ].join("\n"),
  "utf8",
);
await esbuild.build({
  entryPoints: [entryPath],
  outfile: outPath,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  external: ["node:sqlite"],
  alias: { "@": path.join(root, "src/yanfield") },
  logLevel: "silent",
});
const { repo, dbMod, engine, decide, baseline, worker, conflictsRoute, conflictDetailRoute, conflictResolveRoute } = await import(pathToFileURL(outPath).href);

const latestConflict = (prefix) => {
  const dir = path.join(baselineDir, "conflicts");
  const files = fs.readdirSync(dir).filter((x) => x.startsWith(prefix)).sort();
  return files[files.length - 1];
};
const makeChapterConflict = async (cid, baseContent, localContent, remoteContent) => {
  assert.equal((await hubJson("POST", "/chapters", { novelId: "nov_ds_a", id: cid, volumeId: "vol_ds_a", title: cid, content: baseContent })).status, 201);
  await engine.runSyncOnce(opts);
  repo.updateChapter(cid, { content: localContent });
  assert.equal((await hubJson("PATCH", `/chapters/${cid}`, { content: remoteContent })).status, 200);
  const report = await engine.runSyncOnce(opts);
  assert.ok(report.conflicts.length >= 1, "前置必须产生冲突");
  return latestConflict(`chapter-${cid}-`);
};

/* ------------------------------ hub 夹具 ------------------------------ */

function spawnServer(env) {
  const child = spawn(process.execPath, [serverEntry], {
    env: { ...process.env, YANFIELD_PORT: "0", YANFIELD_DB_PATH: hubDbPath, DEEPSEEK_API_KEY: "", ...env },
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
        const timer = setTimeout(() => reject(new Error(`hub 未在 ${timeoutMs}ms 内就绪\n${stdout}\n${stderr}`)), timeoutMs);
        const check = () => {
          for (const line of stdout.split(/\r?\n/)) {
            if (!line.startsWith("{")) continue;
            try {
              const parsed = JSON.parse(line);
              if (parsed.event === "yanfield-standalone-ready") { clearTimeout(timer); resolve(parsed); return; }
            } catch { /* not ready line */ }
          }
        };
        child.stdout.on("data", check);
        check();
      });
    },
    async stop() { child.kill("SIGTERM"); await exited; },
  };
}

const token = "desktop-sync-token-0123456789abcdef";
const hub = spawnServer({ YANFIELD_HOST: "127.0.0.1", YANFIELD_ACCESS_TOKEN: token });
const ready = await hub.waitForReady();
const api = `${ready.url}/yanfield/api`;
const authHeaders = { authorization: `Bearer ${token}`, "content-type": "application/json" };

async function hubJson(method, apiPath, body) {
  const res = await fetch(`${api}${apiPath}`, {
    method,
    headers: authHeaders,
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* non-JSON */ }
  return { status: res.status, body: json };
}

// hub standalone 首启会播种演示书；夹具只针对目标书同步，避免演示数据污染计数
const opts = { hubUrl: ready.url, token, baselineDir, novelIds: ["nov_ds_a"] };
const sha = (text) => createHash("sha256").update(text, "utf8").digest("hex");
let failed = false;

try {
  // G1 纯决策矩阵
  {
    const snap = (hash, struct = "s") => ({ kind: "chapter", id: "x", novelId: "n", updatedAt: "t", hash, struct });
    const base = { ...snap("h0"), contentRef: undefined, syncedAt: "t0" };
    const cases = [
      [{ local: snap("h1") }, "create-remote"],
      [{ remote: snap("h1") }, "create-local"],
      [{ local: snap("h1"), remote: snap("h1") }, "converge"],
      [{ local: snap("h1"), remote: snap("h2") }, "conflict"],
      [{}, "noop"],
      [{ base, local: snap("h0"), remote: snap("h0") }, "noop"],
      [{ base, local: snap("h1"), remote: snap("h0") }, "push"],
      [{ base, local: snap("h0"), remote: snap("h1") }, "pull"],
      [{ base, local: snap("h1"), remote: snap("h1") }, "converge"],
      [{ base, local: snap("h1"), remote: snap("h2") }, "conflict"],
      [{ base, remote: snap("h0") }, "delete-remote"],
      [{ base, remote: snap("h1") }, "conflict-delete"],
      [{ base, local: snap("h0") }, "delete-local"],
      [{ base, local: snap("h1") }, "conflict-delete"],
      [{ base }, "delete-converge"],
      // updatedAt 不同但 hash+struct 相同 → 视为同版本（重排噪声免疫）
      [{ base, local: { ...snap("h0"), updatedAt: "t9" }, remote: { ...snap("h0"), updatedAt: "t8" } }, "noop"],
    ];
    for (const [input, expected] of cases) {
      assert.equal(decide.decideEntity(input), expected, `决策矩阵分支 ${JSON.stringify(Object.keys(input))} 应为 ${expected}`);
    }
    console.log("[desktop-sync] G1 passed (decide matrix 16 branches)");
  }

  // 种子：hub 侧建书/卷/两章
  assert.equal((await hubJson("POST", "/novels", { id: "nov_ds_a", title: "双端同步书" })).status, 201);
  assert.equal((await hubJson("POST", "/volumes", { novelId: "nov_ds_a", id: "vol_ds_a", title: "第一卷" })).status, 201);
  assert.equal((await hubJson("POST", "/chapters", { novelId: "nov_ds_a", id: "ch_ds_a", volumeId: "vol_ds_a", title: "第一章", content: "<p>基线正文甲。</p>" })).status, 201);
  assert.equal((await hubJson("POST", "/chapters", { novelId: "nov_ds_a", id: "ch_ds_b", volumeId: "vol_ds_a", title: "第二章", content: "<p>基线正文乙。</p>" })).status, 201);

  // G2 初次同步
  {
    const report = await engine.runSyncOnce(opts);
    assert.equal(report.ok, true, `初次同步必须无错误：${JSON.stringify(report.errors)}`);
    assert.equal(report.createdLocal, 4, "书+卷+两章共 4 个 create-local");
    assert.ok(repo.getNovel("nov_ds_a"), "本地必须出现同 ID 书");
    assert.equal(repo.getChapter("ch_ds_a").content, "<p>基线正文甲。</p>");
    const state = JSON.parse(fs.readFileSync(path.join(baselineDir, "sync-state.json"), "utf8"));
    assert.equal(state.version, 1);
    assert.ok(state.entries["chapter:ch_ds_a"], "基线必须含章条目");
    assert.ok(state.entries["chapter:ch_ds_a"].contentRef, "章基线必须带正文缓存引用");
    assert.equal(fs.readFileSync(path.join(baselineDir, "sync-base", state.entries["chapter:ch_ds_a"].contentRef), "utf8"), "<p>基线正文甲。</p>");
    for (const dbPath of [localDbPath, hubDbPath]) {
      const reader = new DatabaseSync(dbPath, { readOnly: true });
      assert.equal(reader.prepare("PRAGMA user_version").get().user_version, 19, "双库 SCHEMA_VERSION 必须保持 19");
      reader.close();
    }
    console.log("[desktop-sync] G2 passed (initial create-local + baseline + schema 19 both sides)");
  }

  // G3 noop
  {
    const report = await engine.runSyncOnce(opts);
    assert.equal(report.ok, true);
    assert.equal(report.pulled + report.pushed + report.createdLocal + report.createdRemote, 0, "无变更必须零动作");
    assert.ok(report.noop >= 4, "全部实体应 noop");
    console.log("[desktop-sync] G3 passed (no-change noop)");
  }

  // G4 远端变更 fast-forward pull
  {
    assert.equal((await hubJson("PATCH", "/chapters/ch_ds_a", { content: "<p>远端新正文。</p>" })).status, 200);
    const report = await engine.runSyncOnce(opts);
    assert.equal(report.ok, true, JSON.stringify(report.errors));
    assert.ok(report.pulled >= 1, "远端变更必须拉取");
    assert.equal(repo.getChapter("ch_ds_a").content, "<p>远端新正文。</p>");
    console.log("[desktop-sync] G4 passed (remote change fast-forward pull)");
  }

  // G5 本地变更 push
  {
    repo.updateChapter("ch_ds_b", { content: "<p>本地新正文。</p>" });
    const report = await engine.runSyncOnce(opts);
    assert.equal(report.ok, true, JSON.stringify(report.errors));
    assert.ok(report.pushed >= 1, "本地变更必须推送");
    const remote = await hubJson("GET", "/chapters/ch_ds_b");
    assert.equal(remote.body.content, "<p>本地新正文。</p>");
    console.log("[desktop-sync] G5 passed (local change push with expectedUpdatedAt)");
  }

  // G6 双端变更冲突
  {
    assert.equal((await hubJson("PATCH", "/chapters/ch_ds_a", { content: "<p> hub 分歧。</p>" })).status, 200);
    repo.updateChapter("ch_ds_a", { content: "<p>本地分歧。</p>" });
    const report = await engine.runSyncOnce(opts);
    assert.ok(report.conflicts.length >= 1, "双端分歧必须标记冲突");
    assert.equal(repo.getChapter("ch_ds_a").content, "<p>本地分歧。</p>", "冲突绝不覆盖本地");
    assert.equal((await hubJson("GET", "/chapters/ch_ds_a")).body.content, "<p> hub 分歧。</p>", "冲突绝不覆盖远端");
    const conflictDir = path.join(baselineDir, "conflicts");
    const files = fs.readdirSync(conflictDir).filter((f) => f.startsWith("chapter-ch_ds_a-"));
    assert.ok(files.length >= 1, "冲突工件必须落盘");
    const artifact = JSON.parse(fs.readFileSync(path.join(conflictDir, files[0]), "utf8"));
    assert.equal(artifact.local.content, "<p>本地分歧。</p>");
    assert.equal(artifact.remote.content, "<p> hub 分歧。</p>");
    assert.ok(artifact.base, "冲突工件必须携带基线（M3 merge base）");
    console.log("[desktop-sync] G6 passed (both-changed conflict never overwrites + artifact)");
  }

  // G7 远端删除 → 本地删除
  {
    assert.equal((await hubJson("DELETE", "/chapters/ch_ds_b")).status, 200);
    const report = await engine.runSyncOnce(opts);
    assert.ok(report.deletedLocal >= 1, "远端删除必须传导本地");
    assert.equal(repo.getChapter("ch_ds_b"), undefined);
    const state = JSON.parse(fs.readFileSync(path.join(baselineDir, "sync-state.json"), "utf8"));
    assert.equal(state.entries["chapter:ch_ds_b"], undefined, "基线必须同步清除");
    console.log("[desktop-sync] G7 passed (remote delete propagates)");
  }

  // G8 本地删除 → 远端删除（先同步一个干净章）
  {
    assert.equal((await hubJson("POST", "/chapters", { novelId: "nov_ds_a", id: "ch_ds_c", volumeId: "vol_ds_a", title: "第三章", content: "<p>待删章。</p>" })).status, 201);
    await engine.runSyncOnce(opts);
    assert.ok(repo.getChapter("ch_ds_c"), "前置：ch_ds_c 必须已同步到本地");
    repo.deleteChapter("ch_ds_c");
    const report = await engine.runSyncOnce(opts);
    assert.ok(report.deletedRemote >= 1, "本地删除必须传导远端");
    assert.equal((await hubJson("GET", "/chapters/ch_ds_c")).status, 404);
    console.log("[desktop-sync] G8 passed (local delete propagates)");
  }

  // G9 本地新章 create-remote 同 ID
  {
    repo.createChapter("nov_ds_a", { id: "ch_ds_new", title: "本地新章", content: "<p>新章正文。</p>", volumeId: "vol_ds_a" });
    const report = await engine.runSyncOnce(opts);
    assert.equal(report.ok, true, JSON.stringify(report.errors));
    assert.ok(report.createdRemote >= 1, "本地新章必须创建到远端");
    const remote = await hubJson("GET", "/chapters/ch_ds_new");
    assert.equal(remote.status, 200, "远端必须出现同 ID 新章");
    assert.equal(remote.body.content, "<p>新章正文。</p>");
    console.log("[desktop-sync] G9 passed (new local chapter create-remote same id)");
  }

  // G10 push 409 → 重拉裁决
  {
    repo.updateChapter("ch_ds_new", { content: "<p>本地 409 正文。</p>" });
    let fired = false;
    const fetchImpl = async (url, init) => {
      if (!fired && init?.method === "PATCH" && String(url).includes("/chapters/ch_ds_new")) {
        fired = true;
        return new Response(JSON.stringify({ error: "章节已有新修改。" }), { status: 409, headers: { "content-type": "application/json" } });
      }
      return fetch(url, init);
    };
    const before = (await hubJson("GET", "/chapters/ch_ds_new")).body.content;
    const report = await engine.runSyncOnce({ ...opts, fetchImpl });
    assert.equal(fired, true, "必须触发一次 409");
    assert.ok(report.conflicts.length >= 1, "409 重拉后分歧必须标记冲突");
    assert.equal(repo.getChapter("ch_ds_new").content, "<p>本地 409 正文。</p>", "409 绝不覆盖本地");
    assert.equal((await hubJson("GET", "/chapters/ch_ds_new")).body.content, before, "409 绝不覆盖远端");
    console.log("[desktop-sync] G10 passed (push 409 re-pull arbitration keeps both sides)");
  }

  // G11 卷重排 updatedAt 噪声
  {
    assert.equal((await hubJson("POST", "/volumes", { novelId: "nov_ds_a", id: "vol_ds_b", title: "第二卷" })).status, 201);
    await engine.runSyncOnce(opts);
    const volNow = (await hubJson("GET", "/volumes/vol_ds_a")).body;
    // 原位重排：moveVolume 重写全部兄弟 updated_at，但结构不变
    assert.equal((await hubJson("PATCH", "/volumes/vol_ds_a", { orderIndex: volNow.orderIndex })).status, 200);
    const report = await engine.runSyncOnce(opts);
    assert.equal(report.ok, true, JSON.stringify(report.errors));
    assert.equal(report.pulled, 0, "updatedAt 噪声不得触发拉取");
    assert.equal(report.pushed, 0, "updatedAt 噪声不得触发推送");
    console.log("[desktop-sync] G11 passed (volume reorder updatedAt noise is noop)");
  }

  // G12 worker 状态机
  {
    const disabled = worker.createSyncWorker({ getHubUrl: () => "", getToken: () => token, getBaselineDir: () => baselineDir });
    assert.equal(disabled.getState().enabled, false);
    assert.equal(await disabled.runNow(), null, "未配置中枢必须零动作");
    const enabled = worker.createSyncWorker({ getHubUrl: () => ready.url, getToken: () => token, getBaselineDir: () => baselineDir });
    assert.equal(enabled.getState().enabled, true);
    const report = await enabled.runNow();
    assert.ok(report && report.ok, "启用后手动同步必须成功");
    assert.equal(enabled.getState().lastReport.ok, true);
    enabled.start();
    enabled.stop();
    console.log("[desktop-sync] G12 passed (worker enable/disable state machine)");
  }

  // G13 非同段双改 → diff3 自动合并回写双端
  {
    assert.equal((await hubJson("POST", "/chapters", { novelId: "nov_ds_a", id: "ch_ds_m", volumeId: "vol_ds_a", title: "合并章", content: "<p>A</p><p>B</p><p>C</p>" })).status, 201);
    await engine.runSyncOnce(opts);
    repo.updateChapter("ch_ds_m", { content: "<p>A1</p><p>B</p><p>C</p>" });
    assert.equal((await hubJson("PATCH", "/chapters/ch_ds_m", { content: "<p>A</p><p>B</p><p>C1</p>" })).status, 200);
    const report = await engine.runSyncOnce(opts);
    assert.equal(report.ok, true, JSON.stringify(report.errors));
    assert.ok(report.merged >= 1, "非同段双改必须自动合并");
    assert.equal(repo.getChapter("ch_ds_m").content, "<p>A1</p><p>B</p><p>C1</p>", "本地必须拿到合并结果");
    assert.equal((await hubJson("GET", "/chapters/ch_ds_m")).body.content, "<p>A1</p><p>B</p><p>C1</p>", "远端必须拿到合并结果");
    console.log("[desktop-sync] G13 passed (non-same-paragraph auto-merge writes both ends)");
  }

  // G14 同段双改 → 冲突工件带合并预览，双端原文保留
  {
    repo.updateChapter("ch_ds_m", { content: "<p>A1</p><p>B-L</p><p>C1</p>" });
    assert.equal((await hubJson("PATCH", "/chapters/ch_ds_m", { content: "<p>A1</p><p>B-R</p><p>C1</p>" })).status, 200);
    const report = await engine.runSyncOnce(opts);
    assert.ok(report.conflicts.length >= 1, "同段双改必须冲突");
    assert.equal(repo.getChapter("ch_ds_m").content, "<p>A1</p><p>B-L</p><p>C1</p>", "本地原文保留");
    assert.equal((await hubJson("GET", "/chapters/ch_ds_m")).body.content, "<p>A1</p><p>B-R</p><p>C1</p>", "远端原文保留");
    const dir = path.join(baselineDir, "conflicts");
    const files = fs.readdirSync(dir).filter((f) => f.startsWith("chapter-ch_ds_m-")).sort();
    const artifact = JSON.parse(fs.readFileSync(path.join(dir, files[files.length - 1]), "utf8"));
    assert.ok(artifact.mergePreview, "冲突工件必须带合并预览");
    assert.ok(Array.isArray(artifact.mergeConflicts) && artifact.mergeConflicts.length >= 1, "必须带段落冲突明细");
    console.log("[desktop-sync] G14 passed (same-paragraph conflict with merge preview keeps both ends)");
  }

  // G15 删除 vs 编辑 → conflict-delete，绝不自动删远端
  {
    assert.equal((await hubJson("POST", "/chapters", { novelId: "nov_ds_a", id: "ch_ds_d", volumeId: "vol_ds_a", title: "待删章", content: "<p>D</p>" })).status, 201);
    await engine.runSyncOnce(opts);
    repo.deleteChapter("ch_ds_d");
    assert.equal((await hubJson("PATCH", "/chapters/ch_ds_d", { content: "<p>D2</p>" })).status, 200);
    const report = await engine.runSyncOnce(opts);
    assert.ok(report.conflicts.some((c) => c.decision === "conflict-delete"), "删除 vs 编辑必须 conflict-delete");
    assert.equal((await hubJson("GET", "/chapters/ch_ds_d")).status, 200, "远端编辑版必须保留");
    assert.equal(repo.getChapter("ch_ds_d"), undefined, "本地删除状态保留");
    console.log("[desktop-sync] G15 passed (delete-edit conflict never auto-deletes)");
  }

  // G16 字段级三方：本地改标题 + 远端改正文 → 双端合并
  {
    assert.equal((await hubJson("POST", "/chapters", { novelId: "nov_ds_a", id: "ch_ds_f", volumeId: "vol_ds_a", title: "原标题", content: "<p>F</p>" })).status, 201);
    await engine.runSyncOnce(opts);
    repo.updateChapter("ch_ds_f", { title: "本地标题" });
    assert.equal((await hubJson("PATCH", "/chapters/ch_ds_f", { content: "<p>F2</p>" })).status, 200);
    const report = await engine.runSyncOnce(opts);
    assert.equal(report.ok, true, JSON.stringify(report.errors));
    assert.ok(report.merged >= 1, "字段级三方必须自动合并");
    const local = repo.getChapter("ch_ds_f");
    assert.equal(local.title, "本地标题");
    assert.equal(local.content, "<p>F2</p>");
    const remote = (await hubJson("GET", "/chapters/ch_ds_f")).body;
    assert.equal(remote.title, "本地标题");
    assert.equal(remote.content, "<p>F2</p>");
    console.log("[desktop-sync] G16 passed (field-level three-way title+content merge)");
  }

  // G17 keep-local：基线:=远端 → 下轮 push 本地覆盖远端
  {
    const file = await makeChapterConflict("ch_ds_r", "<p>R0</p>", "<p>R-L</p>", "<p>R-R</p>");
    const resolved = await engine.resolveSyncConflict({ baselineDir, file, action: "keep-local" });
    assert.equal(resolved.ok, true, JSON.stringify(resolved));
    const report = await engine.runSyncOnce(opts);
    assert.equal(report.ok, true, JSON.stringify(report.errors));
    assert.ok(report.pushed >= 1, "keep-local 后必须推送本地");
    assert.equal((await hubJson("GET", "/chapters/ch_ds_r")).body.content, "<p>R-L</p>");
    assert.equal(fs.existsSync(path.join(baselineDir, "conflicts", file)), false, "工件必须删除");
    console.log("[desktop-sync] G17 passed (keep-local baseline semantics push local)");
  }

  // G18 keep-remote：远端应用本地 → 下轮 noop
  {
    const file = await makeChapterConflict("ch_ds_r2", "<p>S0</p>", "<p>S-L</p>", "<p>S-R</p>");
    const resolved = await engine.resolveSyncConflict({ baselineDir, file, action: "keep-remote" });
    assert.equal(resolved.ok, true, JSON.stringify(resolved));
    assert.equal(repo.getChapter("ch_ds_r2").content, "<p>S-R</p>", "本地必须变为远端版本");
    const report = await engine.runSyncOnce(opts);
    assert.equal(report.pulled + report.pushed, 0, "keep-remote 后必须 noop");
    console.log("[desktop-sync] G18 passed (keep-remote applies remote then noop)");
  }

  // G19 use-merged + copy-remote
  {
    const file = await makeChapterConflict("ch_ds_p", "<p>A</p><p>B</p><p>C</p>", "<p>A-L</p><p>B-L</p><p>C</p>", "<p>A-R</p><p>B</p><p>C-R</p>");
    const artifact = JSON.parse(fs.readFileSync(path.join(baselineDir, "conflicts", file), "utf8"));
    assert.ok(artifact.mergePreview, "必须带合并预览");
    const resolved = await engine.resolveSyncConflict({ baselineDir, file, action: "use-merged" });
    assert.equal(resolved.ok, true, JSON.stringify(resolved));
    assert.equal(repo.getChapter("ch_ds_p").content, artifact.mergePreview, "本地必须写入合并预览");
    await engine.runSyncOnce(opts);
    assert.equal((await hubJson("GET", "/chapters/ch_ds_p")).body.content, artifact.mergePreview, "远端必须拿到合并结果");
    const file2 = await makeChapterConflict("ch_ds_p2", "<p>T0</p>", "<p>T-L</p>", "<p>T-R</p>");
    const copied = await engine.resolveSyncConflict({ baselineDir, file: file2, action: "copy-remote" });
    assert.equal(copied.ok, true, JSON.stringify(copied));
    const copies = repo.listChapters("nov_ds_a", true).filter((c) => c.title.startsWith("冲突副本"));
    assert.ok(copies.length >= 1, "必须生成副本章");
    assert.equal(copies[copies.length - 1].content, "<p>T-R</p>");
    await engine.runSyncOnce(opts);
    assert.equal((await hubJson("GET", "/chapters/ch_ds_p2")).body.content, "<p>T-L</p>", "原件按 keep-local 推送");
    console.log("[desktop-sync] G19 passed (use-merged writes preview + copy-remote keeps both)");
  }

  // G20 冲突路由往返 + 遍历防护
  {
    const file = await makeChapterConflict("ch_ds_r3", "<p>U0</p>", "<p>U-L</p>", "<p>U-R</p>");
    const listRes = await conflictsRoute.GET(new Request("http://yanfield.local/api/sync/conflicts"), { params: Promise.resolve({}) });
    assert.equal(listRes.status, 200);
    const list = await listRes.json();
    assert.ok(list.items.some((x) => x.file === file), "清单必须含新工件");
    assert.ok(list.items.every((x) => !x.file.includes("/") && !x.file.includes("\\")), "只回相对文件名");
    const detailRes = await conflictDetailRoute.GET(new Request(`http://yanfield.local/api/sync/conflicts/${file}`), { params: Promise.resolve({ file }) });
    assert.equal(detailRes.status, 200);
    const detail = await detailRes.json();
    assert.equal(detail.id, "ch_ds_r3");
    const traversal = await conflictDetailRoute.GET(new Request("http://yanfield.local/api/sync/conflicts/x"), { params: Promise.resolve({ file: "../sync-state.json" }) });
    assert.equal(traversal.status, 404, "路径遍历必须拒绝");
    const badAction = await conflictResolveRoute.POST(new Request("http://yanfield.local/api/sync/conflicts/x/resolve", { method: "POST", body: JSON.stringify({ action: "nuke" }) }), { params: Promise.resolve({ file }) });
    assert.equal(badAction.status, 400, "未知动作必须 400");
    const resolveRes = await conflictResolveRoute.POST(new Request("http://yanfield.local/api/sync/conflicts/x/resolve", { method: "POST", body: JSON.stringify({ action: "keep-local" }) }), { params: Promise.resolve({ file }) });
    assert.equal(resolveRes.status, 200);
    const after = await (await conflictsRoute.GET(new Request("http://yanfield.local/api/sync/conflicts"), { params: Promise.resolve({}) })).json();
    assert.ok(!after.items.some((x) => x.file === file), "解决后清单必须移除");
    console.log("[desktop-sync] G20 passed (conflict routes roundtrip + traversal guard)");
  }

  // G21 书/卷 keep-remote 重建 + keep-local 本地缺失
  {
    const file = await makeChapterConflict("ch_ds_v", "<p>V0</p>", "<p>V-L</p>", "<p>V-R</p>");
    assert.ok(file);
    // 卷冲突：远端改标题 + 本地改摘要
    assert.equal((await hubJson("POST", "/volumes", { novelId: "nov_ds_a", id: "vol_ds_z", title: "卷Z" })).status, 201);
    await engine.runSyncOnce(opts);
    repo.updateVolume("vol_ds_z", { summary: "本地摘要" });
    const volNow = (await hubJson("GET", "/volumes/vol_ds_z")).body;
    assert.equal((await hubJson("PATCH", "/volumes/vol_ds_z", { title: "卷Z-远端" })).status, 200);
    const volReport = await engine.runSyncOnce(opts);
    assert.equal(volReport.ok, true, JSON.stringify(volReport.errors));
    const volLocal = repo.getVolume("vol_ds_z");
    assert.equal(volLocal.summary, "本地摘要", "本地摘要保留");
    assert.equal((await hubJson("GET", "/volumes/vol_ds_z")).body.title, "卷Z-远端", "远端标题保留");
    // keep-remote 重建：本地删掉章后，冲突工件仍可重建
    const file2 = await makeChapterConflict("ch_ds_rebuild", "<p>W0</p>", "<p>W-L</p>", "<p>W-R</p>");
    repo.deleteChapter("ch_ds_rebuild");
    const rebuilt = await engine.resolveSyncConflict({ baselineDir, file: file2, action: "keep-remote" });
    assert.equal(rebuilt.ok, true, JSON.stringify(rebuilt));
    const restored = repo.getChapter("ch_ds_rebuild");
    assert.ok(restored, "keep-remote 必须重建本地章");
    assert.equal(restored.content, "<p>W-R</p>");
    // keep-local 且本地缺失 → 清基线，下轮 delete-remote
    const file3 = await makeChapterConflict("ch_ds_gone", "<p>G0</p>", "<p>G-L</p>", "<p>G-R</p>");
    repo.deleteChapter("ch_ds_gone");
    const keptLocal = await engine.resolveSyncConflict({ baselineDir, file: file3, action: "keep-local" });
    assert.equal(keptLocal.ok, true, JSON.stringify(keptLocal));
    const del = await engine.runSyncOnce(opts);
    assert.ok(del.deletedRemote >= 1, "本地缺失 + keep-local 必须传导远端删除");
    assert.equal((await hubJson("GET", "/chapters/ch_ds_gone")).status, 404);
    console.log("[desktop-sync] G21 passed (volume field merge + keep-remote rebuild + keep-local when local absent)");
  }

  console.log("[desktop-sync] ALL 21 GROUPS PASSED");
} catch (error) {
  failed = true;
  console.error("[desktop-sync] FAILED:", error);
} finally {
  try { await hub.stop(); } catch { /* already exited */ }
  try { dbMod.closeDatabase(); } catch { /* not opened */ }
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* best effort */ }
  delete process.env.YANFIELD_DB_PATH;
}
process.exitCode = failed ? 1 : 0;
