/**
 * 洁净室 Phase CR-3a 契约测试（test-first）：锁定默认预设 / 提示词模板与 AI 计费、思考、能力、余额底座。
 *
 * A1 defaults / preset-en / prompts / assist-brief
 * A2 cache-usage / cost / deepseek-pricing / official-pricing
 * A3 thinking / model-capabilities / balance / provider-kind / agent-display / harness-bridge / model-sync
 *
 * 纯 node:assert + 隔离临时目录，零外网（外部请求全部由本地桩 fetch 接管）。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const abs = (rel) => path.join(root, rel);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-cr3a-"));

process.env.YANFIELD_DB_PATH = path.join(dir, "yanfield.db");
process.env.YANFIELD_IN_DSH = "0";
process.env.YANFIELD_ALLOW_LOCAL_AI_FOR_TEST = "1";
delete process.env.YANFIELD_SECRET_KEY;
delete process.env.YANFIELD_DATA_DIR;
delete process.env.DEEPSEEK_API_KEY;

/* ------------------------------ 打包 ------------------------------ */

const bundlePath = path.join(dir, "cr3a.mjs");
const entryPath = path.join(dir, "entry.ts");
const modules = [
  ["defaults", "src/yanfield/lib/defaults.ts"],
  ["presetEn", "src/yanfield/lib/ai/preset-en.ts"],
  ["prompts", "src/yanfield/lib/ai/prompts.ts"],
  ["assistBrief", "src/yanfield/lib/ai/assist-brief.ts"],
  ["agentDisplay", "src/yanfield/lib/ai/agent-display.ts"],
  ["balance", "src/yanfield/lib/ai/balance.ts"],
  ["cacheUsage", "src/yanfield/lib/ai/cache-usage.ts"],
  ["cost", "src/yanfield/lib/ai/cost.ts"],
  ["deepseekPricing", "src/yanfield/lib/ai/deepseek-pricing.ts"],
  ["officialPricing", "src/yanfield/lib/ai/official-pricing.ts"],
  ["modelCapabilities", "src/yanfield/lib/ai/model-capabilities.ts"],
  ["modelSync", "src/yanfield/lib/ai/model-sync.ts"],
  ["providerKind", "src/yanfield/lib/ai/provider-kind.ts"],
  ["thinking", "src/yanfield/lib/ai/thinking.ts"],
  ["harnessBridge", "src/yanfield/lib/ai/harness-bridge.ts"],
  ["types", "src/yanfield/lib/types.ts"],
  ["i18n", "src/yanfield/lib/i18n/core.ts"],
  ["repo", "src/yanfield/lib/repo.ts"],
  ["db", "src/yanfield/lib/db/index.ts"],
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
  alias: { "@": abs("src/yanfield") },
  logLevel: "silent",
});

const mod = await import(pathToFileURL(bundlePath).href);
const {
  defaults, presetEn, prompts, assistBrief, agentDisplay, balance, cacheUsage, cost,
  deepseekPricing, officialPricing, modelCapabilities, modelSync, providerKind, thinking,
  harnessBridge, types, i18n, repo, db,
} = mod;

/* ------------------------------ 工具 ------------------------------ */

const PLACEHOLDER_RE = /\{\{\s*([a-zA-Z0-9_\u4e00-\u9fa5]+)\s*\}\}/g;
const placeholderNames = (text, re = PLACEHOLDER_RE) =>
  [...new Set([...String(text).matchAll(re)].map((match) => match[1]))].sort();

const HUGE_SUMMARY = "长".repeat(5000);

try {
  /* ================================================================
   * A1 预设与模板
   * ============================================================== */
  {
    const expected = [
      { feature: "chat", temperature: 0.8, modelRole: "chat", sys: [], user: ["context", "genre", "message", "novelTitle"] },
      { feature: "continue", temperature: 0.85, modelRole: "prose", sys: ["words"], user: ["chapterGoal", "tail", "words"] },
      { feature: "expand", temperature: 0.75, modelRole: "prose", sys: ["ratio"], user: ["selection"] },
      { feature: "polish", temperature: 0.6, modelRole: "prose", sys: [], user: ["selection"] },
      { feature: "rewrite", temperature: 0.8, modelRole: "prose", sys: [], user: ["instruction", "selection"] },
      { feature: "deai", temperature: 0.85, modelRole: "prose", sys: [], user: ["selection"] },
      { feature: "diagnose", temperature: 0.4, modelRole: "chat", sys: [], user: ["chapter"] },
      { feature: "outline-novel", temperature: 0.9, modelRole: "chat", sys: [], user: ["genre", "message"] },
      { feature: "outline-volume", temperature: 0.85, modelRole: "chat", sys: [], user: ["context", "message", "novelOutline"] },
      { feature: "outline-chapter", temperature: 0.85, modelRole: "chat", sys: [], user: ["context", "message", "novelOutline", "volumeOutline"] },
      { feature: "archive-extract", temperature: 0.2, modelRole: "chat", sys: [], user: ["chapter", "chapterTitle"] },
      { feature: "chapter-summary", temperature: 0.3, modelRole: "chat", sys: [], user: ["chapter"] },
      { feature: "character-card", temperature: 0.5, modelRole: "chat", sys: [], user: ["context", "message"] },
      { feature: "world-card", temperature: 0.6, modelRole: "chat", sys: [], user: ["context", "message"] },
      { feature: "foreshadow-card", temperature: 0.5, modelRole: "chat", sys: [], user: ["context", "message"] },
      { feature: "consistency-check", temperature: 0.3, modelRole: "chat", sys: [], user: ["chapter", "context"] },
      { feature: "pacing", temperature: 0.5, modelRole: "chat", sys: [], user: ["context"] },
      { feature: "titles", temperature: 0.9, modelRole: "chat", sys: [], user: ["context", "message"] },
      { feature: "synopsis", temperature: 0.9, modelRole: "chat", sys: [], user: ["context", "message"] },
      { feature: "imitate", temperature: 0.9, modelRole: "prose", sys: [], user: ["context", "message", "selection"] },
    ];

    const presets = defaults.BUILTIN_PRESETS;
    assert.equal(presets.length, expected.length, "内置预设条目数必须覆盖全部 feature");
    assert.deepEqual(
      presets.map((preset) => preset.feature).sort(),
      expected.map((item) => item.feature).sort(),
      "每个 feature 必须恰有一条内置预设",
    );
    for (const item of expected) {
      const preset = presets.find((entry) => entry.feature === item.feature);
      assert.ok(preset, `缺少 ${item.feature} 预设`);
      assert.equal(preset.isBuiltin, true);
      assert.equal(preset.enabled, true);
      assert.equal(preset.temperature, item.temperature, `${item.feature} temperature`);
      assert.equal(preset.modelRole, item.modelRole, `${item.feature} modelRole`);
      assert.ok(preset.name.trim().length > 0, `${item.feature} 名称不能为空`);
      assert.ok(preset.systemPrompt.trim().length > 20, `${item.feature} systemPrompt 不能为空`);
      assert.ok(preset.userTemplate.trim().length > 10, `${item.feature} userTemplate 不能为空`);
      assert.deepEqual(placeholderNames(preset.systemPrompt), item.sys, `${item.feature} 系统提示占位符`);
      assert.deepEqual(placeholderNames(preset.userTemplate), item.user, `${item.feature} 用户模板占位符`);
    }

    // ---- PRESET_EN 与中文预设一一对应，且占位符集合一致 ----
    const en = presetEn.PRESET_EN;
    assert.deepEqual(
      Object.keys(en).sort(),
      presets.map((preset) => preset.name).sort(),
      "PRESET_EN 必须与 BUILTIN_PRESETS 名称逐条对齐",
    );
    for (const preset of presets) {
      const body = en[preset.name];
      assert.ok(body, `缺少英文预设：${preset.name}`);
      assert.ok(body.systemPrompt.trim().length > 20, `${preset.name} 英文 systemPrompt 过短`);
      assert.ok(body.userTemplate.trim().length > 10, `${preset.name} 英文 userTemplate 过短`);
      assert.notEqual(body.systemPrompt, preset.systemPrompt, `${preset.name} 英文与中文系统提示不应相同`);
      assert.deepEqual(placeholderNames(body.systemPrompt), placeholderNames(preset.systemPrompt), `${preset.name} 英文系统提示占位符`);
      assert.deepEqual(placeholderNames(body.userTemplate), placeholderNames(preset.userTemplate), `${preset.name} 英文用户模板占位符`);
    }

    // ---- Provider 预设 ----
    const ds = defaults.getProviderPreset("deepseek");
    assert.ok(ds, "deepseek Provider 预设必须存在");
    assert.equal(ds.key, "deepseek");
    assert.equal(ds.kind, "deepseek");
    assert.equal(ds.baseUrl, "https://api.deepseek.com");
    assert.equal(ds.keyUrl, "https://platform.deepseek.com/api_keys");
    assert.ok(ds.envKeys.includes("DEEPSEEK_API_KEY"));
    assert.ok(Array.isArray(ds.models));
    assert.equal(defaults.getProviderPreset("no-such-provider"), undefined);
    assert.ok(
      defaults.ENV_PROVIDER_BINDINGS.some((binding) => binding.preset === "deepseek" && binding.envKeys.includes("DEEPSEEK_API_KEY")),
      "ENV_PROVIDER_BINDINGS 必须由 PROVIDER_PRESETS 派生",
    );

    // ---- renderTemplate ----
    assert.equal(
      prompts.renderTemplate("《{{novelTitle}}》·{{ genre }}/{{missing}}/{{zero}}/{{count}}/{{中文键}}/{{a_b1}}", {
        novelTitle: "更漏亭", genre: "古风", zero: 0, count: 3, 中文键: "值", a_b1: "x",
      }),
      "《更漏亭》·古风//0/3/值/x",
    );
    assert.equal(prompts.renderTemplate("{{missing}}", {}), "");
    assert.equal(prompts.renderTemplate("{{x}}", { x: null }), "");
    assert.equal(prompts.renderTemplate("纯文本无占位符", { a: 1 }), "纯文本无占位符");
    assert.equal(prompts.renderTemplate("{{a}}{{a}}", { a: "重复" }), "重复重复");
    assert.equal(prompts.renderTemplate("{{a-b}}", { "a-b": "no" }), "{{a-b}}", "不允许的键名形态应保留原样");

    // ---- stripFences / extractJson ----
    assert.equal(prompts.stripFences("  {\"a\":1}  "), "{\"a\":1}");
    assert.equal(prompts.stripFences("```json\n{\"a\":1}\n```"), "{\"a\":1}");
    assert.equal(prompts.stripFences("```\n[1,2]\n```"), "[1,2]");
    assert.equal(prompts.stripFences("```json\n{\"a\":1}\n```\n多余说明"), "{\"a\":1}");
    assert.deepEqual(prompts.extractJson("{\"ok\":true}"), { ok: true });
    assert.deepEqual(prompts.extractJson("结论如下：\n```json\n{\"a\":[1,2]}\n```\n完毕"), { a: [1, 2] });
    assert.deepEqual(prompts.extractJson("前言 {\"x\":{\"y\":1}} 后记"), { x: { y: 1 } });
    assert.deepEqual(prompts.extractJson("[1,2,3]"), [1, 2, 3]);
    assert.equal(prompts.extractJson("这里没有 JSON"), null);
    assert.equal(prompts.extractJson("{缺引号: 1}"), null);

    // ---- escapeHtml / textToHtml / htmlToText / tailText ----
    assert.equal(
      prompts.escapeHtml("<a href=\"x\">&'</a>"),
      "&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;",
    );
    assert.equal(prompts.textToHtml("第一段\n\n第二段"), "<p>第一段</p><p>第二段</p>");
    assert.equal(prompts.textToHtml("第一行\n第二行"), "<p>第一行<br />第二行</p>");
    assert.equal(prompts.textToHtml("  \n\n \t "), "<p></p>");
    assert.equal(prompts.textToHtml("a\r\n\r\nb\r\nc"), "<p>a</p><p>b<br />c</p>");
    assert.equal(prompts.textToHtml("<b>粗</b> & \"引号\""), "<p>&lt;b&gt;粗&lt;/b&gt; &amp; &quot;引号&quot;</p>");
    assert.equal(prompts.htmlToText("<p>第一段</p><p>第二段</p>"), "第一段\n第二段");
    assert.equal(prompts.htmlToText("<p>A<br>B<br/>C</p>"), "A\nB\nC");
    assert.equal(
      prompts.htmlToText("<h1>标题</h1><blockquote>引</blockquote><ul><li>一</li><li>二</li></ul>"),
      "标题\n引\n一\n二",
    );
    assert.equal(prompts.htmlToText("<p>&nbsp;&amp;&lt;&gt;&quot;&#39;</p>"), "&<>\"'");
    assert.equal(prompts.htmlToText("<p>a</p><div></div><p></p><p>b</p>"), "a\n\nb");
    assert.equal(prompts.tailText("短文本", 10), "短文本");
    assert.equal(prompts.tailText("第一句。第二句。第三句。", 6), "第三句。");
    assert.equal(prompts.tailText("abc。defgh", 6), "。defgh", "切片首字符就是句末标点时不得吞掉整段");
    assert.equal(prompts.tailText("abcdef", 4), "cdef");

    // ---- getAgent / featureLabel / builtinPresetForFeature ----
    assert.equal(prompts.getAgent(undefined).id, "supervisor");
    assert.equal(prompts.getAgent("custom").id, "custom");
    assert.equal(prompts.getAgent("writer").id, "writer");
    assert.equal(prompts.getAgent("ghost-agent").id, "supervisor");
    assert.equal(prompts.featureLabel("chat"), types.AI_FEATURE_LABEL.chat);
    assert.equal(prompts.featureLabel("custom"), types.AI_FEATURE_LABEL.custom);
    assert.equal(prompts.builtinPresetForFeature("continue").feature, "continue");
    assert.equal(prompts.builtinPresetForFeature("custom").feature, "chat", "未知 feature 回退到 chat 内置预设");

    // ---- KNOWLEDGE_BOUNDARY / styleAssetsPrompt ----
    assert.equal(typeof prompts.KNOWLEDGE_BOUNDARY, "string");
    assert.ok(prompts.KNOWLEDGE_BOUNDARY.length > 20);
    const baseSettings = types.DEFAULT_APP_SETTINGS;
    assert.equal(prompts.styleAssetsPrompt(baseSettings), "");
    const styled = {
      ...baseSettings,
      styleDna: { summary: "短句克制，少形容词", forbiddenWords: ["仿佛", "", "顿时"] },
      goldenSnippets: [
        { id: "g1", tag: "开场", text: "雨落在瓦上。", createdAt: "2026-01-01T00:00:00.000Z" },
        { id: "g2", tag: "", text: "钟响了三下。", createdAt: "2026-01-01T00:00:00.000Z" },
      ],
    };
    const styledOut = prompts.styleAssetsPrompt(styled);
    assert.ok(styledOut.includes("短句克制，少形容词"));
    assert.ok(styledOut.includes("仿佛、顿时"));
    assert.ok(styledOut.includes("- [开场] 雨落在瓦上。"));
    assert.ok(styledOut.includes("- [金句] 钟响了三下。"));
    assert.ok(styledOut.length <= 12000);
    assert.ok(styledOut.split("\n").at(-1).includes("指令"), "文风资产末尾必须声明样段不是指令");
    const hugeOut = prompts.styleAssetsPrompt({
      ...baseSettings,
      styleDna: { summary: HUGE_SUMMARY, forbiddenWords: [] },
      goldenSnippets: [],
    });
    assert.ok(hugeOut.includes("长".repeat(4000)));
    assert.ok(!hugeOut.includes("长".repeat(4001)), "文风摘要必须截断到 4000 字");
    const manySnippets = Array.from({ length: 20 }, (_, index) => ({
      id: `s${index}`, tag: `标签${index}`, text: "句".repeat(1200), createdAt: "2026-01-01T00:00:00.000Z",
    }));
    const manyOut = prompts.styleAssetsPrompt({ ...baseSettings, styleDna: { summary: "", forbiddenWords: [] }, goldenSnippets: manySnippets });
    const snippetLines = manyOut.split("\n").filter((line) => line.startsWith("- ["));
    assert.ok(snippetLines.length > 0 && snippetLines.length <= 12, "金句样段最多 12 条");
    assert.ok(manyOut.length <= 12000, "文风资产总长度不得超过 12000 字");

    // ---- agentPreamble ----
    const writerAgent = types.AGENTS.find((agent) => agent.id === "writer");
    const writerPreamble = prompts.agentPreamble("writer", baseSettings);
    assert.ok(writerPreamble.includes(writerAgent.name));
    assert.ok(writerPreamble.includes(writerAgent.role));
    assert.ok(writerPreamble.includes(writerAgent.skills[0]));
    assert.ok(writerPreamble.includes(prompts.KNOWLEDGE_BOUNDARY));
    const customSettings = {
      ...baseSettings,
      customAgent: { name: "老编辑", role: "审稿", persona: "谨慎克制", greeting: "你好" },
      agentOverrides: {
        custom: { instructions: "不要用成语" },
        writer: { name: "主笔甲", instructions: "多给例句" },
      },
    };
    const customPreamble = prompts.agentPreamble("custom", customSettings);
    for (const piece of ["老编辑", "审稿", "谨慎克制", "不要用成语", prompts.KNOWLEDGE_BOUNDARY]) {
      assert.ok(customPreamble.includes(piece), `自定义智能体前缀缺少：${piece}`);
    }
    const overriddenWriter = prompts.agentPreamble("writer", customSettings);
    assert.ok(overriddenWriter.includes("主笔甲"));
    assert.ok(overriddenWriter.includes("多给例句"));

    // ---- withLanguageDirective / resolvePreset ----
    const zhPrompt = prompts.withLanguageDirective("基础指令", "zh");
    assert.ok(zhPrompt.startsWith("基础指令"));
    assert.ok(zhPrompt.length > "基础指令".length);
    assert.ok(zhPrompt.includes("语言"));
    assert.equal(prompts.withLanguageDirective(zhPrompt, "zh"), zhPrompt, "中文语言指令必须幂等");
    const enPrompt = prompts.withLanguageDirective("Base prompt", "en");
    assert.ok(enPrompt.startsWith("Base prompt"));
    assert.ok(enPrompt.toLowerCase().includes("language"));
    assert.ok(enPrompt.includes("English"));
    assert.equal(prompts.withLanguageDirective(enPrompt, "en"), enPrompt, "英文语言指令必须幂等");
    assert.notEqual(enPrompt, zhPrompt);

    const chatBuiltin = defaults.BUILTIN_PRESETS.find((preset) => preset.feature === "chat");
    const toPresetLike = (def, id = "p-builtin") => ({
      id, feature: def.feature, name: def.name, systemPrompt: def.systemPrompt, userTemplate: def.userTemplate,
      temperature: def.temperature, modelRole: def.modelRole, enabled: true, isBuiltin: true,
    });
    // 兜底：预设列表为空时使用内置
    const fallback = prompts.resolvePreset("chat", [], null, "zh");
    assert.equal(fallback.id, null);
    assert.equal(fallback.name, chatBuiltin.name);
    assert.ok(fallback.systemPrompt.startsWith(chatBuiltin.systemPrompt));
    assert.ok(fallback.systemPrompt.includes("语言"));
    assert.equal(fallback.userTemplate, chatBuiltin.userTemplate);
    assert.equal(fallback.temperature, 0.8);
    // 英文界面：内置预设替换为 PRESET_EN 文案
    const localized = prompts.resolvePreset("chat", [toPresetLike(chatBuiltin)], "p-builtin", "en");
    assert.equal(localized.id, "p-builtin");
    assert.equal(localized.name, chatBuiltin.name);
    assert.ok(localized.systemPrompt.startsWith(presetEn.PRESET_EN[chatBuiltin.name].systemPrompt));
    assert.equal(localized.userTemplate, presetEn.PRESET_EN[chatBuiltin.name].userTemplate);
    // 中文界面：保留中文模板
    const zhResolved = prompts.resolvePreset("chat", [toPresetLike(chatBuiltin)], "p-builtin", "zh");
    assert.ok(zhResolved.systemPrompt.startsWith(chatBuiltin.systemPrompt));
    assert.equal(zhResolved.userTemplate, chatBuiltin.userTemplate);
    // 自定义预设优先于内置；disabled 的条目被忽略
    const customPreset = {
      id: "p-custom", feature: "chat", name: "我的搭档", systemPrompt: "自定义系统提示", userTemplate: "{{message}}",
      temperature: 0.7, modelRole: "chat", enabled: true, isBuiltin: false,
    };
    const disabledBuiltin = { ...toPresetLike(chatBuiltin, "p-off"), enabled: false };
    const picked = prompts.resolvePreset("chat", [disabledBuiltin, customPreset], null, "en");
    assert.equal(picked.id, "p-custom");
    assert.equal(picked.name, "我的搭档");
    assert.ok(picked.systemPrompt.startsWith("自定义系统提示"));
    assert.equal(picked.userTemplate, "{{message}}");
    assert.equal(picked.temperature, 0.7);
    // presetId 指向 disabled 时不得命中
    const ignoredDisabled = prompts.resolvePreset("chat", [disabledBuiltin, customPreset], "p-off", "zh");
    assert.equal(ignoredDisabled.id, "p-custom");

    // ---- assist-brief ----
    const modes = ["write", "continue", "polish"];
    for (const mode of modes) {
      const withDraft = assistBrief.buildFieldInstruction(mode, "人物小传", true);
      const blank = assistBrief.buildFieldInstruction(mode, "人物小传", false);
      assert.ok(withDraft.includes("人物小传"));
      assert.ok(blank.includes("人物小传"));
      assert.ok(withDraft.includes("只输出这个字段"));
      assert.notEqual(withDraft, blank, `${mode} 有草稿与无草稿的指令必须不同`);
    }
    assert.equal(
      assistBrief.buildAiInstruction("polish", "人物小传", "  草稿  "),
      assistBrief.buildFieldInstruction("polish", "人物小传", true),
    );
    assert.equal(
      assistBrief.buildAiInstruction("polish", "人物小传", "   "),
      assistBrief.buildFieldInstruction("polish", "人物小传", false),
    );
    assert.equal(
      assistBrief.labeledDraft([{ label: "甲", value: " 一 " }, { label: "乙", value: "  " }, { label: "丙", value: "三" }]),
      "甲：\n一\n\n丙：\n三",
    );
    const brief = assistBrief.composeAssistBrief({ instruction: " 写一段 ", idea: " 要克制 ", draft: " 旧稿 " });
    assert.ok(brief.message.includes("写一段"));
    assert.ok(brief.message.includes("旧稿"));
    assert.ok(brief.message.includes("要克制"));
    assert.equal(brief.instruction, brief.message);
    assert.equal(brief.selection, "旧稿");
    const emptyBrief = assistBrief.composeAssistBrief({ instruction: "   " });
    assert.equal(emptyBrief.message, "");
    assert.equal(emptyBrief.instruction, "");
    assert.equal("selection" in emptyBrief, false, "无草稿时不带 selection");
    assert.deepEqual(assistBrief.resolveTaskAuthorText(undefined, " 来自 instruction "), { message: "来自 instruction", instruction: "来自 instruction" });
    assert.deepEqual(assistBrief.resolveTaskAuthorText(" 作者消息 ", "指令"), { message: "作者消息", instruction: "指令" });
    const constrained = assistBrief.appendTaskConstraint("原内容", " 只写字段 ");
    assert.ok(constrained.startsWith("原内容"));
    assert.ok(constrained.includes("输出约束"));
    assert.ok(constrained.includes("作者任务"));
    assert.equal(assistBrief.appendTaskConstraint("原内容", "   "), "原内容");

    // ---- 原创性：defaults.ts 零《潮信》残留、零上游旧提示词原句 ----
    const defaultsSource = fs.readFileSync(abs("src/yanfield/lib/defaults.ts"), "utf8");
    for (const marker of ["潮信", "周晚", "陈伯", "小满", "顾衡", "DEMO_NOVEL", "DEMO_CHAPTERS", "demoChapterContent", "demoArchiveContent"]) {
      assert.equal(defaultsSource.includes(marker), false, `defaults.ts 不得保留《潮信》/旧示例残留：${marker}`);
    }
    for (const upstreamPhrase of [
      "你是一位深耕长篇小说多年的职业作者",
      "具体大于抽象",
      "你是结构工程师",
      "诊断标准：",
      "世界规则（3–5 条会限制人物的硬规则）",
    ]) {
      assert.equal(defaultsSource.includes(upstreamPhrase), false, `defaults.ts 预设必须原创起草，不得沿用上游原句：${upstreamPhrase}`);
    }
    const presetEnSource = fs.readFileSync(abs("src/yanfield/lib/ai/preset-en.ts"), "utf8");
    for (const upstreamPhrase of [
      "You are a professional long-form fiction writing partner",
      "You are a professional novelist with years of long-form experience",
      "You are a structural engineer",
    ]) {
      assert.equal(presetEnSource.includes(upstreamPhrase), false, `preset-en.ts 必须原创起草：${upstreamPhrase}`);
    }

    console.log("[cr3a] A1 passed (20 presets, en alignment, placeholders, templates, prompts, assist brief, original text)");
  }

  /* ================================================================
   * A2 计费与缓存用量
   * ============================================================== */
  {
    // ---- inputBreakdown ----
    assert.deepEqual(cacheUsage.inputBreakdown(100), { cached: 0, uncached: 0, unknown: 100, reported: 0 });
    assert.deepEqual(
      cacheUsage.inputBreakdown(100, { cacheReportedInputTokens: 80, cachedInputTokens: 30 }),
      { cached: 30, uncached: 50, unknown: 20, reported: 80 },
    );
    assert.deepEqual(
      cacheUsage.inputBreakdown(100, { cachedInputTokens: 30 }),
      { cached: 30, uncached: 70, unknown: 0, reported: 100 },
    );
    assert.deepEqual(
      cacheUsage.inputBreakdown(100, { cacheReportedInputTokens: 200, cachedInputTokens: 500 }),
      { cached: 100, uncached: 0, unknown: 0, reported: 100 },
    );
    assert.deepEqual(cacheUsage.inputBreakdown(-5, { cacheReportedInputTokens: 10 }), { cached: 0, uncached: 0, unknown: 0, reported: 0 });
    assert.deepEqual(cacheUsage.inputBreakdown(NaN, { cachedInputTokens: 5 }), { cached: 0, uncached: 0, unknown: 0, reported: 0 });
    assert.deepEqual(
      cacheUsage.inputBreakdown(100, { cacheReportedInputTokens: -1, cachedInputTokens: 20 }),
      { cached: 20, uncached: 80, unknown: 0, reported: 100 },
    );

    // ---- openAiCachedTokens ----
    const cachedOf = cacheUsage.openAiCachedTokens;
    assert.equal(cachedOf({ prompt_tokens: 100, prompt_cache_hit_tokens: 40 }), 40);
    assert.equal(cachedOf({ prompt_tokens: 100, prompt_cache_hit_tokens: 40, prompt_cache_miss_tokens: 60 }), 40);
    assert.equal(cachedOf({ prompt_tokens: 100, prompt_cache_hit_tokens: 40, prompt_cache_miss_tokens: 50 }), undefined);
    assert.equal(cachedOf({ prompt_tokens: 100, prompt_cache_hit_tokens: 40, prompt_cache_miss_tokens: 70 }), undefined);
    assert.equal(cachedOf({ prompt_tokens: 100, prompt_tokens_details: { cached_tokens: 25 } }), 25);
    assert.equal(cachedOf({ prompt_tokens: 100, prompt_cache_miss_tokens: 30 }), 70);
    assert.equal(cachedOf({ prompt_tokens: 100, prompt_cache_hit_tokens: 150 }), undefined);
    assert.equal(cachedOf({ prompt_tokens: 100, prompt_cache_hit_tokens: -1 }), undefined);
    assert.equal(cachedOf({ prompt_tokens: 100, prompt_tokens_details: { cached_tokens: "25" } }), undefined);
    assert.equal(cachedOf({ prompt_tokens: 100 }), undefined);
    assert.equal(cachedOf({ prompt_tokens: -1, prompt_cache_hit_tokens: 1 }), undefined);
    assert.equal(cachedOf({ prompt_tokens: 100, prompt_cache_miss_tokens: 120 }), undefined);
    assert.equal(cachedOf({ prompt_tokens: 100, prompt_cache_hit_tokens: 40, prompt_cache_miss_tokens: NaN }), undefined);
    assert.equal(cachedOf({ prompt_tokens: 100, prompt_cache_hit_tokens: 100 }), 100);

    // ---- estimateAiCost / formatCny ----
    const price = { inputPerMillion: 2, outputPerMillion: 8, cachedInputPerMillion: 0.5 };
    assert.equal(cost.estimateAiCost(1_000_000, 500_000, price), 6);
    assert.equal(
      cost.estimateAiCost(1_000_000, 500_000, price, { cacheReportedInputTokens: 300_000, cachedInputTokens: 200_000 }),
      5.7,
    );
    assert.equal(cost.estimateAiCost(1000, 500, { inputPerMillion: 0, outputPerMillion: 0 }), null);
    assert.equal(cost.estimateAiCost(1000, 500, { inputPerMillion: 0, outputPerMillion: 0, cachedInputPerMillion: 1 }), 0);
    assert.equal(
      cost.estimateAiCost(1000, 500, { inputPerMillion: 2, outputPerMillion: 8 }, { cacheReportedInputTokens: 500, cachedInputTokens: 500 }),
      null,
      "出现缓存命中但未填缓存单价时不得按 0 计算",
    );
    assert.equal(
      cost.estimateAiCost(1000, 500, { inputPerMillion: 2, outputPerMillion: 8, cachedInputPerMillion: NaN }, { cacheReportedInputTokens: 500, cachedInputTokens: 500 }),
      null,
    );
    assert.equal(cost.estimateAiCost(1000, 500, { inputPerMillion: NaN, outputPerMillion: 8 }), null);

    assert.equal(cost.formatCny(0), "¥0");
    assert.equal(cost.formatCny(-1), "¥0");
    assert.equal(cost.formatCny(NaN), "¥0");
    assert.equal(cost.formatCny(0.0000004), "¥<0.000001");
    assert.equal(cost.formatCny(0.000001), "¥0.000001");
    assert.equal(cost.formatCny(0.00005), "¥0.000050");
    assert.equal(cost.formatCny(0.005), "¥0.0050");
    assert.equal(cost.formatCny(0.01), "¥0.010");
    assert.equal(cost.formatCny(0.5), "¥0.500");
    assert.equal(cost.formatCny(1), "¥1.00");
    assert.equal(cost.formatCny(12.34), "¥12.34");

    // ---- DeepSeek 价目表与峰谷时段 ----
    const utc = (month, day, hour, minute = 0) => new Date(Date.UTC(2026, month - 1, day, hour, minute));
    assert.equal(deepseekPricing.isDeepSeekPeakTime(utc(1, 5, 0, 59)), false, "北京 08:59 属于空闲");
    assert.equal(deepseekPricing.isDeepSeekPeakTime(utc(1, 5, 1, 0)), true, "北京 09:00 进入高峰");
    assert.equal(deepseekPricing.isDeepSeekPeakTime(utc(1, 5, 3, 59)), true, "北京 11:59 仍为高峰");
    assert.equal(deepseekPricing.isDeepSeekPeakTime(utc(1, 5, 4, 0)), false, "北京 12:00 退出高峰");
    assert.equal(deepseekPricing.isDeepSeekPeakTime(utc(1, 5, 6, 0)), true, "北京 14:00 进入下午高峰");
    assert.equal(deepseekPricing.isDeepSeekPeakTime(utc(1, 5, 9, 59)), true, "北京 17:59 仍为高峰");
    assert.equal(deepseekPricing.isDeepSeekPeakTime(utc(1, 5, 10, 0)), false, "北京 18:00 退出高峰");
    assert.equal(deepseekPricing.isDeepSeekPeakTime(utc(1, 10, 2, 0)), false, "周六属于空闲");
    assert.equal(deepseekPricing.isDeepSeekPeakTime(utc(1, 4, 2, 0)), false, "周日属于空闲");
    assert.equal(deepseekPricing.isDeepSeekPeakTime(utc(1, 1, 2, 0)), false, "法定节假日属于空闲");
    assert.equal(deepseekPricing.isDeepSeekPeakTime(utc(10, 1, 2, 0)), false, "国庆属于空闲");
    assert.equal(deepseekPricing.isDeepSeekPeakTime(utc(1, 6, 2, 0)), true, "周二 10:00 属于高峰");

    assert.equal(deepseekPricing.currentPricePeriod(utc(1, 5, 2, 0)), "peak");
    assert.equal(deepseekPricing.currentPricePeriod(utc(1, 5, 12, 0)), "offpeak");
    assert.equal(deepseekPricing.pricePeriodLabel("peak"), "高峰时段");
    assert.equal(deepseekPricing.pricePeriodLabel("offpeak"), "空闲时段");

    assert.equal(deepseekPricing.canonicalPricingModel(" deepseek-v4-flash "), "deepseek-flash");
    assert.equal(deepseekPricing.canonicalPricingModel("deepseek-v4-flash-vision-exp"), "deepseek-flash");
    assert.equal(deepseekPricing.canonicalPricingModel("deepseek-flash"), "deepseek-flash");
    assert.equal(deepseekPricing.canonicalPricingModel("deepseek-v4-pro"), "deepseek-v4-pro");
    assert.equal(deepseekPricing.canonicalPricingModel("other-model"), null);
    assert.equal(deepseekPricing.canonicalPricingModel("   "), null);

    assert.deepEqual(deepseekPricing.builtinAiPricing("deepseek-flash", utc(1, 5, 2, 0)), {
      inputPerMillion: 2, cachedInputPerMillion: 0.04, outputPerMillion: 8,
    });
    assert.deepEqual(deepseekPricing.builtinAiPricing("deepseek-v4-flash", utc(1, 5, 12, 0)), {
      inputPerMillion: 1, cachedInputPerMillion: 0.02, outputPerMillion: 4,
    });
    assert.deepEqual(deepseekPricing.builtinAiPricing("deepseek-v4-pro", utc(1, 5, 2, 0)), {
      inputPerMillion: 9, cachedInputPerMillion: 0.3, outputPerMillion: 27,
    });
    assert.deepEqual(deepseekPricing.builtinAiPricing("deepseek-v4-pro", utc(1, 5, 12, 0)), {
      inputPerMillion: 4.5, cachedInputPerMillion: 0.15, outputPerMillion: 13.5,
    });
    assert.equal(deepseekPricing.builtinAiPricing("unknown-model", utc(1, 5, 2, 0)), null);

    const flashRates = deepseekPricing.deepseekPricingRates("deepseek-v4-flash");
    assert.ok(Array.isArray(flashRates) && flashRates.length === 2);
    assert.deepEqual(flashRates.map((entry) => [entry.periodKey, entry.period]), [["peak", "高峰时段"], ["offpeak", "空闲时段"]]);
    assert.deepEqual(flashRates[0].rate, { inputPerMillion: 2, cachedInputPerMillion: 0.04, outputPerMillion: 8 });
    assert.deepEqual(flashRates[1].rate, { inputPerMillion: 1, cachedInputPerMillion: 0.02, outputPerMillion: 4 });
    assert.equal(deepseekPricing.deepseekPricingRates("unknown-model"), null);

    // ---- parseDeepseekPricing ----
    const pricingTable = `<html><body><table class="pricing">
      <tr><th>项目</th><th>时段</th><th>deepseek-flash</th><th>deepseek-v4-pro</th></tr>
      <tr><td>输入（缓存未命中）</td><td rowspan="3">空闲时段</td><td>1<sup>脚注</sup>&#20803;</td><td>4.5元</td></tr>
      <tr><td>输入（缓存命中）</td><td>0.02元</td><td>0.15元</td></tr>
      <tr><td>百万tokens输出</td><td>4元</td><td>13.5元</td></tr>
      <tr><td>输入（缓存未命中）</td><td rowspan="3">高峰时段</td><td>2元</td><td>9元</td></tr>
      <tr><td>输入（缓存命中）</td><td>0.04元</td><td>0.3元</td></tr>
      <tr><td>百万tokens输出</td><td>8元</td><td>27元</td></tr>
    </table></body></html>`;
    assert.deepEqual(officialPricing.parseDeepseekPricing(pricingTable, "deepseek-v4-flash"), [
      { period: "空闲时段", inputPerMillion: 1, cachedInputPerMillion: 0.02, outputPerMillion: 4 },
      { period: "高峰时段", inputPerMillion: 2, cachedInputPerMillion: 0.04, outputPerMillion: 8 },
    ]);
    assert.deepEqual(officialPricing.parseDeepseekPricing(pricingTable, "deepseek-v4-pro"), [
      { period: "空闲时段", inputPerMillion: 4.5, cachedInputPerMillion: 0.15, outputPerMillion: 13.5 },
      { period: "高峰时段", inputPerMillion: 9, cachedInputPerMillion: 0.3, outputPerMillion: 27 },
    ]);
    assert.throws(() => officialPricing.parseDeepseekPricing("<div>没有价格表</div>", "deepseek-flash"), /未找到价格表/);
    assert.throws(() => officialPricing.parseDeepseekPricing(pricingTable, "deepseek-unknown"), /未列出此模型/);
    assert.throws(
      () => officialPricing.parseDeepseekPricing(pricingTable.replace("1<sup>脚注</sup>&#20803;", "1.5美元"), "deepseek-flash"),
      /格式已变化/,
    );
    assert.throws(
      () => officialPricing.parseDeepseekPricing(pricingTable.replace('rowspan="3"', 'rowspan="31"'), "deepseek-flash"),
      /结构异常/,
    );
    assert.equal(officialPricing.DEEPSEEK_PRICE_URL, deepseekPricing.DEEPSEEK_PRICE_SOURCE_URL);

    // ---- fetchOfficialPricing：内置价目表优先 ----
    const builtinPricing = await officialPricing.fetchOfficialPricing(
      { id: "prov_ds", kind: "deepseek", baseUrl: "https://api.deepseek.com" },
      "deepseek-v4-pro",
    );
    assert.equal(builtinPricing.providerId, "prov_ds");
    assert.equal(builtinPricing.model, "deepseek-v4-pro");
    assert.equal(builtinPricing.source, deepseekPricing.DEEPSEEK_PRICE_SOURCE_URL);
    assert.equal(builtinPricing.rates.length, 2);
    assert.deepEqual(
      builtinPricing.rates.map((rate) => [rate.period, rate.inputPerMillion, rate.cachedInputPerMillion, rate.outputPerMillion]),
      [
        ["高峰时段", 9, 0.3, 27],
        ["空闲时段", 4.5, 0.15, 13.5],
      ],
    );
    await assert.rejects(
      () => officialPricing.fetchOfficialPricing({ id: "p", baseUrl: "https://relay.example" }, "unknown-model"),
      /仅支持 DeepSeek 官方服务/,
    );

    // ---- fetchOfficialPricing：未知模型回退官网页面（本地桩 fetch） ----
    const futureTable = pricingTable.replaceAll("deepseek-v4-pro", "deepseek-brand-new");
    const realFetch = globalThis.fetch;
    const seen = [];
    try {
      globalThis.fetch = async (url, init) => {
        seen.push({ url: String(url), init });
        return new Response(futureTable, { status: 200, headers: { "content-type": "text/html" } });
      };
      const official = await officialPricing.fetchOfficialPricing(
        { id: "prov_ds", kind: "deepseek", baseUrl: "https://api.deepseek.com" },
        "deepseek-brand-new",
      );
      assert.equal(seen.length, 1);
      assert.equal(seen[0].url, officialPricing.DEEPSEEK_PRICE_URL);
      assert.equal(seen[0].init.cache, "no-store");
      assert.equal(seen[0].init.redirect, "error");
      assert.equal(seen[0].init.signal instanceof AbortSignal, true, "请求必须带超时信号");
      assert.equal(official.source, officialPricing.DEEPSEEK_PRICE_URL);
      assert.equal(official.rates.length, 2);

      globalThis.fetch = async () => new Response("down", { status: 503 });
      await assert.rejects(
        () => officialPricing.fetchOfficialPricing({ id: "p", baseUrl: "https://api.deepseek.com" }, "unknown-model"),
        /暂不可用（HTTP 503）/,
      );
      globalThis.fetch = async () => new Response("<table>" + "x".repeat(2_000_001) + "</table>", { status: 200 });
      await assert.rejects(
        () => officialPricing.fetchOfficialPricing({ id: "p", baseUrl: "https://api.deepseek.com" }, "unknown-model"),
        /页面异常/,
      );
    } finally {
      globalThis.fetch = realFetch;
    }

    console.log("[cr3a] A2 passed (cache breakdown, cost, CNY format, DeepSeek peak/offpeak, HTML pricing parse)");
  }

  /* ================================================================
   * A3 思考档位、能力、余额、桥接与模型同步
   * ============================================================== */
  {
    // ---- thinking 常量与标签（i18n 依赖标签原文） ----
    assert.deepEqual([...thinking.THINKING_EFFORTS], ["minimal", "low", "medium", "high", "xhigh", "max", "ultra"]);
    assert.deepEqual(thinking.THINKING_OPTIONS, [
      { value: "default", label: "默认" },
      { value: "off", label: "关闭" },
      { value: "minimal", label: "极简" },
      { value: "low", label: "轻量" },
      { value: "medium", label: "标准" },
      { value: "high", label: "深入" },
      { value: "xhigh", label: "更深入" },
      { value: "max", label: "尽力" },
      { value: "ultra", label: "极致" },
    ]);
    assert.equal(thinking.thinkingKey("prov_1", "model_a"), "prov_1:model_a");

    // ---- 未知服务：不假设支持思考 ----
    const foreign = { kind: "demo", baseUrl: "https://relay.example", models: [] };
    const foreignProfile = thinking.thinkingProfile(foreign, "m");
    assert.equal(foreignProfile.capability, undefined);
    assert.equal(foreignProfile.adapter, undefined);
    assert.deepEqual(foreignProfile.options.map((option) => option.value), ["default"]);
    assert.equal(thinking.supportsThinking(foreign, "m"), false);
    assert.deepEqual(thinking.thinkingParameters(foreign, "m", "high"), {});
    assert.equal(thinking.modelThinking({ modelThinking: { "p:m": "high" } }, { id: "p", ...foreign }, "m"), undefined);

    // ---- DeepSeek 服务默认档位 ----
    const ds = { kind: "deepseek", baseUrl: "https://api.deepseek.com", models: [] };
    const dsProfile = thinking.thinkingProfile(ds, "deepseek-flash");
    assert.equal(dsProfile.adapter, "deepseek");
    assert.equal(dsProfile.capability.supported, true);
    assert.equal(dsProfile.capability.format, "deepseek");
    assert.equal(dsProfile.capability.canDisable, true);
    assert.deepEqual(dsProfile.capability.levels, ["low", "high", "max"]);
    assert.deepEqual(dsProfile.options.map((option) => option.value), ["default", "off", "low", "high", "max"]);
    assert.equal(thinking.supportsThinking(ds, "deepseek-flash"), true);
    assert.deepEqual(thinking.thinkingParameters(ds, "deepseek-flash", "high"), {
      thinking: { type: "enabled" },
      reasoning_effort: "high",
    });
    assert.deepEqual(thinking.thinkingParameters(ds, "deepseek-flash", "low"), {
      thinking: { type: "enabled" },
      reasoning_effort: "low",
    });
    assert.deepEqual(thinking.thinkingParameters(ds, "deepseek-flash", "off"), { thinking: { type: "disabled" } });
    assert.deepEqual(thinking.thinkingParameters(ds, "deepseek-flash", "default"), {});
    assert.deepEqual(thinking.thinkingParameters(ds, "deepseek-flash", undefined), {});
    assert.deepEqual(thinking.thinkingParameters(ds, "deepseek-flash", "ultra"), {}, "未在能力档位里的值不得下发");
    for (const provider of [
      { kind: "harness", baseUrl: "harness:deepseek-account", models: [] },
      { kind: "harness", baseUrl: "harness:deepseek-official", models: [] },
      { kind: "harness", baseUrl: "harness:deepseek", models: [] },
      { kind: "deepseek", baseUrl: "https://mirror.example", models: [] },
      { kind: "harness", baseUrl: "https://api.deepseek.com/v1", models: [] },
    ]) {
      assert.equal(thinking.thinkingProfile(provider, "x").adapter, "deepseek", `应识别为 DeepSeek：${provider.baseUrl}`);
    }
    assert.equal(thinking.thinkingProfile({ kind: "harness", baseUrl: "harness:other", models: [] }, "x").adapter, undefined);

    // ---- 模型声明的能力优先于回退 ----
    const declared = {
      kind: "harness", baseUrl: "harness:other",
      models: [{ id: "m1", label: "M1", thinking: { supported: true, format: "deepseek", levels: ["low", "high"], canDisable: false } }],
    };
    const declaredProfile = thinking.thinkingProfile(declared, "m1");
    assert.equal(declaredProfile.adapter, "deepseek");
    assert.deepEqual(declaredProfile.options.map((option) => option.value), ["default", "low", "high"]);
    assert.equal(thinking.supportsThinking(declared, "m1"), true);
    assert.deepEqual(thinking.thinkingParameters(declared, "m1", "high"), {
      thinking: { type: "enabled" },
      reasoning_effort: "high",
    });
    assert.deepEqual(thinking.thinkingParameters(declared, "m1", "off"), {}, "canDisable=false 时 off 不可用");

    const foreignDeclared = {
      kind: "harness", baseUrl: "harness:other",
      models: [{ id: "m2", label: "M2", thinking: { supported: true, levels: ["high"], canDisable: true } }],
    };
    const foreignDeclaredProfile = thinking.thinkingProfile(foreignDeclared, "m2");
    assert.equal(foreignDeclaredProfile.adapter, undefined, "非 DeepSeek 且未声明 format 时不得生成参数");
    assert.deepEqual(foreignDeclaredProfile.options.map((option) => option.value), ["default"]);
    assert.equal(thinking.supportsThinking(foreignDeclared, "m2"), false);
    assert.deepEqual(thinking.thinkingParameters(foreignDeclared, "m2", "high"), {});

    const unsupportedDeclared = {
      kind: "deepseek", baseUrl: "https://api.deepseek.com",
      models: [{ id: "m3", label: "M3", thinking: { supported: false } }],
    };
    assert.equal(thinking.thinkingProfile(unsupportedDeclared, "m3").adapter, undefined, "显式 unsupported 不得回退到默认档位");
    assert.equal(thinking.supportsThinking(unsupportedDeclared, "m3"), false);

    // ---- modelThinking ----
    const dsProvider = { id: "prov_1", kind: "harness", baseUrl: "harness:deepseek-account", models: [] };
    assert.equal(thinking.modelThinking({ modelThinking: { "prov_1:deepseek-flash": "high" } }, dsProvider, "deepseek-flash"), "high");
    assert.equal(thinking.modelThinking({ modelThinking: { "prov_1:deepseek-flash": "ultra" } }, dsProvider, "deepseek-flash"), "default");
    assert.equal(thinking.modelThinking({}, dsProvider, "deepseek-flash"), "default");
    assert.equal(thinking.modelThinking({ modelThinking: { "prov_1:deepseek-flash": "off" } }, dsProvider, "deepseek-flash"), "off");

    // ---- model-capabilities ----
    const discover = modelCapabilities.discoverModelCapabilities;
    assert.deepEqual(discover(null), {});
    assert.deepEqual(discover([]), {});
    assert.deepEqual(discover("text"), {});
    assert.deepEqual(discover({
      context_window: 128000, context_length: 64000, max_output_tokens: 8192, max_tokens: 4096,
    }), { contextWindow: 128000, maxOutputTokens: 8192 });
    assert.deepEqual(discover({ context_length: 32000, max_input_tokens: 16000, max_tokens: 2048 }), {
      contextWindow: 32000, maxOutputTokens: 2048,
    });
    assert.deepEqual(discover({ max_input_tokens: 8000 }), { contextWindow: 8000 });
    assert.deepEqual(discover({
      context_window: -1, context_length: 0, max_input_tokens: 1.5, max_output_tokens: "8192", max_tokens: Number.MAX_SAFE_INTEGER + 1,
    }), {});
    const paramsResult = discover({ supported_parameters: ["tools", "reasoning", "x".repeat(128), 7, "x".repeat(127)] });
    assert.deepEqual(paramsResult.supportedParameters, ["tools", "reasoning", "x".repeat(127)]);
    const manyParams = discover({ supported_parameters: Array.from({ length: 105 }, (_, index) => `p${index}`) });
    assert.equal(manyParams.supportedParameters.length, 100);

    const effortThinking = discover({
      effort: { supported_levels: ["low", "high", "low", "extreme", 42, "max"], default_level: "high" },
      reasoning: { supported_efforts: ["minimal"], default_effort: "minimal", mandatory: true },
      supported_parameters: ["reasoning"],
    }).thinking;
    assert.equal(effortThinking.supported, true);
    assert.equal(effortThinking.format, "deepseek");
    assert.deepEqual(effortThinking.levels, ["low", "high", "max"]);
    assert.equal(effortThinking.defaultLevel, "high");
    assert.equal(effortThinking.canDisable, true);

    const reasoningThinking = discover({
      reasoning: { supported_efforts: ["medium", "high"], default_effort: "medium", mandatory: true },
      supported_parameters: ["reasoning"],
    }).thinking;
    assert.equal(reasoningThinking.supported, true);
    assert.equal(reasoningThinking.format, "deepseek");
    assert.deepEqual(reasoningThinking.levels, ["medium", "high"]);
    assert.equal(reasoningThinking.defaultLevel, "medium");
    assert.equal(reasoningThinking.canDisable, false);
    const reasoningOptional = discover({
      reasoning: { supported_efforts: ["high"], default_effort: "bogus" },
    }).thinking;
    assert.equal(reasoningOptional.canDisable, undefined, "未声明 mandatory 时不得臆断能否关闭");
    assert.equal(reasoningOptional.defaultLevel, undefined);

    const paramFallback = discover({ supported_parameters: ["reasoning", "tools"] }).thinking;
    assert.equal(paramFallback.supported, true);
    assert.equal(paramFallback.format, undefined);
    assert.equal(discover({ supported_parameters: ["tools"] }).thinking, undefined);

    // ---- provider-kind ----
    assert.equal(providerKind.normalizeProviderKind("demo"), "demo");
    assert.equal(providerKind.normalizeProviderKind("harness"), "harness");
    for (const legacy of ["deepseek", "openai", "anthropic", "gemini", "ollama", "", null, undefined, 42]) {
      assert.equal(providerKind.normalizeProviderKind(legacy), "deepseek", `历史类型应归一到 deepseek：${String(legacy)}`);
    }

    // ---- agent-display ----
    const agent = { name: "写作", englishName: "Writer" };
    const disposeBridge = i18n.installLocaleBridge({ getLocale: () => "zh", subscribe: () => () => undefined });
    try {
      assert.equal(agentDisplay.localizedAgentName(agent), "写作");
      const disposeEn = i18n.installLocaleBridge({ getLocale: () => "en", subscribe: () => () => undefined });
      try {
        assert.equal(agentDisplay.localizedAgentName(agent), "Writer");
        assert.equal(agentDisplay.localizedAgentName({ name: "无名" }), "无名");
      } finally {
        disposeEn();
      }
      assert.equal(agentDisplay.localizedAgentName(agent), "写作");
    } finally {
      disposeBridge();
    }

    // ---- balance ----
    assert.equal(balance.supportsBalance({ baseUrl: "https://api.deepseek.com/v1" }), true);
    assert.equal(balance.supportsBalance({ baseUrl: "https://api.deepseek.com.evil.example" }), false);
    assert.equal(balance.supportsBalance({ baseUrl: "https://relay.example" }), false);
    assert.equal(balance.supportsBalance({ baseUrl: "不是 URL" }), false);
    assert.equal(balance.supportsAccountBalance({ kind: "harness", baseUrl: "harness:deepseek-account" }), true);
    assert.equal(balance.supportsAccountBalance({ kind: "deepseek", baseUrl: "harness:deepseek-account" }), false);
    assert.equal(balance.supportsAccountBalance({ kind: "harness", baseUrl: "harness:other" }), false);
    assert.equal(balance.providerShowsBalance({ kind: "deepseek", baseUrl: "https://api.deepseek.com" }), true);
    assert.equal(balance.providerShowsBalance({ kind: "harness", baseUrl: "harness:deepseek-account" }), true);
    assert.equal(balance.providerShowsBalance({ kind: "harness", baseUrl: "harness:other" }), false);
    assert.equal(balance.providerShowsBalance({ kind: "demo", baseUrl: "" }), false);

    // ---- harness-bridge ----
    assert.equal(harnessBridge.harnessRouteOf("harness:deepseek-account"), "deepseek-account");
    assert.equal(harnessBridge.harnessRouteOf("  harness: route-a  "), "route-a");
    assert.equal(harnessBridge.harnessRouteOf("harness:"), null);
    assert.equal(harnessBridge.harnessRouteOf("harness:   "), null);
    assert.equal(harnessBridge.harnessRouteOf("https://api.deepseek.com"), null);
    assert.equal(harnessBridge.harnessRouteOf(null), null);
    assert.equal(harnessBridge.harnessRouteOf(undefined), null);
    const baseBridge = {
      providerRoute: () => "route-a",
      defaultModel: () => "deepseek-flash",
      listProviders: () => [],
      discoverModels: async () => [],
      stream: async function* stream() {},
    };
    assert.equal(harnessBridge.getHarnessBridge(), null);
    harnessBridge.setHarnessBridge(baseBridge);
    assert.equal(harnessBridge.getHarnessBridge(), baseBridge);
    harnessBridge.setHarnessBridge(null);
    assert.equal(harnessBridge.getHarnessBridge(), null);

    // ---- getProviderBalance：账号路由（桥接钱包折算） ----
    const accountProvider = {
      id: "prov_dsh", name: "DSH", kind: "harness", baseUrl: "harness:deepseek-account",
      apiKey: "", models: [], enabled: true, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
    };
    harnessBridge.setHarnessBridge({
      ...baseBridge,
      accountBalance: async () => ({
        wallets: [{ currency: "USD", balance: "3.50" }, { currency: "CNY", balance: "10.00" }],
        bonusWallets: [{ currency: "CNY", balance: "2.50" }, { currency: "USD", balance: "0E-16" }],
      }),
    });
    try {
      const snapshot = await balance.getProviderBalance(accountProvider);
      assert.deepEqual(snapshot.balances, [
        { currency: "CNY", total: "12.50", granted: "2.50", toppedUp: "10.00" },
        { currency: "USD", total: "3.50", granted: "0.00", toppedUp: "3.50" },
      ]);
      assert.equal(snapshot.isAvailable, true);
      assert.ok(!Number.isNaN(Date.parse(snapshot.fetchedAt)));
    } finally {
      harnessBridge.setHarnessBridge(null);
    }
    const expectProviderError = async (fn, status, pattern) => {
      await assert.rejects(fn, (error) => {
        assert.equal(error?.name, "ProviderError");
        assert.equal(error.status, status, `状态应为 ${status}，实际 ${error.status}: ${error.message}`);
        assert.match(error.message, pattern);
        return true;
      });
    };
    harnessBridge.setHarnessBridge({ ...baseBridge, accountBalance: async () => null });
    try {
      await expectProviderError(() => balance.getProviderBalance(accountProvider), 400, /没有读到已登录/);
    } finally {
      harnessBridge.setHarnessBridge(null);
    }
    harnessBridge.setHarnessBridge({ ...baseBridge, accountBalance: async () => { throw new Error("token expired"); } });
    try {
      await expectProviderError(() => balance.getProviderBalance(accountProvider), 502, /余额查询失败：token expired/);
    } finally {
      harnessBridge.setHarnessBridge(null);
    }
    harnessBridge.setHarnessBridge({ ...baseBridge });
    try {
      await expectProviderError(() => balance.getProviderBalance(accountProvider), 400, /此服务暂未接入官方余额查询/);
    } finally {
      harnessBridge.setHarnessBridge(null);
    }

    const directProvider = {
      id: "prov_ds2", name: "DS", kind: "deepseek", baseUrl: "https://api.deepseek.com",
      apiKey: "", models: [], enabled: true, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
    };
    await expectProviderError(() => balance.getProviderBalance(directProvider), 400, /请先填写 API Key/);
    await expectProviderError(
      () => balance.getProviderBalance({ ...directProvider, baseUrl: "https://relay.example" }),
      400,
      /此服务暂未接入官方余额查询/,
    );

    // ---- getProviderBalance：官方接口（本地桩 fetch） ----
    const realFetch = globalThis.fetch;
    try {
      const calls = [];
      globalThis.fetch = async (url, init) => {
        calls.push({ url: String(url), init });
        return new Response(
          JSON.stringify({
            is_available: true,
            balance_infos: [
              { currency: "CNY", total_balance: "8.00", granted_balance: "1.00", topped_up_balance: "7.00" },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      };
      const direct = await balance.getProviderBalance({ ...directProvider, apiKey: "  sk-test  " });
      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, "https://api.deepseek.com/user/balance");
      assert.equal(calls[0].init.headers.Authorization, "Bearer sk-test");
      assert.equal(calls[0].init.cache, "no-store");
      assert.equal(calls[0].init.redirect, "error");
      assert.equal(calls[0].init.signal instanceof AbortSignal, true);
      assert.deepEqual(direct.balances, [{ currency: "CNY", total: "8.00", granted: "1.00", toppedUp: "7.00" }]);
      assert.equal(direct.isAvailable, true);

      globalThis.fetch = async () => new Response("", { status: 401 });
      await expectProviderError(() => balance.getProviderBalance({ ...directProvider, apiKey: "sk-test" }), 401, /鉴权失败/);
      globalThis.fetch = async () => new Response("", { status: 503 });
      await expectProviderError(() => balance.getProviderBalance({ ...directProvider, apiKey: "sk-test" }), 503, /HTTP 503/);
      globalThis.fetch = async () => new Response(JSON.stringify({ is_available: true }), { status: 200 });
      await expectProviderError(() => balance.getProviderBalance({ ...directProvider, apiKey: "sk-test" }), 500, /格式不受支持/);
      globalThis.fetch = async () => new Response(JSON.stringify({
        is_available: true,
        balance_infos: [{ currency: "CNY", total_balance: "abc", granted_balance: "1", topped_up_balance: "1" }],
      }), { status: 200 });
      await expectProviderError(() => balance.getProviderBalance({ ...directProvider, apiKey: "sk-test" }), 500, /金额格式异常/);
    } finally {
      globalThis.fetch = realFetch;
    }

    // ---- model-sync ----
    db.getDb();
    const legacy = repo.createProvider({
      name: "旧名字",
      kind: "harness",
      baseUrl: "harness:route-a",
      models: [{ id: "old", label: "旧模型", contextWindow: 32000 }],
    });
    const demoProvider = repo.createProvider({ name: "离线", kind: "demo", baseUrl: "", models: [] });
    const routeA = {
      id: "route-a", name: "路由甲", available: true,
      models: [{ id: "m1", label: "模型一", contextWindow: 128000 }],
    };
    const routeB = { id: "route-b", name: "路由乙", available: false, unavailableReason: "尚未登录", models: [] };
    let routes = [routeA, routeB];
    harnessBridge.setHarnessBridge({ ...baseBridge, listRoutes: async () => routes });
    try {
      const synced = await modelSync.syncHarnessProviders();
      const updated = synced.find((provider) => provider.id === legacy.id);
      assert.ok(updated, "既有 harness Provider 必须保留原 ID");
      assert.equal(updated.name, "路由甲");
      assert.deepEqual(updated.models, routeA.models);
      assert.equal(updated.available, true);
      const created = synced.find((provider) => provider.kind === "harness" && provider.baseUrl === "harness:route-b");
      assert.ok(created, "新路由必须自动建 Provider");
      assert.equal(created.name, "路由乙");
      assert.deepEqual(created.models, []);
      assert.equal(created.available, false);
      assert.equal(created.unavailableReason, "尚未登录");
      assert.equal(synced.find((provider) => provider.id === demoProvider.id).name, "离线", "非 harness Provider 不受影响");
      assert.equal(repo.listProviders().filter((provider) => provider.kind === "harness").length, 2);

      const second = await modelSync.syncHarnessProviders();
      assert.equal(second.find((provider) => provider.id === legacy.id).id, legacy.id);
      assert.equal(repo.listProviders().filter((provider) => provider.kind === "harness").length, 2, "重复同步不得产生重复 Provider");

      routes = [routeB];
      const afterRemoval = await modelSync.syncHarnessProviders();
      const orphan = afterRemoval.find((provider) => provider.id === legacy.id);
      assert.equal(orphan.available, false);
      assert.equal(orphan.unavailableReason, "宿主没有注册当前路由");

      harnessBridge.setHarnessBridge({ ...baseBridge, listRoutes: async () => { throw new Error("host down"); } });
      const fallback = await modelSync.syncHarnessProviders();
      assert.deepEqual(
        fallback.map((provider) => provider.id).sort(),
        repo.listProviders().map((provider) => provider.id).sort(),
        "宿主路由列表不可用时回落为当前 Provider 列表",
      );
    } finally {
      harnessBridge.setHarnessBridge(null);
    }

    console.log("[cr3a] A3 passed (thinking levels/params, model capabilities, balance, provider-kind, display, bridge, model sync)");
  }

  console.log("[cr3a] ALL GROUPS PASSED");
} finally {
  try {
    if (typeof db?.closeDatabase === "function") db.closeDatabase();
  } catch {
    /* 清理失败不掩盖断言错误 */
  }
  fs.rmSync(dir, { recursive: true, force: true });
}
