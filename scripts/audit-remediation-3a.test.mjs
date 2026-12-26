/**
 * 第三方审计整改阶段 3a 验收测试：全新设计语言 CSS、三个跨文件模块重写、备份面板单文件重构。
 *
 * 覆盖：
 *  1. 备份面板镜像壳 backup-settings-panel.tsx 已删除；
 *  2. 红线源码扫描：0 同行 `; import`、0 人工 `import { a as b }` 别名、严格 UTF-8、CSS 单行声明 ≤ 3；
 *  3. 设计语言门禁：globals.css 使用 oklch 晨霜/钴蓝令牌，不含旧色值与「宣纸/夜航/砚田」隐喻；
 *  4. Fail-Closed 量化门禁：读取 082a52c7 基线，逐文件校验 Token / 32-Token 覆盖 / 最长连串；
 *  5. 构建后的 client/styles.generated.css 含 --ys-canvas 与 oklch。
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const abs = (rel) => path.join(root, rel);
const BASELINE = "082a52c77f3d04d55155511672794895077ad4d3";

const GATES = [
  {
    file: "src/yanfield/app/globals.css",
    base: "src/yanfield/app/globals.css",
    tokenGate: 0.4,
    windowGate: 0.05,
    runGate: 45,
    css: true,
  },
  {
    file: "client/app.css",
    base: "client/app.css",
    tokenGate: 0.45,
    windowGate: 0.1,
    runGate: 45,
    css: true,
  },
  {
    file: "src/yanfield/components/settings/BackupSection.tsx",
    base: "src/yanfield/components/settings/BackupSection.tsx",
    tokenGate: 0.45,
    windowGate: 0.1,
    runGate: 45,
    css: false,
  },
  {
    file: "src/yanfield/components/ai/use-ai-panel-state.ts",
    base: "src/yanfield/components/ai/AiPanel.tsx",
    tokenGate: null,
    windowGate: 0.1,
    runGate: 45,
    css: false,
  },
  {
    file: "src/yanfield/components/editor/use-chapter-save.ts",
    base: "src/yanfield/components/editor/EditorWorkbench.tsx",
    tokenGate: null,
    windowGate: 0.1,
    runGate: 45,
    css: false,
  },
  {
    file: "mobile/src/main.tsx",
    base: "client/index.tsx",
    tokenGate: null,
    windowGate: 0.1,
    runGate: 45,
    css: false,
  },
];

const LEGACY_TOKENS = ["#f5f1e8", "#14161a", "#366b9a", "#2f5d62", "#a97f2b", "宣纸", "夜航", "砚田"];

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

function maxCssLineDeclarations(src) {
  let worst = 0;
  let worstLine = "";
  for (const line of src.split(/\r?\n/)) {
    const count = (line.match(/:[^;{}]+;/g) || []).length;
    if (count > worst) {
      worst = count;
      worstLine = line.trim().slice(0, 120);
    }
  }
  return { worst, worstLine };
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

try {
  /* ---------------- 1. 镜像壳删除 ---------------- */
  assert.equal(
    fs.existsSync(abs("src/yanfield/components/settings/backup-settings-panel.tsx")),
    false,
    "backup-settings-panel.tsx 镜像壳必须保持删除，备份面板为单文件实现",
  );
  assert.ok(fs.existsSync(abs("src/yanfield/components/settings/BackupSection.tsx")), "BackupSection.tsx 必须存在");
  console.log("[remediation-3a] backup-settings-panel mirror removed passed");

  /* ---------------- 2. 红线源码扫描 ---------------- */
  for (const gate of GATES) {
    const src = readUtf8Strict(gate.file);
    if (gate.css) {
      const decl = maxCssLineDeclarations(src);
      assert.ok(
        decl.worst <= 3,
        `${gate.file} 存在同行拼行压缩：单行 ${decl.worst} 条声明（上限 3）：${decl.worstLine}`,
      );
    } else {
      assert.equal(countSameLineImports(src), 0, `${gate.file} 不得出现同一行 \`; import\``);
      assert.deepEqual(findManualAliases(src), [], `${gate.file} 不得使用人工 \`import { a as b }\` 别名`);
    }
  }
  for (const target of [
    "src/yanfield/components/settings/BackupSection.tsx",
    "src/yanfield/components/ai/use-ai-panel-state.ts",
    "src/yanfield/components/editor/use-chapter-save.ts",
    "mobile/src/main.tsx",
  ]) {
    const src = readUtf8Strict(target);
    assert.equal(/;import\s/.test(src), false, `${target} 不得出现压缩后的 ;import`);
  }
  assert.ok(
    readUtf8Strict("src/yanfield/components/settings/BackupSection.tsx").includes('/filename="([^"]+)"/'),
    "BackupSection 必须按 RFC 6266 匹配双引号 filename（不得退回单引号导致下载文件名回退）",
  );
  assert.ok(
    readUtf8Strict("src/yanfield/app/globals.css").includes("transition-property: var(--yf-overlay-transition"),
    "globals.css 的浮层过渡必须拆分为独立 transition-property/duration/timing-function",
  );
  console.log("[remediation-3a] red-line source checks passed (no inline ;import, no manual alias, strict UTF-8, CSS lines <=3 declarations)");

  /* ---------------- 3. 设计语言门禁 ---------------- */
  {
    const globals = readUtf8Strict("src/yanfield/app/globals.css");
    for (const required of ["--ys-canvas", "--ys-accent", "oklch("]) {
      assert.ok(globals.includes(required), `globals.css 必须使用新设计令牌 ${required}`);
    }
    for (const legacy of LEGACY_TOKENS) {
      assert.equal(globals.includes(legacy), false, `globals.css 不得残留旧设计语言：${legacy}`);
    }
    const appCss = readUtf8Strict("client/app.css");
    for (const legacy of LEGACY_TOKENS) {
      assert.equal(appCss.includes(legacy), false, `client/app.css 不得残留旧设计语言：${legacy}`);
    }
    assert.ok(globals.includes("--ys-font-ui:"), "globals.css 必须声明 UI 字体栈");
    const fontLine = globals.slice(globals.indexOf("--ys-font-ui:"), globals.indexOf("--ys-font-serif:"));
    assert.ok(fontLine.indexOf("PingFang SC") >= 0, "字体栈应包含 PingFang SC");
    assert.ok(
      fontLine.indexOf("PingFang SC") < fontLine.indexOf("Microsoft YaHei UI"),
      "PingFang SC / 现代中文字体应排在 Microsoft YaHei UI 之前",
    );
  }
  console.log("[remediation-3a] design language gate passed (oklch tokens, no legacy palette or metaphors)");

  /* ---------------- 4. Fail-Closed 量化门禁 ---------------- */
  for (const gate of GATES) {
    const currentSource = readUtf8Strict(gate.file);
    const baselineSource = readBaseline(gate.base);
    assert.ok(baselineSource.length > 0, `基线 ${gate.base} 不得为空`);

    const currentTokens = tokens(currentSource);
    const baselineTokens = tokens(baselineSource);
    const coverage = windowCoverage(currentTokens, baselineTokens);
    const run = longestRun(currentTokens, baselineTokens);

    if (gate.tokenGate !== null) {
      const tokenRatio = sequenceRatio(currentTokens, baselineTokens);
      assert.ok(
        tokenRatio < gate.tokenGate,
        `${gate.file} Token 序列相似度 ${tokenRatio.toFixed(4)} 必须 < ${gate.tokenGate}`,
      );
      console.log(
        `[remediation-3a] gate ${gate.file} (vs ${gate.base}): token=${tokenRatio.toFixed(4)}<${gate.tokenGate} win32=${(coverage.ratio * 100).toFixed(2)}%<${(gate.windowGate * 100).toFixed(0)}% longest=${run}<${gate.runGate}`,
      );
    } else {
      console.log(
        `[remediation-3a] gate ${gate.file} (vs ${gate.base}): win32=${(coverage.ratio * 100).toFixed(2)}%<${(gate.windowGate * 100).toFixed(0)}% longest=${run}<${gate.runGate}`,
      );
    }
    assert.ok(
      coverage.ratio < gate.windowGate,
      `${gate.file} 32-token 覆盖率 ${(coverage.ratio * 100).toFixed(2)}% 必须 < ${(gate.windowGate * 100).toFixed(0)}%`,
    );
    assert.ok(run < gate.runGate, `${gate.file} 最长相同 token 连串 ${run} 必须 < ${gate.runGate}`);
  }

  /* ---------------- 5. 构建后的样式产物 ---------------- */
  {
    const stylesRel = "client/styles.generated.css";
    assert.ok(fs.existsSync(abs(stylesRel)), `构建产物缺失：${stylesRel}（请先执行构建）`);
    const styles = readUtf8Strict(stylesRel);
    assert.ok(styles.includes("--ys-canvas"), "styles.generated.css 必须包含 --ys-canvas");
    assert.ok(styles.includes("oklch"), "styles.generated.css 必须包含 oklch 设计令牌");
    for (const legacy of ["#f5f1e8", "#14161a", "#366b9a", "#2f5d62", "#a97f2b"]) {
      assert.equal(styles.includes(legacy), false, `styles.generated.css 不得残留旧色值 ${legacy}`);
    }
  }
  console.log("[remediation-3a] generated stylesheet carries --ys-canvas and oklch tokens");

  console.log("[remediation-3a] ALL CHECKS PASSED");
} catch (error) {
  console.error("[remediation-3a] FAILED:", error);
  process.exitCode = 1;
}
