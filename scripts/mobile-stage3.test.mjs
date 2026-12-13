/**
 * 手机端方案 1 · 阶段 3 专项回归（0 外网）：
 * - Group 1: 云端解锁状态机与 401 / 429 处理（对照阶段 1 真实后端）
 * - Group 2: runId 断线自动续接与显式取消（对照阶段 1 真实后端模拟 SSE 中途断流）
 * - Group 3: 触屏批改逻辑兼容（Bottom Sheet 意图与桌面端产出同一份 buildUnifiedReviewCommit 载荷）
 * - Group 4: 视口与安全区纯函数计算（iOS 偏移、回弹归零、边界无负值）
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const serverEntry = path.join(root, "dist", "standalone", "server.mjs");
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-mobile-stage3-"));

/* ============================== 共享工具 ============================== */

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
            } catch { /* 不是就绪行 */ }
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

/** 显式端口 45000-45899：避开 Windows 动态端口段与 undici 禁用端口；被占自动重试。 */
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
      try { server.child.kill("SIGTERM"); } catch { /* 已退出 */ }
      await server.exited;
    }
  }
  throw lastError;
}

/** 带 Cookie 罐的 fetch：node 的 fetch 不自动保存会话 Cookie。 */
function cookieFetch(jar) {
  return async (input, init = {}) => {
    const headers = new Headers(init.headers ?? {});
    if (jar.cookie) headers.set("cookie", jar.cookie);
    const res = await fetch(input, { ...init, headers });
    const setCookie = res.headers.get("set-cookie");
    if (setCookie) jar.cookie = setCookie.split(";")[0];
    return res;
  };
}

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

function fakeStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: (key) => { map.delete(key); },
    get size() { return map.size; },
  };
}

let failed = false;

try {
  // =========================================================================
  // Group 1: 云端解锁状态机与 401 / 429 处理（真实后端）
  // =========================================================================
  {
    const authMod = await bundlePure(
      [
        'export * from "@/lib/auth/paths"',
        'export * from "@/lib/auth/session"',
        'export * from "@/lib/auth/unauthorized"',
      ].join("\n"),
      "stage3-auth",
    );
    const {
      authApiUrl,
      authSessionReducer,
      cooldownParts,
      fetchAuthStatus,
      initialAuthSessionState,
      isAuthBypassUrl,
      loginWithToken,
      logoutSession,
      normalizeAuthPath,
      normalizeAuthStatus,
      remainingCooldownMs,
      shouldRenderGate,
    } = authMod;

    // ---- 1a: 回环免登直通（未设置访问令牌）----
    {
      const { server, ready } = await startServer({ YANFIELD_DB_PATH: path.join(tmpDir, "loopback.db") });
      const url = (p) => `${ready.url}${authApiUrl(p)}`;

      // 带本机会话令牌：状态接口如实报告免鉴权
      const localFetch = (input, init = {}) =>
        fetch(input, { ...init, headers: { ...(init.headers ?? {}), "x-yanfield-token": ready.token } });
      const status = await fetchAuthStatus({ fetch: localFetch, url });
      assert.deepEqual(status, { authRequired: false, authenticated: true }, "本机回环必须免登直通");

      // 不带会话令牌时本机模式的 /api/* 一律 401（见阶段 1 本地适配器）：
      // 状态接口 401 只能说明「不是云端鉴权部署」，绝不能把用户锁在解锁页。
      const rawStatus = await fetch(`${ready.url}/yanfield/api/auth/status`);
      assert.equal(rawStatus.status, 401, "本机模式未带会话令牌时状态接口本身也会 401");
      const noTokenStatus = await fetchAuthStatus({ url });
      assert.deepEqual(
        noTokenStatus,
        { authRequired: false, authenticated: true },
        "状态接口 401 必须按透明直通处理，不得判成需要解锁",
      );

      let state = authSessionReducer(initialAuthSessionState, { type: "status", status });
      assert.equal(state.phase, "open", "免鉴权部署必须直接放行");
      assert.equal(shouldRenderGate(state), false, "免鉴权部署绝不渲染门禁页");

      // 免鉴权部署的 401 属于业务错误，不得把用户退回解锁页。
      state = authSessionReducer(state, { type: "unauthorized" });
      assert.equal(state.phase, "open", "authRequired === false 时 401 不得接管");

      await server.stop();
      console.log("[mobile-stage3] Group 1a passed (loopback passthrough, no gate)");
    }

    // ---- 1b: 鉴权开启时的拦截、401 / 429 反馈、登录 / 登出流转 ----
    {
      const token = "mobile-stage3-token-0123456789ab";
      const { server, ready } = await startServer({
        YANFIELD_HOST: "127.0.0.1",
        YANFIELD_ACCESS_TOKEN: token,
        YANFIELD_DB_PATH: path.join(tmpDir, "token.db"),
      });
      const url = (p) => `${ready.url}${authApiUrl(p)}`;
      const jar = { cookie: "" };
      const doFetch = cookieFetch(jar);

      // 归一化：字段缺失时免鉴权部署按已放行处理，绝不能把本机模式误锁。
      assert.deepEqual(normalizeAuthStatus({}), { authRequired: false, authenticated: true });
      assert.deepEqual(normalizeAuthStatus(null), { authRequired: false, authenticated: true });
      assert.deepEqual(normalizeAuthStatus({ authRequired: true }), { authRequired: true, authenticated: false });
      assert.deepEqual(normalizeAuthStatus({ authRequired: true, authenticated: true }), { authRequired: true, authenticated: true });

      const unauth = await fetchAuthStatus({ fetch: doFetch, url });
      assert.deepEqual(unauth, { authRequired: true, authenticated: false }, "未登录必须如实返回未鉴权");
      let state = authSessionReducer(initialAuthSessionState, { type: "status", status: unauth });
      assert.equal(state.phase, "locked", "鉴权开启且未登录必须拦截");
      assert.equal(shouldRenderGate(state), true, "必须渲染解锁门禁");

      // 全局 401 拦截：受保护接口确实会 401，且公开路径不会触发退回。
      const protectedRes = await fetch(`${ready.url}/yanfield/api/system`);
      assert.equal(protectedRes.status, 401, "未鉴权的受保护接口必须 401");
      assert.equal(isAuthBypassUrl("/yanfield/api/auth/login"), true);
      assert.equal(isAuthBypassUrl("/api/auth/status"), true);
      assert.equal(isAuthBypassUrl("/yanfield/api/auth/logout"), true);
      assert.equal(isAuthBypassUrl("/yanfield/api/health"), true);
      assert.equal(isAuthBypassUrl("/yanfield/api/ai/agent"), false, "受保护路径必须能触发退回解锁页");
      assert.equal(normalizeAuthPath("/yanfield/api/system/?x=1"), "/api/system");
      state = authSessionReducer(state, { type: "unauthorized" });
      assert.equal(state.phase, "locked", "鉴权开启时 401 必须平滑退回解锁页");

      // 错误口令：401 → invalid
      const wrong = await loginWithToken("wrong-token-value", { fetch: doFetch, url });
      assert.equal(wrong.ok, false);
      assert.equal(wrong.failure.code, "invalid", "错误口令必须归类为 invalid（401）");
      assert.match(wrong.failure.message, /访问令牌不正确/, "必须带出服务端中文说明");
      state = authSessionReducer(state, { type: "login-failed", failure: wrong.failure, now: 1000 });
      assert.equal(state.failure, "invalid");
      assert.equal(state.cooldownUntil, 0, "401 不应产生冷却");

      // 正确口令：登录成功 → 状态流转为 open
      const ok = await loginWithToken(token, { fetch: doFetch, url });
      assert.equal(ok.ok, true, "正确口令必须登录成功");
      assert.deepEqual(ok.status, { authRequired: true, authenticated: true });
      state = authSessionReducer(state, { type: "login-ok", status: ok.status });
      assert.equal(state.phase, "open");
      assert.equal(state.authenticated, true);
      assert.equal(shouldRenderGate(state), false, "解锁成功后必须放行");

      const authed = await fetchAuthStatus({ fetch: doFetch, url });
      assert.equal(authed.authenticated, true, "会话 Cookie 必须生效");

      // 登出：回到 locked
      assert.equal(await logoutSession({ fetch: doFetch, url }), true, "登出必须成功");
      state = authSessionReducer(state, { type: "logout" });
      assert.equal(state.phase, "locked", "登出后必须回到解锁页");
      assert.equal(state.authenticated, false);
      const afterLogout = await fetchAuthStatus({ fetch: doFetch, url });
      assert.equal(afterLogout.authenticated, false, "登出后会话 Cookie 必须失效");

      // 网络不可达：归类为 offline，不误报成口令错误
      const offline = await loginWithToken(token, {
        url: () => "http://127.0.0.1:1/yanfield/api/auth/login",
      });
      assert.equal(offline.ok, false);
      assert.equal(offline.failure.code, "offline", "连不上服务必须归类为 offline");

      await server.stop();
      console.log("[mobile-stage3] Group 1b passed (gate, 401, login/logout flow, offline)");
    }

    // ---- 1c: 连续输错 5 次 → 429 限频锁定 + 剩余冷却 ----
    {
      const token = "mobile-stage3-lock-0123456789abcd";
      const { server, ready } = await startServer({
        YANFIELD_HOST: "127.0.0.1",
        YANFIELD_ACCESS_TOKEN: token,
        YANFIELD_DB_PATH: path.join(tmpDir, "lock.db"),
      });
      const url = (p) => `${ready.url}${authApiUrl(p)}`;
      const doFetch = cookieFetch({ cookie: "" });

      for (let attempt = 1; attempt <= 5; attempt += 1) {
        const res = await loginWithToken("wrong-token-value", { fetch: doFetch, url });
        assert.equal(res.ok, false);
        assert.equal(res.failure.code, "invalid", `第 ${attempt} 次错误口令必须 401`);
      }
      const locked = await loginWithToken(token, { fetch: doFetch, url });
      assert.equal(locked.ok, false, "锁定期间即使口令正确也必须被拒");
      assert.equal(locked.failure.code, "locked", "连续失败 5 次后必须返回 429 锁定");
      assert.ok(locked.failure.retryAfterMs > 0, "429 必须带机器可读的剩余冷却");
      assert.ok(locked.failure.retryAfterMs <= 15 * 60 * 1000, "剩余冷却不得超过 15 分钟");

      const now = 1_700_000_000_000;
      // 真实路径：先因未登录进入 locked，再在门禁页上提交口令失败。
      const gated = authSessionReducer(initialAuthSessionState, {
        type: "status",
        status: { authRequired: true, authenticated: false },
      });
      assert.equal(gated.phase, "locked");
      const state = authSessionReducer(gated, {
        type: "login-failed",
        failure: locked.failure,
        now,
      });
      assert.equal(state.phase, "locked", "锁定后必须仍停在解锁页");
      assert.equal(state.cooldownUntil, now + locked.failure.retryAfterMs);
      const remaining = remainingCooldownMs(state, now + 60_000);
      assert.equal(remaining, locked.failure.retryAfterMs - 60_000, "剩余冷却必须随时间递减");
      assert.equal(remainingCooldownMs(state, now + locked.failure.retryAfterMs + 1), 0, "冷却结束后必须归零");
      assert.equal(remainingCooldownMs(state, now - 10_000), locked.failure.retryAfterMs + 10_000, "时间倒流也不得为负");

      const parts = cooldownParts(remaining);
      assert.equal(parts.unit, "minute");
      assert.equal(parts.value, Math.ceil(remaining / 60_000));
      assert.deepEqual(cooldownParts(30_000), { unit: "second", value: 30 }, "不足一分钟按秒展示");
      assert.equal(cooldownParts(0), null);
      assert.equal(cooldownParts(-1), null);
      assert.equal(cooldownParts(Number.NaN), null);

      await server.stop();
      console.log("[mobile-stage3] Group 1c passed (429 lockout with machine-readable cooldown)");
    }
  }

  // =========================================================================
  // Group 2: runId 断线自动续接与显式取消（真实后端 + SSE 中途断流）
  // =========================================================================
  {
    const dbPath = path.join(tmpDir, "agent.db");
    process.env.YANFIELD_DB_PATH = dbPath;
    process.env.YANFIELD_ALLOW_LOCAL_AI_FOR_TEST = "1";

    const scenario = { delayMs: 0, callCount: 0 };
    const mockServer = http.createServer((req, res) => {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      req.on("data", () => undefined);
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

    const entryPath = path.join(tmpDir, "stage3-agent-entry.ts");
    const outPath = path.join(tmpDir, "stage3-agent-bundle.mjs");
    fs.writeFileSync(
      entryPath,
      [
        `export * as dbMod from ${JSON.stringify(path.join(root, "src/yanfield/lib/db/index.ts"))};`,
        `export * as seedMod from ${JSON.stringify(path.join(root, "src/yanfield/lib/seed.ts"))};`,
        `export * as repo from ${JSON.stringify(path.join(root, "src/yanfield/lib/repo.ts"))};`,
        `export * as aiProfilesStore from ${JSON.stringify(path.join(root, "src/yanfield/lib/ai/providers/store.ts"))};`,
        `export * as agentRoute from ${JSON.stringify(path.join(root, "src/yanfield/app/api/ai/agent/route.ts"))};`,
        `export * as runsRoute from ${JSON.stringify(path.join(root, "src/yanfield/app/api/ai/agent/runs/[runId]/route.ts"))};`,
        `export * as cancelRoute from ${JSON.stringify(path.join(root, "src/yanfield/app/api/ai/agent/runs/[runId]/cancel/route.ts"))};`,
        `export * as resumeMod from ${JSON.stringify(path.join(root, "src/yanfield/lib/ai/agent/resume-slot.ts"))};`,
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
    const { dbMod, seedMod, repo, aiProfilesStore, agentRoute, runsRoute, cancelRoute, resumeMod } = mod;
    const {
      RESUME_MAX_AGE_MS,
      clearResumeSlot,
      isResumable,
      isTerminalSnapshot,
      mergeSnapshotIntoRun,
      nextResumeDelayMs,
      readResumeSlot,
      writeResumeSlot,
    } = resumeMod;

    assert.equal(dbMod.getDb().prepare("PRAGMA user_version").get().user_version, 19, "SCHEMA_VERSION 必须保持 19 不变");
    await seedMod.ensureReady();

    const profileState = await aiProfilesStore.createAiProfile({
      name: "Stage3 Mock",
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
    const profileId = profileState.profiles.find((item) => item.name === "Stage3 Mock")?.id ?? profileState.profiles[0].id;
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

    /** 读到 meta 拿到 runId 就返回 reader，由调用方决定何时断开（模拟锁屏 / 切后台）。 */
    const readUntilMeta = async (response) => {
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let runId = "";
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
          if (event.type === "meta" && event.runId) {
            runId = event.runId;
            return { reader, runId };
          }
        }
      }
      return { reader, runId };
    };

    const snapshotOf = async (runId) =>
      (await runsRoute.GET(new Request(`http://yanfield.local/api/ai/agent/runs/${runId}`), {
        params: Promise.resolve({ runId }),
      })).json();

    // ---- 2a: 退避与槽位纯逻辑 ----
    assert.deepEqual(
      [0, 1, 2, 3, 4, 5, 10].map((attempt) => nextResumeDelayMs(attempt)),
      [1000, 2000, 4000, 8000, 15000, 15000, 15000],
      "轮询退避必须是 1s→2s→4s→8s→15s 封顶",
    );
    assert.equal(nextResumeDelayMs(-3), 1000, "负数尝试次数不得产生更短或更长的异常间隔");
    assert.equal(nextResumeDelayMs(Number.NaN), 1000);

    const storage = fakeStorage();
    assert.equal(readResumeSlot(storage), null, "空槽必须返回 null");
    assert.equal(writeResumeSlot(storage, { runId: "r1", novelId, chapterId: null, at: 1000 }), true);
    const slot = readResumeSlot(storage, 2000);
    assert.equal(slot.runId, "r1");
    assert.equal(slot.novelId, novelId);
    assert.equal(isResumable(slot, 2000), true);
    assert.equal(isResumable(slot, 1000 + RESUME_MAX_AGE_MS + 1), false, "过期槽不得续接");
    assert.equal(readResumeSlot(storage, 1000 + RESUME_MAX_AGE_MS + 1), null, "过期槽读取即视为无效");

    // 清槽只清自己这一轮
    writeResumeSlot(storage, { runId: "r2", novelId, chapterId: null, at: 2000 });
    clearResumeSlot(storage, "r1");
    assert.equal(readResumeSlot(storage, 2000).runId, "r2", "清别人的 runId 不得误删当前槽");
    clearResumeSlot(storage, "r2");
    assert.equal(readResumeSlot(storage, 2000), null, "清自己的 runId 必须清空");

    // 存储被禁用 / 内容损坏都不能抛
    const broken = {
      getItem: () => "{not json",
      setItem: () => { throw new Error("quota"); },
      removeItem: () => { throw new Error("quota"); },
    };
    assert.equal(readResumeSlot(broken), null);
    assert.equal(writeResumeSlot(broken, { runId: "x", novelId: "y", chapterId: null, at: 1 }), false);
    assert.doesNotThrow(() => clearResumeSlot(broken));
    assert.equal(readResumeSlot(null), null);
    assert.equal(writeResumeSlot(null, { runId: "x", novelId: "y", chapterId: null, at: 1 }), false);

    // ---- 2b: SSE 中途断流 → 轮询 runs/:runId 拉回完整进度 ----
    scenario.delayMs = 0;
    const first = await postRun({ novelId, message: "请续写一段", profileId });
    const firstMeta = await readUntilMeta(first);
    assert.ok(firstMeta.runId, "必须先收到 meta 事件拿到 runId");
    writeResumeSlot(storage, {
      runId: firstMeta.runId,
      novelId,
      chapterId: null,
      at: Date.now(),
      tabKey: "tab-1",
      assistantId: "msg-1",
    });
    // 模拟手机息屏：客户端直接断开 SSE，后台继续
    await firstMeta.reader.cancel();

    let snapshot = await snapshotOf(firstMeta.runId);
    for (let attempt = 0; attempt < 100 && !isTerminalSnapshot(snapshot); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      snapshot = await snapshotOf(firstMeta.runId);
    }
    assert.equal(snapshot.finished, true, "断流后后台任务必须继续跑完");
    assert.equal(snapshot.status, "complete", `断流后任务应正常完成，实际 ${snapshot.status}（${snapshot.error}）`);
    assert.match(snapshot.finalText, /后台续跑完成稿/, "快照必须完整恢复最终文本");
    assert.equal(snapshot.cancelable, false, "已完成的 run 不应再可取消");
    assert.equal(isTerminalSnapshot(snapshot), true, "终态判定必须命中");

    const merged = mergeSnapshotIntoRun(undefined, snapshot, { novelId, chapterId: null });
    assert.equal(merged.id, firstMeta.runId);
    assert.equal(merged.status, "complete", "快照状态必须折算回气泡可渲染的 AgentRun");
    assert.match(merged.summary, /后台续跑完成稿/, "折算后的 run 必须带上最终文本");
    assert.equal(merged.novelId, novelId);
    assert.deepEqual(merged.changes, snapshot.changes, "审阅单元候选必须原样带出");

    // 已有 run 时保留快照里没有的字段（steps / thoughts / references）
    const withExtras = mergeSnapshotIntoRun(
      {
        ...merged,
        steps: [{ id: "s1", label: "读资料", detail: "", status: "complete" }],
        references: [{ kind: "chapter", id: "c1", title: "第一章" }],
      },
      snapshot,
      { novelId, chapterId: null },
    );
    assert.equal(withExtras.steps.length, 1, "快照里没有的 steps 必须保留");
    assert.equal(withExtras.references.length, 1, "快照里没有的 references 必须保留");

    // 终态 → 清槽
    clearResumeSlot(storage, firstMeta.runId);
    assert.equal(readResumeSlot(storage), null, "运行终态后恢复槽必须清理");

    // ---- 2c: 显式停止 → POST .../cancel 真正中止并清槽 ----
    scenario.delayMs = 4000;
    const second = await postRun({ novelId, message: "请再续写一段", profileId });
    const secondMeta = await readUntilMeta(second);
    assert.ok(secondMeta.runId, "第二个 run 也必须拿到 runId");
    writeResumeSlot(storage, { runId: secondMeta.runId, novelId, chapterId: null, at: Date.now() });
    await secondMeta.reader.cancel();

    const cancelResponse = await cancelRoute.POST(
      new Request(`http://yanfield.local/api/ai/agent/runs/${secondMeta.runId}/cancel`, { method: "POST" }),
      { params: Promise.resolve({ runId: secondMeta.runId }) },
    );
    assert.equal(cancelResponse.status, 200, "显式取消必须成功");

    let cancelled = await snapshotOf(secondMeta.runId);
    for (let attempt = 0; attempt < 100 && !isTerminalSnapshot(cancelled); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      cancelled = await snapshotOf(secondMeta.runId);
    }
    assert.equal(cancelled.finished, true, "取消后任务必须收尾");
    assert.equal(cancelled.status, "aborted", `显式取消必须中止任务，实际 ${cancelled.status}`);

    clearResumeSlot(storage, secondMeta.runId);
    assert.equal(readResumeSlot(storage), null, "显式停止后恢复槽必须清理");

    mockServer.close();
    dbMod.closeDatabase();
    console.log("[mobile-stage3] Group 2 passed (resume slot, backoff, SSE break recovery, explicit cancel)");
  }

  // =========================================================================
  // Group 3: 触屏批改逻辑兼容（与桌面端产出完全一致的落盘载荷）
  // =========================================================================
  {
    const stage3Touch = await bundlePure(
      [
        'export * as blocksMod from "@/lib/diff/blocks"',
        'export * as reviewMod from "@/lib/editor/agent-review"',
        'export * as hunksMod from "@/lib/editor/review-hunks"',
        'export * as markupMod from "@/lib/editor/review-markup"',
        'export * as touchMod from "@/lib/editor/touch-markup"',
      ].join("\n"),
      "stage3-touch",
    );
    const { blocksMod, reviewMod, markupMod, touchMod } = stage3Touch;

    const originalPara = "夜雾浓重，陆沉竟然提着旧灯笼走上跳板，回头看了一眼码头。";
    const beforeHtml = [
      "<p>第一段：江风如刀，这是不可动摇的锁金句。</p>",
      "<p>第二段：腕口粗的毛竹竟然当场被巨力压成两截！</p>",
      `<p>${originalPara}</p>`,
      "<p>第四段：这是待整段划删的冗余过渡句。</p>",
    ].join("\n");
    const afterAiHtml = [
      "<p>第一段：江风如刀，这是不可动摇的锁金句。</p>",
      "<p>第二段：杯口粗的毛竹当场被巨力压成两截！</p>",
      `<p>${originalPara}</p>`,
      "<p>第四段：这是待整段划删的冗余过渡句。</p>",
    ].join("\n");

    const beforeBlocks = blocksMod.splitBlocks(beforeHtml);
    assert.equal(beforeBlocks.length, 4);
    const units = reviewMod.reviewUnits(beforeHtml, afterAiHtml);
    assert.equal(units.length, 1, "AI 仅改动了第 2 段");

    const original = markupMod.stripBlockEdgeNewlines(beforeBlocks[2].text);
    const commit = (manualState) =>
      markupMod.buildUnifiedReviewCommit({
        beforeBlocks,
        units,
        unitDrafts: {},
        manualState,
        mode: "reviewed",
      });

    // ---- 3a: 桌面端：直接按 review-markup 协议构造 ops ----
    const idxTiaoban = original.indexOf("跳板");
    const idxAfterMatou = original.indexOf("码头") + "码头".length;
    let desktopOps = [];
    let added = markupMod.addMarkupOp(
      desktopOps,
      { id: "d1", type: "replace", start: idxTiaoban, end: idxTiaoban + 2, text: "搭板" },
      original.length,
    );
    assert.equal(added.ok, true);
    desktopOps = added.ops;
    added = markupMod.addMarkupOp(
      desktopOps,
      { id: "d2", type: "insert", offset: idxAfterMatou, text: "的孤灯" },
      original.length,
    );
    assert.equal(added.ok, true);
    desktopOps = added.ops;
    const desktopState = {
      blocks: { 2: { ops: desktopOps }, 3: { deleteBlock: true } },
      insertBlocksAfter: { 2: ["新增段落：远岸钟声沉沉传来，水面泛起细碎涟漪。"] },
    };

    // ---- 3b: 触屏端：只经由 Bottom Sheet 意图构造同一份状态 ----
    let seq = 0;
    const nextId = () => `t${++seq}`;
    let touchState = markupMod.createEmptyManualReviewState();
    const step = (intent, label) => {
      const res = touchMod.applyTouchIntent(touchState, intent, beforeBlocks, nextId);
      assert.equal(res.ok, true, `触屏意图「${label}」必须成功：${res.reason}`);
      touchState = res.state;
      return res;
    };
    step({ kind: "replace", blockIndex: 2, target: "跳板", replacement: "搭板" }, "局部替换");
    step({ kind: "insert", blockIndex: 2, text: "的孤灯", anchor: "码头", side: "after" }, "指定句后插入");
    step({ kind: "delete-block", blockIndex: 3 }, "删此段");
    step(
      { kind: "add-after", blockIndex: 2, text: "新增段落：远岸钟声沉沉传来，水面泛起细碎涟漪。" },
      "段后加段",
    );

    const desktopPayload = commit(desktopState);
    const touchPayload = commit(touchState);
    assert.deepEqual(touchPayload, desktopPayload, "触屏与桌面必须产出完全一致的 buildUnifiedReviewCommit 载荷");
    assert.equal(touchPayload.hasAnyChanges, true);
    assert.equal(
      touchPayload.manualBlockOverrides[beforeBlocks[2].id],
      "夜雾浓重，陆沉竟然提着旧灯笼走上搭板，回头看了一眼码头的孤灯。",
    );
    assert.equal(touchPayload.manualBlockOverrides[beforeBlocks[3].id], null, "删此段必须落成 null 覆盖");
    assert.deepEqual(touchPayload.manualInsertAfter[beforeBlocks[2].id], [
      "新增段落：远岸钟声沉沉传来，水面泛起细碎涟漪。",
    ]);

    // ---- 3c: 段首 / 段尾插入与整段微调 ----
    const startInsert = touchMod.applyTouchIntent(
      markupMod.createEmptyManualReviewState(),
      { kind: "insert", blockIndex: 2, text: "【楔子】", side: "start" },
      beforeBlocks,
      nextId,
    );
    assert.equal(startInsert.ok, true);
    const endInsert = touchMod.applyTouchIntent(
      markupMod.createEmptyManualReviewState(),
      { kind: "insert", blockIndex: 2, text: "（完）", side: "end" },
      beforeBlocks,
      nextId,
    );
    assert.equal(endInsert.ok, true);
    assert.equal(
      markupMod.composeMarkupText(original, startInsert.state.blocks[2].ops),
      `【楔子】${original}`,
    );
    assert.equal(markupMod.composeMarkupText(original, endInsert.state.blocks[2].ops), `${original}（完）`);

    const retoneDesktop = { blocks: { 3: { customText: "第四段：改写后的过渡句。" } }, insertBlocksAfter: {} };
    const retoneTouch = touchMod.applyTouchIntent(
      markupMod.createEmptyManualReviewState(),
      { kind: "retone", blockIndex: 3, text: "第四段：改写后的过渡句。" },
      beforeBlocks,
      nextId,
    );
    assert.equal(retoneTouch.ok, true);
    assert.deepEqual(
      commit(retoneTouch.state),
      commit(retoneDesktop),
      "整段微调必须与桌面端 customText 产出同一份载荷",
    );

    // ---- 3d: 单步撤销、已删段还原、撤销新增段落 ----
    const insertRes = touchMod.applyTouchIntent(
      markupMod.createEmptyManualReviewState(),
      { kind: "insert", blockIndex: 2, text: "的孤灯", anchor: "码头", side: "after" },
      beforeBlocks,
      nextId,
    );
    const undoRes = touchMod.applyTouchIntent(
      insertRes.state,
      { kind: "undo-op", blockIndex: 2, opId: insertRes.opId },
      beforeBlocks,
      nextId,
    );
    assert.equal(undoRes.ok, true);
    assert.equal(
      markupMod.composeMarkupText(original, undoRes.state.blocks[2]?.ops ?? []),
      original,
      "单步撤销后必须字节级回到原文",
    );
    const undoAgain = touchMod.applyTouchIntent(
      undoRes.state,
      { kind: "undo-op", blockIndex: 2, opId: insertRes.opId },
      beforeBlocks,
      nextId,
    );
    assert.equal(undoAgain.ok, false, "重复撤销必须被拒绝而不是静默成功");

    const deleted = touchMod.applyTouchIntent(
      markupMod.createEmptyManualReviewState(),
      { kind: "delete-block", blockIndex: 3 },
      beforeBlocks,
      nextId,
    );
    const restored = touchMod.applyTouchIntent(deleted.state, { kind: "restore-block", blockIndex: 3 }, beforeBlocks, nextId);
    assert.equal(restored.ok, true, "已删段必须能一键还原");
    assert.equal(commit(restored.state).hasAnyChanges, false, "还原后不得残留任何改动");
    const restoreTwice = touchMod.applyTouchIntent(restored.state, { kind: "restore-block", blockIndex: 3 }, beforeBlocks, nextId);
    assert.equal(restoreTwice.ok, false, "未标记删除的段落不能假装还原");

    const addedAfter = touchMod.applyTouchIntent(
      markupMod.createEmptyManualReviewState(),
      { kind: "add-after", blockIndex: 2, text: "新增一段。" },
      beforeBlocks,
      nextId,
    );
    const removedInsert = touchMod.applyTouchIntent(
      addedAfter.state,
      { kind: "remove-insert", blockIndex: 2, index: 0 },
      beforeBlocks,
      nextId,
    );
    assert.equal(removedInsert.ok, true);
    assert.equal(commit(removedInsert.state).hasAnyChanges, false, "撤销新增段落后不得残留改动");

    // ---- 3e: 拒绝路径（定位失败 / 重叠 / 冻结段）----
    // 「头」在本段出现两次（「回头」与「码头」）：不指定更长的片段就必须拒绝，避免改错位置。
    assert.equal(original.split("头").length - 1, 2, "测试前提：目标短句在段内出现两次");
    const ambiguous = touchMod.applyTouchIntent(
      markupMod.createEmptyManualReviewState(),
      { kind: "replace", blockIndex: 2, target: "头", replacement: "首" },
      beforeBlocks,
      nextId,
    );
    assert.equal(ambiguous.ok, false, "段内多次出现的短句必须拒绝，避免改错位置");
    assert.match(ambiguous.reason, /出现多次/);
    assert.deepEqual(ambiguous.state, markupMod.createEmptyManualReviewState(), "拒绝不得污染状态");

    const notFound = touchMod.applyTouchIntent(
      markupMod.createEmptyManualReviewState(),
      { kind: "replace", blockIndex: 2, target: "不存在的短句", replacement: "x" },
      beforeBlocks,
      nextId,
    );
    assert.equal(notFound.ok, false);
    assert.match(notFound.reason, /未找到目标短句/);

    // 真正重叠：「走上跳板」与已批改的「跳板」半开区间相交。
    const baseReplace = touchMod.applyTouchIntent(
      markupMod.createEmptyManualReviewState(),
      { kind: "replace", blockIndex: 2, target: "跳板", replacement: "搭板" },
      beforeBlocks,
      nextId,
    );
    assert.equal(baseReplace.ok, true);
    const overlapping = touchMod.applyTouchIntent(
      baseReplace.state,
      { kind: "replace", blockIndex: 2, target: "走上跳板", replacement: "踏上跳板" },
      beforeBlocks,
      nextId,
    );
    assert.equal(overlapping.ok, false, "与已有批改重叠必须被拒绝");
    assert.equal(overlapping.state, baseReplace.state, "重叠拒绝必须原样返回原状态");

    // 边界：插入点恰好落在区间批改的 end 上属于协议允许的「后插入」，不算冲突。
    const adjacent = touchMod.applyTouchIntent(
      baseReplace.state,
      { kind: "insert", blockIndex: 2, text: "上", anchor: "跳板", side: "after" },
      beforeBlocks,
      nextId,
    );
    assert.equal(adjacent.ok, true, "紧贴区间批改末尾的插入必须被允许");

    const frozen = touchMod.applyTouchIntent(
      retoneTouch.state,
      { kind: "replace", blockIndex: 3, target: "过渡句", replacement: "过场" },
      beforeBlocks,
      nextId,
    );
    assert.equal(frozen.ok, false, "已整段微调的段落必须先还原");

    const missingBlock = touchMod.applyTouchIntent(
      markupMod.createEmptyManualReviewState(),
      { kind: "delete-block", blockIndex: 99 },
      beforeBlocks,
      nextId,
    );
    assert.equal(missingBlock.ok, false, "越界段落必须被拒绝");

    console.log("[mobile-stage3] Group 3 passed (touch intents reuse review-markup, identical commit payload)");
  }

  // =========================================================================
  // Group 4: 视口与安全区纯函数计算
  // =========================================================================
  {
    const viewportMod = await bundlePure('export * from "@/lib/ui/viewport"', "stage3-viewport");
    const {
      KEYBOARD_INSET_THRESHOLD,
      bottomBarPadding,
      keyboardViewportState,
      topBarPadding,
      visualViewportKeyboardInset,
      visualViewportRect,
      resolveViewportPads,
    } = viewportMod;

    assert.equal(KEYBOARD_INSET_THRESHOLD, 80, "阈值必须与既有门禁一致");

    // 地址栏抖动不算键盘；真实键盘高度保留
    assert.equal(visualViewportKeyboardInset({ layoutHeight: 844, viewportHeight: 800 }), 0);
    assert.equal(visualViewportKeyboardInset({ layoutHeight: 844, viewportHeight: 544 }), 300);
    assert.equal(visualViewportKeyboardInset({ layoutHeight: 844, viewportHeight: 764 }), 80, "恰好达阈值必须计入");
    assert.equal(visualViewportKeyboardInset({ layoutHeight: 844, viewportHeight: 765 }), 0, "差 1px 低于阈值必须归零");

    // iOS 把布局视口整体上推：offsetTop 必须参与计算
    assert.equal(visualViewportKeyboardInset({ layoutHeight: 844, viewportHeight: 524, viewportOffsetTop: 20 }), 300);
    assert.equal(visualViewportKeyboardInset({ layoutHeight: 844, viewportHeight: 544, viewportOffsetTop: 20 }), 280);

    // 回弹归零 + 绝不出现负值
    assert.equal(visualViewportKeyboardInset({ layoutHeight: 844, viewportHeight: 844 }), 0);
    assert.equal(visualViewportKeyboardInset({ layoutHeight: 844, viewportHeight: 900 }), 0, "可视高度超出布局高度也不得为负");
    assert.equal(visualViewportKeyboardInset({ layoutHeight: 844, viewportHeight: 844, viewportOffsetTop: 40 }), 0);
    assert.equal(visualViewportKeyboardInset({ layoutHeight: 0, viewportHeight: 0 }), 0);
    assert.equal(visualViewportKeyboardInset({ layoutHeight: Number.NaN, viewportHeight: Number.NaN }), 0);
    assert.equal(visualViewportKeyboardInset({ layoutHeight: -100, viewportHeight: -50 }), 0);
    assert.equal(visualViewportKeyboardInset({ layoutHeight: 844, viewportHeight: 844, viewportOffsetTop: -30 }), 0, "负偏移不得产生负值");

    // 自定义阈值
    assert.equal(visualViewportKeyboardInset({ layoutHeight: 844, viewportHeight: 800, threshold: 40 }), 44);
    assert.equal(visualViewportKeyboardInset({ layoutHeight: 844, viewportHeight: 844, threshold: 0 }), 0);

    assert.deepEqual(visualViewportRect({ width: 390, height: 300, offsetLeft: 10, offsetTop: 20 }), {
      left: 10, top: 20, width: 390, height: 300,
    });
    assert.deepEqual(visualViewportRect({ width: -5, height: -5, offsetLeft: -5, offsetTop: -5 }), {
      left: 0, top: 0, width: 0, height: 0,
    }, "非法输入必须夹到 0");

    // 键盘状态：弹起 / 回弹
    assert.deepEqual(keyboardViewportState({ layoutHeight: 844, viewportHeight: 524, viewportOffsetTop: 20 }), {
      open: true, inset: 300, offsetTop: 20, visibleHeight: 524, layoutHeight: 844,
    });
    const closed = keyboardViewportState({ layoutHeight: 844, viewportHeight: 800 });
    assert.equal(closed.open, false, "抖动不得判成键盘弹起");
    assert.equal(closed.inset, 0);
    assert.equal(keyboardViewportState({ layoutHeight: 844, viewportHeight: 900 }).inset, 0, "回弹后必须归零");

    // 底栏留白：基础 / 安全区 / 键盘三者取最大，无负值
    assert.equal(bottomBarPadding({ base: 16, safeAreaBottom: 0, keyboardInset: 0 }), 16);
    assert.equal(bottomBarPadding({ base: 16, safeAreaBottom: 34, keyboardInset: 0 }), 34, "全面屏手势横条必须留白");
    assert.equal(bottomBarPadding({ base: 16, safeAreaBottom: 34, keyboardInset: 300 }), 300, "键盘弹起时安全区不得叠出双份空白");
    assert.equal(bottomBarPadding({ base: 16, safeAreaBottom: 34, keyboardInset: 10 }), 34);
    assert.equal(bottomBarPadding({ base: -5, safeAreaBottom: -9, keyboardInset: -3 }), 0, "任何输入都不得产生负留白");
    assert.equal(bottomBarPadding({}), 0);
    assert.equal(bottomBarPadding({ base: Number.NaN, safeAreaBottom: Number.NaN, keyboardInset: Number.NaN }), 0);

    // 顶栏留白：刘海安全区
    assert.equal(topBarPadding({ base: 0, safeAreaTop: 47 }), 47);
    assert.equal(topBarPadding({ base: 12, safeAreaTop: 0 }), 12);
    assert.equal(topBarPadding({ base: 12, safeAreaTop: 47 }), 47);
    assert.equal(topBarPadding({ base: -1, safeAreaTop: -2 }), 0);
    assert.equal(topBarPadding({}), 0);

    // nativePadding 模式：原生已加内边距，前端只取基础留白，安全区/键盘归零
    assert.deepEqual(
      resolveViewportPads({ nativePadding: true, safeAreaTop: 47, safeAreaBottom: 34, keyboardInset: 300, topBase: 0, bottomBase: 10 }),
      { topPad: 0, bottomPad: 10, safeTop: 0, safeBottom: 0, keyboardInset: 0 },
      "nativePadding 模式不得叠出双份安全区/键盘留白",
    );
    assert.deepEqual(
      resolveViewportPads({ nativePadding: false, safeAreaTop: 47, safeAreaBottom: 34, keyboardInset: 300 }),
      { topPad: 47, bottomPad: 300, safeTop: 47, safeBottom: 34, keyboardInset: 300 },
      "非原生模式沿用 max() 原语",
    );
    assert.equal(resolveViewportPads({ nativePadding: true, bottomBase: -3 }).bottomPad, 0, "负基础留白夹到 0");

    console.log("[mobile-stage3] Group 4 passed (keyboard inset, iOS offset, bounce-to-zero, safe-area padding, native-padding dedup)");
  }

  console.log("[mobile-stage3] ALL 4 GROUPS PASSED");
} catch (error) {
  failed = true;
  console.error("[mobile-stage3] FAILED:", error);
} finally {
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    /* Windows 下偶发文件句柄未释放：清理失败不影响断言结论 */
  }
}

process.exit(failed ? 1 : 0);
