/**
 * 洁净室 Phase CR-5d-1 契约测试（test-first）：锁定编辑器工作台 / 画布 / 工具栏 / 浮窗 20 个模块的公开行为。
 *
 * X1 导出完整性 / 浏览器边界 / CSS 类名：
 *    19 个 TS/TSX 模块公开导出名存在、0 处 node:* 导入、0 处人工导入别名、
 *    EditorStatusBar.module.css 关键类齐全。
 * X2 Shadow DOM 与自动化选择器防退化：
 *    FloatWindow 保留 getRootNode + ShadowRoot + data-yf-front-float / data-yf-overlay / data-yf-reference-sidebar；
 *    SelectionToolbar 保留 composedPath + data-yf-selection-toolbar / data-yf-epistemic-picker；
 *    LeftPanel 保留 data-yf-reference-sidebar；
 *    EditorCanvas 保留 TipTap 扩展挂载与事件回调；EditorWorkbench 保留三栏与覆盖层联动。
 * X3 SSR 冒烟 + 纯函数契约：
 *    基础展示组件 renderToStaticMarkup 不抛错；formatClock / estimateReadingMinutes / 状态色表行为正确。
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
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-cr5d1-"));
const outFile = path.join(tmpDir, "bundle.mjs");

const TARGET_FILES = [
  "src/yanfield/components/editor/AiPanelSlot.tsx",
  "src/yanfield/components/editor/SaveButton.tsx",
  "src/yanfield/components/editor/EditorRightRail.tsx",
  "src/yanfield/components/editor/EditorStatusBar.module.css",
  "src/yanfield/components/editor/EditorErrorBoundary.tsx",
  "src/yanfield/components/editor/StatusMenu.tsx",
  "src/yanfield/components/editor/SaveIndicator.tsx",
  "src/yanfield/components/editor/PromptDialog.tsx",
  "src/yanfield/components/editor/EditorStatusBar.tsx",
  "src/yanfield/components/editor/EditorStates.tsx",
  "src/yanfield/components/editor/ChapterHistory.tsx",
  "src/yanfield/components/editor/LeftPanel.tsx",
  "src/yanfield/components/editor/FormatToolbar.tsx",
  "src/yanfield/components/editor/EditorHeader.tsx",
  "src/yanfield/components/editor/FindReplaceBar.tsx",
  "src/yanfield/components/editor/CommandPalette.tsx",
  "src/yanfield/components/editor/FloatWindow.tsx",
  "src/yanfield/components/editor/SelectionToolbar.tsx",
  "src/yanfield/components/editor/EditorCanvas.tsx",
  "src/yanfield/components/editor/EditorWorkbench.tsx",
];

/* ------------------------------ 打包 ------------------------------ */
const entrySource = [
  `export * as aiPanelSlot from "./src/yanfield/components/editor/AiPanelSlot.tsx";`,
  `export * as saveButton from "./src/yanfield/components/editor/SaveButton.tsx";`,
  `export * as rightRail from "./src/yanfield/components/editor/EditorRightRail.tsx";`,
  `export * as errorBoundary from "./src/yanfield/components/editor/EditorErrorBoundary.tsx";`,
  `export * as statusMenu from "./src/yanfield/components/editor/StatusMenu.tsx";`,
  `export * as saveIndicator from "./src/yanfield/components/editor/SaveIndicator.tsx";`,
  `export * as promptDialog from "./src/yanfield/components/editor/PromptDialog.tsx";`,
  `export * as statusBar from "./src/yanfield/components/editor/EditorStatusBar.tsx";`,
  `export * as editorStates from "./src/yanfield/components/editor/EditorStates.tsx";`,
  `export * as chapterHistory from "./src/yanfield/components/editor/ChapterHistory.tsx";`,
  `export * as leftPanel from "./src/yanfield/components/editor/LeftPanel.tsx";`,
  `export * as formatToolbar from "./src/yanfield/components/editor/FormatToolbar.tsx";`,
  `export * as editorHeader from "./src/yanfield/components/editor/EditorHeader.tsx";`,
  `export * as findReplaceBar from "./src/yanfield/components/editor/FindReplaceBar.tsx";`,
  `export * as commandPalette from "./src/yanfield/components/editor/CommandPalette.tsx";`,
  `export * as floatWindow from "./src/yanfield/components/editor/FloatWindow.tsx";`,
  `export * as selectionToolbar from "./src/yanfield/components/editor/SelectionToolbar.tsx";`,
  `export * as editorCanvas from "./src/yanfield/components/editor/EditorCanvas.tsx";`,
  `export * as editorWorkbench from "./src/yanfield/components/editor/EditorWorkbench.tsx";`,
  `export * as kit from "./src/yanfield/components/ui/kit.tsx";`,
  `export * as React from "react";`,
  `export { renderToStaticMarkup } from "react-dom/server";`,
].join("\n");

await esbuild.build({
  stdin: { contents: entrySource, resolveDir: root, loader: "tsx", sourcefile: "cr5d1-entry.tsx" },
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
const {
  aiPanelSlot, saveButton, rightRail, errorBoundary, statusMenu, saveIndicator, promptDialog,
  statusBar, editorStates, chapterHistory, leftPanel, formatToolbar, editorHeader, findReplaceBar,
  commandPalette, floatWindow, selectionToolbar, editorCanvas, editorWorkbench, kit, React,
  renderToStaticMarkup,
} = mod;

const h = React.createElement;
const render = (element) => renderToStaticMarkup(element);
const renderWithProviders = (element) => render(h(kit.ToastProvider, null, element));

/* ================================================================
 * X1 导出完整性 / 浏览器边界 / CSS 类名
 * ================================================================ */
const EXPORT_EXPECTATIONS = [
  ["editor/AiPanelSlot", aiPanelSlot, ["AiPanelSlot"]],
  ["editor/SaveButton", saveButton, ["SaveButton"]],
  ["editor/EditorRightRail", rightRail, ["EditorRightRail"]],
  ["editor/EditorErrorBoundary", errorBoundary, ["EditorErrorBoundary"]],
  ["editor/StatusMenu", statusMenu, ["STATUS_DOT_CLASS", "STATUS_TEXT_CLASS", "StatusMenu"]],
  ["editor/SaveIndicator", saveIndicator, ["formatClock", "SaveIndicator"]],
  ["editor/PromptDialog", promptDialog, ["PromptDialog"]],
  ["editor/EditorStatusBar", statusBar, ["estimateReadingMinutes", "EditorStatusBar"]],
  ["editor/EditorStates", editorStates, ["EditorLoading", "EditorNotFound", "EditorError"]],
  ["editor/ChapterHistory", chapterHistory, ["ChapterHistory"]],
  ["editor/LeftPanel", leftPanel, ["LeftPanel"]],
  ["editor/FormatToolbar", formatToolbar, ["FormatToolbar"]],
  ["editor/EditorHeader", editorHeader, ["EditorHeader"]],
  ["editor/FindReplaceBar", findReplaceBar, ["FindReplaceBar"]],
  ["editor/CommandPalette", commandPalette, ["CommandPalette"]],
  ["editor/FloatWindow", floatWindow, ["resetFloatWindowSize", "FloatWindow"]],
  ["editor/SelectionToolbar", selectionToolbar, ["SelectionToolbar"]],
  ["editor/EditorCanvas", editorCanvas, ["EditorCanvas"]],
  ["editor/EditorWorkbench", editorWorkbench, ["EditorWorkbench"]],
];
// LeftPanel 经 React.memo 包装，导出为对象而非函数
const VALUE_EXPORTS = new Set(["STATUS_DOT_CLASS", "STATUS_TEXT_CLASS", "LeftPanel"]);
for (const [label, module, names] of EXPORT_EXPECTATIONS) {
  for (const name of names) {
    if (VALUE_EXPORTS.has(name)) {
      assert.notEqual(module[name], undefined, `${label} 缺少导出: ${name}`);
    } else {
      assert.equal(typeof module[name], "function", `${label} 缺少导出或非可调用: ${name}`);
    }
  }
}
console.log("[cr5d1] X1.1 export completeness passed (19 TS/TSX modules)");

{
  const forbiddenImport = /(?:from\s+|import\s*\(\s*|require\s*\(\s*)["']node:/;
  const aliasImport = /import\s+(?:type\s+)?\{[^}]*\bas\s+[A-Za-z_$][\w$]*[^}]*\}\s*from/;
  for (const rel of TARGET_FILES) {
    const source = readText(rel);
    assert.equal(forbiddenImport.test(source), false, `${rel} 不得导入 node:* 模块`);
    assert.equal(aliasImport.test(source), false, `${rel} 不得使用人工导入别名`);
    assert.equal(/潮信|周晚|陈伯|小满|顾衡/.test(source), false, `${rel} 残留旧占位名`);
  }
  const css = readText("src/yanfield/components/editor/EditorStatusBar.module.css");
  for (const cls of ["bar", "content", "paragraphs", "reading", "shortcut", "selection", "controls"]) {
    assert.ok(css.includes(`.${cls}`), `EditorStatusBar.module.css 缺少 .${cls} 类`);
  }
  console.log("[cr5d1] X1.2 browser boundary, aliases & CSS classes passed");
}

/* ================================================================
 * X2 Shadow DOM 与自动化选择器防退化
 * ================================================================ */
{
  const floatSrc = readText("src/yanfield/components/editor/FloatWindow.tsx");
  for (const token of ["getRootNode()", "ShadowRoot", "data-yf-front-float", "data-yf-overlay", "data-yf-reference-sidebar"]) {
    assert.ok(floatSrc.includes(token), `FloatWindow 缺少红线片段: ${token}`);
  }

  const selectionSrc = readText("src/yanfield/components/editor/SelectionToolbar.tsx");
  for (const token of ["composedPath", "data-yf-selection-toolbar", "data-yf-epistemic-picker"]) {
    assert.ok(selectionSrc.includes(token), `SelectionToolbar 缺少红线片段: ${token}`);
  }

  const leftSrc = readText("src/yanfield/components/editor/LeftPanel.tsx");
  assert.ok(leftSrc.includes("data-yf-reference-sidebar"), "LeftPanel 必须保留 data-yf-reference-sidebar");

  const canvasSrc = readText("src/yanfield/components/editor/EditorCanvas.tsx");
  for (const token of [
    "StarterKit", "Placeholder", "Highlight", "FindHighlight", "EntityHoverHighlight",
    "InactiveSelection", "CharacterCount", "emitSelection", "isHistoryTransaction",
    "onContentChange", "onSelectionChange", "onEditorReady",
  ]) {
    assert.ok(canvasSrc.includes(token), `EditorCanvas 缺少核心能力: ${token}`);
  }

  const workbenchSrc = readText("src/yanfield/components/editor/EditorWorkbench.tsx");
  for (const token of [
    "EditorHeader", "LeftPanel", "EditorRightRail", "EditorCanvas", "EditorWorkbenchOverlays",
    "EditorBridgeProvider", "useEditorShortcuts", "useChapterSave", "useAgentReview", "narrowDrawerReducer",
  ]) {
    assert.ok(workbenchSrc.includes(token), `EditorWorkbench 缺少核心编排: ${token}`);
  }

  const statusSrc = readText("src/yanfield/components/editor/EditorStatusBar.tsx");
  for (const token of ["styles.bar", "styles.content", "styles.paragraphs", "styles.reading", "styles.shortcut", "styles.controls"]) {
    assert.ok(statusSrc.includes(token), `EditorStatusBar 缺少样式绑定: ${token}`);
  }
  console.log("[cr5d1] X2 redline selectors & shadow-dom guards passed");
}

/* ================================================================
 * X3 SSR 冒烟 + 纯函数契约
 * ================================================================ */
{
  // 状态色表
  for (const key of ["draft", "revising", "done"]) {
    assert.ok(statusMenu.STATUS_DOT_CLASS[key], `STATUS_DOT_CLASS.${key} 缺失`);
    assert.ok(statusMenu.STATUS_TEXT_CLASS[key], `STATUS_TEXT_CLASS.${key} 缺失`);
  }

  // 阅读时长：400 字/分钟向上取整
  assert.equal(statusBar.estimateReadingMinutes(0), 0);
  assert.equal(statusBar.estimateReadingMinutes(-10), 0);
  assert.equal(statusBar.estimateReadingMinutes(Number.NaN), 0);
  assert.equal(statusBar.estimateReadingMinutes(1), 1);
  assert.equal(statusBar.estimateReadingMinutes(400), 1);
  assert.equal(statusBar.estimateReadingMinutes(401), 2);

  // 时间格式化：非法输入返回空串，合法输入 HH:mm
  assert.equal(saveIndicator.formatClock(null), "");
  assert.equal(saveIndicator.formatClock("not-a-date"), "");
  const local = new Date(2026, 11, 16, 9, 5, 0);
  assert.equal(saveIndicator.formatClock(local.toISOString()), "09:05");

  // 浮窗会话尺寸复位可调用
  assert.equal(floatWindow.resetFloatWindowSize(), undefined);

  // SSR 渲染基础组件不抛错
  assert.ok(renderWithProviders(h(saveButton.SaveButton, { onSave: () => {}, saving: false })).includes("保存"), "SaveButton SSR");
  assert.ok(renderWithProviders(h(saveIndicator.SaveIndicator, { state: "saved", lastSavedAt: null })).includes("已保存"), "SaveIndicator SSR");
  assert.ok(renderWithProviders(h(statusMenu.StatusMenu, { status: "draft", onChange: () => {} })).includes("草稿"), "StatusMenu SSR");
  assert.ok(renderWithProviders(h(statusBar.EditorStatusBar, {
    wordCount: 1234, paragraphCount: 3, selection: { text: "", from: 0, to: 0, empty: true },
    saveState: "idle", lastSavedAt: null, typewriter: false, focusParagraph: false,
    onToggleTypewriter: () => {}, onToggleFocusParagraph: () => {},
  })).includes("阅读"), "EditorStatusBar SSR");
  assert.ok(renderWithProviders(h(editorStates.EditorLoading)).includes("正在铺开稿纸"), "EditorLoading SSR");
  assert.ok(renderWithProviders(h(editorStates.EditorNotFound)).includes("没有找到"), "EditorNotFound SSR");
  assert.ok(renderWithProviders(h(editorStates.EditorError, { message: "网络异常", onRetry: () => {} })).includes("重新加载"), "EditorError SSR");
  assert.ok(renderWithProviders(h(errorBoundary.EditorErrorBoundary, null, h("span", null, "正文安全"))).includes("正文安全"), "EditorErrorBoundary SSR");
  assert.equal(typeof renderWithProviders(h(promptDialog.PromptDialog, {
    open: true, title: "新建卷", onClose: () => {}, onSubmit: async () => true,
  })), "string", "PromptDialog SSR");
  console.log("[cr5d1] X3 pure helpers & SSR smoke passed");
}

console.log("[cr5d1] all contract checks passed");
