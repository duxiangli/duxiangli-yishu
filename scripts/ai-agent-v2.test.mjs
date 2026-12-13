/**
 * A-2 写作 Agent 2.0 离线确定性集成验收测试（全本地 127.0.0.1 Mock Server，0 真实外网）：
 * - Group 1: 原生多步 Tool Loop（openai_chat + anthropic），真实书库返回，Zone A 字节稳定 + Anthropic cache_control 仅在 Zone A
 * - Group 2: 非原生协议自动降级（HTTP 400 -> Prompt <tool_call> 透明执行 get_entity_state）
 * - Group 3: 死循环熔断（DEAD_LOOP_BREAKER）、maxSteps 强制收口（toolChoice: none）与 AbortSignal 毫秒中止
 * - Group 4: Plan-Write-Critic 闭环（beat_plan -> approvedBeats）+ 检出 epistemic_leak 与 lock_conflict 且正文/锁金句 0 改动
 * - Group 5: continuity_auditor 严格只读权限隔离（越权调 propose_text_patch -> PERMISSION_DENIED）
 * - Group 6: Standalone 401 鉴权 + GET /api/ai/agent/tools 0 MCP 子进程
 * - Group 7: yanfield.db SCHEMA_VERSION === 19 且 user_version 与迁移链长度一致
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
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-a2-agent-"));
const dbPath = path.join(tmpDir, "yanfield.db");

process.env.YANFIELD_DB_PATH = dbPath;
process.env.YANFIELD_DATA_DIR = tmpDir;
process.env.YANFIELD_ALLOW_LOCAL_AI_FOR_TEST = "1";

// Scenario controller for local mock LLM server
const scenario = {
  mode: "oai_multistep",
  oaiStep: 0,
  antStep: 0,
  antRequests: [],
  oaiRequests: [],
  fallback400Seen: false,
  abortCalls: 0,
};

function sendOaiSse(res, chunks) {
  res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
  for (const c of chunks) {
    res.write(`data: ${JSON.stringify(c)}\n\n`);
  }
  res.write("data: [DONE]\n\n");
  res.end();
}

function sendAntSse(res, events) {
  res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
  for (const ev of events) {
    res.write(`data: ${JSON.stringify(ev)}\n\n`);
  }
  res.end();
}

const mockServer = http.createServer((req, res) => {
  const url = new URL(req.url || "/", "http://127.0.0.1");
  let rawBody = "";
  req.on("data", (d) => { rawBody += String(d); });
  req.on("end", () => {
    const body = rawBody ? JSON.parse(rawBody) : {};

    if (url.pathname.endsWith("/openai-chat/v1/chat/completions")) {
      scenario.oaiRequests.push(body);
      scenario.oaiStep += 1;

      if (scenario.mode === "oai_multistep") {
        if (scenario.oaiStep === 1) {
          sendOaiSse(res, [
            {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      { index: 0, id: "call_search_1", function: { name: "search_manuscript", arguments: '{"query":"青城渡口"}' } },
                    ],
                  },
                },
              ],
            },
            { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
          ]);
          return;
        }
        if (scenario.oaiStep === 2) {
          sendOaiSse(res, [
            {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      { index: 0, id: "call_know_2", function: { name: "get_character_knowledge", arguments: '{"characterNameOrId":"徐温"}' } },
                    ],
                  },
                },
              ],
            },
            { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
          ]);
          return;
        }
        sendOaiSse(res, [
          { choices: [{ delta: { content: "经查证青城渡口前文与徐温认知边界，已生成安全续写。" } }] },
          { choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 120, completion_tokens: 30 } },
        ]);
        return;
      }

      if (scenario.mode === "prompt_fallback_400") {
        if (body.tools) {
          scenario.fallback400Seen = true;
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: { message: "tools parameter is unsupported on this relay" } }));
          return;
        }
        if (scenario.oaiStep === 2) {
          // Prompt fallback first call -> emit <tool_call> tag
          sendOaiSse(res, [
            { choices: [{ delta: { content: '<tool_call>{"name":"get_entity_state","arguments":{"entityNameOrId":"徐温"}}</tool_call>' } }] },
            { choices: [{ delta: {}, finish_reason: "stop" }] },
          ]);
          return;
        }
        sendOaiSse(res, [
          { choices: [{ delta: { content: "通过降级协议查得徐温当前状态：刑部主事在场。" } }] },
          { choices: [{ delta: {}, finish_reason: "stop" }] },
        ]);
        return;
      }

      if (scenario.mode === "dead_loop") {
        if (scenario.oaiStep <= 2) {
          sendOaiSse(res, [
            {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      { index: 0, id: `call_dup_${scenario.oaiStep}`, function: { name: "search_manuscript", arguments: '{"query":"青城渡口"}' } },
                    ],
                  },
                },
              ],
            },
            { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
          ]);
          return;
        }
        sendOaiSse(res, [
          { choices: [{ delta: { content: "收到熔断提示，直接汇总结果。" } }] },
          { choices: [{ delta: {}, finish_reason: "stop" }] },
        ]);
        return;
      }

      if (scenario.mode === "max_steps_cap") {
        if (body.tools) {
          sendOaiSse(res, [
            {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      { index: 0, id: `call_cap_${scenario.oaiStep}`, function: { name: "search_manuscript", arguments: JSON.stringify({ query: `词${scenario.oaiStep}` }) } },
                    ],
                  },
                },
              ],
            },
            { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
          ]);
          return;
        }
        sendOaiSse(res, [
          { choices: [{ delta: { content: "达到步数上限强制收口回复。" } }] },
          { choices: [{ delta: {}, finish_reason: "stop" }] },
        ]);
        return;
      }

      if (scenario.mode === "abort_midway") {
        scenario.abortCalls += 1;
        setTimeout(() => {
          if (!res.writableEnded) {
            sendOaiSse(res, [
              { choices: [{ delta: { content: "延迟片段" } }] },
              { choices: [{ delta: {}, finish_reason: "stop" }] },
            ]);
          }
        }, 400);
        return;
      }

      if (scenario.mode === "beat_plan") {
        sendOaiSse(res, [
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_beat_1",
                      function: {
                        name: "propose_outline_beat",
                        arguments: JSON.stringify({
                          beats: [
                            {
                              order: 1,
                              goal: "徐温在渡口盘问船老大",
                              participants: ["徐温"],
                              conflict: "船老大隐瞒货单去向",
                              epistemicGuardrails: ["徐温此时不知道林府密室伪造盐引"],
                            },
                          ],
                          openHooksToTouch: ["沉船案青铜令符"],
                        }),
                      },
                    },
                  ],
                },
              },
            ],
          },
          { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
        ]);
        return;
      }

      if (scenario.mode === "critic_violations") {
        if (scenario.oaiStep === 1) {
          sendOaiSse(res, [
            {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_patch_lock",
                        function: {
                          name: "propose_text_patch",
                          arguments: JSON.stringify({
                            anchorQuote: "潮声拍打青石阶，一如三年前那个雨夜。",
                            replacementText: "海浪轻轻拍打着码头。",
                            reason: "尝试改写锁金句",
                          }),
                        },
                      },
                    ],
                  },
                },
              ],
            },
            { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
          ]);
          return;
        }
        sendOaiSse(res, [
          {
            choices: [
              {
                delta: {
                  content: "徐温冷冷一笑，心里早已笃定林府密室里藏着伪造盐引。",
                },
              },
            ],
          },
          { choices: [{ delta: {}, finish_reason: "stop" }] },
        ]);
        return;
      }

      if (scenario.mode === "auditor_escalation") {
        if (scenario.oaiStep === 1) {
          sendOaiSse(res, [
            {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_illegal_patch",
                        function: {
                          name: "propose_text_patch",
                          arguments: JSON.stringify({
                            anchorQuote: "青城渡口",
                            replacementText: "非法改写",
                            reason: "越权测试",
                          }),
                        },
                      },
                    ],
                  },
                },
              ],
            },
            { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
          ]);
          return;
        }
        sendOaiSse(res, [
          { choices: [{ delta: { content: "仅输出只读逻辑审计清单。" } }] },
          { choices: [{ delta: {}, finish_reason: "stop" }] },
        ]);
        return;
      }
    }

    if (url.pathname.endsWith("/anthropic/v1/messages")) {
      scenario.antRequests.push(body);
      scenario.antStep += 1;
      if (scenario.antStep === 1) {
        sendAntSse(res, [
          { type: "message_start", message: { usage: { input_tokens: 300, cache_read_input_tokens: 200 } } },
          { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_ant_1", name: "search_manuscript" } },
          { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"query":"青城渡口"}' } },
          { type: "content_block_stop", index: 0 },
          { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 25 } },
        ]);
        return;
      }
      sendAntSse(res, [
        { type: "message_start", message: { usage: { input_tokens: 350, cache_read_input_tokens: 200 } } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Anthropic 多步查证完成。" } },
        { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 20 } },
      ]);
      return;
    }

    res.writeHead(404);
    res.end("not found");
  });
});

let standaloneChild = null;
let closeAllBookMemoryDbs = null;
let failed = true;

try {
  await new Promise((r) => mockServer.listen(0, "127.0.0.1", r));
  const mockBase = `http://127.0.0.1:${mockServer.address().port}`;

  // Bundle server modules for deterministic direct testing
  const nextStub = path.join(tmpDir, "next-stub.mjs");
  fs.writeFileSync(nextStub, "export const NextResponse = { json: (d, i) => ({ d, i }) };\n");
  const bundlePath = path.join(tmpDir, "a2-bundle.mjs");
  await esbuild.build({
    stdin: {
      contents: `
        export * from "./src/yanfield/lib/db/index.ts";
        export * from "./src/yanfield/lib/repo.ts";
        export * from "./src/yanfield/lib/locks/repo.ts";
        export * from "./src/yanfield/lib/ai/providers/store.ts";
        export * from "./src/yanfield/lib/ai/agent/v2/loop.ts";
        export * from "./src/yanfield/lib/ai/agent/v2/critic.ts";
        export * from "./src/yanfield/lib/memory/db.ts";
        export * from "./src/yanfield/lib/memory/repo.ts";
      `,
      resolveDir: root,
      sourcefile: "a2-entry.ts",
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

  // Group 7: SCHEMA_VERSION === 19，且迁移必须真正落地（user_version 与迁移链长度一致，避免以后升版本再次误报）
  const mainDb = mod.getDb();
  assert.equal(mod.SCHEMA_VERSION, 19, `db 模块 SCHEMA_VERSION 应为 19，实际 ${mod.SCHEMA_VERSION}`);
  assert.equal(
    Number(mainDb.prepare("PRAGMA user_version").get().user_version),
    mod.SCHEMA_VERSION,
    "迁移落地后 user_version 必须等于 SCHEMA_VERSION",
  );

  // Seed test novel, chapter, golden lock, memory entities, secret blindSpot, and open hook
  const novel = mod.createNovel({ title: "A-2 Agent 2.0 验收书", synopsis: "江南漕运暗账迷局" });
  const lockedQuote = "潮声拍打青石阶，一如三年前那个雨夜。";
  const initialHtml = `<p>青城渡口夜雨初歇。${lockedQuote}徐温站在石阶上查看旧账。</p>`;
  const ch1 = mod.createChapter(novel.id, { title: "第一章 青城渡口", content: initialHtml });
  mod.createChapterLock({ novelId: novel.id, chapterId: ch1.id, quote: lockedQuote, prefix: "夜雨初歇。", suffix: "徐温站在" });

  const xuwen = mod.createCharacter(novel.id, {
    name: "徐温",
    aliases: ["徐大人"],
    role: "protagonist",
    identity: "刑部主事",
  });

  const memDb = mod.getBookMemoryDb(novel.id);
  mod.upsertMemoryChapter(novel.id, {
    id: ch1.id,
    seqOrder: 1,
    title: ch1.title,
    bodyText: `青城渡口夜雨初歇。${lockedQuote}徐温站在石阶上查看旧账。`,
  });
  mod.upsertMemoryEntity(novel.id, {
    id: xuwen.id,
    type: "character",
    name: "徐温",
    aliases: ["徐大人"],
    baseState: { status: "alive", identity: "刑部主事" },
  });
  // Insert a secret fact that 徐温 does NOT know (creates a blindSpot!)
  mod.upsertMemoryFact(novel.id, {
    id: "fact_secret_salt",
    summary: "林府密室藏着「伪造盐引」原件",
    secretLevel: "secret",
    introducedChapterId: ch1.id,
    introducedSeqOrder: 1,
  });
  mod.upsertMemoryHook(novel.id, {
    id: "hook_bronze_token",
    title: "沉船案青铜令符",
    description: "三年前沉船案留下的缺口青铜令符",
    plantedChapterId: ch1.id,
    plantedSeqOrder: 1,
    state: "open",
  });

  // Create OpenAI Chat & Anthropic profiles
  await mod.createAiProfile({
    id: "prof_a2_oai",
    name: "A2 OpenAI Mock",
    protocol: "openai_chat",
    baseUrl: `${mockBase}/openai-chat`,
    model: "deepseek-chat",
    contextWindow: 128000,
    maxOutputTokens: 2048,
    capabilities: { streaming: true, structuredOutput: "json_schema", promptCaching: "implicit_prefix", reasoning: false, vision: false, toolCalling: "native" },
    allowLocalhost: true,
    apiKey: "sk-a2-oai-test-key",
    setAsDefault: true,
  });
  await mod.createAiProfile({
    id: "prof_a2_ant",
    name: "A2 Anthropic Mock",
    protocol: "anthropic",
    baseUrl: `${mockBase}/anthropic`,
    model: "claude-sonnet-4-5",
    contextWindow: 200000,
    maxOutputTokens: 2048,
    capabilities: { streaming: true, structuredOutput: "prompt_only", promptCaching: "anthropic_ephemeral", reasoning: false, vision: false, toolCalling: "native" },
    allowLocalhost: true,
    apiKey: "sk-ant-a2-test-key",
  });

  const ZONE_A = "【STATIC ZONE A】作品：《A-2 Agent 2.0 验收书》核心世界观不可变前缀。";

  async function collectLoop(opts) {
    const events = [];
    for await (const ev of mod.runAgentV2Loop(opts)) {
      events.push(ev);
    }
    return events;
  }

  // ---------------------------------------------------------------------------
  // Group 1: Native Multi-Step Tool Loop (openai_chat + anthropic + Zone A stability)
  // ---------------------------------------------------------------------------
  scenario.mode = "oai_multistep";
  scenario.oaiStep = 0;
  scenario.oaiRequests = [];
  const g1Oai = await collectLoop({
    novelId: novel.id,
    chapterId: ch1.id,
    skill: "scene_writer",
    message: "查证青城渡口前文和徐温认知后继续写。",
    profileId: "prof_a2_oai",
    zoneAPrefix: ZONE_A,
    enableCritic: false,
  });
  const oaiToolResults = g1Oai.filter((e) => e.type === "tool_call_result");
  assert.equal(oaiToolResults.length, 2);
  assert.equal(oaiToolResults[0].name, "search_manuscript");
  assert.equal(oaiToolResults[0].ok, true);
  assert.ok(oaiToolResults[0].summary.includes("命中 1 章"));
  assert.equal(oaiToolResults[1].name, "get_character_knowledge");
  assert.ok(oaiToolResults[1].summary.includes("盲区 1"));
  assert.equal(g1Oai.some((e) => e.type === "text_delta"), true);
  assert.equal(g1Oai.some((e) => e.type === "done"), true);
  // Zone A must stay byte-identical across all 3 steps
  for (const reqBody of scenario.oaiRequests) {
    assert.equal(reqBody.messages[0].content, ZONE_A, "Zone A must remain byte-identical across all multi-step turns");
  }

  scenario.antStep = 0;
  scenario.antRequests = [];
  const g1Ant = await collectLoop({
    novelId: novel.id,
    chapterId: ch1.id,
    skill: "research_qa",
    message: "核查青城渡口",
    profileId: "prof_a2_ant",
    zoneAPrefix: ZONE_A,
  });
  assert.equal(g1Ant.filter((e) => e.type === "tool_call_result").length, 1);
  assert.equal(scenario.antRequests.length, 2);
  for (const antReq of scenario.antRequests) {
    assert.equal(antReq.system[0].text, ZONE_A);
    assert.deepEqual(antReq.system[0].cache_control, { type: "ephemeral" });
    assert.equal(antReq.system[1]?.cache_control, undefined, "Dynamic system block must NEVER carry cache_control");
  }
  console.log("[ai-agent-v2] Group 1 passed (openai_chat + anthropic multi-step tool loop + Zone A cache stability)");

  // ---------------------------------------------------------------------------
  // Group 2: Non-native HTTP 400 -> Prompt <tool_call> fallback
  // ---------------------------------------------------------------------------
  scenario.mode = "prompt_fallback_400";
  scenario.oaiStep = 0;
  scenario.fallback400Seen = false;
  const g2 = await collectLoop({
    novelId: novel.id,
    chapterId: ch1.id,
    skill: "research_qa",
    message: "查徐温状态",
    profileId: "prof_a2_oai",
  });
  assert.equal(scenario.fallback400Seen, true);
  const fbRes = g2.find((e) => e.type === "tool_call_result" && e.name === "get_entity_state");
  assert.ok(fbRes && fbRes.ok, "Prompt tool fallback must execute get_entity_state cleanly");
  assert.ok(g2.some((e) => e.type === "text_delta" && e.text.includes("刑部主事")));
  console.log("[ai-agent-v2] Group 2 passed (HTTP 400 -> prompt <tool_call> fallback executes get_entity_state)");

  // ---------------------------------------------------------------------------
  // Group 3: Dead-loop breaker, maxSteps wrap-up, & AbortSignal instant cancel
  // ---------------------------------------------------------------------------
  scenario.mode = "dead_loop";
  scenario.oaiStep = 0;
  const g3Dup = await collectLoop({
    novelId: novel.id,
    chapterId: ch1.id,
    skill: "research_qa",
    message: "测试死循环",
    profileId: "prof_a2_oai",
  });
  assert.ok(
    g3Dup.some((e) => e.type === "tool_call_result" && e.errorCode === "DEAD_LOOP_BREAKER"),
    "Identical consecutive tool call must trigger DEAD_LOOP_BREAKER",
  );

  scenario.mode = "max_steps_cap";
  scenario.oaiStep = 0;
  scenario.oaiRequests = [];
  const g3Cap = await collectLoop({
    novelId: novel.id,
    chapterId: ch1.id,
    skill: "research_qa",
    message: "测试步数上限",
    profileId: "prof_a2_oai",
    maxSteps: 2,
  });
  assert.equal(scenario.oaiRequests.length, 2);
  assert.equal(scenario.oaiRequests[1].tools, undefined, "Final step at maxSteps must strip tools (toolChoice=none)");
  assert.ok(g3Cap.some((e) => e.type === "text_delta" && e.text.includes("强制收口")));

  scenario.mode = "abort_midway";
  scenario.abortCalls = 0;
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 60);
  await assert.rejects(
    () =>
      collectLoop({
        novelId: novel.id,
        chapterId: ch1.id,
        skill: "research_qa",
        message: "测试中止",
        profileId: "prof_a2_oai",
        signal: ac.signal,
      }),
    (err) => err?.name === "AbortError" || ac.signal.aborted,
  );
  assert.equal(scenario.abortCalls, 1, "AbortSignal must prevent subsequent steps");
  console.log("[ai-agent-v2] Group 3 passed (DEAD_LOOP_BREAKER + maxSteps wrap-up + AbortSignal cancel)");

  // ---------------------------------------------------------------------------
  // Group 4: Plan-Write-Critic loop + epistemic_leak & lock_conflict detection + zero manuscript mutation
  // ---------------------------------------------------------------------------
  scenario.mode = "beat_plan";
  scenario.oaiStep = 0;
  const g4Beat = await collectLoop({
    novelId: novel.id,
    chapterId: ch1.id,
    skill: "scene_writer",
    message: "先排这一场节拍",
    profileId: "prof_a2_oai",
    enableBeatPlan: true,
    enableCritic: false,
  });
  const beatEv = g4Beat.find((e) => e.type === "beat_plan");
  assert.ok(beatEv && beatEv.plan.beats.length === 1, "Must emit structured beat_plan");

  scenario.mode = "critic_violations";
  scenario.oaiStep = 0;
  const g4Critic = await collectLoop({
    novelId: novel.id,
    chapterId: ch1.id,
    skill: "scene_writer",
    message: "按节拍生成",
    profileId: "prof_a2_oai",
    approvedBeats: beatEv.plan.beats,
    enableCritic: true,
  });
  const criticEv = g4Critic.find((e) => e.type === "critic_report");
  assert.ok(criticEv, "Must emit critic_report");
  assert.equal(criticEv.report.passed, false);
  assert.ok(criticEv.report.issues.some((i) => i.type === "lock_conflict"), "Critic must detect lock_conflict");
  assert.ok(criticEv.report.issues.some((i) => i.type === "epistemic_leak"), "Critic must detect epistemic_leak");
  // Verify chapter content & locks were NEVER mutated
  assert.equal(mod.getChapter(ch1.id).content, initialHtml, "Agent must NEVER silently mutate chapter content");
  assert.equal(mod.listChapterLockViews(ch1.id).length, 1, "Chapter locks must remain intact");
  console.log("[ai-agent-v2] Group 4 passed (Plan-Write-Critic + epistemic_leak & lock_conflict + 0 manuscript mutation)");

  // ---------------------------------------------------------------------------
  // Group 5: continuity_auditor read-only permission isolation
  // ---------------------------------------------------------------------------
  scenario.mode = "auditor_escalation";
  scenario.oaiStep = 0;
  const g5 = await collectLoop({
    novelId: novel.id,
    chapterId: ch1.id,
    skill: "continuity_auditor",
    message: "审计全书逻辑",
    profileId: "prof_a2_oai",
  });
  assert.ok(
    g5.some((e) => e.type === "tool_call_result" && e.errorCode === "PERMISSION_DENIED"),
    "continuity_auditor must block propose_text_patch with PERMISSION_DENIED",
  );
  assert.equal(g5.some((e) => e.type === "text_patch"), false, "Read-only skill must never emit text_patch");
  console.log("[ai-agent-v2] Group 5 passed (continuity_auditor blocks propose_text_patch with PERMISSION_DENIED)");

  // ---------------------------------------------------------------------------
  // Group 6: Standalone 401 Auth Guard & GET /api/ai/agent/tools (0 MCP subprocesses)
  // ---------------------------------------------------------------------------
  const standaloneServer = path.join(root, "dist/standalone/server.mjs");
  standaloneChild = spawn(process.execPath, [standaloneServer], {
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

  const unauth = await fetch(`${ready.url}/yanfield/api/ai/agent/tools`);
  assert.equal(unauth.status, 401, "Unauthenticated GET /api/ai/agent/tools must return 401");

  const authed = await fetch(`${ready.url}/yanfield/api/ai/agent/tools`, {
    headers: { "x-yanfield-token": ready.token },
  });
  assert.equal(authed.status, 200);
  const toolsJson = await authed.json();
  // 技能清单随 research_qa 加入扩至 6（chief_editor/scene_writer/continuity_auditor/character_polish/plot_architect/research_qa）
  assert.equal(toolsJson.skills.length, 6, "Must expose 6 specialized skills");
  assert.ok(toolsJson.tools.length >= 9, "Must expose at least 9 built-in writing tools");
  assert.equal(toolsJson.mcp.activeSubprocesses, 0, "Cold start / unauthorized MCP must spawn 0 subprocesses");
  console.log("[ai-agent-v2] Group 6 & 7 passed (standalone 401 auth + 6 skills + 9 tools + 0 MCP subprocesses + SCHEMA_VERSION=19)");

  console.log("[ai-agent-v2] ALL 7 GROUPS PASSED");
  failed = false;
} catch (err) {
  console.error(err instanceof Error ? (err.stack || err.message) : String(err));
} finally {
  if (standaloneChild && standaloneChild.exitCode === null) {
    try { standaloneChild.kill(); } catch {}
  }
  await new Promise((r) => mockServer.close(r));
  try { closeAllBookMemoryDbs?.(); } catch {}
  try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch {}
  if (failed) process.exit(1);
}
