/**
 * 24 小时云端中枢安全基座回归（0 外网）：
 * - Group 1: 本机回环免登兼容（未设置访问令牌时保持原有行为）
 * - Group 2: 非回环监听 + 无令牌 / 短令牌 → Fail-Closed 拒绝启动（连数据库都不打开）
 * - Group 3: 令牌模式鉴权（未鉴权 401、错误口令 429 限频、Cookie 与 Bearer 双通道、CORS 白名单放行 capacitor://localhost）
 * - Group 3b: 令牌模式未配置 YANFIELD_CORS_ORIGINS 时，仍默认放行原生移动壳 Origin，外站依旧被拒
 * - Group 4: SSE 中途断线后后台任务继续完成，GET /api/ai/agent/runs/:runId 可完整恢复快照；显式 cancel 可中止
 * - Group 5: WAL 并发写入下的 VACUUM INTO 在线热备份与受鉴权快照下载（合法可读 SQLite、user_version = 19、临时文件已清理）
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const serverEntry = path.join(root, "dist", "standalone", "server.mjs");
if (!fs.existsSync(serverEntry)) {
  console.error("[cloud-hub-auth] 缺少 dist/standalone/server.mjs：请先运行 npm run build:standalone");
  process.exit(1);
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-cloud-hub-"));

async function waitFor(predicate, message, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (predicate()) return;
    if (Date.now() > deadline) assert.fail(message);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function countTempSnapshots() {
  return fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith("yanfield-snapshot-")).length;
}

function spawnServer(env) {
  const child = spawn(process.execPath, [serverEntry], {
    env: { ...process.env, YANFIELD_PORT: "0", DEEPSEEK_API_KEY: "", ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => { stdout += String(chunk); });
  child.stderr.on("data", (chunk) => { stderr += String(chunk); });
  const exited = new Promise((resolve) => {
    child.on("exit", (code) => resolve(code));
  });
  return {
    child,
    exited,
    get stdout() { return stdout; },
    get stderr() { return stderr; },
    waitForReady(timeoutMs = 30000) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`服务未在 ${timeoutMs}ms 内就绪\n${stdout}\n${stderr}`)), timeoutMs);
        const check = () => {
          for (const line of stdout.split(/\r?\n/)) {
            if (!line.startsWith("{")) continue;
            try {
              const parsed = JSON.parse(line);
              if (parsed.event === "yanfield-standalone-ready") {
                clearTimeout(timer);
                resolve(parsed);
                return;
              }
            } catch { /* not the ready line */ }
          }
        };
        child.stdout.on("data", check);
        check();
      });
    },
    async stop() {
      child.kill("SIGTERM");
      await exited;
    },
  };
}

/**
 * 显式端口启动（45000-45899，避开 undici 禁用端口与 Windows 1024-15000 动态端口段），
 * 端口被占用时自动换端口重试。
 */
async function startServer(env, attempts = 6) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const port = 45000 + Math.floor(Math.random() * 900);
    const server = spawnServer({ ...env, YANFIELD_PORT: String(port) });
    try {
      const ready = await new Promise((resolve, reject) => {
        server.exited.then((code) => reject(new Error(`服务提前退出（code ${code}）：${server.stderr}`)));
        server.waitForReady(30000).then(resolve, reject);
      });
      return { server, ready };
    } catch (error) {
      lastError = error;
      try {
        server.child.kill("SIGTERM");
      } catch {
        /* 已退出 */
      }
      await server.exited;
    }
  }
  throw lastError;
}

async function expectRefusal(env, label) {
  const dbPath = path.join(tmpDir, `refusal-${label}.db`);
  const server = spawnServer({ ...env, YANFIELD_DB_PATH: dbPath });
  const code = await server.exited;
  assert.notEqual(code, 0, `${label}：必须以非零退出码拒绝启动`);
  assert.match(server.stderr, /拒绝启动/, `${label}：必须输出中文拒绝启动报错`);
  assert.match(server.stderr, /YANFIELD_ACCESS_TOKEN/, `${label}：报错必须点名缺失的访问令牌`);
  assert.equal(fs.existsSync(dbPath), false, `${label}：拒绝启动时不得打开或创建数据库`);
}

let failed = false;
try {
  // =========================================================================
  // Group 1: 本机回环免登兼容
  // =========================================================================
  {
    const { server, ready } = await startServer({ YANFIELD_DB_PATH: path.join(tmpDir, "legacy.db") });
    assert.ok(ready.url.startsWith("http://127.0.0.1:"), "默认必须只绑定回环地址");
    assert.ok(ready.authUrl.includes(`token=${ready.token}`), "免登兼容模式必须返回带令牌地址");

    const unauth = await fetch(`${ready.url}/yanfield/api/system`);
    assert.equal(unauth.status, 401, "未带会话令牌的 API 请求必须被拒绝");

    const authed = await fetch(`${ready.url}/yanfield/api/system`, { headers: { "x-yanfield-token": ready.token } });
    assert.equal(authed.status, 200, "带本机会话令牌的 API 请求必须放行");

    const handoff = await fetch(ready.authUrl, { redirect: "manual" });
    assert.equal(handoff.status, 302, "带令牌访问首页应 302 交换 HttpOnly 会话 Cookie");
    const setCookie = handoff.headers.get("set-cookie") ?? "";
    assert.ok(setCookie.includes("HttpOnly") && setCookie.includes("SameSite=Strict"), `Cookie 安全属性缺失: ${setCookie}`);

    // 本机回环免登模式行为不变：原生壳默认放行只针对令牌模式，
    // 这里仍由 server.ts 的同源校验直接 403，且不发任何 CORS 头。
    const loopbackCors = await fetch(`${ready.url}/yanfield/api/system`, {
      headers: { "x-yanfield-token": ready.token, origin: "https://localhost" },
    });
    assert.equal(loopbackCors.status, 403, "回环免登模式的同源校验必须照旧拒绝原生壳 Origin");
    assert.equal(loopbackCors.headers.get("access-control-allow-origin"), null, "回环免登模式不得新增 CORS 头");

    const loopbackSameOrigin = await fetch(`${ready.url}/yanfield/api/system`, {
      headers: { "x-yanfield-token": ready.token, origin: `http://127.0.0.1:${new URL(ready.url).port}` },
    });
    assert.equal(loopbackSameOrigin.status, 200, "回环免登模式的同源请求必须照旧放行");
    assert.equal(loopbackSameOrigin.headers.get("access-control-allow-origin"), null, "回环免登模式仍不发 CORS 头");

    await server.stop();
    console.log("[cloud-hub-auth] Group 1 passed (loopback no-token compatibility)");
  }

  // =========================================================================
  // Group 2: Fail-Closed 启动门禁
  // =========================================================================
  {
    await expectRefusal({ YANFIELD_HOST: "0.0.0.0" }, "no-token");
    await expectRefusal({ YANFIELD_HOST: "0.0.0.0", YANFIELD_ACCESS_TOKEN: "short-1234567" }, "short-token");
    console.log("[cloud-hub-auth] Group 2 passed (fail-closed refuses non-loopback without a >=16 char token)");
  }

  // =========================================================================
  // Group 3: 令牌模式鉴权
  // =========================================================================
  {
    const token = "cloud-hub-token-0123456789abcdef";
    const { server, ready } = await startServer({
      YANFIELD_HOST: "127.0.0.1",
      YANFIELD_ACCESS_TOKEN: token,
      YANFIELD_CORS_ORIGINS: "https://yanfield.example.com",
      YANFIELD_DB_PATH: path.join(tmpDir, "token.db"),
    });
    const api = `${ready.url}/yanfield/api`;

    const health = await fetch(`${api}/health`);
    assert.equal(health.status, 200, "/api/health 必须公开");
    const status = await (await fetch(`${api}/auth/status`)).json();
    assert.deepEqual(status, { authRequired: true, authenticated: false }, "未登录时状态必须如实返回");

    const unauth = await fetch(`${api}/system`);
    assert.equal(unauth.status, 401, "未鉴权的 /api/* 必须 401");

    const bearer = await fetch(`${api}/system`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(bearer.status, 200, "Bearer 通道必须放行");

    const login = await fetch(`${api}/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token }),
    });
    assert.equal(login.status, 200, "正确口令必须登录成功");
    const cookieHeader = login.headers.get("set-cookie") ?? "";
    assert.ok(cookieHeader.includes("HttpOnly"), `会话 Cookie 必须 HttpOnly: ${cookieHeader}`);
    assert.ok(cookieHeader.includes("SameSite=Lax"), `会话 Cookie 必须 SameSite=Lax: ${cookieHeader}`);
    assert.ok(cookieHeader.includes("Path=/"), `会话 Cookie 必须 Path=/: ${cookieHeader}`);
    const sessionCookie = cookieHeader.split(";")[0];

    const withCookie = await fetch(`${api}/system`, { headers: { cookie: sessionCookie } });
    assert.equal(withCookie.status, 200, "Cookie 通道必须放行");

    const authedStatus = await (await fetch(`${api}/auth/status`, { headers: { cookie: sessionCookie } })).json();
    assert.equal(authedStatus.authenticated, true, "带会话 Cookie 时状态必须为已登录");

    const corsAllowed = await fetch(`${api}/system`, {
      headers: { authorization: `Bearer ${token}`, origin: "capacitor://localhost" },
    });
    assert.equal(corsAllowed.status, 200, "白名单来源必须放行");
    assert.equal(corsAllowed.headers.get("access-control-allow-origin"), "capacitor://localhost", "必须回显允许的来源");

    const corsDenied = await fetch(`${api}/system`, {
      headers: { authorization: `Bearer ${token}`, origin: "https://evil.example" },
    });
    assert.equal(corsDenied.status, 403, "白名单外来源必须 403");

    const preflight = await fetch(`${api}/system`, {
      method: "OPTIONS",
      headers: { origin: "capacitor://localhost", "access-control-request-method": "GET" },
    });
    assert.equal(preflight.status, 204, "白名单来源的预检必须 204");

    const logout = await fetch(`${api}/auth/logout`, { method: "POST", headers: { cookie: sessionCookie } });
    assert.equal(logout.status, 200, "登出必须成功");
    assert.match(logout.headers.get("set-cookie") ?? "", /Max-Age=0/, "登出必须清空会话 Cookie");

    await server.stop();

    // 限频单独起一个实例，避免锁掉上面那台
    const { server: limited, ready: limitedReady } = await startServer({
      YANFIELD_HOST: "127.0.0.1",
      YANFIELD_ACCESS_TOKEN: token,
      YANFIELD_DB_PATH: path.join(tmpDir, "limited.db"),
    });
    const limitedApi = `${limitedReady.url}/yanfield/api`;
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const wrong = await fetch(`${limitedApi}/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: "wrong-token-value" }),
      });
      assert.equal(wrong.status, 401, `第 ${attempt} 次错误口令必须 401`);
    }
    const locked = await fetch(`${limitedApi}/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token }),
    });
    assert.equal(locked.status, 429, "连续失败 5 次后必须锁定并返回 429（即使口令正确）");
    await limited.stop();

    console.log("[cloud-hub-auth] Group 3 passed (401 / 429 lockout / cookie+bearer / CORS allowlist)");
  }

  // =========================================================================
  // Group 3b: 令牌模式未配置 YANFIELD_CORS_ORIGINS 时的原生壳默认放行
  // =========================================================================
  {
    const token = "cloud-hub-native-origin-0123456789";
    const { server, ready } = await startServer({
      YANFIELD_HOST: "127.0.0.1",
      YANFIELD_ACCESS_TOKEN: token,
      YANFIELD_CORS_ORIGINS: "",
      YANFIELD_DB_PATH: path.join(tmpDir, "native-origin.db"),
    });
    const api = `${ready.url}/yanfield/api`;

    // 原生壳的两种真实 origin（Capacitor https 方案与 capacitor:// 方案）都必须拿到 ACAO
    for (const origin of ["https://localhost", "capacitor://localhost", "http://localhost"]) {
      const allowed = await fetch(`${api}/system`, {
        headers: { authorization: `Bearer ${token}`, origin },
      });
      assert.equal(allowed.status, 200, `未配置白名单时原生壳 Origin ${origin} 必须放行`);
      assert.equal(
        allowed.headers.get("access-control-allow-origin"),
        origin,
        `未配置白名单时必须回显原生壳 Origin ${origin}，否则手机壳拿不到响应`,
      );

      const preflight = await fetch(`${api}/system`, {
        method: "OPTIONS",
        headers: { origin, "access-control-request-method": "PATCH" },
      });
      assert.equal(preflight.status, 204, `未配置白名单时原生壳 Origin ${origin} 的预检必须 204`);
      assert.equal(preflight.headers.get("access-control-allow-origin"), origin, `预检必须回显 ${origin}`);
    }

    // 任意第三方外站依旧拒绝：不发 CORS 头，预检直接 403
    const evilOrigin = "https://evil.example";
    const evilGet = await fetch(`${api}/system`, {
      headers: { authorization: `Bearer ${token}`, origin: evilOrigin },
    });
    assert.equal(evilGet.headers.get("access-control-allow-origin"), null, "未配置白名单时外站不得拿到 ACAO");

    const evilPreflight = await fetch(`${api}/system`, {
      method: "OPTIONS",
      headers: { origin: evilOrigin, "access-control-request-method": "GET" },
    });
    assert.equal(evilPreflight.status, 403, "未配置白名单时外站预检必须 403");
    assert.equal(evilPreflight.headers.get("access-control-allow-origin"), null, "外站预检不得回显 ACAO");

    // 鉴权本身不能被 CORS 放行削弱：无令牌依然 401
    const anonymous = await fetch(`${api}/system`, { headers: { origin: "https://localhost" } });
    assert.equal(anonymous.status, 401, "放行原生壳 origin 不等于放行未鉴权请求");

    await server.stop();
    console.log("[cloud-hub-auth] Group 3b passed (token mode without YANFIELD_CORS_ORIGINS allows native origins, rejects third-party)");
  }

  // =========================================================================
  // Group 4: SSE 断线后台续跑 + runId 快照恢复 + 显式 cancel
  // =========================================================================
  {
    const dbPath = path.join(tmpDir, "agent.db");
    process.env.YANFIELD_DB_PATH = dbPath;
    process.env.YANFIELD_ALLOW_LOCAL_AI_FOR_TEST = "1";

    const scenario = { delayMs: 0, callCount: 0 };
    const mockServer = http.createServer((req, res) => {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      let raw = "";
      req.on("data", (chunk) => { raw += String(chunk); });
      req.on("end", async () => {
        if (!url.pathname.endsWith("/v1/chat/completions")) {
          res.writeHead(404);
          res.end();
          return;
        }
        scenario.callCount += 1;
        if (scenario.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, scenario.delayMs));
        res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "后台续跑" } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "完成稿" } }] })}\n\n`);
        res.write("data: [DONE]\n\n");
        res.end();
      });
    });
    await new Promise((resolve) => mockServer.listen(0, "127.0.0.1", resolve));
    const baseUrl = `http://127.0.0.1:${mockServer.address().port}/v1`;

    const entryPath = path.join(tmpDir, "cloud-hub-entry.ts");
    const outPath = path.join(tmpDir, "cloud-hub-bundle.mjs");
    fs.writeFileSync(
      entryPath,
      [
        `export * as dbMod from ${JSON.stringify(path.join(root, "src/yanfield/lib/db/index.ts"))};`,
        `export * as seedMod from ${JSON.stringify(path.join(root, "src/yanfield/lib/seed.ts"))};`,
        `export * as repo from ${JSON.stringify(path.join(root, "src/yanfield/lib/repo.ts"))};`,
        `export * as aiProfilesStore from ${JSON.stringify(path.join(root, "src/yanfield/lib/ai/providers/store.ts"))};`,
        `export * as backgroundMod from ${JSON.stringify(path.join(root, "src/yanfield/lib/ai/agent/background.ts"))};`,
        `export * as agentRoute from ${JSON.stringify(path.join(root, "src/yanfield/app/api/ai/agent/route.ts"))};`,
        `export * as runsRoute from ${JSON.stringify(path.join(root, "src/yanfield/app/api/ai/agent/runs/[runId]/route.ts"))};`,
        `export * as cancelRoute from ${JSON.stringify(path.join(root, "src/yanfield/app/api/ai/agent/runs/[runId]/cancel/route.ts"))};`,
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
      alias: {
        "@": path.join(root, "src/yanfield"),
        "next/server": path.join(root, "src/shims/next-server.ts"),
      },
      logLevel: "silent",
    });
    const mod = await import(pathToFileURL(outPath).href);
    const { dbMod, seedMod, repo, aiProfilesStore, agentRoute, runsRoute, cancelRoute } = mod;

    assert.equal(dbMod.getDb().prepare("PRAGMA user_version").get().user_version, 19, "SCHEMA_VERSION 必须保持 19 不变");
    await seedMod.ensureReady();

    const profileState = await aiProfilesStore.createAiProfile({
      name: "Cloud Hub Mock",
      protocol: "openai_chat",
      baseUrl,
      model: "mock-model",
      contextWindow: 128000,
      maxOutputTokens: 4096,
      capabilities: { streaming: true, structuredOutput: "json_object", promptCaching: "implicit_prefix", reasoning: false, vision: false },
      allowLocalhost: true,
      apiKey: "k-mock",
      setAsDefault: true,
    });
    const profileId = profileState.profiles.find((item) => item.name === "Cloud Hub Mock")?.id ?? profileState.profiles[0].id;

    const novelId = repo.listNovels()[0].id;

    const postRun = (body) =>
      agentRoute.POST(
        new Request("http://yanfield.local/api/ai/agent", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
        { params: Promise.resolve({}) },
      );

    const readEvents = async (response, onEvent) => {
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let index;
        while ((index = buffer.indexOf("\n\n")) >= 0) {
          const line = buffer.slice(0, index).trim();
          buffer = buffer.slice(index + 2);
          if (!line.startsWith("data:")) continue;
          const event = JSON.parse(line.slice(5).trim());
          if (onEvent(event) === false) return reader;
        }
      }
      return reader;
    };

    const snapshotOf = async (runId) =>
      (await runsRoute.GET(new Request(`http://yanfield.local/api/ai/agent/runs/${runId}`), {
        params: Promise.resolve({ runId }),
      })).json();

    // ---- 4a: 断流后后台继续完成 ----
    scenario.delayMs = 0;
    const first = await postRun({ novelId, message: "请续写一段", profileId });
    assert.equal(first.headers.get("x-accel-buffering"), "no", "SSE 必须带 X-Accel-Buffering: no");
    assert.match(first.headers.get("cache-control") ?? "", /no-cache/, "SSE 必须带 no-cache");
    assert.match(first.headers.get("cache-control") ?? "", /no-transform/, "SSE 必须带 no-transform");

    let firstRunId = "";
    const firstReader = await readEvents(first, (event) => {
      if (event.type === "meta") {
        firstRunId = event.runId;
        return false;
      }
      return true;
    });
    assert.ok(firstRunId, "必须先收到 meta 事件拿到 runId");
    // 模拟手机息屏：客户端直接断开 SSE
    await firstReader.cancel();

    let firstSnapshot = await snapshotOf(firstRunId);
    for (let attempt = 0; attempt < 100 && !firstSnapshot.finished; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      firstSnapshot = await snapshotOf(firstRunId);
    }
    assert.equal(firstSnapshot.finished, true, "断流后后台任务必须继续跑完");
    assert.equal(firstSnapshot.status, "complete", `断流后任务应正常完成，实际 ${firstSnapshot.status}（${firstSnapshot.error}）`);
    assert.match(firstSnapshot.finalText, /后台续跑完成稿/, "快照必须完整恢复最终文本");
    assert.equal(firstSnapshot.cancelable, false, "已完成的 run 不应再可取消");

    // ---- 4b: 显式 cancel 可中止 ----
    scenario.delayMs = 4000;
    const second = await postRun({ novelId, message: "请再续写一段", profileId });
    let secondRunId = "";
    const secondReader = await readEvents(second, (event) => {
      if (event.type === "meta") {
        secondRunId = event.runId;
        return false;
      }
      return true;
    });
    assert.ok(secondRunId, "第二个 run 也必须拿到 runId");
    await secondReader.cancel();

    const cancelResponse = await cancelRoute.POST(
      new Request(`http://yanfield.local/api/ai/agent/runs/${secondRunId}/cancel`, { method: "POST" }),
      { params: Promise.resolve({ runId: secondRunId }) },
    );
    assert.equal(cancelResponse.status, 200, "显式取消必须成功");

    let secondSnapshot = await snapshotOf(secondRunId);
    for (let attempt = 0; attempt < 100 && !secondSnapshot.finished; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      secondSnapshot = await snapshotOf(secondRunId);
    }
    assert.equal(secondSnapshot.finished, true, "取消后任务必须收尾");
    assert.equal(secondSnapshot.status, "aborted", `显式取消必须中止任务，实际 ${secondSnapshot.status}`);

    mockServer.close();
    dbMod.closeDatabase();
    console.log("[cloud-hub-auth] Group 4 passed (background continuation + runId snapshot + explicit cancel)");
  }

  // =========================================================================
  // Group 5: WAL 并发写入下的在线热备份与快照下载
  // =========================================================================
  {
    const backupDbPath = path.join(tmpDir, "backup.db");
    process.env.YANFIELD_DB_PATH = backupDbPath;

    const backupEntry = path.join(tmpDir, "cloud-hub-backup-entry.ts");
    const backupOut = path.join(tmpDir, "cloud-hub-backup-bundle.mjs");
    fs.writeFileSync(
      backupEntry,
      [
        `export * as dbMod from ${JSON.stringify(path.join(root, "src/yanfield/lib/db/index.ts"))};`,
        `export * as hotBackupMod from ${JSON.stringify(path.join(root, "src/yanfield/lib/db/hot-backup.ts"))};`,
        `export * as snapshotRoute from ${JSON.stringify(path.join(root, "src/yanfield/app/api/admin/backup/snapshot/route.ts"))};`,
      ].join("\n"),
      "utf8",
    );
    await esbuild.build({
      entryPoints: [backupEntry],
      outfile: backupOut,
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
    const backupMod = await import(pathToFileURL(backupOut).href);
    const { dbMod, hotBackupMod, snapshotRoute } = backupMod;

    const db = dbMod.getDb();
    assert.equal(db.prepare("PRAGMA user_version").get().user_version, 19, "SCHEMA_VERSION 必须保持 19 不变");
    assert.match(String(db.prepare("PRAGMA journal_mode").get().journal_mode), /wal/i, "主库必须处于 WAL 模式");

    // 并发写入：独立连接持续写 app_settings，模拟 24 小时常驻写入
    const writer = new DatabaseSync(backupDbPath);
    writer.exec("PRAGMA journal_mode = WAL");
    const insert = writer.prepare(
      "INSERT INTO app_settings (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    );
    let counter = 0;
    let lastCommitted = "";
    const timer = setInterval(() => {
      counter += 1;
      const key = `cloudhub-write-${counter}`;
      insert.run(key, JSON.stringify(counter), new Date().toISOString());
      lastCommitted = key;
    }, 5);

    try {
      // ---- 5a: VACUUM INTO 在线快照 ----
      await waitFor(() => lastCommitted !== "", "并发写入必须已经开始");
      const expectedManualKey = lastCommitted;
      const snapshot = hotBackupMod.createHotBackup(path.join(tmpDir, "manual-backup.db"));
      const inspection = hotBackupMod.inspectSnapshot(snapshot.path);
      assert.deepEqual(inspection.quickCheck, ["ok"], "快照必须通过 quick_check");
      assert.equal(inspection.userVersion, 19, "快照必须保留 user_version = 19");
      assert.equal(snapshot.schemaVersion, 19, "快照元数据必须报告 schema 19");
      const reader = new DatabaseSync(snapshot.path, { readOnly: true });
      try {
        const row = reader.prepare("SELECT value FROM app_settings WHERE key = ?").get(expectedManualKey);
        assert.ok(row, `快照必须包含快照前的最新写入 ${expectedManualKey}`);
      } finally {
        reader.close();
      }

      // ---- 5b: 受鉴权保护的快照下载接口 ----
      const baseline = countTempSnapshots();
      await waitFor(() => lastCommitted !== expectedManualKey, "并发写入必须持续推进");
      const expectedDownloadKey = lastCommitted;
      const response = await snapshotRoute.GET(
        new Request("http://yanfield.local/api/admin/backup/snapshot"),
        { params: Promise.resolve({}) },
      );
      assert.equal(response.status, 200, "快照下载必须成功");
      assert.equal(response.headers.get("content-type"), "application/octet-stream", "必须以二进制流返回");
      assert.equal(response.headers.get("x-yanfield-schema-version"), "19", "响应头必须报告 schema 19");

      const downloaded = path.join(tmpDir, "downloaded.db");
      fs.writeFileSync(downloaded, Buffer.from(await response.arrayBuffer()));
      const downloadedInspection = hotBackupMod.inspectSnapshot(downloaded);
      assert.deepEqual(downloadedInspection.quickCheck, ["ok"], "下载的快照必须是合法可读 SQLite 库");
      assert.equal(downloadedInspection.userVersion, 19, "下载的快照必须保留 user_version = 19");
      const downloadedReader = new DatabaseSync(downloaded, { readOnly: true });
      try {
        const row = downloadedReader.prepare("SELECT value FROM app_settings WHERE key = ?").get(expectedDownloadKey);
        assert.ok(row, `下载的快照必须包含最新写入 ${expectedDownloadKey}`);
      } finally {
        downloadedReader.close();
      }
      await waitFor(() => countTempSnapshots() === baseline, "下载完成后临时快照必须清理");

      // ---- 5c: 客户端中途断开也必须清理 ----
      const aborted = await snapshotRoute.GET(
        new Request("http://yanfield.local/api/admin/backup/snapshot"),
        { params: Promise.resolve({}) },
      );
      const abortedReader = aborted.body.getReader();
      await abortedReader.read();
      await abortedReader.cancel();
      await waitFor(() => countTempSnapshots() === baseline, "客户端中途断开后临时快照必须清理");
    } finally {
      clearInterval(timer);
      writer.close();
      dbMod.closeDatabase();
    }

    console.log("[cloud-hub-auth] Group 5 passed (WAL online backup + authenticated snapshot download + temp cleanup)");
  }

  // =========================================================================
  // Group 6: M2 sync-manifest 契约 + novels/volumes 乐观锁 + ID 直通
  // =========================================================================
  {
    const token = "sync-manifest-token-0123456789abcdef";
    const { server, ready } = await startServer({
      YANFIELD_HOST: "127.0.0.1",
      YANFIELD_ACCESS_TOKEN: token,
      YANFIELD_DB_PATH: path.join(tmpDir, "sync-manifest.db"),
    });
    const api = `${ready.url}/yanfield/api`;
    const auth = { authorization: `Bearer ${token}`, "content-type": "application/json" };

    const unauth = await fetch(`${api}/novels/nov_sync_a/sync-manifest`);
    assert.equal(unauth.status, 401, "sync-manifest 未鉴权必须 401");

    const novelRes = await fetch(`${api}/novels`, { method: "POST", headers: auth, body: JSON.stringify({ id: "nov_sync_a", title: "同步测试作品" }) });
    assert.equal(novelRes.status, 201, "ID 直通创建作品必须成功");
    const novel = await novelRes.json();
    assert.equal(novel.id, "nov_sync_a", "作品 ID 必须与调用方一致");
    const dupRes = await fetch(`${api}/novels`, { method: "POST", headers: auth, body: JSON.stringify({ id: "nov_sync_a", title: "重复" }) });
    assert.equal(dupRes.status, 409, "重复 ID 必须 409");
    const badIdRes = await fetch(`${api}/novels`, { method: "POST", headers: auth, body: JSON.stringify({ id: "bad id!", title: "非法" }) });
    assert.equal(badIdRes.status, 400, "非法 ID 格式必须 400");
    const volRes = await fetch(`${api}/volumes`, { method: "POST", headers: auth, body: JSON.stringify({ novelId: "nov_sync_a", id: "vol_sync_a", title: "第一卷" }) });
    assert.equal(volRes.status, 201, "ID 直通创建卷必须成功");
    const chRes = await fetch(`${api}/chapters`, { method: "POST", headers: auth, body: JSON.stringify({ novelId: "nov_sync_a", id: "ch_sync_a", volumeId: "vol_sync_a", title: "第一章", content: "<p>同步正文。</p>" }) });
    assert.equal(chRes.status, 201, "ID 直通创建章必须成功");
    const chapter = await chRes.json();

    const manifestRes = await fetch(`${api}/novels/nov_sync_a/sync-manifest`, { headers: auth });
    assert.equal(manifestRes.status, 200);
    const manifest = await manifestRes.json();
    assert.equal(manifest.novel.id, "nov_sync_a");
    assert.ok(manifest.novel.updatedAt, "novel 必须带 updatedAt");
    assert.equal(manifest.volumes.length, 1);
    assert.equal(manifest.volumes[0].id, "vol_sync_a");
    assert.equal(manifest.chapters.length, 1);
    const meta = manifest.chapters[0];
    assert.equal(meta.id, "ch_sync_a");
    assert.equal(meta.volumeId, "vol_sync_a");
    assert.equal(typeof meta.contentHash, "string");
    assert.equal(meta.contentHash.length, 64, "contentHash 必须是 sha256 hex");
    const { createHash } = await import("node:crypto");
    assert.equal(meta.contentHash, createHash("sha256").update(chapter.content, "utf8").digest("hex"), "contentHash 必须等于正文 sha256");
    assert.equal(meta.wordCount, chapter.wordCount, "wordCount 必须与实体一致");
    const missingRes = await fetch(`${api}/novels/nov_missing/sync-manifest`, { headers: auth });
    assert.equal(missingRes.status, 404, "不存在作品的清单必须 404");

    const staleNovel = await fetch(`${api}/novels/nov_sync_a`, { method: "PATCH", headers: auth, body: JSON.stringify({ title: "陈旧写", expectedUpdatedAt: "2000-01-01T00:00:00.000Z" }) });
    assert.equal(staleNovel.status, 409, "作品陈旧基线必须 409");
    const okNovel = await fetch(`${api}/novels/nov_sync_a`, { method: "PATCH", headers: auth, body: JSON.stringify({ title: "正确写", expectedUpdatedAt: manifest.novel.updatedAt }) });
    assert.equal(okNovel.status, 200, "作品正确基线必须 200");
    const staleVol = await fetch(`${api}/volumes/vol_sync_a`, { method: "PATCH", headers: auth, body: JSON.stringify({ title: "陈旧卷", expectedUpdatedAt: "2000-01-01T00:00:00.000Z" }) });
    assert.equal(staleVol.status, 409, "卷陈旧基线必须 409");
    const volNow = await (await fetch(`${api}/volumes/vol_sync_a`, { headers: auth })).json();
    const okVol = await fetch(`${api}/volumes/vol_sync_a`, { method: "PATCH", headers: auth, body: JSON.stringify({ title: "正确卷", expectedUpdatedAt: volNow.updatedAt }) });
    assert.equal(okVol.status, 200, "卷正确基线必须 200");
    const legacyPatch = await fetch(`${api}/novels/nov_sync_a`, { method: "PATCH", headers: auth, body: JSON.stringify({ subtitle: "无锁" }) });
    assert.equal(legacyPatch.status, 200, "不带 expectedUpdatedAt 的 PATCH 必须保持旧行为");

    await server.stop();
    console.log("[cloud-hub-auth] Group 6 passed (sync-manifest contract + novels/volumes 409 + ID passthrough)");
  }

  console.log("[cloud-hub-auth] all groups passed");
} catch (error) {
  failed = true;
  console.error("[cloud-hub-auth] FAILED:", error);
} finally {
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    /* Windows 下偶发文件句柄未释放：清理失败不影响断言结论 */
  }
}

process.exit(failed ? 1 : 0);
