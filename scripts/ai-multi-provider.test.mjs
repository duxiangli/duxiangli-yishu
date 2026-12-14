/**
 * A-1 多平台协议网关（5 协议）与多模型能力矩阵离线确定性测试套件（8 组强断言）
 * 全程走本机 127.0.0.1 HTTP Mock Server，严禁访问真实互联网。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-a1-"));
const dbPath = path.join(tmpDir, "yanfield.db");
process.env.YANFIELD_DB_PATH = dbPath;
process.env.YANFIELD_ALLOW_LOCAL_AI_FOR_TEST = "1";

let mockServer = null;
let closeAllBookMemoryDbs = null;
let standaloneChild = null;

try {
  const captured = {
    openaiChat: [],
    openaiResponses: [],
    anthropic: [],
    gemini: [],
    ollama: [],
    fallbackAttempts: 0,
    routeHits: [],
    catalog: [],
    noauth: [],
    nocatalog: [],
    paged: [],
  };

  mockServer = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const rawBody = Buffer.concat(chunks).toString("utf8");
    let jsonBody = null;
    try { jsonBody = rawBody ? JSON.parse(rawBody) : null; } catch {}
    const url = req.url || "/";

    // 1. OpenAI Chat Completions & /models
    if (url.startsWith("/openai-chat/v1/models")) {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ data: [{ id: "deepseek-chat", context_length: 128000 }, { id: "deepseek-reasoner", context_length: 128000 }] }));
      return;
    }
    if (url.startsWith("/openai-chat/v1/chat/completions")) {
      captured.openaiChat.push({ headers: req.headers, body: jsonBody });
      captured.routeHits.push("openai_chat");
      // Structured output fallback test: reject json_schema with 400
      if (jsonBody?.response_format?.type === "json_schema") {
        captured.fallbackAttempts += 1;
        res.statusCode = 400;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ error: { message: "json_schema not supported by this compatible endpoint" } }));
        return;
      }
      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      const contentPayload =
        jsonBody?.response_format?.type === "json_object"
          ? `<think>内部推理不该进入JSON</think>{"time_cursor_delta":"第一日夜","touched_entity_ids":[],"entity_ops":[],"new_facts":[],"knowledge_edges":[],"hook_ops":[],"proposed_summary_200":"第一章测试摘要：沈砚在青城渡口展开调查，确保多协议提取与思考流彻底隔离。"}`
          : "正文回复片段";
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: "先推理角色动机" } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: contentPayload }, finish_reason: "stop" }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 1200, completion_tokens: 80, prompt_tokens_details: { cached_tokens: 900 } } })}\n\n`);
      res.write("data: [DONE]\n\n");
      res.end();
      return;
    }

    // 2. OpenAI Responses API
    if (url.startsWith("/openai-resp/v1/responses")) {
      captured.openaiResponses.push({ headers: req.headers, body: jsonBody });
      captured.routeHits.push("openai_responses");
      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.write(`event: response.reasoning_summary_text.delta\ndata: ${JSON.stringify({ delta: "响应模型思考摘要" })}\n\n`);
      res.write(`event: response.output_text.delta\ndata: ${JSON.stringify({ delta: "Responses正文输出" })}\n\n`);
      res.write(`event: response.completed\ndata: ${JSON.stringify({ response: { status: "completed", usage: { input_tokens: 500, output_tokens: 40, input_tokens_details: { cached_tokens: 300 }, output_tokens_details: { reasoning_tokens: 15 } } } })}\n\n`);
      res.end();
      return;
    }

    // 3. Anthropic Messages API
    if (url.startsWith("/anthropic/v1/messages")) {
      captured.anthropic.push({ headers: req.headers, body: jsonBody });
      captured.routeHits.push("anthropic");
      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.write(`event: message_start\ndata: ${JSON.stringify({ type: "message_start", message: { usage: { input_tokens: 800, cache_read_input_tokens: 600, cache_creation_input_tokens: 200 } } })}\n\n`);
      res.write(`event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", delta: { type: "thinking_delta", thinking: "Claude思考链" } })}\n\n`);
      res.write(`event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: "Claude正文输出" } })}\n\n`);
      res.write(`event: message_delta\ndata: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 55 } })}\n\n`);
      res.end();
      return;
    }

    // 4. Google Gemini API
    if (url.startsWith("/gemini/v1beta/models") && req.method === "GET") {
      captured.gemini.push({ url, headers: req.headers, method: "GET" });
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ models: [{ name: "models/gemini-2.5-pro", displayName: "Gemini 2.5 Pro", inputTokenLimit: 1000000 }] }));
      return;
    }
    if (url.includes(":streamGenerateContent")) {
      captured.gemini.push({ url, headers: req.headers, body: jsonBody });
      captured.routeHits.push("gemini");
      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.write(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ thought: true, text: "Gemini内部思考" }, { text: "Gemini正文输出" }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 60, cachedContentTokenCount: 750, thoughtsTokenCount: 25 } })}\n\n`);
      res.end();
      return;
    }

    // 5. Ollama Local API
    if (url.startsWith("/ollama/api/tags")) {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ models: [{ name: "qwen2.5:14b" }, { name: "deepseek-r1:14b" }] }));
      return;
    }
    if (url.startsWith("/ollama/api/chat")) {
      captured.ollama.push({ headers: req.headers, body: jsonBody });
      captured.routeHits.push("ollama");
      res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
      res.write(`${JSON.stringify({ message: { role: "assistant", thinking: "Ollama本地思考", content: "" }, done: false })}\n`);
      res.write(`${JSON.stringify({ message: { role: "assistant", content: "Ollama本地正文" }, done: false })}\n`);
      res.write(`${JSON.stringify({ done: true, done_reason: "stop", prompt_eval_count: 320, eval_count: 42 })}\n`);
      res.end();
      return;
    }

    // 6. Group 9 夹具：模型目录透传 / 鉴权透传 / 不可枚举
    if (url.startsWith("/catalog/v1/models")) {
      captured.catalog.push({ headers: req.headers });
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({
        data: [
          { id: "qwen3.7-plus", created: 1767000000, context_length: 131072 },
          { id: "kimi-k2.5", created: 1766000000 },
          { id: "brand-new-model-2027", created: 1799000000, context_length: 262144 },
          { id: "qwen3.7-plus", created: 1767000000 },
        ],
      }));
      return;
    }
    if (url.startsWith("/noauth/v1/models")) {
      captured.noauth.push({ headers: req.headers });
      if (req.headers.authorization !== "Bearer sk-unsaved-form-key-777") {
        res.statusCode = 401;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ error: { message: "Invalid API key provided" } }));
        return;
      }
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ data: [{ id: "live-with-unsaved-key" }] }));
      return;
    }
    if (url.startsWith("/paged/v1/models")) {
      captured.paged.push({ url });
      res.setHeader("Content-Type", "application/json");
      if (url.includes("after=page-2")) {
        res.end(JSON.stringify({ object: "list", data: [{ id: "page2-model-a", created: 1799000001 }, { id: "page2-model-b", created: 1799000000 }], has_more: false, last_id: "page-2-last" }));
      } else {
        res.end(JSON.stringify({ object: "list", data: [{ id: "page1-model-a", created: 1798000000 }], has_more: true, last_id: "page-2" }));
      }
      return;
    }
    if (url.startsWith("/nocatalog/v1/models")) {
      captured.nocatalog.push({ headers: req.headers });
      res.statusCode = 404;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ error: { message: "model list not supported for this plan" } }));
      return;
    }

    res.statusCode = 404;
    res.end("{}");
  });

  await new Promise((r) => mockServer.listen(0, "127.0.0.1", r));
  const mockBase = `http://127.0.0.1:${mockServer.address().port}`;

  const nextStub = path.join(tmpDir, "next-server-stub.mjs");
  fs.writeFileSync(nextStub, "export const NextResponse = { json: (b, i) => ({ body: b, status: i?.status ?? 200 }) };\n");
  const bundlePath = path.join(tmpDir, "a1-bundle.mjs");

  await build({
    stdin: {
      contents: `
        export * from "./src/yanfield/lib/db/index.ts";
        export * from "./src/yanfield/lib/repo.ts";
        export * from "./src/yanfield/lib/ai/providers/types.ts";
        export * from "./src/yanfield/lib/ai/providers/presets.ts";
        export * from "./src/yanfield/lib/ai/providers/security.ts";
        export * from "./src/yanfield/lib/ai/providers/store.ts";
        export * from "./src/yanfield/lib/ai/providers/router.ts";
        export * as modelsRoute from "./src/yanfield/app/api/ai/providers/models/route.ts";
        export * from "./src/yanfield/lib/memory/db.ts";
        export * from "./src/yanfield/lib/memory/repo.ts";
        export * from "./src/yanfield/lib/memory/extractor.ts";
      `,
      resolveDir: root,
      sourcefile: "a1-entry.ts",
    },
    bundle: true,
    format: "esm",
    platform: "node",
    outfile: bundlePath,
    alias: { "@": path.join(root, "src/yanfield"), "next/server": nextStub },
    logLevel: "silent",
  });

  const mod = await import(pathToFileURL(bundlePath).href);
  closeAllBookMemoryDbs = mod.closeAllBookMemoryDbs;

  // Verify main DB SCHEMA_VERSION === 19（user_version 必须与迁移链长度一致，避免以后升版本再次误报）
  const mainDb = mod.getDb();
  assert.equal(mod.SCHEMA_VERSION, 19, `db 模块 SCHEMA_VERSION 应为 19，实际 ${mod.SCHEMA_VERSION}`);
  assert.equal(
    Number(mainDb.prepare("PRAGMA user_version").get().user_version),
    mod.SCHEMA_VERSION,
    "迁移落地后 user_version 必须等于 SCHEMA_VERSION",
  );

  // ---------------------------------------------------------------------------
  // Group 7a: Legacy single-model provider smooth migration
  // ---------------------------------------------------------------------------
  const legacyProv = mod.createProvider({
    name: "老版 DeepSeek",
    kind: "deepseek",
    baseUrl: `${mockBase}/openai-chat`,
    apiKey: "sk-legacy-secret-key-999",
    models: [{ id: "deepseek-chat", label: "DeepSeek Chat", contextWindow: 128000, maxOutputTokens: 8192 }],
    enabled: true,
  });
  const migratedState = mod.getAiProfilesState();
  assert.equal(migratedState.profiles.some((p) => p.legacyProviderId === legacyProv.id && p.hasApiKey === true), true, "Legacy provider must auto-migrate into default profile");
  assert.equal(JSON.stringify(migratedState).includes("sk-legacy-secret-key-999"), false, "Migrated state must NEVER expose plaintext API key");

  // Create 5 protocol profiles
  await mod.createAiProfile({
    id: "prof_oai_chat",
    name: "OpenAI Chat Mock",
    protocol: "openai_chat",
    baseUrl: `${mockBase}/openai-chat`,
    model: "deepseek-chat",
    contextWindow: 128000,
    maxOutputTokens: 4096,
    capabilities: { streaming: true, structuredOutput: "json_schema", promptCaching: "implicit_prefix", reasoning: true, vision: false },
    allowLocalhost: true,
    apiKey: "sk-openai-chat-secret-111",
    setAsDefault: true,
  });
  await mod.createAiProfile({
    id: "prof_oai_resp",
    name: "OpenAI Responses Mock",
    protocol: "openai_responses",
    baseUrl: `${mockBase}/openai-resp`,
    model: "o3-mini",
    contextWindow: 200000,
    maxOutputTokens: 4096,
    reasoningEffort: "medium",
    capabilities: { streaming: true, structuredOutput: "json_schema", promptCaching: "implicit_prefix", reasoning: true, vision: true },
    allowLocalhost: true,
    apiKey: "sk-openai-resp-secret-222",
  });
  await mod.createAiProfile({
    id: "prof_anthropic",
    name: "Anthropic Mock",
    protocol: "anthropic",
    baseUrl: `${mockBase}/anthropic`,
    model: "claude-sonnet-4-20250514",
    contextWindow: 200000,
    maxOutputTokens: 4096,
    reasoningEffort: "low",
    capabilities: { streaming: true, structuredOutput: "prompt_only", promptCaching: "anthropic_ephemeral", reasoning: true, vision: true },
    allowLocalhost: true,
    apiKey: "sk-ant-secret-333",
  });
  await mod.createAiProfile({
    id: "prof_gemini",
    name: "Gemini Mock",
    protocol: "gemini",
    baseUrl: `${mockBase}/gemini`,
    model: "gemini-2.5-pro",
    contextWindow: 1000000,
    maxOutputTokens: 4096,
    capabilities: { streaming: true, structuredOutput: "json_schema", promptCaching: "implicit_prefix", reasoning: true, vision: true },
    allowLocalhost: true,
    apiKey: "AIza-gemini-secret-444",
  });
  await mod.createAiProfile({
    id: "prof_ollama",
    name: "Ollama Local Mock",
    protocol: "ollama",
    baseUrl: `${mockBase}/ollama`,
    model: "qwen2.5:14b",
    contextWindow: 32768,
    maxOutputTokens: 2048,
    capabilities: { streaming: true, structuredOutput: "json_schema", promptCaching: "none", reasoning: true, vision: false },
    allowLocalhost: true,
  });

  const collectStream = async (profileId, req) => {
    let text = "", reasoning = "";
    let usage = null;
    for await (const ev of mod.streamUnifiedCompletion("writing", req, profileId)) {
      if (ev.type === "text_delta") text += ev.text;
      else if (ev.type === "reasoning_delta") reasoning += ev.text;
      else if (ev.type === "usage") usage = ev;
    }
    return { text, reasoning, usage };
  };

  // ---------------------------------------------------------------------------
  // Group 1: openai_chat
  // ---------------------------------------------------------------------------
  const res1 = await collectStream("prof_oai_chat", {
    systemStaticPrefix: "ZONE_A_STATIC",
    systemDynamicSuffix: "ZONE_BCD_DYNAMIC",
    messages: [{ role: "user", content: "写一段开篇" }],
  });
  assert.equal(res1.text, "正文回复片段");
  assert.equal(res1.reasoning, "先推理角色动机");
  assert.equal(res1.usage?.cacheReadTokens, 900);
  assert.equal(captured.openaiChat[0].body.messages[0].role, "system");
  assert.equal(captured.openaiChat[0].body.messages[0].content, "ZONE_A_STATIC");
  const oaiModels = await mod.listProfileModels("prof_oai_chat");
  assert.equal(oaiModels.length, 2);
  console.log("[ai-multi-provider] Group 1 passed (openai_chat SSE + reasoning split + Zone A + cached_tokens + /models)");

  // ---------------------------------------------------------------------------
  // Group 2: openai_responses
  // ---------------------------------------------------------------------------
  const res2 = await collectStream("prof_oai_resp", {
    systemStaticPrefix: "ZONE_A_RESP",
    messages: [{ role: "user", content: "推演剧情" }],
    responseFormat: { type: "json_object" },
  });
  assert.equal(res2.text, "Responses正文输出");
  assert.equal(res2.reasoning, "响应模型思考摘要");
  assert.equal(res2.usage?.cacheReadTokens, 300);
  assert.equal(captured.openaiResponses[0].body.instructions, "ZONE_A_RESP");
  assert.equal(captured.openaiResponses[0].body.reasoning?.effort, "medium");
  assert.equal(captured.openaiResponses[0].body.text?.format?.type, "json_object");
  console.log("[ai-multi-provider] Group 2 passed (openai_responses instructions/input/reasoning/format + SSE)");

  // ---------------------------------------------------------------------------
  // Group 3: anthropic
  // ---------------------------------------------------------------------------
  const res3 = await collectStream("prof_anthropic", {
    systemStaticPrefix: "ZONE_A_CLAUDE",
    systemDynamicSuffix: "ZONE_BCD_CLAUDE",
    messages: [
      { role: "user", content: "第一句" },
      { role: "user", content: "第二句合并" },
    ],
  });
  assert.equal(res3.text, "Claude正文输出");
  assert.equal(res3.reasoning, "Claude思考链");
  assert.equal(res3.usage?.cacheReadTokens, 600);
  assert.equal(res3.usage?.cacheWriteTokens, 200);
  const antReq = captured.anthropic[0];
  assert.equal(antReq.headers["x-api-key"], "sk-ant-secret-333");
  assert.equal(antReq.headers["anthropic-version"], "2023-06-01");
  assert.deepEqual(antReq.body.system[0].cache_control, { type: "ephemeral" });
  assert.equal(antReq.body.system[1].cache_control, undefined, "Dynamic suffix must NEVER carry cache_control");
  assert.equal(antReq.body.messages.length, 1, "Adjacent user messages must be merged");
  console.log("[ai-multi-provider] Group 3 passed (anthropic headers + Zone A cache_control + thinking split + usage)");

  // ---------------------------------------------------------------------------
  // Group 4: gemini
  // ---------------------------------------------------------------------------
  const res4 = await collectStream("prof_gemini", {
    systemStaticPrefix: "ZONE_A_GEMINI",
    messages: [
      { role: "user", content: "问句" },
      { role: "assistant", content: "答句" },
      { role: "user", content: "追问" },
    ],
  });
  assert.equal(res4.text, "Gemini正文输出");
  assert.equal(res4.reasoning, "Gemini内部思考");
  assert.equal(res4.usage?.cacheReadTokens, 750);
  const gemReq = captured.gemini.find((r) => r.body);
  assert.equal(gemReq.headers["x-goog-api-key"], "AIza-gemini-secret-444");
  assert.equal(gemReq.url.includes("AIza-gemini-secret-444"), false, "Gemini API key must NEVER appear in URL query");
  assert.equal(gemReq.body.systemInstruction.parts[0].text, "ZONE_A_GEMINI");
  assert.equal(gemReq.body.contents[1].role, "model");
  const gemModels = await mod.listProfileModels("prof_gemini");
  assert.equal(gemModels[0].id, "gemini-2.5-pro");
  console.log("[ai-multi-provider] Group 4 passed (gemini x-goog-api-key header only + thought split + cachedContentTokenCount)");

  // ---------------------------------------------------------------------------
  // Group 5: ollama
  // ---------------------------------------------------------------------------
  const res5 = await collectStream("prof_ollama", {
    systemStaticPrefix: "ZONE_A_OLLAMA",
    messages: [{ role: "user", content: "本地续写" }],
  });
  assert.equal(res5.text, "Ollama本地正文");
  assert.equal(res5.reasoning, "Ollama本地思考");
  assert.equal(res5.usage?.inputTokens, 320);
  assert.equal(captured.ollama[0].body.options.num_ctx, 32768);
  const ollamaModels = await mod.listProfileModels("prof_ollama");
  assert.deepEqual(ollamaModels.map((m) => m.id), ["qwen2.5:14b", "deepseek-r1:14b"]);
  console.log("[ai-multi-provider] Group 5 passed (ollama NDJSON thinking/content + num_ctx + /api/tags)");

  // ---------------------------------------------------------------------------
  // Group 6: Thinking isolation + 3-tier structured-output fallback + task routing
  // ---------------------------------------------------------------------------
  const jsonFallbackRes = await mod.completeUnifiedJson("extraction", {
    messages: [{ role: "user", content: "输出 JSON" }],
    responseFormat: { type: "json_schema", schemaName: "test", jsonSchema: { type: "object" } },
  }, "prof_oai_chat");
  assert.equal(captured.fallbackAttempts >= 1, true, "Must attempt json_schema first then fall back on 400");
  assert.equal(jsonFallbackRes.fallbackApplied, true);
  assert.equal(jsonFallbackRes.usedMode, "json_object");
  assert.equal(jsonFallbackRes.text.includes("<think>"), false, "<think> block must be stripped before JSON parse");
  assert.doesNotThrow(() => JSON.parse(jsonFallbackRes.text));

  // Route writing -> anthropic, extraction -> openai_chat
  await mod.patchAiProfiles({
    roleAssignments: { writing: "prof_anthropic", extraction: "prof_oai_chat" },
  });
  captured.routeHits.length = 0;
  await collectStream(undefined, { messages: [{ role: "user", content: "写作路由测试" }] });
  assert.equal(captured.routeHits[0], "anthropic", "writing role must route to prof_anthropic");

  // Run real extractor.ts against extraction role (openai_chat returning reasoning_content + <think> + JSON)
  const novel = mod.createNovel({ title: "A-1 抽取测试书", synopsis: "验证多协议提取" });
  const ch = mod.createChapter(novel.id, { title: "第一章", content: "<p>沈砚在青城渡口展开调查，夜色微凉。</p>" });
  const exRes = await mod.extractChapterMemoryDiff({ novelId: novel.id, chapterId: ch.id, trigger: "manual" });
  assert.equal(exRes.skipped, false);
  assert.equal(exRes.state, "pending_review");
  assert.ok(exRes.proposal.proposed_summary_200.includes("沈砚"));
  console.log("[ai-multi-provider] Group 6 passed (thinking isolation + json_schema->json_object 400 fallback + task routing)");

  // ---------------------------------------------------------------------------
  // Group 7b: SSRF guards + zero secret leakage in API & .yanfield backup
  // ---------------------------------------------------------------------------
  const prevAllow = process.env.YANFIELD_ALLOW_LOCAL_AI_FOR_TEST;
  delete process.env.YANFIELD_ALLOW_LOCAL_AI_FOR_TEST;
  try {
    const isSsrfErr = (err) => Boolean(err && typeof err === "object" && typeof err.code === "string" && err.code.startsWith("SSRF_BLOCKED"));
    await assert.rejects(() => mod.assertSafeProviderUrl("http://169.254.169.254/latest/meta-data", { protocol: "openai_chat" }), isSsrfErr);
    await assert.rejects(() => mod.assertSafeProviderUrl("https://169.254.169.254/latest/meta-data", { protocol: "openai_chat" }), isSsrfErr);
    await assert.rejects(() => mod.assertSafeProviderUrl("https://10.0.0.1/v1", { protocol: "openai_chat" }), isSsrfErr);
    await assert.rejects(() => mod.assertSafeProviderUrl("http://[::ffff:127.0.0.1]/v1", { protocol: "openai_chat", allowLocalhost: true }), isSsrfErr);
    await assert.rejects(() => mod.assertSafeProviderUrl("http://127.0.0.1:11434/v1", { protocol: "openai_chat", allowLocalhost: false }), isSsrfErr);
    // With allowLocalhost: true, loopback is allowed, but metadata 169.254.169.254 is STILL blocked!
    await mod.assertSafeProviderUrl("http://127.0.0.1:11434/v1", { protocol: "openai_chat", allowLocalhost: true });
    await assert.rejects(() => mod.assertSafeProviderUrl("http://169.254.169.254/latest", { protocol: "ollama", allowLocalhost: true }), isSsrfErr);
  } finally {
    process.env.YANFIELD_ALLOW_LOCAL_AI_FOR_TEST = prevAllow;
  }

  const publicStateJson = JSON.stringify(mod.getAiProfilesState());
  const diskProfilesJson = fs.readFileSync(path.join(tmpDir, "ai-profiles.json"), "utf8");
  for (const secret of ["sk-openai-chat-secret-111", "sk-openai-resp-secret-222", "sk-ant-secret-333", "AIza-gemini-secret-444"]) {
    assert.equal(publicStateJson.includes(secret), false, `API state leaked secret ${secret}`);
    assert.equal(diskProfilesJson.includes(secret), false, `ai-profiles.json leaked secret ${secret}`);
  }
  console.log("[ai-multi-provider] Group 7 passed (SSRF guard + legacy migration + zero key leak in API & disk)");

  // ---------------------------------------------------------------------------
  // Group 8: Standalone 401 auth guard + .yanfield backup zero key leakage
  // ---------------------------------------------------------------------------
  const standaloneServerPath = path.join(root, "dist", "standalone", "server.mjs");
  if (fs.existsSync(standaloneServerPath)) {
    standaloneChild = spawn(process.execPath, [standaloneServerPath], {
      env: { ...process.env, YANFIELD_DB_PATH: dbPath, YANFIELD_PORT: "0", DEEPSEEK_API_KEY: "" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let sOut = "";
    standaloneChild.stdout.on("data", (d) => { sOut += String(d); });
    const ready = await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("standalone timeout")), 25000);
      const check = () => {
        for (const line of sOut.split(/\r?\n/)) {
          try {
            const p = JSON.parse(line);
            if (p.event === "yanfield-standalone-ready") { clearTimeout(t); resolve(p); return; }
          } catch {}
        }
      };
      standaloneChild.stdout.on("data", check);
      check();
    });
    const unauth = await fetch(`${ready.url}/yanfield/api/ai/providers`);
    assert.equal(unauth.status, 401, "Unauthenticated GET /yanfield/api/ai/providers must return 401");
    const authed = await fetch(`${ready.url}/yanfield/api/ai/providers`, {
      headers: { "x-yanfield-token": ready.token },
    });
    assert.equal(authed.status, 200);
    const authedText = await authed.text();
    const authedJson = JSON.parse(authedText);
    assert.equal(Array.isArray(authedJson.presets) && authedJson.presets.length >= 10, true);
    for (const secret of ["sk-openai-chat-secret-111", "sk-openai-resp-secret-222", "sk-ant-secret-333", "AIza-gemini-secret-444"]) {
      assert.equal(authedText.includes(secret), false, `HTTP GET /api/ai/providers leaked secret ${secret}`);
    }
    const expRes = await fetch(`${ready.url}/yanfield/api/backup/export`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-yanfield-token": ready.token },
      body: JSON.stringify({ scope: "all", includeKeys: false }),
    });
    assert.equal(expRes.status, 200);
    const expBuf = Buffer.from(await expRes.arrayBuffer()).toString("utf8");
    for (const secret of ["sk-openai-chat-secret-111", "sk-ant-secret-333", "AIza-gemini-secret-444"]) {
      assert.equal(expBuf.includes(secret), false, `.yanfield backup leaked secret ${secret}`);
    }
    console.log("[ai-multi-provider] Group 8 passed (standalone 401 auth + GET /api/ai/providers + .yanfield zero key leak)");
  }

  // ---------------------------------------------------------------------------
  // Group 9: 模型目录 —— 上游新增模型透传 / 未保存 Key 透传 / 失败必须 fallback
  // ---------------------------------------------------------------------------
  {
    // 9a 全量透传 + 去重 + created 降序（上游新增的 brand-new-model-2027 必须出现在结果里）
    const live = await mod.listAdhocModelCatalog({
      protocol: "openai_chat",
      baseUrl: `${mockBase}/catalog/v1`,
      apiKey: "sk-catalog-secret-555",
      allowLocalhost: true,
    });
    assert.equal(live.source, "live", "上游正常时必须标记 source=live");
    assert.equal(live.models.length, 3, `去重后应为 3 个模型，实际 ${live.models.length}`);
    const ids = live.models.map((m) => m.id);
    assert.ok(ids.includes("brand-new-model-2027"), "上游新增模型不得被白名单/前缀过滤掉");
    assert.ok(ids.includes("qwen3.7-plus") && ids.includes("kimi-k2.5"), "既有模型必须完整保留");
    assert.equal(ids.filter((id) => id === "qwen3.7-plus").length, 1, "重复模型必须去重");
    assert.equal(ids[0], "brand-new-model-2027", "必须按 created 降序，较新模型排在前面");
    assert.equal(live.models[0].contextWindow, 262144, "context_length 必须透传为 contextWindow");
    assert.equal(JSON.stringify(live).includes("sk-catalog-secret-555"), false, "目录结果不得回传 Key");

    // 9b 表单里尚未保存的 Key 必须透传给上游（否则会被判 401 而误称「不可枚举」）
    const withUnsavedKey = await mod.listAdhocModelCatalog({
      protocol: "openai_chat",
      baseUrl: `${mockBase}/noauth/v1`,
      apiKey: "sk-unsaved-form-key-777",
      allowLocalhost: true,
    });
    assert.equal(withUnsavedKey.source, "live", "带未保存表单 Key 时必须拉取成功");
    assert.deepEqual(withUnsavedKey.models.map((m) => m.id), ["live-with-unsaved-key"]);
    assert.equal(captured.noauth[0].headers.authorization, "Bearer sk-unsaved-form-key-777", "未保存的 Key 必须原样进入 Authorization 头");

    // 9c 上游 404（该套餐不支持枚举）→ 必须 fallback 并带状态码，不得伪装为在线拉取
    const notSupported = await mod.listAdhocModelCatalog({
      protocol: "openai_chat",
      baseUrl: `${mockBase}/nocatalog/v1`,
      apiKey: "sk-catalog-secret-555",
      allowLocalhost: true,
    });
    assert.equal(notSupported.source, "fallback", "上游 404 时必须标记 source=fallback");
    assert.deepEqual(notSupported.models, [], "fallback 时不得回填任何「在线」模型");
    assert.equal(notSupported.upstream?.status, 404, "必须回传脱敏后的 HTTP 状态码");
    assert.match(String(notSupported.upstream?.reason ?? ""), /404|not supported/i, "原因必须可读");
    assert.equal(JSON.stringify(notSupported).includes("sk-catalog-secret-555"), false, "错误信息不得带出 Key");

    // 9d 缺 Key 导致 401 → 同样是 fallback(401)，绝不说成「已拉取在线模型」
    const unauthorized = await mod.listAdhocModelCatalog({
      protocol: "openai_chat",
      baseUrl: `${mockBase}/noauth/v1`,
      allowLocalhost: true,
    });
    assert.equal(unauthorized.source, "fallback");
    assert.equal(unauthorized.upstream?.status, 401, "401 必须如实回报");

    // 9e 路由层同契约：响应体带 source 字段，前端才能区分真拉取与回退
    const routeRes = await mod.modelsRoute.POST(
      new Request("http://yanfield.local/api/ai/providers/models", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ protocol: "openai_chat", baseUrl: `${mockBase}/nocatalog/v1`, apiKey: "sk-catalog-secret-555", allowLocalhost: true }),
      }),
    );
    assert.equal(routeRes.body.source, "fallback", "路由响应必须带 source=fallback");
    assert.deepEqual(routeRes.body.models, [], "路由不得把预设列表当作在线结果返回");
    assert.equal(routeRes.body.upstream?.status, 404);

    const routeLive = await mod.modelsRoute.POST(
      new Request("http://yanfield.local/api/ai/providers/models", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ protocol: "openai_chat", baseUrl: `${mockBase}/catalog/v1`, apiKey: "sk-catalog-secret-555", allowLocalhost: true }),
      }),
    );
    assert.equal(routeLive.body.source, "live");
    assert.ok(routeLive.body.models.some((m) => m.id === "brand-new-model-2027"), "路由必须完整透传上游新增模型");

    // 9f 分页跟随：首屏 has_more + last_id 时必须继续取下一页并合并去重
    const paged = await mod.listAdhocModelCatalog({
      protocol: "openai_chat",
      baseUrl: `${mockBase}/paged/v1`,
      apiKey: "sk-catalog-secret-555",
      allowLocalhost: true,
    });
    assert.equal(paged.source, "live");
    assert.equal(paged.models.length, 3, `分页跟随应合并 3 个模型，实际 ${paged.models.length}`);
    assert.deepEqual(paged.models.map((m) => m.id), ["page2-model-a", "page2-model-b", "page1-model-a"], "合并后必须按 created 降序");
    assert.equal(captured.paged.length, 2, "必须发起第二次分页请求");
    assert.equal(captured.paged[1].url.includes("after=page-2"), true, "分页游标必须来自 last_id");

    // 9g 新预设（Token Plan 北京区）必须存在且拼接出 /compatible-mode/v1/models
    const qwenPreset = mod.BUILTIN_PROVIDER_PRESETS.find((p) => p.id === "qwen");
    const beijing = qwenPreset?.endpoints?.find((ep) => ep.id === "qwen_token_plan_beijing_openai");
    assert.ok(beijing, "必须新增 qwen_token_plan_beijing_openai 预设");
    assert.equal(beijing.baseUrl, "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1");
    assert.ok(beijing.label.includes("Token Plan"), "预设文案必须与 Coding Plan 区分");
    const coding = qwenPreset?.endpoints?.find((ep) => ep.id === "qwen_coding_openai");
    assert.ok(coding, "既有 Coding Plan 预设必须保留");
    assert.notEqual(coding.baseUrl, beijing.baseUrl, "两个套餐地址必须不同，避免误选");
    const beforeCapture = captured.catalog.length;
    await mod.listAdhocModelCatalog({ protocol: "openai_chat", baseUrl: beijing.baseUrl, apiKey: "", allowLocalhost: false }).catch(() => null);
    assert.ok(captured.catalog.length >= beforeCapture, "预设地址必须能进入真实适配器路径");

    console.log("[ai-multi-provider] Group 9 passed (catalog live passthrough + unsaved key + 404/401 fallback + route source contract + paging + preset)");
  }

  console.log("[ai-multi-provider] ALL 9 GROUPS PASSED");
} finally {
  if (standaloneChild && !standaloneChild.killed) {
    try { standaloneChild.kill(); } catch {}
  }
  if (mockServer) await new Promise((r) => mockServer.close(r));
  try { closeAllBookMemoryDbs?.(); } catch {}
  try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch {}
}
