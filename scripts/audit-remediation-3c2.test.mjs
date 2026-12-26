/**
 * 第三方审计整改阶段 3c-2 验收测试：最后 9 个高重合 UI 重型模块重写 + 合并删除 2 个残余子文件。
 *
 * 覆盖：
 *  1. 残余子文件删除：settings-dialog-nav.tsx / settings-dialog-parts.tsx 不存在，且无残余引用；
 *  2. 红线源码扫描：9 文件 0 同行 `; import` / `;import`、0 人工别名、0 node:*、strict UTF-8、
 *     0 旧占位 / 旧品牌词 / 旧十六进制色值；
 *  3. Fail-Closed 量化门禁（基线 082a52c7，autojunk=False 口径）：token<0.45、win32<10%、longest<45；
 *  4. 关键结构与纯函数/SSR 冒烟：errors 分类矩阵、utils 纯函数、form-kit 纯函数与组件 SSR、
 *     ChatMessageView SSR、SettingsDialog（closed/open）SSR 与关键契约标记；
 *  5. use-ai-chat 与 EditorWorkbench 的源码锚点。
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

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const abs = (rel) => path.join(root, rel);
const BASELINE = "082a52c77f3d04d55155511672794895077ad4d3";

const GATES = [
  "src/yanfield/components/ai/errors.ts",
  "src/yanfield/components/ai/utils.ts",
  "src/yanfield/components/ai/use-ai-chat.ts",
  "src/yanfield/components/ai/ChatMessageView.tsx",
  "src/yanfield/components/outline/form-kit.tsx",
  "src/yanfield/components/outline/BlueprintEditor.tsx",
  "src/yanfield/components/outline/NovelOutlinePanel.tsx",
  "src/yanfield/components/editor/EditorWorkbench.tsx",
  "src/yanfield/components/settings/SettingsDialog.tsx",
];

const DELETED_FILES = [
  "src/yanfield/components/settings/settings-dialog-nav.tsx",
  "src/yanfield/components/settings/settings-dialog-parts.tsx",
];

const LEGACY_WORDS = ["宣纸", "夜航", "砚田", "潮信", "周晚", "陈伯", "小满", "顾衡", "DeepSeek Harness", "DSH"];
const LEGACY_COLORS = ["#f5f1e8", "#14161a", "#366b9a", "#2f5d62", "#a97f2b"];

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

function countSameLineImports(src) {
  return src.split(/\r?\n/).filter((line) => /;\s*import\b/.test(line)).length;
}

function findManualAliases(src) {
  const found = [];
  for (const match of src.matchAll(/import\s+(?:type\s+)?\{([\s\S]*?)\}\s+from\b/g)) {
    for (const part of match[1].split(",")) {
      if (/\bas\b/.test(part.trim())) found.push(part.trim());
    }
  }
  return found;
}

const TOKEN_RE = /[A-Za-z_$][A-Za-z0-9_$]*|[0-9]+|[^\s]/g;
const stripComments = (src) =>
  src.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1 ");
const tokens = (src) => stripComments(src).match(TOKEN_RE) ?? [];

function sequenceRatio(left, right) {
  const dictionary = new Map();
  const encode = (list) =>
    list.map((token) => {
      let id = dictionary.get(token);
      if (id === undefined) {
        id = dictionary.size;
        dictionary.set(token, id);
      }
      return id;
    });
  const a = encode(left);
  const b = encode(right);
  const total = a.length + b.length;
  if (total === 0) return 1;
  let matched = 0;
  const stack = [[0, a.length, 0, b.length]];
  while (stack.length > 0) {
    const [alo, ahi, blo, bhi] = stack.pop();
    if (alo >= ahi || blo >= bhi) continue;
    const positions = new Map();
    for (let j = blo; j < bhi; j += 1) {
      const list = positions.get(b[j]);
      if (list) list.push(j);
      else positions.set(b[j], [j]);
    }
    let bestI = alo;
    let bestJ = blo;
    let bestSize = 0;
    const span = bhi - blo + 1;
    let previous = new Int32Array(span);
    let next = new Int32Array(span);
    let touched = [];
    for (let i = alo; i < ahi; i += 1) {
      const js = positions.get(a[i]);
      if (js) {
        const written = [];
        for (const j of js) {
          const pos = j - blo + 1;
          const length = previous[pos - 1] + 1;
          next[pos] = length;
          written.push(pos);
          if (length > bestSize) {
            bestSize = length;
            bestI = i - length + 1;
            bestJ = j - length + 1;
          }
        }
        for (const pos of touched) previous[pos] = 0;
        const swap = previous;
        previous = next;
        next = swap;
        touched = written;
      } else {
        for (const pos of touched) previous[pos] = 0;
        touched = [];
      }
    }
    if (bestSize > 0) {
      matched += bestSize;
      stack.push([alo, bestI, blo, bestJ]);
      stack.push([bestI + bestSize, ahi, bestJ + bestSize, bhi]);
    }
  }
  return (2 * matched) / total;
}

function windowCoverage(current, base, width = 32) {
  const windows = new Set();
  for (let i = 0; i + width <= base.length; i += 1) windows.add(base.slice(i, i + width).join("\u0001"));
  const total = Math.max(0, current.length - width + 1);
  if (total === 0) return { ratio: 0 };
  let hit = 0;
  for (let i = 0; i < total; i += 1) {
    if (windows.has(current.slice(i, i + width).join("\u0001"))) hit += 1;
  }
  return { ratio: hit / total };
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

function walkSources(dir, collected) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", ".git", "dist"].includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkSources(full, collected);
    else if (/\.(ts|tsx|mjs|cjs|js)$/.test(entry.name)) collected.push(full);
  }
}

/* ================================================================
 * 打包
 * ================================================================ */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-remediation-3c2-"));
const outFile = path.join(tmpDir, "bundle.mjs");

const entrySource = [
  `export * as errors from "./src/yanfield/components/ai/errors.ts";`,
  `export * as utils from "./src/yanfield/components/ai/utils.ts";`,
  `export * as chatView from "./src/yanfield/components/ai/ChatMessageView.tsx";`,
  `export * as formKit from "./src/yanfield/components/outline/form-kit.tsx";`,
  `export * as settingsDialog from "./src/yanfield/components/settings/SettingsDialog.tsx";`,
  `export * as types from "./src/yanfield/lib/types.ts";`,
  `export * as kit from "./src/yanfield/components/ui/kit.tsx";`,
  `export * as React from "react";`,
  `export { renderToStaticMarkup } from "react-dom/server";`,
].join("\n");

await esbuild.build({
  stdin: { contents: entrySource, resolveDir: root, loader: "tsx", sourcefile: "remediation-3c2-entry.tsx" },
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
const { errors, utils, chatView, formKit, settingsDialog, types, kit, React, renderToStaticMarkup } = mod;
const h = React.createElement;
const render = (element) => renderToStaticMarkup(element);
const renderWithProviders = (element) => render(h(kit.ToastProvider, null, element));

try {
  /* ---------------- 1. 残余子文件已删除且无引用 ---------------- */
  for (const rel of DELETED_FILES) {
    assert.equal(fs.existsSync(abs(rel)), false, `${rel} 应已合并删除`);
  }
  const deletedNames = DELETED_FILES.map((rel) => path.basename(rel, ".tsx"));
  const residualRefs = [];
  for (const scanRoot of ["src", "client", "scripts"]) {
    const full = abs(scanRoot);
    if (!fs.existsSync(full)) continue;
    const files = [];
    walkSources(full, files);
    for (const file of files) {
      if (path.basename(file) === "audit-remediation-3c2.test.mjs") continue;
      const text = fs.readFileSync(file, "utf8");
      for (const name of deletedNames) if (text.includes(name)) residualRefs.push(`${path.relative(root, file)} -> ${name}`);
    }
  }
  assert.deepEqual(residualRefs, [], `残余子文件仍被引用：${residualRefs.join(", ")}`);
  console.log("[remediation-3c2] deleted mirror subfiles & residual reference guard passed");

  /* ---------------- 1b. 结构防退化断言 ---------------- */
  const MECHANICAL_PX = /(?<![\w-])(?:px|py|pt|pb|pl|pr|p|mx|my|mt|mb|ml|mr|gap-x|gap-y|gap|space-x|space-y|size|w|h|inset)-\[(?:0|2|4|6|8|10|12|14|16|20|24|28|32|48|96|160|192)px\]|(?<![\w-])rounded-\[(?:4|8|12|16)px\]/g;
  for (const rel of GATES) {
    const src = readUtf8Strict(rel);
    const importedFrom = [...src.matchAll(/^import\b[\s\S]*?\bfrom\s+["']([^"']+)["']/gm)].map((match) => match[1]);
    const duplicatedImports = importedFrom.filter((value, index) => importedFrom.indexOf(value) !== index);
    assert.deepEqual(duplicatedImports, [], `${rel} 存在重复模块路径 import：${[...new Set(duplicatedImports)].join(", ")}`);
    const mechanicalClasses = src.match(MECHANICAL_PX) ?? [];
    assert.deepEqual(mechanicalClasses, [], `${rel} 存在机械膨胀的任意像素 Tailwind 类：${[...new Set(mechanicalClasses)].join(", ")}`);
  }
  assert.ok(
    readUtf8Strict("src/yanfield/components/outline/BlueprintEditor.tsx").includes("onDirtyChange?.(false)"),
    "BlueprintEditor 必须包含卸载清理 onDirtyChange?.(false)",
  );
  assert.ok(
    readUtf8Strict("src/yanfield/components/editor/EditorWorkbench.tsx").includes("if (!discardRecoveryLoading)"),
    "EditorWorkbench 必须包含 discardRecoveryLoading 防误关守卫",
  );
  console.log("[remediation-3c2] structural regression guards passed (unique module imports, no mechanical px utilities, unmount cleanup, discard guard)");

  /* ---------------- 2. 红线源码扫描 ---------------- */
  for (const rel of GATES) {
    const src = readUtf8Strict(rel);
    assert.equal(countSameLineImports(src), 0, `${rel} 不得出现同一行 \`; import\``);
    assert.equal(/;import\s/.test(src), false, `${rel} 不得出现压缩后的 ;import`);
    assert.deepEqual(findManualAliases(src), [], `${rel} 不得使用人工 \`import { a as b }\` 别名`);
    assert.doesNotMatch(
      src,
      /(?:from\s+|import\s*\(\s*|require\s*\(\s*)["']node:/,
      `${rel} 是浏览器可达模块，不得引入 node:* 模块`,
    );
    for (const word of LEGACY_WORDS) {
      assert.equal(src.includes(word), false, `${rel} 不得残留旧占位 / 旧品牌词：${word}`);
    }
    for (const color of LEGACY_COLORS) {
      assert.equal(src.toLowerCase().includes(color), false, `${rel} 不得残留旧十六进制色值：${color}`);
    }
  }
  console.log("[remediation-3c2] red-line source checks passed (9 files: 0 inline ;import, 0 alias, 0 node:*, strict UTF-8, 0 legacy)");

  /* ---------------- 3. Fail-Closed 量化门禁 ---------------- */
  for (const rel of GATES) {
    const currentSource = readUtf8Strict(rel);
    const baselineSource = readBaseline(rel);
    assert.ok(baselineSource.length > 0, `基线 ${rel} 不得为空`);
    const currentTokens = tokens(currentSource);
    const baselineTokens = tokens(baselineSource);
    const ratio = sequenceRatio(currentTokens, baselineTokens);
    const coverage = windowCoverage(currentTokens, baselineTokens);
    const run = longestRun(currentTokens, baselineTokens);
    assert.ok(ratio < 0.45, `${rel} Token 序列相似度 ${ratio.toFixed(4)} 必须 < 0.45`);
    assert.ok(coverage.ratio < 0.1, `${rel} 32-token 覆盖率 ${(coverage.ratio * 100).toFixed(2)}% 必须 < 10%`);
    assert.ok(run < 45, `${rel} 最长相同 token 连串 ${run} 必须 < 45`);
    console.log(
      `[remediation-3c2] gate ${rel}: token=${ratio.toFixed(4)}<0.45 win32=${(coverage.ratio * 100).toFixed(2)}%<10% longest=${run}<45`,
    );
  }

  /* ---------------- 4. 契约标记 ---------------- */
  const dialogSrc = readUtf8Strict("src/yanfield/components/settings/SettingsDialog.tsx");
  for (const token of [
    'data-yf-layout="settings"', "data-yf-overlay", 'role="dialog"', "@container/settings",
    "yanfieldPortal()", "useOverlayEscape", "useOverlayMotion", "useYanfieldPanelBounds",
    'applySurfaceDataset("proseFont"', "SettingsDialogProps", "SettingsDialog",
  ]) {
    assert.ok(dialogSrc.includes(token), `SettingsDialog 缺少契约标记 ${token}`);
  }
  const chatSrc = readUtf8Strict("src/yanfield/components/ai/use-ai-chat.ts");
  for (const token of ["streamAiChat", "beginExchange", "endExchange", "MAX_SESSION_TABS"]) {
    assert.ok(chatSrc.includes(token), `use-ai-chat 缺少源码锚点 ${token}`);
  }
  const benchSrc = readUtf8Strict("src/yanfield/components/editor/EditorWorkbench.tsx");
  for (const token of [
    "EditorHeader", "LeftPanel", "EditorRightRail", "EditorCanvas", "EditorWorkbenchOverlays",
    "EditorBridgeProvider", "useEditorShortcuts", "useChapterSave", "useAgentReview", "narrowDrawerReducer",
  ]) {
    assert.ok(benchSrc.includes(token), `EditorWorkbench 缺少核心编排标记 ${token}`);
  }
  console.log("[remediation-3c2] contract markers passed (settings dialog, use-ai-chat, editor workbench)");

  /* ---------------- 5. errors 分类矩阵 ---------------- */
  const auth = errors.humanizeAiError("401 Unauthorized: invalid api key");
  assert.match(auth.title, /API Key/);
  assert.equal(auth.action, "settings-models");
  const payment = errors.humanizeAiError("HTTP 402 Payment Required", { status: 402 });
  assert.match(payment.title, /模型服务返回错误/);
  const rate = errors.humanizeAiError("HTTP 429 too many requests", { status: 429 });
  assert.match(rate.title, /429/);
  const server = errors.humanizeAiError("upstream exploded", { status: 502 });
  assert.match(server.title, /502/);
  const timeout = errors.humanizeAiError("request timed out");
  assert.match(timeout.title, /超时/);
  const network = errors.humanizeAiError("ECONNREFUSED 127.0.0.1:443");
  assert.match(network.title, /连接/);
  assert.match(errors.humanizeAiError(null).title, /AI 请求失败/);
  console.log("[remediation-3c2] ai error classification matrix passed");

  /* ---------------- 6. utils 纯函数 ---------------- */
  assert.equal(utils.formatTokens(0), "0");
  assert.equal(utils.formatTokens(999), "999");
  assert.equal(utils.formatTokens(1234), "1.2k");
  assert.equal(utils.formatTokens(12345), "12k");
  assert.equal(utils.formatTokens(2_500_000), "2.5M");

  const toggle = utils.resolveContextToggle("novelOutline");
  assert.ok(toggle && toggle.get({ includeNovelOutline: true }) === true);
  assert.equal(utils.resolveContextToggle("unknown-section-xyz"), null);
  assert.equal(utils.resolveContextToggle(undefined, "角色"), utils.resolveContextToggle("characters"));
  assert.equal(utils.CHAPTER_SUMMARY_TOGGLE.get({ includeChapterSummaries: 0 }), false);
  assert.deepEqual(utils.CHAPTER_SUMMARY_TOGGLE.set({ includeChapterSummaries: 0 }, true), { includeChapterSummaries: 3 });

  const preview = utils.normalizeContextPreview({
    sections: [{ id: "characters", label: "角色资料", tokens: 12, text: "abc", included: true }, null],
    tokens: 20,
    budget: 100,
    dropped: ["x", 1],
  });
  assert.equal(preview.sections.length, 1);
  assert.equal(preview.totalTokens, 20);
  assert.equal(preview.budget, 100);
  assert.deepEqual(preview.dropped, ["x"]);
  const previewFallback = utils.normalizeContextPreview({ sections: [{ tokens: 5 }] });
  assert.equal(previewFallback.sections[0].id, "section-1");
  assert.equal(previewFallback.totalTokens, 5);
  assert.equal(previewFallback.budget, 0);

  assert.equal(utils.modeToRequestMode("skill"), "collaborate");
  assert.equal(utils.modeToRequestMode("chat"), "chat");
  assert.equal(utils.isAbortError({ name: "AbortError" }), true);
  assert.equal(utils.isAbortError(new Error("x")), false);

  const uiMessage = utils.toUiMessage({
    id: "m1", role: "assistant", content: "你好", actions: [], status: "complete",
    provider: "p", model: "m", usage: null, error: "", createdAt: "2026-01-01T00:00:00.000Z",
  });
  assert.equal(uiMessage.content, "你好");
  assert.equal(uiMessage.status, "complete");
  assert.deepEqual(uiMessage.actions, []);
  console.log("[remediation-3c2] utils pure helpers passed");

  /* ---------------- 7. form-kit 纯函数与 SSR ---------------- */
  assert.equal(formKit.stripChapterNumber("第十二章 听雨"), "听雨");
  assert.equal(formKit.stripChapterNumber("", undefined), "未命名章节");
  assert.equal(formKit.chapterRefLabel({ orderIndex: 1, title: "第二章 铜壶" }), "第 2 章 · 铜壶");
  assert.deepEqual(formKit.splitAiLines("- 甲\n2. 乙\n\n丙"), ["甲", "乙", "丙"]);
  assert.deepEqual(formKit.parseTags("甲、乙，丙 甲"), ["甲", "乙", "丙"]);
  assert.deepEqual(formKit.unwrapEntity({ item: { id: "x" } }), { id: "x" });
  assert.equal(formKit.unwrapEntity({ id: "y" }).id, "y");
  const sorted = formKit.sortChaptersByVolume(
    [
      { id: "a", volumeId: "v2", orderIndex: 0 },
      { id: "b", volumeId: null, orderIndex: 2 },
      { id: "c", volumeId: "v1", orderIndex: 1 },
      { id: "d", volumeId: "v1", orderIndex: 0 },
    ],
    [{ id: "v1", orderIndex: 0 }, { id: "v2", orderIndex: 1 }],
  );
  assert.deepEqual(sorted.map((entry) => entry.id), ["b", "d", "c", "a"]);
  assert.deepEqual(
    formKit.reindexChaptersByVolume(
      [{ id: "a", volumeId: "v2", orderIndex: 5 }, { id: "b", volumeId: "v1", orderIndex: 9 }],
      [{ id: "v1", orderIndex: 0 }, { id: "v2", orderIndex: 1 }],
    ).map((entry) => [entry.id, entry.orderIndex]),
    [["b", 0], ["a", 1]],
  );

  const formHtml = renderWithProviders(
    h("div", null,
      h(formKit.PageHeader, { title: "页头", description: "说明" }),
      h(formKit.PanelCard, { title: "卡片", description: "描述" }, h("p", null, "内容")),
      h(formKit.StatCard, { label: "统计", value: "42", hint: "提示" }),
      h(formKit.PanelSkeleton, { rows: 2 }),
      h(formKit.InlineError, { message: "出错了" }),
      h(formKit.SaveBar, { dirty: true, saving: false, onSave: () => undefined }),
      h(formKit.TagsInput, { label: "标签", value: ["甲", "乙"], onChange: () => undefined }),
      h(formKit.StringListEditor, { items: ["一"], onChange: () => undefined }),
      h(formKit.AiTextField, { label: "字段", value: "草稿", onChange: () => undefined, feature: "outline-chapter", novelId: "n1", field: "字段" }),
    ),
  );
  for (const text of ["页头", "卡片", "内容", "统计", "42", "出错了", "保存", "标签", "字段", "草稿"]) {
    assert.ok(formHtml.includes(text), `form-kit SSR 缺少 ${text}`);
  }
  console.log("[remediation-3c2] form-kit pure helpers & SSR passed");

  /* ---------------- 8. ChatMessageView / SettingsDialog SSR ---------------- */
  const agent = types.AGENTS[0];
  const uiBase = {
    id: "m1", role: "assistant", content: "更漏亭的铜壶停了。", actions: [], status: "complete",
    provider: "主服务", model: "demo-model", usage: null, error: "", createdAt: "2026-01-01T00:00:00.000Z",
  };
  const chatHtml = renderWithProviders(h(chatView.ChatMessageView, {
    novelId: "n1", message: uiBase, agent, streaming: false,
  }));
  assert.ok(chatHtml.includes("更漏亭的铜壶停了。"), "ChatMessageView SSR 正文");
  const userHtml = renderWithProviders(h(chatView.ChatMessageView, {
    novelId: "n1", agent, message: { ...uiBase, role: "user", content: "引用提问" },
  }));
  assert.ok(userHtml.includes("引用提问"), "ChatMessageView SSR 用户消息");

  const closedDialog = renderWithProviders(h(settingsDialog.SettingsDialog, { open: false, onClose: () => undefined }));
  assert.equal(closedDialog, "", "closed SettingsDialog SSR 输出空串");
  const openDialog = renderWithProviders(h(settingsDialog.SettingsDialog, { open: true, onClose: () => undefined }));
  assert.equal(typeof openDialog, "string", "open SettingsDialog SSR 不抛错");
  console.log("[remediation-3c2] ChatMessageView & SettingsDialog SSR passed");
  console.log("[remediation-3c2] ALL CHECKS PASSED");
} catch (error) {
  console.error("[remediation-3c2] FAILED:", error);
  process.exitCode = 1;
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
