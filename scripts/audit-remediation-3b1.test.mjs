/**
 * 第三方审计整改阶段 3b-1 验收测试：书架、弹窗、外壳与着陆常量 10 文件洁净室重写。
 *
 * 覆盖：
 *  1. 红线源码扫描：0 同行 `; import`、0 人工 `import { a as b }` 别名、0 `node:*` 导入、
 *     严格 UTF-8（无 GBK 乱码）、0 旧占位名 / 旧品牌词；
 *  2. Fail-Closed 量化门禁：读取 082a52c7 基线，逐文件校验 Token 序列相似度、
 *     32-Token 滑动窗口覆盖率、最长连续相同 Token；
 *  3. 结构防退化：桌面拖拽条、桌面标题栏、窄屏行卡与导入入口等被外部脚本依赖的选择器必须保留；
 *  4. SSR 冒烟：renderToStaticMarkup 渲染外壳三态、书架工具条、作品卡片与网格、着陆常量与书架类型。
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

/** 10 个重写文件及其相对基线的量化门禁。 */
const GATES = [
  { file: "src/yanfield/components/library/types.ts", tokenGate: 0.55, windowGate: 0.1, runGate: 45 },
  { file: "src/yanfield/components/landing/constants.ts", tokenGate: 0.55, windowGate: 0.1, runGate: 45 },
  { file: "src/yanfield/app/library/page.tsx", tokenGate: 0.45, windowGate: 0.1, runGate: 45 },
  { file: "src/yanfield/components/library/LibraryToolbar.tsx", tokenGate: 0.45, windowGate: 0.1, runGate: 45 },
  { file: "src/yanfield/components/library/NovelGrid.tsx", tokenGate: 0.45, windowGate: 0.1, runGate: 45 },
  { file: "src/yanfield/components/library/NovelCard.tsx", tokenGate: 0.45, windowGate: 0.1, runGate: 45 },
  { file: "src/yanfield/components/library/CreateNovelDialog.tsx", tokenGate: 0.45, windowGate: 0.1, runGate: 45 },
  { file: "src/yanfield/components/library/EditNovelDialog.tsx", tokenGate: 0.45, windowGate: 0.1, runGate: 45 },
  { file: "src/yanfield/components/library/OverviewSections.tsx", tokenGate: 0.45, windowGate: 0.1, runGate: 45 },
  { file: "src/yanfield/components/layout/AppShell.tsx", tokenGate: 0.45, windowGate: 0.1, runGate: 45 },
];

/** 3a 已清除的旧设计隐喻与旧占位 / 旧品牌词，本批次不得回流。 */
const LEGACY_WORDS = ["宣纸", "夜航", "砚田", "潮信", "周晚", "陈伯", "小满", "顾衡", "DeepSeek Harness", "DSH"];

/** 被外部脚本（桌面端 CSS、verify-android-avd.mjs）依赖的标记，缺失即视为退化。 */
const REQUIRED_MARKERS = [
  ["src/yanfield/components/layout/AppShell.tsx", ["yf-library-drag", "yf-desktop-titlebar", "yf-desktop-titlebar-row"]],
  ["src/yanfield/app/library/page.tsx", ["yf-library-body", "data-yf-import-entry", "yanfield:library-action"]],
  ["src/yanfield/components/library/NovelCard.tsx", ["yf-novel-row", "data-yf-novel-title"]],
  ["src/yanfield/components/library/OverviewSections.tsx", ["max-w-0", "whitespace-nowrap"]],
];

/** 概览条不得把自带数字的完整短语塞进 `Figure.label`，否则大号数字与文案数字会重复显示。 */
const FORBIDDEN_SNIPPETS = [
  ["src/yanfield/app/library/page.tsx", [
    `label={tr("共 {count} 部作品"`,
    `label={tr("{words} 字"`,
    `label={tr("{count} 章"`,
  ]],
];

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

function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1 ");
}

function tokens(src) {
  return stripComments(src).match(TOKEN_RE) ?? [];
}

// 与 Python difflib.SequenceMatcher(autojunk=False).ratio() 等价的匹配块累加。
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
    const span = bhi - blo + 1;
    let previous = new Int32Array(span);
    let next = new Int32Array(span);
    let touched = [];
    let bestI = alo;
    let bestJ = blo;
    let bestSize = 0;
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
  if (total === 0) return { ratio: 0, hit: 0, total: 0 };
  let hit = 0;
  for (let i = 0; i < total; i += 1) {
    if (windows.has(current.slice(i, i + width).join("\u0001"))) hit += 1;
  }
  return { ratio: hit / total, hit, total };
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
 * 打包（真实 React + 真实组件）
 * ================================================================ */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-remediation-3b1-"));
const outFile = path.join(tmpDir, "bundle.mjs");

const entrySource = [
  `export * as nav from "./client/shims/navigation.ts";`,
  `export * as kit from "./src/yanfield/components/ui/kit.tsx";`,
  `export * as landing from "./src/yanfield/components/landing/constants.ts";`,
  `export * as libTypes from "./src/yanfield/components/library/types.ts";`,
  `export * as libPage from "./src/yanfield/app/library/page.tsx";`,
  `export * as toolbar from "./src/yanfield/components/library/LibraryToolbar.tsx";`,
  `export * as novelCard from "./src/yanfield/components/library/NovelCard.tsx";`,
  `export * as novelGrid from "./src/yanfield/components/library/NovelGrid.tsx";`,
  `export * as createDialog from "./src/yanfield/components/library/CreateNovelDialog.tsx";`,
  `export * as editDialog from "./src/yanfield/components/library/EditNovelDialog.tsx";`,
  `export * as overview from "./src/yanfield/components/library/OverviewSections.tsx";`,
  `export * as shell from "./src/yanfield/components/layout/AppShell.tsx";`,
  `export * as editorNav from "./src/yanfield/lib/editor/navigation.tsx";`,
  `export * as React from "react";`,
  `export { renderToStaticMarkup } from "react-dom/server";`,
].join("\n");

await esbuild.build({
  stdin: { contents: entrySource, resolveDir: root, loader: "tsx", sourcefile: "remediation-3b1-entry.tsx" },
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
  nav, kit, landing, libTypes, libPage, toolbar, novelCard, novelGrid,
  createDialog, editDialog, overview, shell, editorNav, React, renderToStaticMarkup,
} = mod;

const h = React.createElement;
const render = (element) => renderToStaticMarkup(element);
const renderInToast = (element) => render(h(kit.ToastProvider, null, element));

const sampleNovel = {
  id: "n1",
  title: "更漏亭",
  subtitle: "长夜未央",
  author: "测试",
  genre: "悬疑",
  tags: [],
  synopsis: "铜壶滴漏，灯影未歇。",
  coverKey: "ink",
  status: "draft",
  wordGoal: 200000,
  targetChapters: 30,
  styleGuide: "",
  pov: "",
  forbiddenWords: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-03T00:00:00.000Z",
  lastOpenedAt: null,
  volumeCount: 2,
  chapterCount: 5,
  wordCount: 1234,
  doneChapters: 1,
  lastChapterId: "c5",
};

try {
  /* ---------------- 1. 红线源码扫描 ---------------- */
  for (const gate of GATES) {
    const src = readUtf8Strict(gate.file);
    assert.equal(countSameLineImports(src), 0, `${gate.file} 不得出现同一行 \`; import\``);
    assert.deepEqual(findManualAliases(src), [], `${gate.file} 不得使用人工 \`import { a as b }\` 别名`);
    assert.equal(/;import\s/.test(src), false, `${gate.file} 不得出现压缩后的 ;import`);
    assert.doesNotMatch(
      src,
      /from\s+["']node:|require\(\s*["']node:|import\(\s*["']node:/,
      `${gate.file} 是浏览器可达模块，不得引入 node:* 模块`,
    );
    for (const word of LEGACY_WORDS) {
      assert.equal(src.includes(word), false, `${gate.file} 不得残留旧占位 / 旧品牌词：${word}`);
    }
  }
  console.log("[remediation-3b1] red-line source checks passed (0 inline ;import, 0 manual alias, 0 node:*, strict UTF-8, 0 legacy words)");

  /* ---------------- 2. Fail-Closed 量化门禁 ---------------- */
  for (const gate of GATES) {
    const currentSource = readUtf8Strict(gate.file);
    const baselineSource = readBaseline(gate.file);
    assert.ok(baselineSource.length > 0, `基线 ${gate.file} 不得为空`);

    const currentTokens = tokens(currentSource);
    const baselineTokens = tokens(baselineSource);
    const ratio = sequenceRatio(currentTokens, baselineTokens);
    const coverage = windowCoverage(currentTokens, baselineTokens);
    const run = longestRun(currentTokens, baselineTokens);

    assert.ok(
      ratio < gate.tokenGate,
      `${gate.file} Token 序列相似度 ${ratio.toFixed(4)} 必须 < ${gate.tokenGate}`,
    );
    assert.ok(
      coverage.ratio < gate.windowGate,
      `${gate.file} 32-token 覆盖率 ${(coverage.ratio * 100).toFixed(2)}% 必须 < ${(gate.windowGate * 100).toFixed(0)}%`,
    );
    assert.ok(run < gate.runGate, `${gate.file} 最长相同 token 连串 ${run} 必须 < ${gate.runGate}`);
    console.log(
      `[remediation-3b1] gate ${gate.file}: token=${ratio.toFixed(4)}<${gate.tokenGate} win32=${(coverage.ratio * 100).toFixed(2)}%<${(gate.windowGate * 100).toFixed(0)}% longest=${run}<${gate.runGate}`,
    );
  }

  /* ---------------- 3. 结构防退化 ---------------- */
  for (const [rel, markers] of REQUIRED_MARKERS) {
    const src = readUtf8Strict(rel);
    for (const marker of markers) {
      assert.ok(src.includes(marker), `${rel} 必须保留外部依赖的标记 ${marker}`);
    }
  }
  for (const [rel, snippets] of FORBIDDEN_SNIPPETS) {
    const src = readUtf8Strict(rel);
    for (const snippet of snippets) {
      assert.equal(src.includes(snippet), false, `${rel} 不得再出现数字重复的概览标签片段 ${snippet}`);
    }
  }
  console.log("[remediation-3b1] shell / shelf / overview structural markers preserved (no duplicated figure labels)");

  /* ---------------- 4. SSR 冒烟 ---------------- */
  // 着陆常量
  assert.match(landing.GITHUB_URL, /^https:\/\/github\.com\/duxiangli\//);
  assert.equal(landing.DOCS_URL, `${landing.GITHUB_URL}#readme`);
  assert.equal(landing.ISSUES_URL, `${landing.GITHUB_URL}/issues`);
  assert.equal(landing.VERSION, `v${JSON.parse(fs.readFileSync(abs("package.json"), "utf8")).version}`);
  assert.equal(landing.NAV_LINKS.length, 4, "着陆导航保持 4 个锚点");
  for (const link of landing.NAV_LINKS) {
    assert.ok(link.href.startsWith("#"), `导航锚点 ${link.href} 必须指向页内锚点`);
    assert.ok(link.label.length > 0, "导航文案不得为空");
  }

  // 书架类型
  assert.equal(libTypes.GENRE_ALL, "all");
  assert.deepEqual(libTypes.SORT_OPTIONS.map((option) => option.value), ["recent", "created", "words", "title"]);
  assert.equal(libTypes.editorHref("n1"), "/editor/n1");
  assert.equal(libTypes.editorHref("n1", "c9"), "/editor/n1?chapterId=c9");
  assert.equal(libTypes.editorHref("n1", null), "/editor/n1");

  // 工具条
  const toolbarHtml = render(h(toolbar.LibraryToolbar, {
    count: 3,
    sort: "recent",
    onSortChange: () => undefined,
    genre: libTypes.GENRE_ALL,
    onGenreChange: () => undefined,
    search: "",
    onSearchChange: () => undefined,
  }));
  assert.match(toolbarHtml, /placeholder="搜索书名或简介…"/);
  assert.match(toolbarHtml, /aria-label="搜索作品"/);
  assert.match(toolbarHtml, /全部类型/);
  assert.match(toolbarHtml, /最近更新/);
  assert.match(toolbarHtml, /共 3 部/);

  // 作品卡片与网格
  const cardHtml = renderInToast(h(novelCard.NovelCard, {
    novel: sampleNovel,
    onDelete: () => undefined,
    onEdit: () => undefined,
  }));
  assert.match(cardHtml, /<article/);
  assert.match(cardHtml, /更漏亭/);
  assert.match(cardHtml, /长夜未央/);
  assert.match(cardHtml, /铜壶滴漏/);
  assert.match(cardHtml, /href="\/novel\/n1"/);
  assert.match(cardHtml, /aria-label="更多操作"/);
  assert.match(cardHtml, /2 卷 · 5 章/);

  const gridHtml = renderInToast(h(novelGrid.NovelGrid, {
    items: [sampleNovel, { ...sampleNovel, id: "n2", title: "第二部" }],
    onDelete: () => undefined,
  }));
  assert.equal((gridHtml.match(/<article/g) ?? []).length, 2, "网格应为每部作品渲染一张卡");
  assert.equal((render(h(novelGrid.NovelGridSkeleton, { count: 2 })).match(/skeleton-shimmer/g) ?? []).length, 8);

  // 弹窗：SSR 阶段不挂载门户
  assert.equal(render(h(createDialog.CreateNovelDialog, { open: true, onClose: () => undefined, onCreated: () => undefined })), "");
  assert.equal(render(h(editDialog.EditNovelDialog, { open: true, novel: sampleNovel, onClose: () => undefined, onSaved: () => undefined })), "");

  // 概览分区
  const statsHtml = render(h(overview.OverviewStats, {
    totalWords: 24000, chapterCount: 4, doneChapters: 2, volumeCount: 2, archiveCount: 3, archiveRate: 75, todayWords: 1200,
  }));
  assert.match(statsHtml, /总字数/);
  assert.match(statsHtml, /2\.4 万/);
  assert.match(statsHtml, /50% 完稿率/);

  // 最近章节表：超长标题必须靠 max-w-0 + truncate 收口，状态列不允许被挤压换行
  const longTitle = `第一章 更漏 — ${"长夜未央，铜壶滴漏，灯影未歇。".repeat(6)}`;
  const recentHtml = render(h(overview.RecentChaptersCard, {
    chapters: [{
      volumeTitle: "第一卷 · 雾港",
      chapter: {
        id: "c1", novelId: "n1", volumeId: "v1", title: longTitle, orderIndex: 0,
        content: "", summary: "", status: "done", wordCount: 800,
        updatedAt: "2026-01-03T00:00:00.000Z", createdAt: "2026-01-01T00:00:00.000Z",
      },
    }],
    editorBase: "/editor/n1",
  }));
  assert.match(recentHtml, /<table/);
  assert.match(recentHtml, /max-w-0/);
  assert.match(recentHtml, /whitespace-nowrap/);
  assert.match(recentHtml, /href="\/editor\/n1\?chapterId=c1"/);
  assert.match(recentHtml, /定稿/);

  // 外壳三态
  nav.navigate("/library", "replace");
  const shellLib = render(h(shell.AppShell, { active: "library" }, h("div", null, "页面内容")));
  for (const aria of ["主导航", "易书首页", "更多", "书架", "设置", "闪念收件箱"]) {
    assert.match(shellLib, new RegExp(`aria-label="${aria}"`), `书架态外壳必须保留 aria-label="${aria}"`);
  }
  assert.match(shellLib, /yf-library-drag/);
  assert.match(shellLib, /页面内容/);

  nav.navigate("/editor/n7?chapterId=c1", "replace");
  const shellEditor = render(h(shell.AppShell, { novelId: "n7", active: "editor" }, h("div", null, "编辑区")));
  assert.match(shellEditor, /yf-desktop-titlebar/);
  assert.match(shellEditor, /yf-desktop-titlebar-row/);
  assert.match(shellEditor, /继续写作/);
  assert.match(shellEditor, /href="\/editor\/n7"/);
  assert.doesNotMatch(shellEditor, /yf-library-drag/, "非书架页不渲染书架拖拽条");

  const shellFlush = render(h(shell.AppShell, { novelId: "n7", active: "editor", flush: true }, h("div", null, "全高")));
  assert.match(shellFlush, /h-dvh/);
  assert.match(shellFlush, /overflow-hidden/);
  assert.equal(shell.default, shell.AppShell, "AppShell 同时提供默认导出与具名导出");

  // 书架页
  const pageHtml = renderInToast(h(editorNav.EditorSaveGuardProvider, null, h(libPage.default)));
  assert.match(pageHtml, /我的书架/);
  assert.match(pageHtml, /新建作品/);
  assert.match(pageHtml, /data-yf-import-entry="library"/);

  console.log("[remediation-3b1] SSR smoke passed (landing constants, shelf types, toolbar, card, grid, dialogs, overview, shell, shelf page)");
  console.log("[remediation-3b1] ALL CHECKS PASSED");
} catch (error) {
  console.error("[remediation-3b1] FAILED:", error);
  process.exitCode = 1;
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
