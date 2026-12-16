/**
 * 洁净室 Phase CR-5d-2 契约测试（test-first）：锁定编辑器 5 个重型面板模块的公开行为与红线。
 *
 * Y1 导出完整性 / 浏览器边界：5 个模块公开导出存在、0 处 node:* 导入、0 处人工导入别名、
 *    0 处同行 `; import` 拼接。
 * Y2 Shadow DOM / E2E 静态防退化：ChapterTree 保留 getRootNode() + elementFromPoint(x, y) +
 *    data-drop + data-yf-import-entry="chapter-tree"；AgentReview 保留 composedPath() +
 *    agent-inline-review / agent-touch-confirm-bar / data-touch-mode / data-markup-toolbar，
 *    且不得退回 e.target.closest("[data-markup-toolbar]")。
 * Y3 纯辅助与 SSR 安全加载：stashPendingCodexCard 可调用；代表性面板 SSR 渲染不抛错；
 *    5 个文件无《潮信》/周晚/DSH 残留。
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
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-cr5d2-"));
const outFile = path.join(tmpDir, "bundle.mjs");

const TARGET_FILES = [
  "src/yanfield/components/editor/CodexPanel.tsx",
  "src/yanfield/components/editor/ArchiveInlinePanel.tsx",
  "src/yanfield/components/editor/OutlineInlinePanel.tsx",
  "src/yanfield/components/editor/ChapterTree.tsx",
  "src/yanfield/components/editor/AgentReview.tsx",
];

/* ------------------------------ 打包 ------------------------------ */
const entrySource = [
  `export * as codexPanel from "./src/yanfield/components/editor/CodexPanel.tsx";`,
  `export * as archiveInline from "./src/yanfield/components/editor/ArchiveInlinePanel.tsx";`,
  `export * as outlineInline from "./src/yanfield/components/editor/OutlineInlinePanel.tsx";`,
  `export * as chapterTree from "./src/yanfield/components/editor/ChapterTree.tsx";`,
  `export * as agentReview from "./src/yanfield/components/editor/AgentReview.tsx";`,
  `export * as kit from "./src/yanfield/components/ui/kit.tsx";`,
  `export * as React from "react";`,
  `export { renderToStaticMarkup } from "react-dom/server";`,
].join("\n");

await esbuild.build({
  stdin: { contents: entrySource, resolveDir: root, loader: "tsx", sourcefile: "cr5d2-entry.tsx" },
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
const { codexPanel, archiveInline, outlineInline, chapterTree, agentReview, kit, React, renderToStaticMarkup } = mod;

const h = React.createElement;
const renderWithProviders = (element) => renderToStaticMarkup(h(kit.ToastProvider, null, element));

/* ================================================================
 * Y1 导出完整性 / 浏览器边界
 * ================================================================ */
const EXPORT_EXPECTATIONS = [
  ["editor/CodexPanel", codexPanel, ["stashPendingCodexCard", "CodexPanel"]],
  ["editor/ArchiveInlinePanel", archiveInline, ["ArchiveInlinePanel"]],
  ["editor/OutlineInlinePanel", outlineInline, ["OutlineInlinePanel"]],
  ["editor/ChapterTree", chapterTree, ["ChapterTree"]],
  ["editor/AgentReview", agentReview, ["AgentReview"]],
];
for (const [label, module, names] of EXPORT_EXPECTATIONS) {
  for (const name of names) {
    assert.equal(typeof module[name], "function", `${label} 缺少导出或非可调用: ${name}`);
  }
}
console.log("[cr5d2] Y1.1 export completeness passed (5 modules)");

{
  const forbiddenImport = /(?:from\s+|import\s*\(\s*|require\s*\(\s*)["']node:/;
  const aliasImport = /import\s+(?:type\s+)?\{[^}]*\bas\s+[A-Za-z_$][\w$]*[^}]*\}\s*from/;
  const inlineImport = /;[ \t]+import\b/;
  for (const rel of TARGET_FILES) {
    const source = readText(rel);
    assert.equal(forbiddenImport.test(source), false, `${rel} 不得导入 node:* 模块`);
    assert.equal(aliasImport.test(source), false, `${rel} 不得使用人工导入别名`);
    assert.equal(inlineImport.test(source), false, `${rel} 不得出现同行 ; import 拼接`);
    assert.equal(/潮信|周晚|陈伯|小满|顾衡|DeepSeek Harness/.test(source), false, `${rel} 残留旧占位或 DSH 文案`);
  }
  console.log("[cr5d2] Y1.2 browser boundary, aliases & inline-import checks passed");
}

/* ================================================================
 * Y2 Shadow DOM / E2E 静态防退化
 * ================================================================ */
{
  const treeSrc = readText("src/yanfield/components/editor/ChapterTree.tsx");
  for (const token of [
    "origin?.getRootNode?.()",
    "elementFromPoint(x, y)",
    "data-drop",
    'data-yf-import-entry="chapter-tree"',
  ]) {
    assert.ok(treeSrc.includes(token), `ChapterTree 缺少红线片段: ${token}`);
  }
  assert.ok(/ShadowRoot|elementFromPoint/.test(treeSrc), "ChapterTree 必须保留 ShadowRoot 回落定位");

  const reviewSrc = readText("src/yanfield/components/editor/AgentReview.tsx");
  for (const token of [
    "composedPath()",
    'data-testid="agent-inline-review"',
    'data-testid="agent-touch-confirm-bar"',
    "data-touch-mode",
    "[data-markup-toolbar]",
  ]) {
    assert.ok(reviewSrc.includes(token), `AgentReview 缺少红线片段: ${token}`);
  }
  assert.equal(
    reviewSrc.includes('e.target.closest("[data-markup-toolbar]")'),
    false,
    "AgentReview 不得退回被 shadow 边界重定向的 e.target.closest",
  );
  console.log("[cr5d2] Y2 shadow-dom redline selectors passed");
}

/* ================================================================
 * Y3 纯辅助与 SSR 安全加载
 * ================================================================ */
{
  // 命令面板暂存协议：可调用且不抛错
  assert.equal(codexPanel.stashPendingCodexCard({ novelId: "n1", kind: "character", id: "c1" }), undefined);
  assert.equal(codexPanel.stashPendingCodexCard({ novelId: "n2", kind: "world", id: "w2" }), undefined);

  // 代表性面板 SSR 渲染不抛错
  const codexHtml = renderWithProviders(h(codexPanel.CodexPanel, { novelId: "novel-cr5d2" }));
  assert.equal(codexHtml.includes("设置"), false, "CodexPanel SSR 不应夹带设置页内容");
  assert.ok(codexHtml.includes("搜索设定") || codexHtml.includes("全部"), "CodexPanel SSR 应渲染设定搜索/分类");

  const archiveHtml = renderWithProviders(h(archiveInline.ArchiveInlinePanel, { novelId: "novel-cr5d2" }));
  assert.ok(archiveHtml.includes("档案") || archiveHtml.includes("章节"), "ArchiveInlinePanel SSR 应渲染档案面板");

  console.log("[cr5d2] Y3 pure helper & SSR smoke passed");
}

console.log("[cr5d2] all contract checks passed");
