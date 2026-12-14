/**
 * 洁净室 Phase CR-1a 契约测试（test-first）：锁定 12 个核心 HTTP / 后端基础模块的公开行为。
 *
 * 覆盖：
 *  - http.ts：分段路由优先级、`:param` 解码与非法编码 400、404 / 405、requestRejection 401·403·429、
 *    请求体上限 413 与 /api/backup/import 放宽、工作区变更锁 409 WORKSPACE_BUSY 与恢复/导入豁免、
 *    安全响应头补齐且不覆盖处理器显式值、流式响应背压（write()===false → 等 drain）、
 *    客户端 close 触发 reader.cancel 与请求 AbortSignal 中止、未捕获异常 500 且脱敏。
 *  - shims/next-server.ts：NextResponse.json 的状态码 / 头 / JSON 序列化。
 *  - lib/api-utils.ts：ApiError / ZodError / 普通 Error → 状态码与 JSON 结构映射。
 *  - 9 个 lib 基础工具模块的公开函数与边界输入。
 *
 * 纯 node:assert + 临时目录，零外网：esbuild 打包时把 src/generated/routes.js 换成
 * 测试内联的 fixture 路由表（真实路由表会牵入 173 个 route 模块与 postcss/sanitize-html，
 * 无法在纯 ESM 下加载，也不该被契约测试耦合）。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-cr1a-"));
process.env.YANFIELD_DB_PATH = path.join(dir, "yanfield.db");
process.env.YANFIELD_IN_DSH = "0";
process.env.YANFIELD_ALLOW_LOCAL_AI_FOR_TEST = "1";
delete process.env.YANFIELD_SECRET_KEY;
delete process.env.YANFIELD_DATA_DIR;

const abs = (rel) => path.join(root, rel);

/* ------------------------------------------------------------------ *
 * fixture 路由表：替代 src/generated/routes.js
 * ------------------------------------------------------------------ */
const fixtureSource = String.raw`
export const state = { hits: [], canceled: false, abortedSignal: null };

const json = (value, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
const hit = (name) => {
  state.hits.push(name);
  return name;
};

const routes = [
  { pattern: "/api/static/leaf", handlers: { GET: async () => json({ hit: hit("static-leaf") }) } },
  {
    pattern: "/api/static/:id",
    handlers: { GET: async (req, ctx) => json({ hit: hit("static-param"), params: await ctx.params }) },
  },
  { pattern: "/api/:scope/leaf", handlers: { GET: async () => json({ hit: hit("wildcard-leaf") }) } },
  {
    pattern: "/api/items/:id/meta",
    handlers: { GET: async (req, ctx) => json({ hit: hit("items-id-meta"), params: await ctx.params }) },
  },
  {
    pattern: "/api/items/:slug/preview",
    handlers: { GET: async (req, ctx) => json({ hit: hit("items-slug-preview"), params: await ctx.params }) },
  },
  {
    pattern: "/api/multi/:a/:b",
    handlers: {
      GET: async (req, ctx) => {
        const params = await ctx.params;
        return json({ a: params.a, b: params.b, count: Object.keys(params).length });
      },
    },
  },
  {
    pattern: "/api/decode/:value",
    handlers: { GET: async (req, ctx) => json({ value: (await ctx.params).value }) },
  },
  { pattern: "/api/only-get", handlers: { GET: async () => json({ ok: true }) } },
  {
    pattern: "/api/held",
    handlers: {
      GET: async () => json({ method: "GET" }),
      POST: async (req) => json({ method: "POST", bytes: (await req.arrayBuffer()).byteLength }),
    },
  },
  {
    pattern: "/api/backup/import",
    handlers: { POST: async (req) => json({ imported: (await req.arrayBuffer()).byteLength }) },
  },
  {
    pattern: "/api/recovery/status",
    handlers: { POST: async () => json({ recovery: "post" }), GET: async () => json({ recovery: "get" }) },
  },
  {
    pattern: "/api/headers",
    handlers: {
      GET: async () =>
        new Response(JSON.stringify({ ok: true }), {
          headers: { "content-type": "application/json", "x-frame-options": "SAMEORIGIN", "x-trace-id": "trace-cr1a" },
        }),
    },
  },
  {
    pattern: "/api/stream",
    handlers: {
      GET: async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              for (const text of ["alpha", "beta", "gamma"]) controller.enqueue(new TextEncoder().encode(text));
              controller.close();
            },
          }),
          { headers: { "content-type": "text/plain", "content-length": "9999", "transfer-encoding": "chunked" } },
        ),
    },
  },
  { pattern: "/api/stream-null", handlers: { GET: async () => new Response(null, { status: 204 }) } },
  {
    pattern: "/api/stream-cancel",
    handlers: {
      GET: async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode("first"));
            },
            cancel() {
              state.canceled = true;
            },
          }),
        ),
    },
  },
  {
    pattern: "/api/boom",
    handlers: {
      GET: async () => {
        throw new Error("gateway exploded at sk-abcdef1234567890 via ?token=supersecret");
      },
    },
  },
  {
    pattern: "/api/status-error",
    handlers: {
      GET: async () => {
        throw Object.assign(new Error("teapot"), { status: 418 });
      },
    },
  },
  {
    pattern: "/api/signal",
    handlers: {
      GET: async (req) => {
        await new Promise((resolve) => setTimeout(resolve, 60));
        state.abortedSignal = req.signal.aborted;
        return json({ aborted: req.signal.aborted });
      },
    },
  },
];

export { routes };
`;

const fixturePath = path.join(dir, "fixture-routes.mjs");
fs.writeFileSync(fixturePath, fixtureSource, "utf8");

const entry = path.join(dir, "cr1a-entry.ts");
fs.writeFileSync(
  entry,
  [
    `export * as http from ${JSON.stringify(abs("src/http.ts"))};`,
    `export * as fixture from ${JSON.stringify(fixturePath)};`,
    `export * as nextServer from ${JSON.stringify(abs("src/shims/next-server.ts"))};`,
    `export * as apiUtils from ${JSON.stringify(abs("src/yanfield/lib/api-utils.ts"))};`,
    `export * as lock from ${JSON.stringify(abs("src/yanfield/lib/workspace/mutation-lock.ts"))};`,
    `export * as appNav from ${JSON.stringify(abs("src/yanfield/lib/app-nav.ts"))};`,
    `export * as backupFormat from ${JSON.stringify(abs("src/yanfield/lib/backup-format.ts"))};`,
    `export * as backupPreferences from ${JSON.stringify(abs("src/yanfield/lib/backup-preferences.ts"))};`,
    `export * as buildInfo from ${JSON.stringify(abs("src/yanfield/lib/build-info.ts"))};`,
    `export * as chapterVersion from ${JSON.stringify(abs("src/yanfield/lib/chapter-version.ts"))};`,
    `export * as chatTitle from ${JSON.stringify(abs("src/yanfield/lib/chat-title.ts"))};`,
    `export * as cover from ${JSON.stringify(abs("src/yanfield/lib/cover.ts"))};`,
    `export * as modelSettings from ${JSON.stringify(abs("src/yanfield/lib/model-settings.ts"))};`,
    `export * as novelGoal from ${JSON.stringify(abs("src/yanfield/lib/novel-goal.ts"))};`,
    `export * as zodMod from ${JSON.stringify(abs("node_modules/zod/index.js"))};`,
    `export * as dbMod from ${JSON.stringify(abs("src/yanfield/lib/db/index.ts"))};`,
  ].join("\n"),
  "utf8",
);

const bundle = path.join(dir, "cr1a.mjs");
await esbuild.build({
  entryPoints: [entry],
  outfile: bundle,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  external: ["node:sqlite"],
  alias: {
    "@": abs("src/yanfield"),
    "next/server": abs("src/shims/next-server.ts"),
  },
  plugins: [
    {
      name: "stub-generated-routes",
      setup(build) {
        build.onResolve({ filter: /generated[\\/]routes\.js$/ }, () => ({ path: fixturePath }));
      },
    },
  ],
  logLevel: "silent",
});

const mod = await import(pathToFileURL(bundle).href);
const {
  http, fixture, nextServer, apiUtils, lock, dbMod,
  appNav, backupFormat, backupPreferences, buildInfo, chapterVersion, chatTitle, cover, modelSettings, novelGoal, zodMod,
} = mod;

/* ------------------------------------------------------------------ *
 * 测试替身
 * ------------------------------------------------------------------ */
class FakeRes extends EventEmitter {
  constructor(plan) {
    super();
    this.statusCode = 200;
    this.headers = new Map();
    this.headersSent = false;
    this.destroyed = false;
    this.ended = false;
    this.flushed = false;
    this.chunks = [];
    this.writePlan = plan ?? (() => true);
  }
  setHeader(name, value) {
    if (this.headersSent) throw new Error(`late setHeader: ${name}`);
    this.headers.set(String(name).toLowerCase(), value);
  }
  getHeader(name) {
    return this.headers.get(String(name).toLowerCase());
  }
  write(chunk) {
    this.headersSent = true;
    this.chunks.push(Buffer.from(chunk));
    return this.writePlan(this.chunks.length);
  }
  end(chunk) {
    this.headersSent = true;
    if (chunk !== undefined) this.chunks.push(Buffer.from(chunk));
    this.ended = true;
    this.emit("finish");
  }
  flushHeaders() {
    this.flushed = true;
    this.headersSent = true;
  }
  text() {
    return Buffer.concat(this.chunks).toString("utf8");
  }
  json() {
    return JSON.parse(this.text());
  }
}

function fakeReq({ method = "GET", url = "/api/static/leaf", headers = {}, chunks } = {}) {
  const req = { method, url, headers };
  if (chunks) {
    req[Symbol.asyncIterator] = async function* iterate() {
      if (typeof chunks[Symbol.asyncIterator] === "function") {
        for await (const chunk of chunks) yield chunk;
      } else {
        for (const chunk of chunks) yield chunk;
      }
    };
  }
  return req;
}

function bigChunks(count, size = 1024 * 1024) {
  return {
    *[Symbol.asyncIterator]() {
      for (let index = 0; index < count; index += 1) yield Buffer.alloc(size, 97);
    },
  };
}

const ctxNone = { get: () => undefined };
const ctxReject = (status) => ({
  get: (name) =>
    name === "connection"
      ? {
          requestRejection: () => status,
        }
      : undefined,
});
const okCtx = { get: () => ({ requestRejection: () => null }) };

async function call({ method, url, headers, chunks, ctx = okCtx, plan, prefix = "" }) {
  const res = new FakeRes(plan);
  const req = fakeReq({ method, url, headers, chunks });
  await http.handleHttp(ctx, req, res, prefix);
  return res;
}

const jsonHeadersOf = (res) => ({
  contentType: res.headers.get("content-type"),
  cache: res.headers.get("cache-control"),
  contentTypeOptions: res.headers.get("x-content-type-options"),
  frameOptions: res.headers.get("x-frame-options"),
  referrer: res.headers.get("referrer-policy"),
});

function fakeStorage(seed = {}) {
  const map = new Map(Object.entries(seed));
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    key: (index) => [...map.keys()][index] ?? null,
    get length() {
      return map.size;
    },
    dump: () => Object.fromEntries(map),
  };
}

try {
  /* ==================================================================
   * T1：静态段优先于 :param，且更深匹配优先
   * ================================================================ */
  {
    fixture.state.hits.length = 0;
    const leaf = await call({ url: "/api/static/leaf" });
    assert.equal(leaf.statusCode, 200);
    assert.equal(leaf.json().hit, "static-leaf", "全静态路径必须压过 /api/static/:id 与 /api/:scope/leaf");

    const param = await call({ url: "/api/static/other" });
    assert.equal(param.json().hit, "static-param", ":param 兄弟必须压过更浅的 /api/:scope/leaf");
    assert.deepEqual(param.json().params, { id: "other" });

    const wildcard = await call({ url: "/api/other/leaf" });
    assert.equal(wildcard.json().hit, "wildcard-leaf");

    // 同层多个不同参数名（:id / :slug）必须共存，互不覆盖（CR-1b-1）
    const idBranch = await call({ url: "/api/items/abc/meta" });
    assert.equal(idBranch.json().hit, "items-id-meta", "同层 :id 分支必须可命中");
    assert.deepEqual(idBranch.json().params, { id: "abc" });

    const slugBranch = await call({ url: "/api/items/abc/preview" });
    assert.equal(slugBranch.json().hit, "items-slug-preview", "同层 :slug 分支不得被 :id 覆盖");
    assert.deepEqual(slugBranch.json().params, { slug: "abc" });

    const missingTrailing = await call({ url: "/api/static/leaf/" });
    assert.equal(missingTrailing.statusCode, 404, "路由匹配保持严格：尾斜杠不命中");

    const prefix = await call({ url: "/yanfield/api/only-get", prefix: "/yanfield" });
    assert.equal(prefix.statusCode, 200, "prefix 必须从 pathname 上被剥掉");
    console.log("[cr1a] T1 passed (static > :param, deeper > shallower, strict trailing slash, prefix strip)");
  }

  /* ==================================================================
   * T2：:param 解码与非法百分号编码
   * ================================================================ */
  {
    const multi = await call({ url: "/api/multi/first/second" });
    assert.deepEqual({ a: multi.json().a, b: multi.json().b, count: multi.json().count }, { a: "first", b: "second", count: 2 });

    const spaced = await call({ url: "/api/decode/a%20b" });
    assert.equal(spaced.json().value, "a b");

    const cjk = await call({ url: "/api/decode/%E4%BD%A0%E5%A5%BD" });
    assert.equal(cjk.json().value, "你好");

    const encodedSlash = await call({ url: "/api/decode/a%2Fb" });
    assert.equal(encodedSlash.json().value, "a/b", "先分段再解码，%2F 不得重构路由边界");

    const invalid = await call({ url: "/api/decode/%zz" });
    assert.equal(invalid.statusCode, 400, "非法百分号编码必须 400 而不是 500");
    assert.match(invalid.json().error, /URL 路径编码无效/);
    console.log("[cr1a] T2 passed (params decoded, %2F safe, invalid escape -> 400)");
  }

  /* ==================================================================
   * T3：404 / 405
   * ================================================================ */
  {
    const unknown = await call({ url: "/api/nope/nothing" });
    assert.equal(unknown.statusCode, 404);
    assert.match(unknown.json().error, /接口不存在：GET \/api\/nope\/nothing/);
    assert.deepEqual(jsonHeadersOf(unknown), {
      contentType: "application/json; charset=utf-8",
      cache: "no-store",
      contentTypeOptions: "nosniff",
      frameOptions: "DENY",
      referrer: "no-referrer",
    });
    assert.equal(Number(unknown.headers.get("content-length")), Buffer.byteLength(unknown.text()));

    const wrongMethod = await call({ method: "POST", url: "/api/only-get", chunks: [Buffer.from("{}")] });
    assert.equal(wrongMethod.statusCode, 405);
    assert.match(wrongMethod.json().error, /POST 不被这个接口支持/);

    const headOnGet = await call({ method: "HEAD", url: "/api/only-get" });
    assert.equal(headOnGet.statusCode, 405, "HEAD 不隐式回退到 GET 处理器");
    console.log("[cr1a] T3 passed (404 message + json headers + content-length, 405 on method mismatch)");
  }

  /* ==================================================================
   * T4：requestRejection
   * ================================================================ */
  {
    const noConnection = await call({ url: "/api/only-get", ctx: ctxNone });
    assert.equal(noConnection.statusCode, 403, "无法判定时保持 fail-closed 403");
    assert.equal(noConnection.json().error, "未授权");

    for (const status of [401, 403, 429]) {
      const res = await call({ url: "/api/only-get", ctx: ctxReject(status) });
      assert.equal(res.statusCode, status);
      assert.equal(res.json().error, "未授权");
    }

    const throwing = await call({
      url: "/api/only-get",
      ctx: {
        get: () => ({
          requestRejection: () => {
            throw new Error("boom");
          },
        }),
      },
    });
    assert.equal(throwing.statusCode, 403, "rejection 抛错也必须 fail-closed");
    console.log("[cr1a] T4 passed (fail-closed 403, 401/403/429 passthrough, throw -> 403)");
  }

  /* ==================================================================
   * T5：请求体上限 413 与 /api/backup/import 放宽
   * ================================================================ */
  {
    const MiB = 1024 * 1024;
    const tooBig = await call({ method: "POST", url: "/api/held", chunks: bigChunks(33) });
    assert.equal(tooBig.statusCode, 413, "超过 32MiB 必须 413");
    assert.equal(fixture.state.hits.includes("held"), false, "超限请求不得进入处理器");

    const exact = await call({ method: "POST", url: "/api/held", chunks: bigChunks(32) });
    assert.equal(exact.statusCode, 200, "32MiB 整不得误杀");
    assert.equal(exact.json().bytes, 32 * MiB);

    const importWide = await call({ method: "POST", url: "/api/backup/import", chunks: bigChunks(33) });
    assert.equal(importWide.statusCode, 200, "备份导入必须放宽到 MAX_BACKUP_FILE + 1MiB");
    assert.equal(importWide.json().imported, 33 * MiB);

    const getIgnoresBody = await call({ method: "GET", url: "/api/held", chunks: bigChunks(40) });
    assert.equal(getIgnoresBody.statusCode, 200, "GET/HEAD 不读请求体，不触发 413");
    console.log("[cr1a] T5 passed (32MiB boundary, 413 before handler, import widened, GET ignores body)");
  }

  /* ==================================================================
   * T6：工作区变更锁 409 与豁免
   * ================================================================ */
  {
    const held = lock.tryAcquireWorkspaceMutationLock("cr1a");
    assert.ok(held, "测试应能取得工作区变更锁");
    try {
      const blocked = await call({ method: "POST", url: "/api/held", chunks: [Buffer.from("{}")] });
      assert.equal(blocked.statusCode, 409);
      assert.equal(blocked.json().code, "WORKSPACE_BUSY");
      assert.ok(blocked.json().error.length > 0);

      const readOnly = await call({ method: "GET", url: "/api/held" });
      assert.equal(readOnly.statusCode, 200, "GET 期间照常放行");

      const recovery = await call({ method: "POST", url: "/api/recovery/status", chunks: [Buffer.from("{}")] });
      assert.equal(recovery.statusCode, 200, "/api/recovery* 必须豁免，否则恢复流程自锁");

      const importExempt = await call({ method: "POST", url: "/api/backup/import", chunks: [Buffer.from("{}")] });
      assert.equal(importExempt.statusCode, 200, "/api/backup/import 必须豁免");
    } finally {
      held.release();
    }
    const afterRelease = await call({ method: "POST", url: "/api/held", chunks: [Buffer.from("{}")] });
    assert.equal(afterRelease.statusCode, 200, "释放后写入恢复");
    console.log("[cr1a] T6 passed (409 WORKSPACE_BUSY, GET allowed, recovery/import exempt, release restores)");
  }

  /* ==================================================================
   * T7：安全响应头补齐但不覆盖显式值
   * ================================================================ */
  {
    const explicit = await call({ url: "/api/headers" });
    assert.equal(explicit.statusCode, 200);
    assert.equal(explicit.headers.get("x-frame-options"), "SAMEORIGIN", "不得覆盖处理器显式设置的值");
    assert.equal(explicit.headers.get("x-content-type-options"), "nosniff");
    assert.equal(explicit.headers.get("referrer-policy"), "no-referrer");
    assert.equal(explicit.headers.get("x-trace-id"), "trace-cr1a", "处理器自定义头必须原样透传");

    const streamed = await call({ url: "/api/stream" });
    assert.equal(streamed.headers.get("x-content-type-options"), "nosniff", "流式响应同样要有安全头");
    assert.equal(streamed.headers.get("content-length"), undefined, "不得透传上游 content-length");
    assert.equal(streamed.headers.get("transfer-encoding"), undefined, "不得透传 transfer-encoding");
    console.log("[cr1a] T7 passed (security headers added, explicit values preserved, hop-by-hop stripped)");
  }

  /* ==================================================================
   * T8：流式响应 —— 背压 / close 取消 / 空 body
   * ================================================================ */
  {
    let drained = false;
    const res = new FakeRes((count) => count !== 1);
    const pending = http.handleHttp(okCtx, fakeReq({ url: "/api/stream" }), res, "");
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(res.chunks.length, 1, "write() 返回 false 后必须停在 drain 上，不得继续写");
    assert.equal(res.ended, false);
    assert.equal(res.flushed, true, "流式响应必须先 flushHeaders");
    drained = true;
    res.emit("drain");
    await pending;
    assert.equal(res.text(), "alphabetagamma", "drain 之后按序写完全部片段");
    assert.equal(res.ended, true);
    assert.equal(drained, true);

    const cancelRes = new FakeRes(() => true);
    fixture.state.canceled = false;
    const cancelPending = http.handleHttp(okCtx, fakeReq({ url: "/api/stream-cancel" }), cancelRes, "");
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(cancelRes.chunks.length, 1);
    cancelRes.destroyed = true;
    cancelRes.emit("close");
    await cancelPending;
    assert.equal(fixture.state.canceled, true, "客户端 close 必须触发 reader.cancel()，释放上游");
    assert.equal(cancelRes.ended, false, "已断开的连接不得再 end()");

    const empty = await call({ url: "/api/stream-null" });
    assert.equal(empty.statusCode, 204);
    assert.equal(empty.chunks.length, 0);
    assert.equal(empty.ended, true);
    console.log("[cr1a] T8 passed (backpressure waits drain, close cancels reader, null body ends)");
  }

  /* ==================================================================
   * T9：异常收口 —— 500 脱敏 + 透传 status
   * ================================================================ */
  {
    const boom = await call({ url: "/api/boom" });
    assert.equal(boom.statusCode, 500);
    const message = boom.json().error;
    assert.equal(message.includes("supersecret"), false, "查询参数里的密钥必须脱敏");
    assert.equal(message.includes("sk-abcdef1234567890"), false, "sk- 形态密钥必须脱敏");
    assert.match(message, /\[redacted\]/);
    assert.equal(boom.headers.get("x-content-type-options"), "nosniff");

    const teapot = await call({ url: "/api/status-error" });
    assert.equal(teapot.statusCode, 418, "带 status 的错误原样透传");

    const signalRes = new FakeRes();
    const signalPending = http.handleHttp(okCtx, fakeReq({ url: "/api/signal" }), signalRes, "");
    await new Promise((resolve) => setTimeout(resolve, 20));
    signalRes.destroyed = true;
    signalRes.emit("close");
    await signalPending;
    assert.equal(fixture.state.abortedSignal, true, "客户端断开必须中止请求 AbortSignal");
    console.log("[cr1a] T9 passed (500 redacted, status passthrough, close aborts request signal)");
  }

  /* ==================================================================
   * T10：shims/next-server
   * ================================================================ */
  {
    const { NextResponse } = nextServer;
    const plain = NextResponse.json({ ok: true });
    assert.ok(plain instanceof Response, "NextResponse 必须是标准 Response 子类");
    assert.equal(plain.status, 200);
    assert.equal(plain.headers.get("content-type"), "application/json; charset=utf-8");
    assert.deepEqual(await plain.json(), { ok: true });

    const created = NextResponse.json({ id: 7 }, { status: 201, headers: { "x-a": "1" } });
    assert.equal(created.status, 201);
    assert.equal(created.headers.get("x-a"), "1");
    assert.equal(created.headers.get("content-type"), "application/json; charset=utf-8", "默认 content-type 必须补齐");

    const explicit = NextResponse.json({ a: 1 }, { headers: { "content-type": "application/vnd.api+json" } });
    assert.equal(explicit.headers.get("content-type"), "application/vnd.api+json", "显式 content-type 不得被覆盖");

    const array = NextResponse.json([1, 2, 3]);
    assert.deepEqual(await array.json(), [1, 2, 3]);
    console.log("[cr1a] T10 passed (NextResponse.json status/headers/content-type/serialization)");
  }

  /* ==================================================================
   * T11：lib/api-utils
   * ================================================================ */
  {
    const { ApiError, ok, bad, notFound, readJson, searchParams, handle } = apiUtils;

    const okRes = ok({ data: 1 });
    assert.equal(okRes.status, 200);
    assert.deepEqual(await okRes.json(), { data: 1 });
    assert.equal(ok({ data: 2 }, { status: 202 }).status, 202);

    const badRes = bad("参数不对");
    assert.equal(badRes.status, 400);
    assert.deepEqual(await badRes.json(), { error: "参数不对" });
    const badDetails = bad("冲突", 409, { code: "BUSY" });
    assert.equal(badDetails.status, 409);
    assert.deepEqual(await badDetails.json(), { error: "冲突", details: { code: "BUSY" } });

    assert.equal(notFound().status, 404);
    assert.deepEqual(await notFound().json(), { error: "资源不存在" });
    assert.deepEqual(await notFound("找不到这本书").json(), { error: "找不到这本书" });

    assert.deepEqual(await readJson(new Request("http://x/api", { method: "POST", body: "" })), {});
    assert.deepEqual(await readJson(new Request("http://x/api", { method: "POST", body: '{"a":1}' })), { a: 1 });
    await assert.rejects(
      () => readJson(new Request("http://x/api", { method: "POST", body: "{oops" })),
      (error) => error instanceof ApiError && error.status === 400 && /请求体不是合法 JSON/.test(error.message),
    );

    assert.equal(searchParams(new Request("http://x/api?novelId=n1&page=2")).get("page"), "2");

    const apiError = new ApiError("书稿不存在", 404, { novelId: "n1" });
    assert.equal(apiError.status, 404);
    assert.deepEqual(apiError.details, { novelId: "n1" });
    assert.equal(new ApiError("默认").status, 400);
    assert.equal(new ApiError("默认").details, undefined);

    const wrapped = handle(async (req, { params }) => ok({ params }));
    const wrappedRes = await wrapped(new Request("http://x/api/novels/n1"), { params: Promise.resolve({ id: "n1" }) });
    assert.equal(wrappedRes.status, 200);
    assert.deepEqual((await wrappedRes.json()).params, { id: "n1" }, "handle 必须 await ctx.params");

    const noParams = await wrapped(new Request("http://x/api/novels"), {});
    assert.deepEqual((await noParams.json()).params, {});

    const thrownApi = handle(async () => {
      throw new ApiError("令牌无效 sk-livesecret00", 401, { code: "AUTH" });
    });
    const thrownApiRes = await thrownApi(new Request("http://x/api"), { params: Promise.resolve({}) });
    assert.equal(thrownApiRes.status, 401);
    const thrownApiBody = await thrownApiRes.json();
    assert.deepEqual(thrownApiBody.details, { code: "AUTH" });
    assert.equal(thrownApiBody.error.includes("sk-livesecret00"), false, "ApiError 文案也要脱敏");

    const originalError = console.error;
    let logged = 0;
    console.error = () => {
      logged += 1;
    };
    let thrownGenericRes;
    try {
      const thrownGeneric = handle(async () => {
        throw new Error("internal blew up with Bearer abcdefgh12345");
      });
      thrownGenericRes = await thrownGeneric(new Request("http://x/api"), { params: Promise.resolve({}) });
    } finally {
      console.error = originalError;
    }
    assert.equal(thrownGenericRes.status, 500, "普通 Error 必须 500");
    const genericBody = await thrownGenericRes.json();
    assert.equal(genericBody.error.includes("abcdefgh12345"), false);
    assert.equal(logged, 1, "普通 Error 必须落一条服务端日志");

    const schema = zodMod.z.object({ title: zodMod.z.string().min(1) });
    const thrownZod = handle(async () => {
      schema.parse({});
      return ok({});
    });
    const zodRes = await thrownZod(new Request("http://x/api"), { params: Promise.resolve({}) });
    assert.equal(zodRes.status, 400, "ZodError 必须映射为 400 参数错误");
    const zodBody = await zodRes.json();
    assert.ok(zodBody.error.length > 0);
    assert.ok(Array.isArray(zodBody.details?.issues), "ZodError 的 issues 必须保留在 details.issues");
    console.log("[cr1a] T11 passed (ApiError/ZodError/Error mapping, readJson, params await, redaction, logging)");
  }

  /* ==================================================================
   * T12：lib/app-nav
   * ================================================================ */
  {
    assert.deepEqual(appNav.novelBackTarget("/novel/n1", "n1"), { href: "/library", label: "返回书架" });
    assert.deepEqual(appNav.novelBackTarget("/novel/n1/", "n1"), { href: "/library", label: "返回书架" });
    assert.deepEqual(appNav.novelBackTarget("/novel/n1/outline", "n1"), { href: "/novel/n1", label: "返回概览" });
    assert.deepEqual(appNav.novelBackTarget("/novel/n1/write/ch2", "n1"), { href: "/novel/n1", label: "返回概览" });
    assert.deepEqual(appNav.novelBackTarget("/", "n1"), { href: "/novel/n1", label: "返回概览" });
    console.log("[cr1a] T12 passed (app-nav back target)");
  }

  /* ==================================================================
   * T13：lib/backup-format
   * ================================================================ */
  {
    assert.equal(backupFormat.BACKUP_EXTENSION, ".yanfield");
    assert.equal(backupFormat.MAX_BACKUP_FILE, 128 * 1024 * 1024);
    console.log("[cr1a] T13 passed (backup-format constants)");
  }

  /* ==================================================================
   * T14：lib/backup-preferences
   * ================================================================ */
  {
    const { sanitizeBackupPreferences, remapBackupPreferences, readBackupPreferences, writeBackupPreferences } =
      backupPreferences;

    const sanitized = sanitizeBackupPreferences(
      {
        global: {
          "yanfield:theme": "dark",
          "yanfield:ui-font": "xxhuge",
          "yanfield:float-window:size": JSON.stringify({ width: 320, height: 240 }),
          "yanfield:editor:immersive": "true",
          "yanfield:editor:typewriter": "maybe",
          "yanfield:unrelated": "1",
        },
        books: {
          n1: {
            tab: JSON.stringify("toc"),
            chapter: JSON.stringify(null),
            collapsed: JSON.stringify({ a: true }),
            "toc-desc": JSON.stringify(false),
            "outline-desc": "not-json",
          },
          n2: { tab: JSON.stringify("nope") },
        },
      },
      ["n1"],
      true,
    );
    assert.deepEqual(Object.keys(sanitized.global).sort(), [
      "yanfield:editor:immersive",
      "yanfield:float-window:size",
      "yanfield:theme",
    ]);
    assert.deepEqual(Object.keys(sanitized.books), ["n1"], "只保留当前库内存在的作品");
    assert.deepEqual(
      Object.keys(sanitized.books.n1).sort(),
      ["chapter", "collapsed", "tab", "toc-desc"],
      "非法值（非法 tab / 非 JSON）必须被丢弃，合法布尔与 null 保留",
    );

    const noGlobal = sanitizeBackupPreferences({ global: { "yanfield:theme": "dark" }, books: {} }, [], false);
    assert.equal(noGlobal.global, undefined, "includeGlobal=false 时不得导出全局偏好");
    assert.deepEqual(noGlobal.books, {});

    assert.deepEqual(sanitizeBackupPreferences(null, ["n1"], true), {});
    assert.deepEqual(sanitizeBackupPreferences({ global: [], books: "x" }, ["n1"], true), {
      global: undefined,
      books: undefined,
    });

    const remapped = remapBackupPreferences(
      {
        books: {
          old: {
            chapter: JSON.stringify("old-ch"),
            collapsed: JSON.stringify({ "old-ch": true, __loose__: false, unknown: true }),
          },
        },
      },
      ["old"],
      new Map([
        ["old", "new"],
        ["old-ch", "new-ch"],
      ]),
      false,
    );
    assert.deepEqual(Object.keys(remapped.books), ["new"]);
    assert.equal(JSON.parse(remapped.books.new.chapter), "new-ch");
    assert.deepEqual(JSON.parse(remapped.books.new.collapsed), { "new-ch": true, __loose__: false }, "未知键丢弃，__loose__ 保留");

    const storage = fakeStorage({
      "yanfield:theme": "light",
      "yanfield:editor:tab:n1": JSON.stringify("outline"),
      "yanfield:editor:tab:n2": JSON.stringify("toc"),
    });
    const read = readBackupPreferences(storage, ["n1"], true);
    assert.equal(read.global["yanfield:theme"], "light");
    assert.equal(read.books.n1["tab"], JSON.stringify("outline"));
    assert.equal(read.books.n2, undefined, "未列出的作品不读取");

    writeBackupPreferences(storage, {
      global: { "yanfield:theme": "dark" },
      books: { n1: { tab: JSON.stringify("codex") } },
    });
    assert.equal(storage.getItem("yanfield:theme"), "dark");
    assert.equal(storage.getItem("yanfield:editor:tab:n1"), JSON.stringify("codex"));
    assert.equal(storage.getItem("yanfield:editor:tab:n2"), JSON.stringify("toc"), "未声明的作品键不得被清除");
    console.log("[cr1a] T14 passed (sanitize/remap/read/write preferences)");
  }

  /* ==================================================================
   * T15–T20：其余 5 个纯函数模块
   * ================================================================ */
  {
    assert.equal(typeof buildInfo.BUILD_STAMP, "string");
    assert.equal(buildInfo.BUILD_STAMP, "dev", "未注入 __YANFIELD_BUILD__ 时退化为 dev");

    assert.equal(chatTitle.isDefaultChatTitle(""), true);
    assert.equal(chatTitle.isDefaultChatTitle("   "), true);
    assert.equal(chatTitle.isDefaultChatTitle("新对话"), true);
    assert.equal(chatTitle.isDefaultChatTitle(" 新对话 "), true);
    assert.equal(chatTitle.isDefaultChatTitle("第一章 夜雨"), false);
    assert.equal(chatTitle.chatTitleFromMessage("  多余   空白\n换行  "), "多余 空白 换行");
    const longTitle = "一二三四五六七八九十一二三四五六七八九十一二三四五";
    assert.equal(Array.from(longTitle).length, 25);
    assert.equal(chatTitle.chatTitleFromMessage(longTitle), Array.from(longTitle).slice(0, 24).join("") + "…");
    assert.equal(chatTitle.chatTitleFromMessage("一二三四五六七八九十一二三四五六七八九十一二三四"), "一二三四五六七八九十一二三四五六七八九十一二三四", "正好 24 字不截断不加省略号");
    assert.equal(Array.from(chatTitle.chatTitleFromMessage("😀".repeat(30))).length, 25, "按码点截断，代理对不得被劈开");

    assert.equal(cover.coverInk("#ffffff", "#ffffff"), "#1c1915");
    assert.equal(cover.coverInk("#000000", "#000000"), "#f6f1e8");
    assert.equal(cover.customCoverKey("#AABBCC", "#DDEEFF"), "custom:#aabbcc:#ddeeff");
    assert.deepEqual(cover.parseCustomCover("custom:#aabbcc:#ddeeff"), { from: "#aabbcc", to: "#ddeeff" });
    assert.deepEqual(cover.parseCustomCover("  custom:#AABBCC:#DDEEFF  "), { from: "#aabbcc", to: "#ddeeff" });
    assert.equal(cover.parseCustomCover("ink"), null);
    assert.equal(cover.parseCustomCover("custom:#aabbcc"), null);
    assert.equal(cover.parseCustomCover("custom:#aabbcc:#ddeeffff"), null);

    const preset = cover.resolveCoverStyle("ink");
    assert.deepEqual(preset, { from: "#2e3338", to: "#15181b", ink: "#e8e3d8", label: "墨夜" });
    const custom = cover.resolveCoverStyle("custom:#ffffff:#ffffff");
    assert.deepEqual(custom, { from: "#ffffff", to: "#ffffff", ink: "#1c1915", label: "自定义" });
    assert.deepEqual(cover.resolveCoverStyle(null), preset, "空值回落到 ink 预设");
    assert.deepEqual(cover.resolveCoverStyle("不存在的封面"), preset, "未知 key 回落到 ink 预设");
    assert.deepEqual(cover.resolveCoverStyle("custom:#zzzzzz:#000000"), preset, "非法自定义颜色回落");

    assert.deepEqual(modelSettings.unifyModelSettings(undefined), {
      chat: { providerId: null, model: "" },
      prose: { providerId: null, model: "" },
    });
    assert.deepEqual(
      modelSettings.unifyModelSettings({ chat: { providerId: "p1", model: "m1" }, prose: { providerId: null, model: "" } }),
      { chat: { providerId: "p1", model: "m1" }, prose: { providerId: "p1", model: "m1" } },
      "chat 有值时以 chat 为准",
    );
    assert.deepEqual(
      modelSettings.unifyModelSettings({ prose: { providerId: "p2", model: "m2" } }),
      { chat: { providerId: "p2", model: "m2" }, prose: { providerId: "p2", model: "m2" } },
      "chat 为空时沿用 prose",
    );
    const unified = modelSettings.unifyModelSettings({ chat: { providerId: "p1", model: "m1" } });
    unified.chat.model = "mutated";
    assert.equal(unified.prose.model, "m1", "chat / prose 必须是两个独立对象");

    assert.equal(novelGoal.MAX_NOVEL_WORD_GOAL, 100_000_000);
    assert.equal(novelGoal.isValidNovelWordGoal(0), true);
    assert.equal(novelGoal.isValidNovelWordGoal(100_000_000), true);
    assert.equal(novelGoal.isValidNovelWordGoal(100_000_001), false);
    assert.equal(novelGoal.isValidNovelWordGoal(-1), false);
    assert.equal(novelGoal.isValidNovelWordGoal(1.5), false);
    assert.equal(novelGoal.isValidNovelWordGoal(Number.NaN), false);
    assert.equal(novelGoal.isValidNovelWordGoal(Number.POSITIVE_INFINITY), false);

    assert.equal(typeof chapterVersion, "object", "chapter-version 只导出类型，运行时不产生值");
    console.log("[cr1a] T15 passed (build-info, chat-title, cover, model-settings, novel-goal, chapter-version)");
  }

  console.log("[cr1a] ALL GROUPS PASSED");
} catch (error) {
  console.error("[cr1a] FAILED:", error);
  process.exitCode = 1;
} finally {
  try {
    dbMod.closeDatabase();
  } catch {
    /* 数据库未打开时忽略 */
  }
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
}
