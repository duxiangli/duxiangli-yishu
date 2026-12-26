/**
 * 审计整改阶段 2b 验收测试：洁净室重写后的构建脚本、Agent 工具与 API 路由兼容性、红线与相似度门禁。
 *
 * 覆盖：
 *  1. 红线源码扫描：0 同处 `; import`、0 人工 `import { a as b }` 别名、合法 UTF-8 无乱码、受保护文件内容不变量；
 *  2. Fail-Closed 量化门禁：读取 082a52c7 基线，逐文件校验 Token 序列 / 有序行 LCS / 行 Dice / 32-token 覆盖 / 最长连串；
 *  3. 纯函数与工具模式行为：cover、harness-bridge、archive-extract、agent/tools；
 *  4. 构建脚本产物：node scripts/build-standalone.mjs 生成文件、THIRD_PARTY_NOTICES.txt、bundle-manifest.json；
 *  5. 四条 API 路由运行时行为：system、settings、providers/harness、export/[novelId]。
 *
 * 纯 node:assert + esbuild 临时打包 + 隔离临时数据目录，零外网。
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

const TARGETS = [
  { file: "scripts/build-standalone.mjs", base: "scripts/build.mjs", tokenGate: 0.45 },
  { file: "scripts/agent-live.mjs", base: "scripts/agent-live.mjs", tokenGate: 0.45 },
  { file: "src/yanfield/lib/ai/agent/tools.ts", base: "src/yanfield/lib/ai/agent/tools.ts", tokenGate: 0.45 },
  { file: "src/yanfield/lib/ai/harness-bridge.ts", base: "src/yanfield/lib/ai/harness-bridge.ts", tokenGate: 0.55 },
  { file: "src/yanfield/lib/cover.ts", base: "src/yanfield/lib/cover.ts", tokenGate: 0.55 },
  { file: "src/yanfield/lib/ai/archive-extract.ts", base: "src/yanfield/lib/ai/archive-extract.ts", tokenGate: 0.55 },
  { file: "src/yanfield/app/api/system/route.ts", base: "src/yanfield/app/api/system/route.ts", tokenGate: 0.55 },
  { file: "src/yanfield/app/api/export/[novelId]/route.ts", base: "src/yanfield/app/api/export/[novelId]/route.ts", tokenGate: 0.55 },
  { file: "src/yanfield/app/api/providers/harness/route.ts", base: "src/yanfield/app/api/providers/harness/route.ts", tokenGate: 0.55 },
  { file: "src/yanfield/app/api/settings/route.ts", base: "src/yanfield/app/api/settings/route.ts", tokenGate: 0.55 },
];

const PROTECTED_INVARIANTS = [
  {
    file: "LICENSE",
    checks: [
      ["包含版权声明 Copyright (c) 2026 duxiangli", (src) => src.includes("Copyright (c) 2026 duxiangli")],
      ["包含 All Rights Reserved", (src) => src.includes("All Rights Reserved")],
    ],
  },
  {
    file: "src/yanfield/lib/db/data-path.mjs",
    checks: [['保留 "Yanfield" 数据目录常量', (src) => src.includes('"Yanfield"')]],
  },
  {
    file: "desktop/main.ts",
    checks: [
      ['保留 app.setName("dsh-yanfield")', (src) => /app\.setName\(\s*["']dsh-yanfield["']\s*\)/.test(src)],
      [
        '保留 "dsh-yanfield" userData 路径钉死调用',
        (src) => /app\.setPath\(\s*["']userData["'][^;\n]*["']dsh-yanfield["']/.test(src),
      ],
    ],
  },
];

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yishu-remediation-2b-"));
process.env.YANFIELD_DB_PATH = path.join(dir, "yanfield.db");
process.env.YANFIELD_IN_DSH = "0";
process.env.YANFIELD_ALLOW_LOCAL_AI_FOR_TEST = "1";
delete process.env.YANFIELD_SECRET_KEY;
delete process.env.YANFIELD_DATA_DIR;
delete process.env.DEEPSEEK_API_KEY;
delete process.env.YANFIELD_ACCESS_TOKEN;

/* ------------------------------ 源码读取与红线扫描 ------------------------------ */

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

function assertProtectedInvariants() {
  for (const group of PROTECTED_INVARIANTS) {
    const src = readUtf8Strict(group.file);
    for (const [label, check] of group.checks) {
      assert.ok(check(src), `受保护文件 ${group.file} 必须${label}`);
    }
  }
}

function countSameLineImports(src) {
  return src.split(/\r?\n/).filter((line) => /;\s*import\b/.test(line)).length;
}

function countManualAliases(src) {
  const found = [];
  for (const match of src.matchAll(/import\s+(?:type\s+)?\{([\s\S]*?)\}\s+from\b/g)) {
    for (const part of match[1].split(",")) {
      if (/\bas\b/.test(part.trim())) found.push(part.trim());
    }
  }
  return found;
}

/* ------------------------------ Fail-Closed 基线 ------------------------------ */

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

/* ------------------------------ 相似度度量 ------------------------------ */

const TOKEN_RE = /[A-Za-z_$][A-Za-z0-9_$]*|[0-9]+|[^\s]/g;

function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1 ");
}

function tokens(src) {
  return stripComments(src).match(TOKEN_RE) ?? [];
}

function normLines(src) {
  return stripComments(src)
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/\s+/g, " "))
    .filter((line) => line.length > 0);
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

function lineDice(current, base) {
  const left = new Set(current);
  const right = new Set(base);
  if (left.size === 0 && right.size === 0) return 0;
  let common = 0;
  for (const line of left) if (right.has(line)) common += 1;
  return (2 * common) / (left.size + right.size);
}

function lcsLength(a, b) {
  if (a.length === 0 || b.length === 0) return 0;
  let previous = new Int32Array(b.length + 1);
  let current = new Int32Array(b.length + 1);
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      current[j] = a[i - 1] === b[j - 1] ? previous[j - 1] + 1 : Math.max(previous[j], current[j - 1]);
    }
    const swap = previous;
    previous = current;
    current = swap;
  }
  return previous[b.length];
}

function orderedLineRatio(current, base) {
  const total = current.length + base.length;
  if (total === 0) return 1;
  return (2 * lcsLength(current, base)) / total;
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

let databaseHandle;
let bundleMod;

try {
  /* ================================================================
   * 1. 红线源码扫描
   * ============================================================== */
  for (const target of TARGETS) {
    assert.ok(fs.existsSync(abs(target.file)), `目标文件必须存在：${target.file}`);
    const src = readUtf8Strict(target.file);
    assert.equal(countSameLineImports(src), 0, `${target.file} 不得出现同一行 \`; import\``);
    assert.deepEqual(countManualAliases(src), [], `${target.file} 不得使用人工 \`import { a as b }\` 别名`);
    assert.equal(
      /import\s+(?:type\s+)?\{[^}]*\bas\s+[A-Za-z_$][\w$]*[^}]*\}\s*from/.test(src),
      false,
      `${target.file} 触犯人工 import 别名红线`,
    );
  }
  assertProtectedInvariants();
  console.log("[remediation-2b] red-line source checks passed (no inline ;import, no manual alias, strict UTF-8, protected file invariants hold)");

  /* ================================================================
   * 2. Fail-Closed 量化门禁
   * ============================================================== */
  for (const target of TARGETS) {
    const currentSource = readUtf8Strict(target.file);
    const baselineSource = readBaseline(target.base);
    assert.ok(baselineSource.length > 0, `基线 ${target.base} 不得为空`);

    const currentTokens = tokens(currentSource);
    const baselineTokens = tokens(baselineSource);
    const currentLines = normLines(currentSource);
    const baselineLines = normLines(baselineSource);

    const tokenRatio = sequenceRatio(currentTokens, baselineTokens);
    const lineSeq = sequenceRatio(currentLines, baselineLines);
    const lcsRatio = orderedLineRatio(currentLines, baselineLines);
    const dice = lineDice(currentLines, baselineLines);
    const coverage = windowCoverage(currentTokens, baselineTokens);
    const run = longestRun(currentTokens, baselineTokens);
    const aliases = countManualAliases(currentSource);
    const sameLine = countSameLineImports(currentSource);

    assert.ok(
      tokenRatio < target.tokenGate,
      `${target.file} Token 序列相似度 ${tokenRatio.toFixed(4)} 必须 < ${target.tokenGate}`,
    );
    assert.ok(lcsRatio < 0.35, `${target.file} 有序行 LCS 相似度 ${lcsRatio.toFixed(4)} 必须 < 0.35`);
    assert.ok(lineSeq < 0.35, `${target.file} 行序列相似度 ${lineSeq.toFixed(4)} 必须 < 0.35`);
    assert.ok(dice < 0.4, `${target.file} 行 Dice ${dice.toFixed(4)} 必须 < 0.40`);
    assert.ok(
      coverage.ratio < 0.1,
      `${target.file} 32-token 覆盖率 ${(coverage.ratio * 100).toFixed(2)}% 必须 < 10%`,
    );
    assert.ok(run < 50, `${target.file} 最长相同 token 连串 ${run} 必须 < 50`);
    assert.equal(aliases.length, 0);
    assert.equal(sameLine, 0);

    console.log(
      `[remediation-2b] gate ${target.file} (vs ${target.base}): token=${tokenRatio.toFixed(4)}<${target.tokenGate} lcs=${lcsRatio.toFixed(4)}<0.35 dice=${dice.toFixed(4)}<0.40 win32=${(coverage.ratio * 100).toFixed(2)}%<10% longest=${run}<50 aliases=0 sameLine=0`,
    );
  }

  /* ================================================================
   * 打包被测模块
   * ============================================================== */
  const modules = [
    ["cover", "src/yanfield/lib/cover.ts"],
    ["types", "src/yanfield/lib/types.ts"],
    ["harnessBridge", "src/yanfield/lib/ai/harness-bridge.ts"],
    ["archiveExtract", "src/yanfield/lib/ai/archive-extract.ts"],
    ["tools", "src/yanfield/lib/ai/agent/tools.ts"],
    ["systemRoute", "src/yanfield/app/api/system/route.ts"],
    ["settingsRoute", "src/yanfield/app/api/settings/route.ts"],
    ["harnessRoute", "src/yanfield/app/api/providers/harness/route.ts"],
    ["exportRoute", "src/yanfield/app/api/export/[novelId]/route.ts"],
    ["repo", "src/yanfield/lib/repo.ts"],
    ["db", "src/yanfield/lib/db/index.ts"],
    ["seed", "src/yanfield/lib/seed.ts"],
    ["auth", "src/yanfield/lib/server/auth.ts"],
  ];
  const entryFile = path.join(dir, "entry.ts");
  fs.writeFileSync(
    entryFile,
    modules.map(([name, rel]) => `export * as ${name} from ${JSON.stringify(abs(rel))};`).join("\n"),
    "utf8",
  );
  const bundleFile = path.join(dir, "remediation-2b.mjs");
  await esbuild.build({
    entryPoints: [entryFile],
    outfile: bundleFile,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    external: ["node:sqlite"],
    alias: {
      "@": abs("src/yanfield"),
      "next/server": abs("src/shims/next-server.ts"),
    },
    plugins: [
      {
        name: "root-package-json",
        setup(build) {
          build.onResolve({ filter: /^@\/package\.json$/ }, () => ({ path: abs("package.json") }));
        },
      },
    ],
    banner: {
      js: "import { createRequire as __yfCreateRequire } from \"node:module\"; const require = __yfCreateRequire(import.meta.url);",
    },
    logLevel: "silent",
  });
  bundleMod = await import(pathToFileURL(bundleFile).href);
  const {
    cover,
    types,
    harnessBridge,
    archiveExtract,
    tools,
    systemRoute,
    settingsRoute,
    harnessRoute,
    exportRoute,
    repo,
    db,
    seed,
    auth,
  } = bundleMod;
  databaseHandle = db;

  const routeCtx = (params = {}) => ({ params: Promise.resolve(params) });
  const jsonRequest = (url, method, body, headers = {}) =>
    new Request(url, {
      method,
      headers: { "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  /* ================================================================
   * 3. 纯函数行为：cover / harness-bridge / archive-extract / tools
   * ============================================================== */
  {
    // ---- cover ----
    assert.equal(cover.coverInk("#a0a0a0", "#a0a0a0"), "#1c1915", "亮底应使用深色文字");
    assert.equal(cover.coverInk("#9e9e9e", "#9e9e9e"), "#f6f1e8", "暗底应使用浅色文字");
    assert.equal(cover.coverInk("#ffffff", "#000000"), "#f6f1e8", "平均亮度不超过 0.62 时使用浅色文字");
    assert.equal(cover.customCoverKey("#AABBCC", "#DDEEFF"), "custom:#aabbcc:#ddeeff");
    assert.deepEqual(cover.parseCustomCover("custom:#AABBCC:#DDEEFF"), { to: "#ddeeff", from: "#aabbcc" });
    assert.deepEqual(cover.parseCustomCover("  custom:#112233:#445566  "), { to: "#445566", from: "#112233" });
    for (const invalid of [
      "custom:#112233",
      "custom:#112233:#445566:#778899",
      "custom:#11223g:#445566",
      "custom:112233:445566",
      "ink",
      "",
    ]) {
      assert.equal(cover.parseCustomCover(invalid), null, `parseCustomCover 应拒绝 ${JSON.stringify(invalid)}`);
    }
    assert.deepEqual(cover.resolveCoverStyle("ink"), types.COVER_STYLES.ink);
    assert.deepEqual(cover.resolveCoverStyle("custom:#FFFFFF:#FFFFFF"), {
      label: "自定义",
      ink: "#1c1915",
      to: "#ffffff",
      from: "#ffffff",
    });
    assert.deepEqual(cover.resolveCoverStyle("custom:#000000:#000000"), {
      label: "自定义",
      ink: "#f6f1e8",
      to: "#000000",
      from: "#000000",
    });
    assert.deepEqual(cover.resolveCoverStyle("no-such-cover"), types.COVER_STYLES.ink);
    assert.deepEqual(cover.resolveCoverStyle(null), types.COVER_STYLES.ink);
    assert.deepEqual(cover.resolveCoverStyle(undefined), types.COVER_STYLES.ink);
    console.log("[remediation-2b] cover behavior passed (ink/key/parse/resolve)");

    // ---- harness-bridge ----
    assert.equal(harnessBridge.harnessRouteOf("harness:route-a"), "route-a");
    assert.equal(harnessBridge.harnessRouteOf("  harness: route-b  "), "route-b");
    assert.equal(harnessBridge.harnessRouteOf("harness:"), null);
    assert.equal(harnessBridge.harnessRouteOf("harness:   "), null);
    assert.equal(harnessBridge.harnessRouteOf("deepseek:route-a"), null);
    assert.equal(harnessBridge.harnessRouteOf("HARNESS:route-a"), null);
    assert.equal(harnessBridge.harnessRouteOf(""), null);
    assert.equal(harnessBridge.harnessRouteOf(null), null);
    assert.equal(harnessBridge.harnessRouteOf(undefined), null);
    assert.equal(harnessBridge.getHarnessBridge(), null);
    const fakeBridge = {
      providerRoute: () => "harness:route-a",
      defaultModel: () => "model-x",
      listProviders: () => [],
      discoverModels: async () => [],
      stream: async function* stream() {},
    };
    harnessBridge.setHarnessBridge(fakeBridge);
    assert.equal(harnessBridge.getHarnessBridge(), fakeBridge);
    harnessBridge.setHarnessBridge(null);
    assert.equal(harnessBridge.getHarnessBridge(), null);
    console.log("[remediation-2b] harness-bridge behavior passed (route parsing + register/unregister)");

    // ---- archive-extract ----
    assert.equal(archiveExtract.archiveOutputBudget(), 4096);
    assert.equal(archiveExtract.archiveOutputBudget(undefined, 0, 0), 4096);
    assert.equal(archiveExtract.archiveOutputBudget(undefined, 1), 8192);
    assert.equal(archiveExtract.archiveOutputBudget(undefined, 2), 12288);
    assert.equal(archiveExtract.archiveOutputBudget(undefined, 4), 16384);
    assert.equal(archiveExtract.archiveOutputBudget(undefined, 9), 16384);
    assert.equal(archiveExtract.archiveOutputBudget(2000), 2000);
    assert.equal(archiveExtract.archiveOutputBudget(99999), 4096);
    assert.equal(archiveExtract.archiveOutputBudget(0), 4096);
    assert.equal(archiveExtract.archiveOutputBudget(undefined, 0, 8000), 8000);
    assert.equal(archiveExtract.archiveOutputBudget(12000, 0, 8000), 8000);
    assert.equal(archiveExtract.archiveOutputBudget(undefined, 0, -5), 4096);

    const retryRules = archiveExtract.archiveLengthRules(true);
    for (const fragment of ["80", "最多收录 6 条", "30 字", "精简"]) {
      assert.ok(retryRules.includes(fragment), `重试篇幅规则缺少 ${fragment}`);
    }
    const normalRules = archiveExtract.archiveLengthRules(false);
    for (const fragment of ["150", "最多收录 12 条", "60 字"]) {
      assert.ok(normalRules.includes(fragment), `常规篇幅规则缺少 ${fragment}`);
    }
    assert.ok(archiveExtract.ARCHIVE_TRUNCATED_MESSAGE.includes("截断"));
    for (const fragment of [
      "【作者校订的档案】",
      "档案与正文不一致：<要点>",
      "档案已按你的校订保留，请同步修改正文",
    ]) {
      assert.ok(archiveExtract.MANUAL_ARCHIVE_RULES.includes(fragment), `作者校订规则缺少 ${fragment}`);
    }

    const authoredPayload = {
      chapterSummary: "作者摘要",
      characterStates: [{ name: "甲", state: "作者态", note: "" }],
      settingStates: [{ title: "界", summary: "", note: "作者备注" }],
      ledger: [{ name: "剑", count: "2", note: "作者资源" }],
      timeline: [
        { storyTime: "夜", event: "" },
        { storyTime: "", event: "" },
      ],
      foreshadows: [{ title: "伏笔", detail: "作者详情", status: "planted" }],
      conflicts: [{ topic: "冲突甲", detail: "作者" }],
    };
    const block = archiveExtract.manualArchiveBlock(authoredPayload);
    const prefix = "【作者校订的档案】\n";
    assert.ok(block.startsWith(prefix), "作者校订块必须以固定前缀开头");
    const decoded = JSON.parse(block.slice(prefix.length));
    assert.deepEqual(
      Object.keys(decoded),
      ["chapterSummary", "characterStates", "settingStates", "ledger", "timeline", "foreshadows", "conflicts"],
      "作者校订块 JSON 字段顺序必须固定",
    );
    assert.equal(decoded.chapterSummary, "作者摘要");

    const generatedPayload = {
      chapterSummary: "生成摘要",
      characterStates: [
        { name: "甲", state: "生成态", note: "生成补充" },
        { name: "乙", state: "新态", note: "" },
      ],
      settingStates: [{ title: "界", summary: "生成设定", note: "生成备注" }],
      ledger: [
        { name: "剑", count: "9", note: "生成" },
        { name: "灯", count: "1", note: "" },
      ],
      timeline: [
        { storyTime: "夜", event: "" },
        { storyTime: "晨", event: "晴" },
        { storyTime: "", event: "" },
      ],
      foreshadows: [{ title: "伏笔", detail: "生成详情", status: "advanced" }],
      conflicts: [
        { topic: "冲突甲", detail: "生成" },
        { topic: "冲突乙", detail: "新" },
      ],
    };
    const merged = archiveExtract.mergeManualArchive(authoredPayload, generatedPayload);
    assert.equal(merged.newConflicts, 1, "新增冲突数应只统计模型补充的条目");
    const mergedPayload = merged.payload;
    assert.equal(mergedPayload.chapterSummary, "作者摘要", "作者摘要必须保留");
    assert.deepEqual(mergedPayload.characterStates.map((entry) => entry.name), ["甲", "乙"]);
    assert.equal(mergedPayload.characterStates[0].state, "作者态", "作者已填字段不得被覆盖");
    assert.equal(mergedPayload.characterStates[0].note, "生成补充", "作者留空字段应由模型补齐");
    assert.equal(mergedPayload.settingStates[0].summary, "生成设定");
    assert.equal(mergedPayload.settingStates[0].note, "作者备注");
    assert.equal(mergedPayload.ledger[0].count, "2");
    assert.deepEqual(mergedPayload.ledger.map((entry) => entry.name), ["剑", "灯"]);
    assert.deepEqual(mergedPayload.timeline.map((entry) => entry.storyTime), ["夜", "", "晨", ""]);
    assert.equal(mergedPayload.foreshadows[0].detail, "作者详情");
    assert.equal(mergedPayload.foreshadows[0].status, "planted");
    assert.deepEqual(mergedPayload.conflicts.map((entry) => entry.topic), ["冲突甲", "冲突乙"]);
    console.log("[remediation-2b] archive-extract behavior passed (budget/rules/block/merge)");

    // ---- tools ----
    const expectedNames = [
      "mcp_call",
      "search",
      "read",
      "write",
      "edit_prose",
      "split_chapter",
      "move_chapter",
      "rename_chapter",
      "delete_chapter",
      "merge_chapters",
      "move_chapter_blocks",
      "organize_chapters",
      "delete",
    ];
    assert.deepEqual(tools.cardKinds, ["character", "world", "location", "foreshadow"]);
    assert.deepEqual(tools.agentTools.map((tool) => tool.name), expectedNames);
    for (const tool of tools.agentTools) {
      assert.ok(typeof tool.description === "string" && tool.description.length > 0, `${tool.name} 缺少描述`);
      assert.equal(tool.parameters.type, "object", `${tool.name} 参数根类型必须为 object`);
      assert.equal("$schema" in tool.parameters, false, `${tool.name} 参数不得携带 $schema`);
      assert.equal(JSON.stringify(tool.parameters).includes('"$schema"'), false);
      assert.equal(typeof tool.parameters.properties, "object");
      assert.equal(tool.parameters.properties === null, false);
    }
    const editProse = tools.agentTools.find((tool) => tool.name === "edit_prose");
    assert.ok(editProse);
    assert.equal(editProse.parameters.type, "object");
    assert.deepEqual(editProse.parameters.properties.mode.enum, ["patch", "selection", "append", "rewrite"]);
    assert.deepEqual([...editProse.parameters.required].sort(), ["instruction", "mode", "reason"]);
    for (const key of ["id", "edits", "words", "minimumWords", "volumeId", "title", "organizeNotes", "reviseDependentNotes"]) {
      assert.ok(key in editProse.parameters.properties, `edit_prose 参数缺少 ${key}`);
    }

    // 搜索 / 读取默认值
    assert.deepEqual(tools.searchSchema.parse({}), { limit: 30, offset: 0, match: "title" });
    assert.equal(tools.searchSchema.safeParse({ query: "x" }).success, true);
    assert.equal(tools.searchSchema.safeParse({ query: "x", kind: "chapter" }).success, true);
    assert.equal(tools.searchSchema.safeParse({ kind: "bad-kind" }).success, false);
    assert.equal(tools.searchSchema.safeParse({ limit: 61 }).success, false);
    const readDefaults = tools.readSchema.parse({ kind: "chapter", id: "ch_1" });
    assert.equal(readDefaults.limit, 12000);
    assert.equal(readDefaults.offset, 0);
    assert.equal(tools.readSchema.safeParse({ kind: "bad-kind", id: "ch_1" }).success, false);
    assert.equal(tools.readSchema.safeParse({ kind: "archive", id: "" }).success, false);

    // write / prose / delete
    assert.equal(tools.writeSchema.safeParse({ items: [{}], reason: "r" }).success, true);
    assert.equal(tools.writeSchema.safeParse({ items: [], reason: "r" }).success, false);
    assert.equal(
      tools.writeSchema.safeParse({ items: Array.from({ length: 21 }, () => ({})), reason: "r" }).success,
      false,
    );
    assert.equal(
      tools.writeSchema.safeParse({ items: Array.from({ length: 20 }, () => ({})), reason: "r" }).success,
      true,
    );
    assert.equal(tools.writeSchema.safeParse({ items: [{}], reason: "" }).success, false);
    assert.equal(tools.writeSchema.safeParse({ items: [{}], reason: "r", extra: 1 }).success, false);
    assert.deepEqual(
      tools.proseSchema.options.map((option) => option.shape.mode.value),
      ["patch", "selection", "append", "rewrite"],
    );
    assert.equal(
      tools.proseSchema.safeParse({ mode: "append", id: "ch_1", instruction: "写", reason: "约", words: 0 }).success,
      false,
    );
    assert.equal(
      tools.proseSchema.safeParse({ mode: "append", id: "ch_1", instruction: "写", reason: "约", words: 50 }).success,
      true,
    );
    assert.equal(
      tools.proseSchema.safeParse({ mode: "selection", id: "ch_1", instruction: "改", reason: "润" }).success,
      true,
    );
    assert.equal(
      tools.proseSchema.safeParse({ mode: "patch", id: "ch_1", instruction: "改", reason: "修", edits: [] }).success,
      false,
    );
    assert.equal(
      tools.proseSchema.safeParse({
        mode: "patch",
        id: "ch_1",
        instruction: "改",
        reason: "修",
        edits: [{ original: "原文", replacement: "新文" }],
      }).success,
      true,
    );
    assert.equal(
      tools.proseSchema.safeParse({ mode: "rewrite", instruction: "重写", reason: "要求" }).success,
      true,
    );
    assert.equal(tools.deleteSchema.safeParse({ id: "x", kind: "character", reason: "删" }).success, true);
    assert.equal(tools.deleteSchema.safeParse({ id: "x", kind: "chapter", reason: "删" }).success, false);
    assert.equal(tools.deleteSchema.safeParse({ id: "x", kind: "character", reason: "" }).success, false);

    // itemSchema
    assert.equal(tools.itemSchema.safeParse({ kind: "character", fields: {} }).success, true);
    assert.equal(tools.itemSchema.safeParse({ kind: "character", fields: {}, id: "char_1" }).success, true);
    assert.equal(tools.itemSchema.safeParse({ kind: "character", fields: {}, extra: 1 }).success, false);
    assert.equal(tools.itemSchema.safeParse({ kind: "outline", fields: {} }).success, false);
    assert.equal(tools.itemSchema.safeParse({ kind: "outline", id: "nov_1", fields: {} }).success, true);
    assert.equal(tools.itemSchema.safeParse({ kind: "outline", id: "nov_1", fields: { extra: 1 } }).success, false);
    assert.equal(
      tools.itemSchema.safeParse({ kind: "blueprint", id: "ch_1", sourceChapterId: "ch_0", fields: {} }).success,
      true,
    );
    assert.equal(tools.itemSchema.safeParse({ kind: "volume-outline", id: "vol_1", fields: {} }).success, true);
    assert.equal(tools.itemSchema.safeParse({ kind: "bad-kind", fields: {} }).success, false);

    // 章节流程 schema
    assert.equal(
      tools.splitChapterSchema.safeParse({
        id: "ch_1",
        anchor: "第一段开头",
        destination: { kind: "new", title: "新章" },
        reason: "拆章",
        block: 2,
      }).success,
      true,
    );
    assert.equal(
      tools.splitChapterSchema.safeParse({
        id: "ch_1",
        anchor: "第一段开头",
        destination: { kind: "new", title: "新章" },
        reason: "拆章",
        block: 1,
      }).success,
      false,
    );
    assert.equal(
      tools.splitChapterSchema.safeParse({
        id: "ch_1",
        anchor: "第一段开头",
        destination: { kind: "existing", id: "ch_2" },
        reason: "拆章",
      }).success,
      true,
    );
    assert.equal(
      tools.moveChapterSchema.safeParse({
        id: "ch_1",
        anchorId: "ch_2",
        placement: "before",
        reason: "移动",
      }).success,
      true,
    );
    assert.equal(
      tools.moveChapterSchema.safeParse({ id: "ch_1", anchorId: "ch_2", placement: "inside", reason: "移动" }).success,
      false,
    );
    assert.equal(tools.renameChapterSchema.safeParse({ id: "ch_1", title: "新标题", reason: "改名" }).success, true);
    assert.equal(tools.renameChapterSchema.safeParse({ id: "ch_1", title: "  ", reason: "改名" }).success, false);
    assert.equal(tools.deleteChapterSchema.safeParse({ id: "ch_1", reason: "删章" }).success, true);
    assert.equal(tools.deleteChapterSchema.safeParse({ id: "ch_1", reason: "" }).success, false);
    assert.equal(
      tools.mergeChaptersSchema.safeParse({ id: "ch_1", secondId: "ch_2", title: "合并后", reason: "合并" }).success,
      true,
    );
    assert.equal(tools.mergeChaptersSchema.safeParse({ id: "ch_1", reason: "合并" }).success, false);
    assert.equal(
      tools.moveChapterBlocksSchema.safeParse({
        id: "ch_1",
        secondId: "ch_2",
        reason: "移段",
        insert: { edge: "end" },
        range: { edge: "start", count: 2 },
      }).success,
      true,
    );
    assert.equal(
      tools.moveChapterBlocksSchema.safeParse({
        id: "ch_1",
        secondId: "ch_2",
        reason: "移段",
        insert: { placement: "after", anchor: "开头" },
        range: { from: "甲段", through: "乙段" },
      }).success,
      true,
    );
    assert.equal(
      tools.moveChapterBlocksSchema.safeParse({
        id: "ch_1",
        secondId: "ch_2",
        reason: "移段",
        insert: { edge: "end" },
        range: { edge: "start", count: 0 },
      }).success,
      false,
    );
    assert.equal(tools.organizeChaptersSchema.parse({ reason: "整理" }).moves.length, 0);
    assert.equal(tools.organizeChaptersSchema.parse({ reason: "整理" }).changes.length, 0);
    assert.equal(
      tools.organizeChaptersSchema.safeParse({
        reason: "整理",
        moves: [{ id: "ch_1", anchorId: "ch_2", placement: "after" }],
        changes: [{ id: "ch_3", title: "改题", inlineEdits: [{ original: "甲", replacement: "乙" }] }],
      }).success,
      true,
    );
    assert.equal(
      tools.organizeChaptersSchema.safeParse({ reason: "整理", moves: [{ id: "ch_1" }] }).success,
      false,
    );
    assert.equal(tools.mcpCallSchema.parse({ serverId: "srv", toolName: "tool" }).arguments !== null, true);
    assert.deepEqual(tools.mcpCallSchema.parse({ serverId: "srv", toolName: "tool" }).arguments, {});
    assert.equal(tools.mcpCallSchema.safeParse({ serverId: "", toolName: "tool" }).success, false);
    assert.equal(tools.mcpCallSchema.safeParse({ serverId: "srv", toolName: "tool", extra: 1 }).success, false);
    console.log("[remediation-2b] tools behavior passed (13 tool names, flattened edit_prose, schemas)");
  }

  /* ================================================================
   * 4. build-standalone 构建产物与第三方声明
   * ============================================================== */
  {
    const prerequisites = ["src/generated/routes.js", "client/styles.generated.css"];
    if (prerequisites.some((rel) => !fs.existsSync(abs(rel)))) {
      execFileSync(process.execPath, ["scripts/build.mjs"], {
        cwd: root,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        maxBuffer: 64 * 1024 * 1024,
      });
    }
    for (const rel of prerequisites) assert.ok(fs.existsSync(abs(rel)), `构建前置产物缺失：${rel}`);

    const buildLog = execFileSync(process.execPath, ["scripts/build-standalone.mjs"], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 64 * 1024 * 1024,
    });
    assert.match(buildLog, /built dist\/standalone/);

    const outputDir = abs("dist/standalone");
    const outputFiles = [
      "app.js",
      "server.mjs",
      "index.html",
      "theme-init.js",
      "cloud-fallback.html",
      "cloud-fallback.js",
      "icon.svg",
      "favicon.ico",
      "favicon.png",
      "apple-touch-icon.png",
      "icon-192.png",
      "icon-512.png",
      "manifest.webmanifest",
      "THIRD_PARTY_NOTICES.txt",
      "bundle-manifest.json",
    ];
    for (const name of outputFiles) {
      const full = path.join(outputDir, name);
      assert.ok(fs.existsSync(full), `构建产物缺少 ${name}`);
      assert.ok(fs.statSync(full).size > 0, `构建产物 ${name} 为空`);
    }

    execFileSync(process.execPath, ["--check", path.join(outputDir, "server.mjs")], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 64 * 1024 * 1024,
    });

    const manifest = JSON.parse(fs.readFileSync(path.join(outputDir, "bundle-manifest.json"), "utf8"));
    assert.equal(manifest.target, "standalone");
    assert.ok(Array.isArray(manifest.packages), "bundle-manifest.json 缺少 packages 数组");
    assert.ok(manifest.packages.length > 10, `bundle-manifest.json 组件数异常：${manifest.packages.length}`);
    for (const pkg of manifest.packages) {
      assert.ok(typeof pkg.name === "string" && pkg.name.length > 0, "组件缺少 name");
      assert.ok(typeof pkg.version === "string" && pkg.version.length > 0, "组件缺少 version");
      assert.ok(typeof pkg.license === "string" && pkg.license.length > 0, "组件缺少 license");
      assert.ok(typeof pkg.bytes === "number" && pkg.bytes > 0, "组件缺少 bytes");
    }
    assert.ok(
      manifest.packages.some((pkg) => pkg.license === "MIT"),
      "bundle-manifest.json 应包含 MIT 组件",
    );

    const notices = fs.readFileSync(path.join(outputDir, "THIRD_PARTY_NOTICES.txt"), "utf8");
    assert.ok(notices.includes("THIRD-PARTY NOTICES"));
    assert.ok(notices.includes("(target: standalone)"));
    assert.ok(notices.includes("===== Bundled npm packages ====="));
    assert.ok(notices.length > 1000);
    console.log(
      `[remediation-2b] build-standalone artifacts passed (${outputFiles.length} files, ${manifest.packages.length} packages, notices ok)`,
    );
  }

  /* ================================================================
   * 5. 四条 API 路由运行时行为
   * ============================================================== */
  {
    for (const [name, route] of [
      ["systemRoute", systemRoute],
      ["settingsRoute", settingsRoute],
      ["harnessRoute", harnessRoute],
      ["exportRoute", exportRoute],
    ]) {
      assert.equal(route.runtime, "nodejs", `${name} runtime 必须为 nodejs`);
      assert.equal(route.dynamic, "force-dynamic", `${name} dynamic 必须为 force-dynamic`);
    }

    await seed.ensureReady();

    // ---- settings ----
    const settingsGet = await settingsRoute.GET(new Request("http://yanfield.local/api/settings"), routeCtx());
    assert.equal(settingsGet.status, 200);
    assert.deepEqual(await settingsGet.json(), {
      ...repo.getSettings(),
      aiPricing: repo.getEffectiveAiPricing(),
    });
    const settingsNoPatch = await settingsRoute.PATCH(
      jsonRequest("http://yanfield.local/api/settings", "PATCH", { notARealField: 1 }),
      routeCtx(),
    );
    assert.equal(settingsNoPatch.status, 400);
    assert.match((await settingsNoPatch.json()).error, /没有可更新的设置字段/);
    const settingsPatched = await settingsRoute.PATCH(
      jsonRequest("http://yanfield.local/api/settings", "PATCH", { dailyWordGoal: 1234 }),
      routeCtx(),
    );
    assert.equal(settingsPatched.status, 200);
    const patchedBody = await settingsPatched.json();
    assert.equal(patchedBody.dailyWordGoal, 1234);
    assert.equal(patchedBody.aiPricing.inputPerMillion >= 0, true);
    await settingsRoute.PATCH(
      jsonRequest("http://yanfield.local/api/settings", "PATCH", { dailyWordGoal: 0 }),
      routeCtx(),
    );

    // ---- system ----
    auth.resetAuthGuard();
    const infoRes = await systemRoute.GET(new Request("http://yanfield.local/api/system"), routeCtx());
    assert.equal(infoRes.status, 200);
    const info = await infoRes.json();
    assert.equal(info.version, JSON.parse(fs.readFileSync(abs("package.json"), "utf8")).version);
    assert.equal(info.schemaVersion, db.SCHEMA_VERSION);
    assert.equal(info.workspaceRevision, db.getWorkspaceRevision());
    assert.equal(info.dbPath, db.getDbPath());
    assert.equal(info.dataDir, path.dirname(db.getDbPath()));
    assert.equal(info.customDbPath, db.hasCustomDbPath());
    assert.equal(typeof info.secretStorageMode, "string");
    assert.equal(typeof info.unrecoverableLegacyCredentials, "number");
    const wrongTypeRes = await systemRoute.POST(
      new Request("http://yanfield.local/api/system", {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: JSON.stringify({ action: "open-data-dir" }),
      }),
      routeCtx(),
    );
    assert.equal(wrongTypeRes.status, 415);
    assert.match((await wrongTypeRes.json()).error, /需要 JSON 请求/);
    const noTypeRes = await systemRoute.POST(
      new Request("http://yanfield.local/api/system", { method: "POST", body: "{}" }),
      routeCtx(),
    );
    assert.equal(noTypeRes.status, 415);
    const unsupported = await systemRoute.POST(
      jsonRequest("http://yanfield.local/api/system", "POST", { action: "delete-everything" }),
      routeCtx(),
    );
    assert.equal(unsupported.status, 400);
    assert.match((await unsupported.json()).error, /不支持的操作/);
    auth.initAuthGuard({
      host: "0.0.0.0",
      port: 4780,
      accessToken: "remediation-2b-token-0123456789",
      corsOrigins: [],
      trustProxy: false,
    });
    try {
      assert.equal(auth.getAuthGuard()?.authRequired, true);
      const remoteGet = await systemRoute.GET(new Request("http://yanfield.local/api/system"), routeCtx());
      assert.equal(remoteGet.status, 200);
      const remotePost = await systemRoute.POST(
        jsonRequest("http://yanfield.local/api/system", "POST", { action: "open-data-dir" }),
        routeCtx(),
      );
      assert.equal(remotePost.status, 403);
      assert.match((await remotePost.json()).error, /远程模式下不允许打开宿主机目录/);
    } finally {
      auth.resetAuthGuard();
    }

    // ---- providers/harness ----
    harnessBridge.setHarnessBridge(null);
    const emptyHarness = await harnessRoute.GET(
      new Request("http://yanfield.local/api/providers/harness"),
      routeCtx(),
    );
    assert.equal(emptyHarness.status, 200);
    assert.deepEqual(await emptyHarness.json(), { routes: [], current: null, defaultModel: null });

    const routeOption = { id: "route-a", name: "Route A", available: true, models: [] };
    const activeBridge = {
      providerRoute: () => "harness:route-a",
      defaultModel: () => "model-x",
      listProviders: () => [],
      discoverModels: async () => [],
      listRoutes: async () => [routeOption],
      stream: async function* stream() {},
    };
    harnessBridge.setHarnessBridge(activeBridge);
    try {
      const harnessGet = await harnessRoute.GET(
        new Request("http://yanfield.local/api/providers/harness"),
        routeCtx(),
      );
      assert.equal(harnessGet.status, 200);
      assert.deepEqual(await harnessGet.json(), {
        routes: [routeOption],
        current: null,
        defaultModel: "model-x",
      });

      const previousSettings = repo.getSettings();
      const harnessProvider = repo.createProvider({
        name: "宿主桥",
        kind: "harness",
        baseUrl: "harness:route-a",
      });
      repo.saveSettings({
        models: {
          chat: { providerId: harnessProvider.id, model: "model-x" },
          prose: { providerId: null, model: "" },
        },
      });
      try {
        const activeRes = await harnessRoute.GET(
          new Request("http://yanfield.local/api/providers/harness"),
          routeCtx(),
        );
        assert.equal(activeRes.status, 200);
        const activeBody = await activeRes.json();
        assert.equal(activeBody.current, "harness:route-a");
        assert.equal(activeBody.defaultModel, "model-x");
        assert.deepEqual(activeBody.routes, [routeOption]);
      } finally {
        repo.saveSettings({ models: previousSettings.models });
        repo.deleteProvider(harnessProvider.id);
      }
    } finally {
      harnessBridge.setHarnessBridge(null);
    }

    // ---- export/[novelId] ----
    const exportNovel = repo.createNovel({
      title: "导出验收书",
      author: "作者乙",
      genre: "科幻",
      synopsis: "一句简介",
      tags: ["标签一", "标签二"],
    });
    try {
      const exportVolume = repo.createVolume(exportNovel.id, { title: "第一卷", summary: "卷摘要一句话" });
      const exportChapter1 = repo.createChapter(exportNovel.id, {
        title: "第一章 开头",
        volumeId: exportVolume.id,
        content: "<p>正文甲 <strong>加粗</strong></p>",
      });
      const exportChapter2 = repo.createChapter(exportNovel.id, {
        title: "第二章 承接",
        volumeId: exportVolume.id,
        content: "<p>正文乙</p>",
      });
      const exportLoose = repo.createChapter(exportNovel.id, {
        title: "番外",
        volumeId: null,
        content: "<p>番外正文</p>",
      });

      const exportCall = (query) =>
        exportRoute.GET(
          new Request(`http://yanfield.local/api/export/${exportNovel.id}${query}`),
          routeCtx({ novelId: exportNovel.id }),
        );

      const mdRes = await exportCall("?format=md&scope=book");
      assert.equal(mdRes.status, 200);
      assert.match(mdRes.headers.get("content-type"), /^text\/markdown; charset=utf-8$/);
      const mdText = await mdRes.text();
      assert.ok(mdText.includes("# 导出验收书"));
      assert.ok(mdText.includes("### 第一章 开头"));
      assert.ok(mdText.includes("### 番外"));

      const txtRes = await exportCall(`?format=txt&scope=chapter&id=${exportChapter2.id}`);
      assert.equal(txtRes.status, 200);
      assert.match(txtRes.headers.get("content-type"), /^text\/plain; charset=utf-8$/);
      const txtText = await txtRes.text();
      assert.ok(txtText.includes("第二章 承接"));
      assert.ok(txtText.includes("正文乙"));
      assert.equal(txtText.includes("正文甲"), false);

      const volumeRes = await exportCall(`?format=md&scope=volume&id=${exportVolume.id}`);
      assert.equal(volumeRes.status, 200);
      const volumeText = await volumeRes.text();
      assert.ok(volumeText.includes("### 第一章 开头"));
      assert.ok(volumeText.includes("### 第二章 承接"));
      assert.equal(volumeText.includes("番外"), false);

      const looseRes = await exportCall(`?format=md&scope=chapter&id=${exportLoose.id}`);
      assert.equal(looseRes.status, 200);
      assert.ok((await looseRes.text()).includes("## 番外"));

      const epubRes = await exportCall("?format=epub&scope=book");
      assert.equal(epubRes.status, 200);
      assert.equal(epubRes.headers.get("content-type"), "application/epub+zip");
      const epubBytes = Buffer.from(await epubRes.arrayBuffer());
      assert.equal(epubBytes[0], 0x50);
      assert.equal(epubBytes[1], 0x4b);

      const invalidFormat = await exportCall("?format=pdf");
      assert.equal(invalidFormat.status, 400);
      assert.match((await invalidFormat.json()).error, /format 仅支持 md、txt 或 epub/);
      const invalidScopeMd = await exportCall("?format=md&scope=range");
      assert.equal(invalidScopeMd.status, 400);
      assert.match((await invalidScopeMd.json()).error, /scope 仅支持 book、volume 或 chapter/);
      const invalidScopeEpub = await exportCall("?format=epub&scope=bad");
      assert.equal(invalidScopeEpub.status, 400);
      assert.match((await invalidScopeEpub.json()).error, /scope 仅支持 book、volume、chapter 或 range/);
      const missingVolumeId = await exportCall("?format=md&scope=volume");
      assert.equal(missingVolumeId.status, 400);
      assert.match((await missingVolumeId.json()).error, /导出分卷需要提供 id（卷 ID）/);
      const missingChapterId = await exportCall("?format=txt&scope=chapter");
      assert.equal(missingChapterId.status, 400);
      assert.match((await missingChapterId.json()).error, /导出单章需要提供 id（章节 ID）/);
      const unknownVolume = await exportCall("?format=md&scope=volume&id=volume_missing");
      assert.equal(unknownVolume.status, 404);
      assert.match((await unknownVolume.json()).error, /卷不存在/);
      const unknownChapter = await exportCall("?format=md&scope=chapter&id=chapter_missing");
      assert.equal(unknownChapter.status, 404);
      assert.match((await unknownChapter.json()).error, /章节不存在/);
      const unknownNovel = await exportRoute.GET(
        new Request("http://yanfield.local/api/export/novel_missing"),
        routeCtx({ novelId: "novel_missing" }),
      );
      assert.equal(unknownNovel.status, 404);
      assert.match((await unknownNovel.json()).error, /作品不存在/);
    } finally {
      repo.deleteNovel(exportNovel.id);
    }
    console.log("[remediation-2b] API routes passed (system/settings/providers-harness/export)");
  }

  console.log("[remediation-2b] ALL GROUPS PASSED");
} catch (error) {
  console.error("[remediation-2b] FAILED:", error);
  process.exitCode = 1;
} finally {
  try {
    databaseHandle?.closeDatabase();
  } catch {
    /* 未打开时忽略 */
  }
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
}
