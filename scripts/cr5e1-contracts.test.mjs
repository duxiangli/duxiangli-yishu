/**
 * 洁净室 Phase CR-5e-1 契约测试（test-first）：锁定 AI 面板底座、工具与中小组件 24 模块的公开行为。
 *
 * Z1 纯函数与逻辑契约：errors 错误人性化 / model-info / styles / skills / utils 核心纯函数。
 * Z2 导出完整性、浏览器边界、选择器与品牌扫描：24 模块导出；0 node:*；0 别名；0 同行 ; import；
 *    AgentReply data-testid="agent-reply"；BalanceIndicator data-testid="balance-indicator"；
 *    0 处旧占位词与 DeepSeek Harness。
 * Z3 SSR 渲染烟测：展示组件 renderToStaticMarkup 不抛错。
 *
 * 纯 node:assert + esbuild 打包，零外网、零真实 DOM。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const abs = (rel) => path.join(root, rel);
const readText = (rel) => fs.readFileSync(abs(rel), "utf8");
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-cr5e1-"));
const outFile = path.join(tmpDir, "bundle.mjs");

const TARGET_FILES = [
  "src/yanfield/components/ai/index.ts",
  "src/yanfield/components/ai/AgentReply.tsx",
  "src/yanfield/components/ai/AiSpendLine.tsx",
  "src/yanfield/components/ai/UsageIndicator.tsx",
  "src/yanfield/components/ai/AgentProgress.tsx",
  "src/yanfield/components/ai/ModelKeyHint.tsx",
  "src/yanfield/components/ai/styles.ts",
  "src/yanfield/components/ai/ThinkingPreview.tsx",
  "src/yanfield/components/ai/skills.ts",
  "src/yanfield/components/ai/WelcomePanel.tsx",
  "src/yanfield/components/ai/model-info.ts",
  "src/yanfield/components/ai/ActionReview.tsx",
  "src/yanfield/components/ai/BalanceIndicator.tsx",
  "src/yanfield/components/ai/types.ts",
  "src/yanfield/components/ai/AgentPicker.tsx",
  "src/yanfield/components/ai/ContextMeter.tsx",
  "src/yanfield/components/ai/errors.ts",
  "src/yanfield/components/ai/AiTaskBar.tsx",
  "src/yanfield/components/ai/ChatMessageView.tsx",
  "src/yanfield/components/ai/MentionPicker.tsx",
  "src/yanfield/components/ai/ChatHistorySheet.tsx",
  "src/yanfield/components/ai/ContextDrawer.tsx",
  "src/yanfield/components/ai/CodexProposal.tsx",
  "src/yanfield/components/ai/utils.ts",
];

/* ------------------------------ 打包 ------------------------------ */
const entrySource = [
  `export * as agentReply from "./src/yanfield/components/ai/AgentReply.tsx";`,
  `export * as aiSpendLine from "./src/yanfield/components/ai/AiSpendLine.tsx";`,
  `export * as usageIndicator from "./src/yanfield/components/ai/UsageIndicator.tsx";`,
  `export * as agentProgress from "./src/yanfield/components/ai/AgentProgress.tsx";`,
  `export * as modelKeyHint from "./src/yanfield/components/ai/ModelKeyHint.tsx";`,
  `export * as styles from "./src/yanfield/components/ai/styles.ts";`,
  `export * as thinkingPreview from "./src/yanfield/components/ai/ThinkingPreview.tsx";`,
  `export * as skills from "./src/yanfield/components/ai/skills.ts";`,
  `export * as welcomePanel from "./src/yanfield/components/ai/WelcomePanel.tsx";`,
  `export * as modelInfo from "./src/yanfield/components/ai/model-info.ts";`,
  `export * as actionReview from "./src/yanfield/components/ai/ActionReview.tsx";`,
  `export * as balanceIndicator from "./src/yanfield/components/ai/BalanceIndicator.tsx";`,
  `export * as agentPicker from "./src/yanfield/components/ai/AgentPicker.tsx";`,
  `export * as contextMeter from "./src/yanfield/components/ai/ContextMeter.tsx";`,
  `export * as errors from "./src/yanfield/components/ai/errors.ts";`,
  `export * as aiTaskBar from "./src/yanfield/components/ai/AiTaskBar.tsx";`,
  `export * as chatMessageView from "./src/yanfield/components/ai/ChatMessageView.tsx";`,
  `export * as mentionPicker from "./src/yanfield/components/ai/MentionPicker.tsx";`,
  `export * as chatHistorySheet from "./src/yanfield/components/ai/ChatHistorySheet.tsx";`,
  `export * as contextDrawer from "./src/yanfield/components/ai/ContextDrawer.tsx";`,
  `export * as codexProposal from "./src/yanfield/components/ai/CodexProposal.tsx";`,
  `export * as utils from "./src/yanfield/components/ai/utils.ts";`,
  `export * as typesMod from "./src/yanfield/components/ai/types.ts";`,
  `export * as kit from "./src/yanfield/components/ui/kit.tsx";`,
  `export * as types from "./src/yanfield/lib/types.ts";`,
  `export * as React from "react";`,
  `export { renderToStaticMarkup } from "react-dom/server";`,
].join("\n");

await esbuild.build({
  stdin: { contents: entrySource, resolveDir: root, loader: "tsx", sourcefile: "cr5e1-entry.tsx" },
  outfile: outFile,
  bundle: true,
  platform: "node",
  format: "esm",
  jsx: "automatic",
  target: "node22",
  loader: { ".css": "empty" },
  external: ["node:sqlite"],
  alias: {
    "@": abs("src/yanfield"),
    "next/link": abs("client/shims/link.tsx"),
    "next/navigation": abs("client/shims/navigation.ts"),
    "next/server": abs("src/shims/next-server.ts"),
  },
  plugins: [{
    name: "root-package-json",
    setup(build) {
      build.onResolve({ filter: /^@\/package\.json$/ }, () => ({ path: abs("package.json") }));
    },
  }],
  banner: {
    js: 'import { createRequire as __yfCreateRequire } from "node:module"; const require = __yfCreateRequire(import.meta.url);',
  },
  logLevel: "silent",
});

const mod = await import(pathToFileURL(outFile).href);
const h = mod.React.createElement;
const render = (element) => mod.renderToStaticMarkup(element);
const renderWithProviders = (element) => render(h(mod.kit.ToastProvider, null, element));

/* ================================================================
 * Z1 纯函数与逻辑契约
 * ================================================================ */
{
  // errors 人性化
  const auth = mod.errors.humanizeAiError("401 Unauthorized: invalid api key");
  assert.match(auth.title, /API Key/);
  assert.equal(auth.action, "settings-models");
  const noProvider = mod.errors.humanizeAiError("还没有可用的 AI 模型");
  assert.match(noProvider.title, /没有可用的 AI 模型/);
  const rate = mod.errors.humanizeAiError("HTTP 429 too many requests", { status: 429 });
  assert.match(rate.title, /429/);
  const timeout = mod.errors.humanizeAiError("request timed out");
  assert.match(timeout.title, /超时/);
  const server = mod.errors.humanizeAiError("upstream exploded", { status: 502 });
  assert.match(server.title, /502/);
  const empty = mod.errors.humanizeAiError(null);
  assert.match(empty.title, /AI 请求失败/);
  const context = mod.errors.humanizeAiError("maximum context length exceeded");
  assert.match(context.title, /上下文/);

  // styles 文风读写
  assert.equal(mod.styles.readStyleFromInstruction(""), null);
  assert.equal(mod.styles.readStyleFromInstruction("随便一句"), null);
  const styled = mod.styles.applyStyleToInstruction("保留这句\n【文风偏好】冷峻克制", "轻松诙谐");
  assert.ok(styled.includes("保留这句"));
  assert.ok(styled.includes("【文风偏好】轻松诙谐"));
  assert.equal(mod.styles.readStyleFromInstruction(styled), "轻松诙谐");
  assert.equal(mod.styles.applyStyleToInstruction(styled, null), "保留这句");
  assert.ok(mod.styles.STYLE_OPTIONS.length >= 5);

  // skills
  assert.equal(mod.skills.SKILL_CARDS.length, 4);
  assert.ok(mod.skills.SKILL_OPTIONS.some((item) => item.label === "拆章" && item.chapterOperation));
  assert.ok(mod.skills.SKILL_OPTIONS.some((item) => item.label === "去 AI 味" && item.prompt.length > 10));
  assert.ok(mod.skills.SKILL_CARDS.every((card) => card.feature && card.label && card.prompt));

  // model-info
  assert.equal(mod.modelInfo.budgetLabel(0), "不限");
  assert.equal(mod.modelInfo.budgetLabel(null), "不限");
  assert.equal(mod.modelInfo.budgetLabel(96000), "96k");
  assert.equal(mod.modelInfo.budgetLabel(1500), mod.utils.formatTokens(1500));
  assert.equal(mod.modelInfo.readConfiguredBudget(null), null);
  assert.equal(mod.modelInfo.readConfiguredBudget({ defaultContext: { contextBudget: 128000 } }), 128000);
  assert.equal(mod.modelInfo.readConfiguredBudget({ defaultContext: { contextBudget: -3 } }), null);
  assert.equal(mod.modelInfo.withContextBudget({ contextBudget: 0 }, 56000.4).contextBudget, 56000);
  assert.equal(mod.modelInfo.withContextBudget({ contextBudget: 0 }, -2).contextBudget, 0);
  const budget = mod.modelInfo.recommendedContextBudget(128000, 8192);
  assert.ok(Number.isFinite(budget) && budget >= 1000);
  assert.equal(mod.modelInfo.recommendedContextBudget(0, 1000), null);
  assert.equal(mod.modelInfo.recommendedContextBudget(null, null), null);
  const target = {
    providerId: "p1", providerName: "主服务", providerKind: "openai",
    model: "m1", modelLabel: "M1", contextWindow: 128000, maxOutputTokens: 8192, ready: true,
  };
  assert.equal(mod.modelInfo.formatModelTarget(target), "主服务 / m1");
  assert.equal(mod.modelInfo.formatModelTarget(null), "");

  // utils
  assert.equal(mod.utils.formatTokens(0), "0");
  assert.equal(mod.utils.formatTokens(999), "999");
  assert.equal(mod.utils.formatTokens(1234), "1.2k");
  assert.equal(mod.utils.formatTokens(12345), "12k");
  assert.equal(mod.utils.formatTokens(2_500_000), "2.5M");
  assert.equal(mod.utils.agentInitial({ name: "主编", englishName: "Editor", tint: "accent" }), "主");
  assert.equal(mod.utils.agentInitial({ name: "ada", englishName: "Ada", tint: "jade" }), "A");
  assert.equal(mod.utils.agentInitial({ name: "", englishName: "", tint: "ink" }), "AI");
  assert.equal(mod.utils.isBodyAction({ id: "a", type: "insert", label: "", payload: "", applied: false }), true);
  assert.equal(mod.utils.isBodyAction({ id: "a", type: "save-archive", label: "", payload: "", applied: false }), false);
  assert.equal(
    mod.utils.extractActionText({ id: "a", type: "insert", label: "", payload: { html: "  <p>正文</p> " }, applied: false }),
    "<p>正文</p>",
  );
  assert.equal(mod.utils.extractActionText({ id: "a", type: "insert", label: "", payload: " 纯文本 " , applied: false }), "纯文本");
  assert.equal(mod.utils.extractActionText({ id: "a", type: "insert", label: "", payload: {}, applied: false }), "");
  const normalized = mod.utils.normalizeContextPreview({
    sections: [{ id: "characters", label: "角色资料", tokens: 12, text: "abc", included: true }, null],
    tokens: 20,
    budget: 100,
    dropped: ["x", 1],
  });
  assert.equal(normalized.sections.length, 1);
  assert.equal(normalized.totalTokens, 20);
  assert.equal(normalized.budget, 100);
  assert.deepEqual(normalized.dropped, ["x"]);
  const fallback = mod.utils.normalizeContextPreview({ sections: [{ tokens: 5 }] });
  assert.equal(fallback.sections[0].id, "section-1");
  assert.equal(fallback.totalTokens, 5);
  assert.equal(fallback.budget, 0);
  assert.equal(mod.utils.modeToRequestMode("skill"), "collaborate");
  assert.equal(mod.utils.modeToRequestMode("chat"), "chat");
  assert.ok(mod.utils.composeChatMessage("写一段", "draft").startsWith("【起草模式】"));
  assert.equal(mod.utils.composeChatMessage("写一段", "chat"), "写一段");
  const toggle = mod.utils.resolveContextToggle("novelOutline");
  assert.ok(toggle && toggle.get({ includeNovelOutline: true }) === true);
  assert.equal(mod.utils.resolveContextToggle("unknown-section-xyz"), null);
  assert.equal(mod.utils.resolveContextToggle(undefined, "角色"), mod.utils.resolveContextToggle("characters"));
  assert.equal(mod.utils.CHAPTER_SUMMARY_TOGGLE.get({ includeChapterSummaries: 0 }), false);
  assert.deepEqual(mod.utils.CHAPTER_SUMMARY_TOGGLE.set({ includeChapterSummaries: 0 }, true), { includeChapterSummaries: 3 });
  assert.equal(mod.utils.isAbortError({ name: "AbortError" }), true);
  assert.equal(mod.utils.isAbortError(new Error("x")), false);
  const ui = mod.utils.toUiMessage({
    id: "m1", role: "assistant", content: "你好", actions: [], status: "complete",
    provider: "p", model: "m", usage: null, error: "", createdAt: "2026-01-01T00:00:00.000Z",
  });
  assert.equal(ui.content, "你好");
  assert.equal(ui.status, "complete");
  assert.deepEqual(ui.actions, []);

  // describeAiSpend format
  const price = { inputPerMillion: 2, outputPerMillion: 8 };
  const spend = mod.aiSpendLine.describeAiSpend(1000, 500, price);
  assert.match(spend, /1\.0k/);
  assert.match(spend, /¥/);
  console.log("[cr5e1] Z1 pure helpers passed");
}

/* ================================================================
 * Z2 导出完整性、浏览器边界、选择器与品牌扫描
 * ================================================================ */
{
  const functionExports = [
    ["AgentReply", mod.agentReply.AgentReply],
    ["describeAiSpend", mod.aiSpendLine.describeAiSpend],
    ["AiSpendLine", mod.aiSpendLine.AiSpendLine],
    ["UsageIndicator", mod.usageIndicator.UsageIndicator],
    ["ContextStatus", mod.usageIndicator.ContextStatus],
    ["AgentProgress", mod.agentProgress.AgentProgress],
    ["ModelKeyHint", mod.modelKeyHint.ModelKeyHint],
    ["ThinkingPreview", mod.thinkingPreview.ThinkingPreview],
    ["WelcomePanel", mod.welcomePanel.WelcomePanel],
    ["budgetLabel", mod.modelInfo.budgetLabel],
    ["readConfiguredBudget", mod.modelInfo.readConfiguredBudget],
    ["withContextBudget", mod.modelInfo.withContextBudget],
    ["describeModelTarget", mod.modelInfo.describeModelTarget],
    ["recommendedContextBudget", mod.modelInfo.recommendedContextBudget],
    ["formatModelTarget", mod.modelInfo.formatModelTarget],
    ["ActionReview", mod.actionReview.ActionReview],
    ["BalanceIndicator", mod.balanceIndicator.BalanceIndicator],
    ["AgentPicker", mod.agentPicker.AgentPicker],
    ["useContextPreview", mod.contextMeter.useContextPreview],
    ["ContextMeter", mod.contextMeter.ContextMeter],
    ["humanizeAiError", mod.errors.humanizeAiError],
    ["AiTaskBar", mod.aiTaskBar.AiTaskBar],
    ["MentionPicker", mod.mentionPicker.MentionPicker],
    ["ChatHistorySheet", mod.chatHistorySheet.ChatHistorySheet],
    ["ContextDrawer", mod.contextDrawer.ContextDrawer],
    ["CodexProposal", mod.codexProposal.CodexProposal],
    ["readStyleFromInstruction", mod.styles.readStyleFromInstruction],
    ["applyStyleToInstruction", mod.styles.applyStyleToInstruction],
    ["resolveAgent", mod.utils.resolveAgent],
    ["listAgents", mod.utils.listAgents],
    ["createContextConfig", mod.utils.createContextConfig],
    ["resolveContextToggle", mod.utils.resolveContextToggle],
    ["normalizeContextPreview", mod.utils.normalizeContextPreview],
    ["composeChatMessage", mod.utils.composeChatMessage],
    ["extractActionText", mod.utils.extractActionText],
    ["formatTokens", mod.utils.formatTokens],
    ["isAbortError", mod.utils.isAbortError],
  ];
  for (const [label, fn] of functionExports) {
    assert.equal(typeof fn, "function", `缺少导出或非可调用: ${label}`);
  }
  for (const [label, value] of [
    ["STYLE_OPTIONS", mod.styles.STYLE_OPTIONS],
    ["STYLE_PREFIX", mod.styles.STYLE_PREFIX],
    ["SKILL_CARDS", mod.skills.SKILL_CARDS],
    ["SKILL_OPTIONS", mod.skills.SKILL_OPTIONS],
    ["DEFAULT_CONTEXT_BUDGET", mod.modelInfo.DEFAULT_CONTEXT_BUDGET],
    ["BUDGET_OPTIONS", mod.modelInfo.BUDGET_OPTIONS],
    ["AGENT_TINT_CLASS", mod.utils.AGENT_TINT_CLASS],
    ["CHAPTER_SUMMARY_TOGGLE", mod.utils.CHAPTER_SUMMARY_TOGGLE],
    ["ACTION_LABEL", mod.utils.ACTION_LABEL],
    ["MENTION_TYPE_LABEL", mod.utils.MENTION_TYPE_LABEL],
    ["MENTION_TYPE_ORDER", mod.utils.MENTION_TYPE_ORDER],
  ]) {
    assert.notEqual(value, undefined, `缺少导出: ${label}`);
  }
  assert.notEqual(mod.chatMessageView.ChatMessageView, undefined, "缺少导出: ChatMessageView");
  assert.equal(typeof mod.welcomePanel.default, "function", "WelcomePanel default export");
  assert.equal(typeof mod.balanceIndicator.default, "function", "BalanceIndicator default export");

  const forbiddenImport = /(?:from\s+|import\s*\(\s*|require\s*\(\s*)["']node:/;
  const aliasImport = /import\s+(?:type\s+)?\{[^}]*\bas\s+[A-Za-z_$][\w$]*[^}]*\}\s*from/;
  const inlineImport = /;[ \t]+import\b/;
  for (const rel of TARGET_FILES) {
    const source = readText(rel);
    assert.equal(forbiddenImport.test(source), false, `${rel} 不得导入 node:* 模块`);
    assert.equal(aliasImport.test(source), false, `${rel} 不得使用人工导入别名`);
    assert.equal(inlineImport.test(source), false, `${rel} 不得出现同行 ; import 拼接`);
    assert.equal(/潮信|周晚|陈伯|小满|顾衡|DeepSeek Harness/.test(source), false, `${rel} 残留旧占位或品牌文案`);
  }
  assert.ok(readText("src/yanfield/components/ai/AgentReply.tsx").includes('data-testid="agent-reply"'));
  assert.ok(readText("src/yanfield/components/ai/BalanceIndicator.tsx").includes('data-testid="balance-indicator"'));
  console.log("[cr5e1] Z2 exports, boundary, selectors & brand scan passed");
}

/* ================================================================
 * Z3 SSR 渲染烟测
 * ================================================================ */
{
  const agent = mod.types.AGENTS[0];
  assert.ok(agent, "AGENTS fixture");

  const reply = renderWithProviders(h(mod.agentReply.AgentReply, { text: "第一段\n\n第二段", streaming: false }));
  assert.ok(reply.includes('data-testid="agent-reply"'), "AgentReply SSR test id");
  assert.ok(reply.includes("第一段"), "AgentReply SSR content");
  const partial = renderWithProviders(h(mod.agentReply.AgentReply, { text: "```js\nconst a = 1;\n```\n\n尾段", streaming: true }));
  assert.ok(partial.includes("data-testid=\"agent-reply\""));

  const spend = renderWithProviders(h(mod.aiSpendLine.AiSpendLine, {
    promptTokens: 1200, completionTokens: 800, calls: 2,
    price: { inputPerMillion: 2, outputPerMillion: 8 }, prefix: "本次",
  }));
  assert.ok(spend.includes("本次"));

  const usage = renderWithProviders(h(mod.usageIndicator.UsageIndicator, {
    promptTokens: 1200, completionTokens: 800,
    price: { inputPerMillion: 2, outputPerMillion: 8 },
  }));
  assert.ok(usage.includes("tok"));

  const contextStatus = renderWithProviders(h(mod.usageIndicator.ContextStatus, {
    tokens: 2000, budget: 4000, onClick: () => {},
  }));
  assert.ok(contextStatus.includes("50%"));

  const progress = renderWithProviders(h(mod.agentProgress.AgentProgress, {
    run: {
      id: "r1", novelId: "n1", chapterId: null, request: "x", status: "running",
      summary: "正在写", error: "", steps: [{ id: "s1", label: "整理大纲", status: "running", tool: "propose" }],
      changes: [], references: [], usage: null, model: "m", provider: "p", preview: "",
      createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
    },
    renderTargets: () => null,
  }));
  assert.ok(progress.includes("任务进展"));

  const thinking = renderWithProviders(h(mod.thinkingPreview.ThinkingPreview, {
    text: "先想一下", active: true,
  }));
  assert.ok(thinking.includes("思考中"));

  const meter = renderWithProviders(h(mod.contextMeter.ContextMeter, {
    data: { sections: [], totalTokens: 3000, budget: 6000 }, onOpen: () => {},
  }));
  assert.ok(meter.includes("上下文"));

  const action = renderWithProviders(h(mod.actionReview.ActionReview, {
    pending: {
      action: { id: "a1", type: "insert", label: "插入正文", payload: "", applied: false },
      text: "<p>待确认正文</p>",
    },
    onClose: () => {}, onApply: () => {}, canApply: true,
  }));
  assert.equal(typeof action, "string", "ActionReview SSR");

  const welcome = renderWithProviders(h(mod.welcomePanel.WelcomePanel, {
    agent,
    model: {
      providerId: "p1", providerName: "主服务", providerKind: "openai",
      model: "m1", modelLabel: "M1", contextWindow: 128000, maxOutputTokens: 4096, ready: true,
    },
    onPickSkill: () => {},
  }));
  assert.ok(welcome.includes("检查节奏"));

  const picker = renderWithProviders(h(mod.agentPicker.AgentPicker, {
    value: agent.id, onChange: () => {}, agents: mod.types.AGENTS,
  }));
  assert.ok(picker.includes("选择智能体"));

  console.log("[cr5e1] Z3 SSR smoke passed");
}

console.log("[cr5e1] all contract checks passed");
