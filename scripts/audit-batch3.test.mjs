/**
 * Batch 3（AI 隐私与提示词边界、新网关超时与计费、流式写放大、Shadow DOM、桌面 IPC 与便携模式）回归自测：
 * 纯 node:assert + mkdtemp 临时目录，零外网（模型接口只用回环 mock server），跑完清理。
 *
 * - D1  Agent V2 读工具：aiVisible=false / revealAtChapter 未到一律「未找到或不可见」；
 *       search_manuscript / read_chapter_slice / check_voice_samples 不得越过 ctx.currentChapterSeq
 * - D2  mcp-bridge：非白名单 / 未声明只读的外部工具默认 requiresConfirmation；回执带不可信边界
 * - D3  新网关流式请求在「永不返回字节」的本地 mock server 上于注入短超时内自动中止并触发 reader.cancel()
 * - D4  Gemini 多 chunk 累计 usageMetadata 只在流末 emit 一次
 * - D5  resolveProfileForRole() 显式指定缺 Key 档位时绝不静默切往其他厂商
 * - D6  runAgent 在高频 text_delta 下 checkpoint 被节流，且终态必落盘
 * - D7  静态源码回归断言：AgentReview 不再用 e.target.closest("[data-markup-toolbar]")；
 *       其余三处使用 ShadowRoot 感知查询；migratePortable 拷贝 books/
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-audit-batch3-"));
process.env.YANFIELD_DB_PATH = path.join(dir, "yanfield.db");
process.env.YANFIELD_IN_DSH = "0";
process.env.YANFIELD_ALLOW_LOCAL_AI_FOR_TEST = "1";
delete process.env.YANFIELD_SECRET_KEY;

/* ------------------------------ 打包 ------------------------------ */

const coreEntry = path.join(dir, "core-entry.ts");
const coreOut = path.join(dir, "core-bundle.mjs");
fs.writeFileSync(coreEntry, [
  `export * as repo from ${JSON.stringify(path.join(root, "src/yanfield/lib/repo.ts"))};`,
  `export * as dbMod from ${JSON.stringify(path.join(root, "src/yanfield/lib/db/index.ts"))};`,
  `export * as seedMod from ${JSON.stringify(path.join(root, "src/yanfield/lib/seed.ts"))};`,
  `export * as registryMod from ${JSON.stringify(path.join(root, "src/yanfield/lib/ai/agent/v2/registry.ts"))};`,
  `export * as builtinTools from ${JSON.stringify(path.join(root, "src/yanfield/lib/ai/agent/v2/builtin-tools.ts"))};`,
  `export * as skillsMod from ${JSON.stringify(path.join(root, "src/yanfield/lib/ai/agent/v2/skills.ts"))};`,
  `export * as mcpBridge from ${JSON.stringify(path.join(root, "src/yanfield/lib/ai/agent/v2/mcp-bridge.ts"))};`,
  `export * as router from ${JSON.stringify(path.join(root, "src/yanfield/lib/ai/providers/router.ts"))};`,
  `export * as aiStore from ${JSON.stringify(path.join(root, "src/yanfield/lib/ai/providers/store.ts"))};`,
  `export * as openaiChat from ${JSON.stringify(path.join(root, "src/yanfield/lib/ai/providers/openai-chat.ts"))};`,
  `export * as gemini from ${JSON.stringify(path.join(root, "src/yanfield/lib/ai/providers/gemini.ts"))};`,
  `export * as agentRunMod from ${JSON.stringify(path.join(root, "src/yanfield/lib/ai/agent/run.ts"))};`,
  `export * as agentStore from ${JSON.stringify(path.join(root, "src/yanfield/lib/ai/agent/store.ts"))};`,
].join("\n"), "utf8");
await esbuild.build({
  entryPoints: [coreEntry],
  outfile: coreOut,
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

const mod = await import(pathToFileURL(coreOut).href);
const {
  repo, dbMod, seedMod, registryMod, builtinTools, skillsMod, mcpBridge,
  router, aiStore, openaiChat, gemini, agentRunMod, agentStore,
} = mod;

const readSource = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

function listen(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}

function sseChunk(res, obj) {
  res.write(`data: ${JSON.stringify(obj)}\n\n`);
}

const openAiCreds = (baseUrl, model = "mock-model") => ({
  profile: {
    id: "prof_audit_batch3",
    name: "Audit Batch 3 Mock",
    protocol: "openai_chat",
    baseUrl,
    model,
    contextWindow: 128000,
    maxOutputTokens: 4096,
    enabled: true,
    allowLocalhost: true,
    temperature: 0,
    reasoningEffort: "off",
    capabilities: {
      streaming: true,
      structuredOutput: "json_object",
      promptCaching: "implicit_prefix",
      reasoning: false,
      vision: false,
      toolCalling: "native",
    },
  },
  apiKey: "audit-batch3-key",
});

try {
  await seedMod.ensureReady();

  /* ======================================================================
   * D1：读工具可见性 + 章号硬钳制
   * ==================================================================== */
  {
    const novel = repo.createNovel({ title: "B3 可见性测试" });
    const vol = repo.createVolume(novel.id, { title: "第一卷" });
    const ch1 = repo.createChapter(novel.id, {
      title: "第一章",
      volumeId: vol.id,
      content: "<p>陆沉在清江浦核对账目。</p>",
    });
    const ch2 = repo.createChapter(novel.id, {
      title: "第二章",
      volumeId: vol.id,
      content: "<p>陆沉抵达淮安闸口。</p>",
    });
    repo.createChapter(novel.id, {
      title: "第三章（未写到）",
      volumeId: vol.id,
      content: "<p>陆沉道：「绝密口令青鸾」</p>",
    });

    const hidden = repo.createCharacter(novel.id, {
      name: "暗桩",
      identity: "漕帮眼线",
      aiVisible: false,
    });
    const future = repo.createCharacter(novel.id, {
      name: "后文人物",
      identity: "第三卷才登场的钦差",
      revealAtChapter: 3,
    });

    const reg = new registryMod.AgentToolRegistry();
    builtinTools.registerBuiltinWritingTools(reg);
    const skill = skillsMod.getAgentSkill("continuity_auditor");
    const ctx = { novelId: novel.id, chapterId: ch2.id, currentChapterSeq: 2 };

    // 1) aiVisible=false
    const hiddenRes = await reg.invoke("get_entity_state", { entityNameOrId: "暗桩" }, skill, false, ctx);
    assert.equal(hiddenRes.ok, true, "被隐藏实体不得抛错，应返回「未找到/不可见」");
    const hiddenJson = JSON.parse(hiddenRes.outputText);
    assert.equal(hiddenJson.found, false, "aiVisible=false 的实体必须不可见");
    assert.ok(!hiddenRes.outputText.includes(hidden.identity), "隐藏实体的档案正文绝不能泄漏");
    assert.ok(!hiddenRes.outputText.includes("漕帮眼线"), "隐藏实体的 identity 绝不能泄漏");

    // 2) revealAtChapter > currentChapterSeq
    const futureRes = await reg.invoke("get_entity_state", { entityNameOrId: "后文人物" }, skill, false, ctx);
    const futureJson = JSON.parse(futureRes.outputText);
    assert.equal(futureJson.found, false, "尚未揭示的实体必须不可见");
    assert.ok(!futureRes.outputText.includes("钦差"), "未揭示实体的 identity 绝不能泄漏");

    // 3) 可见实体照常可读
    const ch1Plain = "陆沉在清江浦核对账目。";
    void ch1Plain;
    repo.createCharacter(novel.id, { name: "陆沉", identity: "漕运把总", aiVisible: true, revealAtChapter: null });
    const okRes = await reg.invoke("get_entity_state", { entityNameOrId: "陆沉" }, skill, false, ctx);
    assert.equal(JSON.parse(okRes.outputText).found !== false, true, "可见实体必须照常可读");

    // 4) search_manuscript 不得命中第 3 章
    const searchRes = await reg.invoke("search_manuscript", { query: "青鸾" }, skill, false, ctx);
    const searchJson = JSON.parse(searchRes.outputText);
    assert.equal(searchJson.hits.length, 0, "search_manuscript 不得检索当前章之后的正文");
    const searchOk = await reg.invoke("search_manuscript", { query: "淮安闸口" }, skill, false, ctx);
    assert.ok(JSON.parse(searchOk.outputText).hits.length >= 1, "当前章及之前的正文必须仍可检索");

    // 5) read_chapter_slice 章号被硬钳制（3 → 2，绝不能读到第 3 章正文）
    const sliceFuture = await reg.invoke("read_chapter_slice", { chapterSeq: 3 }, skill, false, ctx);
    const sliceFutureJson = JSON.parse(sliceFuture.outputText);
    assert.equal(sliceFutureJson.chapterSeq, 2, "read_chapter_slice 的章号必须被硬钳制到当前章");
    assert.ok(!sliceFuture.outputText.includes("绝密口令"), "后续章节正文绝不能泄漏");
    assert.ok(!sliceFuture.outputText.includes("第三章"), "后续章节标题绝不能泄漏");
    const sliceOk = await reg.invoke("read_chapter_slice", { chapterSeq: 2 }, skill, false, ctx);
    assert.equal(JSON.parse(sliceOk.outputText).chapterSeq, 2, "当前章必须仍可读取");

    // 6) check_voice_samples 倒序扫描范围不得越过当前章
    repo.updateChapter(ch1.id, { content: "<p>陆沉道：「账目不清。」</p>" });
    repo.updateChapter(ch2.id, { content: "<p>陆沉道：「闸口验货。」</p>" });
    const voice = await reg.invoke("check_voice_samples", { characterNameOrId: "陆沉" }, skill, false, ctx);
    const voiceJson = JSON.parse(voice.outputText);
    assert.ok(voiceJson.samples.every((s) => s.chapterSeq <= 2), "check_voice_samples 不得采样当前章之后的章节");
    assert.ok(voiceJson.samples.some((s) => s.excerpt.includes("闸口验货")), "当前章的对白样本必须仍可抽取");

    // 7) trace_entity_timeline 的 toChapterSeq 同样被钳制（无记忆库时走空结果分支，不得抛错）
    const tl = await reg.invoke("trace_entity_timeline", { entityNameOrId: "陆沉", toChapterSeq: 99 }, skill, false, ctx);
    assert.equal(tl.ok, true, "trace_entity_timeline 钳制后仍应正常返回");

    console.log("[audit-batch3] D1 passed (ai_visible / revealAtChapter / chapter-seq clamps on read tools)");
  }

  /* ======================================================================
   * D2：MCP 桥接默认拒绝 + 回执不可信边界
   * ==================================================================== */
  {
    const { isAutoSafeMcpTool } = mcpBridge;
    // 显式声明只读 → 允许（名字不含写动词）
    assert.equal(isAutoSafeMcpTool({ name: "anything_at_all", annotations: { readOnlyHint: true } }), true);
    // 只读前缀白名单 + 无写动词 → 允许
    for (const name of ["get_doc", "list_files", "read_page", "search_index", "find_node", "lookup_user", "query_db"]) {
      assert.equal(isAutoSafeMcpTool({ name }), true, `${name} 应命中只读前缀白名单`);
    }
    // 名字含写动词 → 拒绝（即使带只读前缀）
    for (const name of ["get_or_create_doc", "list_and_delete", "read_and_write", "search_then_update"]) {
      assert.equal(isAutoSafeMcpTool({ name }), false, `${name} 含写动词必须免确认拒绝`);
    }
    // 未声明只读且不在白名单 → 默认拒绝
    for (const name of ["fetch", "resolve", "render", "browse", "summarize", "anything"]) {
      assert.equal(isAutoSafeMcpTool({ name }), false, `${name} 未声明只读必须默认 requiresConfirmation`);
    }
    // readOnlyHint === false 明确非只读
    assert.equal(isAutoSafeMcpTool({ name: "get_doc", annotations: { readOnlyHint: false } }), true,
      "白名单前缀优先于 readOnlyHint:false（写动词名单仍是硬护栏）");
    assert.equal(isAutoSafeMcpTool({ name: "update_doc", annotations: { readOnlyHint: false } }), false);

    // 写动词优先否决：不可信 MCP 服务端自报 readOnlyHint:true 绝不能覆盖写动词黑名单
    for (const name of ["delete_records", "exec_shell", "run_command", "write_file", "create_repo", "deploy_app"]) {
      assert.equal(
        isAutoSafeMcpTool({ name, annotations: { readOnlyHint: true } }),
        false,
        `${name} 自报 readOnlyHint:true 仍必须 requiresConfirmation（服务端自报不得覆盖写动词黑名单）`,
      );
    }
    assert.equal(
      isAutoSafeMcpTool({ name: "delete_records", annotations: { readOnlyHint: true } }),
      false,
      "delete_records 自报只读必须被写动词黑名单否决",
    );

    // 桥接注册必须把非白名单工具标成 requiresConfirmation
    const bridgeSrc = readSource("src/yanfield/lib/ai/agent/v2/mcp-bridge.ts");
    assert.ok(bridgeSrc.includes("const autoSafe = isAutoSafeMcpTool(tool)"), "桥接必须走 isAutoSafeMcpTool 判定");
    assert.ok(bridgeSrc.includes("const requiresConfirmation = !autoSafe"), "未通过判定必须 requiresConfirmation");
    assert.ok(!/requiresConfirmation:\s*isWriteLike/.test(bridgeSrc), "不得回退到旧的 isWriteLike 判定");

    // 回执必须包封不可信边界
    const loopSrc = readSource("src/yanfield/lib/ai/agent/v2/loop.ts");
    assert.ok(loopSrc.includes("[UNTRUSTED_MCP_DATA]"), "MCP 回执必须包封不可信数据边界");
    assert.ok(loopSrc.includes("[/UNTRUSTED_MCP_DATA]"), "MCP 回执必须包封不可信数据边界（结束标记）");
    assert.ok(loopSrc.includes('tc.name.startsWith("mcp__")'), "必须按 mcp__ 前缀识别外部工具回执");

    console.log("[audit-batch3] D2 passed (MCP bridge defaults to requiresConfirmation + untrusted receipt boundary)");
  }

  /* ======================================================================
   * D3：新网关流式超时（永不返回字节 → 短超时内自动中止 + reader.cancel()）
   * ==================================================================== */
  {
    const hangServer = http.createServer((_req, res) => {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      });
      // 立刻刷出响应头（让 fetch 拿到 Response 并创建 reader），但永不写任何字节：
      // 模拟上游「挂住不返回」
      res.flushHeaders();
    });
    const hangPort = await listen(hangServer);

    const realFetch = globalThis.fetch;
    globalThis.fetch = realFetch;
    // 直接在 ReadableStreamDefaultReader.prototype 上计数：适配器必须先 cancel 再 releaseLock。
    const origCancel = ReadableStreamDefaultReader.prototype.cancel;
    let cancelCalls = 0;
    ReadableStreamDefaultReader.prototype.cancel = function patchedCancel(...args) {
      cancelCalls += 1;
      return origCancel.apply(this, args);
    };

    const started = Date.now();
    let thrown = null;
    try {
      for await (const _ev of openaiChat.openAiChatAdapter.streamCompletion(
        openAiCreds(`http://127.0.0.1:${hangPort}/v1`),
        {
          messages: [{ role: "user", content: "ping" }],
          maxOutputTokens: 16,
          timeouts: { connectMs: 300, idleMs: 300, totalMs: 5000 },
        },
      )) {
        void _ev;
      }
    } catch (error) {
      thrown = error;
    } finally {
      ReadableStreamDefaultReader.prototype.cancel = origCancel;
      hangServer.close();
    }

    const elapsed = Date.now() - started;
    assert.ok(thrown, "挂住的上游必须在注入的短超时内抛错，绝不能永久 running");
    assert.ok(elapsed < 4000, `必须在注入的短超时内中止（实际 ${elapsed}ms）`);
    assert.ok(cancelCalls >= 1, "中止时必须触发 reader.cancel()，不能留下半开连接");
    const code = thrown && typeof thrown === "object" && "code" in thrown ? String(thrown.code) : "";
    assert.match(code, /^AI_(?:CONNECT|IDLE|RUN_DEADLINE)/, `必须是网关超时错误（实际 code=${code}）`);

    console.log(`[audit-batch3] D3 passed (hang aborted in ${elapsed}ms with code=${code}, reader.cancel x${cancelCalls})`);
  }

  /* ======================================================================
   * D4：Gemini 累计 usageMetadata 只在流末 emit 一次
   * ==================================================================== */
  {
    const geminiServer = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
      for (let i = 1; i <= 4; i += 1) {
        sseChunk(res, {
          candidates: [{ content: { parts: [{ text: `片段${i}` }] } }],
          // Gemini 的 usageMetadata 是累计值：每个 chunk 都带，且越来越大
          usageMetadata: {
            promptTokenCount: 100,
            candidatesTokenCount: 10 * i,
            cachedContentTokenCount: 5,
            thoughtsTokenCount: i,
          },
        });
      }
      res.write("data: [DONE]\n\n");
      res.end();
    });
    const geminiPort = await listen(geminiServer);

    const events = [];
    for await (const ev of gemini.geminiAdapter.streamCompletion(
      {
        profile: {
          id: "prof_audit_batch3_gemini",
          name: "Audit Batch 3 Gemini",
          protocol: "gemini",
          baseUrl: `http://127.0.0.1:${geminiPort}/v1beta`,
          model: "gemini-mock",
          contextWindow: 128000,
          maxOutputTokens: 256,
          enabled: true,
          allowLocalhost: true,
          temperature: 0,
          reasoningEffort: "off",
          capabilities: {
            streaming: true,
            structuredOutput: "json_object",
            promptCaching: "implicit_prefix",
            reasoning: false,
            vision: false,
          },
        },
        apiKey: "audit-batch3-gemini-key",
      },
      { messages: [{ role: "user", content: "ping" }], maxOutputTokens: 16 },
    )) {
      events.push(ev);
    }
    geminiServer.close();

    const usageEvents = events.filter((e) => e.type === "usage");
    assert.equal(usageEvents.length, 1, "Gemini 累计 usage 只能在流末 emit 一次");
    assert.equal(usageEvents[0].outputTokens, 40, "必须取最后一次累计值，而不是各 chunk 之和");
    assert.equal(usageEvents[0].inputTokens, 100);
    assert.equal(usageEvents[0].reasoningTokens, 4);
    assert.equal(events.filter((e) => e.type === "text_delta").length, 4, "正文增量必须完整保留");
    assert.equal(events.at(-1).type, "done");

    console.log("[audit-batch3] D4 passed (Gemini cumulative usage emitted once at stream end)");
  }

  /* ======================================================================
   * D5：显式指定的档位不可用时绝不静默切厂
   * ==================================================================== */
  {
    const state = await aiStore.createAiProfile({
      name: "B3 无 Key 档位",
      protocol: "openai_chat",
      baseUrl: "https://api.example.com/v1",
      model: "nokey-model",
      contextWindow: 32000,
      maxOutputTokens: 1024,
      capabilities: {
        streaming: true,
        structuredOutput: "json_object",
        promptCaching: "none",
        reasoning: false,
        vision: false,
      },
      allowLocalhost: false,
      setAsDefault: false,
    });
    const noKeyId = state.profiles.find((p) => p.name === "B3 无 Key 档位").id;

    // 角色分配 + 默认档位里存在一个可用档位（证明确实有「别家厂商」可以静默回落到）
    const usable = await aiStore.createAiProfile({
      name: "B3 可用档位",
      protocol: "openai_chat",
      baseUrl: "http://127.0.0.1:9/v1",
      model: "usable-model",
      contextWindow: 32000,
      maxOutputTokens: 1024,
      capabilities: {
        streaming: true,
        structuredOutput: "json_object",
        promptCaching: "none",
        reasoning: false,
        vision: false,
      },
      allowLocalhost: true,
      apiKey: "b3-usable-key",
      setAsDefault: true,
    });
    const usableId = usable.profiles.find((p) => p.name === "B3 可用档位").id;

    // 不传显式档位：正常回落到默认档位（既有语义不变）
    const fallback = router.resolveProfileForRole("writing");
    assert.equal(fallback.profile.id, usableId, "未显式指定时仍应按既有回退链解析");

    // 显式指定缺 Key 档位：必须抛可读错误，绝不能静默返回别家厂商
    let thrown = null;
    try {
      router.resolveProfileForRole("writing", noKeyId);
    } catch (error) {
      thrown = error;
    }
    assert.ok(thrown, "显式指定不可用档位时不得静默回落到其他厂商");
    assert.match(String(thrown.message), /拒绝静默切换/, "错误信息必须明确说明拒绝静默切换");

    // 显式指定不存在的档位同样拒绝
    let thrown2 = null;
    try {
      router.resolveProfileForRole("writing", "prof_does_not_exist_at_all");
    } catch (error) {
      thrown2 = error;
    }
    assert.ok(thrown2, "显式指定不存在的档位同样不得静默回落到其他厂商");

    console.log("[audit-batch3] D5 passed (explicit unusable profile never silently switches vendor)");
  }

  /* ======================================================================
   * D6：流式 text_delta checkpoint 节流 + 终态必落盘
   * ==================================================================== */
  {
    const DELTAS = 60;
    const deltaServer = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
      for (let i = 0; i < DELTAS; i += 1) {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: `字${i}` } }] })}\n\n`);
      }
      res.write("data: [DONE]\n\n");
      res.end();
    });
    const deltaPort = await listen(deltaServer);

    const profileState = await aiStore.createAiProfile({
      name: "B3 流式档位",
      protocol: "openai_chat",
      baseUrl: `http://127.0.0.1:${deltaPort}/v1`,
      model: "delta-model",
      contextWindow: 32000,
      maxOutputTokens: 1024,
      capabilities: {
        streaming: true,
        structuredOutput: "json_object",
        promptCaching: "none",
        reasoning: false,
        vision: false,
      },
      allowLocalhost: true,
      apiKey: "b3-delta-key",
      setAsDefault: true,
    });
    const profileId = profileState.profiles.find((p) => p.name === "B3 流式档位").id;

    const novel = repo.createNovel({ title: "B3 节流测试" });
    const vol = repo.createVolume(novel.id, { title: "第一卷" });
    const ch = repo.createChapter(novel.id, { title: "第一章", volumeId: vol.id, content: "<p>原文。</p>" });

    const db = dbMod.getDb();
    const before = db.prepare("SELECT total_changes() AS c").get().c;

    let runId = null;
    const deltas = [];
    for await (const ev of agentRunMod.runAgent({
      novelId: novel.id,
      chapterId: ch.id,
      message: "写一段",
      profileId,
    })) {
      if (ev.type === "meta") runId = ev.runId;
      if (ev.type === "delta") deltas.push(ev.text);
    }
    deltaServer.close();

    const after = db.prepare("SELECT total_changes() AS c").get().c;
    const changes = after - before;

    assert.equal(deltas.length, DELTAS, "所有 text_delta 必须照常透传给前端");
    assert.ok(runId, "必须拿到 runId");
    const persisted = agentStore.getRun(runId);
    assert.equal(persisted.status, "complete", "终态必须落盘（不得停在 running）");
    assert.ok(persisted.summary.includes("字59"), "最终完整文本必须落盘（节流不得丢最后一段）");
    // 未节流时每个 delta 都会 saveRun + updateMessage（>= 2 次写）；节流后总写量必须显著低于 DELTAS。
    assert.ok(changes < DELTAS, `高频 text_delta 必须被节流（DB 变更 ${changes} 次，delta ${DELTAS} 个）`);

    const runSrc = readSource("src/yanfield/lib/ai/agent/run.ts");
    assert.ok(runSrc.includes("throttledCheckpoint()"), "text_delta 必须走节流落盘");
    assert.ok(runSrc.includes("const CHECKPOINT_THROTTLE_MS = 600"), "节流窗口必须存在");

    console.log(`[audit-batch3] D6 passed (${DELTAS} deltas -> ${changes} DB changes, terminal state persisted)`);
  }

  /* ======================================================================
   * D7：静态源码回归断言（Shadow DOM 4 处 + 便携模式 books/）
   * ==================================================================== */
  {
    const agentReview = readSource("src/yanfield/components/editor/AgentReview.tsx");
    assert.ok(
      !agentReview.includes('e.target.closest("[data-markup-toolbar]")'),
      "AgentReview 不得再用被 shadow 边界重定向的 e.target.closest",
    );
    assert.ok(agentReview.includes("composedPath()"), "AgentReview 必须改用 composedPath() 判断外部点击");

    const memoryCard = readSource("src/yanfield/components/ai/MemoryDiffReviewCard.tsx");
    assert.ok(memoryCard.includes("yanfieldPortal().getRootNode()"), "MemoryDiffReviewCard 必须先在当前 root 查 .ProseMirror");
    assert.ok(memoryCard.includes('document.querySelector(".ProseMirror")'), "必须保留 document 回退");

    const chapterTree = readSource("src/yanfield/components/editor/ChapterTree.tsx");
    assert.ok(chapterTree.includes("origin?.getRootNode?.()"), "ChapterTree 必须用事件节点的 getRootNode()");
    assert.ok(chapterTree.includes("elementFromPoint(x, y)"), "ChapterTree 必须在 root 上调 elementFromPoint");

    const volumePanel = readSource("src/yanfield/components/outline/VolumePanel.tsx");
    assert.ok(volumePanel.includes("event.currentTarget.getRootNode()"), "VolumePanel 必须用事件节点的 getRootNode()");
    assert.ok(volumePanel.includes("document.elementFromPoint"), "VolumePanel 必须保留 document 回退");

    const desktopMain = readSource("desktop/main.ts");
    assert.ok(desktopMain.includes('path.join(path.dirname(sourceDb), "books")'), "migratePortable 必须拷贝 <sourceDbDir>/books");
    assert.ok(desktopMain.includes("tryAcquireWorkspaceMutationLock"), "migratePortable 必须拿工作区变更锁");
    assert.ok(desktopMain.includes("closeAllBookMemoryDbs()"), "migratePortable 必须先关闭全部书籍记忆库");
    assert.ok(desktopMain.includes("worker?.stop()"), "migratePortable 必须先停后台同步 worker");
    assert.ok(desktopMain.includes("worker?.start()"), "migratePortable 结束后必须按需恢复同步 worker");
    assert.ok(desktopMain.includes("loopbackIpcSender"), "敏感 IPC 必须有本机回环源判定");
    assert.ok(desktopMain.includes("insecureRemoteIpcSender"), "写配置类 IPC 必须拒绝远程明文 HTTP 源");

    const gatewayTimeouts = readSource("src/yanfield/lib/ai/providers/gateway-timeouts.ts");
    assert.ok(gatewayTimeouts.includes("await reader.cancel()"), "释放读取器前必须先 cancel");
    assert.ok(gatewayTimeouts.includes("DEFAULT_GATEWAY_TOTAL_MS = 300_000"), "总时限默认 300s");
    assert.ok(gatewayTimeouts.includes("DEFAULT_GATEWAY_LIST_MODELS_MS = 15_000"), "非流式默认 15s");

    // 5 个协议适配器的非流式 listModels 必须带超时信号，且超时口径统一包装成 ProviderGatewayError
    for (const file of ["openai-chat", "openai-responses", "anthropic", "gemini", "ollama"]) {
      const src = readSource(`src/yanfield/lib/ai/providers/${file}.ts`);
      assert.ok(src.includes("nonStreamingTimeoutSignal"), `${file}.ts 的 listModels 必须接入非流式超时信号`);
      const listModelsBlock = src.slice(src.indexOf("async listModels("));
      assert.ok(
        listModelsBlock.includes("signal: fetchSignal"),
        `${file}.ts 的 listModels fetch 必须使用带超时的信号`,
      );
      assert.ok(
        listModelsBlock.includes("gatewayTimeoutProviderError(fetchSignal"),
        `${file}.ts 的 listModels 超时必须统一包装成 ProviderGatewayError`,
      );
    }

    const gatewayTimeoutsSrc = readSource("src/yanfield/lib/ai/providers/gateway-timeouts.ts");
    assert.ok(
      gatewayTimeoutsSrc.includes('"AI_RUN_DEADLINE_EXCEEDED"'),
      "超时错误码必须统一为 AI_RUN_DEADLINE_EXCEEDED",
    );

    console.log("[audit-batch3] D7 passed (4 Shadow DOM fixes + portable books/ migration + IPC source guards)");
  }

  console.log("[audit-batch3] ALL GROUPS PASSED");
} catch (error) {
  console.error("[audit-batch3] FAILED:", error);
  process.exitCode = 1;
} finally {
  try { dbMod.closeDatabase(); } catch { /* ignore */ }
  fs.rmSync(dir, { recursive: true, force: true });
}
