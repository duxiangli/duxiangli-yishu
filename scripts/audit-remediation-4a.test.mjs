/**
 * 第三方审计整改阶段 4a 验收测试：跨路径重写 10 个拆出型 UI 子模块。
 *
 * 覆盖：
 *  1. 红线与结构防退化（TypeScript AST 解析）：10 文件 0 同行 `; import` / `;import`、
 *     0 重复模块路径 import（含副作用导入）、0 人工命名别名、0 静态/动态/require 形式的 node:*、
 *     0 机械 Tailwind 任意像素、strict UTF-8、0 旧词/旧色；含检测器正反样本自检；
 *  2. Fail-Closed 跨路径 32-Token 门禁：对比基线 082a52c7 对应上游母文件，win32 < 10%、longest < 45；
 *  3. 契约与 SSR 冒烟：kit.tsx 导出完整性与组件 SSR、kit-overlays 保留 portal 锚点、
 *     request-context 纯函数、AiPanelHeader / AiPanelMessages SSR。
 *
 * 纯 node:assert + esbuild 打包，零外网、零真实 DOM。
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";
import ts from "typescript";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const abs = (rel) => path.join(root, rel);
const BASELINE = "082a52c77f3d04d55155511672794895077ad4d3";

const PAIRS = [
  ["src/yanfield/components/ui/kit-controls.tsx", "src/yanfield/components/ui/kit.tsx"],
  ["src/yanfield/components/ui/kit-display.tsx", "src/yanfield/components/ui/kit.tsx"],
  ["src/yanfield/components/ui/kit-overlays.tsx", "src/yanfield/components/ui/kit.tsx"],
  ["src/yanfield/components/ai/request-context.ts", "src/yanfield/components/ai/AiPanel.tsx"],
  ["src/yanfield/components/ai/AiPanelHeader.tsx", "src/yanfield/components/ai/AiPanel.tsx"],
  ["src/yanfield/components/ai/AiPanelOverlays.tsx", "src/yanfield/components/ai/AiPanel.tsx"],
  ["src/yanfield/components/ai/AiPanelMessages.tsx", "src/yanfield/components/ai/AiPanel.tsx"],
  ["src/yanfield/components/editor/use-agent-review.ts", "src/yanfield/components/editor/EditorWorkbench.tsx"],
  ["src/yanfield/components/editor/use-editor-shortcuts.ts", "src/yanfield/components/editor/EditorWorkbench.tsx"],
  ["src/yanfield/components/editor/EditorWorkbenchOverlays.tsx", "src/yanfield/components/editor/EditorWorkbench.tsx"],
];

const GATES = PAIRS.map(([rel]) => rel);
const LEGACY_WORDS = ["宣纸", "夜航", "砚田", "潮信", "周晚", "陈伯", "小满", "顾衡", "DeepSeek Harness", "DSH", "ZzimaR", "PolyForm"];
const LEGACY_COLORS = ["#f5f1e8", "#14161a", "#366b9a", "#2f5d62", "#a97f2b"];
const MECHANICAL_PX = /(?<![\w-])(?:px|py|pt|pb|pl|pr|p|mx|my|mt|mb|ml|mr|gap-x|gap-y|gap|space-x|space-y|size|w|h|inset)-\[(?:0|2|4|6|8|10|12|14|16|20|24|28|32|48|96|160|192)px\]|(?<![\w-])rounded-\[(?:4|8|12|16)px\]/g;

function readUtf8Strict(rel) {
  const raw = fs.readFileSync(abs(rel));
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(raw);
  } catch {
    assert.fail(`${rel} 不是合法 UTF-8（疑似 GBK 乱码）`);
  }
  assert.equal(text.includes("\uFFFD"), false, `${rel} 含 Unicode 替换字符，疑似编码损坏`);
  return text;
}

function readBaseline(rel) {
  try {
    return execFileSync("git", ["show", `${BASELINE}:${rel}`], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (error) {
    const detail = String(error?.stderr || error?.message || error).trim().slice(0, 240);
    assert.fail(`Fail-Closed：无法读取洁净室基线 ${BASELINE}:${rel} —— ${detail}`);
  }
}

function analyzeModuleGraph(src, fileName = "fixture.tsx") {
  const sourceFile = ts.createSourceFile(
    fileName,
    src,
    ts.ScriptTarget.Latest,
    true,
    fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const importSources = [];
  const namedAliases = [];
  const nodeRefs = [];
  const visit = (node) => {
    if (ts.isImportDeclaration(node)) {
      if (ts.isStringLiteral(node.moduleSpecifier)) {
        const spec = node.moduleSpecifier.text;
        importSources.push(spec);
        if (spec.startsWith("node:")) nodeRefs.push("static:" + spec);
      }
      const bindings = node.importClause?.namedBindings;
      if (bindings && ts.isNamedImports(bindings)) {
        for (const element of bindings.elements) {
          if (element.propertyName) namedAliases.push(element.propertyName.text + " as " + element.name.text);
        }
      }
    } else if (ts.isExportDeclaration(node)) {
      const spec = node.moduleSpecifier;
      if (spec && ts.isStringLiteral(spec) && spec.text.startsWith("node:")) nodeRefs.push("export:" + spec.text);
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const dynamic = callee.kind === ts.SyntaxKind.ImportKeyword;
      const requireCall = ts.isIdentifier(callee) && callee.text === "require";
      const arg = node.arguments[0];
      if ((dynamic || requireCall) && arg && ts.isStringLiteralLike(arg) && arg.text.startsWith("node:")) {
        nodeRefs.push((dynamic ? "dynamic:" : "require:") + arg.text);
      }
    } else if (
      ts.isImportTypeNode(node)
      && ts.isLiteralTypeNode(node.argument)
      && ts.isStringLiteral(node.argument.literal)
      && node.argument.literal.text.startsWith("node:")
    ) {
      nodeRefs.push("type-dynamic:" + node.argument.literal.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  const duplicateSources = importSources.filter((value, index) => importSources.indexOf(value) !== index);
  return { importSources, duplicateSources, namedAliases, nodeRefs };
}

function containsLegacyWord(text) {
  return LEGACY_WORDS.some((word) => text.includes(word));
}

function runDetectorSelfTests() {
  const sideEffects = analyzeModuleGraph('import "./side";\nimport "./side";\nimport { a } from "./a";');
  assert.equal(sideEffects.importSources.length, 3, "副作用 import 必须计入静态 import");
  assert.deepEqual(sideEffects.duplicateSources, ["./side"], "重复副作用 import 必须检出");

  const aliased = analyzeModuleGraph('import Def, { a as b, c } from "./x";\nimport type { T as U } from "./y";\nimport * as ns from "./ns";');
  assert.deepEqual(aliased.namedAliases, ["a as b", "T as U"], "默认+命名混合与类型别名均须检出；命名空间导入允许");
  assert.equal(aliased.duplicateSources.length, 0);

  const nodeMix = analyzeModuleGraph('import fs from "node:fs";\nimport "node:path";\nconst a = import("node:os");\nconst b = require("node:net");\nexport { x } from "node:crypto";\nlet c: import("node:fs");');
  assert.equal(nodeMix.importSources.filter((value) => value.startsWith("node:")).length, 2);
  assert.deepEqual(nodeMix.nodeRefs.sort(), [
    "dynamic:node:os",
    "export:node:crypto",
    "require:node:net",
    "static:node:fs",
    "static:node:path",
    "type-dynamic:node:fs",
  ]);

  const clean = analyzeModuleGraph('import { useState } from "react";\nimport { cn } from "@/lib/ui/cn";\nimport * as ns from "./ns";');
  assert.equal(clean.duplicateSources.length, 0);
  assert.equal(clean.namedAliases.length, 0);
  assert.equal(clean.nodeRefs.length, 0);

  const legacySample = LEGACY_WORDS[LEGACY_WORDS.length - 1];
  assert.equal(containsLegacyWord("前缀 " + legacySample + " 后缀"), true);
  assert.equal(containsLegacyWord("干净的中文夹具文本"), false);
}

const TOKEN_RE = /[A-Za-z_$][A-Za-z0-9_$]*|[0-9]+|[^\s]/g;
const stripComments = (src) =>
  src.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1 ");
const tokens = (src) => stripComments(src).match(TOKEN_RE) ?? [];

function windowCoverage(current, base, width = 32) {
  const windows = new Set();
  for (let i = 0; i + width <= base.length; i += 1) windows.add(base.slice(i, i + width).join("\u0001"));
  const total = Math.max(0, current.length - width + 1);
  if (total === 0) return 0;
  let hit = 0;
  for (let i = 0; i < total; i += 1) {
    if (windows.has(current.slice(i, i + width).join("\u0001"))) hit += 1;
  }
  return hit / total;
}

function longestRun(current, base) {
  let low = 0;
  let high = Math.min(current.length, base.length);
  const has = (size) => {
    if (size === 0) return true;
    const windows = new Set();
    for (let i = 0; i + size <= base.length; i += 1) windows.add(base.slice(i, i + size).join("\u0001"));
    for (let i = 0; i + size <= current.length; i += 1) {
      if (windows.has(current.slice(i, i + size).join("\u0001"))) return true;
    }
    return false;
  };
  while (low < high) {
    const mid = Math.floor((low + high + 1) / 2);
    if (has(mid)) low = mid;
    else high = mid - 1;
  }
  return low;
}

/* ================================================================
 * 打包
 * ================================================================ */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-remediation-4a-"));
const outFile = path.join(tmpDir, "bundle.mjs");

const entrySource = [
  `export * as kit from "./src/yanfield/components/ui/kit.tsx";`,
  `export * as requestContext from "./src/yanfield/components/ai/request-context.ts";`,
  `export * as aiHeader from "./src/yanfield/components/ai/AiPanelHeader.tsx";`,
  `export * as aiMessages from "./src/yanfield/components/ai/AiPanelMessages.tsx";`,
  `export * as types from "./src/yanfield/lib/types.ts";`,
  `export * as React from "react";`,
  `export { renderToStaticMarkup } from "react-dom/server";`,
].join("\n");

await esbuild.build({
  stdin: { contents: entrySource, resolveDir: root, loader: "tsx", sourcefile: "remediation-4a-entry.tsx" },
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
const { kit, requestContext, aiHeader, aiMessages, types, React, renderToStaticMarkup } = mod;
const h = React.createElement;
const render = (element) => renderToStaticMarkup(element);
const renderWithProviders = (element) => render(h(kit.ToastProvider, null, element));

try {
  /* ---------------- 1. 红线与结构防退化 ---------------- */
  runDetectorSelfTests();
  let staticImportTotal = 0;
  for (const rel of GATES) {
    const src = readUtf8Strict(rel);
    const graph = analyzeModuleGraph(src, rel);
    staticImportTotal += graph.importSources.length;
    assert.equal(src.split(/\r?\n/).filter((line) => /;\s*import\b/.test(line)).length, 0, `${rel} 不得出现同一行 \`; import\``);
    assert.equal(/;import\s/.test(src), false, `${rel} 不得出现压缩后的 ;import`);
    assert.deepEqual(graph.duplicateSources, [], `${rel} 存在重复模块路径 import：${graph.duplicateSources.join(", ")}`);
    assert.deepEqual(graph.namedAliases, [], `${rel} 不得使用人工 import 别名：${graph.namedAliases.join(", ")}`);
    assert.deepEqual(graph.nodeRefs, [], `${rel} 不得以任何形式引用 node:*：${graph.nodeRefs.join(", ")}`);
    assert.doesNotMatch(src, /(?:from\s+|import\s*\(\s*|require\s*\(\s*)["']node:/, `${rel} 是浏览器可达模块，不得引入 node:*`);
    assert.deepEqual(src.match(MECHANICAL_PX) ?? [], [], `${rel} 存在机械任意像素 Tailwind 类`);
    for (const word of LEGACY_WORDS) assert.equal(src.includes(word), false, `${rel} 不得残留旧词：${word}`);
    for (const color of LEGACY_COLORS) assert.equal(src.toLowerCase().includes(color), false, `${rel} 不得残留旧色值：${color}`);
  }
  console.log(`[remediation-4a] red-line & structural guards passed (10 files / ${staticImportTotal} static imports: 0 inline, 0 dup import, 0 artifact alias, 0 mech px, 0 node:*, UTF-8, no legacy)`);

  /* ---------------- 2. Fail-Closed 跨路径 32-Token 门禁 ---------------- */
  for (const [rel, parentRel] of PAIRS) {
    const currentSource = readUtf8Strict(rel);
    const parentSource = readBaseline(parentRel);
    assert.ok(parentSource.length > 0, `基线母文件 ${parentRel} 不得为空`);
    const currentTokens = tokens(currentSource);
    const parentTokens = tokens(parentSource);
    const win32 = windowCoverage(currentTokens, parentTokens);
    const longest = longestRun(currentTokens, parentTokens);
    assert.ok(win32 < 0.1, `${rel} 对母文件 ${parentRel} 的 32-token 覆盖率 ${(win32 * 100).toFixed(2)}% 必须 < 10%`);
    assert.ok(longest < 45, `${rel} 对母文件 ${parentRel} 的最长相同连串 ${longest} 必须 < 45`);
    console.log(`[remediation-4a] gate ${rel} -> ${parentRel}: win32=${(win32 * 100).toFixed(2)}%<10% longest=${longest}<45`);
  }

  /* ---------------- 3. 契约与 SSR 冒烟 ---------------- */
  const kitExports = [
    "Button", "IconButton", "Input", "Textarea", "Select", "Switch", "Slider",
    "Card", "Badge", "Kbd", "Spinner", "Skeleton", "Progress", "EmptyState",
    "Tabs", "Segmented", "Tooltip", "useMounted", "useOverlayEscape",
    "Dialog", "ConfirmDialog", "Sheet", "Dropdown", "useToast", "ToastProvider", "Markdown",
  ];
  for (const name of kitExports) assert.equal(typeof kit[name], "function", `kit 必须导出 ${name}`);

  const buttonHtml = render(h(kit.Button, { variant: "primary", loading: false }, "保存"));
  assert.match(buttonHtml, /^<button[^>]*type="button"/);
  assert.match(buttonHtml, /保存/);
  const loadingHtml = render(h(kit.Button, { loading: true }, "写入中"));
  assert.match(loadingHtml, /disabled=""/);
  assert.match(loadingHtml, /animate-spin/);
  const submitHtml = render(h(kit.Button, { type: "submit" }, "提交"));
  assert.match(submitHtml, /type="submit"/, "显式 type=submit 必须透传");
  assert.doesNotMatch(submitHtml, /type="button"/, "显式 submit 不得被覆盖为 button");
  const resetHtml = render(h(kit.Button, { type: "reset" }, "重置"));
  assert.match(resetHtml, /type="reset"/, "显式 type=reset 必须透传");
  const loadingSubmitHtml = render(h(kit.Button, { type: "submit", loading: true }, "提交中"));
  assert.match(loadingSubmitHtml, /type="submit"/);
  assert.match(loadingSubmitHtml, /disabled=""/);
  const iconDefaultHtml = render(h(kit.IconButton, { label: "设置" }, "X"));
  assert.match(iconDefaultHtml, /type="button"/, "IconButton 默认 type 为 button");
  const iconSubmitHtml = render(h(kit.IconButton, { type: "submit", label: "提交" }, "★"));
  assert.match(iconSubmitHtml, /type="submit"/, "IconButton 显式 type 必须透传");
  assert.match(render(h(kit.Input, { label: "书名", hint: "必填" })), /<label[^>]*>书名<\/label>/);
  const selectHtml = render(h(kit.Select, {
    label: "模型",
    options: [{ value: "a", label: "甲" }, { value: "b", label: "乙", disabled: true }],
    value: "a",
    onChange: () => undefined,
  }));
  assert.match(selectHtml, /aria-haspopup="listbox"/);
  assert.match(selectHtml, /aria-expanded="false"/);
  assert.match(selectHtml, /甲/);
  const switchHtml = render(h(kit.Switch, { checked: true, onChange: () => undefined, label: "启用", hint: "说明", "aria-label": "开关" }));
  assert.match(switchHtml, /role="switch"/);
  assert.match(switchHtml, /aria-checked="true"/);
  assert.match(render(h(kit.Card, { hover: true }, "卡片")), /rounded-lg/);
  assert.match(render(h(kit.Badge, { tone: "success" }, "已同步")), /text-success/);
  assert.match(render(h(kit.EmptyState, { title: "还没有章节", description: "新建一章开始写", action: h("button", null, "新建") })), /新建/);
  assert.match(render(h(kit.Progress, { value: 40, max: 100 })), /width:40%/);
  assert.match(render(h(kit.Tabs, { tabs: [{ value: "a", label: "甲", count: 2 }, { value: "b", label: "乙" }], value: "a", onChange: () => undefined })), /role="tablist"/);
  assert.match(render(h(kit.Segmented, { options: [{ value: "x", label: "简" }, { value: "y", label: "繁" }], value: "y", onChange: () => undefined })), /繁/);
  const mdHtml = render(h(kit.Markdown, { text: "# 听雨\n\n**加粗** 与 [链接](https://example.com/doc)\n\n- 一\n- 二\n\n| 列A | 列B |\n| --- | --- |\n| 甲 | 乙 |", className: "custom-md" }));
  assert.match(mdHtml, /class="markdown-body custom-md"/);
  assert.match(mdHtml, /<h2[^>]*>听雨<\/h2>/);
  assert.match(mdHtml, /<strong>加粗<\/strong>/);
  assert.match(mdHtml, /<table/);
  assert.doesNotMatch(render(h(kit.Markdown, { text: "<script>alert(1)</script>" })), /<script>/);
  for (const [label, element] of [
    ["Dialog", h(kit.Dialog, { open: false, onClose: () => undefined, title: "提示" }, "内容")],
    ["ConfirmDialog", h(kit.ConfirmDialog, { open: false, title: "确认", onConfirm: () => undefined, onClose: () => undefined })],
    ["Sheet", h(kit.Sheet, { open: false, onClose: () => undefined, title: "目录" }, "内容")],
  ]) {
    assert.equal(typeof renderWithProviders(element), "string", `${label} SSR 不得抛错`);
  }
  console.log("[remediation-4a] kit exports & SSR smoke passed");

  const overlaysSrc = readUtf8Strict("src/yanfield/components/ui/kit-overlays.tsx");
  assert.ok(overlaysSrc.includes("yanfieldPortal"), "kit-overlays 必须保留 yanfieldPortal");
  assert.ok(overlaysSrc.includes("data-yf-overlay"), "kit-overlays 必须保留 data-yf-overlay");
  assert.ok(overlaysSrc.includes("registerOverlay"), "kit-overlays 必须保留安卓返回键登记");

  /* request-context 纯函数（严格校验） */
  const baseConfig = types.DEFAULT_CONTEXT_CONFIG;
  assert.equal(requestContext.isContextConfig(baseConfig), true, "历史默认配置必须合法");
  assert.equal(requestContext.isContextConfig({ ...baseConfig, includeWorld: "yes" }), false);
  for (const badConfig of [null, undefined, "ctx", 7, [], { toString: null }]) {
    assert.equal(requestContext.isContextConfig(badConfig), false);
  }
  assert.equal(requestContext.isContextConfig({ ...baseConfig, chapterSummaryMode: "invalid" }), false);
  assert.equal(requestContext.isContextConfig({ ...baseConfig, characterDetail: "invalid" }), false);
  for (const field of ["includeChapterSummaries", "archiveDepth", "contextBudget", "maxTokens"]) {
    for (const badNumber of [NaN, Infinity, -Infinity, "3", null, -1, 1.5]) {
      assert.equal(requestContext.isContextConfig({ ...baseConfig, [field]: badNumber }), false, field + " 非法数值必须拒绝");
    }
  }
  assert.equal(requestContext.isContextConfig({ ...baseConfig, contextBudget: 2000001 }), false, "超过上下文预算上限必须拒绝");
  assert.equal(requestContext.isContextConfig({ ...baseConfig, contextBudget: 2000000 }), true, "上下文预算上限合法");
  assert.equal(requestContext.isContextConfig({ ...baseConfig, maxTokens: 64001 }), false, "超过输出上限必须拒绝");
  assert.equal(requestContext.isContextConfig({ ...baseConfig, maxTokens: 64000 }), true, "输出上限合法");
  assert.equal(requestContext.isRecord([]), false);
  assert.equal(requestContext.isRecord(null), false);
  assert.equal(requestContext.isRecord({ ok: true }), true);
  const memes = requestContext.readMemeInjection({ ids: ["m1", "", 3], intensity: "light", adaptation: "nope", characterId: null });
  assert.deepEqual(memes?.ids, ["m1"]);
  assert.equal(memes?.intensity, "light");
  assert.equal(memes?.adaptation, undefined);
  assert.equal(memes?.characterId, null);
  assert.equal(requestContext.readMemeInjection({ ids: [1, 2], intensity: { toString: null } }), undefined);
  assert.equal(requestContext.readMemeInjection(null), undefined);

  const makeMessage = (requestContext) => ({
    id: "m1", role: "assistant", status: "complete", content: "", model: "", provider: "",
    usage: null, error: "", createdAt: "2026-01-01T00:00:00.000Z",
    actions: [{ type: "agent-run", label: "助手", payload: { requestContext } }],
  });
  const validMentions = [
    { id: "x1", label: "陆知白", type: "character" },
    { id: "bad1", label: "x", type: "unknown" },
    { id: "bad2", label: "x", type: ["character"] },
    { id: "bad3", label: "x", type: { toString: null } },
    { id: "bad4", label: "x", type: null },
    null, "str", 5,
    { id: 3, label: "x", type: "character" },
    { id: "x2", label: "更漏亭", type: "location" },
  ];
  const message = makeMessage({
    agentId: "supervisor",
    chapterId: "c1",
    context: baseConfig,
    mentions: validMentions,
    selection: "更漏亭的铜壶停了",
    snapshot: { kind: "character", id: "ch1", fields: { age: 24 } },
  });
  const parsed = requestContext.readAgentRequestContext(message);
  assert.ok(parsed && parsed.agentId === "supervisor");
  assert.equal(parsed.chapterId, "c1");
  assert.deepEqual(parsed.mentions, [
    { id: "x1", label: "陆知白", type: "character" },
    { id: "x2", label: "更漏亭", type: "location" },
  ]);
  assert.equal(parsed.selection, "更漏亭的铜壶停了");
  assert.deepEqual(parsed.snapshot, { kind: "character", id: "ch1", fields: { age: 24 } });
  assert.equal(requestContext.readAgentRequestContext({ ...message, actions: [] }), undefined);
  assert.equal(requestContext.readAgentRequestContext(makeMessage({ ...message.actions[0].payload.requestContext, agentId: "boss" })), undefined);
  assert.equal(requestContext.readAgentRequestContext(makeMessage({ ...message.actions[0].payload.requestContext, agentId: ["supervisor"] })), undefined);
  assert.equal(requestContext.readAgentRequestContext(makeMessage({ ...message.actions[0].payload.requestContext, context: { ...baseConfig, maxTokens: Infinity } })), undefined);
  for (const badSnapshot of [{ kind: ["character"], id: null, fields: {} }, { kind: { toString: null }, id: null, fields: {} }, { kind: "unknown", id: null, fields: {} }, { kind: null, id: null, fields: {} }, "snap"]) {
    const withSnapshot = requestContext.readAgentRequestContext(makeMessage({
      ...message.actions[0].payload.requestContext,
      snapshot: badSnapshot,
    }));
    assert.ok(withSnapshot, "异常快照必须被忽略而非使整条上下文失效");
    assert.equal(withSnapshot.snapshot, undefined);
  }
  for (const badHost of [null, undefined, [], { toString: null }, "text"]) {
    assert.equal(requestContext.readAgentRequestContext(makeMessage(badHost)), undefined);
  }
  console.log("[remediation-4a] request-context strict validation passed");

  const headerHtml = renderWithProviders(h(aiHeader.AiPanelHeader, {
    chapterTitle: "第一章 听雨",
    noProvider: true,
    onCompare: () => undefined,
    onHistory: () => undefined,
    onClose: () => undefined,
    tabs: [{ key: "t1", agentId: "supervisor", title: "", messages: [], sessionId: null, createdAt: "2026-01-01T00:00:00.000Z" }],
    activeKey: "t1",
    settings: null,
    onSelectTab: () => undefined,
    onCloseTab: () => undefined,
    onNewTab: () => undefined,
  }));
  assert.match(headerHtml, /写作助手/);
  assert.match(headerHtml, /第一章 听雨/);
  assert.match(headerHtml, /role="button"/);
  assert.match(headerHtml, /aria-pressed="true"/);

  const messagesHtml = renderWithProviders(h(aiMessages.AiPanelMessages, {
    novelId: "n1",
    activeKey: "t1",
    activeTab: { key: "t1", agentId: "supervisor", title: "", messages: [], sessionId: null, createdAt: "2026-01-01T00:00:00.000Z" },
    activeAgent: types.AGENTS[0],
    target: null,
    settings: null,
    streaming: false,
    streamingTabKey: null,
    scrollRef: { current: null },
    followingRef: { current: true },
    lastScrollTop: { current: 0 },
    hasNewProgress: false,
    setHasNewProgress: () => undefined,
    followLatest: () => undefined,
    onPickSkill: () => undefined,
    onLoadOlder: async () => false,
    onCopy: () => undefined,
    onRetry: () => undefined,
    onDelete: () => undefined,
    onApplyAction: () => undefined,
    onContinue: () => undefined,
    onPatchMessage: () => undefined,
  }));
  assert.match(messagesHtml, /role="region"/);
  assert.match(messagesHtml, /aria-label="对话消息"/);
  console.log("[remediation-4a] AiPanelHeader & AiPanelMessages SSR passed");
  console.log("[remediation-4a] ALL CHECKS PASSED");
} catch (error) {
  console.error("[remediation-4a] FAILED:", error);
  process.exitCode = 1;
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
