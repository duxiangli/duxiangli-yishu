/**
 * 第三方审计整改阶段 3c-1 验收测试：设置页 9 文件重写 + 6 个 API 模块别名清零 + 4 个极小路由壳。
 *
 * 覆盖：
 *  1. 红线源码扫描：0 同行 `; import`、0 人工 `import { a as b }` 别名、0 `node:*` 导入、
 *     严格 UTF-8（无 GBK 乱码）、0 旧占位名 / 旧品牌词；
 *  2. Fail-Closed 量化门禁：读取 082a52c7 基线，逐文件校验 Token 序列相似度（A 组 <0.45 / C 组 <0.60，
 *     B 组只查别名与覆盖率）、32-Token 滑动窗口覆盖率（<10%）、最长连续相同 Token（<45）；
 *  3. EditorStatusBar.module.css 每行最多 1 条声明，并保留 7 个作用域类名；
 *  4. 结构与细节防退化：控制器类 / 资料卡底座 / 示例文本 / 数据路径锚点；
 *  5. SSR 冒烟：EditorPreview、MaterialPreview、写作台路由壳解包与旧页重定向目标。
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

/** 阶段 3c-1 的 19 个文件与相对基线的量化门禁。 */
const GATES = [
  // A 组：设置页 9 个实质重写（token < 0.45）
  { file: "src/yanfield/components/settings/EditorSection.tsx", tokenGate: 0.45, windowGate: 0.1, runGate: 45 },
  { file: "src/yanfield/components/settings/DataSection.tsx", tokenGate: 0.45, windowGate: 0.1, runGate: 45 },
  { file: "src/yanfield/components/settings/AppearanceSection.tsx", tokenGate: 0.45, windowGate: 0.1, runGate: 45 },
  { file: "src/yanfield/components/settings/useSettingsEditor.ts", tokenGate: 0.45, windowGate: 0.1, runGate: 45 },
  { file: "src/yanfield/components/settings/AgentSection.tsx", tokenGate: 0.45, windowGate: 0.1, runGate: 45 },
  { file: "src/yanfield/components/settings/PresetsSection.tsx", tokenGate: 0.45, windowGate: 0.1, runGate: 45 },
  { file: "src/yanfield/components/settings/EditorPreview.tsx", tokenGate: 0.45, windowGate: 0.1, runGate: 45 },
  { file: "src/yanfield/components/cards/MaterialPreview.tsx", tokenGate: 0.45, windowGate: 0.1, runGate: 45 },
  { file: "src/yanfield/components/editor/EditorStatusBar.module.css", tokenGate: 0.45, windowGate: 0.1, runGate: 45 },
  // B 组：API 6 文件清零人工别名（不设 token 门槛，只查覆盖率与连串）
  { file: "src/yanfield/app/api/providers/route.ts", tokenGate: null, windowGate: 0.1, runGate: 45 },
  { file: "src/yanfield/app/api/providers/[id]/route.ts", tokenGate: null, windowGate: 0.1, runGate: 45 },
  { file: "src/yanfield/app/api/providers/models/route.ts", tokenGate: null, windowGate: 0.1, runGate: 45 },
  { file: "src/yanfield/app/api/_lib/export.ts", tokenGate: null, windowGate: 0.1, runGate: 45 },
  { file: "src/yanfield/app/api/_lib/http.ts", tokenGate: null, windowGate: 0.1, runGate: 45 },
  { file: "src/yanfield/app/api/_lib/text.ts", tokenGate: null, windowGate: 0.1, runGate: 45 },
  // C 组：4 个极小路由壳（token < 0.60）
  { file: "src/yanfield/app/editor/[novelId]/page.tsx", tokenGate: 0.6, windowGate: 0.1, runGate: 45 },
  { file: "src/yanfield/app/novel/[novelId]/archives/page.tsx", tokenGate: 0.6, windowGate: 0.1, runGate: 45 },
  { file: "src/yanfield/app/novel/[novelId]/outline/page.tsx", tokenGate: 0.6, windowGate: 0.1, runGate: 45 },
  { file: "src/yanfield/app/novel/[novelId]/bible/page.tsx", tokenGate: 0.6, windowGate: 0.1, runGate: 45 },
];

/** 3a 已清除的旧隐喻与旧占位 / 旧品牌词，本批次不得回流。 */
const LEGACY_WORDS = ["宣纸", "夜航", "砚田", "潮信", "周晚", "陈伯", "小满", "顾衡", "DeepSeek Harness", "DSH"];

const CSS_FILE = "src/yanfield/components/editor/EditorStatusBar.module.css";
const CSS_CLASSES = [".bar", ".content", ".paragraphs", ".reading", ".shortcut", ".selection", ".controls"];
const CSS_MARKERS = ["--yf-bar-pad", "@container"];

/** 保护文件：本阶段不得触碰（由源码哈希无关的结构断言兜底——仍要求存在既有契约标记）。 */
const SOURCE_RULES = [
  {
    file: "src/yanfield/components/settings/useSettingsEditor.ts",
    must: ["class SaveQueue", "export function useSettingsEditor(", "useReducer(", "queue?.start()"],
    absent: [],
    why: "设置自动保存必须保留可替换的保存队列控制器与 reducer 快照",
  },
  {
    file: "src/yanfield/components/settings/EditorPreview.tsx",
    must: ["更漏亭", "陆知白", "function SampleSheet", "DEMO_LINES"],
    absent: [],
    why: "编辑器实时预览的示例文本必须取自《更漏亭》/陆知白",
  },
  {
    file: "src/yanfield/components/cards/MaterialPreview.tsx",
    must: ["data-testid=\"material-preview\"", "KIND_META", "CHARACTER_FACTS"],
    absent: [],
    why: "资料卡底座必须保留测试锚点、四类映射与角色速览事实",
  },
  {
    file: "src/yanfield/components/settings/DataSection.tsx",
    must: ["data-testid=\"db-path\""],
    absent: [],
    why: "数据页必须保留数据库路径展示锚点",
  },
  {
    file: "src/yanfield/app/api/providers/route.ts",
    must: ["import * as api from \"@/lib/api-utils\""],
    absent: [],
    why: "providers 路由必须走命名空间导入替代人工别名",
  },
  {
    file: "src/yanfield/app/api/_lib/text.ts",
    must: ["import * as manuscript from"],
    absent: [],
    why: "text.ts 必须走命名空间导入替代人工别名",
  },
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

/** 每行最多 1 条 CSS 声明（`prop: value;`），用于防止单行压缩多声明。 */
function cssLinesWithMultipleDeclarations(source) {
  const offenders = [];
  source.split(/\r?\n/).forEach((line, index) => {
    const declarations = line.match(/:[^;{}]+;/g) ?? [];
    if (declarations.length > 1) offenders.push({ line: index + 1, count: declarations.length, text: line.trim() });
  });
  return offenders;
}

/* ================================================================
 * 打包（真实 React + 真实组件；写作台本体替换为记录 props 的壳）
 * ================================================================ */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-remediation-3c1-"));
const outFile = path.join(tmpDir, "bundle.mjs");
const stubSource = [
  'import { createElement } from "react";',
  "export function EditorWorkbench(props: { novelId: string; initialChapterId?: string | null }) {",
  '  return createElement("div", { "data-stub-workbench": props.novelId, "data-stub-chapter": props.initialChapterId ?? "" });',
  "}",
  "",
].join("\n");

const entrySource = [
  `export * as nav from "./client/shims/navigation.ts";`,
  `export * as types from "./src/yanfield/lib/types.ts";`,
  `export * as settingsLib from "./src/yanfield/lib/editor/settings.ts";`,
  `export * as Kit from "./src/yanfield/components/ui/kit.tsx";`,
  `export * as editorPage from "./src/yanfield/app/editor/[novelId]/page.tsx";`,
  `export * as archivesPage from "./src/yanfield/app/novel/[novelId]/archives/page.tsx";`,
  `export * as outlinePage from "./src/yanfield/app/novel/[novelId]/outline/page.tsx";`,
  `export * as biblePage from "./src/yanfield/app/novel/[novelId]/bible/page.tsx";`,
  `export * as editorPreview from "./src/yanfield/components/settings/EditorPreview.tsx";`,
  `export * as materialPreview from "./src/yanfield/components/cards/MaterialPreview.tsx";`,
  `export * as React from "react";`,
  `export { renderToStaticMarkup } from "react-dom/server";`,
].join("\n");

await esbuild.build({
  stdin: { contents: entrySource, resolveDir: root, loader: "tsx", sourcefile: "remediation-3c1-entry.tsx" },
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
  plugins: [
    {
      name: "stub-editor-workbench",
      setup(build) {
        build.onResolve({ filter: /^@\/components\/editor\/EditorWorkbench$/ }, () => ({
          path: "workbench-stub",
          namespace: "yf-stub",
        }));
        build.onLoad({ filter: /.*/, namespace: "yf-stub" }, () => ({
          contents: stubSource,
          loader: "tsx",
          resolveDir: root,
        }));
      },
    },
    {
      name: "root-package-json",
      setup(build) {
        build.onResolve({ filter: /^@\/package\.json$/ }, () => ({ path: abs("package.json") }));
      },
    },
  ],
  banner: {
    js: 'import { createRequire as __yfCreateRequire } from "node:module"; const require = __yfCreateRequire(import.meta.url);',
  },
  logLevel: "silent",
});

const mod = await import(pathToFileURL(outFile).href);
const {
  nav, types, settingsLib, Kit, editorPage, archivesPage, outlinePage, biblePage,
  editorPreview, materialPreview, React, renderToStaticMarkup,
} = mod;
const h = React.createElement;
const render = (element) => renderToStaticMarkup(element);
const renderInToast = (element) => render(h(Kit.ToastProvider, null, element));

try {
  /* ---------------- 1. 红线源码扫描 ---------------- */
  for (const gate of GATES) {
    const src = readUtf8Strict(gate.file);
    assert.equal(countSameLineImports(src), 0, `${gate.file} 不得出现同一行 \`; import\``);
    assert.equal(/;import\s/.test(src), false, `${gate.file} 不得出现压缩后的 ;import`);
    assert.deepEqual(findManualAliases(src), [], `${gate.file} 不得使用人工 \`import { a as b }\` 别名`);
    assert.doesNotMatch(
      src,
      /from\s+["']node:|require\(\s*["']node:|import\(\s*["']node:/,
      `${gate.file} 是浏览器可达模块，不得引入 node:* 模块`,
    );
    for (const word of LEGACY_WORDS) {
      assert.equal(src.includes(word), false, `${gate.file} 不得残留旧占位 / 旧品牌词：${word}`);
    }
  }
  console.log("[remediation-3c1] red-line source checks passed (19 files: 0 inline ;import, 0 manual alias, 0 node:*, strict UTF-8, 0 legacy words)");

  /* ---------------- 2. Fail-Closed 量化门禁 ---------------- */
  for (const gate of GATES) {
    const currentSource = readUtf8Strict(gate.file);
    const baselineSource = readBaseline(gate.file);
    assert.ok(baselineSource.length > 0, `基线 ${gate.file} 不得为空`);

    const currentTokens = tokens(currentSource);
    const baselineTokens = tokens(baselineSource);
    const coverage = windowCoverage(currentTokens, baselineTokens);
    const run = longestRun(currentTokens, baselineTokens);
    const ratio = sequenceRatio(currentTokens, baselineTokens);

    if (gate.tokenGate !== null) {
      assert.ok(ratio < gate.tokenGate, `${gate.file} Token 序列相似度 ${ratio.toFixed(4)} 必须 < ${gate.tokenGate}`);
    }
    assert.ok(
      coverage.ratio < gate.windowGate,
      `${gate.file} 32-token 覆盖率 ${(coverage.ratio * 100).toFixed(2)}% 必须 < ${(gate.windowGate * 100).toFixed(0)}%`,
    );
    assert.ok(run < gate.runGate, `${gate.file} 最长相同 token 连串 ${run} 必须 < ${gate.runGate}`);
    console.log(
      `[remediation-3c1] gate ${gate.file}: token=${ratio.toFixed(4)}${gate.tokenGate === null ? "" : `<${gate.tokenGate}`} win32=${(coverage.ratio * 100).toFixed(2)}%<${(gate.windowGate * 100).toFixed(0)}% longest=${run}<${gate.runGate}`,
    );
  }

  /* ---------------- 3. CSS 每行最多 1 条声明 + 作用域类名 ---------------- */
  const css = readUtf8Strict(CSS_FILE);
  const offenders = cssLinesWithMultipleDeclarations(css);
  assert.deepEqual(
    offenders,
    [],
    `${CSS_FILE} 存在单行多声明：${offenders.map((item) => `L${item.line}(${item.count})`).join(", ")}`,
  );
  for (const cls of CSS_CLASSES) {
    assert.ok(css.includes(`${cls} {`) || css.includes(`${cls},`), `${CSS_FILE} 必须保留作用域类名 ${cls}`);
  }
  for (const marker of CSS_MARKERS) {
    assert.ok(css.includes(marker), `${CSS_FILE} 必须保留 ${marker}`);
  }
  assert.ok(css.includes("& > *"), `${CSS_FILE} 嵌套子选择器必须写成 & > * 以兼容 Chromium 112+ / Safari 16.5+`);
  assert.doesNotMatch(css, /(^|\n)\s*>\s*\*/, `${CSS_FILE} 不得出现裸 > * 嵌套子选择器`);
  console.log("[remediation-3c1] css single-declaration-per-line & 7 scoped classes preserved");

  /* ---------------- 4. 结构与细节防退化 ---------------- */
  for (const rule of SOURCE_RULES) {
    const src = readUtf8Strict(rule.file);
    for (const snippet of rule.must) {
      assert.ok(src.includes(snippet), `${rule.file} 必须包含 ${JSON.stringify(snippet)}：${rule.why}`);
    }
    for (const snippet of rule.absent) {
      assert.equal(src.includes(snippet), false, `${rule.file} 不得再包含 ${JSON.stringify(snippet)}：${rule.why}`);
    }
  }
  console.log("[remediation-3c1] detail guards passed (SaveQueue controller, sample copy, material testid, namespace imports)");

  /* ---------------- 5. SSR 冒烟 ---------------- */
  // 同步渲染时给 React.use() 传入已兑现的 thenable（等价于 Next 已解包的路由参数）。
  const settled = (value) => ({ status: "fulfilled", value, then() {} });

  // 写作台路由壳：use() 解包 params / searchParams 并把首个章节交给工作台
  const editorHtml = render(h(editorPage.default, {
    params: settled({ novelId: "n7" }),
    searchParams: settled({ chapterId: [" c2 ", "c3"] }),
  }));
  assert.match(editorHtml, /data-stub-workbench="n7"/);
  assert.match(editorHtml, /data-stub-chapter="c2"/, "chapterId 应取数组首项并 trim");

  const editorNoChapter = render(h(editorPage.default, {
    params: settled({ novelId: "n8" }),
    searchParams: settled({}),
  }));
  assert.match(editorNoChapter, /data-stub-workbench="n8"/);
  assert.match(editorNoChapter, /data-stub-chapter=""/);

  // 三个旧页重定向：目标 URL 与参数携带
  await archivesPage.default({
    params: Promise.resolve({ novelId: "n7" }),
    searchParams: Promise.resolve({ chapter: [" c1 "], chapterId: "c9" }),
  });
  assert.equal(nav.getPath(), "/editor/n7?tab=archives&chapterId=c1", "旧档案页应转向 tab=archives 并携带首章节");

  await outlinePage.default({
    params: Promise.resolve({ novelId: "n7" }),
    searchParams: Promise.resolve({ chapter: "", chapterId: ["c 2"] }),
  });
  assert.equal(nav.getPath(), "/editor/n7?tab=outline&chapterId=c%202", "旧大纲页应转向 tab=outline 并对章节编码");

  await biblePage.default({
    params: Promise.resolve({ novelId: "n7" }),
    searchParams: Promise.resolve({ tab: "character", chapter: "c3", focus: "custom" }),
  });
  assert.equal(nav.getPath(), "/editor/n7?tab=codex&chapterId=c3&focus=characters", "旧设定页应映射 tab → focus 且优先分类键");

  await biblePage.default({
    params: Promise.resolve({ novelId: "n7" }),
    searchParams: Promise.resolve({ tab: "unknown", focus: "world" }),
  });
  assert.equal(nav.getPath(), "/editor/n7?tab=codex&focus=world", "未知 tab 时回退到 query.focus");

  // 实时预览：示例文本 + 内联建议 + 状态栏
  const layout = settingsLib.readEditorLayoutSettings(types.DEFAULT_APP_SETTINGS);
  const previewProps = {
    layout: { ...layout, showInlineHints: true, showStatusBar: true, motionEnabled: true },
    firstLineIndent: true,
    proseFont: "serif",
    lineHeight: 1.95,
    fontSize: 18,
  };
  const previewHtml = renderInToast(h(editorPreview.EditorPreview, previewProps));
  for (const text of ["实时预览", "示例章节", "示例文本只用于预览排版效果。", "更漏亭", "陆知白", "AI 建议（示例）", "已自动保存", "1,842"]) {
    assert.ok(previewHtml.includes(text), `EditorPreview SSR 缺少 ${text}`);
  }
  const quietPreview = render(h(editorPreview.EditorPreview, {
    ...previewProps,
    layout: { ...previewProps.layout, showInlineHints: false, showStatusBar: false },
  }));
  assert.doesNotMatch(quietPreview, /AI 建议（示例）/);
  assert.doesNotMatch(quietPreview, /已自动保存/);

  // 资料卡底座：角色卡展示分类徽标、标签与 2 条速览事实
  const materialHtml = render(h(materialPreview.MaterialPreview, {
    kind: "character",
    fields: {
      name: "陆知白",
      identity: "更漏亭的账房先生",
      role: "supporting",
      personality: "谨慎",
      goals: "查清铜壶停摆",
      tags: ["账房", "守夜"],
    },
  }));
  assert.match(materialHtml, /data-testid="material-preview"/);
  for (const text of ["陆知白", "更漏亭的账房先生", "配角", "账房", "守夜", "性格", "谨慎", "目标", "查清铜壶停摆"]) {
    assert.ok(materialHtml.includes(text), `MaterialPreview SSR 缺少 ${text}`);
  }
  const emptyMaterial = render(h(materialPreview.MaterialPreview, { kind: "foreshadow", fields: {} }));
  assert.match(emptyMaterial, /尚未填写资料/);
  assert.doesNotMatch(emptyMaterial, /data-testid="material-preview"[^>]*>\s*陆知白/);

  console.log("[remediation-3c1] SSR smoke passed (editor route shell, three legacy redirects, editor preview, material preview)");
  console.log("[remediation-3c1] ALL CHECKS PASSED");
} catch (error) {
  console.error("[remediation-3c1] FAILED:", error);
  process.exitCode = 1;
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
