/**
 * 阶段 4b-4A 静态/接口/移动本地回归（零外网、临时 SQLite、临时打包）：
 *  - P1-23：金句库按稳定 ID 幂等增删、并发不丢失、200 上限与既有顺序；
 *  - 服务端 POST /api/settings 原子金句操作、原 PATCH 兼容与字段校验；
 *  - 移动本地 localFetch 原子设置读写（IndexedDB 单事务 / 内存同步更新）；
 *  - 三个客户端入口禁止再用 GET/整数组 PATCH 或本地 update 乐观写金句。
 * 修复前先在旧实现上留失败证据，再实现最小修复。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const abs = (rel) => path.join(root, rel);
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-remediation-4b4a-"));
const dbPath = path.join(tmpDir, "yanfield.db");

process.env.YANFIELD_DB_PATH = dbPath;
process.env.YANFIELD_IN_DSH = "0";
process.env.YANFIELD_ALLOW_LOCAL_AI_FOR_TEST = "1";
delete process.env.YANFIELD_SECRET_KEY;
delete process.env.YANFIELD_DATA_DIR;
delete process.env.DEEPSEEK_API_KEY;
delete process.env.YANFIELD_ACCESS_TOKEN;

/* ------------------------------ 打包现有模块 ------------------------------ */

const bundlePath = path.join(tmpDir, "modules.mjs");
const entryPath = path.join(tmpDir, "entry.ts");
const modules = [
  ["settingsRoute", "src/yanfield/app/api/settings/route.ts"],
  ["settingsLib", "src/yanfield/app/api/_lib/settings.ts"],
  ["repo", "src/yanfield/lib/repo.ts"],
  ["db", "src/yanfield/lib/db/index.ts"],
  ["localApi", "src/yanfield/lib/mobile/local-api.ts"],
  ["localStore", "src/yanfield/lib/mobile/local-store.ts"],
  ["goldenSnippets", "src/yanfield/lib/golden-snippets.ts"],
];
fs.writeFileSync(
  entryPath,
  modules.map(([name, rel]) => `export * as ${name} from ${JSON.stringify(abs(rel))};`).join("\n"),
  "utf8",
);
await esbuild.build({
  entryPoints: [entryPath],
  outfile: bundlePath,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  external: ["node:sqlite"],
  alias: {
    "@": abs("src/yanfield"),
    "next/server": abs("src/shims/next-server.ts"),
  },
  logLevel: "silent",
});
const mod = await import(pathToFileURL(bundlePath).href);
const { settingsRoute, settingsLib, localApi, localStore, goldenSnippets } = mod;

const ctx = { params: Promise.resolve({}) };
function jsonRequest(method, body) {
  return new Request("http://yanfield.local/api/settings", {
    method,
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
async function callRoute(method, body) {
  const handler = settingsRoute[method];
  assert.equal(typeof handler, "function", `settings 路由必须导出 ${method}`);
  const res = await handler(jsonRequest(method, body), ctx);
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data };
}
async function getSettings() {
  const res = await callRoute("GET");
  assert.equal(res.status, 200, "GET /api/settings 必须成功：" + JSON.stringify(res.data));
  return res.data;
}
async function patchSettings(body) {
  return callRoute("PATCH", body);
}
async function mutateGoldenSnippets(op) {
  return callRoute("POST", { goldenSnippetsOp: op });
}
async function seedSnippets(snippets) {
  const res = await patchSettings({ goldenSnippets: snippets });
  assert.equal(res.status, 200, "seed goldenSnippets 必须成功：" + JSON.stringify(res.data));
  return res.data;
}
const snippet = (id, text = `金句-${id}`, tag = "金句") => ({
  id,
  tag,
  text,
  createdAt: "2026-01-01T00:00:00.000Z",
});
const idsOf = (settings) => (settings.goldenSnippets ?? []).map((item) => item.id);

const passed = [];
const failures = [];
async function test(name, fn) {
  try {
    const detail = await fn();
    passed.push(name);
    console.log(`  ✓ ${name}${detail !== undefined ? " · " + JSON.stringify(detail) : ""}`);
  } catch (error) {
    failures.push({ name, message: error instanceof Error ? error.stack || error.message : String(error) });
    console.error(`  ✗ ${name} · ${error instanceof Error ? error.message : String(error)}`);
  }
}

function delay(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

function makeSlowStore(base) {
  let chain = Promise.resolve();
  return {
    get: async (s, k) => { const value = await base.get(s, k); await delay(12); return value; },
    put: async (s, k, v) => { await delay(12); return base.put(s, k, v); },
    delete: async (s, k) => base.delete(s, k),
    list: async (s) => base.list(s),
    snapshot: async () => base.snapshot(),
    restore: async (data) => base.restore(data),
    update: (s, k, updater) => {
      const task = chain.then(async () => {
        const current = await base.get(s, k);
        const next = updater(current);
        await base.put(s, k, next);
        return next;
      });
      chain = task.catch(() => undefined);
      return task;
    },
  };
}

async function callLocal(method, url, body) {
  const init = { method };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers = { "Content-Type": "application/json" };
  }
  const res = await localApi.localFetch(url, init);
  const data = await res.json();
  return { status: res.status, data };
}

try {
  await test("01 金句操作并发新增/删除不丢失其他来源（S → A → B → 删除 S）", async () => {
    await seedSnippets([snippet("s")]);
    const snapshot = await getSettings();
    assert.deepEqual(idsOf(snapshot), ["s"]);
    const addedA = await mutateGoldenSnippets({ op: "add", snippet: snippet("a", "编辑器外部新增A", "选区") });
    assert.equal(addedA.status, 200, "POST /api/settings 原子新增 A 必须成功：" + JSON.stringify(addedA.data));
    assert.deepEqual(idsOf(addedA.data), ["a", "s"], "新增 A 必须保留 S");
    const addedB = await mutateGoldenSnippets({ op: "add", snippet: snippet("b", "设置新增B") });
    assert.equal(addedB.status, 200);
    assert.deepEqual(idsOf(addedB.data), ["b", "a", "s"], "设置新增 B 必须保留 B/A/S，不得按旧快照覆盖 A");
    const removedS = await mutateGoldenSnippets({ op: "remove", id: "s" });
    assert.equal(removedS.status, 200);
    assert.deepEqual(idsOf(removedS.data), ["b", "a"], "另一路删除 S 必须只移除 S 并保留 A/B");
    const reloaded = await getSettings();
    assert.deepEqual(idsOf(reloaded), ["b", "a"]);
    assert.ok(reloaded.aiPricing && typeof reloaded.aiPricing.inputPerMillion === "number", "响应必须保留 aiPricing 生效值");
    return { ids: idsOf(reloaded) };
  });

  await test("02 同 ID 重试幂等、并发同 ID 去重、增删交错保持顺序", async () => {
    await seedSnippets([snippet("seed-1"), snippet("seed-2")]);
    const first = await mutateGoldenSnippets({ op: "add", snippet: snippet("same", "同ID重试") });
    assert.equal(first.status, 200);
    assert.deepEqual(idsOf(first.data), ["same", "seed-1", "seed-2"]);
    const second = await mutateGoldenSnippets({ op: "add", snippet: snippet("same", "同ID重试") });
    assert.equal(second.status, 200);
    assert.deepEqual(idsOf(second.data), ["same", "seed-1", "seed-2"], "同 ID 重复新增不得重复、移动或改写顺序");
    assert.equal(second.data.goldenSnippets.length, 3);

    await seedSnippets([snippet("seed-1"), snippet("seed-2")]);
    const pair = await Promise.all([
      mutateGoldenSnippets({ op: "add", snippet: snippet("race", "并发同ID") }),
      mutateGoldenSnippets({ op: "add", snippet: snippet("race", "并发同ID") }),
    ]);
    assert.deepEqual(pair.map((item) => item.status), [200, 200]);
    let current = await getSettings();
    assert.equal(current.goldenSnippets.filter((item) => item.id === "race").length, 1, "并发同 ID 只能落一条");
    assert.deepEqual(idsOf(current), ["race", "seed-1", "seed-2"]);

    await seedSnippets([snippet("a"), snippet("b"), snippet("c")]);
    const interleaved = await Promise.all([
      mutateGoldenSnippets({ op: "add", snippet: snippet("z", "交错新增") }),
      mutateGoldenSnippets({ op: "remove", id: "a" }),
    ]);
    assert.deepEqual(interleaved.map((item) => item.status), [200, 200]);
    current = await getSettings();
    assert.deepEqual(idsOf(current), ["z", "b", "c"], "新增与删除交错后应为 [z,b,c]，不得误删、复活或乱序");
    return { ids: idsOf(current) };
  });

  await test("03 200 上限、删除缺失/重复删除、新增已存在不落盘重复", async () => {
    const full = Array.from({ length: 200 }, (_, index) => snippet(`s${index}`, `金句${index}`));
    await seedSnippets(full);
    const existing = await mutateGoldenSnippets({ op: "add", snippet: snippet("s50", "已存在重复") });
    assert.equal(existing.status, 200);
    assert.equal(existing.data.goldenSnippets.length, 200);
    assert.deepEqual(idsOf(existing.data), full.map((item) => item.id), "新增已存在 ID 不得改变顺序或长度");
    assert.equal(existing.data.goldenSnippets[50].text, "金句50", "已存在 ID 不得被覆盖或移动");

    const capped = await mutateGoldenSnippets({ op: "add", snippet: snippet("newest", "超出上限新增") });
    assert.equal(capped.status, 200);
    assert.equal(capped.data.goldenSnippets.length, 200, "新增后仍须保持 200 上限");
    assert.deepEqual(idsOf(capped.data), ["newest", ...full.slice(0, 199).map((item) => item.id)], "新增置顶并淘汰最旧一条");
    assert.equal(idsOf(capped.data).includes("s199"), false, "上限淘汰必须是最旧一条");
    assert.equal(idsOf(capped.data).includes("s0"), true, "其余既有顺序必须保留");

    const ghost = await mutateGoldenSnippets({ op: "remove", id: "ghost" });
    assert.equal(ghost.status, 200);
    assert.deepEqual(idsOf(ghost.data), idsOf(capped.data), "删除不存在 ID 必须幂等无变化");

    const removed = await mutateGoldenSnippets({ op: "remove", id: "newest" });
    assert.equal(removed.status, 200);
    assert.equal(removed.data.goldenSnippets.length, 199);
    const removedAgain = await mutateGoldenSnippets({ op: "remove", id: "newest" });
    assert.equal(removedAgain.status, 200);
    assert.deepEqual(idsOf(removedAgain.data), idsOf(removed.data), "重复删除同一 ID 必须幂等");
    return { length: removed.data.goldenSnippets.length };
  });

  await test("04 无关设置字段与金句操作并发、原 PATCH 兼容与字段校验", async () => {
    await patchSettings({ editorFontSize: 18, dailyWordGoal: 3000, theme: "light" });
    await seedSnippets([snippet("s", "待删S")]);
    const results = await Promise.all([
      patchSettings({ editorFontSize: 22 }),
      mutateGoldenSnippets({ op: "add", snippet: snippet("a", "并发A") }),
      patchSettings({ dailyWordGoal: 4321 }),
      mutateGoldenSnippets({ op: "remove", id: "s" }),
    ]);
    assert.deepEqual(results.map((item) => item.status), [200, 200, 200, 200], "并发操作必须全部成功：" + JSON.stringify(results.map((r) => r.data)));
    const current = await getSettings();
    assert.equal(current.editorFontSize, 22, "PATCH 标量不得被金句操作覆盖");
    assert.equal(current.dailyWordGoal, 4321, "两个并发 PATCH 的不同字段都不得丢失");
    assert.deepEqual(idsOf(current), ["a"], "并发增删金句结果必须正确");

    const legacy = await patchSettings({
      goldenSnippets: [
        { id: "legacy", tag: " 标签 ", text: " 内容 ", createdAt: "2026-01-02T00:00:00.000Z" },
        { id: "", tag: "忽略", text: "空 ID" },
        { id: "empty", tag: "忽略", text: "   " },
      ],
    });
    assert.equal(legacy.status, 200, "原 PATCH 整数组写入必须保持兼容");
    assert.deepEqual(legacy.data.goldenSnippets, [
      { id: "legacy", tag: "标签", text: "内容", createdAt: "2026-01-02T00:00:00.000Z" },
    ], "原 PATCH 必须保留 trim/filter 规范化");
    assert.equal(legacy.data.editorFontSize, 22, "整数组写入不得影响其他字段");

    const tooMany = Array.from({ length: 201 }, (_, index) => snippet(`x${index}`));
    const tooManyRes = await patchSettings({ goldenSnippets: tooMany });
    assert.equal(tooManyRes.status, 400, "超过 200 上限必须 400");
    assert.match(String(tooManyRes.data?.error), /goldenSnippets 格式不正确/);
    const badShape = await patchSettings({ goldenSnippets: "bad" });
    assert.equal(badShape.status, 400);
    const badScalar = await patchSettings({ editorFontSize: "big" });
    assert.equal(badScalar.status, 400);
    assert.match(String(badScalar.data?.error), /必须是数字/);
    const unknown = await patchSettings({ notARealField: 1 });
    assert.equal(unknown.status, 400);
    assert.match(String(unknown.data?.error), /没有可更新的设置字段/);
    const reloaded = await getSettings();
    assert.deepEqual(idsOf(reloaded), ["legacy"], "失败请求不得改动已存金句");
    assert.equal(reloaded.editorFontSize, 22, "失败请求不得改动其他设置");
    return { legacyIds: idsOf(reloaded) };
  });

  await test("05 POST 非法金句操作拒绝且不写库", async () => {
    await seedSnippets([snippet("keep-1"), snippet("keep-2")]);
    const invalidBodies = [
      {},
      { goldenSnippetsOp: null },
      { goldenSnippetsOp: "bad" },
      { goldenSnippetsOp: { op: "replace", goldenSnippets: [] } },
      { goldenSnippetsOp: { op: "add" } },
      { goldenSnippetsOp: { op: "add", snippet: { id: "", tag: "t", text: "x" } } },
      { goldenSnippetsOp: { op: "add", snippet: { id: "x", tag: "t", text: "   " } } },
      { goldenSnippetsOp: { op: "add", snippet: { id: "x", tag: 1, text: "x" } } },
      { goldenSnippetsOp: { op: "remove" } },
      { goldenSnippetsOp: { op: "remove", id: "   " } },
      { goldenSnippetsOp: { op: "remove", id: 3 } },
    ];
    for (const body of invalidBodies) {
      const res = await callRoute("POST", body);
      assert.equal(res.status, 400, "非法 POST 必须 400：" + JSON.stringify(body) + " → " + JSON.stringify(res.data));
      assert.equal(typeof res.data?.error, "string", "错误体必须含 error 文案");
    }
    const current = await getSettings();
    assert.deepEqual(idsOf(current), ["keep-1", "keep-2"], "非法操作不得修改金句库");
    return { checked: invalidBodies.length };
  });

  await test("06 移动本地模式：原子金句增删、并发、上限与整数组校验", async () => {
    const memory = localStore.createMemoryLocalStore();
    localStore.setLocalStoreForTest(memory);
    const baseUrl = "http://127.0.0.1/yanfield/api/settings";
    const init = await callLocal("GET", baseUrl);
    assert.equal(init.status, 200);
    const seeded = await callLocal("PATCH", baseUrl, { goldenSnippets: [snippet("s", "本地S")], editorFontSize: 20 });
    assert.equal(seeded.status, 200);
    const addedA = await callLocal("POST", baseUrl, {
      goldenSnippetsOp: { op: "add", snippet: snippet("a", "本地新增A") },
    });
    assert.equal(addedA.status, 200, "移动本地 POST /api/settings 必须支持原子新增：" + JSON.stringify(addedA.data));
    assert.deepEqual(idsOf(addedA.data), ["a", "s"]);
    const addedB = await callLocal("POST", baseUrl, {
      goldenSnippetsOp: { op: "add", snippet: snippet("b", "本地新增B") },
    });
    assert.equal(addedB.status, 200);
    assert.deepEqual(idsOf(addedB.data), ["b", "a", "s"]);
    const removed = await callLocal("POST", baseUrl, { goldenSnippetsOp: { op: "remove", id: "s" } });
    assert.equal(removed.status, 200);
    assert.deepEqual(idsOf(removed.data), ["b", "a"]);

    const concurrent = await Promise.all([
      callLocal("POST", baseUrl, { goldenSnippetsOp: { op: "add", snippet: snippet("c", "并发C") } }),
      callLocal("POST", baseUrl, { goldenSnippetsOp: { op: "add", snippet: snippet("d", "并发D") } }),
      callLocal("POST", baseUrl, { goldenSnippetsOp: { op: "remove", id: "a" } }),
      callLocal("PATCH", baseUrl, { editorFontSize: 21 }),
    ]);
    assert.deepEqual(concurrent.map((item) => item.status), [200, 200, 200, 200]);
    const afterConcurrent = await callLocal("GET", baseUrl);
    assert.equal(afterConcurrent.data.editorFontSize, 21);
    const concurrentIds = idsOf(afterConcurrent.data);
    assert.equal(concurrentIds.length, 3, "并发增删后应有 b,c,d：" + JSON.stringify(concurrentIds));
    assert.deepEqual([...concurrentIds].sort(), ["b", "c", "d"], "本地并发不得丢失或复活");

    const dup = await callLocal("POST", baseUrl, { goldenSnippetsOp: { op: "add", snippet: snippet("c", "重复C") } });
    assert.equal(dup.status, 200);
    assert.equal(idsOf(dup.data).filter((id) => id === "c").length, 1, "本地同 ID 重试必须幂等");

    const full = Array.from({ length: 200 }, (_, index) => snippet(`l${index}`, `本地${index}`));
    const fullRes = await callLocal("PATCH", baseUrl, { goldenSnippets: full });
    assert.equal(fullRes.status, 200, "本地 PATCH 200 条应成功：" + JSON.stringify(fullRes.data)?.slice(0, 200));
    const overflow = await callLocal("POST", baseUrl, { goldenSnippetsOp: { op: "add", snippet: snippet("l-new", "本地新增") } });
    assert.equal(overflow.status, 200);
    assert.equal(overflow.data.goldenSnippets.length, 200);
    assert.equal(overflow.data.goldenSnippets[0].id, "l-new");
    assert.equal(idsOf(overflow.data).includes("l199"), false);
    const badArray = await callLocal("PATCH", baseUrl, { goldenSnippets: new Array(201).fill(snippet("x")) });
    assert.equal(badArray.status, 400, "本地 PATCH 超过 200 上限必须 400");
    const badOp = await callLocal("POST", baseUrl, { goldenSnippetsOp: { op: "add", snippet: { id: "", text: "" } } });
    assert.equal(badOp.status, 400, "本地非法金句操作必须 400");
    return { ids: concurrentIds };
  });

  await test("07 移动本地模式：并发 PATCH 不同设置字段不丢失（原子读改写）", async () => {
    const base = localStore.createMemoryLocalStore();
    const slow = makeSlowStore(base);
    localStore.setLocalStoreForTest(slow);
    const baseUrl = "http://127.0.0.1/yanfield/api/settings";
    const seeded = await base.put("settings", "app", {
      ...(await (async () => {
        const res = await callLocal("GET", baseUrl);
        return res.data;
      })()),
      theme: "light",
      editorFontSize: 18,
      dailyWordGoal: 3000,
    });
    void seeded;
    const [r1, r2] = await Promise.all([
      callLocal("PATCH", baseUrl, { theme: "dark" }),
      callLocal("PATCH", baseUrl, { dailyWordGoal: 4321 }),
    ]);
    assert.deepEqual([r1.status, r2.status], [200, 200]);
    const current = await callLocal("GET", baseUrl);
    assert.equal(current.data.theme, "dark", "并发 PATCH 的 theme 不得丢失：" + JSON.stringify(current.data));
    assert.equal(current.data.dailyWordGoal, 4321, "并发 PATCH 的 dailyWordGoal 不得丢失");
    return { theme: current.data.theme, dailyWordGoal: current.data.dailyWordGoal };
  });

  await test("08 三个设置金句入口静态红线：不得 GET 后 PATCH 整数组或 update 乐观写", async () => {
    const files = [
      "src/yanfield/components/settings/StyleAssetsSection.tsx",
      "src/yanfield/components/editor/SelectionToolbar.tsx",
      "src/yanfield/components/spark/SparkInbox.tsx",
    ];
    const source = Object.fromEntries(files.map((file) => [file, fs.readFileSync(abs(file), "utf8")]));
    for (const file of files) {
      const text = source[file];
      assert.equal(/update\s*\(\s*\{\s*goldenSnippets/.test(text), false, `${file} 不得再通过本地 update 写 goldenSnippets`);
      assert.equal(/apiPatch\s*(?:<[^>]*>)?\s*\(\s*["']\/api\/settings["']/.test(text), false, `${file} 不得 PATCH /api/settings 整数组`);
      assert.equal(/apiGet\s*(?:<[^>]*>)?\s*\(\s*["']\/api\/settings["']/.test(text), false, `${file} 不得先 GET /api/settings 再写整数组`);
      assert.ok(/goldenSnippetsOp/.test(text) || /mutateGoldenSnippets|requestGoldenSnippets/.test(text), `${file} 必须走统一原子金句操作`);
    }
    return { checked: files.length };
  });

  await test("09 移动端语义与闪念版本身份：移动本地写闪念明确拒绝、同文同 ID/改文新 ID 且不覆盖旧条目", async () => {
    const memory = localStore.createMemoryLocalStore();
    localStore.setLocalStoreForTest(memory);
    const baseUrl = "http://127.0.0.1/yanfield/api/settings";
    const oldId = goldenSnippets.versionedSnippetId("gs-spark-sp-note-m", "旧闪念正文");
    const sameId = goldenSnippets.versionedSnippetId("gs-spark-sp-note-m", "  旧闪念正文  ");
    const newId = goldenSnippets.versionedSnippetId("gs-spark-sp-note-m", "修改后的闪念正文");
    assert.equal(oldId, sameId, "同内容（含首尾空白规范化后）必须得到同一版本 ID");
    assert.notEqual(oldId, newId, "正文改变必须得到新的版本 ID");
    assert.match(oldId, /^gs-spark-sp-note-m-[a-z0-9]+$/);
    const addOld = await callLocal("POST", baseUrl, { goldenSnippetsOp: { op: "add", snippet: snippet(oldId, "旧闪念正文", "闪念") } });
    assert.equal(addOld.status, 200);
    const addNew = await callLocal("POST", baseUrl, { goldenSnippetsOp: { op: "add", snippet: snippet(newId, "修改后的闪念正文", "闪念") } });
    assert.equal(addNew.status, 200);
    assert.deepEqual(idsOf(addNew.data), [newId, oldId], "移动本地模式改文后新版本独立入库且保留旧金句");
    const localSpark = await callLocal("PATCH", "http://127.0.0.1/yanfield/api/spark/sp-note-m", { status: "converted", expectedUpdatedAt: "2026-01-01T00:00:00.000Z" });
    assert.equal(localSpark.status, 400, "移动本地模式写闪念为服务端域，必须明确拒绝而非静默标记 converted");
    assert.match(String(localSpark.data?.error), /本地离线模式不支持/);
    const stubSpark = await callLocal("GET", "http://127.0.0.1/yanfield/api/spark");
    assert.deepEqual(stubSpark.data, { items: [] });
    return { oldId, newId, localSpark: localSpark.status };
  });

  await test("10 金句规范化幂等与 Unicode 边界：4000 上限、尾空白归一、无孤立代理，版本 ID/POST/移动本地/改写保护一致", async () => {
    const normalize = goldenSnippets.normalizeGoldenSnippetEntry;
    const han = "汉".repeat(3999);
    const rawCases = [
      ["空格+尾文", han + " " + "尾文"],
      ["换行+尾文", han + "\n" + "尾文"],
      ["CRLF+尾文", han + "\r\n" + "尾文"],
      ["Emoji+尾文", han + "😀" + "尾文"],
    ];
    for (const [label, raw] of rawCases) {
      const first = normalize({ id: "b-" + label, tag: " 闪念 ", text: raw, createdAt: "2026-01-01T00:00:00.000Z" });
      assert.ok(first, label + " 应可规范化");
      assert.equal(first.text, han, label + " 规范化正文必须统一为 3999 汉字：" + first.text.length);
      assert.equal(first.text.length <= 4000, true, label + " 不得超过 4000 上限");
      assert.equal(/[\uD800-\uDFFF]/.test(first.text), false, label + " 不得产生孤立代理项");
      const second = normalize(first);
      assert.deepEqual(second, first, label + " 重复规范化必须幂等");
      assert.equal(goldenSnippets.versionedSnippetId("gs-spark-u", raw), goldenSnippets.versionedSnippetId("gs-spark-u", first.text), label + " 版本 ID 必须基于同一规范化结果");
    }
    const longRaw = "长".repeat(4500);
    const long = normalize({ id: "long", tag: "闪念", text: longRaw });
    assert.equal(long.text, "长".repeat(4000), "普通长文保持 4000 上限");
    assert.deepEqual(normalize(long), long, "普通长文重复规范化幂等");
    const trimmed = normalize({ id: "trim", tag: " 标签 ", text: " \t甲乙 丙\n " });
    assert.equal(trimmed.text, "甲乙 丙", "首尾空白归一且保留内部空白");
    assert.equal(trimmed.tag, "标签");
    assert.deepEqual(normalize(trimmed), trimmed);
    assert.notEqual(goldenSnippets.versionedSnippetId("gs-spark-x", han + "甲"), goldenSnippets.versionedSnippetId("gs-spark-x", han + "乙"), "截断范围内的可见尾文不同必须得到不同版本 ID");
    assert.notEqual(goldenSnippets.versionedSnippetId("gs-spark-x", "正文甲"), goldenSnippets.versionedSnippetId("gs-spark-x", "正文乙"));

    // 服务端 POST：客户端先规范化再提交，服务端再次规范化必须得到同一结果（不再误报人工改写）
    await seedSnippets([]);
    const rawSpace = han + " " + "尾文";
    const opSpace = { op: "add", snippet: { id: "boundary-space", tag: "闪念", text: rawSpace, createdAt: "2026-01-01T00:00:00.000Z" } };
    const added = await mutateGoldenSnippets(opSpace);
    assert.equal(added.status, 200, "边界长文 POST 必须成功：" + JSON.stringify(added.data));
    assert.equal(added.data.goldenSnippets.length, 1);
    assert.equal(added.data.goldenSnippets[0].text, han, "服务端入库结果必须与客户端规范化一致");
    const addedAgain = await mutateGoldenSnippets(opSpace);
    assert.equal(addedAgain.status, 200);
    assert.equal(addedAgain.data.goldenSnippets.length, 1, "同版重试仅一条");
    assert.equal(addedAgain.data.goldenSnippets[0].text, han);

    // 已存在同 ID 被人工改写：服务端不覆盖，返回实际条目可被客户端检测为不一致
    await patchSettings({ goldenSnippets: [{ ...added.data.goldenSnippets[0], text: "人工改写后的内容" }] });
    const conflict = await mutateGoldenSnippets(opSpace);
    assert.equal(conflict.status, 200);
    assert.equal(conflict.data.goldenSnippets[0].text, "人工改写后的内容", "同 ID 人工改写不得被覆盖");
    assert.notEqual(conflict.data.goldenSnippets[0].text, han, "实际返回内容与预期规范化正文不一致，客户端应拒绝标记转换");

    // 移动本地模式：同一规范化与幂等语义
    const memory = localStore.createMemoryLocalStore();
    localStore.setLocalStoreForTest(memory);
    const baseUrl = "http://127.0.0.1/yanfield/api/settings";
    const rawEmoji = han + "😀" + "尾文";
    const mobileOp = { goldenSnippetsOp: { op: "add", snippet: { id: "boundary-emoji", tag: "闪念", text: rawEmoji, createdAt: "2026-01-01T00:00:00.000Z" } } };
    const mobileFirst = await callLocal("POST", baseUrl, mobileOp);
    assert.equal(mobileFirst.status, 200, "移动本地边界长文 POST 必须成功：" + JSON.stringify(mobileFirst.data));
    assert.equal(mobileFirst.data.goldenSnippets.length, 1);
    assert.equal(mobileFirst.data.goldenSnippets[0].text, han, "移动本地入库结果必须与统一规范化一致");
    assert.equal(/[\uD800-\uDFFF]/.test(mobileFirst.data.goldenSnippets[0].text), false);
    const mobileSecond = await callLocal("POST", baseUrl, mobileOp);
    assert.equal(mobileSecond.status, 200);
    assert.equal(mobileSecond.data.goldenSnippets.length, 1, "移动本地同版重试仅一条");
    return { cases: rawCases.length + 1, long: long.text.length, storedLength: added.data.goldenSnippets[0].text.length };
  });
} finally {
  try { mod.db.closeDatabase(); } catch { /* ignore */ }
  const resolved = path.resolve(tmpDir);
  const tmpRoot = path.resolve(os.tmpdir());
  if (resolved.startsWith(tmpRoot + path.sep) && path.basename(resolved).startsWith("yanfield-remediation-4b4a-")) {
    fs.rmSync(resolved, { recursive: true, force: true });
  }
}

console.log(`[remediation-4b4a] passed=${passed.length} failed=${failures.length}`);
if (failures.length > 0) {
  for (const failure of failures) console.error(`[remediation-4b4a] FAILED ${failure.name}\n${failure.message}`);
  process.exit(1);
}
