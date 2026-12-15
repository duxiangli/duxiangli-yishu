/**
 * 洁净室 Phase CR-3d 契约测试（test-first）：锁定 AI / Chat 全部 14 个路由。
 *
 * F1 sse.ts：正常流 / 脱敏 / 取消 / 工作区锁 409；backgroundSseResponse 断流退订、
 *    replay 期异常释放与 activeStreams 归零；linkedSignal。
 * F2 ai/agent/** 与 ai/context、ai/pricing：列表、demo 后台 SSE、critic_repair 限制、
 *    GET/PATCH [id]、apply/undo、context GET/POST、pricing GET。
 * F3 ai/chat、ai/task、ai/codex、ai/archives/extract：demo SSE 流与必填/边界校验。
 * F4 chat/sessions/**：会话与消息 CRUD、分页游标与 400/404 校验闭环。
 *
 * 纯 node:assert + 隔离临时目录，零外网。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const abs = (rel) => path.join(root, rel);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-cr3d-"));
const dbPath = path.join(dir, "yanfield.db");

process.env.YANFIELD_DB_PATH = dbPath;
process.env.YANFIELD_DATA_DIR = dir;
process.env.YANFIELD_IN_DSH = "0";
process.env.YANFIELD_ALLOW_LOCAL_AI_FOR_TEST = "1";
delete process.env.YANFIELD_SECRET_KEY;
delete process.env.DEEPSEEK_API_KEY;
delete process.env.YANFIELD_ACCESS_TOKEN;

/* ------------------------------ 打包 ------------------------------ */

const bundle = path.join(dir, "cr3d.mjs");
const entry = path.join(dir, "entry.ts");
const modules = [
  ["sse", "src/yanfield/app/api/ai/sse.ts"],
  ["agentRoute", "src/yanfield/app/api/ai/agent/route.ts"],
  ["agentIdRoute", "src/yanfield/app/api/ai/agent/[id]/route.ts"],
  ["agentApplyRoute", "src/yanfield/app/api/ai/agent/[id]/apply/route.ts"],
  ["archiveExtractRoute", "src/yanfield/app/api/ai/archives/extract/route.ts"],
  ["aiChatRoute", "src/yanfield/app/api/ai/chat/route.ts"],
  ["codexRoute", "src/yanfield/app/api/ai/codex/route.ts"],
  ["contextRoute", "src/yanfield/app/api/ai/context/route.ts"],
  ["pricingRoute", "src/yanfield/app/api/ai/pricing/route.ts"],
  ["taskRoute", "src/yanfield/app/api/ai/task/route.ts"],
  ["chatSessionsRoute", "src/yanfield/app/api/chat/sessions/route.ts"],
  ["chatSessionRoute", "src/yanfield/app/api/chat/sessions/[id]/route.ts"],
  ["chatMessagesRoute", "src/yanfield/app/api/chat/sessions/[id]/messages/route.ts"],
  ["chatMessageRoute", "src/yanfield/app/api/chat/sessions/[id]/messages/[messageId]/route.ts"],
  ["repo", "src/yanfield/lib/repo.ts"],
  ["db", "src/yanfield/lib/db/index.ts"],
  ["seed", "src/yanfield/lib/seed.ts"],
  ["mutationLock", "src/yanfield/lib/workspace/mutation-lock.ts"],
  ["store", "src/yanfield/lib/ai/agent/store.ts"],
];
fs.writeFileSync(
  entry,
  modules.map(([name, rel]) => `export * as ${name} from ${JSON.stringify(abs(rel))};`).join("\n"),
  "utf8",
);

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
  plugins: [{
    name: "root-package-json",
    setup(build) {
      build.onResolve({ filter: /^@\/package\.json$/ }, () => ({ path: abs("package.json") }));
    },
  }],
  banner: { js: "import { createRequire as __yfCreateRequire } from \"node:module\"; const require = __yfCreateRequire(import.meta.url);" },
  logLevel: "silent",
});

const mod = await import(pathToFileURL(bundle).href);
const {
  sse, agentRoute, agentIdRoute, agentApplyRoute, archiveExtractRoute,
  aiChatRoute, codexRoute, contextRoute, pricingRoute, taskRoute,
  chatSessionsRoute, chatSessionRoute, chatMessagesRoute, chatMessageRoute,
  repo, db, seed, mutationLock, store,
} = mod;

/* ------------------------------ 工具 ------------------------------ */

const routeCtx = (params = {}) => ({ params: Promise.resolve(params) });
const jsonRequest = (url, method, body, headers = {}) =>
  new Request(url, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const jsonBody = async (response) => JSON.parse(await response.text());
function parseSse(text) {
  return text
    .split(/\r?\n\r?\n/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => {
      const data = block
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("\n");
      try {
        return JSON.parse(data);
      } catch {
        return { raw: data };
      }
    });
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 15));

function makeRun(novelId, chapterId = null, extra = {}) {
  const stamp = new Date().toISOString();
  return {
    id: `run_${Math.random().toString(36).slice(2, 10)}`,
    novelId,
    chapterId,
    request: "契约测试",
    status: "ready",
    summary: "已准备候选",
    error: "",
    steps: [],
    changes: [],
    references: [],
    usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0, latencyMs: 0 },
    model: "demo-model",
    provider: "demo",
    preview: "",
    createdAt: stamp,
    updatedAt: stamp,
    ...extra,
  };
}

function makeFakeEntry(options = {}) {
  let listener = null;
  let unsubCount = 0;
  let resolveFinished = () => undefined;
  const whenFinished = new Promise((resolve) => {
    resolveFinished = resolve;
  });
  const replayEvents = options.replayEvents ?? [];
  const throwOnReplay = options.throwOnReplay ?? false;
  return {
    subscribe(fn, subscribeOptions) {
      listener = fn;
      if (subscribeOptions?.replay !== false) {
        for (const event of replayEvents) fn(event);
        if (throwOnReplay) {
          const circular = { type: "delta", text: "循环" };
          circular.self = circular;
          fn(circular);
        }
      }
      return () => {
        unsubCount += 1;
        listener = null;
      };
    },
    whenFinished,
    emit(event) {
      listener?.(event);
    },
    finish() {
      resolveFinished();
    },
    get unsubCount() {
      return unsubCount;
    },
    get hasListener() {
      return listener !== null;
    },
  };
}

await seed.ensureReady();

try {
  /* ================================================================
   * F1 sse.ts
   * ============================================================== */
  {
    assert.equal(sse.hasActiveAiStreams(), false, "初始不应有活动 AI 流");

    // 正常 SSE 流 + 结束归零
    const normal = sse.sseResponse(async function* () {
      yield { type: "delta", text: "甲" };
      yield { type: "delta", text: "乙" };
      yield { type: "done", usage: { promptTokens: 1, completionTokens: 2, totalTokens: 3, latencyMs: 1 } };
    });
    assert.equal(normal.headers.get("content-type"), "text/event-stream; charset=utf-8");
    assert.equal(normal.headers.get("cache-control"), "no-cache, no-transform");
    const normalEvents = parseSse(await normal.text());
    assert.deepEqual(normalEvents.map((ev) => ev.type), ["delta", "delta", "done"]);
    assert.equal(normalEvents[1].text, "乙");
    await tick();
    assert.equal(sse.hasActiveAiStreams(), false, "正常流结束后 activeStreams 必须归零");

    // 错误事件经 redactSecrets 脱敏
    const secretRes = sse.sseResponse(async function* () {
      throw new Error("上游失败 sk-live-cr3dsecret123456 Bearer topsecret-token");
    });
    const secretEvents = parseSse(await secretRes.text());
    assert.equal(secretEvents.length, 1);
    assert.equal(secretEvents[0].type, "error");
    assert.equal(secretEvents[0].code, "server");
    assert.ok(secretEvents[0].message.includes("上游失败"));
    assert.equal(secretEvents[0].message.includes("sk-live-cr3dsecret"), false, "sk- 密钥必须脱敏");
    assert.equal(secretEvents[0].message.includes("topsecret-token"), false, "Bearer token 必须脱敏");
    await tick();
    assert.equal(sse.hasActiveAiStreams(), false, "错误流结束后 activeStreams 必须归零");

    // 客户端取消：上游 signal 收到 abort 且 activeStreams 归零
    let aborted = false;
    const cancelRes = sse.sseResponse(async function* (signal) {
      signal.addEventListener("abort", () => {
        aborted = true;
      });
      yield { type: "delta", text: "首段" };
      await new Promise((resolve) => {
        if (signal.aborted) resolve(undefined);
        else signal.addEventListener("abort", resolve, { once: true });
      });
    });
    const reader = cancelRes.body.getReader();
    const firstChunk = await reader.read();
    assert.equal(firstChunk.done, false);
    assert.ok(new TextDecoder().decode(firstChunk.value).includes("首段"));
    await reader.cancel();
    await tick();
    assert.equal(aborted, true, "取消响应流必须 abort 上游 signal");
    assert.equal(sse.hasActiveAiStreams(), false, "取消后 activeStreams 必须归零");

    // 工作区变更锁：sseResponse / backgroundSseResponse 均 409 WORKSPACE_BUSY
    const lock = mutationLock.tryAcquireWorkspaceMutationLock("cr3d-contracts");
    assert.ok(lock);
    try {
      const lockedEntry = makeFakeEntry();
      assert.throws(
        () => sse.sseResponse(async function* () {}),
        (error) =>
          error?.status === 409 &&
          error?.details?.code === "WORKSPACE_BUSY" &&
          error?.details?.errors?.[0]?.code === "WORKSPACE_MUTATION_IN_PROGRESS",
        "锁定期 sseResponse 必须抛 409 WORKSPACE_BUSY",
      );
      assert.throws(
        () => sse.backgroundSseResponse(lockedEntry),
        (error) =>
          error?.status === 409 &&
          error?.details?.code === "WORKSPACE_BUSY" &&
          error?.details?.errors?.[0]?.code === "WORKSPACE_MUTATION_IN_PROGRESS",
        "锁定期 backgroundSseResponse 必须抛 409 WORKSPACE_BUSY",
      );
    } finally {
      mutationLock.releaseWorkspaceMutationLock(lock.id);
    }

    // backgroundSseResponse：客户端断流只退订，后台不被中断
    const entryA = makeFakeEntry({ replayEvents: [{ type: "delta", text: "后台首段" }] });
    const bgResA = sse.backgroundSseResponse(entryA);
    const bgReaderA = bgResA.body.getReader();
    const bgChunk = await bgReaderA.read();
    assert.equal(bgChunk.done, false);
    assert.ok(new TextDecoder().decode(bgChunk.value).includes("后台首段"));
    assert.equal(entryA.hasListener, true);
    await bgReaderA.cancel();
    await tick();
    assert.equal(entryA.unsubCount, 1, "客户端断流必须退订恰好一次");
    assert.equal(entryA.hasListener, false);
    assert.equal(sse.hasActiveAiStreams(), false, "断流后 activeStreams 必须归零");
    entryA.finish();
    await tick();
    assert.equal(entryA.unsubCount, 1, "后台完成后不得重复退订/扣减");

    // backgroundSseResponse：正常完成路径
    const entryB = makeFakeEntry({ replayEvents: [{ type: "delta", text: "完成前" }] });
    const bgResB = sse.backgroundSseResponse(entryB);
    const textPromiseB = bgResB.text();
    await tick();
    entryB.emit({ type: "done" });
    entryB.finish();
    const bgEventsB = parseSse(await textPromiseB);
    assert.deepEqual(bgEventsB.map((ev) => ev.type), ["delta", "done"]);
    await tick();
    assert.equal(entryB.unsubCount, 1, "whenFinished 关闭时必须退订一次");
    assert.equal(sse.hasActiveAiStreams(), false, "正常完成后 activeStreams 必须归零");

    // backgroundSseResponse：replay 期间 enqueue/序列化抛错也必须释放并补退订
    const entryC = makeFakeEntry({ replayEvents: [{ type: "delta", text: "前" }], throwOnReplay: true });
    const bgResC = sse.backgroundSseResponse(entryC);
    await tick();
    assert.equal(entryC.unsubCount, 1, "replay 失败释放后必须补调一次 unsub");
    assert.equal(sse.hasActiveAiStreams(), false, "replay 失败后 activeStreams 必须归零");
    const bgReaderC = bgResC.body.getReader();
    await bgReaderC.cancel();
    entryC.finish();
    await tick();
    assert.equal(entryC.unsubCount, 1, "释放后 cancel/whenFinished 不得重复退订或扣减");

    // linkedSignal：fallback 中止时联动
    const fallbackController = new AbortController();
    const linked = sse.linkedSignal(new Request("http://yanfield.local/api/ai/chat"), fallbackController.signal);
    assert.equal(linked.aborted, false);
    fallbackController.abort();
    assert.equal(linked.aborted, true);

    console.log("[cr3d] F1 passed (sse stream/redact/cancel/lock/background release/linkedSignal)");
  }

  /* ================================================================
   * F2 ai/agent/**、ai/context、ai/pricing
   * ============================================================== */
  {
    const novel = repo.createNovel({ title: "CR-3d 契约作品" });
    const volume = repo.createVolume(novel.id, { title: "第一卷" });
    const chapter = repo.createChapter(novel.id, {
      title: "第一章 雾中",
      volumeId: volume.id,
      content: "<p>陆知白在更楼敲响旧梆子，远处灯影微动。</p>",
    });
    const character = repo.createCharacter(novel.id, { name: "陆知白", identity: "更楼更夫" });

    // GET /api/ai/agent?novelId=...
    const listRes = await agentRoute.GET(
      new Request(`http://yanfield.local/api/ai/agent?novelId=${novel.id}`),
      routeCtx(),
    );
    assert.equal(listRes.status, 200);
    const listJson = await jsonBody(listRes);
    assert.equal(Array.isArray(listJson.items), true);

    const listMissing = await agentRoute.GET(
      new Request("http://yanfield.local/api/ai/agent"),
      routeCtx(),
    );
    assert.equal(listMissing.status, 400);

    // POST demo 后台续跑 SSE
    const agentRes = await agentRoute.POST(
      jsonRequest("http://yanfield.local/api/ai/agent", "POST", {
        novelId: novel.id,
        chapterId: chapter.id,
        message: "写一段",
      }),
      routeCtx(),
    );
    assert.equal(agentRes.status, 200);
    assert.equal(agentRes.headers.get("content-type"), "text/event-stream; charset=utf-8");
    const agentEvents = parseSse(await agentRes.text());
    const meta = agentEvents.find((ev) => ev.type === "meta");
    assert.ok(meta?.runId, "后台 demo run 必须产生 meta.runId");
    const finalAgent = [...agentEvents].reverse().find((ev) => ev.type === "agent");
    assert.equal(finalAgent.run.status, "complete");
    assert.ok(finalAgent.run.summary.includes("离线演示模型"));
    assert.equal(store.getRun(meta.runId).status, "complete", "后台 run 必须持久化终态");
    await tick();
    assert.equal(sse.hasActiveAiStreams(), false, "后台 SSE 结束后不得残留活动流");
    const listedAfter = await jsonBody(
      await agentRoute.GET(
        new Request(`http://yanfield.local/api/ai/agent?novelId=${novel.id}`),
        routeCtx(),
      ),
    );
    assert.equal(listedAfter.items.some((item) => item.id === meta.runId), true);

    // critic_repair repairRound=2 -> 400 E_REPAIR_LIMIT_REACHED
    const repairLimited = await agentRoute.POST(
      jsonRequest("http://yanfield.local/api/ai/agent", "POST", {
        action: "critic_repair",
        novelId: novel.id,
        draftText: "待修订草稿",
        criticReport: { passed: false, score: 60, issues: [] },
        repairRound: 2,
      }),
      routeCtx(),
    );
    assert.equal(repairLimited.status, 400);
    const repairLimitedJson = await jsonBody(repairLimited);
    assert.equal(repairLimitedJson.error.code, "E_REPAIR_LIMIT_REACHED");
    assert.ok(repairLimitedJson.error.message.includes("1 轮"));

    const repairInvalid = await agentRoute.POST(
      jsonRequest("http://yanfield.local/api/ai/agent", "POST", {
        action: "critic_repair",
        novelId: novel.id,
        repairRound: 1,
      }),
      routeCtx(),
    );
    assert.equal(repairInvalid.status, 400);
    assert.ok((await jsonBody(repairInvalid)).error.startsWith("自修参数无效"));

    const repairNoNovel = await agentRoute.POST(
      jsonRequest("http://yanfield.local/api/ai/agent", "POST", {
        action: "critic_repair",
        draftText: "草稿",
        criticReport: { passed: true, score: 90, issues: [] },
      }),
      routeCtx(),
    );
    assert.equal(repairNoNovel.status, 400);
    assert.equal((await jsonBody(repairNoNovel)).error, "缺少 bookId / novelId");

    // ai/agent/[id] GET / PATCH
    const pendingRun = makeRun(novel.id, chapter.id, {
      changes: [{
        id: "chg_pending",
        kind: "character",
        targetId: character.id,
        title: character.name,
        reason: "改身份",
        state: "pending",
        before: repo.getCharacter(character.id),
        after: { identity: "巡夜更夫" },
      }],
    });
    store.saveRun(pendingRun);
    const getRunRes = await agentIdRoute.GET(
      new Request(`http://yanfield.local/api/ai/agent/${pendingRun.id}?novelId=${novel.id}`),
      routeCtx({ id: pendingRun.id }),
    );
    assert.equal(getRunRes.status, 200);
    assert.equal((await jsonBody(getRunRes)).id, pendingRun.id);
    const getWrongNovel = await agentIdRoute.GET(
      new Request(`http://yanfield.local/api/ai/agent/${pendingRun.id}?novelId=other_novel`),
      routeCtx({ id: pendingRun.id }),
    );
    assert.equal(getWrongNovel.status, 404);
    const patchWrongOp = await agentIdRoute.PATCH(
      jsonRequest(`http://yanfield.local/api/ai/agent/${pendingRun.id}`, "PATCH", {
        novelId: novel.id,
        op: "accept-all",
        changeId: "chg_pending",
      }),
      routeCtx({ id: pendingRun.id }),
    );
    assert.equal(patchWrongOp.status, 400);
    const patchReject = await agentIdRoute.PATCH(
      jsonRequest(`http://yanfield.local/api/ai/agent/${pendingRun.id}`, "PATCH", {
        novelId: novel.id,
        op: "reject",
        changeId: "chg_pending",
      }),
      routeCtx({ id: pendingRun.id }),
    );
    assert.equal(patchReject.status, 200);
    const rejectedRun = await jsonBody(patchReject);
    assert.equal(rejectedRun.changes[0].state, "rejected");
    const patchAgain = await agentIdRoute.PATCH(
      jsonRequest(`http://yanfield.local/api/ai/agent/${pendingRun.id}`, "PATCH", {
        novelId: novel.id,
        op: "reject",
        changeId: "chg_pending",
      }),
      routeCtx({ id: pendingRun.id }),
    );
    assert.equal(patchAgain.status, 409);
    const runningRun = makeRun(novel.id, chapter.id, { status: "running" });
    store.saveRun(runningRun);
    const patchRunning = await agentIdRoute.PATCH(
      jsonRequest(`http://yanfield.local/api/ai/agent/${runningRun.id}`, "PATCH", {
        novelId: novel.id,
        op: "reject",
        changeId: "whatever",
      }),
      routeCtx({ id: runningRun.id }),
    );
    assert.equal(patchRunning.status, 409);
    assert.equal((await jsonBody(patchRunning)).error, "任务仍在运行");

    // ai/agent/[id]/apply：applyChanges + undo
    const applyRun = makeRun(novel.id, chapter.id);
    const proposal = store.propose(applyRun, "character", character.id, { identity: "码头更夫" }, "改身份");
    store.saveRun(applyRun);
    const applyRes = await agentApplyRoute.POST(
      jsonRequest(`http://yanfield.local/api/ai/agent/${applyRun.id}/apply`, "POST", {
        novelId: novel.id,
        selections: [{ id: proposal.id }],
      }),
      routeCtx({ id: applyRun.id }),
    );
    assert.equal(applyRes.status, 200);
    assert.equal((await jsonBody(applyRes)).changes[0].state, "applied");
    assert.equal(repo.getCharacter(character.id).identity, "码头更夫");
    const undoRes = await agentApplyRoute.POST(
      jsonRequest(`http://yanfield.local/api/ai/agent/${applyRun.id}/apply`, "POST", {
        novelId: novel.id,
        op: "undo",
      }),
      routeCtx({ id: applyRun.id }),
    );
    assert.equal(undoRes.status, 200);
    assert.equal((await jsonBody(undoRes)).changes[0].state, "reverted");
    assert.equal(repo.getCharacter(character.id).identity, "更楼更夫");
    const applyWrongNovel = await agentApplyRoute.POST(
      jsonRequest(`http://yanfield.local/api/ai/agent/${applyRun.id}/apply`, "POST", {
        novelId: "wrong_novel",
        selections: [{ id: proposal.id }],
      }),
      routeCtx({ id: applyRun.id }),
    );
    assert.equal(applyWrongNovel.status, 404);
    const applyBadSelection = await agentApplyRoute.POST(
      jsonRequest(`http://yanfield.local/api/ai/agent/${applyRun.id}/apply`, "POST", {
        novelId: novel.id,
        selections: [],
      }),
      routeCtx({ id: applyRun.id }),
    );
    assert.equal(applyBadSelection.status, 400);
    assert.equal((await jsonBody(applyBadSelection)).error, "改动选择无效");

    // ai/context GET / POST
    const ctxGet = await contextRoute.GET(
      new Request(`http://yanfield.local/api/ai/context?novelId=${novel.id}&chapterId=${chapter.id}&selection=${encodeURIComponent("旧梆子")}`),
      routeCtx(),
    );
    assert.equal(ctxGet.status, 200);
    const ctxGetJson = await jsonBody(ctxGet);
    assert.equal(typeof ctxGetJson.text, "string");
    assert.ok(Array.isArray(ctxGetJson.sections));
    const ctxGetMissing = await contextRoute.GET(
      new Request("http://yanfield.local/api/ai/context"),
      routeCtx(),
    );
    assert.equal(ctxGetMissing.status, 400);
    assert.equal((await jsonBody(ctxGetMissing)).error, "缺少 novelId");

    const ctxPost = await contextRoute.POST(
      jsonRequest("http://yanfield.local/api/ai/context", "POST", {
        novelId: novel.id,
        chapterId: chapter.id,
        selection: "旧梆子",
        mode: "local_rewrite",
        context: { includeCharacters: true },
      }),
      routeCtx(),
    );
    assert.equal(ctxPost.status, 200);
    const ctxPostJson = await jsonBody(ctxPost);
    assert.equal(typeof ctxPostJson.text, "string");
    assert.equal(ctxPostJson.chapterIndex, 1);
    const ctxPostMissing = await contextRoute.POST(
      jsonRequest("http://yanfield.local/api/ai/context", "POST", { chapterId: chapter.id }),
      routeCtx(),
    );
    assert.equal(ctxPostMissing.status, 400);
    assert.equal((await jsonBody(ctxPostMissing)).error, "缺少 novelId");

    // ai/pricing GET
    const modelNovel = repo.createNovel({ title: "价格契约" });
    const pricingProvider = repo.createProvider({
      name: "DeepSeek 价目契约",
      kind: "deepseek",
      baseUrl: "https://api.deepseek.com",
      models: [{ id: "deepseek-flash", label: "DeepSeek Flash" }],
      enabled: true,
    });
    const pricingRun = makeRun(modelNovel.id, null);
    repo.saveSettings({
      models: {
        chat: { providerId: pricingProvider.id, model: "deepseek-flash" },
        prose: { providerId: pricingProvider.id, model: "deepseek-flash" },
      },
    });
    store.saveRun(pricingRun);
    const pricingRes = await pricingRoute.GET(
      new Request("http://yanfield.local/api/ai/pricing"),
      routeCtx(),
    );
    assert.equal(pricingRes.status, 200);
    const pricingJson = await jsonBody(pricingRes);
    assert.equal(pricingJson.providerId, pricingProvider.id);
    assert.equal(pricingJson.model, "deepseek-flash");
    assert.equal(pricingJson.rates.length, 2);
    assert.ok(pricingJson.rates.some((rate) => rate.inputPerMillion === 1 || rate.inputPerMillion === 2));

    repo.saveSettings({
      models: {
        chat: { providerId: "", model: "" },
        prose: { providerId: "", model: "" },
      },
    });
    const pricingMissing = await pricingRoute.GET(
      new Request("http://yanfield.local/api/ai/pricing"),
      routeCtx(),
    );
    assert.equal(pricingMissing.status, 400);
    assert.equal((await jsonBody(pricingMissing)).error, "请先选择默认模型");

    // 恢复默认 demo 档位供后续 F3 SSE 测试
    const demoProvider = repo.listProviders().find((provider) => provider.kind === "demo");
    repo.saveSettings({
      models: {
        chat: { providerId: demoProvider.id, model: "yanfield-demo" },
        prose: { providerId: demoProvider.id, model: "yanfield-demo" },
      },
    });

    console.log("[cr3d] F2 passed (agent routes/repair limit/apply/context/pricing)");
  }

  /* ================================================================
   * F3 ai/chat、ai/task、ai/codex、ai/archives/extract
   * ============================================================== */
  {
    const novel = repo.createNovel({ title: "CR-3d 流式作品" });
    const volume = repo.createVolume(novel.id, { title: "第一卷" });
    const chapter = repo.createChapter(novel.id, {
      title: "第一章 点灯",
      volumeId: volume.id,
      content: "<p>阿箬在巷口点起一盏旧灯，灯影摇红。</p>",
    });

    // ai/chat
    const chatRes = await aiChatRoute.POST(
      jsonRequest("http://yanfield.local/api/ai/chat", "POST", {
        novelId: novel.id,
        chapterId: chapter.id,
        message: "这段气氛如何？",
      }),
      routeCtx(),
    );
    assert.equal(chatRes.status, 200);
    assert.equal(chatRes.headers.get("content-type"), "text/event-stream; charset=utf-8");
    const chatEvents = parseSse(await chatRes.text());
    assert.equal(chatEvents.some((ev) => ev.type === "meta"), true);
    assert.equal(chatEvents.some((ev) => ev.type === "done"), true);
    assert.equal(chatEvents.some((ev) => ev.type === "delta"), true);

    const chatNoNovel = await aiChatRoute.POST(
      jsonRequest("http://yanfield.local/api/ai/chat", "POST", { message: "你好" }),
      routeCtx(),
    );
    assert.equal(chatNoNovel.status, 400);
    assert.equal((await jsonBody(chatNoNovel)).error, "缺少 novelId");
    const chatEmptyMessage = await aiChatRoute.POST(
      jsonRequest("http://yanfield.local/api/ai/chat", "POST", { novelId: novel.id, message: "   " }),
      routeCtx(),
    );
    assert.equal(chatEmptyMessage.status, 400);
    assert.equal((await jsonBody(chatEmptyMessage)).error, "消息不能为空");

    // ai/task
    const taskRes = await taskRoute.POST(
      jsonRequest("http://yanfield.local/api/ai/task", "POST", {
        novelId: novel.id,
        chapterId: chapter.id,
        feature: "continue",
        selection: "灯影摇红",
        message: "续写一段",
      }),
      routeCtx(),
    );
    assert.equal(taskRes.status, 200);
    assert.equal(taskRes.headers.get("content-type"), "text/event-stream; charset=utf-8");
    const taskEvents = parseSse(await taskRes.text());
    assert.equal(taskEvents.some((ev) => ev.type === "meta"), true);
    assert.equal(taskEvents.some((ev) => ev.type === "done"), true);

    const taskNoNovel = await taskRoute.POST(
      jsonRequest("http://yanfield.local/api/ai/task", "POST", { feature: "continue" }),
      routeCtx(),
    );
    assert.equal(taskNoNovel.status, 400);
    assert.equal((await jsonBody(taskNoNovel)).error, "缺少 novelId");
    const taskNoFeature = await taskRoute.POST(
      jsonRequest("http://yanfield.local/api/ai/task", "POST", { novelId: novel.id }),
      routeCtx(),
    );
    assert.equal(taskNoFeature.status, 400);
    assert.equal((await jsonBody(taskNoFeature)).error, "缺少 feature");

    // ai/codex
    const codexRes = await codexRoute.POST(
      jsonRequest("http://yanfield.local/api/ai/codex", "POST", {
        novelId: novel.id,
        message: "整理两张新角色卡",
        contextText: "更楼里住着陆知白。",
        history: [{ role: "user", content: "先看设定" }],
        draft: [{ kind: "character", name: "阿箬" }],
      }),
      routeCtx(),
    );
    assert.equal(codexRes.status, 200);
    assert.equal(codexRes.headers.get("content-type"), "text/event-stream; charset=utf-8");
    const codexEvents = parseSse(await codexRes.text());
    assert.equal(codexEvents.some((ev) => ev.type === "meta" && ev.feature === "custom"), true);
    assert.equal(codexEvents.some((ev) => ev.type === "done"), true);

    const codexBadNovel = await codexRoute.POST(
      jsonRequest("http://yanfield.local/api/ai/codex", "POST", { message: "x" }),
      routeCtx(),
    );
    assert.equal(codexBadNovel.status, 400);
    assert.equal((await jsonBody(codexBadNovel)).error, "缺少 novelId");
    const codexEmptyMessage = await codexRoute.POST(
      jsonRequest("http://yanfield.local/api/ai/codex", "POST", { novelId: novel.id, message: " " }),
      routeCtx(),
    );
    assert.equal(codexEmptyMessage.status, 400);
    assert.equal((await jsonBody(codexEmptyMessage)).error, "消息不能为空");
    const codexLongMessage = await codexRoute.POST(
      jsonRequest("http://yanfield.local/api/ai/codex", "POST", { novelId: novel.id, message: "长".repeat(8001) }),
      routeCtx(),
    );
    assert.equal(codexLongMessage.status, 400);
    assert.ok((await jsonBody(codexLongMessage)).error.includes("8000"));
    const codexBadContext = await codexRoute.POST(
      jsonRequest("http://yanfield.local/api/ai/codex", "POST", { novelId: novel.id, message: "x", contextText: 42 }),
      routeCtx(),
    );
    assert.equal(codexBadContext.status, 400);
    assert.equal((await jsonBody(codexBadContext)).error, "contextText 必须是字符串");
    const codexBadHistory = await codexRoute.POST(
      jsonRequest("http://yanfield.local/api/ai/codex", "POST", { novelId: novel.id, message: "x", history: "bad" }),
      routeCtx(),
    );
    assert.equal(codexBadHistory.status, 400);
    assert.equal((await jsonBody(codexBadHistory)).error, "history 必须是数组");
    const codexTooManyHistory = await codexRoute.POST(
      jsonRequest("http://yanfield.local/api/ai/codex", "POST", {
        novelId: novel.id,
        message: "x",
        history: Array.from({ length: 13 }, () => ({ role: "user", content: "y" })),
      }),
      routeCtx(),
    );
    assert.equal(codexTooManyHistory.status, 400);
    assert.ok((await jsonBody(codexTooManyHistory)).error.includes("12"));
    const codexBadDraft = await codexRoute.POST(
      jsonRequest("http://yanfield.local/api/ai/codex", "POST", { novelId: novel.id, message: "x", draft: {} }),
      routeCtx(),
    );
    assert.equal(codexBadDraft.status, 400);
    assert.equal((await jsonBody(codexBadDraft)).error, "draft 必须是数组");

    // ai/archives/extract
    const extractRes = await archiveExtractRoute.POST(
      jsonRequest("http://yanfield.local/api/ai/archives/extract", "POST", {
        novelId: novel.id,
        chapterId: chapter.id,
      }),
      routeCtx(),
    );
    assert.equal(extractRes.status, 200);
    assert.equal(extractRes.headers.get("content-type"), "text/event-stream; charset=utf-8");
    const extractEvents = parseSse(await extractRes.text());
    assert.equal(extractEvents.some((ev) => ev.type === "meta" && ev.feature === "archive-extract"), true);
    assert.equal(extractEvents.some((ev) => ev.type === "done"), true);
    const archive = repo.getArchiveByChapter(chapter.id);
    assert.ok(archive, "档案抽取必须落库");

    const extractNoNovel = await archiveExtractRoute.POST(
      jsonRequest("http://yanfield.local/api/ai/archives/extract", "POST", { chapterId: chapter.id }),
      routeCtx(),
    );
    assert.equal(extractNoNovel.status, 400);
    assert.equal((await jsonBody(extractNoNovel)).error, "缺少 novelId");
    const extractNoChapter = await archiveExtractRoute.POST(
      jsonRequest("http://yanfield.local/api/ai/archives/extract", "POST", { novelId: novel.id }),
      routeCtx(),
    );
    assert.equal(extractNoChapter.status, 400);
    assert.equal((await jsonBody(extractNoChapter)).error, "缺少 chapterId");

    console.log("[cr3d] F3 passed (chat/task/codex/archive-extract streams & validations)");
  }

  /* ================================================================
   * F4 chat/sessions/**
   * ============================================================== */
  {
    const novel = repo.createNovel({ title: "CR-3d 会话作品" });
    const volume = repo.createVolume(novel.id, { title: "第一卷" });
    const chapter = repo.createChapter(novel.id, {
      title: "第一章",
      volumeId: volume.id,
      content: "<p>会话测试正文。</p>",
    });
    const otherNovel = repo.createNovel({ title: "另一本书" });

    // GET 列表
    const listMissing = await chatSessionsRoute.GET(
      new Request("http://yanfield.local/api/chat/sessions"),
      routeCtx(),
    );
    assert.equal(listMissing.status, 400);
    assert.ok((await jsonBody(listMissing)).error.includes("novelId"));
    const listUnknownNovel = await chatSessionsRoute.GET(
      new Request("http://yanfield.local/api/chat/sessions?novelId=novel_missing"),
      routeCtx(),
    );
    assert.equal(listUnknownNovel.status, 200);
    assert.deepEqual((await jsonBody(listUnknownNovel)).items, []);

    // POST 创建会话
    const createRes = await chatSessionsRoute.POST(
      jsonRequest("http://yanfield.local/api/chat/sessions", "POST", {
        novelId: novel.id,
        title: "  新会话标题  ",
        chapterId: chapter.id,
        agentId: "supervisor",
        mode: "chat",
      }),
      routeCtx(),
    );
    assert.equal(createRes.status, 201);
    const createdSession = await jsonBody(createRes);
    assert.equal(createdSession.title, "新会话标题");
    assert.equal(createdSession.chapterId, chapter.id);
    assert.equal(createdSession.novelId, novel.id);

    const createNoNovel = await chatSessionsRoute.POST(
      jsonRequest("http://yanfield.local/api/chat/sessions", "POST", { title: "无主会话" }),
      routeCtx(),
    );
    assert.equal(createNoNovel.status, 400);
    const createMissingNovel = await chatSessionsRoute.POST(
      jsonRequest("http://yanfield.local/api/chat/sessions", "POST", { novelId: "novel_missing" }),
      routeCtx(),
    );
    assert.equal(createMissingNovel.status, 404);
    assert.equal((await jsonBody(createMissingNovel)).error, "作品不存在");
    const createBadChapter = await chatSessionsRoute.POST(
      jsonRequest("http://yanfield.local/api/chat/sessions", "POST", {
        novelId: novel.id,
        chapterId: "chapter_missing",
      }),
      routeCtx(),
    );
    assert.equal(createBadChapter.status, 400);
    assert.equal((await jsonBody(createBadChapter)).error, "章节不存在或不属于该作品");
    const createBadAgent = await chatSessionsRoute.POST(
      jsonRequest("http://yanfield.local/api/chat/sessions", "POST", {
        novelId: novel.id,
        agentId: "not_an_agent",
      }),
      routeCtx(),
    );
    assert.equal(createBadAgent.status, 400);

    // GET [id]
    const getSession = await chatSessionRoute.GET(
      new Request(`http://yanfield.local/api/chat/sessions/${createdSession.id}?novelId=${novel.id}`),
      routeCtx({ id: createdSession.id }),
    );
    assert.equal(getSession.status, 200);
    assert.equal((await jsonBody(getSession)).id, createdSession.id);
    const getSessionWrongNovel = await chatSessionRoute.GET(
      new Request(`http://yanfield.local/api/chat/sessions/${createdSession.id}?novelId=${otherNovel.id}`),
      routeCtx({ id: createdSession.id }),
    );
    assert.equal(getSessionWrongNovel.status, 404);
    const getSessionMissing = await chatSessionRoute.GET(
      new Request(`http://yanfield.local/api/chat/sessions/chat_missing?novelId=${novel.id}`),
      routeCtx({ id: "chat_missing" }),
    );
    assert.equal(getSessionMissing.status, 404);

    // PATCH [id]
    const patchRes = await chatSessionRoute.PATCH(
      jsonRequest(`http://yanfield.local/api/chat/sessions/${createdSession.id}`, "PATCH", {
        novelId: novel.id,
        title: "  改名会话  ",
        mode: "collaborate",
      }),
      routeCtx({ id: createdSession.id }),
    );
    assert.equal(patchRes.status, 200);
    const patched = await jsonBody(patchRes);
    assert.equal(patched.title, "改名会话");
    assert.equal(patched.mode, "collaborate");
    const patchEmptyTitle = await chatSessionRoute.PATCH(
      jsonRequest(`http://yanfield.local/api/chat/sessions/${createdSession.id}`, "PATCH", {
        novelId: novel.id,
        title: "   ",
      }),
      routeCtx({ id: createdSession.id }),
    );
    assert.equal(patchEmptyTitle.status, 400);
    assert.equal((await jsonBody(patchEmptyTitle)).error, "会话标题不能为空");
    const patchNoFields = await chatSessionRoute.PATCH(
      jsonRequest(`http://yanfield.local/api/chat/sessions/${createdSession.id}`, "PATCH", {
        novelId: novel.id,
      }),
      routeCtx({ id: createdSession.id }),
    );
    assert.equal(patchNoFields.status, 400);
    assert.equal((await jsonBody(patchNoFields)).error, "没有可更新的字段");
    const patchBadChapter = await chatSessionRoute.PATCH(
      jsonRequest(`http://yanfield.local/api/chat/sessions/${createdSession.id}`, "PATCH", {
        novelId: novel.id,
        chapterId: "chapter_missing",
      }),
      routeCtx({ id: createdSession.id }),
    );
    assert.equal(patchBadChapter.status, 400);
    assert.equal((await jsonBody(patchBadChapter)).error, "章节不存在或不属于该作品");
    const patchWrongNovel = await chatSessionRoute.PATCH(
      jsonRequest(`http://yanfield.local/api/chat/sessions/${createdSession.id}`, "PATCH", {
        novelId: otherNovel.id,
        title: "越权",
      }),
      routeCtx({ id: createdSession.id }),
    );
    assert.equal(patchWrongNovel.status, 404);

    // 消息 POST / GET
    const msgUserRes = await chatMessagesRoute.POST(
      jsonRequest(`http://yanfield.local/api/chat/sessions/${createdSession.id}/messages`, "POST", {
        novelId: novel.id,
        role: "user",
        content: "作者提问",
      }),
      routeCtx({ id: createdSession.id }),
    );
    assert.equal(msgUserRes.status, 201);
    const msgUser = await jsonBody(msgUserRes);
    assert.equal(msgUser.role, "user");
    assert.equal(msgUser.content, "作者提问");
    const msgAssistantRes = await chatMessagesRoute.POST(
      jsonRequest(`http://yanfield.local/api/chat/sessions/${createdSession.id}/messages`, "POST", {
        novelId: novel.id,
        role: "assistant",
        content: "助手回答",
        status: "complete",
        actions: [],
        usage: null,
      }),
      routeCtx({ id: createdSession.id }),
    );
    assert.equal(msgAssistantRes.status, 201);
    const msgAssistant = await jsonBody(msgAssistantRes);
    assert.equal(msgAssistant.role, "assistant");
    assert.equal(msgAssistant.status, "complete");

    const msgBadRole = await chatMessagesRoute.POST(
      jsonRequest(`http://yanfield.local/api/chat/sessions/${createdSession.id}/messages`, "POST", {
        novelId: novel.id,
        role: "system",
        content: "x",
      }),
      routeCtx({ id: createdSession.id }),
    );
    assert.equal(msgBadRole.status, 400);
    assert.equal((await jsonBody(msgBadRole)).error, "消息角色取值不合法");
    const msgNoRole = await chatMessagesRoute.POST(
      jsonRequest(`http://yanfield.local/api/chat/sessions/${createdSession.id}/messages`, "POST", {
        novelId: novel.id,
        content: "x",
      }),
      routeCtx({ id: createdSession.id }),
    );
    assert.equal(msgNoRole.status, 400);
    assert.equal((await jsonBody(msgNoRole)).error, "role 必须是 user 或 assistant");
    const msgBadActions = await chatMessagesRoute.POST(
      jsonRequest(`http://yanfield.local/api/chat/sessions/${createdSession.id}/messages`, "POST", {
        novelId: novel.id,
        role: "user",
        content: "x",
        actions: "not-array",
      }),
      routeCtx({ id: createdSession.id }),
    );
    assert.equal(msgBadActions.status, 400);
    assert.equal((await jsonBody(msgBadActions)).error, "actions 必须是数组");
    const msgBadUsage = await chatMessagesRoute.POST(
      jsonRequest(`http://yanfield.local/api/chat/sessions/${createdSession.id}/messages`, "POST", {
        novelId: novel.id,
        role: "user",
        content: "x",
        usage: "not-object",
      }),
      routeCtx({ id: createdSession.id }),
    );
    assert.equal(msgBadUsage.status, 400);
    assert.equal((await jsonBody(msgBadUsage)).error, "usage 必须是对象或 null");
    const msgWrongNovel = await chatMessagesRoute.POST(
      jsonRequest(`http://yanfield.local/api/chat/sessions/${createdSession.id}/messages`, "POST", {
        novelId: otherNovel.id,
        role: "user",
        content: "越权",
      }),
      routeCtx({ id: createdSession.id }),
    );
    assert.equal(msgWrongNovel.status, 404);

    // 消息 GET 分页
    const msgListRes = await chatMessagesRoute.GET(
      new Request(`http://yanfield.local/api/chat/sessions/${createdSession.id}/messages?novelId=${novel.id}`),
      routeCtx({ id: createdSession.id }),
    );
    assert.equal(msgListRes.status, 200);
    const msgList = await jsonBody(msgListRes);
    assert.equal(msgList.items.length, 2);
    assert.deepEqual(msgList.items.map((item) => item.role), ["user", "assistant"]);
    const msgPageOne = await chatMessagesRoute.GET(
      new Request(`http://yanfield.local/api/chat/sessions/${createdSession.id}/messages?novelId=${novel.id}&limit=1`),
      routeCtx({ id: createdSession.id }),
    );
    assert.equal(msgPageOne.status, 200);
    const pageOne = await jsonBody(msgPageOne);
    assert.equal(pageOne.items.length, 1);
    assert.equal(pageOne.items[0].id, msgAssistant.id);
    assert.equal(pageOne.hasMore, true);
    const msgBadLimit = await chatMessagesRoute.GET(
      new Request(`http://yanfield.local/api/chat/sessions/${createdSession.id}/messages?novelId=${novel.id}&limit=0`),
      routeCtx({ id: createdSession.id }),
    );
    assert.equal(msgBadLimit.status, 400);
    assert.ok((await jsonBody(msgBadLimit)).error.includes("limit"));
    const msgBadCursor = await chatMessagesRoute.GET(
      new Request(`http://yanfield.local/api/chat/sessions/${createdSession.id}/messages?novelId=${novel.id}&before=msg_missing`),
      routeCtx({ id: createdSession.id }),
    );
    assert.equal(msgBadCursor.status, 400);
    assert.equal((await jsonBody(msgBadCursor)).error, "消息分页游标无效");
    const msgWrongNovelGet = await chatMessagesRoute.GET(
      new Request(`http://yanfield.local/api/chat/sessions/${createdSession.id}/messages?novelId=${otherNovel.id}`),
      routeCtx({ id: createdSession.id }),
    );
    assert.equal(msgWrongNovelGet.status, 404);

    // DELETE 消息
    const delMsgRes = await chatMessageRoute.DELETE(
      new Request(`http://yanfield.local/api/chat/sessions/${createdSession.id}/messages/${msgAssistant.id}?novelId=${novel.id}`, {
        method: "DELETE",
      }),
      routeCtx({ id: createdSession.id, messageId: msgAssistant.id }),
    );
    assert.equal(delMsgRes.status, 200);
    assert.deepEqual(await jsonBody(delMsgRes), { ok: true });
    const delMsgAgain = await chatMessageRoute.DELETE(
      new Request(`http://yanfield.local/api/chat/sessions/${createdSession.id}/messages/${msgAssistant.id}?novelId=${novel.id}`, {
        method: "DELETE",
      }),
      routeCtx({ id: createdSession.id, messageId: msgAssistant.id }),
    );
    assert.equal(delMsgAgain.status, 404);
    assert.equal((await jsonBody(delMsgAgain)).error, "消息不存在");

    // DELETE 会话
    const deleteWrongNovel = await chatSessionRoute.DELETE(
      new Request(`http://yanfield.local/api/chat/sessions/${createdSession.id}?novelId=${otherNovel.id}`, {
        method: "DELETE",
      }),
      routeCtx({ id: createdSession.id }),
    );
    assert.equal(deleteWrongNovel.status, 404);
    const deleteRes = await chatSessionRoute.DELETE(
      new Request(`http://yanfield.local/api/chat/sessions/${createdSession.id}?novelId=${novel.id}`, {
        method: "DELETE",
      }),
      routeCtx({ id: createdSession.id }),
    );
    assert.equal(deleteRes.status, 200);
    assert.deepEqual(await jsonBody(deleteRes), { ok: true });
    const getAfterDelete = await chatSessionRoute.GET(
      new Request(`http://yanfield.local/api/chat/sessions/${createdSession.id}?novelId=${novel.id}`),
      routeCtx({ id: createdSession.id }),
    );
    assert.equal(getAfterDelete.status, 404);

    console.log("[cr3d] F4 passed (sessions/messages CRUD, pagination & guards)");
    console.log("[cr3d] ALL GROUPS PASSED");
  }
} finally {
  try {
    db.closeDatabase();
  } catch {
    /* ignore */
  }
  fs.rmSync(dir, { recursive: true, force: true });
}
