/**
 * 梗库「去热点化」下线路由契约测试（零外网、纯 node:assert、临时目录、跑完清理）。
 *
 * 背景：提交 717249a 把新闻/热搜实时抓取永久下线，`/api/memes/{sync,sources,history,history/pull}`
 * 四个路由保留下来只为兼容旧前端调用，必须**一律返回 HTTP 410 + code: "LIVE_SYNC_DISABLED"**，
 * 绝不能再向 memes 表灌入任何热搜数据。原 `scripts/meme-ux-history.test.mjs`（M-2 验收）验证的
 * 是这条已下线的链路，已归档到 `scripts/archive/meme-ux-history.test.mjs.archived`；
 * 本文件接手「下线契约」本身的回归保护。
 *
 * - C1 四个路由的每个导出方法都返回 410 Gone
 * - C2 响应体 code 严格等于 "LIVE_SYNC_DISABLED" 且带中文提示
 * - C3 源码级断言：路由内不得再出现任何 fetch / DB 写入 / 抓取逻辑
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-meme-live-sync-disabled-"));

const entry = path.join(dir, "entry.ts");
const out = path.join(dir, "bundle.mjs");
fs.writeFileSync(entry, [
  `export * as syncRoute from ${JSON.stringify(path.join(root, "src/yanfield/app/api/memes/sync/route.ts"))};`,
  `export * as sourcesRoute from ${JSON.stringify(path.join(root, "src/yanfield/app/api/memes/sources/route.ts"))};`,
  `export * as historyRoute from ${JSON.stringify(path.join(root, "src/yanfield/app/api/memes/history/route.ts"))};`,
  `export * as historyPullRoute from ${JSON.stringify(path.join(root, "src/yanfield/app/api/memes/history/pull/route.ts"))};`,
].join("\n"), "utf8");

await esbuild.build({
  entryPoints: [entry],
  outfile: out,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  external: ["node:sqlite"],
  alias: {
    "@": path.join(root, "src/yanfield"),
    "next/server": path.join(root, "src/shims/next-server.ts"),
  },
  logLevel: "silent",
});

const mod = await import(pathToFileURL(out).href);
const { syncRoute, sourcesRoute, historyRoute, historyPullRoute } = mod;

/** 路由文件相对路径 → [模块, 导出方法名列表]。 */
const CONTRACT = [
  ["src/yanfield/app/api/memes/sync/route.ts", syncRoute, ["POST", "GET"]],
  ["src/yanfield/app/api/memes/sources/route.ts", sourcesRoute, ["GET", "POST", "PATCH", "DELETE"]],
  ["src/yanfield/app/api/memes/history/route.ts", historyRoute, ["GET", "POST"]],
  ["src/yanfield/app/api/memes/history/pull/route.ts", historyPullRoute, ["POST"]],
];

const jsonRequest = (method) =>
  new Request("http://yanfield.local/yanfield/api/memes", {
    method,
    headers: { "content-type": "application/json" },
    body: method === "GET" ? undefined : JSON.stringify({}),
  });

try {
  /* ======================================================================
   * C1 + C2：每个下线路由的每个方法都必须 410 + LIVE_SYNC_DISABLED
   * ==================================================================== */
  let checked = 0;
  for (const [relPath, routeMod, methods] of CONTRACT) {
    for (const method of methods) {
      const handler = routeMod[method];
      assert.equal(typeof handler, "function", `${relPath} 必须导出 ${method}`);
      const res = await handler(jsonRequest(method));
      assert.equal(res.status, 410, `${relPath} ${method} 必须返回 HTTP 410（实际 ${res.status}）`);
      const body = await res.json();
      assert.equal(
        body?.error?.code,
        "LIVE_SYNC_DISABLED",
        `${relPath} ${method} 的 code 必须是 LIVE_SYNC_DISABLED`,
      );
      assert.equal(typeof body?.error?.message, "string", `${relPath} ${method} 必须带中文提示`);
      assert.ok(body.error.message.includes("去热点化"), `${relPath} ${method} 的提示必须说明已去热点化`);
      checked += 1;
    }
  }
  assert.ok(checked >= 8, `至少应覆盖 8 个路由方法（实际 ${checked}）`);
  console.log(`[meme-live-sync-disabled] C1+C2 passed (${checked} route methods all return 410 LIVE_SYNC_DISABLED)`);

  /* ======================================================================
   * C3：源码级断言——下线路由里不得残留任何抓取/落库逻辑
   * ==================================================================== */
  for (const [relPath] of CONTRACT) {
    const src = fs.readFileSync(path.join(root, relPath), "utf8");
    assert.ok(src.includes("LIVE_SYNC_DISABLED"), `${relPath} 必须硬编码 LIVE_SYNC_DISABLED`);
    assert.ok(src.includes("410"), `${relPath} 必须硬编码 410`);
    assert.ok(!/\bfetch\(/.test(src), `${relPath} 不得再发起任何网络抓取`);
    assert.ok(!/from\s+"@\/lib\/db/.test(src), `${relPath} 不得再访问数据库`);
    assert.ok(!/insertMeme|upsertMeme|saveMeme/.test(src), `${relPath} 不得再向 memes 表写入`);
  }
  console.log("[meme-live-sync-disabled] C3 passed (no fetch / no DB write left in the retired routes)");

  console.log("[meme-live-sync-disabled] ALL GROUPS PASSED");
} catch (error) {
  console.error("[meme-live-sync-disabled] FAILED:", error);
  process.exitCode = 1;
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
