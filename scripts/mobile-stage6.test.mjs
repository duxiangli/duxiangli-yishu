/**
 * M3 stage6：双端并发变更 e2e（0 外网）——桌面引擎 + 移动草稿 diff3 同步。
 * hub = spawned standalone（临时库+令牌）；桌面 = 进程内 repo（临时库）；移动 = 内存草稿存储 + 注入 deps。
 * G1 基线一致静默推送；G2 非同段双改自动合并；G3 同段冲突四策略；G4 旧草稿兼容；
 * G5 桌面推送→移动合并→桌面拉回全链路收敛；G6 冲突工件登记/清除。
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const serverEntry = path.join(root, "dist", "standalone", "server.mjs");
if (!fs.existsSync(serverEntry)) {
  console.error("[mobile-stage6] 缺少 dist/standalone/server.mjs：请先运行 npm run build:standalone");
  process.exit(1);
}
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-stage6-"));
process.env.YANFIELD_DB_PATH = path.join(tmpDir, "desktop.db");

const entryPath = path.join(tmpDir, "stage6-entry.ts");
const outPath = path.join(tmpDir, "stage6-bundle.mjs");
fs.writeFileSync(entryPath, [
  `export * as drafts from ${JSON.stringify(path.join(root, "src/yanfield/lib/mobile/offline-drafts.ts"))};`,
  `export * as draftSync from ${JSON.stringify(path.join(root, "src/yanfield/lib/mobile/draft-sync.ts"))};`,
  `export * as draftStatus from ${JSON.stringify(path.join(root, "src/yanfield/lib/mobile/draft-status.ts"))};`,
  `export * as engine from ${JSON.stringify(path.join(root, "src/yanfield/lib/sync/engine.ts"))};`,
  `export * as repo from ${JSON.stringify(path.join(root, "src/yanfield/lib/repo.ts"))};`,
  `export * as dbMod from ${JSON.stringify(path.join(root, "src/yanfield/lib/db/index.ts"))};`,
].join("\n"), "utf8");
await esbuild.build({ entryPoints: [entryPath], outfile: outPath, bundle: true, platform: "node", format: "esm", target: "node22", external: ["node:sqlite"], alias: { "@": path.join(root, "src/yanfield") }, logLevel: "silent" });
const { drafts, draftSync, draftStatus, engine, repo, dbMod } = await import(pathToFileURL(outPath).href);

const token = "stage6-token-0123456789abcdef";

/**
 * 端口不能用 "0"：OS 偶发会把 0 分到 WHATWG fetch 禁用的端口（如 6000/6665-6669），
 * 导致客户端 fetch 直接抛 `bad port`。改用高段随机端口并带少量重试。
 */
async function startHub(attempts = 6) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const port = 45000 + Math.floor(Math.random() * 900);
    const proc = spawn(process.execPath, [serverEntry], {
      env: { ...process.env, YANFIELD_PORT: String(port), YANFIELD_HOST: "127.0.0.1", YANFIELD_ACCESS_TOKEN: token, YANFIELD_DB_PATH: path.join(tmpDir, "hub.db"), DEEPSEEK_API_KEY: "" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    proc.stdout.on("data", (c) => { stdout += String(c); });
    proc.stderr.on("data", (c) => { stderr += String(c); });
    const exited = new Promise((resolve) => { proc.on("exit", (code) => resolve(code)); });
    try {
      const ready = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("hub 未就绪\n" + stdout + "\n" + stderr)), 30000);
        const check = () => {
          for (const line of stdout.split(/\r?\n/)) {
            if (!line.startsWith("{")) continue;
            try { const p = JSON.parse(line); if (p.event === "yanfield-standalone-ready") { clearTimeout(timer); resolve(p); return; } } catch { /* skip */ }
          }
        };
        proc.stdout.on("data", check);
        check();
      });
      return { proc, ready };
    } catch (error) {
      lastError = error;
      try { proc.kill("SIGTERM"); } catch { /* 已退出 */ }
      await exited;
    }
  }
  throw lastError;
}

const { proc: child, ready } = await startHub();
const api = `${ready.url}/yanfield/api`;
const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
async function hubJson(method, p, body) {
  const res = await fetch(`${api}${p}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  let json = null;
  try { json = await res.json(); } catch { /* non-JSON */ }
  return { status: res.status, body: json };
}
const deps = {
  async fetchServerChapter(chapterId) {
    const r = await hubJson("GET", `/chapters/${chapterId}`);
    if (r.status === 404) return null;
    assert.equal(r.status, 200);
    return r.body;
  },
  async pushDraft(draft, expectedUpdatedAt) {
    const r = await hubJson("PATCH", `/chapters/${draft.chapterId}`, { title: draft.title, content: draft.content, expectedUpdatedAt });
    assert.equal(r.status, 200, `push 必须成功：${JSON.stringify(r.body)}`);
    return { updatedAt: r.body.updatedAt };
  },
};
const storage = drafts.createMemoryDraftStorage();
const origin = new URL(ready.url).origin;
const engineOpts = { hubUrl: ready.url, token, baselineDir: path.join(tmpDir, "baseline"), novelIds: ["nov6"] };

async function seedChapter(cid, content) {
  const r = await hubJson("POST", "/chapters", { novelId: "nov6", id: cid, volumeId: "vol6", title: cid, content });
  assert.equal(r.status, 201);
  return r.body;
}
async function stashDraft(cid, base, mobileContent) {
  return drafts.saveOfflineDraft(storage, {
    hubOrigin: origin, bookId: "nov6", chapterId: cid, title: cid, content: mobileContent,
    baseUpdatedAt: base.updatedAt, baseContent: base.content, baseTitle: base.title,
    baseFields: { summary: base.summary ?? "", status: base.status ?? "draft" },
  });
}
let failed = false;
try {
  assert.equal((await hubJson("POST", "/novels", { id: "nov6", title: "stage6 书" })).status, 201);
  assert.equal((await hubJson("POST", "/volumes", { novelId: "nov6", id: "vol6", title: "卷" })).status, 201);

  // G1 基线一致静默推送
  {
    const base = await seedChapter("ch6_a", "<p>base</p>");
    const draft = await stashDraft("ch6_a", base, "<p>mobile edit</p>");
    const outcome = await drafts.syncOfflineDraft(storage, draft, deps);
    assert.equal(outcome.status, "pushed");
    assert.equal((await hubJson("GET", "/chapters/ch6_a")).body.content, "<p>mobile edit</p>");
    assert.equal(await storage.get(draft.key), null);
    console.log("[mobile-stage6] G1 passed (matching baseline silent push)");
  }

  // G2 非同段双改自动合并
  {
    const base = await seedChapter("ch6_b", "<p>A</p><p>B</p><p>C</p>");
    const draft = await stashDraft("ch6_b", base, "<p>A-M</p><p>B</p><p>C</p>");
    assert.equal((await hubJson("PATCH", "/chapters/ch6_b", { content: "<p>A</p><p>B</p><p>C-D</p>" })).status, 200);
    const outcome = await drafts.syncOfflineDraft(storage, draft, deps);
    assert.equal(outcome.status, "pushed");
    assert.equal(outcome.merged, true, "必须标记为合并推送");
    assert.equal((await hubJson("GET", "/chapters/ch6_b")).body.content, "<p>A-M</p><p>B</p><p>C-D</p>");
    console.log("[mobile-stage6] G2 passed (non-same-paragraph auto-merge push)");
  }

  // G3 同段冲突四策略
  {
    const mk = async (cid) => {
      const base = await seedChapter(cid, "<p>X</p><p>Y</p>");
      const draft = await stashDraft(cid, base, "<p>X-M</p><p>Y</p>");
      assert.equal((await hubJson("PATCH", `/chapters/${cid}`, { content: "<p>X-D</p><p>Y</p>" })).status, 200);
      const outcome = await drafts.syncOfflineDraft(storage, draft, deps);
      assert.equal(outcome.status, "conflict");
      assert.ok(outcome.mergePreview, "必须带合并预览");
      assert.ok(outcome.mergeConflicts.length >= 1);
      return { draft, outcome };
    };
    const a = await mk("ch6_m1");
    const merged = await drafts.resolveDraftConflict(storage, a.draft, "merge", deps, a.outcome.mergePreview);
    assert.equal(merged.status, "merged");
    assert.equal((await hubJson("GET", "/chapters/ch6_m1")).body.content, a.outcome.mergePreview);
    const b = await mk("ch6_m2");
    const over = await drafts.resolveDraftConflict(storage, b.draft, "overwrite", deps);
    assert.equal(over.status, "pushed");
    assert.equal((await hubJson("GET", "/chapters/ch6_m2")).body.content, "<p>X-M</p><p>Y</p>");
    const c = await mk("ch6_m3");
    const disc = await drafts.resolveDraftConflict(storage, c.draft, "discard", deps);
    assert.equal(disc.status, "discarded");
    assert.equal((await hubJson("GET", "/chapters/ch6_m3")).body.content, "<p>X-D</p><p>Y</p>");
    assert.equal(await storage.get(c.draft.key), null);
    const d = await mk("ch6_m4");
    const copy = await drafts.resolveDraftConflict(storage, d.draft, "copy", deps);
    assert.equal(copy.status, "copied");
    assert.equal(copy.text, "<p>X-M</p><p>Y</p>");
    assert.ok(await storage.get(d.draft.key), "copy 必须保留草稿");
    await storage.remove(d.draft.key);
    console.log("[mobile-stage6] G3 passed (same-paragraph conflict: merge/overwrite/discard/copy)");
  }

  // G4 旧草稿无基线正文 → 冲突不带预览（向后兼容）
  {
    const base = await seedChapter("ch6_legacy", "<p>L</p>");
    const draft = await drafts.saveOfflineDraft(storage, { hubOrigin: origin, bookId: "nov6", chapterId: "ch6_legacy", title: "ch6_legacy", content: "<p>L-M</p>", baseUpdatedAt: base.updatedAt });
    assert.equal((await hubJson("PATCH", "/chapters/ch6_legacy", { content: "<p>L-D</p>" })).status, 200);
    const outcome = await drafts.syncOfflineDraft(storage, draft, deps);
    assert.equal(outcome.status, "conflict");
    assert.equal(outcome.mergePreview, undefined);
    await storage.remove(draft.key);
    console.log("[mobile-stage6] G4 passed (legacy draft without baseContent stays conflict-only)");
  }

  // G5 桌面推送 → 移动合并 → 桌面拉回全链路收敛
  {
    await seedChapter("ch6_e", "<p>P</p><p>Q</p><p>R</p>");
    const first = await engine.runSyncOnce(engineOpts);
    assert.equal(first.ok, true, JSON.stringify(first.errors));
    const hubNow = (await hubJson("GET", "/chapters/ch6_e")).body;
    const draft = await stashDraft("ch6_e", hubNow, "<p>P-M</p><p>Q</p><p>R</p>");
    repo.updateChapter("ch6_e", { content: "<p>P</p><p>Q</p><p>R-D</p>" });
    const pushed = await engine.runSyncOnce(engineOpts);
    assert.ok(pushed.pushed >= 1, "桌面变更必须推送");
    const merged = await drafts.syncOfflineDraft(storage, draft, deps);
    assert.equal(merged.status, "pushed");
    assert.equal(merged.merged, true);
    assert.equal((await hubJson("GET", "/chapters/ch6_e")).body.content, "<p>P-M</p><p>Q</p><p>R-D</p>");
    const back = await engine.runSyncOnce(engineOpts);
    assert.ok(back.pulled >= 1, "桌面必须拉回合并结果");
    assert.equal(repo.getChapter("ch6_e").content, "<p>P-M</p><p>Q</p><p>R-D</p>");
    console.log("[mobile-stage6] G5 passed (desktop push → mobile merge → desktop pull convergence)");
  }

  // G6 冲突工件登记/清除
  {
    const base = await seedChapter("ch6_s", "<p>S</p>");
    const draft = await stashDraft("ch6_s", base, "<p>S-M</p>");
    assert.equal((await hubJson("PATCH", "/chapters/ch6_s", { content: "<p>S-D</p>" })).status, 200);
    draftStatus.resetDraftStatus();
    await draftSync.syncPendingDrafts(storage, origin, deps);
    const st = draftStatus.getDraftStatus();
    assert.ok(st.conflicts.some((x) => x.key === draft.key), "冲突必须登记");
    assert.ok(st.artifacts[draft.key]?.mergePreview, "工件必须带合并预览");
    await drafts.resolveDraftConflict(storage, draft, "merge", deps, st.artifacts[draft.key].mergePreview);
    draftStatus.removeDraftConflict(draft.key);
    const after = draftStatus.getDraftStatus();
    assert.equal(after.artifacts[draft.key], undefined, "解决后工件必须清除");
    assert.ok(!after.conflicts.some((x) => x.key === draft.key));
    console.log("[mobile-stage6] G6 passed (conflict artifact register/clear)");
  }

  console.log("[mobile-stage6] ALL 6 GROUPS PASSED");
} catch (error) {
  failed = true;
  console.error("[mobile-stage6] FAILED:", error);
} finally {
  child.kill("SIGTERM");
  try { dbMod.closeDatabase(); } catch { /* not opened */ }
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* best effort */ }
  delete process.env.YANFIELD_DB_PATH;
}
process.exitCode = failed ? 1 : 0;
