/**
 * 梗库 CRUD 专项回归（隔离临时库 · 零外网 · 不触碰正式书稿库）：
 * - POST 新建 / GET 列表 / PATCH 编辑（核心字段 + 四维坐标）/ 同范围重复短语冲突
 * - 发酵阶段手动指定：逐级 / 跳级 / 回退 / 回到入库待埋（零表结构变更，SCHEMA_VERSION = 19）
 * - /use 引用计数聚合；DELETE 软删约定：列表消失 / 单查 404 / 重复删除报错 / 同短语可重建
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const serverEntry = path.join(root, "dist", "standalone", "server.mjs");
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-meme-crud-"));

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

const results = [];
function pass(name, detail) {
  results.push({ name, detail: detail ?? "" });
  console.log("  ✓ " + name + (detail ? " · " + detail : ""));
}

let server;
try {
  const started = await startServer({ YANFIELD_DB_PATH: path.join(tmpDir, "crud.db") });
  server = started.server;
  const origin = started.ready.url.replace(/\/+$/, "");
  const sessionToken = started.ready.token;
  const api = async (method, p, body) => {
    const res = await fetch(origin + "/yanfield" + p, {
      method,
      headers: { "content-type": "application/json", "x-yanfield-token": sessionToken },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data };
  };

  const novel = await api("POST", "/api/novels", { title: "梗库 CRUD 验收书" });
  assert.equal(novel.status, 201);
  const novelId = novel.data.id;
  const settings = await api("PATCH", "/api/settings", { memes: { enabled: true } });
  assert.equal(settings.status, 200);
  assert.equal(settings.data.memes.enabled, true);
  pass("前置：临时库建书 + 开启梗库", "novelId=" + novelId);

  const created = await api("POST", "/api/memes", {
    novelId, phrase: "测试梗一", category: "市井", tags: ["测试"], tone: "调侃",
    source: "CRUD 单测来源说明", taxonomy: { sourceKind: "meme" },
  });
  assert.equal(created.status, 201);
  const id = created.data.id;
  assert.equal(created.data.phrase, "测试梗一");
  assert.equal(created.data.usageCount ?? 0, 0);
  pass("C1 新建梗", "id=" + id);

  const list1 = await api("GET", "/api/memes?novelId=" + encodeURIComponent(novelId));
  assert.equal(list1.status, 200);
  assert.ok(list1.data.items.some((item) => item.id === id));
  pass("C2 列表可见", "items=" + list1.data.items.length);

  // PATCH 契约与 MemeEditorDialog 一致：四维坐标走扁平字段（非嵌套 taxonomy）
  const patched = await api("PATCH", "/api/memes/" + id, {
    phrase: "测试梗一改", category: "漕运", tone: "反讽", source: "改后备注说明",
    tags: ["改后"], intensity: "heavy", adaptation: "adapted", cooldownDays: 7,
    vitalityTier: "T2", allowedFactions: ["码头苦力"], forbiddenFactions: ["官府"],
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.data.phrase, "测试梗一改");
  assert.equal(patched.data.category, "漕运");
  assert.equal(patched.data.tone, "反讽");
  assert.equal(patched.data.source, "改后备注说明");
  assert.deepEqual(patched.data.tags, ["改后"]);
  assert.equal(patched.data.intensity, "heavy");
  assert.equal(patched.data.adaptation, "adapted");
  assert.equal(patched.data.cooldownDays, 7);
  assert.equal(patched.data.vitalityTier, "T2");
  assert.deepEqual(patched.data.allowedFactions, ["码头苦力"]);
  assert.deepEqual(patched.data.forbiddenFactions, ["官府"]);
  pass("C3 PATCH 编辑核心字段 + 四维坐标", "phrase/category/tone/source/tags/分级/阵营");

  const other = await api("POST", "/api/memes", { novelId, phrase: "另一梗" });
  assert.equal(other.status, 201);
  const conflict = await api("PATCH", "/api/memes/" + other.data.id, { phrase: "测试梗一改" });
  assert.equal(conflict.status, 400);
  pass("C4 同范围重复短语冲突拦截", "status=400");

  const seed = await api("POST", "/api/memes/" + id + "/fermentation", { to: "seeded" });
  assert.equal(seed.status, 200);
  assert.equal(seed.data.meme.fermentationStage, "seeded");
  assert.equal(seed.data.stepwise, true);
  const jump = await api("POST", "/api/memes/" + id + "/fermentation", { to: "recalled" });
  assert.equal(jump.status, 200);
  assert.equal(jump.data.meme.fermentationStage, "recalled");
  assert.equal(jump.data.stepwise, false);
  const back = await api("POST", "/api/memes/" + id + "/fermentation", { to: null });
  assert.equal(back.status, 200);
  assert.equal(back.data.meme.fermentationStage, null);
  pass("C5 生命周期手动指定", "seeded→recalled 跳级放行→null 回入库待埋");

  const used = await api("POST", "/api/memes/" + id + "/use", { novelId, chapterId: null });
  assert.ok(used.status === 200 || used.status === 201);
  const list2 = await api("GET", "/api/memes?novelId=" + encodeURIComponent(novelId));
  const afterUse = list2.data.items.find((item) => item.id === id);
  assert.ok((afterUse.usageCount ?? 0) >= 1);
  pass("C6 引用计数聚合", "usageCount=" + afterUse.usageCount);

  const guardrails = await api("GET", "/api/memes/guardrails?novelId=" + encodeURIComponent(novelId));
  assert.equal(guardrails.status, 200);
  assert.ok(Array.isArray(guardrails.data.warnings));
  pass("C7 防雷预警契约", "warnings=" + guardrails.data.warnings.length);

  const del = await api("DELETE", "/api/memes/" + id);
  assert.equal(del.status, 200);
  assert.equal(del.data.deleted, true);
  const list3 = await api("GET", "/api/memes?novelId=" + encodeURIComponent(novelId));
  assert.ok(!list3.data.items.some((item) => item.id === id));
  const gone = await api("GET", "/api/memes/" + id);
  assert.equal(gone.status, 404);
  const delAgain = await api("DELETE", "/api/memes/" + id);
  assert.equal(delAgain.status, 400);
  pass("C8 DELETE 软删", "列表消失 / 单查 404 / 重复删除 400");

  const recreate = await api("POST", "/api/memes", { novelId, phrase: "测试梗一改" });
  assert.equal(recreate.status, 201);
  assert.notEqual(recreate.data.id, id);
  pass("C9 软删后同短语可重建", "新 id=" + recreate.data.id);

  console.log("[meme-crud] ALL " + results.length + " CHECKS PASSED");
} catch (error) {
  console.error("[meme-crud] FAILED:", error && error.stack || error);
  process.exitCode = 1;
} finally {
  if (server) await server.stop();
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* 清理失败不影响结论 */ }
}
