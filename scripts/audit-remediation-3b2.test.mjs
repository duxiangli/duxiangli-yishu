/**
 * 第三方审计整改阶段 3b-2 验收测试：设定卡（7 个）、档案编辑器/详情与作品概览页 9 文件重写。
 *
 * 覆盖：
 *  1. 红线源码扫描：0 同行 `; import`、0 人工 `import { a as b }` 别名、0 `node:*` 导入、
 *     严格 UTF-8（无 GBK 乱码）、0 旧占位名 / 旧品牌词；
 *  2. Fail-Closed 量化门禁：读取 082a52c7 基线，逐文件校验 Token 序列相似度（<0.45）、
 *     32-Token 滑动窗口覆盖率（<10%）、最长连续相同 Token（<45）；
 *  3. 作用域类名与结构防退化：card-document / card-editor-window / card-editor-actions；
 *  4. SSR 冒烟：设定卡底座与四个编辑器的 null 态、关系编辑器、档案编辑器内联/Sheet 态、
 *     档案详情有数据/最新态、作品概览页缺省态。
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

/** 9 个重写文件及其相对基线的量化门禁。 */
const GATES = [
  { file: "src/yanfield/components/cards/CardEditorDocument.tsx", tokenGate: 0.45, windowGate: 0.1, runGate: 45 },
  { file: "src/yanfield/components/cards/RelationsEditor.tsx", tokenGate: 0.45, windowGate: 0.1, runGate: 45 },
  { file: "src/yanfield/components/cards/WorldEditor.tsx", tokenGate: 0.45, windowGate: 0.1, runGate: 45 },
  { file: "src/yanfield/components/cards/ForeshadowEditor.tsx", tokenGate: 0.45, windowGate: 0.1, runGate: 45 },
  { file: "src/yanfield/components/cards/LocationEditor.tsx", tokenGate: 0.45, windowGate: 0.1, runGate: 45 },
  { file: "src/yanfield/components/cards/CharacterEditor.tsx", tokenGate: 0.45, windowGate: 0.1, runGate: 45 },
  { file: "src/yanfield/components/archives/ArchiveEditor.tsx", tokenGate: 0.45, windowGate: 0.1, runGate: 45 },
  { file: "src/yanfield/components/archives/ArchiveDetail.tsx", tokenGate: 0.45, windowGate: 0.1, runGate: 45 },
  { file: "src/yanfield/app/novel/[novelId]/page.tsx", tokenGate: 0.45, windowGate: 0.1, runGate: 45 },
];

/** 3a 已清除的旧隐喻与旧占位 / 旧品牌词，本批次不得回流。 */
const LEGACY_WORDS = ["宣纸", "夜航", "砚田", "潮信", "周晚", "陈伯", "小满", "顾衡", "DeepSeek Harness", "DSH"];

/** 作用域样式与结构标记：globals.css 依赖这些类名，缺失即视为退化。 */
const REQUIRED_MARKERS = [
  ["src/yanfield/components/cards/CardEditorDocument.tsx", ["card-document"]],
  ["src/yanfield/components/cards/WorldEditor.tsx", ["card-editor-window", "card-editor-actions"]],
  ["src/yanfield/components/cards/ForeshadowEditor.tsx", ["card-editor-window", "card-editor-actions"]],
  ["src/yanfield/components/cards/LocationEditor.tsx", ["card-editor-window", "card-editor-actions"]],
  ["src/yanfield/components/cards/CharacterEditor.tsx", ["card-editor-window", "card-editor-actions"]],
];

/** 细节回归的源码断言：必须存在的片段 / 必须消失的片段。 */
const SOURCE_RULES = [
  {
    file: "src/yanfield/components/cards/CardEditorDocument.tsx",
    must: ["props.label === tr(title)"],
    absent: [],
    why: "单字段分节去重必须同时比对原文标题与译文（英文态下 label 已被子组件翻译）",
  },
  {
    file: "src/yanfield/components/library/OverviewSections.tsx",
    must: ["[&>a:last-child]:col-span-2"],
    absent: ["sm:grid-cols-3"],
    why: "快捷入口在 320px 侧栏里必须保持 2 列，末张卡铺满底行",
  },
  {
    file: "src/yanfield/components/cards/WorldEditor.tsx",
    must: [],
    absent: ["SWITCH_COPY"],
    why: "开关文案已内联为字面量供 i18n 扫描，不得残留未使用的 SWITCH_COPY",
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

/* ================================================================
 * 打包（真实 React + 真实组件）
 * ================================================================ */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-remediation-3b2-"));
const outFile = path.join(tmpDir, "bundle.mjs");

const entrySource = [
  `export * as nav from "./client/shims/navigation.ts";`,
  `export * as kit from "./src/yanfield/components/ui/kit.tsx";`,
  `export * as cardDoc from "./src/yanfield/components/cards/CardEditorDocument.tsx";`,
  `export * as relationsEditor from "./src/yanfield/components/cards/RelationsEditor.tsx";`,
  `export * as worldEditor from "./src/yanfield/components/cards/WorldEditor.tsx";`,
  `export * as foreshadowEditor from "./src/yanfield/components/cards/ForeshadowEditor.tsx";`,
  `export * as locationEditor from "./src/yanfield/components/cards/LocationEditor.tsx";`,
  `export * as characterEditor from "./src/yanfield/components/cards/CharacterEditor.tsx";`,
  `export * as archiveEditor from "./src/yanfield/components/archives/ArchiveEditor.tsx";`,
  `export * as archiveDetail from "./src/yanfield/components/archives/ArchiveDetail.tsx";`,
  `export * as novelPage from "./src/yanfield/app/novel/[novelId]/page.tsx";`,
  `export * as React from "react";`,
  `export { renderToStaticMarkup } from "react-dom/server";`,
].join("\n");

await esbuild.build({
  stdin: { contents: entrySource, resolveDir: root, loader: "tsx", sourcefile: "remediation-3b2-entry.tsx" },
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
  kit, cardDoc, relationsEditor, worldEditor, foreshadowEditor, locationEditor,
  characterEditor, archiveEditor, archiveDetail, novelPage, React, renderToStaticMarkup,
} = mod;

const h = React.createElement;
const render = (element) => renderToStaticMarkup(element);
const renderInToast = (element) => render(h(kit.ToastProvider, null, element));

const sampleArchive = {
  id: "a1", novelId: "n1", chapterId: "c1", chapterTitle: "第一章 更漏", orderIndex: 1,
  chapterSummary: "陆知白在更漏亭值夜。",
  characterStates: [{ name: "陆知白", state: "坐在亭中", changes: "发现铜壶停摆" }],
  settingStates: [{ title: "更漏亭", state: "铜壶停摆" }],
  ledger: [{ name: "灯油", delta: "-1", balance: "6", note: "守夜" }],
  timeline: [{ storyTime: "入夜", event: "铜壶停摆" }],
  foreshadows: [{ title: "停摆的铜壶", status: "已埋设", note: "第三章回收" }],
  conflicts: [{ topic: "灯油余量", detail: "正文写余六盏，档案记七盏", status: "pending" }],
  status: "stale", sourceWordCount: 1200, generatedBy: "manual", model: "demo",
  createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-02T00:00:00.000Z",
};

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
  console.log("[remediation-3b2] red-line source checks passed (0 inline ;import, 0 manual alias, 0 node:*, strict UTF-8, 0 legacy words)");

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

    assert.ok(ratio < gate.tokenGate, `${gate.file} Token 序列相似度 ${ratio.toFixed(4)} 必须 < ${gate.tokenGate}`);
    assert.ok(
      coverage.ratio < gate.windowGate,
      `${gate.file} 32-token 覆盖率 ${(coverage.ratio * 100).toFixed(2)}% 必须 < ${(gate.windowGate * 100).toFixed(0)}%`,
    );
    assert.ok(run < gate.runGate, `${gate.file} 最长相同 token 连串 ${run} 必须 < ${gate.runGate}`);
    console.log(
      `[remediation-3b2] gate ${gate.file}: token=${ratio.toFixed(4)}<${gate.tokenGate} win32=${(coverage.ratio * 100).toFixed(2)}%<${(gate.windowGate * 100).toFixed(0)}% longest=${run}<${gate.runGate}`,
    );
  }

  /* ---------------- 3. 作用域类名与结构防退化 ---------------- */
  for (const [rel, markers] of REQUIRED_MARKERS) {
    const src = readUtf8Strict(rel);
    for (const marker of markers) {
      assert.ok(src.includes(marker), `${rel} 必须保留 globals.css 依赖的作用域类名 ${marker}`);
    }
  }
  for (const rule of SOURCE_RULES) {
    const src = readUtf8Strict(rule.file);
    for (const snippet of rule.must) {
      assert.ok(src.includes(snippet), `${rule.file} 必须包含 ${JSON.stringify(snippet)}：${rule.why}`);
    }
    for (const snippet of rule.absent) {
      assert.equal(src.includes(snippet), false, `${rule.file} 不得再包含 ${JSON.stringify(snippet)}：${rule.why}`);
    }
  }
  console.log("[remediation-3b2] scoped class markers preserved (card-document / card-editor-window / card-editor-actions)");
  console.log("[remediation-3b2] detail guards passed (translated-label dedupe, quick links 2-col, no dead SWITCH_COPY)");

  /* ---------------- 4. SSR 冒烟 ---------------- */
  // 资料卡底座：分栏标签 + Hero + 分节过滤
  const docHtml = render(h(cardDoc.CardEditorDocument, null,
    h(cardDoc.CardEditorHero, { kind: "角色", value: "陆知白", onChange: () => undefined, subtitle: "配角 · 账房先生", actions: h("button", { type: "button" }, "AI 助手") }),
    h(cardDoc.CardEditorSection, { title: "基本信息", hint: "提示" }, h("p", { "data-field": "basic" }, "基础字段内容")),
    h(cardDoc.CardEditorSection, { title: "关系" }, h("p", { "data-field": "links" }, "关系字段内容")),
  ));
  assert.match(docHtml, /card-document/);
  assert.match(docHtml, /role="tablist"/);
  assert.match(docHtml, /资料编辑分类/);
  assert.match(docHtml, /角色 \/ 资料档案/);
  assert.match(docHtml, /基础字段内容/);
  assert.doesNotMatch(docHtml, /关系字段内容/);
  assert.match(docHtml, /关联与标签/);

  // 关系编辑器：有数据 / 空态 / 隐藏标题
  const relationsHtml = render(h(relationsEditor.RelationsEditor, {
    relations: [{ targetId: "p2", relation: "师徒", note: "教过识字" }],
    characters: [{ id: "p1", name: "陆知白" }, { id: "p2", name: "沈青灯" }],
    selfId: "p1",
    onChange: () => undefined,
  }));
  assert.match(relationsHtml, /人物关系/);
  assert.match(relationsHtml, /添加关系/);
  assert.match(relationsHtml, /关系类型：师徒 \/ 宿敌/);
  assert.match(relationsHtml, /教过识字/);
  const relationsEmpty = render(h(relationsEditor.RelationsEditor, {
    relations: [], characters: [{ id: "p1", name: "陆知白" }], selfId: "p1", title: null, onChange: () => undefined,
  }));
  assert.match(relationsEmpty, /还没有关系/);
  assert.doesNotMatch(relationsEmpty, /人物关系/, "title=null 时不渲染标题");

  // 四个设定卡编辑器：Sheet 默认形态 SSR 不挂载
  const baseProps = {
    open: true, novelId: "n1", onClose: () => undefined, onSaved: () => undefined, onDeleted: () => undefined,
    chapters: [{ id: "c1", orderIndex: 0, title: "第一章 更漏" }],
  };
  assert.equal(renderInToast(h(characterEditor.CharacterEditor, { ...baseProps, character: null, characters: [] })), "");
  assert.equal(renderInToast(h(worldEditor.WorldEditor, { ...baseProps, setting: null, settings: [] })), "");
  assert.equal(renderInToast(h(locationEditor.LocationEditor, { ...baseProps, place: null, places: [] })), "");
  assert.equal(renderInToast(h(foreshadowEditor.ForeshadowEditor, { ...baseProps, foreshadow: null })), "");

  // 档案编辑器：内联态 SSR；Sheet 态不挂载
  const editorEmpty = renderInToast(h(archiveEditor.ArchiveEditor, {
    open: true, novelId: "n1", archive: null, onClose: () => undefined, onSaved: () => undefined, inline: true,
  }));
  assert.match(editorEmpty, /手动编辑本章档案/);
  assert.match(editorEmpty, /没有可编辑的档案。/);

  const editorHtml = renderInToast(h(archiveEditor.ArchiveEditor, {
    open: true, novelId: "n1", archive: sampleArchive, onClose: () => undefined, onSaved: () => undefined, inline: true,
  }));
  for (const text of ["本章档案（事实摘要）", "陆知白在更漏亭值夜。", "角色档案", "添加角色状态", "人物总账", "时间线", "伏笔状态", "待确认冲突", "保存档案"]) {
    assert.ok(editorHtml.includes(text), `档案编辑器 SSR 缺少 ${text}`);
  }
  assert.equal(
    renderInToast(h(archiveEditor.ArchiveEditor, { open: true, novelId: "n1", archive: sampleArchive, onClose: () => undefined, onSaved: () => undefined })),
    "",
    "Sheet 形态 SSR 不挂载",
  );

  // 档案详情：有数据态与最新态
  const detailHtml = renderInToast(h(archiveDetail.ArchiveDetail, { novelId: "n1", archive: sampleArchive, chapterNo: 1, onChanged: () => undefined }));
  for (const text of ["第 1 章 · 更漏", "1,200 正文", "手动维护", "你手动校订过这份档案", "档案可能已过期", "待确认冲突 1 项", "灯油余量", "本章档案", "陆知白在更漏亭值夜。", "角色档案", "发现铜壶停摆", "设定档案", "人物总账", "时间线", "入夜", "伏笔状态", "停摆的铜壶"]) {
    assert.ok(detailHtml.includes(text), `档案详情 SSR 缺少 ${text}`);
  }
  const freshArchive = { ...sampleArchive, status: "fresh", generatedBy: "ai", conflicts: [], foreshadows: [] };
  const freshHtml = renderInToast(h(archiveDetail.ArchiveDetail, { novelId: "n1", archive: freshArchive, onChanged: () => undefined }));
  assert.match(freshHtml, /最新档案/);
  assert.match(freshHtml, /AI 提取/);
  assert.doesNotMatch(freshHtml, /你手动校订过这份档案/);
  assert.doesNotMatch(freshHtml, /档案可能已过期/);
  assert.doesNotMatch(freshHtml, /待确认冲突/);
  assert.doesNotMatch(freshHtml, /伏笔状态/);

  // 作品概览页：无作品参数时落到缺省态
  const overviewHtml = renderInToast(h(novelPage.default));
  assert.match(overviewHtml, /作品不存在或已被删除/);

  console.log("[remediation-3b2] SSR smoke passed (card document, relations, four card editors, archive editor/detail, overview page)");
  console.log("[remediation-3b2] ALL CHECKS PASSED");
} catch (error) {
  console.error("[remediation-3b2] FAILED:", error);
  process.exitCode = 1;
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
