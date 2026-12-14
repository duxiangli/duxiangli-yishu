/**
 * 手机端 M1 · 本地优先专项回归（0 外网 / 零后端改动）：
 * - Group 1: local CRUD 契约与字数口径（对照真实 standalone 服务，临时库隔离）；
 * - Group 2: local- 临时 ID 与 idmap 映射；
 * - Group 3: 重启持久化（snapshot → restore → 新存储实例读回）；
 * - Group 4: 混合模型档位网关（创建/掩码/默认/角色/删除/模型列表 mock）；
 * - Group 5: 本地直连 AI mock 流式（OpenAI SSE → 主仓客户端事件，密钥不外泄）；
 * - Group 6: 服务端副作用域读空契约 / 写明确拒绝 / 未知 GET 兜底；
 * - Group 7: expectedUpdatedAt 乐观锁 409；
 * - Group 8: 上下文预览本地装配（POST/GET 同契约、预算裁剪与 dropped）；
 * - Group 9: 连接测试本地探针（兼容协议直连 / 其余协议明确降级）。
 * 运行：node scripts/mobile-stage5.test.mjs（服务组自动 YANFIELD_DB_PATH 临时隔离）。
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-mobile-stage5-"));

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

const mod = await bundlePure(
  'export { createMemoryLocalStore, setLocalStoreForTest, getLocalStore } from "@/lib/mobile/local-store";\n' +
  'export { localFetch } from "@/lib/mobile/local-api";\n' +
  'export { countWords } from "@/lib/ui/cn";\n',
  "stage5-local",
);
const { createMemoryLocalStore, setLocalStoreForTest, getLocalStore, localFetch, countWords } = mod;

const call = async (method, url, body) => {
  const res = await localFetch(url, { method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }) });
  return { status: res.status, data: await res.json() };
};

let passed = 0;
const ok = (label) => { passed += 1; console.log(`  ✓ ${label}`); };

/* ---------- Group 1: CRUD 契约 + 字数口径（对照真实服务） ---------- */
console.log("Group 1: local CRUD 契约与字数口径");
setLocalStoreForTest(createMemoryLocalStore());
const novel = await call("POST", "/api/novels", { title: "漕运风云" });
assert.equal(novel.status, 201);
assert.ok(novel.data.id.startsWith("local-"));
const volume = await call("POST", "/api/volumes", { novelId: novel.data.id, title: "第一卷" });
assert.equal(volume.status, 201);
const plain = "第一段正文。\n\n第二段正文，含标点与数字 123。";
const chapter = await call("POST", "/api/chapters", { novelId: novel.data.id, volumeId: volume.data.id, title: "第一章", content: plain });
assert.equal(chapter.status, 201);
assert.equal(chapter.data.wordCount, countWords(chapter.data.content));
const tree = await call("GET", `/api/novels/${novel.data.id}/tree?view=summary`);
assert.equal(tree.data.volumes[0].chapters[0].content, "");
const patched = await call("PATCH", `/api/chapters/${chapter.data.id}`, { content: plain + "\n\n第三段新增。" });
assert.equal(patched.data.wordCount, countWords(patched.data.content));
ok("书/卷/章创建、目录 summary、正文 PATCH 字数口径自洽");

// 真实服务对照（临时库隔离，绝不触碰正式库）
const serverDb = path.join(tmpDir, "parity.db");
const child = spawn(process.execPath, [path.join(root, "dist", "standalone", "server.mjs")], {
  env: { ...process.env, YANFIELD_PORT: "0", YANFIELD_DB_PATH: serverDb, DEEPSEEK_API_KEY: "" },
  stdio: ["ignore", "pipe", "pipe"],
});
let out = "";
child.stdout.on("data", (c) => { out += String(c); });
const ready = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error("服务未就绪")), 30000);
  const check = () => {
    for (const line of out.split(/\r?\n/)) {
      if (!line.startsWith("{")) continue;
      try { const p = JSON.parse(line); if (p.event === "yanfield-standalone-ready") { clearTimeout(timer); resolve(p); return; } } catch { /* skip */ }
    }
  };
  child.stdout.on("data", check);
  check();
});
const base = ready.url + "/yanfield";
const sPost = async (p, b) => {
  const r = await fetch(base + p, { method: "POST", headers: { "Content-Type": "application/json", "x-yanfield-token": ready.token }, body: JSON.stringify(b) });
  const t = await r.text();
  if (!r.ok) throw new Error(p + " -> " + r.status + " " + t.slice(0, 200));
  return JSON.parse(t);
};
const sNovel = await sPost("/api/novels", { title: "漕运风云" });
const sVol = await sPost("/api/volumes", { novelId: sNovel.id, title: "第一卷" });
const sCh = await sPost("/api/chapters", { novelId: sNovel.id, volumeId: sVol.id, title: "第一章", content: plain });
assert.equal(chapter.data.wordCount, sCh.wordCount, "本地与服务端字数口径必须一致");
assert.equal(chapter.data.content, sCh.content, "正文净化口径必须一致");
for (const key of ["id", "novelId", "volumeId", "title", "status", "orderIndex", "wordCount", "createdAt", "updatedAt"]) {
  assert.ok(key in chapter.data, `章节契约缺字段 ${key}`);
}
child.kill("SIGTERM");
ok("与真实服务字数/净化/字段契约 parity（临时库隔离）");

/* ---------- Group 2: 临时 ID 与 idmap ---------- */
console.log("Group 2: 临时 ID 与 idmap");
assert.ok(volume.data.id.startsWith("local-") && chapter.data.id.startsWith("local-"));
assert.equal(await getLocalStore().get("idmap", chapter.data.id), "");
await getLocalStore().put("idmap", chapter.data.id, "server-ch-1");
assert.equal(await getLocalStore().get("idmap", chapter.data.id), "server-ch-1");
ok("local- 前缀与 idmap 映射读写");

/* ---------- Group 3: 重启持久化 ---------- */
console.log("Group 3: 重启持久化");
const snap = await getLocalStore().snapshot();
const reborn = createMemoryLocalStore();
await reborn.restore(snap);
setLocalStoreForTest(reborn);
const reread = await call("GET", `/api/chapters/${chapter.data.id}`);
assert.equal(reread.data.content, patched.data.content);
const list = await call("GET", "/api/novels");
assert.equal(list.data.items.length, 1);
ok("snapshot → restore 后读回一致");

/* ---------- Group 4: 混合模型档位网关 ---------- */
console.log("Group 4: ai-profiles 网关");
const FAKE_KEY = "sk-stage5-fake-000000000000";
const created = await call("POST", "/api/ai/providers", { name: "Mock 服务商", protocol: "openai_chat", baseUrl: "https://mock.invalid/v1", model: "mock-model", apiKey: FAKE_KEY, setAsDefault: true });
assert.equal(created.status, 201);
const profile = created.data.profiles[0];
assert.equal(profile.hasApiKey, true);
assert.ok(!("apiKey" in profile), "公共状态不得含明文密钥");
assert.equal(created.data.defaultProfileId, profile.id);
assert.ok(Array.isArray(created.data.presets));
const patchedGw = await call("PATCH", "/api/ai/providers", { roleAssignments: { writing: { profileId: profile.id, model: "mock-model" } } });
assert.equal(patchedGw.data.roleAssignments.writing.profileId, profile.id);
const realFetch = globalThis.fetch;
globalThis.fetch = async () => new Response(JSON.stringify({ data: [{ id: "mock-model" }, { id: "mock-mini" }] }), { status: 200, headers: { "content-type": "application/json" } });
const models = await call("POST", "/api/ai/providers/models", { protocol: "openai_chat", baseUrl: "https://mock.invalid/v1", profileId: profile.id });
assert.equal(models.data.models.length, 2);
assert.equal(models.data.source, "live", "移动端本地适配器成功拉取时必须标记 source=live");
// M3 修复：上游不可达/不支持枚举时必须 fallback（不得抛 400 也不能伪装成在线结果）
globalThis.fetch = async () => new Response(JSON.stringify({ error: { message: "not supported" } }), { status: 404, headers: { "content-type": "application/json" } });
const fallback = await call("POST", "/api/ai/providers/models", { protocol: "openai_chat", baseUrl: "https://mock.invalid/v1", profileId: profile.id });
assert.equal(fallback.data.source, "fallback", "本地适配器 404 时必须 source=fallback");
assert.deepEqual(fallback.data.models, [], "fallback 时不得回填任何「在线」模型");
assert.equal(fallback.data.upstream.status, 404, "必须回传脱敏后的状态码");
globalThis.fetch = realFetch;
const deleted = await call("DELETE", `/api/ai/providers?profileId=${profile.id}`);
assert.equal(deleted.data.profiles.length, 0);
assert.equal(await getLocalStore().get("profileKeys", profile.id), null);
ok("创建/掩码/默认/角色/模型列表/删除全契约 + live/fallback source 契约");

/* ---------- Group 5: 本地直连 AI mock 流式 ---------- */
console.log("Group 5: 直连 AI mock 流式");
await call("POST", "/api/ai/providers", { name: "Mock 服务商", protocol: "openai_chat", baseUrl: "https://mock.invalid/v1", model: "mock-model", apiKey: FAKE_KEY, setAsDefault: true });
const sseBody = [
  'data: {"choices":[{"delta":{"content":"第一段"}}]}',
  "",
  'data: {"choices":[{"delta":{"content":"回复。"}}],"usage":{"prompt_tokens":10,"completion_tokens":6,"total_tokens":16}}',
  "",
  "data: [DONE]",
  "",
].join("\n");
let seenAuth = null;
let seenBody = "";
globalThis.fetch = async (url, init) => {
  seenAuth = new Headers(init?.headers ?? {}).get("authorization");
  seenBody = String(init?.body ?? "");
  return new Response(sseBody, { status: 200, headers: { "content-type": "text/event-stream" } });
};
const chatRes = await localFetch("/api/ai/chat", { method: "POST", body: JSON.stringify({ novelId: novel.data.id, chapterId: chapter.data.id, message: "你好" }), headers: { "Content-Type": "application/json" } });
assert.equal(chatRes.headers.get("content-type"), "text/event-stream");
const reader = chatRes.body.getReader();
const decoder = new TextDecoder();
let buf = "";
const events = [];
for (;;) {
  const { done, value } = await reader.read();
  if (done) break;
  buf += decoder.decode(value, { stream: true });
  let idx;
  while ((idx = buf.indexOf("\n\n")) >= 0) {
    const block = buf.slice(0, idx);
    buf = buf.slice(idx + 2);
    for (const line of block.split("\n")) {
      if (line.startsWith("data: ")) events.push(JSON.parse(line.slice(6)));
    }
  }
}
globalThis.fetch = realFetch;
assert.equal(seenAuth, `Bearer ${FAKE_KEY}`);
assert.ok(seenBody.includes("第一段正文"), "直连请求必须携带本章正文（与预览同源）");
assert.ok(!seenBody.includes("[object Object]"), "上下文配置对象不得被字符串化进提示");
assert.equal(events[0].type, "meta");
assert.deepEqual(events.filter((e) => e.type === "delta").map((e) => e.text), ["第一段", "回复。"]);
const doneEvent = events.find((e) => e.type === "done");
assert.equal(doneEvent.usage.totalTokens, 16);
assert.ok(!JSON.stringify(events).includes(FAKE_KEY), "事件流不得泄露密钥");
ok("OpenAI SSE → meta/delta/done 客户端协议，密钥仅进 Authorization");

/* ---------- Group 6: 副作用域空契约 / 写拒绝 ---------- */
console.log("Group 6: 副作用域边界");
assert.deepEqual((await call("GET", `/api/chapters/${chapter.data.id}/locks`)).data, { items: [], locks: [] });
assert.deepEqual((await call("GET", `/api/chapters/${chapter.data.id}/versions`)).data, { items: [] });
assert.equal((await call("POST", "/api/memory/extract", { chapterId: chapter.data.id })).status, 400);
assert.equal((await call("POST", "/api/ai/agent", {})).status, 400);
assert.deepEqual((await call("GET", "/api/whatever/unknown")).data, { items: [] });
ok("读空契约 / 写 400 / 未知 GET 兜底");

/* ---------- Group 7: 乐观锁 ---------- */
console.log("Group 7: expectedUpdatedAt 乐观锁");
const stale = await call("PATCH", `/api/chapters/${chapter.data.id}`, { content: "覆盖尝试", expectedUpdatedAt: "1999-01-01T00:00:00.000Z" });
assert.equal(stale.status, 409);
const fresh = await call("PATCH", `/api/chapters/${chapter.data.id}`, { content: plain, expectedUpdatedAt: patched.data.updatedAt });
assert.equal(fresh.status, 200);
ok("陈旧基线 409、正确基线 200");

/* ---------- Group 8: 上下文预览本地装配 ---------- */
console.log("Group 8: 上下文预览契约");
const ctxFull = await call("POST", "/api/ai/context", { novelId: novel.data.id, chapterId: chapter.data.id, selection: "选中片段测试", context: { contextBudget: 0 } });
assert.equal(ctxFull.status, 200);
assert.ok(Array.isArray(ctxFull.data.sections));
const ctxIds = ctxFull.data.sections.map((s) => s.id);
assert.ok(ctxIds.includes("chapter") && ctxIds.includes("selection"), "必须含本章正文与选中片段分节");
assert.ok(ctxFull.data.tokens > 0);
assert.equal(ctxFull.data.sections.find((s) => s.id === "chapter").text, plain, "预览正文与落库正文逐字一致（Group 7 后落库为 plain）");
assert.equal(ctxFull.data.budget, 0);
assert.deepEqual(ctxFull.data.dropped, []);
const ctxTight = await call("POST", "/api/ai/context", { novelId: novel.data.id, chapterId: chapter.data.id, selection: "选中片段测试", context: { contextBudget: 1 } });
assert.ok(ctxTight.data.dropped.length > 0, "超预算必须丢弃分节");
assert.ok(ctxTight.data.tokens <= 1);
const ctxGet = await call("GET", `/api/ai/context?novelId=${novel.data.id}&chapterId=${chapter.data.id}`);
assert.equal(ctxGet.status, 200);
assert.ok(Array.isArray(ctxGet.data.sections));
ok("POST/GET 同契约、预算裁剪与 dropped 语义");

/* ---------- Group 9: 连接测试本地探针 ---------- */
console.log("Group 9: 连接测试边界");
const anth = await call("POST", "/api/ai/providers", { name: "Anthropic 档", protocol: "anthropic", baseUrl: "https://api.anthropic.com", model: "claude-sonnet-4-5" });
const anthId = anth.data.profiles.find((p) => p.protocol === "anthropic").id;
const anthTest = await call("POST", "/api/ai/providers/test", { profileId: anthId });
assert.equal(anthTest.status, 200);
assert.equal(anthTest.data.ok, false);
assert.ok(anthTest.data.error.includes("绑定云端中枢"));
const oai = await call("POST", "/api/ai/providers", { name: "Mock 服务商", protocol: "openai_chat", baseUrl: "https://mock.invalid/v1", model: "mock-model", apiKey: FAKE_KEY });
const oaiId = oai.data.profiles.find((p) => p.protocol === "openai_chat").id;
let testAuth = null;
globalThis.fetch = async (url, init) => {
  testAuth = new Headers(init?.headers ?? {}).get("authorization");
  return new Response(JSON.stringify({ choices: [{ message: { content: "pong" } }] }), { status: 200, headers: { "content-type": "application/json" } });
};
const oaiTest = await call("POST", "/api/ai/providers/test", { profileId: oaiId });
globalThis.fetch = realFetch;
assert.equal(oaiTest.data.ok, true);
assert.equal(testAuth, `Bearer ${FAKE_KEY}`);
assert.ok(typeof oaiTest.data.latencyMs === "number");
assert.ok(!JSON.stringify(oaiTest.data).includes(FAKE_KEY), "测试结果不得泄露密钥");
assert.equal((await call("POST", "/api/ai/providers/test", { profileId: "local-nope" })).status, 404);
ok("直连探针 ok / 密钥仅进 Authorization / 非兼容协议明确降级");
console.log(`\nmobile-stage5: ${passed} 组断言全部通过`);
// Windows 上 SQLite 的 -wal/-shm 句柄可能比进程退出晚几十毫秒释放，直接 rm 会抛 EPERM；
// 给清理加退避重试，避免断言全过却因收尾失败把退出码拉成 1。
fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 150 });
