/**
 * 洁净室 Phase CR-3b 契约测试（test-first）：锁定 AI 核心引擎 6 文件全部公开行为。
 *
 * B1 provider.ts（脱敏 / 传输与窗口守卫 / 统一流 / demo / harness / testProvider / listProviderModels）
 * B2 context.ts 与 history.ts（可见性 / 上下文装配 / 裁剪 / 历史双上限）
 * B3 codex.ts 与 archive-extract.ts（解析 / 准备 / 排序 / 勾选 / 目录 / 提示词 / 手改合并）
 * B4 engine.ts（resolveTarget / mergeContextConfig / runChatStream / runTaskStream / runCodexStream / runArchiveExtract）
 *
 * 纯 node:assert + 隔离临时目录，零外网（外部请求全部由本地桩 fetch 或注入的宿主桥接接管）。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const abs = (rel) => path.join(root, rel);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-cr3b-"));

process.env.YANFIELD_DB_PATH = path.join(dir, "yanfield.db");
process.env.YANFIELD_IN_DSH = "0";
process.env.YANFIELD_ALLOW_LOCAL_AI_FOR_TEST = "1";
delete process.env.YANFIELD_SECRET_KEY;
delete process.env.YANFIELD_DATA_DIR;
delete process.env.DEEPSEEK_API_KEY;
delete process.env.YANFIELD_ACCESS_TOKEN;

/* ------------------------------ 打包 ------------------------------ */

const bundlePath = path.join(dir, "cr3b.mjs");
const entryPath = path.join(dir, "entry.ts");
const modules = [
  ["provider", "src/yanfield/lib/ai/provider.ts"],
  ["providerError", "src/yanfield/lib/ai/provider-error.ts"],
  ["context", "src/yanfield/lib/ai/context.ts"],
  ["engine", "src/yanfield/lib/ai/engine.ts"],
  ["codex", "src/yanfield/lib/ai/codex.ts"],
  ["archiveExtract", "src/yanfield/lib/ai/archive-extract.ts"],
  ["history", "src/yanfield/lib/ai/history.ts"],
  ["repo", "src/yanfield/lib/repo.ts"],
  ["db", "src/yanfield/lib/db/index.ts"],
  ["seed", "src/yanfield/lib/seed.ts"],
  ["cn", "src/yanfield/lib/ui/cn.ts"],
  ["types", "src/yanfield/lib/types.ts"],
  ["harnessBridge", "src/yanfield/lib/ai/harness-bridge.ts"],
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
  plugins: [{
    name: "root-package-json",
    setup(build) {
      build.onResolve({ filter: /^@\/package\.json$/ }, () => ({ path: abs("package.json") }));
    },
  }],
  banner: { js: "import { createRequire as __yfCreateRequire } from \"node:module\"; const require = __yfCreateRequire(import.meta.url);" },
  logLevel: "silent",
});

const mod = await import(pathToFileURL(bundlePath).href);
const {
  provider, providerError, context, engine, codex, archiveExtract, history,
  repo, db, seed, cn, types, harnessBridge,
} = mod;

/* ------------------------------ 工具 ------------------------------ */

const mkProvider = (over = {}) => ({
  id: "prov_b1",
  name: "测试通道",
  kind: "deepseek",
  baseUrl: "https://127.0.0.1:1/v1",
  apiKey: "sk-test-1234567890abcdef",
  models: [],
  enabled: true,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  ...over,
});

const demoBridgeBase = {
  providerRoute: () => "deepseek",
  defaultModel: () => "deepseek-flash",
  listProviders: () => [],
  discoverModels: async () => [],
  stream: async function* stream() {},
};

async function collect(gen) {
  const events = [];
  for await (const event of gen) events.push(event);
  return events;
}

const realFetch = globalThis.fetch;

try {
  /* ================================================================
   * B1 provider.ts
   * ============================================================== */
  {
    try {
    assert.equal(provider.ProviderError, providerError.ProviderError, "provider 必须再导出同一个 ProviderError 类");

    // ---- 脱敏 ----
    assert.equal(
      provider.redactProviderEndpoint("https://user:pass@api.example.com/v1?key=abcdef&x=1"),
      "https://[redacted]@api.example.com/v1?key=[redacted]&x=1",
    );
    assert.equal(
      provider.redactProviderEndpoint("https://api.example.com/v1/sk-1234567890abcd?token=topsecret"),
      "https://api.example.com/v1/[redacted]?token=[redacted]",
    );
    const secretProvider = mkProvider({ apiKey: "my-secret-key-99", baseUrl: "https://secret.example/v1" });
    const redactedText = provider.redactProviderErrorText(
      "Bearer sk-abcdefghijklmnop key=my-secret-key-99 endpoint=https://secret.example/v1",
      secretProvider,
    );
    assert.ok(!redactedText.includes("sk-abcdefghijklmnop"));
    assert.ok(!redactedText.includes("my-secret-key-99"));
    assert.ok(!redactedText.includes("https://secret.example/v1"));
    assert.ok(redactedText.includes("Bearer [redacted]"));

    // ---- 传输守卫 ----
    const insecure = mkProvider({ baseUrl: "http://api.example.com/v1", apiKey: "sk-live-key" });
    assert.throws(
      () => provider.assertProviderTransport(insecure),
      (error) =>
        error instanceof provider.ProviderError &&
        error.status === 400 &&
        error.code === "PROVIDER_INSECURE_HTTP" &&
        error.childCode === "PROVIDER_HTTP_KEY_BLOCKED" &&
        /HTTPS/.test(error.message),
      "远程明文 HTTP 携带 API Key 必须按 ProviderError(400) 拒绝",
    );
    for (const okProvider of [
      mkProvider({ baseUrl: "http://api.example.com/v1", apiKey: "" }),
      mkProvider({ baseUrl: "http://127.0.0.1:11434/v1", apiKey: "sk-local-key" }),
      mkProvider({ baseUrl: "https://api.example.com/v1", apiKey: "sk-live-key" }),
      mkProvider({ kind: "demo", baseUrl: "", apiKey: "" }),
    ]) {
      assert.doesNotThrow(() => provider.assertProviderTransport(okProvider));
    }

    // ---- 上下文窗口 ----
    const smallWindow = mkProvider({
      baseUrl: "https://127.0.0.1:1/v1",
      models: [{ id: "m1", label: "小窗口模型", contextWindow: 100, maxOutputTokens: 20 }],
    });
    assert.doesNotThrow(() =>
      provider.assertCompletionWithinWindow({
        provider: smallWindow, model: "m1", messages: [{ role: "user", content: "字".repeat(5000) }],
        maxTokens: 1000, purpose: "connection-test",
      }),
      "测试连接不校验上下文窗口",
    );
    assert.doesNotThrow(() =>
      provider.assertCompletionWithinWindow({
        provider: smallWindow, model: "m1", messages: [{ role: "user", content: "短句" }], maxTokens: 10,
      }),
    );
    assert.throws(
      () => provider.assertCompletionWithinWindow({
        provider: smallWindow, model: "m1", messages: [{ role: "user", content: "字".repeat(500) }], maxTokens: 30,
      }),
      (error) =>
        error instanceof provider.ProviderError &&
        error.status === 413 &&
        /小窗口模型/.test(error.message) &&
        /100 token/.test(error.message) &&
        /超过/.test(error.message),
    );
    assert.doesNotThrow(() =>
      provider.assertCompletionWithinWindow({
        provider: mkProvider({ models: [{ id: "big", label: "大窗口", contextWindow: 100000 }] }),
        model: "big", messages: [{ role: "user", content: "字".repeat(500) }], tools: [{ name: "t", description: "d", parameters: {} }],
      }),
    );

    // ---- reportedUsageCost ----
    assert.deepEqual(provider.reportedUsageCost({ cost: 0.12, cost_currency: "USD" }), { amount: 0.12, currency: "USD" });
    assert.deepEqual(provider.reportedUsageCost({ cost: 2, currency: "CNY" }), { amount: 2, currency: "CNY" });
    assert.equal(provider.reportedUsageCost({ cost: 0, cost_currency: "CNY" }).amount, 0);
    for (const bad of [
      {},
      { cost: -1, currency: "USD" },
      { cost: "1", currency: "USD" },
      { cost: 1 },
      { cost: 1, cost_currency: "EUR", currency: "USD" },
      { cost: NaN, currency: "USD" },
      { cost: Infinity, currency: "USD" },
    ]) {
      assert.equal(provider.reportedUsageCost(bad), undefined, `非法费用字段应忽略：${JSON.stringify(bad)}`);
    }

    // ---- 错误谓词 ----
    assert.equal(provider.isInvalidToolInputError(new provider.ProviderError("tool input is invalid JSON")), true);
    assert.equal(provider.isInvalidToolInputError(new provider.ProviderError("Tool Input Is Invalid JSON: x")), true);
    assert.equal(provider.isInvalidToolInputError(new Error("tool input is invalid JSON")), false);
    assert.equal(provider.isInvalidToolInputError(new provider.ProviderError("other")), false);

    // ---- base URL / endpoint ----
    assert.equal(provider.resolveBaseUrl(mkProvider({ baseUrl: " https://api.example.com/v1/// " })), "https://api.example.com/v1");
    assert.equal(provider.resolveBaseUrl(mkProvider({ kind: "deepseek", baseUrl: "" })), "https://api.deepseek.com");
    assert.equal(provider.resolveBaseUrl(mkProvider({ kind: "demo", baseUrl: "" })), "");
    assert.equal(provider.openAiEndpointUrl(mkProvider({ baseUrl: "https://api.example.com" }), "embeddings"), "https://api.example.com/v1/embeddings");
    assert.equal(provider.openAiEndpointUrl(mkProvider({ baseUrl: "https://api.example.com/v1" }), "/embeddings"), "https://api.example.com/v1/embeddings");
    assert.equal(provider.openAiEndpointUrl(mkProvider({ baseUrl: "https://api.example.com/v1/embeddings" }), "embeddings"), "https://api.example.com/v1/embeddings");
    assert.equal(provider.openAiEndpointUrl(mkProvider({ baseUrl: "https://api.example.com/v1beta" }), "chat/completions"), "https://api.example.com/v1beta/chat/completions");

    // ---- 统一流：SSE 正常解析（reasoning / delta / usage / done）----
    const sseProvider = mkProvider({ baseUrl: "https://127.0.0.1:1/v1", apiKey: "sk-live-key-12345" });
    const fetchCalls = [];
    globalThis.fetch = async (url, init) => {
      fetchCalls.push({ url: String(url), init });
      return new Response(
        'data: {"choices":[{"delta":{"reasoning_content":"先想","content":"你"},"index":0}]}\n\n' +
          'data: {"choices":[{"delta":{"content":"好"},"finish_reason":"stop"}]}\n\n' +
          'data: {"usage":{"prompt_tokens":100,"completion_tokens":5,"prompt_cache_hit_tokens":40,"cost":0.01,"cost_currency":"USD"}}\n\n' +
          "data: [DONE]\n\n",
        { status: 200, headers: { "content-type": "text/event-stream" } },
      );
    };
    const sseChunks = [];
    for await (const chunk of provider.streamCompletion({
      provider: sseProvider, model: "m1", messages: [{ role: "user", content: "hi" }],
    })) {
      sseChunks.push(chunk);
    }
    assert.deepEqual(sseChunks.filter((chunk) => chunk.type === "reasoning").map((chunk) => chunk.text), ["先想"]);
    assert.deepEqual(sseChunks.filter((chunk) => chunk.type === "delta").map((chunk) => chunk.text), ["你", "好"]);
    assert.deepEqual(sseChunks.find((chunk) => chunk.type === "usage"), {
      type: "usage",
      promptTokens: 100,
      completionTokens: 5,
      cachedInputTokens: 40,
      cost: { amount: 0.01, currency: "USD" },
    });
    assert.deepEqual(sseChunks.at(-1), { type: "done" });
    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0].url, "https://127.0.0.1:1/v1/chat/completions");
    assert.equal(fetchCalls[0].init.method, "POST");
    assert.equal(fetchCalls[0].init.redirect, "error");
    assert.equal(fetchCalls[0].init.headers.Authorization, "Bearer sk-live-key-12345");
    const sentBody = JSON.parse(fetchCalls[0].init.body);
    assert.equal(sentBody.model, "m1");
    assert.equal(sentBody.stream, true);
    assert.deepEqual(sentBody.stream_options, { include_usage: true });
    assert.equal(sentBody.temperature, 0.8);
    assert.equal("max_tokens" in sentBody, false);

    // ---- 输出截断：finish_reason=length → 可被 isOutputLimitError 识别 ----
    globalThis.fetch = async () =>
      new Response('data: {"choices":[{"delta":{"content":"半截"},"finish_reason":"length"}]}\n\ndata: [DONE]\n\n', {
        status: 200, headers: { "content-type": "text/event-stream" },
      });
    let limitError;
    const partialChunks = [];
    try {
      for await (const chunk of provider.streamCompletion({
        provider: sseProvider, model: "m1", messages: [{ role: "user", content: "hi" }],
      })) {
        partialChunks.push(chunk);
      }
    } catch (error) {
      limitError = error;
    }
    assert.ok(limitError instanceof provider.ProviderError);
    assert.equal(provider.isOutputLimitError(limitError), true);
    assert.equal(provider.isOutputLimitError(new provider.ProviderError("other")), false);
    assert.ok(partialChunks.some((chunk) => chunk.type === "delta" && chunk.text === "半截"), "截断前已收到的内容应保留");

    // ---- 工具调用分片组装 ----
    globalThis.fetch = async () =>
      new Response(
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"read_","arguments":"{\\"a\\":"}},{"index":1,"id":"call_2","function":{"name":"ping","arguments":"{}"}}]}}]}\n\n' +
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"file","arguments":"1}"}}]}}]}\n\n' +
          'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n' +
          "data: [DONE]\n\n",
        { status: 200, headers: { "content-type": "text/event-stream" } },
      );
    const toolChunks = [];
    for await (const chunk of provider.streamCompletion({
      provider: sseProvider, model: "m1", messages: [{ role: "user", content: "hi" }],
      tools: [{ name: "read_file", description: "读文件", parameters: {} }],
    })) {
      toolChunks.push(chunk);
    }
    assert.deepEqual(toolChunks.find((chunk) => chunk.type === "tool-calls").calls, [
      { id: "call_1", name: "read_file", input: '{"a":1}' },
      { id: "call_2", name: "ping", input: "{}" },
    ]);
    assert.deepEqual(toolChunks.at(-1), { type: "done" });

    // ---- 非流式回退（服务端不支持 stream） ----
    let fallbackCalls = 0;
    const fallbackBodies = [];
    globalThis.fetch = async (_url, init) => {
      fallbackCalls += 1;
      const body = JSON.parse(init.body);
      fallbackBodies.push(body);
      if (body.stream) {
        return new Response(JSON.stringify({ error: { message: "stream not supported" } }), {
          status: 400, headers: { "content-type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: "回退成功", reasoning_content: "想" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 10, completion_tokens: 2 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };
    const fallbackChunks = [];
    for await (const chunk of provider.streamCompletion({
      provider: sseProvider, model: "m1", messages: [{ role: "user", content: "hi" }],
    })) {
      fallbackChunks.push(chunk);
    }
    assert.equal(fallbackCalls, 2);
    assert.equal(fallbackBodies[1].stream, false);
    assert.equal("stream_options" in fallbackBodies[1], false);
    assert.deepEqual(fallbackChunks.filter((chunk) => chunk.type === "reasoning").map((chunk) => chunk.text), ["想"]);
    assert.deepEqual(fallbackChunks.filter((chunk) => chunk.type === "delta").map((chunk) => chunk.text), ["回退成功"]);
    assert.deepEqual(fallbackChunks.find((chunk) => chunk.type === "usage"), {
      type: "usage", promptTokens: 10, completionTokens: 2,
    });

    // ---- 协议错误码 ----
    const protocolCases = [
      [{ body: JSON.stringify({ error: { message: "bad key" } }), headers: { "content-type": "application/json" } }, "AI_HTTP_200_JSON_ERROR"],
      [{ body: "not an sse field\n\n", headers: { "content-type": "text/event-stream" } }, "AI_STREAM_MALFORMED"],
      [{ body: 'data: {"choices":[{"delta":{"content":"a"}}]}\n\n', headers: { "content-type": "text/event-stream" } }, "AI_STREAM_TRUNCATED"],
      [{ body: "data: [DONE]\n\n", headers: { "content-type": "text/event-stream" } }, "AI_STREAM_EMPTY_RESPONSE"],
    ];
    for (const [fixture, expectedCode] of protocolCases) {
      globalThis.fetch = async () => new Response(fixture.body, { status: 200, headers: fixture.headers });
      let failure;
      try {
        for await (const _chunk of provider.streamCompletion({
          provider: sseProvider, model: "m1", messages: [{ role: "user", content: "hi" }],
        })) {
          /* consume */
        }
      } catch (error) {
        failure = error;
      }
      assert.ok(failure instanceof provider.ProviderError, `${expectedCode} 应为 ProviderError`);
      assert.equal(failure.childCode ?? failure.code, expectedCode);
      assert.equal(failure.status, 502);
    }
    // allowEmpty 允许只有 [DONE] 的空回复
    globalThis.fetch = async () =>
      new Response("data: [DONE]\n\n", { status: 200, headers: { "content-type": "text/event-stream" } });
    const emptyAllowed = [];
    for await (const chunk of provider.streamCompletion({
      provider: sseProvider, model: "m1", messages: [{ role: "user", content: "hi" }], allowEmpty: true,
    })) {
      emptyAllowed.push(chunk);
    }
    assert.deepEqual(emptyAllowed, [{ type: "done" }]);

    // ---- 传输守卫在 fetch 之前生效 ----
    let fetchShouldNotRun = 0;
    globalThis.fetch = async () => {
      fetchShouldNotRun += 1;
      return new Response("");
    };
    await assert.rejects(
      async () => {
        for await (const _chunk of provider.streamCompletion({
          provider: insecure, model: "m1", messages: [{ role: "user", content: "hi" }],
        })) {
          /* consume */
        }
      },
      (error) => error instanceof provider.ProviderError && error.status === 400,
    );
    assert.equal(fetchShouldNotRun, 0, "传输守卫拒绝时不得发出 fetch");

    // ---- demo 流与取消 ----
    const demoProvider = mkProvider({ kind: "demo", baseUrl: "", apiKey: "", models: [] });
    const demoChunks = [];
    for await (const chunk of provider.streamCompletion({
      provider: demoProvider, model: "yanfield-demo", messages: [{ role: "user", content: "帮我看看这一章怎么开头" }],
    })) {
      demoChunks.push(chunk);
    }
    const demoText = demoChunks.filter((chunk) => chunk.type === "delta").map((chunk) => chunk.text).join("");
    assert.ok(demoText.length > 20, "demo 流应输出可读文本");
    assert.ok(demoChunks.some((chunk) => chunk.type === "usage" && chunk.promptTokens > 0 && chunk.completionTokens > 0));
    assert.deepEqual(demoChunks.at(-1), { type: "done" });

    const proseChunks = [];
    for await (const chunk of provider.streamCompletion({
      provider: demoProvider, model: "yanfield-demo", messages: [{ role: "user", content: "续写要求：请接着写一段。" }],
    })) {
      proseChunks.push(chunk);
    }
    const proseText = proseChunks.filter((chunk) => chunk.type === "delta").map((chunk) => chunk.text).join("");
    assert.ok(proseText.length > 20);
    assert.equal(proseText.includes("**"), false, "续写类提示应走正文演示分支");
    assert.ok(proseText.split("\n\n").length >= 3, "演示正文应至少给出三段");

    const controller = new AbortController();
    const iterator = provider.streamCompletion({
      provider: demoProvider, model: "yanfield-demo",
      messages: [{ role: "user", content: "帮我看看这一章怎么改" }], signal: controller.signal,
    });
    let cancelledDeltas = 0;
    let first = await iterator.next();
    assert.equal(first.done, false);
    if (first.value.type === "delta") cancelledDeltas += 1;
    controller.abort();
    let cancelLast;
    for (;;) {
      const next = await iterator.next();
      if (next.done) break;
      if (next.value.type === "delta") cancelledDeltas += 1;
      cancelLast = next.value;
    }
    assert.ok(cancelledDeltas < demoChunks.filter((chunk) => chunk.type === "delta").length, "取消后应停止继续输出");
    assert.deepEqual(cancelLast, { type: "done" });

    // ---- harness 流 ----
    const harnessInputs = [];
    harnessBridge.setHarnessBridge({
      ...demoBridgeBase,
      stream: async function* stream(input) {
        harnessInputs.push(input);
        yield { type: "text-delta", text: "命" };
        yield { type: "reasoning-delta", text: "思" };
        yield { type: "tool-call-delta", index: 0, id: "c1", name: "read_file", argumentsDelta: "{\"a\":" };
        yield { type: "tool-call-delta", index: 0, argumentsDelta: "1}" };
        yield { type: "usage", usage: { inputTokens: 10, cacheReadTokens: 2, outputTokens: 5 } };
        yield { type: "finish", reason: { kind: "stop" } };
      },
    });
    const harnessChunks = [];
    for await (const chunk of provider.streamCompletion({
      provider: mkProvider({ kind: "harness", baseUrl: "", apiKey: "", models: [] }),
      model: "deepseek-flash",
      messages: [{ role: "user", content: "hi" }],
      thinkingLevel: "high", temperature: 0.3, maxTokens: 100,
      tools: [{ name: "read_file", description: "读文件", parameters: { a: 1 } }],
    })) {
      harnessChunks.push(chunk);
    }
    assert.deepEqual(harnessChunks.filter((chunk) => chunk.type === "delta").map((chunk) => chunk.text), ["命"]);
    assert.deepEqual(harnessChunks.filter((chunk) => chunk.type === "reasoning").map((chunk) => chunk.text), ["思"]);
    assert.deepEqual(harnessChunks.find((chunk) => chunk.type === "tool-calls").calls, [
      { id: "c1", name: "read_file", input: '{"a":1}' },
    ]);
    const harnessUsage = harnessChunks.find((chunk) => chunk.type === "usage");
    assert.equal(harnessUsage.promptTokens, 12);
    assert.equal(harnessUsage.completionTokens, 5);
    assert.equal(harnessUsage.cachedInputTokens, 2);
    assert.deepEqual(harnessChunks.at(-1), { type: "done" });
    assert.equal(harnessInputs[0].provider, "deepseek");
    assert.equal(harnessInputs[0].model, "deepseek-flash");
    assert.equal(harnessInputs[0].reasoningEffort, "high");
    assert.equal(harnessInputs[0].temperature, 0.3);
    assert.equal(harnessInputs[0].maxTokens, 100);
    assert.deepEqual(harnessInputs[0].tools, [{ name: "read_file", description: "读文件", parameters: { a: 1 } }]);
    harnessBridge.setHarnessBridge(null);

    // ---- testProvider ----
    const testOk = await provider.testProvider(mkProvider({ kind: "demo", baseUrl: "", apiKey: "", models: [{ id: "yanfield-demo", label: "演示" }] }));
    assert.equal(testOk.ok, true);
    assert.ok(testOk.latencyMs >= 0);
    assert.match(testOk.message, /连接成功/);
    assert.ok(testOk.message.includes("yanfield-demo"));
    assert.deepEqual(await provider.testProvider(mkProvider({ models: [] })), {
      ok: false, latencyMs: 0, message: "未配置模型：请先填写至少一个模型 id",
    });
    assert.deepEqual(
      await provider.testProvider(mkProvider({ baseUrl: "https://api.deepseek.com", apiKey: "", models: [{ id: "deepseek-chat", label: "chat" }] })),
      { ok: false, latencyMs: 0, message: "未填写 API Key" },
    );
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ error: { message: "bad key" } }), { status: 401, headers: { "content-type": "application/json" } });
    const testFailed = await provider.testProvider(
      mkProvider({ baseUrl: "https://127.0.0.1:1/v1", apiKey: "sk-secret-key-123" }),
      "m1",
    );
    assert.equal(testFailed.ok, false);
    assert.ok(testFailed.latencyMs >= 0);
    assert.match(testFailed.message, /鉴权失败/);
    assert.ok(!testFailed.message.includes("sk-secret-key-123"));

    // ---- listProviderModels ----
    const demoModels = await provider.listProviderModels(mkProvider({ kind: "demo", baseUrl: "", apiKey: "", models: [] }));
    assert.equal(demoModels.endpoint, "demo");
    assert.deepEqual(demoModels.models.map((item) => item.id), ["yanfield-demo", "yanfield-demo-prose"]);
    assert.ok(demoModels.models.every((item) => item.label.length > 0 && item.contextWindow === 32000));

    harnessBridge.setHarnessBridge({
      ...demoBridgeBase,
      discoverModels: async (route) => (route === "deepseek" ? [{ id: "h1", label: "H1", contextWindow: 64000 }] : []),
    });
    const harnessProvider = mkProvider({ kind: "harness", baseUrl: "harness:deepseek", apiKey: "", models: [{ id: "fallback", label: "F" }] });
    const harnessModels = await provider.listProviderModels(harnessProvider);
    assert.equal(harnessModels.endpoint, "harness:deepseek");
    assert.deepEqual(harnessModels.models, [{ id: "h1", label: "H1", contextWindow: 64000 }]);
    harnessBridge.setHarnessBridge({ ...demoBridgeBase, discoverModels: async () => [] });
    const harnessFallback = await provider.listProviderModels(harnessProvider);
    assert.equal(harnessFallback.endpoint, "harness:deepseek");
    assert.deepEqual(harnessFallback.models, harnessProvider.models);
    harnessBridge.setHarnessBridge(null);

    let modelFetch;
    globalThis.fetch = async (url, init) => {
      modelFetch = { url: String(url), init };
      return new Response(
        JSON.stringify({
          data: [
            { id: "m1", display_name: "模型一", context_window: 64000, max_output_tokens: 4096 },
            { id: "m1", name: "重复条目" },
            { id: " m2 ", name: "模型二", supported_parameters: ["tools", "reasoning"] },
            { id: "", name: "空 id" },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };
    const modelProvider = mkProvider({ baseUrl: "https://127.0.0.1:1/v1", apiKey: "sk-model-key-123", models: [] });
    const listedModels = await provider.listProviderModels(modelProvider);
    assert.equal(listedModels.endpoint, "https://127.0.0.1:1/v1/models");
    assert.equal(modelFetch.url, listedModels.endpoint);
    assert.equal(modelFetch.init.redirect, "error");
    assert.equal(modelFetch.init.headers.Authorization, "Bearer sk-model-key-123");
    assert.deepEqual(listedModels.models.map((item) => item.id), ["m1", "m2"]);
    assert.equal(listedModels.models[0].label, "模型一");
    assert.equal(listedModels.models[0].contextWindow, 64000);
    assert.equal(listedModels.models[0].maxOutputTokens, 4096);
    assert.equal(listedModels.models[1].label, "模型二");
    assert.deepEqual(listedModels.models[1].supportedParameters, ["tools", "reasoning"]);
    assert.deepEqual(listedModels.models[1].thinking, { supported: true });

    globalThis.fetch = async () =>
      new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } });
    await assert.rejects(
      () => provider.listProviderModels(modelProvider),
      (error) => error instanceof provider.ProviderError && error.status === 400 && /空模型列表/.test(error.message),
    );
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ error: { message: "unauthorized sk-model-key-123" } }), { status: 401, headers: { "content-type": "application/json" } });
    await assert.rejects(
      () => provider.listProviderModels(modelProvider),
      (error) =>
        error instanceof provider.ProviderError && error.status === 401 && !error.message.includes("sk-model-key-123"),
    );

    console.log("[cr3b] B1 passed (provider redaction, transport, window, stream/sse/tool/fallback, demo, harness, test, models)");
    } finally {
      globalThis.fetch = realFetch;
      harnessBridge.setHarnessBridge(null);
    }
  }

  /* ================================================================
   * B2 context.ts 与 history.ts
   * ============================================================== */
  {
    // ---- historyLimitsFor ----
    assert.deepEqual(history.historyLimitsFor(0), { maxMessages: 30, maxChars: 200000 });
    assert.deepEqual(history.historyLimitsFor(-10), { maxMessages: 30, maxChars: 200000 });
    assert.deepEqual(history.historyLimitsFor(8000), { maxMessages: 10, maxChars: 24000 });
    assert.deepEqual(history.historyLimitsFor(40000), { maxMessages: 10, maxChars: 80000 });
    assert.deepEqual(history.historyLimitsFor(80000), { maxMessages: 20, maxChars: 160000 });
    assert.deepEqual(history.historyLimitsFor(200000), { maxMessages: 40, maxChars: 240000 });
    assert.deepEqual(history.historyLimitsFor(500), { maxMessages: 10, maxChars: 24000 });
    assert.equal(history.DEFAULT_HISTORY_MESSAGES, 10);
    assert.equal(history.DEFAULT_HISTORY_CHARS, 24000);

    // ---- trimChatHistory ----
    const baseEntries = [
      { role: "user", content: "a".repeat(6) },
      { role: "assistant", content: "b".repeat(6) },
      { role: "user", content: "c".repeat(6) },
    ];
    const byCount = history.trimChatHistory(baseEntries, { maxMessages: 2 });
    assert.deepEqual(byCount.kept, baseEntries.slice(1));
    assert.equal(byCount.kept[0], baseEntries[1], "未截断条目应复用原对象");
    assert.equal(byCount.trimmed, true);
    assert.equal(byCount.dropped, 1);
    assert.equal(byCount.chars, 12);

    const byChars = history.trimChatHistory(baseEntries, { maxChars: 12 });
    assert.deepEqual(byChars.kept, baseEntries.slice(1));
    assert.equal(byChars.dropped, 1);
    assert.equal(byChars.chars, 12);

    const defaultTrim = history.trimChatHistory(baseEntries);
    assert.equal(defaultTrim.trimmed, false);
    assert.equal(defaultTrim.dropped, 0);
    assert.equal(defaultTrim.kept.length, 3);

    const allMessages = Array.from({ length: 12 }, (_, index) => ({ role: "user", content: `m${index}` }));
    const trimmedDefault = history.trimChatHistory(allMessages);
    assert.deepEqual(trimmedDefault.kept.map((entry) => entry.content), Array.from({ length: 10 }, (_, index) => `m${index + 2}`));
    assert.equal(trimmedDefault.dropped, 2);
    assert.equal(trimmedDefault.trimmed, true);

    const huge = [{ role: "user", content: "x".repeat(100) }];
    const marker = "\n[中间内容因预算省略]\n";
    const truncated = history.trimChatHistory(huge, { maxChars: 30 });
    assert.equal(truncated.kept.length, 1);
    assert.equal(truncated.trimmed, true);
    assert.equal(truncated.dropped, 0);
    assert.equal(truncated.chars, 30);
    assert.equal(truncated.kept[0].content.length, 30);
    assert.ok(truncated.kept[0].content.includes(marker));
    assert.ok(truncated.kept[0].content.startsWith("x".repeat(5)));
    assert.ok(truncated.kept[0].content.endsWith("x".repeat(12)));
    assert.notEqual(truncated.kept[0], huge[0]);

    const tiny = history.trimChatHistory([{ role: "assistant", content: "y".repeat(50) }], { maxChars: 5 });
    assert.equal(tiny.kept[0].content, "y".repeat(5));
    assert.equal(tiny.chars, 5);
    assert.equal(tiny.kept[0].role, "assistant");

    const zeroMessages = history.trimChatHistory(baseEntries, { maxMessages: 0 });
    assert.equal(zeroMessages.kept.length, 1);

    // ---- 数据夹具（上下文装配）----
    const novel = repo.createNovel({
      title: "沧溟剑录", genre: "仙侠", synopsis: "少年沈青携半枚玉简踏入沧溟宗。",
      pov: "第三人称限知", styleGuide: "克制白描，以动作写心境。", forbiddenWords: ["仿佛", "顿时"],
    });
    const v1 = repo.createVolume(novel.id, { title: "第一卷 潮生" });
    const c1 = repo.createChapter(novel.id, { volumeId: v1.id, orderIndex: 0, title: "第一章 入门", content: "<p>沈青在雨里跪了半夜。</p><p>山门终于开了一条缝。</p>" });
    const c2 = repo.createChapter(novel.id, { volumeId: v1.id, orderIndex: 1, title: "第二章 试剑", content: "<p>剑台上的风很硬。</p>" });
    const c3 = repo.createChapter(novel.id, { volumeId: v1.id, orderIndex: 2, title: "第三章 暗涌", content: "<p>陆沉舟在夜里看见了那半枚玉简。</p>" });
    const c4 = repo.createChapter(novel.id, { orderIndex: 3, title: "番外 旧事", content: "<p>旧事。</p>" });
    repo.updateChapter(c1.id, { summary: "沈青雨中入门。" });
    repo.updateChapter(c2.id, { summary: "沈青试剑未过。" });
    repo.updateChapter(c3.id, { summary: "陆沉舟在夜里看见玉简。" });
    repo.saveNovelOutline(novel.id, {
      premise: "半枚玉简牵出旧案。", theme: "隐忍与担当", tone: "冷峻克制", mainPlot: "沈青入宗查案",
      subplots: ["同门猜忌", "长老隐瞒"], characterArcs: [{ character: "沈青", arc: "从隐忍到担当" }],
      worldRules: ["玉简不可示人"], ending: "真相大白", hooks: ["玉简的另一半在哪", "谁在暗中追踪"],
    });
    repo.saveVolumeOutline(v1.id, {
      summary: "沈青入宗，初露锋芒。", arcGoal: "站稳宗门", keyEvents: ["雨中入门", "试剑未过"], foreshadowPlan: ["埋：玉简发烫"],
    });
    repo.saveBlueprint(c3.id, {
      goal: "让沈青发现玉简会发烫", pov: "沈青", conflict: "藏经阁里有人先到一步",
      emotionalArc: "警觉→试探→按住心跳", plotPoints: ["夜探", "发现"], hooks: ["谁在追踪"],
      scenes: [{ id: "s1", title: "夜探", summary: "沈青夜探藏经阁", purpose: "推进线索", characters: ["沈青"], location: "藏经阁", emotion: "紧张" }],
      suspense: "high", twist: "medium", targetWords: 2600, notes: "不要揭底",
    });

    const chMentor = repo.createCharacter(novel.id, { name: "苏晚晴", role: "mentor", identity: "沧溟宗掌教", personality: "冷静", pinned: true });
    const chA = repo.createCharacter(novel.id, {
      name: "沈青", aliases: ["青子"], role: "protagonist", identity: "外门弟子", appearance: "青衫", personality: "倔强",
      goals: "查清身世", secrets: "身怀半枚玉简", arc: "从隐忍到担当", speechStyle: "少言", currentState: "初入山门",
      relations: [{ targetId: chMentor.id, relation: "师徒", note: "严厉" }], tags: ["主角"], pinned: true,
    });
    repo.createCharacter(novel.id, { name: "隐形人", aiVisible: false });
    const chFuture = repo.createCharacter(novel.id, { name: "陆沉舟", identity: "内门师兄", personality: "多疑", currentState: "在藏经阁外徘徊", revealAtChapter: 5 });
    const w1 = repo.createWorld(novel.id, {
      title: "沧溟宗", category: "faction", importance: "high", summary: "剑宗",
      content: "据山面海，以剑立宗。内门三峰，外门一谷。", tags: ["宗门"], pinned: true,
    });
    repo.createWorld(novel.id, { title: "魔渊", aiVisible: false, content: "禁止靠近" });
    const wFuture = repo.createWorld(novel.id, { title: "天外来客", revealAtChapter: 5, content: "尚未现身" });
    const loc1 = repo.createLocation(novel.id, {
      name: "藏经阁", kind: "building", importance: "high", summary: "藏书重地", sensory: "墨香与冷石",
      layout: "三层", occupants: "长老", rules: "不得携火", storyRole: "线索所在", currentState: "夜里有灯",
    });
    const f1 = repo.createForeshadow(novel.id, {
      title: "半枚玉简", description: "沈青怀里的玉简缺了一半", plantedChapterId: c1.id, payoffChapterId: c4.id, status: "planted",
    });
    const f2 = repo.createForeshadow(novel.id, { title: "剑台刻痕", description: "剑台上有一道旧刻痕", status: "advanced" });
    repo.createForeshadow(novel.id, { title: "已回收旧案", description: "已经收束", status: "paid" });
    repo.createForeshadow(novel.id, { title: "已放弃线索", description: "不再使用", status: "dropped" });
    const arch1 = repo.upsertArchive({
      novelId: novel.id, chapterId: c1.id, chapterTitle: c1.title, chapterSummary: "沈青雨中入门。",
      characterStates: [{ name: "沈青", state: "跪在雨里", changes: "拜入山门" }],
      settingStates: [{ title: "沧溟宗", state: "山门开了一条缝" }],
      ledger: [], timeline: [{ storyTime: "入宗日", event: "沈青入门" }], foreshadows: [], conflicts: [],
      status: "fresh", generatedBy: "ai", model: "m",
    });
    repo.upsertArchive({
      novelId: novel.id, chapterId: c2.id, chapterTitle: c2.title, chapterSummary: "沈青试剑未过。",
      characterStates: [], settingStates: [], ledger: [], timeline: [], foreshadows: [], conflicts: [],
      status: "fresh", generatedBy: "ai", model: "m",
    });

    // ---- flattenChapters ----
    const flat = context.flattenChapters(novel.id, true);
    assert.deepEqual(flat.map((item) => [item.index, item.chapter.id, item.volumeTitle]), [
      [1, c1.id, "第一卷 潮生"],
      [2, c2.id, "第一卷 潮生"],
      [3, c3.id, "第一卷 潮生"],
      [4, c4.id, ""],
    ]);
    assert.ok(flat[0].chapter.content.includes("沈青在雨里"));
    const flatNoContent = context.flattenChapters(novel.id, false);
    assert.equal(flatNoContent.length, 4);
    assert.equal(flatNoContent[0].chapter.content, "");
    assert.deepEqual(context.flattenChapters("nov_missing", true), []);

    // ---- filterAiVisible / isAiVisibleAtChapter ----
    assert.deepEqual(context.filterAiVisible([chA, { aiVisible: false, name: "x" }, chFuture]).map((item) => item.name), ["沈青", "陆沉舟"]);
    assert.equal(context.isAiVisibleAtChapter(chFuture, 3, false), false);
    assert.equal(context.isAiVisibleAtChapter(chFuture, 5, false), true);
    assert.equal(context.isAiVisibleAtChapter(chFuture, 4, false), false);
    assert.equal(context.isAiVisibleAtChapter(chFuture, 3, true), true);
    assert.equal(context.isAiVisibleAtChapter({ aiVisible: false, revealAtChapter: null }, 10, true), false);
    assert.equal(context.isAiVisibleAtChapter({ aiVisible: true, revealAtChapter: 2 }, null, false), false);
    assert.equal(context.isAiVisibleAtChapter({ aiVisible: true, revealAtChapter: 2 }, null, true), true);
    assert.equal(context.isAiVisibleAtChapter({ aiVisible: true, revealAtChapter: null }, null, false), true);

    // ---- assembleContext 默认装配 ----
    const assembled = context.assembleContext({
      novelId: novel.id,
      chapterId: c3.id,
      config: { ...types.DEFAULT_CONTEXT_CONFIG, contextBudget: 0 },
      selection: "她握紧半枚玉简。",
    });
    assert.equal(assembled.chapterIndex, 3);
    assert.equal(assembled.budget, 0);
    assert.deepEqual(assembled.dropped, []);
    assert.ok(assembled.tokens > 0);
    assert.equal(assembled.sections[0].id, "work-info");
    assert.equal(assembled.sections[0].label, "作品信息");
    assert.equal(assembled.sections[0].included, true);
    assert.ok(assembled.sections[0].text.includes("【作品】沧溟剑录（仙侠）"));
    assert.ok(assembled.sections[0].text.includes("【简介】少年沈青携半枚玉简踏入沧溟宗。"));
    assert.ok(assembled.sections[0].text.includes("【当前章节】第3章《第三章 暗涌》（第一卷 潮生）"));
    assert.ok(assembled.sections[0].text.includes("【本章已有摘要】陆沉舟在夜里看见玉简。"));
    assert.ok(assembled.text.startsWith("【作品信息】\n"));
    const sectionById = (id) => assembled.sections.find((section) => section.id === id);
    assert.ok(sectionById("style").text.includes("- 叙述视角：第三人称限知"));
    assert.ok(sectionById("style").text.includes("- 文风要求：克制白描，以动作写心境。"));
    assert.ok(sectionById("style").text.includes("- 禁用词：仿佛、顿时"));
    assert.ok(sectionById("novel-outline").text.includes("- 一句话故事：半枚玉简牵出旧案。"));
    assert.ok(sectionById("novel-outline").text.includes("- 世界硬规则：玉简不可示人"));
    assert.equal(sectionById("volume-outline").label, "卷纲（第一卷 潮生）");
    assert.ok(sectionById("volume-outline").text.includes("- 本卷目标：站稳宗门"));
    assert.ok(sectionById("chapter-blueprint").text.includes("本章目标：让沈青发现玉简会发烫"));
    assert.ok(sectionById("chapter-blueprint").text.includes("场景1「夜探」沈青夜探藏经阁（紧张）"));
    assert.ok(sectionById("chapter-blueprint").text.includes("悬念强度："));
    assert.ok(sectionById("chapter-summaries").text.includes("第1章《第一章 入门》：沈青雨中入门。"));
    assert.ok(sectionById("chapter-summaries").text.includes("第2章《第二章 试剑》：沈青试剑未过。"));
    assert.ok(sectionById("archives").text.includes("【第1章《第一章 入门》档案】"));
    assert.ok(sectionById("archives").text.includes("沈青雨中入门。"));
    assert.ok(sectionById("archives").text.includes("角色状态：沈青—跪在雨里（拜入山门）"));
    assert.ok(sectionById("archives").text.includes("设定状态：沧溟宗—山门开了一条缝"));
    assert.ok(sectionById("archives").text.includes("时间线：入宗日 沈青入门"));
    assert.ok(!sectionById("archives").text.includes("【第3章"));
    assert.ok(sectionById("characters").text.includes("- 沈青：外门弟子"));
    assert.ok(sectionById("characters").text.includes("关系：苏晚晴（师徒，严厉）"));
    assert.ok(!sectionById("characters").text.includes("隐形人"));
    assert.ok(!sectionById("characters").text.includes("陆沉舟"), "未揭示角色不得进入默认上下文");
    assert.ok(sectionById("locations").text.includes("- 藏经阁〔建筑〕（重要）："));
    assert.ok(sectionById("world").text.includes("- 沧溟宗（重要）："));
    assert.ok(!sectionById("world").text.includes("魔渊"));
    assert.ok(!sectionById("world").text.includes("天外来客"));
    const foreshadowText = sectionById("foreshadows").text;
    assert.ok(foreshadowText.includes("- 半枚玉简：沈青怀里的玉简缺了一半（计划第4章回收）［planted］"));
    assert.ok(foreshadowText.includes("- 剑台刻痕：剑台上有一道旧刻痕［advanced］"));
    assert.ok(!foreshadowText.includes("已回收旧案"));
    assert.ok(!foreshadowText.includes("已放弃线索"));
    assert.equal(sectionById("selection").text, "她握紧半枚玉简。");
    assert.ok(assembled.text.includes("【选中片段】\n她握紧半枚玉简。"));
    assert.equal("memoryContext" in assembled, false);

    // ---- 显式 @ 引用：绕过章节揭示限制并生成引用资料段 ----
    const withMentions = context.assembleContext({
      novelId: novel.id,
      chapterId: c3.id,
      config: { ...types.DEFAULT_CONTEXT_CONFIG, contextBudget: 0 },
      mentions: [
        { type: "character", id: chFuture.id, label: "陆沉舟" },
        { type: "world", id: wFuture.id, label: "天外来客" },
        { type: "location", id: loc1.id, label: "藏经阁" },
        { type: "chapter", id: c1.id, label: "第一章 入门" },
        { type: "archive", id: arch1.id, label: "第一章档案" },
        { type: "foreshadow", id: f1.id, label: "半枚玉简" },
        { type: "character", id: "char_missing", label: "不存在" },
      ],
    });
    const mentionText = withMentions.sections.find((section) => section.id === "mentions").text;
    assert.ok(mentionText.includes("- 角色「陆沉舟」：内门师兄 多疑 当前：在藏经阁外徘徊"));
    assert.ok(mentionText.includes("- 设定「天外来客」：尚未现身"));
    assert.ok(mentionText.includes("- 地点「藏经阁」：藏书重地 墨香与冷石 夜里有灯"));
    assert.ok(mentionText.includes("- 第1章《第一章 入门》：沈青雨中入门。"));
    assert.ok(mentionText.includes("- 第1章《第一章 入门》档案：沈青雨中入门。"));
    assert.ok(mentionText.includes("- 伏笔「半枚玉简」：沈青怀里的玉简缺了一半［planted］"));
    assert.ok(!mentionText.includes("char_missing"));
    const withMentionChars = withMentions.sections.find((section) => section.id === "characters").text;
    assert.ok(withMentionChars.includes("- 陆沉舟：内门师兄"));
    assert.ok(withMentions.sections.find((section) => section.id === "world").text.includes("天外来客"));
    assert.ok(!context.assembleContext({
      novelId: novel.id, chapterId: c3.id,
      config: { ...types.DEFAULT_CONTEXT_CONFIG, contextBudget: 0, includeSelection: false },
      selection: "不应出现",
    }).text.includes("不应出现"));

    // ---- 自定义补充指令 ----
    const customCtx = context.assembleContext({
      novelId: novel.id, chapterId: c3.id,
      config: { ...types.DEFAULT_CONTEXT_CONFIG, contextBudget: 0, customInstruction: "  对白尽量短  " },
    });
    assert.equal(customCtx.sections.find((section) => section.id === "instruction").text, "对白尽量短");
    assert.equal(customCtx.sections[1].id, "instruction", "作者补充指令应排在作品信息之后、文风之前");
    assert.equal(context.assembleContext({
      novelId: novel.id, chapterId: c3.id,
      config: { ...types.DEFAULT_CONTEXT_CONFIG, contextBudget: 0, customInstruction: "   " },
    }).sections.some((section) => section.id === "instruction"), false);

    // ---- 预算回退 ----
    const budgetFromMax = context.assembleContext({
      novelId: novel.id, chapterId: c3.id,
      config: { ...types.DEFAULT_CONTEXT_CONFIG, contextBudget: undefined, maxTokens: 123 },
    });
    assert.equal(budgetFromMax.budget, 123);
    const budgetDefault = context.assembleContext({
      novelId: novel.id, chapterId: c3.id,
      config: { ...types.DEFAULT_CONTEXT_CONFIG, contextBudget: undefined, maxTokens: 0 },
    });
    assert.equal(budgetDefault.budget, context.DEFAULT_CONTEXT_BUDGET);
    assert.equal(context.DEFAULT_CONTEXT_BUDGET, 6000);
    assert.throws(
      () => context.assembleContext({ novelId: "nov_missing", config: types.DEFAULT_CONTEXT_CONFIG }),
      /作品不存在/,
    );

    // ---- trimContextSections ----
    const trimFixture = () => [
      { id: "work-info", label: "作品信息", text: "作品《沧溟剑录》", tokens: 20, included: true, truncated: false, priority: 91 },
      { id: "foreshadows", label: "伏笔清单", text: "一".repeat(400), tokens: 300, included: true, truncated: false, priority: 10 },
      { id: "world", label: "世界观设定", text: "二".repeat(400), tokens: 300, included: true, truncated: false, priority: 20 },
      { id: "selection", label: "选中片段", text: "关键选区正文。", tokens: 20, included: true, truncated: false, priority: 100 },
    ];
    const droppedFixture = trimFixture();
    const dropRes = context.trimContextSections(droppedFixture, 80);
    assert.equal(dropRes.dropped.includes("foreshadows"), true);
    assert.equal(droppedFixture.find((section) => section.id === "foreshadows").included, false);
    assert.equal(droppedFixture.find((section) => section.id === "selection").included, true);
    assert.equal(dropRes.tokens <= 80, true);

    const unlimitedFixture = trimFixture();
    const unlimited = context.trimContextSections(unlimitedFixture, 0);
    assert.deepEqual(unlimited.dropped, []);
    assert.ok(unlimited.tokens > 0);
    assert.ok(unlimitedFixture.every((section) => section.included));

    const truncateFixture = [
      { id: "work-info", label: "作品信息", text: "标题", tokens: 10, included: true, truncated: false, priority: 91 },
      { id: "selection", label: "选中片段", text: "正文细节。".repeat(300), tokens: 1500, included: true, truncated: false, priority: 100 },
    ];
    const truncateRes = context.trimContextSections(truncateFixture, 120);
    const truncatedSection = truncateFixture.find((section) => section.id === "selection");
    assert.equal(truncateRes.tokens <= 120, true);
    assert.equal(truncatedSection.included, true);
    assert.equal(truncatedSection.truncated, true);
    assert.ok(truncatedSection.text.includes("已按上下文预算截断"));

    const blockA = "甲".repeat(80);
    const blockB = "乙".repeat(80);
    const marker2 = "\n…（其余资料已按相关性省略）";
    const archiveSection = {
      id: "archives", label: "故事档案", text: `${blockA}\n\n${blockB}`, tokens: 1, included: true, truncated: false, priority: 40,
    };
    const workSection = { id: "work-info", label: "作品信息", text: "标题", tokens: 1, included: true, truncated: false, priority: 91 };
    const budgetForOneArchive = cn.estimateTokens("【作品信息】\n标题") + cn.estimateTokens(`【故事档案】\n${blockB}${marker2}`);
    const archiveTrimRes = context.trimContextSections([workSection, archiveSection], budgetForOneArchive);
    assert.equal(archiveSection.included, true);
    assert.equal(archiveSection.truncated, true);
    assert.ok(archiveSection.text.startsWith(blockB));
    assert.ok(archiveSection.text.endsWith(marker2));
    assert.ok(!archiveSection.text.includes("甲"));
    assert.ok(archiveTrimRes.tokens <= budgetForOneArchive);
    assert.deepEqual(archiveTrimRes.dropped, []);

    console.log("[cr3b] B2 passed (history limits/trim, flatten, visibility, assembleContext, mentions, trimContextSections)");
  }

  /* ================================================================
   * B3 codex.ts 与 archive-extract.ts
   * ============================================================== */
  {
    // ---- parseCodexReply ----
    const rawReply = `资料整理如下：
\`\`\`json
{
  "message": "  已整理出两条  ",
  "items": [
    {
      "ref": "lan", "op": "create", "kind": "地点", "title": "澜国",
      "category": "势力", "placeKind": "国家", "summary": "西面临海", "content": "北面有山",
      "relation": "相邻", "role": "主角", "identity": "", "personality": "多疑",
      "relatesTo": {"target": "朔国", "relation": "相邻"},
      "description": "", "status": "推进中", "notes": "留意", "picked": false,
      "parentId": "parent_1"
    },
    {
      "name": "陆衡", "op": "更新", "kind": "人物", "id": "char_1",
      "role": "配角", "category": "物品", "locationKind": "城镇",
      "picked": true, "status": "已回收"
    },
    { "kind": "world", "title": "" },
    "not-an-object",
    {
      "kind": "伏笔", "title": "旧信", "status": "已放弃", "relatesTo": {"ref": "", "relation": "x"}
    },
    {
      "kind": "未知类型", "title": "神秘条目", "category": "不存在分类", "status": "不存在状态",
      "placeKind": "不存在地点"
    }
  ]
}
\`\`\``;
    const parsed = codex.parseCodexReply(rawReply);
    assert.ok(parsed);
    assert.equal(parsed.message, "已整理出两条");
    assert.equal(parsed.items.length, 4, "空标题与非对象条目应被丢弃");
    const [item0, item1, item2, item3] = parsed.items;
    assert.equal(item0.ref, "lan");
    assert.equal(item0.op, "create");
    assert.equal(item0.kind, "location");
    assert.equal(item0.title, "澜国");
    assert.equal(item0.category, "faction");
    assert.equal(item0.placeKind, "country");
    assert.equal(item0.role, "protagonist");
    assert.equal(item0.status, "advanced");
    assert.equal(item0.parentRef, "parent_1", "parentRef 缺失时回落到 parentId");
    assert.deepEqual(item0.relatesTo, { ref: "朔国", relation: "相邻" });
    assert.equal(item0.picked, false);
    assert.equal(item0.identity, "");
    assert.equal(item0.personality, "多疑");
    assert.equal(item1.ref, "n2", "缺失 ref 时按原数组下标生成 n{index+1}");
    assert.equal(item1.op, "update");
    assert.equal(item1.kind, "character");
    assert.equal(item1.title, "陆衡");
    assert.equal(item1.id, "char_1");
    assert.equal(item1.role, "supporting");
    assert.equal(item1.category, "item");
    assert.equal(item1.placeKind, "town");
    assert.equal(item1.picked, true);
    assert.equal(item1.status, "paid");
    assert.equal(item2.ref, "n5", "被丢弃条目仍占用原始下标");
    assert.equal(item2.kind, "foreshadow");
    assert.equal(item2.title, "旧信");
    assert.equal(item2.status, "dropped");
    assert.equal(item2.relatesTo, null);
    assert.equal(item2.category, null);
    assert.equal(item2.role, null);
    assert.equal(item2.picked, true);
    assert.equal(item3.ref, "n6");
    assert.equal(item3.kind, "world");
    assert.equal(item3.category, "custom");
    assert.equal(item3.status, "planted");
    assert.equal(item3.placeKind, null);
    assert.equal(codex.parseCodexReply("没有 JSON 输出"), null);
    assert.equal(codex.parseCodexReply("[1,2]"), null);
    assert.equal(codex.parseCodexReply('{"message":"","items":[]}'), null);
    assert.deepEqual(codex.parseCodexReply('{"message":"只有说明"}'), { message: "只有说明", items: [] });

    // ---- prepareCodexItems ----
    const itemBase = {
      op: "create", kind: "world", id: null, parentRef: null, title: "", category: null, summary: "", content: "",
      relation: "", role: null, identity: "", personality: "", relatesTo: null, description: "", status: null,
      notes: "", placeKind: null, picked: true,
    };
    const prepareInput = [
      { ...itemBase, ref: "same", title: " 甲宗 ", relation: " 相邻 " },
      { ...itemBase, ref: "same", title: "乙宗" },
      { ...itemBase, ref: "same", title: "丙宗" },
      { ...itemBase, ref: "empty", title: "   " },
      { ...itemBase, ref: "city", kind: "location", title: "青阳城", parentRef: "临波州", placeKind: "city" },
      { ...itemBase, ref: "linbo", kind: "location", title: "临波州", parentRef: "澜国", placeKind: "region" },
      { ...itemBase, ref: "lan", kind: "location", title: "澜国", parentRef: "朔国", relation: "相邻", placeKind: "country" },
      { ...itemBase, ref: "shuo", kind: "location", title: "朔国", placeKind: "country" },
      { ...itemBase, ref: "lu", kind: "character", title: "陆衡" },
      { ...itemBase, ref: "dupWorld", kind: "world", title: "甲宗" },
    ];
    const catalogCards = [
      { id: "cat_jia", kind: "world", title: "甲宗" },
      { id: "cat_lu", kind: "character", title: "陆衡" },
    ];
    const prepared = codex.prepareCodexItems(prepareInput, catalogCards);
    assert.deepEqual(prepared.map((item) => item.ref), ["same", "same-2", "same-3", "city", "linbo", "lan", "shuo", "lu", "dupWorld"]);
    assert.equal(prepared[0].title, "甲宗");
    assert.equal(prepared[0].relation, "相邻");
    assert.equal(prepared[0].parentRef, null, "相邻的世界/地点不挂父级");
    assert.equal(prepared[0].op, "update");
    assert.equal(prepared[0].id, "cat_jia");
    assert.equal(prepared[1].title, "乙宗");
    assert.equal(prepared[1].op, "create");
    assert.equal(prepared[1].id, null);
    assert.equal(prepared[2].op, "create");
    assert.equal(prepared[2].id, null);
    assert.equal(prepared[3].parentRef, "linbo", "parentRef 写成标题时改写成同批条目的 ref");
    assert.equal(prepared[4].parentRef, "lan");
    assert.equal(prepared[5].parentRef, null, "相邻条目即使带 parentRef 也清空");
    assert.equal(prepared[7].op, "update");
    assert.equal(prepared[7].id, "cat_lu");
    assert.equal(prepared[8].title, "甲宗");
    assert.equal(prepared[8].op, "create", "同名目录卡已被前一条占用时降级为 create");
    assert.equal(prepared[8].id, null);
    // 目录标题兜底：不在同批 items 中的标题改为目录 id
    const byCatalog = codex.prepareCodexItems(
      [{ ...itemBase, ref: "city2", kind: "location", title: "临波州", parentRef: "澜国" }],
      [{ id: "cat_lan", kind: "location", title: "澜国" }],
    );
    assert.equal(byCatalog[0].parentRef, "cat_lan");
    assert.equal(byCatalog[0].op, "create");
    // 显式 update + id 直接保留（即使目录没有）
    const explicitUpdate = codex.prepareCodexItems(
      [{ ...itemBase, op: "update", kind: "character", title: "陆衡", id: "char_x", ref: "lu" }],
      [],
    );
    assert.equal(explicitUpdate[0].op, "update");
    assert.equal(explicitUpdate[0].id, "char_x");

    // ---- orderedCodexItems / setCodexPicked ----
    const orderedInput = [
      { ...itemBase, ref: "lu", kind: "character", title: "陆衡", picked: true },
      { ...itemBase, ref: "fore", kind: "foreshadow", title: "旧信", picked: true },
      { ...itemBase, ref: "city", kind: "location", title: "青阳城", parentRef: "linbo", picked: true },
      { ...itemBase, ref: "linbo", kind: "location", title: "临波州", parentRef: "lan", picked: true },
      { ...itemBase, ref: "lan", kind: "location", title: "澜国", picked: true },
      { ...itemBase, ref: "parentW", kind: "world", title: "父世界", picked: true },
      { ...itemBase, ref: "childW", kind: "world", title: "子世界", parentRef: "parentW", picked: true },
      { ...itemBase, ref: "off", kind: "character", title: "未勾选", picked: false },
    ];
    assert.deepEqual(codex.orderedCodexItems(orderedInput).map((item) => item.ref), [
      "parentW", "childW", "lan", "linbo", "city", "lu", "fore",
    ]);
    const unorderedChildFirst = [
      { ...itemBase, ref: "childW", kind: "world", title: "子", parentRef: "parentW", picked: true },
      { ...itemBase, ref: "parentW", kind: "world", title: "父", picked: true },
    ];
    assert.deepEqual(codex.orderedCodexItems(unorderedChildFirst).map((item) => item.ref), ["parentW", "childW"]);
    const cycleInput = [
      { ...itemBase, ref: "a", kind: "world", title: "A", parentRef: "b", picked: true },
      { ...itemBase, ref: "b", kind: "world", title: "B", parentRef: "a", picked: true },
    ];
    assert.deepEqual(codex.orderedCodexItems(cycleInput).map((item) => item.ref).sort(), ["a", "b"], "父级成环时不得死循环或丢卡");

    const tree = [
      { ...itemBase, ref: "root", kind: "location", title: "国", picked: true },
      { ...itemBase, ref: "mid", kind: "location", title: "州", parentRef: "root", picked: true },
      { ...itemBase, ref: "leaf", kind: "location", title: "城", parentRef: "mid", picked: true },
      { ...itemBase, ref: "other", kind: "character", title: "人", picked: true },
    ];
    const unpicked = codex.setCodexPicked(tree, "root", false);
    assert.deepEqual(unpicked.map((item) => [item.ref, item.picked]), [["root", false], ["mid", false], ["leaf", false], ["other", true]]);
    const repicked = codex.setCodexPicked(unpicked, "leaf", true);
    assert.deepEqual(repicked.map((item) => [item.ref, item.picked]), [["root", true], ["mid", true], ["leaf", true], ["other", true]]);
    assert.equal(repicked[3], unpicked[3], "未受影响的条目保持原对象");
    const unpickLeaf = codex.setCodexPicked(tree, "leaf", false);
    assert.deepEqual(unpickLeaf.map((item) => item.picked), [true, true, false, true]);

    // ---- formatCodexCatalog / truncateCodexContext / buildCodexUserPrompt / codexParentId ----
    const catalogText = codex.formatCodexCatalog({
      worlds: [{ id: "w1", parentId: null, title: "澜国", category: "faction" }],
      characters: [{ id: "c1", name: "陆衡", role: "supporting" }],
      foreshadows: [{ id: "f1", title: "旧信", status: "planted" }],
      locations: [{ id: "l1", parentId: "w1", name: "临波州", kind: "region" }],
    });
    assert.equal(
      catalogText,
      "世界：\n- id=w1 parent= title=澜国 category=faction\n地点：\n- id=l1 parent=w1 name=临波州 kind=region\n角色：\n- id=c1 name=陆衡 role=supporting\n伏笔：\n- id=f1 title=旧信 status=planted",
    );
    const emptyCatalog = codex.formatCodexCatalog({ worlds: [], characters: [], foreshadows: [] });
    assert.equal(emptyCatalog, "世界：\n（无）\n地点：\n（无）\n角色：\n（无）\n伏笔：\n（无）");
    const manyWorlds = Array.from({ length: 85 }, (_, index) => ({ id: `w${index}`, parentId: null, title: `界${index}`, category: "rule" }));
    assert.equal(codex.formatCodexCatalog({ worlds: manyWorlds, characters: [], foreshadows: [] }).split("\n").filter((line) => line.includes("title=界")).length, 80);
    assert.equal(codex.CODEX_CONTEXT_LIMIT, 2000);
    assert.equal(codex.truncateCodexContext("  第一行\r\n第二行  "), "第一行\n第二行");
    assert.equal(codex.truncateCodexContext("   "), "");
    assert.equal(codex.truncateCodexContext("abcdef", 4), "abcd…（已截断）");
    assert.equal(codex.truncateCodexContext("abcd", 4), "abcd");
    assert.equal(codex.truncateCodexContext("x".repeat(2100)).length, 2000 + "…（已截断）".length);

    const historyTurns = Array.from({ length: 8 }, (_, index) => ({
      role: index % 2 === 0 ? "user" : "assistant",
      content: `第${index}轮${"长".repeat(index === 7 ? 4100 : 10)}`,
    }));
    const codexPrompt = codex.buildCodexUserPrompt({
      catalog: catalogText,
      history: historyTurns,
      draft: [tree[0]],
      message: "  补充一个地点  ",
      contextText: "  章节正文\r\n第二段  ",
    });
    assert.ok(codexPrompt.startsWith("这是资料整理。"));
    assert.ok(codexPrompt.includes(`【已有卡片】\n${catalogText}`));
    assert.ok(codexPrompt.includes("【当前章节正文节选】\n章节正文\n第二段"));
    assert.ok(codexPrompt.includes("【对话】\n"));
    assert.ok(!codexPrompt.includes("第0轮"));
    assert.ok(!codexPrompt.includes("第1轮"));
    assert.ok(codexPrompt.includes("第2轮"));
    assert.ok(codexPrompt.includes("【上一份待写入清单】\n"));
    assert.ok(codexPrompt.includes('"ref":"root"'));
    assert.ok(codexPrompt.endsWith("【作者这次说】\n补充一个地点"));
    const promptLastTurn = codexPrompt.split("【对话】\n")[1].split("\n\n")[0];
    assert.ok(promptLastTurn.includes("助手：第7轮"));
    assert.ok(promptLastTurn.includes("…") === false, "模型历史内容原样保留，仅按 4000 字截断");
    assert.equal(promptLastTurn.split("\n").length, 6, "只保留最近 6 轮对话");
    const lastTurnContent = promptLastTurn.split("\n").at(-1);
    assert.ok(lastTurnContent.startsWith("助手：第7轮"));
    assert.equal(lastTurnContent.length, "助手：".length + 4000);
    const promptNoContext = codex.buildCodexUserPrompt({
      catalog: "（无）", history: [], draft: [], message: "你好", contextText: "   ",
    });
    assert.ok(!promptNoContext.includes("【当前章节正文节选】"));
    assert.ok(promptNoContext.includes("【对话】\n（无）"));
    assert.ok(promptNoContext.includes("【上一份待写入清单】\n（无）"));

    const ids = new Map([["ref_lan", "id_lan"]]);
    assert.equal(codex.codexParentId({ ...itemBase, kind: "character", parentRef: "x" }, ids), undefined);
    assert.equal(codex.codexParentId({ ...itemBase, kind: "world", parentRef: "ref_lan" }, ids), "id_lan");
    assert.equal(codex.codexParentId({ ...itemBase, kind: "world", parentRef: "unknown_parent" }, ids), "unknown_parent");
    assert.equal(codex.codexParentId({ ...itemBase, kind: "location", relation: "相邻", parentRef: "ref_lan" }, ids), "id_lan", "已有 parentRef 优先于相邻判定");
    assert.equal(codex.codexParentId({ ...itemBase, kind: "world", op: "create", parentRef: null }, ids), null);
    assert.equal(codex.codexParentId({ ...itemBase, kind: "world", op: "update", parentRef: null, relation: "位于" }, ids), undefined);
    assert.equal(codex.codexParentId({ ...itemBase, kind: "location", op: "update", parentRef: null, relation: "相邻" }, ids), null);

    // ---- archive-extract ----
    assert.equal(archiveExtract.archiveOutputBudget(undefined, 0, 0), 4096);
    assert.equal(archiveExtract.archiveOutputBudget(undefined, 1, 0), 8192);
    assert.equal(archiveExtract.archiveOutputBudget(undefined, 3, 0), 16384);
    assert.equal(archiveExtract.archiveOutputBudget(undefined, 9, 0), 16384);
    assert.equal(archiveExtract.archiveOutputBudget(2000, 0, 0), 2000);
    assert.equal(archiveExtract.archiveOutputBudget(10000, 0, 0), 4096);
    assert.equal(archiveExtract.archiveOutputBudget(10000, 1, 0), 8192);
    assert.equal(archiveExtract.archiveOutputBudget(undefined, 0, 8000), 8000);
    assert.equal(archiveExtract.archiveOutputBudget(6000, 0, 8000), 6000);
    assert.equal(archiveExtract.archiveOutputBudget(0, 2, 0), 12288);
    assert.equal(archiveExtract.archiveOutputBudget(-5, 2, 0), 12288);

    const compactRules = archiveExtract.archiveLengthRules(true);
    const normalRules = archiveExtract.archiveLengthRules(false);
    assert.notEqual(compactRules, normalRules);
    assert.ok(compactRules.includes("80") && compactRules.includes("6") && compactRules.includes("30") && compactRules.includes("精简"));
    assert.ok(normalRules.includes("150") && normalRules.includes("12") && normalRules.includes("60"));
    assert.ok(archiveExtract.ARCHIVE_TRUNCATED_MESSAGE.includes("截断"));

    const manualPayload = {
      chapterSummary: "作者手改摘要",
      characterStates: [{ name: "沈青", state: "作者手改状态", changes: "" }],
      settingStates: [{ title: "沧溟宗", state: "" }],
      ledger: [{ name: "灵石", delta: "", balance: "十枚", note: "" }],
      timeline: [{ storyTime: "当夜", event: "" }],
      foreshadows: [{ title: "半枚玉简", status: "planted", note: "" }],
      conflicts: [{ topic: "旧冲突", detail: "作者备注", status: "pending" }],
    };
    const manualBlock = archiveExtract.manualArchiveBlock(manualPayload);
    assert.ok(manualBlock.startsWith("【作者校订的档案】\n"));
    const parsedBlock = JSON.parse(manualBlock.slice("【作者校订的档案】\n".length));
    assert.deepEqual(Object.keys(parsedBlock), ["chapterSummary", "characterStates", "settingStates", "ledger", "timeline", "foreshadows", "conflicts"]);
    assert.deepEqual(parsedBlock, manualPayload);

    const extractedPayload = {
      chapterSummary: "AI 摘要",
      characterStates: [
        { name: "沈青", state: "AI 状态", changes: "AI 新增变化" },
        { name: "苏晚晴", state: "正在闭关", changes: "出关" },
      ],
      settingStates: [{ title: "沧溟宗", state: "AI 补充状态" }, { title: "新设定", state: "新" }],
      ledger: [{ name: "灵石", delta: "-1", balance: "九枚", note: "消耗" }],
      timeline: [{ storyTime: "当夜", event: "AI 事件" }],
      foreshadows: [{ title: "半枚玉简", status: "advanced", note: "AI 备注" }],
      conflicts: [
        { topic: "旧冲突", detail: "作者备注", status: "pending" },
        { topic: "新冲突", detail: "正文出现新矛盾", status: "pending" },
      ],
    };
    const merged = archiveExtract.mergeManualArchive(manualPayload, extractedPayload);
    assert.equal(merged.newConflicts, 1);
    assert.equal(merged.payload.chapterSummary, "作者手改摘要", "作者写过的摘要不得被覆盖");
    assert.equal(merged.payload.characterStates.length, 2);
    const mergedChar = merged.payload.characterStates[0];
    assert.equal(mergedChar.state, "作者手改状态", "作者已写字段不得覆盖");
    assert.equal(mergedChar.changes, "AI 新增变化", "作者留空字段由 AI 补齐");
    assert.equal(merged.payload.characterStates[1].name, "苏晚晴");
    assert.equal(merged.payload.characterStates[1].state, "正在闭关");
    assert.notEqual(merged.payload.characterStates[1], extractedPayload.characterStates[1], "AI 新条目应拷贝而非复用引用");
    assert.equal(merged.payload.settingStates[0].state, "AI 补充状态");
    assert.equal(merged.payload.ledger[0].delta, "-1");
    assert.equal(merged.payload.ledger[0].balance, "十枚");
    assert.equal(merged.payload.timeline.length, 2, "时间线以 storyTime|event 为键，事件不同的条目追加而非覆盖");
    assert.deepEqual(merged.payload.timeline[0], { storyTime: "当夜", event: "" });
    assert.deepEqual(merged.payload.timeline[1], { storyTime: "当夜", event: "AI 事件" });
    assert.equal(merged.payload.foreshadows[0].status, "planted");
    assert.equal(merged.payload.foreshadows[0].note, "AI 备注");
    assert.equal(merged.payload.conflicts.length, 2);
    assert.equal(merged.payload.conflicts[1].topic, "新冲突");
    assert.notEqual(merged.payload.characterStates[0], manualPayload.characterStates[0], "合并结果不应原地改写作者对象");
    const emptyManualMerge = archiveExtract.mergeManualArchive(
      { ...manualPayload, chapterSummary: "   " },
      extractedPayload,
    );
    assert.equal(emptyManualMerge.payload.chapterSummary, "AI 摘要");
    assert.equal(emptyManualMerge.newConflicts, 1);
    const exactTimelineMerge = archiveExtract.mergeManualArchive(
      { ...manualPayload, timeline: [{ storyTime: "", event: "" }] },
      { ...extractedPayload, timeline: [{ storyTime: "", event: "" }, { storyTime: "次日", event: "启程" }] },
    );
    assert.equal(exactTimelineMerge.payload.timeline.length, 3, "空时间线 key 不参与合并，作者条目与 AI 条目都保留");

    console.log("[cr3b] B3 passed (codex parse/prepare/order/picked/catalog/prompt/parent, archive budget/rules/merge)");
  }

  /* ================================================================
   * B4 engine.ts
   * ============================================================== */
  {
    await seed.ensureReady();
    let demoProvider = repo.listProviders().find((item) => item.kind === "demo");
    assert.ok(demoProvider, "seed 应准备好离线演示 Provider");
    const demoProviderName = demoProvider.name;

    // ---- resolveTarget / mergeContextConfig ----
    const chatTarget = engine.resolveTarget("chat");
    assert.equal(chatTarget.role, "chat");
    assert.equal(chatTarget.provider.id, demoProvider.id);
    assert.equal(chatTarget.provider.kind, "demo");
    assert.equal(chatTarget.model, "yanfield-demo");
    assert.equal(chatTarget.thinkingLevel, undefined);
    const proseTarget = engine.resolveTarget("prose");
    assert.equal(proseTarget.role, "prose");
    assert.equal(proseTarget.provider.id, demoProvider.id);
    assert.equal(proseTarget.model, "yanfield-demo", "旧通路 prose 与 chat 共用 chat 槽位模型");

    repo.saveSettings({ models: { chat: { providerId: demoProvider.id, model: "ghost-model" }, prose: { providerId: demoProvider.id, model: "yanfield-demo-prose" } } });
    assert.equal(engine.resolveTarget("chat").model, "yanfield-demo", "未知模型回落到 Provider 首个模型");
    repo.saveSettings({ models: { chat: { providerId: "prov_missing", model: "ghost-model" }, prose: { providerId: demoProvider.id, model: "yanfield-demo-prose" } } });
    const fallbackTarget = engine.resolveTarget("chat");
    assert.equal(fallbackTarget.provider.id, demoProvider.id, "未知 providerId 回落到演示 Provider");
    assert.equal(fallbackTarget.model, "yanfield-demo");
    repo.saveSettings({ models: { chat: { providerId: demoProvider.id, model: "yanfield-demo" }, prose: { providerId: demoProvider.id, model: "yanfield-demo-prose" } } });

    const defaults = repo.getSettings().defaultContext;
    const mergedConfig = engine.mergeContextConfig({ includeArchives: false, maxTokens: 321 });
    assert.equal(mergedConfig.includeArchives, false);
    assert.equal(mergedConfig.maxTokens, 321);
    assert.equal(mergedConfig.includeNovelOutline, defaults.includeNovelOutline);
    assert.equal(mergedConfig.contextBudget, defaults.contextBudget);
    assert.deepEqual(engine.mergeContextConfig(), defaults);

    // 无 Provider 时给出明确 400 错误；测完恢复演示 Provider
    repo.deleteProvider(demoProvider.id);
    assert.throws(
      () => engine.resolveTarget("chat"),
      (error) => error?.status === 400 && /还没有可用的 AI 模型/.test(error.message),
      "没有 Provider 且没有可用档位时必须给出明确说明",
    );
    demoProvider = repo.createProvider({
      name: demoProviderName,
      kind: "demo",
      baseUrl: "",
      apiKey: "",
      models: [
        { id: "yanfield-demo", label: "易书演示模型（离线，无需 Key）" },
        { id: "yanfield-demo-prose", label: "易书演示模型 · 正文" },
      ],
      enabled: true,
    });
    repo.saveSettings({ models: { chat: { providerId: demoProvider.id, model: "yanfield-demo" }, prose: { providerId: demoProvider.id, model: "yanfield-demo-prose" } } });
    assert.equal(engine.resolveTarget("chat").provider.id, demoProvider.id);

    // ---- runTaskStream ----
    const taskNovel = repo.createNovel({ title: "更漏亭验收", genre: "古风悬疑", synopsis: "更夫听见早一步的梆子。" });
    const taskChapter = repo.createChapter(taskNovel.id, {
      title: "第一章 三更梆子", content: "<p>陆知白在更漏亭前停住脚步，听见亭内早响了一声梆子。</p>",
    });
    repo.saveBlueprint(taskChapter.id, { goal: "让陆知白发现早一步的梆子", pov: "陆知白" });
    const continueEvents = await collect(engine.runTaskStream({
      novelId: taskNovel.id,
      chapterId: taskChapter.id,
      feature: "continue",
      message: "继续写",
      instruction: "继续写",
      targetWords: 300,
      context: { ...types.DEFAULT_CONTEXT_CONFIG, contextBudget: 0 },
    }));
    assert.equal(continueEvents[0].type, "meta");
    assert.equal(continueEvents[0].feature, "continue");
    assert.equal(continueEvents[0].provider, demoProviderName);
    assert.equal(continueEvents[0].model, "yanfield-demo");
    assert.ok(continueEvents[0].runId);
    const continueText = continueEvents.filter((event) => event.type === "delta").map((event) => event.text).join("");
    assert.ok(continueText.length > 20);
    const continueAction = continueEvents.find((event) => event.type === "action").action;
    assert.equal(continueAction.type, "append");
    assert.equal(continueAction.label, "在文末续写");
    assert.equal(continueAction.applied, false);
    assert.equal(continueAction.payload.text, continueText);
    assert.ok(continueAction.payload.html.startsWith("<p>"));
    assert.deepEqual(continueEvents.at(-1).type, "done");
    const taskUsage = continueEvents.at(-1).usage;
    assert.ok(taskUsage.promptTokens > 0);
    assert.ok(taskUsage.completionTokens > 0);
    assert.equal(taskUsage.totalTokens, taskUsage.promptTokens + taskUsage.completionTokens);
    assert.ok(taskUsage.latencyMs >= 0);
    assert.ok(continueEvents.findIndex((event) => event.type === "action") < continueEvents.length - 1, "action 必须早于 done");

    const polishEvents = await collect(engine.runTaskStream({
      novelId: taskNovel.id,
      chapterId: taskChapter.id,
      feature: "polish",
      message: "润色一下",
      selection: "  陆知白在更漏亭前停住脚步。  ",
      context: { ...types.DEFAULT_CONTEXT_CONFIG, contextBudget: 0 },
    }));
    const polishAction = polishEvents.find((event) => event.type === "action").action;
    assert.equal(polishAction.type, "replace-selection");
    assert.equal(polishAction.label, "替换选中片段");
    assert.equal(polishAction.payload.original, "陆知白在更漏亭前停住脚步。");

    const diagnoseEvents = await collect(engine.runTaskStream({
      novelId: taskNovel.id, chapterId: taskChapter.id, feature: "diagnose", message: "检查本章",
      context: { ...types.DEFAULT_CONTEXT_CONFIG, contextBudget: 0 },
    }));
    assert.equal(diagnoseEvents.some((event) => event.type === "action"), false, "体检类任务不产出正文动作");
    assert.equal(diagnoseEvents.at(-1).type, "done");

    const otherNovel = repo.createNovel({ title: "另一部书" });
    const otherChapter = repo.createChapter(otherNovel.id, { title: "别的章", content: "<p>别处。</p>" });
    const wrongChapterEvents = await collect(engine.runTaskStream({
      novelId: taskNovel.id, chapterId: otherChapter.id, feature: "continue", message: "写",
    }));
    assert.deepEqual(
      wrongChapterEvents.filter((event) => event.type !== "meta").map((event) => [event.type, event.message, event.code]),
      [["error", "章节不属于该作品", "request"]],
    );

    // ---- runChatStream ----
    const chatChapter = repo.createChapter(taskNovel.id, {
      title: "第二章 不亮的灯", content: "<p>九巷第七户的灯没有亮。</p>", orderIndex: 10,
    });
    const chatSession = repo.createChatSession(taskNovel.id, { agentId: "supervisor", chapterId: chatChapter.id, mode: "chat", title: "测试会话" });
    const chatEvents = await collect(engine.runChatStream({
      novelId: taskNovel.id,
      sessionId: chatSession.id,
      chapterId: chatChapter.id,
      agentId: "supervisor",
      message: "帮我想想这一章怎么改",
      context: { ...types.DEFAULT_CONTEXT_CONFIG, contextBudget: 0 },
      locale: "zh",
    }));
    assert.equal(chatEvents[0].type, "meta");
    assert.equal(chatEvents[0].feature, "chat");
    assert.equal(chatEvents[0].provider, demoProviderName);
    assert.equal(chatEvents[0].model, "yanfield-demo");
    const chatText = chatEvents.filter((event) => event.type === "delta").map((event) => event.text).join("");
    assert.ok(chatText.length > 20);
    const chatDone = chatEvents.at(-1);
    assert.equal(chatDone.type, "done");
    assert.ok(chatDone.messageId);
    assert.ok(chatDone.usage.promptTokens > 0 && chatDone.usage.completionTokens > 0);
    assert.equal(chatDone.usage.totalTokens, chatDone.usage.promptTokens + chatDone.usage.completionTokens);
    const chatHistory = repo.listChatHistoryPage(chatSession.id, 10);
    assert.equal(chatHistory.items.length, 2);
    assert.equal(chatHistory.items[0].role, "user");
    assert.equal(chatHistory.items[0].content, "帮我想想这一章怎么改");
    assert.equal(chatHistory.items[1].role, "assistant");
    assert.equal(chatHistory.items[1].id, chatDone.messageId);
    assert.equal(chatHistory.items[1].content, chatText);
    assert.equal(chatHistory.items[1].status, "complete");
    assert.equal(chatHistory.items[1].provider, demoProviderName);
    assert.equal(chatHistory.items[1].model, "yanfield-demo");
    assert.deepEqual(chatHistory.items[1].actions, []);
    assert.equal(chatHistory.items[1].usage.totalTokens, chatDone.usage.totalTokens);
    const latestLog = repo.listAiLogs(1)[0];
    assert.equal(latestLog.feature, "chat");
    assert.equal(latestLog.novelId, taskNovel.id);
    assert.equal(latestLog.provider, demoProviderName);
    assert.equal(latestLog.model, "yanfield-demo");
    assert.equal(latestLog.status, "ok");
    assert.equal(latestLog.promptTokens, chatDone.usage.promptTokens);
    assert.equal(latestLog.completionTokens, chatDone.usage.completionTokens);

    // 会话校验
    const missingSessionEvents = await collect(engine.runChatStream({ novelId: taskNovel.id, sessionId: "sess_missing", message: "hi" }));
    assert.deepEqual(missingSessionEvents.map((event) => [event.type, event.message, event.code]), [["error", "会话不存在", "request"]]);
    const foreignSession = repo.createChatSession(otherNovel.id, { agentId: "supervisor", mode: "chat", title: "别书会话" });
    const foreignSessionEvents = await collect(engine.runChatStream({ novelId: taskNovel.id, sessionId: foreignSession.id, message: "hi" }));
    assert.deepEqual(foreignSessionEvents.map((event) => [event.type, event.message, event.code]), [["error", "会话不属于该作品", "request"]]);
    const wrongChatChapterEvents = await collect(engine.runChatStream({ novelId: taskNovel.id, chapterId: otherChapter.id, message: "hi" }));
    assert.deepEqual(wrongChatChapterEvents.map((event) => [event.type, event.message, event.code]), [["error", "章节不属于该作品", "request"]]);

    // 多智能体协作模式
    const collabSession = repo.createChatSession(taskNovel.id, { agentId: "supervisor", chapterId: chatChapter.id, mode: "collaborate", title: "协作会话" });
    const collabEvents = await collect(engine.runChatStream({
      novelId: taskNovel.id, sessionId: collabSession.id, chapterId: chatChapter.id, message: "续写这一章", mode: "collaborate",
      context: { ...types.DEFAULT_CONTEXT_CONFIG, contextBudget: 0 }, locale: "zh",
    }));
    assert.equal(collabEvents[0].type, "meta");
    assert.ok(collabEvents.some((event) => event.type === "reasoning" && event.text.startsWith("【协作计划】\n")), "协作模式必须先产出计划");
    assert.ok(collabEvents.some((event) => event.type === "delta" && event.text.length > 0));
    assert.equal(collabEvents.at(-1).type, "done");
    assert.ok(collabEvents.at(-1).usage.promptTokens > 0);
    assert.ok(collabEvents.at(-1).usage.completionTokens > 0);

    // ---- runCodexStream ----
    const codexEvents = await collect(engine.runCodexStream({
      novelId: taskNovel.id,
      message: "新建设定：青石巷",
      history: [{ role: "user", content: "上一轮整理" }],
      draft: [],
      contextText: "  青石巷在更楼东侧。  ",
    }));
    assert.equal(codexEvents[0].type, "meta");
    assert.equal(codexEvents[0].feature, "custom");
    assert.equal(codexEvents[0].provider, demoProviderName);
    assert.equal(codexEvents[0].model, "yanfield-demo");
    const codexText = codexEvents.filter((event) => event.type === "delta").map((event) => event.text).join("");
    const codexParsed = JSON.parse(codexText);
    assert.equal(typeof codexParsed.message, "string");
    assert.ok(Array.isArray(codexParsed.items) && codexParsed.items.length >= 1);
    assert.ok(typeof codexParsed.items[0].title === "string" && codexParsed.items[0].title.length > 0);
    assert.equal(codexEvents.at(-1).type, "done");
    assert.ok(codexEvents.at(-1).usage.totalTokens > 0);

    const codexMissingNovel = await collect(engine.runCodexStream({ novelId: "nov_missing", message: "整理" }));
    assert.deepEqual(codexMissingNovel.map((event) => [event.type, event.message, event.code]), [["error", "作品不存在", "request"]]);

    // ---- runArchiveExtract ----
    const extractNovel = repo.createNovel({ title: "档案抽取验收", genre: "古风悬疑" });
    const extractChapter = repo.createChapter(extractNovel.id, {
      title: "第一章 三更梆子",
      content: "<p>陆知白在更漏亭前停住脚步，听见亭内早响了一声梆子。</p>",
    });
    repo.createCharacter(extractNovel.id, { name: "陆知白", currentState: "握着梆子" });
    repo.createWorld(extractNovel.id, { title: "更漏亭" });
    repo.createForeshadow(extractNovel.id, { title: "早一步的梆子", status: "planted" });

    const plainContent = "陆知白在更漏亭前停住脚步，听见亭内早响了一声梆子。";
    const extractEvents = await collect(engine.runArchiveExtract({ novelId: extractNovel.id, chapterId: extractChapter.id }));
    assert.equal(extractEvents[0].type, "meta");
    assert.equal(extractEvents[0].feature, "archive-extract");
    assert.equal(extractEvents[0].provider, demoProviderName);
    assert.equal(extractEvents[0].model, "yanfield-demo");
    const extractedText = extractEvents.filter((event) => event.type === "delta").map((event) => event.text).join("");
    assert.equal(JSON.parse(extractedText).chapterSummary, plainContent);
    const saveAction = extractEvents.find((event) => event.type === "action").action;
    assert.equal(saveAction.type, "save-archive");
    assert.equal(saveAction.applied, true);
    assert.ok(saveAction.appliedAt);
    assert.equal(saveAction.payload.archive.chapterTitle, "第一章 三更梆子");
    assert.equal(saveAction.payload.archive.chapterSummary, plainContent);
    assert.equal(saveAction.payload.archive.generatedBy, "ai");
    assert.equal(saveAction.payload.archive.status, "fresh");
    assert.equal(saveAction.payload.archive.model, "yanfield-demo");
    assert.equal(saveAction.payload.preservedManual, false);
    assert.equal(saveAction.payload.newConflicts, 0);
    assert.equal(saveAction.payload.memoryEngineActive, false);
    assert.equal(saveAction.payload.legacyOnly, false);
    assert.equal(saveAction.payload.archive.characterStates[0].name, "陆知白");
    assert.equal(saveAction.payload.archive.characterStates[0].state, "握着梆子");
    assert.equal(saveAction.payload.archive.settingStates[0].title, "更漏亭");
    assert.equal(saveAction.payload.archive.foreshadows[0].title, "早一步的梆子");
    assert.equal(extractEvents.at(-1).type, "done");
    assert.ok(extractEvents.at(-1).usage.totalTokens > 0);
    const storedArchive = repo.getArchiveByChapter(extractChapter.id);
    assert.ok(storedArchive);
    assert.equal(storedArchive.chapterSummary, plainContent);
    assert.equal(storedArchive.generatedBy, "ai");

    // 作者手改档案保护
    repo.upsertArchive({
      novelId: extractNovel.id,
      chapterId: extractChapter.id,
      chapterTitle: "第一章 三更梆子",
      chapterSummary: "作者手改的摘要",
      characterStates: [{ name: "陆知白", state: "作者手改状态", changes: "" }],
      settingStates: [], ledger: [], timeline: [], foreshadows: [], conflicts: [],
      status: "fresh", sourceWordCount: extractChapter.wordCount, generatedBy: "manual", model: "manual-test",
    });
    const manualExtractEvents = await collect(engine.runArchiveExtract({ novelId: extractNovel.id, chapterId: extractChapter.id }));
    const manualSave = manualExtractEvents.find((event) => event.type === "action").action;
    assert.equal(manualSave.payload.preservedManual, true);
    assert.equal(manualSave.payload.archive.chapterSummary, "作者手改的摘要");
    assert.equal(manualSave.payload.archive.characterStates[0].state, "作者手改状态");
    assert.equal(manualSave.payload.archive.characterStates[0].changes, "本章首次主动采取行动");
    assert.equal(manualSave.payload.archive.generatedBy, "manual");
    assert.equal(repo.getArchiveByChapter(extractChapter.id).generatedBy, "manual");

    // 空正文
    const emptyChapter = repo.createChapter(extractNovel.id, { title: "空章", content: "<p>  </p>" });
    const emptyEvents = await collect(engine.runArchiveExtract({ novelId: extractNovel.id, chapterId: emptyChapter.id }));
    assert.equal(emptyEvents[0].type, "meta");
    assert.deepEqual(emptyEvents.slice(1).map((event) => [event.type, event.message, event.code]), [["error", "本章还没有正文，无法抽取档案。", "empty"]]);

    // 章节不存在 / 不属于该作品
    await assert.rejects(
      async () => {
        for await (const _event of engine.runArchiveExtract({ novelId: extractNovel.id, chapterId: "ch_missing" })) {
          /* consume */
        }
      },
      (error) => error?.status === 404 && /章节不存在/.test(error.message),
    );
    await assert.rejects(
      async () => {
        for await (const _event of engine.runArchiveExtract({ novelId: taskNovel.id, chapterId: extractChapter.id })) {
          /* consume */
        }
      },
      (error) => error?.status === 404 && /章节不存在/.test(error.message),
    );

    console.log("[cr3b] B4 passed (resolveTarget/mergeContextConfig, task/chat/codex/archive streams, DB persistence & errors)");
  }

  console.log("[cr3b] ALL GROUPS PASSED");
} finally {
  try {
    if (typeof db?.closeDatabase === "function") db.closeDatabase();
  } catch {
    /* 清理失败不掩盖断言错误 */
  }
  fs.rmSync(dir, { recursive: true, force: true });
}
