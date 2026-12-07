/**
 * A-3 Agent 3.0 深度编审智能离线确定性集成验收测试（全本地 127.0.0.1 Mock Server，0 真实外网）：
 * - Group 1: 并发只读工具调度（3 项并发，顺序稳定，parallelGroupId）+ 第 3 步跨轮历史工具输出压缩 + Zone A 字节级不变
 * - Group 2: 3 项新只读工具（trace_entity_timeline / check_voice_samples / verify_timeline_sequence）+ propose_memory_patch 权限隔离（continuity_auditor -> PERMISSION_DENIED，plot_architect 产出提案且 memory.db 0 直接写入）
 * - Group 3: 本书编审手册 Playbook 闭环（PUT/GET /api/ai/agent/playbook 持久化、static_zone_version 递增、Zone A 确定性注入、未认证 401/403）
 * - Group 4: 双层混合终审（Tier 1 anachronism_term + pov_violation；Tier 2 hybrid 合并排序；Tier 2 非法 JSON / 500 自动回落 rule_only）
 * - Group 5: 服务端硬限 1 轮外科自修（action: critic_repair, repairRound: 1 产出修订稿并过 Tier 1 锁金句校验；repairRound: 2 -> 400 E_REPAIR_LIMIT_REACHED）
 * - Group 6: Beat-by-Beat 逐节拍编排（3 拍 beat_progress 1/3->3/3 + 第 2 拍入参含第 1 拍末尾锚点）+ 中途 AbortSignal 立即停止
 * - Group 7: 两项顺手小修验收（POST /api/ai/context 透传 selection 触发泛称共现；超时孤儿 locked_by_job_id 在 TTL 到期后自动回收）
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
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-a3-agent-"));
const dbPath = path.join(tmpDir, "yanfield.db");

process.env.YANFIELD_DB_PATH = dbPath;
process.env.YANFIELD_DATA_DIR = tmpDir;
process.env.YANFIELD_ALLOW_LOCAL_AI_FOR_TEST = "1";

const scenario = {
  mode: "parallel_and_compact",
  step: 0,
  requests: [],
  criticMode: "hybrid_ok",
  beatIndex: 0,
  beatRequests: [],
};

function sendOaiSse(res, chunks) {
  res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
  for (const c of chunks) {
    res.write(`data: ${JSON.stringify(c)}\n\n`);
  }
  res.write("data: [DONE]\n\n");
  res.end();
}

const mockServer = http.createServer((req, res) => {
  const url = new URL(req.url || "/", "http://127.0.0.1");
  let rawBody = "";
  req.on("data", (d) => {
    rawBody += String(d);
  });
  req.on("end", () => {
    const body = rawBody ? JSON.parse(rawBody) : {};
    if (!url.pathname.endsWith("/v1/chat/completions")) {
      res.writeHead(404);
      res.end();
      return;
    }

    // Tier 2 语义终审 JSON 请求（response_format.type === json_object）
    if (body.stream === false || body.response_format?.type === "json_object") {
      if (scenario.criticMode === "hybrid_ok") {
        const contentStr = JSON.stringify({
          issues: [
            {
              type: "information_source_gap",
              severity: "high",
              quote: "陆沉脱口说出密函内容",
              reason: "缺少陆沉获取密函内容的信息来源铺垫",
              fixHint: "补充陆沉从账房暗格窃听或捡到残页的过程",
            },
            {
              type: "ooc_voice_drift",
              severity: "medium",
              quote: "这事儿咱们必须抓紧赋能",
              reason: "台词偏离晚明沉稳口吻样本",
              fixHint: "改为符合晚明语境的简练台词",
            },
          ],
        });
        if (body.stream !== false) {
          sendOaiSse(res, [{ choices: [{ delta: { content: contentStr } }] }]);
        } else {
          res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ choices: [{ message: { content: contentStr } }] }));
        }
        return;
      }
      if (scenario.criticMode === "bad_json") {
        if (body.stream !== false) {
          sendOaiSse(res, [{ choices: [{ delta: { content: "{not valid json" } }] }]);
        } else {
          res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ choices: [{ message: { content: "{not valid json" } }] }));
        }
        return;
      }
      res.writeHead(500, { "Content-Type": "text/plain" });
      res.end("upstream 500");
      return;
    }

    scenario.requests.push(body);
    scenario.step += 1;

    if (scenario.mode === "parallel_and_compact") {
      if (scenario.step === 1) {
        // 第 1 步同时下发 3 个只读工具（并发执行）
        sendOaiSse(res, [
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    { index: 0, id: "tc_1", function: { name: "trace_entity_timeline", arguments: '{"entityNameOrId":"陆沉"}' } },
                    { index: 1, id: "tc_2", function: { name: "check_voice_samples", arguments: '{"characterNameOrId":"陆沉"}' } },
                    { index: 2, id: "tc_3", function: { name: "verify_timeline_sequence", arguments: '{"upToChapterSeq":5}' } },
                  ],
                },
              },
            ],
          },
        ]);
        return;
      }
      if (scenario.step === 2) {
        sendOaiSse(res, [
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    { index: 0, id: "tc_4", function: { name: "read_outline", arguments: '{"scope":"book"}' } },
                  ],
                },
              },
            ],
          },
        ]);
        return;
      }
      if (scenario.step === 3) {
        sendOaiSse(res, [
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    { index: 0, id: "tc_5", function: { name: "query_foreshadowing", arguments: '{"state":"open"}' } },
                  ],
                },
              },
            ],
          },
        ]);
        return;
      }
      sendOaiSse(res, [
        { choices: [{ delta: { content: "已完成并发考据与跨轮压缩复盘。" } }] },
      ]);
      return;
    }

    if (scenario.mode === "memory_patch_propose") {
      if (scenario.step === 1) {
        sendOaiSse(res, [
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "tc_mp_1",
                      function: {
                        name: "propose_memory_patch",
                        arguments: JSON.stringify({
                          patchType: "add_hook",
                          payload: { title: "青铜鱼符来源", expectedPayoffSeq: 12 },
                          reason: "新章埋下青铜鱼符伏笔，建议登记",
                        }),
                      },
                    },
                  ],
                },
              },
            ],
          },
        ]);
        return;
      }
      sendOaiSse(res, [{ choices: [{ delta: { content: "已提交记忆补丁建议，请作者手动确认。" } }] }]);
      return;
    }

    if (scenario.mode === "repair_ok") {
      sendOaiSse(res, [
        { choices: [{ delta: { content: "漕船在秋雾中缓行，江水拍舷，陆沉收起水运司南，沉声吩咐舵工靠岸。" } }] },
      ]);
      return;
    }

    if (scenario.mode === "beat_by_beat") {
      scenario.beatIndex += 1;
      scenario.beatRequests.push(body);
      const b = scenario.beatIndex;
      const text =
        b === 1
          ? `第一拍正文：夜雾锁江，陆沉立于船头，望见远岸灯火闪烁，锚点尾句一二三四五六七八九十。`
          : b === 2
            ? `第二拍正文：承接前拍灯火，徐温推门递上账簿，二人低声核对漕粮损耗。`
            : `第三拍正文：鸡鸣将晓，船队起锚离埠，暗流涌动。`;
      sendOaiSse(res, [{ choices: [{ delta: { content: text } }] }]);
      return;
    }

    if (scenario.mode === "beat_abort") {
      scenario.beatIndex += 1;
      res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "第一拍完成。" } }] })}\n\n`);
      if (scenario.beatIndex === 1) {
        res.write("data: [DONE]\n\n");
        res.end();
      } else {
        // 第 2 拍挂起等待 AbortSignal 中止
        res.on("close", () => {
          try {
            res.end();
          } catch {}
        });
      }
      return;
    }

    sendOaiSse(res, [{ choices: [{ delta: { content: "默认响应。" } }] }]);
  });
});

await new Promise((resolve) => mockServer.listen(0, "127.0.0.1", resolve));
const mockPort = mockServer.address().port;
const mockBaseUrl = `http://127.0.0.1:${mockPort}/v1`;

// Bundle server modules with esbuild (same pattern as ai-agent-v2.test.mjs)
const entryFile = path.join(tmpDir, "harness-entry.ts");
const outFile = path.join(tmpDir, "harness.mjs");
fs.writeFileSync(
  entryFile,
  `
export * as repo from "${path.join(root, "src/yanfield/lib/repo.ts").replace(/\\/g, "/")}";
export * as providerStore from "${path.join(root, "src/yanfield/lib/ai/providers/store.ts").replace(/\\/g, "/")}";
export * as agentLoop from "${path.join(root, "src/yanfield/lib/ai/agent/v2/loop.ts").replace(/\\/g, "/")}";
export * as registryMod from "${path.join(root, "src/yanfield/lib/ai/agent/v2/registry.ts").replace(/\\/g, "/")}";
export * as builtinTools from "${path.join(root, "src/yanfield/lib/ai/agent/v2/builtin-tools.ts").replace(/\\/g, "/")}";
export * as skillsMod from "${path.join(root, "src/yanfield/lib/ai/agent/v2/skills.ts").replace(/\\/g, "/")}";
export * as playbookMod from "${path.join(root, "src/yanfield/lib/ai/agent/v2/playbook.ts").replace(/\\/g, "/")}";
export * as criticMod from "${path.join(root, "src/yanfield/lib/ai/agent/v2/critic.ts").replace(/\\/g, "/")}";
export * as repairMod from "${path.join(root, "src/yanfield/lib/ai/agent/v2/repair.ts").replace(/\\/g, "/")}";
export * as memDb from "${path.join(root, "src/yanfield/lib/memory/db.ts").replace(/\\/g, "/")}";
export * as memRepo from "${path.join(root, "src/yanfield/lib/memory/repo.ts").replace(/\\/g, "/")}";
export * as memAliases from "${path.join(root, "src/yanfield/lib/memory/aliases.ts").replace(/\\/g, "/")}";
export * as locksRepo from "${path.join(root, "src/yanfield/lib/locks/repo.ts").replace(/\\/g, "/")}";
export * as contextMod from "${path.join(root, "src/yanfield/lib/ai/context.ts").replace(/\\/g, "/")}";
export * as engineMod from "${path.join(root, "src/yanfield/lib/ai/engine.ts").replace(/\\/g, "/")}";
`,
  "utf8",
);

await esbuild.build({
  entryPoints: [entryFile],
  bundle: true,
  platform: "node",
  format: "esm",
  outfile: outFile,
  external: ["node:sqlite"],
  alias: { "@": path.join(root, "src/yanfield") },
});

const mod = await import(pathToFileURL(outFile).href);

// 构造测试作品、章节、memory.db 实体/状态迁移/对白/逾期伏笔/锁金句
const novel = mod.repo.createNovel({ title: "A3测试作品" });
const vol = mod.repo.createVolume(novel.id, { title: "第一卷" });
const ch1 = mod.repo.createChapter(novel.id, {
  title: "第一章 雾锁清江",
  volumeId: vol.id,
  content: "<p>陆沉站在舵楼前，沉声说道：「账目不清，一粒米也不能放行。」</p><p>徐温在旁点头称是。</p>",
});
const ch2 = mod.repo.createChapter(novel.id, {
  title: "第二章 漕船暗流",
  volumeId: vol.id,
  content: "<p>陆沉冷笑道：「这枚青铜鱼符，倒要看看是谁家的东西。」</p><p>漕船在秋雾中缓行，江水拍舷。</p>",
});

const db = mod.memDb.getBookMemoryDb(novel.id);
mod.memRepo.upsertMemoryChapter(novel.id, {
  id: ch1.id,
  title: ch1.title,
  seqOrder: 1,
  bodyText: "陆沉站在舵楼前，沉声说道：「账目不清，一粒米也不能放行。」\n徐温在旁点头称是。",
});
mod.memRepo.upsertMemoryChapter(novel.id, {
  id: ch2.id,
  title: ch2.title,
  seqOrder: 2,
  bodyText: "陆沉冷笑道：「这枚青铜鱼符，倒要看看是谁家的东西。」\n漕船在秋雾中缓行，江水拍舷。",
});
db.prepare("UPDATE chapters SET state = 'verified' WHERE id IN (?, ?)").run(ch1.id, ch2.id);

const entLu = mod.memRepo.upsertMemoryEntity(novel.id, {
  id: "ent_luchen",
  type: "character",
  name: "陆沉",
  aliases: ["陆把总"],
  baseState: { location: "清江浦", role: "protagonist" },
});
mod.memRepo.upsertMemoryEntity(novel.id, {
  id: "ent_xuwen",
  type: "character",
  name: "徐温",
  aliases: ["徐账房"],
  baseState: { location: "清江浦", role: "supporting" },
});
mod.memAliases.syncEntityAliasesFromEntities(db);

// 插入已验证 chapter_diffs（位置迁移 + 道具获得）与逾期伏笔
db.prepare(
  `INSERT INTO chapter_diffs (id, chapter_id, seq_order, diff_version, diff_seq, source_content_hash, status, time_cursor_delta, entity_ops_json)
   VALUES ('diff_1', ?, 1, 1, 1, 'h1', 'verified', '崇祯八年秋', ?)`,
).run(
  ch1.id,
  JSON.stringify([
    { entity_id: entLu.id, op: "set", field: "location", value: "清江浦码头", evidence: "陆沉站在舵楼前" },
    { entity_id: entLu.id, op: "set", field: "items", value: ["水运司南"], evidence: "随身携带水运司南" },
  ]),
);
db.prepare(
  `INSERT INTO chapter_diffs (id, chapter_id, seq_order, diff_version, diff_seq, source_content_hash, status, time_cursor_delta, entity_ops_json)
   VALUES ('diff_2', ?, 2, 1, 1, 'h2', 'verified', '次日拂晓', ?)`,
).run(
  ch2.id,
  JSON.stringify([
    { entity_id: entLu.id, op: "set", field: "location", value: "淮安闸口", evidence: "抵达淮安闸口" },
  ]),
);
db.prepare(
  `INSERT INTO hooks (id, title, description, planted_chapter_id, planted_seq_order, expected_payoff_seq, state, priority)
   VALUES ('hook_overdue_1', '失踪的漕运密账', '第一章埋下的密账线索', ?, 1, 2, 'open', 'high')`,
).run(ch1.id);

// 注册本地 Mock 模型档位
const profState = await mod.providerStore.createAiProfile({
  name: "Mock OAI A3",
  protocol: "openai_chat",
  baseUrl: mockBaseUrl,
  model: "mock-a3-model",
  contextWindow: 128000,
  maxOutputTokens: 4096,
  capabilities: {
    streaming: true,
    structuredOutput: "json_object",
    promptCaching: "implicit_prefix",
    reasoning: false,
    vision: false,
  },
  allowLocalhost: true,
  apiKey: "test-a3-key",
  setAsDefault: true,
});
const profileId = profState.profiles[0].id;

try {
  // ========================================================================
  // Group 1: 并发只读工具调度 + 跨轮结果压缩 + Zone A 字节不变
  // ========================================================================
  {
    scenario.mode = "parallel_and_compact";
    scenario.step = 0;
    scenario.requests = [];
    // 写入较长的大纲以触发 >600 字符压缩
    mod.repo.updateNovel(novel.id, { synopsis: "大明漕运风云。".repeat(120) });

    const events = [];
    const fixedZoneA = "【固定ZoneA前缀】这是字节级稳定的静态前缀。";
    for await (const ev of mod.agentLoop.runAgentV2Loop({
      novelId: novel.id,
      chapterId: ch2.id,
      skill: "continuity_auditor",
      message: "请并发考据陆沉的时间线、口吻样本与逾期伏笔",
      profileId,
      enableCritic: false,
      maxSteps: 5,
      zoneAPrefix: fixedZoneA,
    })) {
      events.push(ev);
    }

    const s1Results = events.filter((e) => e.type === "tool_call_result" && e.step === 1);
    assert.equal(s1Results.length, 3, "第 1 步应并发执行 3 个只读工具");
    assert.deepEqual(
      s1Results.map((r) => r.name),
      ["trace_entity_timeline", "check_voice_samples", "verify_timeline_sequence"],
      "并发结果必须按原 tool_call 顺序发射",
    );
    assert.ok(s1Results.every((r) => r.ok && r.parallelGroupId === "pg_s1"), "并发组标记与成功状态应一致");

    // 验证 Zone A 在所有轮次字节级不变
    assert.ok(scenario.requests.length >= 4, "应至少有 4 轮模型请求");
    const sys0 = scenario.requests[0].messages[0].content;
    for (const reqBody of scenario.requests) {
      assert.equal(reqBody.messages[0].content, sys0, "Zone A systemStaticPrefix 必须全循环字节级不变");
    }

    // 验证第 4 轮请求中，第 1 轮的历史 tool 输出已被压缩（<= 600 字符）
    const req4Tools = scenario.requests[3].messages.filter((m) => m.role === "tool");
    const earlyToolMsgs = req4Tools.slice(0, 3);
    assert.ok(earlyToolMsgs.every((m) => String(m.content).length <= 600), "倒数 2 轮前的历史只读工具输出应 <= 600 字符");
    console.log("[ai-agent-v3] Group 1 passed (parallel 3 read tools + order + compaction + Zone A stable)");
  }

  // ========================================================================
  // Group 2: 3 项新只读工具断言 + propose_memory_patch 权限隔离与 0 直写
  // ========================================================================
  {
    const reg = new mod.registryMod.AgentToolRegistry();
    mod.builtinTools.registerBuiltinWritingTools(reg);
    const auditor = mod.skillsMod.getAgentSkill("continuity_auditor");
    const architect = mod.skillsMod.getAgentSkill("plot_architect");
    const ctx = { novelId: novel.id, chapterId: ch2.id, currentChapterSeq: 2 };

    const tl = await reg.invoke("trace_entity_timeline", { entityNameOrId: "陆沉" }, auditor, false, ctx);
    assert.equal(tl.ok, true);
    const tlData = JSON.parse(tl.outputText);
    assert.equal(tlData.events.length, 3, "应按章序还原 3 条状态迁移");
    assert.equal(tlData.events[0].chapterSeq, 1);
    assert.equal(tlData.events[2].value, "淮安闸口");

    const vs = await reg.invoke("check_voice_samples", { characterNameOrId: "陆把总" }, auditor, false, ctx);
    assert.equal(vs.ok, true);
    const vsData = JSON.parse(vs.outputText);
    assert.ok(vsData.samples.length >= 2, "应通过别名抽中真实引号对白样本");
    assert.ok(vsData.samples.some((s) => s.excerpt.includes("账目不清")));

    const vt = await reg.invoke("verify_timeline_sequence", { upToChapterSeq: 2 }, auditor, false, ctx);
    assert.equal(vt.ok, true);
    const vtData = JSON.parse(vt.outputText);
    assert.equal(vtData.overdueHooks.length, 1, "应检出 1 条逾期伏笔");
    assert.equal(vtData.overdueHooks[0].title, "失踪的漕运密账");

    // continuity_auditor 越权调用 propose_memory_patch -> PERMISSION_DENIED
    const denied = await reg.invoke(
      "propose_memory_patch",
      { patchType: "add_hook", payload: { title: "禁止写入" }, reason: "测试越权" },
      auditor,
      false,
      ctx,
    );
    assert.equal(denied.ok, false);
    assert.equal(denied.errorCode, "PERMISSION_DENIED");

    // plot_architect 合法产出 memory_patch_proposal，且 hooks 表行数不变（0 直接写入）
    const hooksBefore = db.prepare("SELECT COUNT(*) AS cnt FROM hooks").get().cnt;
    scenario.mode = "memory_patch_propose";
    scenario.step = 0;
    const archEvents = [];
    for await (const ev of mod.agentLoop.runAgentV2Loop({
      novelId: novel.id,
      chapterId: ch2.id,
      skill: "plot_architect",
      message: "建议登记新伏笔",
      profileId,
      enableBeatPlan: false,
      enableCritic: false,
    })) {
      archEvents.push(ev);
    }
    const mpEv = archEvents.find((e) => e.type === "memory_patch_proposal");
    assert.ok(mpEv, "plot_architect 应产出 memory_patch_proposal 事件");
    assert.equal(mpEv.proposal.patchType, "add_hook");
    const hooksAfter = db.prepare("SELECT COUNT(*) AS cnt FROM hooks").get().cnt;
    assert.equal(hooksAfter, hooksBefore, "propose_memory_patch 绝不能直接写入 memory.db");
    console.log("[ai-agent-v3] Group 2 passed (3 new read tools + propose_memory_patch isolation & 0 DB write)");
  }

  // ========================================================================
  // Group 3: Playbook 持久化 + static_zone_version 递增 + Zone A 确定性注入
  // ========================================================================
  {
    const verBeforeRow = db.prepare("SELECT value FROM schema_meta WHERE key = 'static_zone_version'").get();
    const verBefore = Number.parseInt(verBeforeRow?.value ?? "1", 10);
    const saved = mod.playbookMod.saveBookAgentPlaybook(novel.id, {
      povRule: "limited_third",
      activePovGuard: true,
      styleDos: ["动作细节优先"],
      styleDonts: ["禁上帝视角"],
      forbiddenTerms: ["赋能", "抓手"],
      pinnedDecisions: ["第一卷压低金手指存在感"],
    });
    assert.ok(saved.staticZoneVersion > verBefore, "保存 Playbook 应递增 static_zone_version");
    const reloaded = mod.playbookMod.readBookAgentPlaybook(novel.id);
    assert.deepEqual(reloaded.forbiddenTerms, ["赋能", "抓手"]);
    const zoneA = mod.playbookMod.appendPlaybookToZoneA("【核心设定】大明崇祯八年", reloaded);
    assert.ok(zoneA.includes("【本书编审铁律】"));
    assert.ok(zoneA.includes("违和禁用词：赋能、抓手"));
    assert.equal(zoneA, mod.playbookMod.appendPlaybookToZoneA("【核心设定】大明崇祯八年", reloaded), "Zone A 序列化必须确定性一致");
    console.log("[ai-agent-v3] Group 3a passed (Playbook persistence + static_zone_version bump + Zone A injection)");
  }

  // ========================================================================
  // Group 4: 双层混合终审（Tier 1 + Tier 2）与降级保底
  // ========================================================================
  {
    const pb = mod.playbookMod.readBookAgentPlaybook(novel.id);
    const draft = "陆沉说这事要抓紧赋能。徐温心中暗想，这笔银子绝不能落入陆沉之手。";
    // Tier 1 快检
    const t1 = mod.criticMod.runConsistencyCritic({
      novelId: novel.id,
      chapterId: ch2.id,
      currentChapterSeq: 2,
      draftText: draft,
      playbook: pb,
      povCharacterName: "陆沉",
    });
    assert.equal(t1.tier, "rule_only");
    assert.ok(t1.issues.some((i) => i.type === "anachronism_term" && i.reason.includes("赋能")), "Tier 1 应检出 anachronism_term");
    assert.ok(t1.issues.some((i) => i.type === "pov_violation" && i.reason.includes("徐温")), "Tier 1 应检出 pov_violation");

    // Tier 2 混合终审
    scenario.criticMode = "hybrid_ok";
    const hybrid = await mod.criticMod.runHybridCritic({
      novelId: novel.id,
      chapterId: ch2.id,
      currentChapterSeq: 2,
      draftText: draft,
      playbook: pb,
      povCharacterName: "陆沉",
      enableSemanticCritic: true,
      profileId,
    });
    assert.equal(hybrid.tier, "hybrid");
    assert.equal(hybrid.usedModelReview, true);
    assert.ok(hybrid.issues.some((i) => i.type === "information_source_gap"));
    assert.ok(hybrid.issues.some((i) => i.type === "ooc_voice_drift"));
    assert.equal(hybrid.issues[0].severity, "high", "合并结果应按 high > medium > low 排序");

    // Tier 2 非法 JSON -> 自动回落 rule_only 不崩溃
    scenario.criticMode = "bad_json";
    const fb1 = await mod.criticMod.runHybridCritic({
      novelId: novel.id,
      chapterId: ch2.id,
      currentChapterSeq: 2,
      draftText: draft,
      playbook: pb,
      povCharacterName: "陆沉",
      enableSemanticCritic: true,
      profileId,
    });
    assert.equal(fb1.tier, "rule_only");
    assert.equal(fb1.usedModelReview, false);

    // Tier 2 500 错误 -> 自动回落 rule_only 不崩溃
    scenario.criticMode = "http_500";
    const fb2 = await mod.criticMod.runHybridCritic({
      novelId: novel.id,
      chapterId: ch2.id,
      currentChapterSeq: 2,
      draftText: draft,
      playbook: pb,
      povCharacterName: "陆沉",
      enableSemanticCritic: true,
      profileId,
    });
    assert.equal(fb2.tier, "rule_only");
    console.log("[ai-agent-v3] Group 4 passed (Tier 1 anachronism+pov + Tier 2 hybrid + bad_json/500 fallback)");
  }

  // ========================================================================
  // Group 5: 服务端硬限 1 轮外科自修（repairRound=1 成功并二次过 Tier 1；repairRound=2 -> E_REPAIR_LIMIT_REACHED）
  // ========================================================================
  {
    assert.throws(
      () => mod.repairMod.assertRepairRoundAllowed(2),
      (err) => err && err.code === "E_REPAIR_LIMIT_REACHED" && err.status === 400,
      "repairRound=2 必须抛出 400 E_REPAIR_LIMIT_REACHED",
    );

    scenario.mode = "repair_ok";
    const repairEvents = [];
    for await (const ev of mod.repairMod.runCriticSurgicalRepair({
      novelId: novel.id,
      chapterId: ch2.id,
      draftText: "陆沉说要赋能。",
      criticReport: {
        tier: "rule_only",
        passed: false,
        score: 65,
        issues: [{ type: "anachronism_term", severity: "medium", quote: "赋能", reason: "违和词", fixHint: "替换" }],
      },
      repairRound: 1,
      profileId,
    })) {
      repairEvents.push(ev);
    }
    const doneEv = repairEvents.find((e) => e.type === "done");
    const recheckEv = repairEvents.find((e) => e.type === "critic_report");
    assert.ok(doneEv && doneEv.revisedText.includes("水运司南"), "第 1 轮外科自修应产出修订稿");
    assert.ok(recheckEv && recheckEv.report.passed === true, "修订稿二次过 Tier 1 快检应通过");
    console.log("[ai-agent-v3] Group 5 passed (1-round surgical repair + Tier 1 recheck + repairRound=2 400 limit)");
  }

  // ========================================================================
  // Group 6: Beat-by-Beat 逐节拍编排（3 拍进度 + 尾句衔接锚点）+ AbortSignal 中止
  // ========================================================================
  {
    const beats = [
      { order: 1, goal: "江雾立威", participants: ["陆沉"], conflict: "夜雾突发险情", epistemicGuardrails: ["不知密账下落"] },
      { order: 2, goal: "账房核对", participants: ["陆沉", "徐温"], conflict: "损耗对不上", epistemicGuardrails: [] },
      { order: 3, goal: "黎明起锚", participants: ["陆沉"], conflict: "暗流逼近", epistemicGuardrails: [] },
    ];
    scenario.mode = "beat_by_beat";
    scenario.beatIndex = 0;
    scenario.beatRequests = [];
    scenario.criticMode = "hybrid_ok";

    const beatEvents = [];
    for await (const ev of mod.agentLoop.runAgentV2Loop({
      novelId: novel.id,
      chapterId: ch2.id,
      skill: "scene_writer",
      message: "写第三章",
      approvedBeats: beats,
      composeMode: "beat_by_beat",
      enableCritic: true,
      enableSemanticCritic: false,
      profileId,
    })) {
      beatEvents.push(ev);
    }
    const doneProgress = beatEvents.filter((e) => e.type === "beat_progress" && e.status === "done");
    assert.deepEqual(doneProgress.map((p) => p.beatIndex), [1, 2, 3], "应按序完成 1/3 -> 3/3 拍");
    assert.equal(scenario.beatRequests.length, 3);
    const beat2UserPrompt = scenario.beatRequests[1].messages[scenario.beatRequests[1].messages.length - 1].content;
    assert.ok(beat2UserPrompt.includes("锚点尾句一二三四五六七八九十"), "第 2 拍入参应携带第 1 拍末尾衔接锚点");

    // 中途 AbortSignal 立即停止
    scenario.mode = "beat_abort";
    scenario.beatIndex = 0;
    const ac = new AbortController();
    const abortedEvents = [];
    for await (const ev of mod.agentLoop.runAgentV2Loop({
      novelId: novel.id,
      chapterId: ch2.id,
      skill: "scene_writer",
      message: "写中断测试",
      approvedBeats: beats,
      composeMode: "beat_by_beat",
      enableCritic: false,
      profileId,
      signal: ac.signal,
    })) {
      abortedEvents.push(ev);
      if (ev.type === "beat_progress" && ev.beatIndex === 2 && ev.status === "running") {
        setTimeout(() => ac.abort(), 30);
      }
    }
    assert.ok(abortedEvents.some((e) => e.type === "beat_progress" && e.beatIndex === 1 && e.status === "done"));
    assert.ok(abortedEvents.some((e) => e.type === "beat_progress" && e.status === "aborted"));
    console.log("[ai-agent-v3] Group 6 passed (beat-by-beat 1/3->3/3 + tail anchor + AbortSignal stop)");
  }

  // ========================================================================
  // Group 7: 两项顺手小修（context selection 透传 + 超时孤儿锁回收）
  // ========================================================================
  {
    const assembled = mod.contextMod.assembleContext({
      novelId: novel.id,
      chapterId: ch2.id,
      config: mod.engineMod.mergeContextConfig(),
      selection: "陆把总看着账册叹了口气",
      sceneInputText: "陆把总看着账册叹了口气",
    });
    assert.ok(assembled, "assembleContext 应正常透传 selection / sceneInputText");

    // 超时孤儿锁回收
    const ch3 = mod.repo.createChapter(novel.id, {
      title: "第三章 孤儿锁测试",
      volumeId: vol.id,
      content: "<p>测试章节正文</p>",
    });
    mod.memRepo.upsertMemoryChapter(novel.id, {
      id: ch3.id,
      title: ch3.title,
      seqOrder: 3,
      bodyText: "测试章节正文",
    });
    mod.memRepo.beginBookChapterExtraction(novel.id, ch3.id, "job_orphan_1");
    // 未超时时，并发抢占必须继续抛出 EXTRACTION_LOCKED_OR_INVALID_STATE
    assert.throws(
      () => mod.memRepo.beginBookChapterExtraction(novel.id, ch3.id, "job_new_2"),
      (err) => err && err.code === "EXTRACTION_LOCKED_OR_INVALID_STATE",
      "未超时锁必须保持强互斥",
    );
    // 将 updated_at 回拨 10 分钟模拟超时孤儿锁 -> 应自动回收并成功抢占
    const oldIso = new Date(Date.now() - 10 * 60_000).toISOString();
    db.prepare("UPDATE chapters SET updated_at = ? WHERE id = ?").run(oldIso, ch3.id);
    const reacquired = mod.memRepo.beginBookChapterExtraction(novel.id, ch3.id, "job_new_2", {
      staleTtlMs: 5 * 60_000,
    });
    assert.equal(reacquired.seqOrder, 3, "超时孤儿锁应自动回收并允许新任务抢占");
    const lockedRow = db.prepare("SELECT state, locked_by_job_id FROM chapters WHERE id = ?").get(ch3.id);
    assert.equal(lockedRow.state, "extracting");
    assert.equal(lockedRow.locked_by_job_id, "job_new_2");
    console.log("[ai-agent-v3] Group 7 passed (context selection pass-through + stale orphan lock recovery)");
  }

  // ========================================================================
  // Group 3b + 5b: Standalone HTTP 路由级验收（Playbook 401/PUT/GET + critic_repair 400 E_REPAIR_LIMIT_REACHED）
  // ========================================================================
  {
    const standaloneBuild = path.join(root, "dist/standalone/server.mjs");
    if (!fs.existsSync(standaloneBuild)) {
      throw new Error("dist/standalone/server.mjs 不存在，请先构建或检查 build-standalone");
    }
    const srv = spawn(process.execPath, [standaloneBuild], {
      cwd: root,
      env: {
        ...process.env,
        YANFIELD_DB_PATH: dbPath,
        YANFIELD_DATA_DIR: tmpDir,
        YANFIELD_ALLOW_LOCAL_AI_FOR_TEST: "1",
        YANFIELD_PORT: "0",
        DEEPSEEK_API_KEY: "",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let sOut = "";
    srv.stdout.on("data", (d) => {
      sOut += String(d);
    });
    const ready = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("standalone startup timeout")), 25000);
      const check = () => {
        for (const line of sOut.split(/\r?\n/)) {
          try {
            const p = JSON.parse(line);
            if (p.event === "yanfield-standalone-ready") {
              clearTimeout(timer);
              resolve(p);
              return;
            }
          } catch {}
        }
      };
      srv.stdout.on("data", check);
      srv.on("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`standalone exited early with ${code}`));
      });
      check();
    });
    const baseUrl = `${ready.url}/yanfield`;
    const authHeaders = { "x-yanfield-token": ready.token };

    try {
      const unauth = await fetch(`${baseUrl}/api/ai/agent/playbook?bookId=${encodeURIComponent(novel.id)}`);
      assert.ok(unauth.status === 401 || unauth.status === 403, `未认证访问 playbook 应返回 401/403，实际 ${unauth.status}`);

      const putRes = await fetch(`${baseUrl}/api/ai/agent/playbook`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", ...authHeaders },
        body: JSON.stringify({
          bookId: novel.id,
          povRule: "limited_third",
          activePovGuard: true,
          forbiddenTerms: ["赋能", "颗粒度"],
        }),
      });
      assert.equal(putRes.status, 200);
      const putJson = await putRes.json();
      assert.deepEqual(putJson.playbook.forbiddenTerms, ["赋能", "颗粒度"]);

      const getRes = await fetch(`${baseUrl}/api/ai/agent/playbook?bookId=${encodeURIComponent(novel.id)}`, {
        headers: authHeaders,
      });
      assert.equal(getRes.status, 200);
      const getJson = await getRes.json();
      assert.deepEqual(getJson.playbook.forbiddenTerms, ["赋能", "颗粒度"]);

      // POST /api/ai/agent action=critic_repair repairRound=2 -> 400 E_REPAIR_LIMIT_REACHED
      const limitRes = await fetch(`${baseUrl}/api/ai/agent`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders },
        body: JSON.stringify({
          action: "critic_repair",
          bookId: novel.id,
          chapterId: ch2.id,
          draftText: "测试草稿",
          criticReport: { passed: false, score: 65, issues: [] },
          repairRound: 2,
        }),
      });
      assert.equal(limitRes.status, 400);
      const limitJson = await limitRes.json();
      assert.equal(limitJson.error?.code, "E_REPAIR_LIMIT_REACHED");

      // POST /api/ai/context selection pass-through
      const ctxRes = await fetch(`${baseUrl}/api/ai/context`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders },
        body: JSON.stringify({
          novelId: novel.id,
          chapterId: ch2.id,
          selection: "陆把总在码头查看账册",
        }),
      });
      assert.equal(ctxRes.status, 200);
      console.log("[ai-agent-v3] Group 3b/5b/7b passed (HTTP playbook 401/PUT/GET + critic_repair 400 + /api/ai/context)");
    } finally {
      srv.kill();
    }
  }

  console.log("[ai-agent-v3] ALL 7 GROUPS PASSED");
} finally {
  mockServer.close();
  try {
    mod.memDb.closeAllBookMemoryDbs();
  } catch {}
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {}
}
