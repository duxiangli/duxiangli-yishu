/**
 * 全能工作助手 / 全能主编（chief_editor）多阶段编排离线确定性回归测试（127.0.0.1 Mock Server，0 外网）：
 * - Group 1: 意图规划（纯审计 / 全面精修 / 局部改写+核对 / 纯润色 4 种典型自然语言诉求精准匹配阶段）
 * - Group 2: 异构模型接力（audit / rewrite / writing 三槽位模型在同一轮全面精修中自动接力调度）
 * - Group 3: 证伪分流与分歧暂停（过滤无双边证据误报 + 档案串号自动分流 memory_patch_proposal + pauseOnMajorFork 暂停 + resumeFromRunId 直连阶段 3–5）
 * - Group 4: 改后回检与自动回炉（润色故意引入「竟然」/现代词「逻辑」/Markdown 污染 -> 回检拦截并触发 1 次定向回炉 -> 干净落入 AgentReview 并带 logic_fix / polish 来源标签）
 * - Group 5: 0 补丁防污染回归（纯审计与仅档案场景 0 审阅单元，严格遵守 prose-purity-gate 与 SCHEMA_VERSION = 19）
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-chief-editor-"));
const dbPath = path.join(tmpDir, "yanfield.db");

process.env.YANFIELD_DB_PATH = dbPath;
process.env.YANFIELD_DATA_DIR = tmpDir;
process.env.YANFIELD_ALLOW_LOCAL_AI_FOR_TEST = "1";

const scenario = {
  mode: "heterogeneous_full_refine",
  requests: [],
  callCount: 0,
};

function sendOaiSse(res, chunks) {
  res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
  for (const c of chunks) {
    res.write(`data: ${JSON.stringify(c)}\n\n`);
  }
  res.write("data: [DONE]\n\n");
  res.end();
}

function sendToolCall(res, calls) {
  sendOaiSse(res, [
    {
      choices: [
        {
          delta: {
            tool_calls: calls.map((c, index) => ({
              index,
              id: `tc_ce_${scenario.callCount}_${index}`,
              function: { name: c.name, arguments: JSON.stringify(c.args) },
            })),
          },
        },
      ],
    },
  ]);
}

function sendText(res, content) {
  sendOaiSse(res, [{ choices: [{ delta: { content } }] }]);
}

const mockServer = http.createServer((req, res) => {
  const url = new URL(req.url || "/", "http://127.0.0.1");
  let raw = "";
  req.on("data", (d) => {
    raw += String(d);
  });
  req.on("end", () => {
    if (!url.pathname.endsWith("/v1/chat/completions")) {
      res.writeHead(404);
      res.end();
      return;
    }
    const body = raw ? JSON.parse(raw) : {};
    scenario.callCount += 1;
    scenario.requests.push({ model: body.model, messages: body.messages, tools: body.tools });
    const sysText = (body.messages || [])
      .filter((m) => m.role === "system")
      .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
      .join("\n");
    const hasToolResult = (body.messages || []).some((m) => m.role === "tool");

    // -----------------------------------------------------------------------
    // Mode A: 异构模型接力（审 -> 核 -> 修 -> 润 -> 检）
    // -----------------------------------------------------------------------
    if (scenario.mode === "heterogeneous_full_refine") {
      if (sysText.includes("分维深度审计")) {
        sendText(
          res,
          [
            "一、优先修改清单",
            "1. [error] [正文硬伤] 器物名称与前章不一致",
            "【定位】当前章 [P1]「踩着跳板登岸」与第1章 [P2]「搭板」冲突。",
            "【改法】统一改为「搭板」。",
            "",
            "二、简要核验结论",
            "其余设定自洽。",
          ].join("\n"),
        );
        return;
      }
      if (sysText.includes("阶段 3 纪律")) {
        if (!hasToolResult) {
          sendToolCall(res, [
            {
              name: "propose_text_patch",
              args: {
                paragraphIndex: 1,
                anchorQuote: "陆沉踩着跳板登岸，手里提着一盏防风灯笼。",
                replacementText: "陆沉踩着搭板登岸，手里提着一盏防风灯笼。",
                reason: "沿用前章名词「搭板」",
              },
            },
          ]);
        } else {
          sendText(res, "已完成逻辑修复。");
        }
        return;
      }
      if (sysText.includes("阶段 4 减法润色指令")) {
        if (!hasToolResult) {
          sendToolCall(res, [
            {
              name: "propose_text_patch",
              args: {
                paragraphIndex: 2,
                anchorQuote: "老掌柜死死盯着账本，竟然半天说不出话。",
                replacementText: "老掌柜盯着账本，半天说不出话。",
                reason: "删去高频加重副词「死死」「竟然」",
              },
            },
          ]);
        } else {
          sendText(res, "已完成减法润色。");
        }
        return;
      }
      sendText(res, "已处理完成。");
      return;
    }

    // -----------------------------------------------------------------------
    // Mode B: 证伪分流 + 重大分歧暂停 + 续跑直连阶段 3–5
    // -----------------------------------------------------------------------
    if (scenario.mode === "critic_pause_and_resume") {
      if (sysText.includes("分维深度审计")) {
        sendText(
          res,
          [
            "一、优先修改清单",
            "1. [error] [正文硬伤] 器物名称冲突",
            "【定位】当前章 [P1]「踩着跳板登岸」与第1章 [P2]「搭板」不统一。",
            "【改法】统一改为「搭板」。",
            "2. [warn] [正文硬伤] 感觉此处气氛稍微有点怪",
            "【定位】印象里不太自然。",
            "【改法】建议调整。",
            "3. [warn] [档案串号/过期] arch_bad 错把第2章记成第1章",
            "【定位】档案 arch_bad 与真实目录不符。",
            "【改法】仅提交记忆补丁，不动正文。",
            "4. [warn] [前章遗留矛盾] 碎银数量与第1章不一致",
            "【定位】当前章 [P2] 与第1章 [P4] 银两数冲突。",
            "【改法】方案①改本章（代价：需重写后文讨价）；方案②回改第1章。请作者拍板。",
          ].join("\n"),
        );
        return;
      }
      if (sysText.includes("阶段 3 纪律")) {
        if (!hasToolResult) {
          sendToolCall(res, [
            {
              name: "propose_text_patch",
              args: {
                paragraphIndex: 1,
                anchorQuote: "陆沉踩着跳板登岸，手里提着一盏防风灯笼。",
                replacementText: "陆沉踩着搭板登岸，手里提着一盏防风灯笼。",
                reason: "按作者拍板修正搭板称谓",
              },
            },
          ]);
        } else {
          sendText(res, "已按拍板完成修复。");
        }
        return;
      }
      sendText(res, "润色完成，无新增修改。");
      return;
    }

    // -----------------------------------------------------------------------
    // Mode C: 改后回检拦截 + 自动触发 1 次定向回炉修正
    // -----------------------------------------------------------------------
    if (scenario.mode === "verify_and_retry") {
      if (sysText.includes("分维深度审计")) {
        sendText(
          res,
          [
            "一、优先修改清单",
            "1. [error] [正文硬伤] 称谓笔误",
            "【定位】当前章 [P1]「踩着跳板登岸」与第1章 [P2]「搭板」冲突。",
            "【改法】改为「搭板」。",
          ].join("\n"),
        );
        return;
      }
      if (sysText.includes("阶段 3 纪律")) {
        if (!hasToolResult) {
          sendToolCall(res, [
            {
              name: "propose_text_patch",
              args: {
                paragraphIndex: 1,
                anchorQuote: "陆沉踩着跳板登岸，手里提着一盏防风灯笼。",
                replacementText: "陆沉踩着搭板登岸，手里提着一盏防风灯笼。",
                reason: "统一器物名「搭板」",
              },
            },
          ]);
        } else {
          sendText(res, "阶段 3 完成。");
        }
        return;
      }
      if (sysText.includes("阶段 4 减法润色指令")) {
        if (!hasToolResult) {
          // 故意在润色阶段引入新加重词「竟然」和古代出戏词「逻辑」，触发阶段 5 回检与定向回炉
          sendToolCall(res, [
            {
              name: "propose_text_patch",
              args: {
                paragraphIndex: 2,
                anchorQuote: "老掌柜盯着账本，沉默片刻才抬头。",
                replacementText: "老掌柜竟然理清了这笔账的逻辑，沉默片刻才抬头。",
                reason: "润色心理节奏",
              },
            },
          ]);
        } else {
          sendText(res, "阶段 4 完成。");
        }
        return;
      }
      if (sysText.includes("改后回检失败清单")) {
        if (!hasToolResult) {
          sendToolCall(res, [
            {
              name: "propose_text_patch",
              args: {
                paragraphIndex: 2,
                anchorQuote: "老掌柜盯着账本，沉默片刻才抬头。",
                replacementText: "老掌柜合上账本，沉默片刻才抬头。",
                reason: "回炉去加重词与现代词",
              },
            },
          ]);
        } else {
          sendText(res, "回炉修正完成。");
        }
        return;
      }
      sendText(res, "完成。");
      return;
    }

    // -----------------------------------------------------------------------
    // Mode D: 纯深度审计（0 补丁防污染）
    // -----------------------------------------------------------------------
    if (scenario.mode === "pure_audit") {
      sendText(
        res,
        [
          "一、优先修改清单",
          "1. [warn] [档案串号/过期] 仅记忆档案滞后，正文无硬伤。",
          "【定位】arch_1 滞后于第2章正文。",
          "【改法】仅提交记忆补丁，不动正文。",
          "",
          "二、简要核验结论",
          "当前章正文逻辑通顺，无需修改。",
        ].join("\n"),
      );
      return;
    }

    sendText(res, "ok");
  });
});

async function buildBundle() {
  const entryPath = path.join(tmpDir, "entry.ts");
  const outPath = path.join(tmpDir, "bundle.mjs");
  fs.writeFileSync(
    entryPath,
    `
export * as dbMod from ${JSON.stringify(path.join(root, "src/yanfield/lib/db/index.ts"))};
export * as repo from ${JSON.stringify(path.join(root, "src/yanfield/lib/repo.ts"))};
export * as chiefMod from ${JSON.stringify(path.join(root, "src/yanfield/lib/ai/agent/v2/chief-editor.ts"))};
export * as skillsMod from ${JSON.stringify(path.join(root, "src/yanfield/lib/ai/agent/v2/skills.ts"))};
export * as agentRunMod from ${JSON.stringify(path.join(root, "src/yanfield/lib/ai/agent/run.ts"))};
export * as reviewMod from ${JSON.stringify(path.join(root, "src/yanfield/lib/editor/agent-review.ts"))};
export * as handOffMod from ${JSON.stringify(path.join(root, "src/yanfield/lib/editor/hand-off.ts"))};
export * as aiProfilesStore from ${JSON.stringify(path.join(root, "src/yanfield/lib/ai/providers/store.ts"))};
`,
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
    alias: { "@": path.join(root, "src/yanfield") },
    logLevel: "silent",
  });
  return import(pathToFileURL(outPath).href);
}

let mod = null;

try {
  await new Promise((resolve) => mockServer.listen(0, "127.0.0.1", resolve));
  const { port } = mockServer.address();
  const baseUrl = `http://127.0.0.1:${port}/v1`;

  mod = await buildBundle();
  const { dbMod, repo, chiefMod, skillsMod, agentRunMod, reviewMod, handOffMod, aiProfilesStore } = mod;

  assert.equal(dbMod.getDb().prepare("PRAGMA user_version").get().user_version, 19, "SCHEMA_VERSION 必须保持 19 不变");
  assert.equal(skillsMod.AGENT_SKILLS[0].id, "chief_editor", "chief_editor 必须排在快捷技能栏首位");
  assert.equal(skillsMod.AGENT_SKILLS[0].label, "全能助手");

  // =========================================================================
  // Group 1: 意图规划测试（4 种典型自然语言诉求）
  // =========================================================================
  {
    const pFull = chiefMod.planChiefEditorStages("请对本章做全面精修，查漏并润色");
    assert.deepEqual(pFull.stages, ["audit", "critic", "logic_fix", "polish", "self_verify"]);
    assert.equal(pFull.readOnlyIntent, false);

    const pAudit = chiefMod.planChiefEditorStages("只做深度审计，帮我挑刺");
    assert.deepEqual(pAudit.stages, ["audit", "critic"]);
    assert.equal(pAudit.readOnlyIntent, true);

    const pRewrite = chiefMod.planChiefEditorStages("把这一段改成紧张对峙并核对人设");
    assert.deepEqual(pRewrite.stages, ["audit", "rewrite", "self_verify"]);
    assert.equal(pRewrite.auditFocus, "targeted");

    const pPolish = chiefMod.planChiefEditorStages("去 AI 味润色对话，别动剧情");
    assert.deepEqual(pPolish.stages, ["polish", "self_verify"]);
    assert.equal(pPolish.readOnlyIntent, false);

    console.log("[ai-chief-editor] Group 1 passed (intent planning for 4 natural-language prompts)");
  }

  // 配置 3 个异构槽位模型：audit / rewrite / writing
  const pAuditState = await aiProfilesStore.createAiProfile({
    name: "Audit Strong",
    protocol: "openai_chat",
    baseUrl,
    model: "model-audit-strong",
    contextWindow: 128000,
    maxOutputTokens: 4096,
    capabilities: { streaming: true, structuredOutput: "json_object", promptCaching: "implicit_prefix", reasoning: false, vision: false },
    allowLocalhost: true,
    apiKey: "k-audit",
    setAsDefault: true,
  });
  const auditProfId = pAuditState.profiles[0].id;

  const pRewriteState = await aiProfilesStore.createAiProfile({
    name: "Rewrite Sharp",
    protocol: "openai_chat",
    baseUrl,
    model: "model-rewrite-sharp",
    contextWindow: 128000,
    maxOutputTokens: 4096,
    capabilities: { streaming: true, structuredOutput: "json_object", promptCaching: "implicit_prefix", reasoning: false, vision: false },
    allowLocalhost: true,
    apiKey: "k-rewrite",
  });
  const rewriteProfId = pRewriteState.profiles.find((p) => p.model === "model-rewrite-sharp").id;

  const pWriteState = await aiProfilesStore.createAiProfile({
    name: "Writing Literary",
    protocol: "openai_chat",
    baseUrl,
    model: "model-writing-literary",
    contextWindow: 128000,
    maxOutputTokens: 4096,
    capabilities: { streaming: true, structuredOutput: "json_object", promptCaching: "implicit_prefix", reasoning: false, vision: false },
    allowLocalhost: true,
    apiKey: "k-write",
  });
  const writingProfId = pWriteState.profiles.find((p) => p.model === "model-writing-literary").id;

  await aiProfilesStore.patchAiProfiles({
    roleAssignments: {
      audit: auditProfId,
      rewrite: rewriteProfId,
      writing: writingProfId,
      extraction: auditProfId,
      utility: writingProfId,
    },
  });

  const novel = repo.createNovel({
    title: "运河夜话",
    genre: "历史架空",
    tags: ["晚明", "漕运"],
    synopsis: "晚明运河码头的账目与人心。",
    styleGuide: "严禁现代词汇。",
  });
  repo.saveNovelOutline(novel.id, {
    premise: "晚明码头求生",
    theme: "权谋",
    tone: "写实古风",
    worldRules: ["严禁使用现代工业词与互联网词"],
  });

  const chHtml = [
    "<p>陆沉踩着跳板登岸，手里提着一盏防风灯笼。</p>",
    "<p>老掌柜死死盯着账本，竟然半天说不出话。</p>",
  ].join("\n");
  const chapter = repo.createChapter(novel.id, { title: "第二章 码头对账", content: chHtml });

  // =========================================================================
  // Group 2: 异构模型接力测试（audit -> rewrite -> writing）
  // =========================================================================
  {
    scenario.mode = "heterogeneous_full_refine";
    scenario.requests = [];
    scenario.callCount = 0;

    let finalRun;
    const stageUpdates = [];
    for await (const ev of agentRunMod.runAgent({
      novelId: novel.id,
      chapterId: chapter.id,
      skill: "chief_editor",
      chiefEditorPreset: "full_refine",
      pauseOnMajorFork: true,
      message: "全面精修本章，查漏并润色",
    })) {
      if (ev.type === "stage_update") stageUpdates.push(ev.update);
      if (ev.type === "agent") finalRun = ev.run;
    }

    const modelsCalled = scenario.requests.map((r) => r.model);
    assert.ok(modelsCalled.includes("model-audit-strong"), `审计阶段应命中 audit 槽位模型，实际: ${modelsCalled.join(", ")}`);
    assert.ok(modelsCalled.includes("model-rewrite-sharp"), `逻辑修复阶段应命中 rewrite 槽位模型，实际: ${modelsCalled.join(", ")}`);
    assert.ok(modelsCalled.includes("model-writing-literary"), `减法润色阶段应命中 writing 槽位模型，实际: ${modelsCalled.join(", ")}`);

    assert.equal(finalRun.status, "ready");
    assert.equal(finalRun.textPatches?.length, 2, "应合并产出 2 条正文补丁");
    assert.equal(finalRun.textPatches[0].origin, "logic_fix");
    assert.equal(finalRun.textPatches[1].origin, "polish");
    assert.ok(stageUpdates.some((s) => s.stage === "audit" && s.status === "done"));
    assert.ok(stageUpdates.some((s) => s.stage === "logic_fix" && s.status === "done"));
    assert.ok(stageUpdates.some((s) => s.stage === "polish" && s.status === "done"));
    assert.ok(stageUpdates.some((s) => s.stage === "self_verify" && s.status === "done"));
    console.log("[ai-chief-editor] Group 2 passed (heterogeneous audit -> rewrite -> writing model relay)");
  }

  // =========================================================================
  // Group 3: 证伪分流 + 重大分歧暂停 + resumeFromRunId 直接衔接阶段 3–5
  // =========================================================================
  {
    scenario.mode = "critic_pause_and_resume";
    scenario.requests = [];
    scenario.callCount = 0;

    let pausedRun;
    const memoryPatches = [];
    for await (const ev of agentRunMod.runAgent({
      novelId: novel.id,
      chapterId: chapter.id,
      skill: "chief_editor",
      chiefEditorPreset: "full_refine",
      pauseOnMajorFork: true,
      message: "全面精修本章",
    })) {
      if (ev.type === "memory_patch_proposal") memoryPatches.push(ev.proposal);
      if (ev.type === "agent") pausedRun = ev.run;
    }

    assert.equal(pausedRun.changes.length, 0, "遇重大分歧暂停时严禁改动正文或生成 AgentReview 候选");
    assert.ok(pausedRun.chiefEditorPaused, "暂停态必须保存 chiefEditorPaused 供后续衔接");
    assert.equal(pausedRun.chiefEditorPaused.verifiedProseDefects.length, 1, "应保留 1 条具备双边铁证的硬伤，过滤掉 1 条无证据误报");
    assert.equal(pausedRun.chiefEditorPaused.majorForks.length, 1, "应识别 1 条前章遗留矛盾分歧");
    assert.equal(memoryPatches.length, 1, "档案串号问题必须自动分流为 propose_memory_patch 提案");
    const criticStage = pausedRun.chiefEditorStages?.find((s) => s.stage === "critic");
    assert.equal(criticStage?.status, "paused");
    assert.equal(criticStage?.filteredFalsePositives, 1);

    // 续跑：携带 resumeFromRunId 跳过阶段 1–2，直接衔接阶段 3–5
    scenario.requests = [];
    scenario.callCount = 0;
    let resumedRun;
    for await (const ev of agentRunMod.runAgent({
      novelId: novel.id,
      chapterId: chapter.id,
      skill: "chief_editor",
      resumeFromRunId: pausedRun.id,
      message: "跳过银两分歧，只修搭板称谓",
    })) {
      if (ev.type === "agent") resumedRun = ev.run;
    }
    assert.ok(
      !scenario.requests.some((r) => r.model === "model-audit-strong"),
      "从暂停态续跑不得重跑阶段 1 审计",
    );
    assert.equal(resumedRun.status, "ready");
    assert.equal(resumedRun.textPatches?.length, 1, "续跑应直接落地 1 条修复补丁");
    console.log("[ai-chief-editor] Group 3 passed (critic false-positive filter + memory patch split + pause & resume)");
  }

  // =========================================================================
  // Group 4: 改后回检与自动回炉测试（引入「竟然」与「逻辑」-> 拦截回炉 -> 干净落入 AgentReview）
  // =========================================================================
  {
    const ch2Html = [
      "<p>陆沉踩着跳板登岸，手里提着一盏防风灯笼。</p>",
      "<p>老掌柜盯着账本，沉默片刻才抬头。</p>",
    ].join("\n");
    const chapter2 = repo.createChapter(novel.id, { title: "第三章 回炉验收", content: ch2Html });

    scenario.mode = "verify_and_retry";
    scenario.requests = [];
    scenario.callCount = 0;

    let retryRun;
    for await (const ev of agentRunMod.runAgent({
      novelId: novel.id,
      chapterId: chapter2.id,
      skill: "chief_editor",
      chiefEditorPreset: "full_refine",
      pauseOnMajorFork: false,
      message: "全面精修第三章",
    })) {
      if (ev.type === "agent") retryRun = ev.run;
    }

    const verifyStage = retryRun.chiefEditorStages?.find((s) => s.stage === "self_verify");
    assert.equal(verifyStage?.retryCount, 1, "润色引入「竟然」与「逻辑」后必须触发 1 次定向回炉");
    assert.equal(verifyStage?.rejectedPatches, 0, "回炉修正后应全部通过回检");
    assert.equal(retryRun.status, "ready");
    const chapterChange = retryRun.changes.find((c) => c.kind === "chapter");
    assert.ok(chapterChange, "应生成单份 AgentReview 修订候选");
    assert.ok(!String(chapterChange.after.content).includes("竟然"), "回炉后正文不得含新引入的「竟然」");
    assert.ok(!String(chapterChange.after.content).includes("逻辑"), "回炉后正文不得含新引入的现代词「逻辑」");
    assert.ok(String(chapterChange.after.content).includes("合上账本"), "回炉修正后的干净润色稿应落入候选");

    const origins = (retryRun.textPatches ?? []).map((p) => p.origin);
    assert.ok(origins.includes("logic_fix"), "补丁必须保留 logic_fix 来源标签");
    assert.ok(origins.includes("polish"), "回炉修正后的润色补丁必须保留 polish 来源标签");

    const sections = reviewMod.chapterReviewSections(chapterChange);
    const units = reviewMod.reviewUnits(sections[0].before, sections[0].after);
    assert.equal(units.length, 2, "AgentReview 应产出 2 个干净审阅单元");
    console.log("[ai-chief-editor] Group 4 passed (self-verify catches cliche/anachronism, retries once, preserves origins)");
  }

  // =========================================================================
  // Group 5: 0 补丁防污染回归（纯深度审计 & Markdown 简报绝不进 AgentReview）
  // =========================================================================
  {
    scenario.mode = "pure_audit";
    scenario.requests = [];
    scenario.callCount = 0;

    let auditOnlyRun;
    for await (const ev of agentRunMod.runAgent({
      novelId: novel.id,
      chapterId: chapter.id,
      skill: "chief_editor",
      message: "只做深度审计，帮我挑刺",
    })) {
      if (ev.type === "agent") auditOnlyRun = ev.run;
    }

    assert.equal(auditOnlyRun.changes.length, 0, "纯审计模式必须严格 0 审阅单元，绝不污染正文");
    assert.equal(auditOnlyRun.status, "complete");
    assert.ok(auditOnlyRun.summary.includes("主编复核摘要"), "审计报告与复核摘要应保留在聊天回复中");
    assert.equal(repo.getChapter(chapter.id).content, chHtml, "原章正文必须原封不动");
    console.log("[ai-chief-editor] Group 5 passed (0-patch pure audit never enters AgentReview)");
  }

  // =========================================================================
  // Group 6: 编辑器顶栏 AI 快捷菜单「全能助手」交接载荷验证（选区 / 整章 + autoSend: false）
  // =========================================================================
  {
    const wholeChapterHandOff = handOffMod.buildChiefEditorShortcutHandOff({
      chapterId: chapter.id,
      selection: "   ",
    });
    assert.equal(wholeChapterHandOff.skillId, "chief_editor");
    assert.equal(wholeChapterHandOff.autoSend, false, "顶栏快捷入口必须只预填不盲发");
    assert.equal(wholeChapterHandOff.patchOnly, false);
    assert.equal(wholeChapterHandOff.selection, undefined, "无选区时不得挂载 selection");
    assert.equal(wholeChapterHandOff.reference?.type, "chapter");
    assert.equal(wholeChapterHandOff.reference?.id, chapter.id);
    assert.ok(wholeChapterHandOff.prompt.includes("当前章节"), "无选区时提示应面向当前章节");

    const selectionHandOff = handOffMod.buildChiefEditorShortcutHandOff({
      chapterId: chapter.id,
      selection: "  陆沉踩着跳板登岸，手里提着一盏防风灯笼。 ",
    });
    assert.equal(selectionHandOff.skillId, "chief_editor");
    assert.equal(selectionHandOff.autoSend, false, "有选区时同样只预填不盲发");
    assert.equal(selectionHandOff.selection, "陆沉踩着跳板登岸，手里提着一盏防风灯笼。");
    assert.ok(selectionHandOff.prompt.includes("选中片段"), "有选区时提示应面向选中片段");

    const taskBarSrc = fs.readFileSync(path.join(root, "src/yanfield/components/ai/AiTaskBar.tsx"), "utf8");
    assert.ok(taskBarSrc.includes("buildChiefEditorShortcutHandOff"), "AiTaskBar 必须接通全能助手交接载荷");
    assert.ok(taskBarSrc.includes("{ separator: true }"), "顶栏菜单全能助手下方应有细分隔线");
    console.log("[ai-chief-editor] Group 6 passed (top-bar shortcut handoff for whole-chapter & selection, autoSend=false)");
  }

  console.log("[ai-chief-editor] ALL 6 GROUPS PASSED");
} finally {
  try {
    mod?.dbMod?.closeDb?.();
  } catch {
    /* ignore */
  }
  await new Promise((resolve) => mockServer.close(resolve));
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}
