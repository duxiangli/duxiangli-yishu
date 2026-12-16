/**
 * 洁净室 Phase CR-5e-2 契约测试（test-first）：锁定最后 5 个 AI 重型核心组件的公开行为与红线。
 *
 * Z4 导出完整性与浏览器边界：5 模块公开导出；0 node:*；0 人工别名；0 同行 ; import；
 *    0 translate(；0 旧占位词与 DeepSeek Harness 品牌残留。
 * Z5 Shadow DOM / 选择器 / ai-agent-v3 交接纪律防退化：
 *    ModelPicker 保留 isInsideComposedPath / composedPath 与 data-yf-menu-side；
 *    AgentRunCard 保留 data-testid="agent-run-card" 与 6 条交接纪律字面量 + 行文减法纪律。
 * Z6 模块加载与 SSR 安全检查：5 模块可干净打包导入；ChatComposer / ModelPicker / AgentRunCard SSR 烟测。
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
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-cr5e2-"));
const outFile = path.join(tmpDir, "bundle.mjs");

const TARGET_FILES = [
  "src/yanfield/components/ai/ChatComposer.tsx",
  "src/yanfield/components/ai/ModelPicker.tsx",
  "src/yanfield/components/ai/use-ai-chat.ts",
  "src/yanfield/components/ai/AgentRunCard.tsx",
  "src/yanfield/components/ai/AiPanel.tsx",
];

const BRAND_SCAN = /潮信|周晚|陈伯|小满|顾衡|DeepSeek Harness/;

/* ------------------------------ 打包 ------------------------------ */
const entrySource = [
  `export * as chatComposer from "./src/yanfield/components/ai/ChatComposer.tsx";`,
  `export * as modelPicker from "./src/yanfield/components/ai/ModelPicker.tsx";`,
  `export * as aiChat from "./src/yanfield/components/ai/use-ai-chat.ts";`,
  `export * as agentRunCard from "./src/yanfield/components/ai/AgentRunCard.tsx";`,
  `export * as aiPanel from "./src/yanfield/components/ai/AiPanel.tsx";`,
  `export * as kit from "./src/yanfield/components/ui/kit.tsx";`,
  `export * as types from "./src/yanfield/lib/types.ts";`,
  `export * as React from "react";`,
  `export { renderToStaticMarkup } from "react-dom/server";`,
].join("\n");

await esbuild.build({
  stdin: { contents: entrySource, resolveDir: root, loader: "tsx", sourcefile: "cr5e2-entry.tsx" },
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
 * Z4 导出完整性与浏览器边界
 * ================================================================ */
{
  for (const [label, fn] of [
    ["ChatComposer", mod.chatComposer.ChatComposer],
    ["ModelPicker", mod.modelPicker.ModelPicker],
    ["useAiChat", mod.aiChat.useAiChat],
    ["AgentRunCard", mod.agentRunCard.AgentRunCard],
    ["FieldChange", mod.agentRunCard.FieldChange],
    ["AiPanel", mod.aiPanel.AiPanel],
  ]) {
    assert.equal(typeof fn, "function", `缺少导出或非可调用: ${label}`);
  }
  assert.equal(mod.aiChat.MAX_SESSION_TABS, 3, "MAX_SESSION_TABS 必须为 3");
  assert.equal(typeof mod.modelPicker.default, "function", "ModelPicker default export");
  assert.equal(typeof mod.aiPanel.default, "function", "AiPanel default export");

  const forbiddenImport = /(?:from\s+|import\s*\(\s*|require\s*\(\s*)["']node:/;
  const aliasImport = /import\s+(?:type\s+)?\{[^}]*\bas\s+[A-Za-z_$][\w$]*[^}]*\}\s*from/;
  const inlineImport = /;[ \t]+import\b/;
  for (const rel of TARGET_FILES) {
    const source = readText(rel);
    assert.equal(forbiddenImport.test(source), false, `${rel} 不得导入 node:* 模块`);
    assert.equal(aliasImport.test(source), false, `${rel} 不得使用人工导入别名`);
    assert.equal(inlineImport.test(source), false, `${rel} 不得出现同行 ; import 拼接`);
    assert.equal(/\btranslate\s*\(/.test(source), false, `${rel} 翻译函数必须用 tr / t，禁用 translate(`);
    assert.equal(BRAND_SCAN.test(source), false, `${rel} 残留旧占位或品牌文案`);
    assert.ok(/useT\s*\(|from "@\/lib\/i18n"/.test(source) || !/\btr\s*\(/.test(source), `${rel} 翻译调用需来自 i18n`);
  }
  console.log("[cr5e2] Z4 exports & browser boundary passed");
}

/* ================================================================
 * Z5 Shadow DOM / 选择器 / 交接纪律防退化
 * ================================================================ */
{
  const pickerSource = readText("src/yanfield/components/ai/ModelPicker.tsx");
  assert.ok(
    pickerSource.includes("isInsideComposedPath") || pickerSource.includes("composedPath()"),
    "ModelPicker 外部点击必须用 composedPath 判断（Shadow DOM 安全）",
  );
  assert.equal(/event\.target\s*===|target\.contains\(/.test(pickerSource), false, "ModelPicker 不得退回 event.target 判断外部点击");
  assert.ok(pickerSource.includes("data-yf-menu-side"), "ModelPicker 必须保留 data-yf-menu-side 属性");
  assert.ok(pickerSource.includes("宿主托管路由"), "ModelPicker 的 harness 标签必须为中性「宿主托管路由」");

  const cardSource = readText("src/yanfield/components/ai/AgentRunCard.tsx");
  assert.ok(cardSource.includes('data-testid="agent-run-card"'), "AgentRunCard 保留 data-testid=agent-run-card");
  for (const literal of [
    "紧邻前章禁复述 / 禁补丁腔",
    "早在……之时就",
    "众人/满船亲眼瞧见",
    "其实先前早已",
    "王疤脸留下的那两个表亲",
    "严禁擅改为「跳板」",
    "行文减法与去 AI 强调",
  ]) {
    assert.ok(cardSource.includes(literal), `AgentRunCard 交接纪律缺少字面量: ${literal}`);
  }
  assert.ok(cardSource.includes("MemoryDiffReviewCard") === false, "AgentRunCard 不应反向依赖面板级 MemoryDiffReviewCard");
  assert.ok(cardSource.includes("commitAgent"), "AgentRunCard 保留修改应用/撤销入口");
  assert.ok(cardSource.includes("onContinue"), "AgentRunCard 保留继续补全/重试上下文回调");

  const panelSource = readText("src/yanfield/components/ai/AiPanel.tsx");
  assert.ok(panelSource.includes("useAgentRunResume"), "AiPanel 保留云端进度断线续传");
  assert.ok(panelSource.includes("cancelRemote"), "AiPanel 保留显式中止远端任务");
  assert.ok(panelSource.includes("resume.readSlot") || panelSource.includes("readSlot()"), "AiPanel 保留恢复槽读取");
  assert.ok(panelSource.includes("MemoryDiffReviewCard"), "AiPanel 保留 MemoryDiffReviewCard 联动");

  const chatSource = readText("src/yanfield/components/ai/use-ai-chat.ts");
  assert.ok(chatSource.includes("streamAiChat"), "use-ai-chat 保留 SSE 流式订阅");
  assert.ok(chatSource.includes("beginExchange") && chatSource.includes("endExchange"), "use-ai-chat 保留外部接流接口");
  console.log("[cr5e2] Z5 Shadow DOM / selectors / discipline guards passed");
}

/* ================================================================
 * Z6 模块加载与 SSR 安全检查
 * ================================================================ */
{
  const composer = renderWithProviders(h(mod.chatComposer.ChatComposer, {
    value: "",
    onChange: () => {},
    mode: "chat",
    onModeChange: () => {},
    mentions: [],
    onMentionsChange: () => {},
    onSend: () => {},
    onStop: () => {},
    streaming: false,
    novelId: "n1",
  }));
  assert.ok(composer.includes("<textarea"), "ChatComposer SSR 输出 textarea");
  assert.ok(composer.includes("发送"), "ChatComposer SSR 输出发送按钮");
  assert.ok(composer.includes("说说想写什么"), "ChatComposer SSR 输出默认占位文案");

  const picker = renderWithProviders(h(mod.modelPicker.ModelPicker, {
    settings: null,
    providers: [],
    target: null,
    onChanged: () => {},
  }));
  assert.ok(picker.includes("选择默认模型"), "ModelPicker SSR 输出触发器");

  const run = {
    id: "r1", novelId: "n1", chapterId: null, request: "x", status: "complete", summary: "",
    error: "", steps: [], changes: [], references: [], usage: null, model: "m", provider: "p",
    preview: "", thoughts: [], createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
  };
  const card = renderWithProviders(h(mod.agentRunCard.AgentRunCard, { runId: "r1", novelId: "n1", initial: run }));
  assert.ok(card.includes('data-testid="agent-run-card"'), "AgentRunCard SSR 携带 testid");

  const change = render(h(mod.agentRunCard.FieldChange, { before: "旧值", after: "新值" }));
  assert.ok(change.includes("原") && change.includes("改"), "FieldChange SSR 输出前后对照标签");

  assert.equal(typeof mod.aiPanel.AiPanel, "function");
  assert.equal(typeof mod.aiChat.useAiChat, "function");
  console.log("[cr5e2] Z6 module load & SSR smoke passed");
}

console.log("[cr5e2] all contract checks passed");
