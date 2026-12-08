/**
 * 梗库 Batch 2 离线验收（AI 上下文注入 / 拆壳留核转译 / 只读审阅诊断）：
 * - B01 memes.enabled=false 零侵入：工具层零检索 + run.ts 门控护栏
 * - B02 memes.enabled=true 按阵营与发酵阶段召回 + 预算裁剪 + 严禁整库 JSON 倾倒
 * - B03 拆壳转译结构化解析与兜底（不足 2 个方案 / 非法 JSON / 超量裁剪）
 * - B04 只读审阅诊断：工具权限为 read、越权写工具 PERMISSION_DENIED、诊断后正文零改动
 *
 * 全程跑隔离临时库（YANFIELD_DB_PATH 指向 os.tmpdir），绝不触碰真实用户数据。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = process.cwd();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-meme-batch2-"));
const dbPath = path.join(dir, "yanfield.db");
process.env.YANFIELD_DB_PATH = dbPath;
process.env.YANFIELD_DATA_DIR = dir;

try {
  const outfile = path.join(dir, "batch2.mjs");
  await build({
    stdin: {
      contents: [
        'export * as db from "@/lib/db"',
        'export * as repo from "@/lib/repo"',
        'export * as memes from "@/lib/memes/repo"',
        'export * as agentContext from "@/lib/memes/agent-context"',
        'export * as diagnostics from "@/lib/memes/review-diagnostics"',
        'export * as translate from "@/lib/memes/translate"',
        'export * as registry from "@/lib/ai/agent/v2/registry"',
        'export * as builtinTools from "@/lib/ai/agent/v2/builtin-tools"',
        'export * as skills from "@/lib/ai/agent/v2/skills"',
      ].join("\n"),
      resolveDir: root,
      sourcefile: "meme-batch2-entry.ts",
    },
    bundle: true,
    format: "esm",
    platform: "node",
    outfile,
    external: ["node:sqlite"],
    alias: { "@": path.join(root, "src/yanfield") },
    logLevel: "silent",
  });
  const mod = await import(pathToFileURL(outfile).href);

  mod.db.getDb();

  // 造数：12 章 + 1 个码头苦力角色
  const novel = mod.repo.createNovel({ title: "Batch2 验收作品" });
  const chapters = [];
  for (let index = 1; index <= 12; index += 1) {
    chapters.push(mod.repo.createChapter(novel.id, { title: `第${index}章`, content: `<p>正文${index}</p>` }));
  }
  const currentChapter = chapters[11];
  const dockWorker = mod.repo.createCharacter(novel.id, {
    name: "陆沉",
    aliases: ["陆老板"],
    role: "protagonist",
    identity: "码头苦力",
    tags: ["漕帮"],
  });

  const m1 = mod.memes.createMeme({
    phrase: "脚价",
    category: "行话",
    tags: ["漕运"],
    tone: "冷",
    intensity: "medium",
    adaptation: "auto",
    cooldownDays: 14,
    source: "码头苦力口头",
    taxonomy: { allowedFactions: ["码头苦力"], fermentationStage: "seeded", vitalityTier: "T3", shellSwapReady: false },
  });
  const m2 = mod.memes.createMeme({
    phrase: "漕帮切口",
    category: "行话",
    tags: ["漕运"],
    tone: "平",
    intensity: "medium",
    adaptation: "auto",
    cooldownDays: 14,
    source: "茶馆说书",
    taxonomy: { allowedFactions: ["官府"], fermentationStage: "calibrated" },
  });
  const m3 = mod.memes.createMeme({
    phrase: "过路钱",
    category: "行话",
    tags: ["漕运"],
    tone: "平",
    intensity: "medium",
    adaptation: "auto",
    cooldownDays: 14,
    source: "驿卒口头",
    taxonomy: { fermentationStage: "seeded" },
  });
  const m4 = mod.memes.createMeme({
    phrase: "已停用词",
    category: "行话",
    tags: [],
    tone: "",
    intensity: "light",
    adaptation: "auto",
    cooldownDays: 14,
    source: "",
    enabled: false,
    taxonomy: { allowedFactions: ["码头苦力"] },
  });
  const m5 = mod.memes.createMeme({
    phrase: "暗账切口",
    category: "行话",
    tags: ["暗账"],
    tone: "冷",
    intensity: "medium",
    adaptation: "auto",
    cooldownDays: 14,
    source: "账房私语",
    taxonomy: { forbiddenFactions: ["码头苦力"] },
  });

  mod.memes.recordMemeOccurrence({ memeId: m1.id, novelId: novel.id, chapterId: chapters[8].id, sceneSummary: "码头验粮", characters: ["陆沉"], anchorDetail: "俯身看吃水线" });
  mod.memes.recordMemeOccurrence({ memeId: m2.id, novelId: novel.id, chapterId: chapters[1].id, sceneSummary: "茶馆听书", anchorDetail: "说书人拍板" });
  mod.memes.recordMemeOccurrence({ memeId: m3.id, novelId: novel.id, chapterId: chapters[10].id, sceneSummary: "渡口收钱", anchorDetail: "伸出的手" });

  const reg = new mod.registry.AgentToolRegistry();
  mod.builtinTools.registerBuiltinWritingTools(reg);
  const auditor = mod.skills.getAgentSkill("continuity_auditor");
  const ctx = { novelId: novel.id, chapterId: currentChapter.id, currentChapterSeq: 12 };

  // B01: memes.enabled=false 零侵入
  {
    assert.equal(mod.repo.getSettings().memes.enabled, false, "梗库必须默认关闭");
    const outcome = await reg.invoke("query_meme_diagnostics", {}, auditor, false, ctx);
    assert.equal(outcome.ok, true, outcome.outputText);
    const parsed = JSON.parse(outcome.outputText);
    assert.equal(parsed.enabled, false, "关闭时必须直接跳过");
    assert.deepEqual(parsed.diagnostics, [], "关闭时不得产出任何诊断");
    assert.equal(parsed.checkedMemes, undefined, "关闭时不得检索梗库（零检索）");

    const runSource = fs.readFileSync(path.join(root, "src/yanfield/lib/ai/agent/run.ts"), "utf8");
    assert.ok(runSource.includes("const memeContextBlock = memeSettings.enabled"), "run.ts 必须保留 memes.enabled 注入门控");
    assert.ok(
      runSource.includes("Math.min(memeSettings.promptBudget, MAX_SINGLE_TOOL_RESULT_CHARS)"),
      "注入预算必须复用 context-compactor 单条上限，不得另立预算挤压推理余量",
    );

    // 防工具配额空耗：关闭时不得把诊断工具 schema 发给模型，也不得发送诊断指令段
    const hidden = new Set([mod.skills.MEME_DIAGNOSTIC_TOOL]);
    const visibleDefs = reg.toUnifiedDefinitions(auditor, false);
    assert.ok(visibleDefs.some((def) => def.name === mod.skills.MEME_DIAGNOSTIC_TOOL), "白名单内应含诊断工具（门控开启时可见）");
    const hiddenDefs = reg.toUnifiedDefinitions(auditor, false, hidden);
    assert.ok(!hiddenDefs.some((def) => def.name === mod.skills.MEME_DIAGNOSTIC_TOOL), "门控关闭时诊断工具必须从模型工具清单隐藏");
    assert.ok(!reg.listDescriptors(auditor, hidden).some((item) => item.name === mod.skills.MEME_DIAGNOSTIC_TOOL), "工具清单路由同样必须隐藏");
    assert.ok(
      !auditor.systemInstruction.includes("query_meme_diagnostics"),
      "静态系统指令不得包含梗库诊断段（关闭时避免诱导调用与浪费 token）",
    );
    const loopSource = fs.readFileSync(path.join(root, "src/yanfield/lib/ai/agent/v2/loop.ts"), "utf8");
    assert.ok(loopSource.includes("MEME_DIAGNOSTIC_TOOL"), "loop 必须按 memes.enabled 隐藏诊断工具");
    assert.ok(loopSource.includes("toUnifiedDefinitions(skill, allowMcp, hiddenToolNames)"), "loop 必须把隐藏集合传入工具定义生成");
    console.log("[meme-batch2] B01 passed (memes.enabled=false zero-intrusion: no retrieval + run.ts gate intact + tool & instruction hidden)");
  }

  // B02: memes.enabled=true 按阵营与发酵阶段召回 + 预算裁剪
  {
    const block = mod.agentContext.buildMemeAgentContextBlock({
      novelId: novel.id,
      chapterId: currentChapter.id,
      castEntityIds: [dockWorker.id],
      budgetChars: 2400,
    });
    assert.equal(block.currentChapterNum, 12, "章节序号必须与 meme_usages.chapter_num 同源");
    assert.ok(block.factionTags.includes("码头苦力"), "阵营标签必须来自本章关联角色");
    assert.ok(block.usedIds.includes(m1.id), "命中 allowedFactions 的条目必须召回");
    assert.ok(block.usedIds.includes(m2.id), "calibrated 且间隔 >= 8 章必须召回");
    assert.ok(!block.usedIds.includes(m3.id), "seeded 但间隔仅 1 章（不在 2–5 窗口）不得召回");
    assert.ok(!block.usedIds.includes(m5.id), "无允许阵营且未埋设的条目不得召回");
    assert.ok(block.skipped.some((item) => item.id === m4.id && item.reason === "disabled"), "停用条目必须记为 disabled");
    assert.equal(block.usedIds[0], m1.id, "阵营命中优先级必须高于阶段窗口");
    assert.ok(block.text.includes(mod.agentContext.MEME_CONTEXT_MARKER), "必须带参考素材标记");
    assert.ok(block.text.includes("上次出场：第 9 章"), "必须给出上次物理锚点");
    assert.ok(block.text.includes("允许[码头苦力]"), "必须给出阵营边界");
    assert.ok(!block.text.includes('"phrase"'), "严禁整库倾倒 JSON");
    assert.ok(!block.text.includes("已停用词"), "停用条目不得进入注入文本");

    const tiny = mod.agentContext.buildMemeAgentContextBlock({
      novelId: novel.id,
      chapterId: currentChapter.id,
      castEntityIds: [dockWorker.id],
      budgetChars: 40,
    });
    assert.equal(tiny.text, "", "预算不足时必须零注入，绝不超预算");
    assert.ok(tiny.skipped.some((item) => item.reason === "budget"), "超预算条目必须记为 budget");

    const selection = mod.agentContext.selectMemeContextEntries({
      memes: mod.memes.listMemes({ novelId: novel.id }),
      occurrencesByMemeId: mod.memes.listMemeOccurrencesByNovel(novel.id),
      currentChapterNum: 12,
      factionTags: ["码头苦力"],
      maxItems: 1,
    });
    assert.equal(selection.entries.length, 1, "maxItems 必须生效");
    assert.equal(selection.entries[0].reason, "faction");
    assert.equal(selection.entries[0].gap, 3, "seeded 2–5 章窗口的间隔必须算对");
    console.log("[meme-batch2] B02 passed (faction + fermentation-window recall, budget clipping, no JSON dump)");
  }

  // B03: 拆壳转译结构化解析与兜底
  {
    const good = mod.translate.parseTranslateJson(
      '```json\n{"core":"反差内核","alternatives":[{"phrase":"脚价","tone":"冷","note":"码头议价"},{"phrase":"吃水","tone":"平","note":"验粮行话"}],"firstSeed":"他俯身看吃水线"}\n```',
    );
    assert.ok(good, "Markdown 围栏包裹的合法 JSON 必须解析成功");
    assert.equal(good.core, "反差内核");
    assert.equal(good.alternatives.length, 2);
    assert.equal(good.firstSeed, "他俯身看吃水线");

    const tooFew = mod.translate.parseTranslateJson('{"core":"x","alternatives":[{"phrase":"a"}],"firstSeed":"y"}');
    assert.equal(tooFew, null, "不足 2 个替代方案必须判为不达标");
    assert.equal(mod.translate.parseTranslateJson("完全不是 JSON"), null);
    assert.equal(mod.translate.parseTranslateJson('{"core":"","alternatives":[],"firstSeed":""}'), null);

    const overflow = mod.translate.parseTranslateJson(
      JSON.stringify({
        core: "c",
        firstSeed: "s",
        alternatives: [{ phrase: "a" }, { phrase: "b" }, { phrase: "c" }, { phrase: "d" }],
      }),
    );
    assert.equal(overflow.alternatives.length, 3, "超出 3 个必须裁剪");

    const fallback = mod.translate.fallbackTranslateResult("没有可用的模型档位");
    assert.equal(fallback.source, "fallback");
    assert.deepEqual(fallback.alternatives, [], "兜底绝不编造词条");
    assert.equal(fallback.reason, "没有可用的模型档位");
    console.log("[meme-batch2] B03 passed (translate structured parse + fallback guards)");
  }

  // B04: 只读审阅诊断（开启梗库后真实执行）
  {
    const tool = reg.get("query_meme_diagnostics");
    assert.ok(tool, "query_meme_diagnostics 必须已注册");
    assert.equal(tool.permission, "read", "诊断工具必须是只读权限");
    assert.equal(auditor.readOnly, true);
    assert.ok(auditor.allowedTools.includes("query_meme_diagnostics"), "只读审计技能必须能看到诊断工具");
    assert.ok(!auditor.allowedTools.includes("propose_text_patch"), "只读技能不得拥有写工具");

    const denied = await reg.invoke("propose_text_patch", { paragraphIndex: 1, anchorQuote: "正文12", replacementText: "改写" }, auditor, false, ctx);
    assert.equal(denied.errorCode, "PERMISSION_DENIED", "越权写工具必须被硬拦截");

    const before = mod.repo.getChapter(currentChapter.id).content;
    mod.repo.saveSettings({ memes: { ...mod.repo.getSettings().memes, enabled: true } });
    mod.repo.updateChapter(currentChapter.id, {
      content: "<p>陆沉低声道：“所谓暗账切口，是指码头私账的记法。”他盯着吃水线，脚价又涨了。</p>",
    });
    const afterEdit = mod.repo.getChapter(currentChapter.id).content;

    const outcome = await reg.invoke("query_meme_diagnostics", { seriousRegister: true }, auditor, false, ctx);
    assert.equal(outcome.ok, true, outcome.outputText);
    const parsed = JSON.parse(outcome.outputText);
    assert.equal(parsed.enabled, true, "开启后必须真实执行诊断");
    const codes = new Set(parsed.diagnostics.map((item) => item.code));
    assert.ok(codes.has("encyclopedic_gloss"), "必须检出百科全书式下定义");
    assert.ok(codes.has("faction_overreach"), "必须检出角色越界用词");
    assert.ok(codes.has("anachronism_shell_risk"), "必须检出 T3/T4 现代词皮出戏");
    assert.ok(codes.has("callback_opportunity"), "必须提示已埋土著梗回调机会");
    const gloss = parsed.diagnostics.find((item) => item.code === "encyclopedic_gloss");
    assert.equal(gloss.severity, "high", "对梗词下定义必须升级为高危");
    assert.ok(parsed.diagnostics.every((item) => typeof item.detail === "string" && item.detail.length > 0), "每条诊断必须带说明");

    assert.equal(mod.repo.getChapter(currentChapter.id).content, afterEdit, "只读诊断绝不得改动正文");
    assert.notEqual(afterEdit, before, "测试前置写入必须生效");

    // 未分级旧梗零误报：vitalityTier / audienceLayer 均为 null 时不得触发出戏或透明度类诊断
    const ungraded = mod.memes.createMeme({
      phrase: "旧账行话",
      category: "行话",
      tags: [],
      tone: "平",
      intensity: "light",
      adaptation: "auto",
      cooldownDays: 14,
      source: "旧库迁移",
      taxonomy: { vitalityTier: null, audienceLayer: null, fermentationStage: null },
    });
    assert.equal(ungraded.vitalityTier, null, "旧梗必须保持未分级");
    assert.equal(ungraded.audienceLayer, null, "旧梗必须保持未分级");
    const ungradedDiagnostics = mod.diagnostics.evaluateMemeReviewDiagnostics({
      memes: [ungraded],
      occurrencesByMemeId: new Map(),
      chapterText: "陆沉翻着旧账，旧账行话他听得懂。",
      currentChapterNum: 12,
      factionTags: ["码头苦力"],
      seriousRegister: true,
    });
    assert.deepEqual(
      ungradedDiagnostics.filter((item) => item.code === "anachronism_shell_risk"),
      [],
      "未分级条目不得触发 T3/T4 出戏诊断",
    );
    assert.deepEqual(
      ungradedDiagnostics.filter((item) => item.code === "callback_opportunity"),
      [],
      "未埋设且无阵营命中的未分级条目不得提示回调",
    );
    console.log("[meme-batch2] B04 passed (read-only diagnostics: 4 codes + PERMISSION_DENIED + 0 manuscript mutation + ungraded zero false positive)");
  }

  console.log("[meme-batch2] ALL 4 GROUPS PASSED");
} finally {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    /* 忽略临时目录清理失败 */
  }
}
