/**
 * 阶段 4b-2 静态与量化回归：
 *  1. EditorialOptionsPopover / AgentReview 红线与契约防退化（UTF-8、导入规范、旧词旧色、
 *     Shadow DOM 红线、导航/定位/清理关键结构、业务语义保留）；
 *  2. 洁净室量化：对比 082a52c7 上游 ModelPicker.tsx、kit.tsx 与 AgentReview 同路径基线，
 *     复算 Token 相似度、32-Token 覆盖率、最长连串，并对重构逻辑区域单独复算 longest；
 *  3. 4b2 两项测试在 package.json 的登记检查。
 *
 * 指标口径与 4b-1 完全一致，不修改算法/基线/阈值。
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const abs = (rel) => path.join(root, rel);
const BASELINE = "082a52c77f3d04d55155511672794895077ad4d3";
const TOKEN_RE = /[A-Za-z_$][A-Za-z0-9_$]*|[0-9]+|[^\s]/g;
const LEGACY_WORDS = ["宣纸", "夜航", "砚田", "潮信", "周晚", "陈伯", "小满", "顾衡", "DeepSeek Harness", "DSH", "ZzimaR", "PolyForm"];
const LEGACY_COLORS = ["#f5f1e8", "#14161a", "#366b9a", "#2f5d62", "#a97f2b"];

function readUtf8Strict(rel) {
  const raw = fs.readFileSync(abs(rel));
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(raw);
  } catch {
    assert.fail(`${rel} 不是合法 UTF-8`);
  }
  assert.equal(text.includes("\uFFFD"), false, `${rel} 含 Unicode 替换字符`);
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
    assert.fail(`Fail-Closed：无法读取基线 ${BASELINE}:${rel} —— ${detail}`);
  }
}

function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1 ");
}

function tokens(src) {
  return stripComments(src).match(TOKEN_RE) ?? [];
}

function sequenceRatio(left, right) {
  const dictionary = new Map();
  const encode = (list) => list.map((token) => {
    let id = dictionary.get(token);
    if (id === undefined) {
      id = dictionary.size;
      dictionary.set(token, id);
    }
    return id;
  });
  const a = encode(left);
  const b = encode(right);
  const stack = [[0, a.length, 0, b.length]];
  let matched = 0;
  let longest = 0;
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
    let prev = new Int32Array(span);
    let next = new Int32Array(span);
    let touched = [];
    let bi = alo;
    let bj = blo;
    let bs = 0;
    for (let i = alo; i < ahi; i += 1) {
      const hits = positions.get(a[i]);
      if (hits) {
        const written = [];
        for (const j of hits) {
          const p = j - blo + 1;
          const len = prev[p - 1] + 1;
          next[p] = len;
          written.push(p);
          if (len > bs) {
            bs = len;
            bi = i - len + 1;
            bj = j - len + 1;
          }
        }
        for (const p of touched) prev[p] = 0;
        const swap = prev;
        prev = next;
        next = swap;
        touched = written;
      } else {
        for (const p of touched) prev[p] = 0;
        touched = [];
      }
    }
    if (bs > 0) {
      matched += bs;
      if (bs > longest) longest = bs;
      stack.push([alo, bi, blo, bj]);
      stack.push([bi + bs, ahi, bj + bs, bhi]);
    }
  }
  return { ratio: (2 * matched) / (a.length + b.length), longest, tokens: a.length };
}

function windowCoverage(current, base, width = 32) {
  const set = new Set();
  for (let i = 0; i + width <= base.length; i += 1) set.add(base.slice(i, i + width).join("\u0001"));
  const total = Math.max(0, current.length - width + 1);
  if (total === 0) return 0;
  let hit = 0;
  for (let i = 0; i < total; i += 1) {
    if (set.has(current.slice(i, i + width).join("\u0001"))) hit += 1;
  }
  return hit / total;
}

/* ------------------------------ 红线检查 ------------------------------ */

const PROD_FILES = [
  "src/yanfield/components/ai/EditorialOptionsPopover.tsx",
  "src/yanfield/components/editor/AgentReview.tsx",
];

for (const rel of PROD_FILES) {
  const src = readUtf8Strict(rel);
  assert.equal(src.split(/\r?\n/).filter((line) => /;\s*import\b/.test(line)).length, 0, `${rel} 不得出现同行 ; import`);
  assert.equal(/;import\s/.test(src), false, `${rel} 不得出现 ;import`);
  for (const match of src.matchAll(/import\s+(?:type\s+)?\{([\s\S]*?)\}\s+from\b/g)) {
    for (const part of match[1].split(",")) {
      assert.equal(/\bas\b/.test(part.trim()), false, `${rel} 不得使用人工 import 别名：${part.trim()}`);
    }
  }
  for (const word of LEGACY_WORDS) assert.equal(src.includes(word), false, `${rel} 残留旧词：${word}`);
  for (const color of LEGACY_COLORS) assert.equal(src.toLowerCase().includes(color), false, `${rel} 残留旧色：${color}`);
}

const editorialSrc = readUtf8Strict("src/yanfield/components/ai/EditorialOptionsPopover.tsx");
for (const token of [
  "export interface EditorialOptionsPopoverProps",
  "yanfieldPanelBounds",
  "yanfieldPortal",
  "useOverlayMotion",
  "isInsideComposedPath",
  "visualViewport",
  "ResizeObserver",
  "cancelAnimationFrame",
  "observer?.disconnect()",
  "removeEventListener",
]) {
  assert.ok(editorialSrc.includes(token), `EditorialOptionsPopover 缺少关键结构：${token}`);
}
for (const label of ["编审选项", "节拍规划", "自动自检", "允许 MCP", "本书编审铁律…", "编审 · {count}"]) {
  assert.ok(editorialSrc.includes(label), `EditorialOptionsPopover 必须保留 i18n 原文：${label}`);
}
assert.ok(editorialSrc.includes("aria-haspopup=\"dialog\""), "必须保留触发按钮 ARIA");
assert.ok(editorialSrc.includes("aria-expanded"), "必须保留展开状态 ARIA");
assert.ok(editorialSrc.includes("role=\"dialog\""), "浮层必须保留 dialog role");
assert.ok(editorialSrc.includes("confirm-discard-disabled") === false);
assert.ok(editorialSrc.includes("if (disabled) setExpanded(false)"), "进入 disabled 必须关闭已打开浮层");
assert.ok(editorialSrc.includes("operableRef"), "必须使用交互许可令牌阻止退出动画期间旧操作");
assert.ok(editorialSrc.includes("disabled={disabled}"), "禁用状态必须透传内部控件");
assert.ok(editorialSrc.includes("collapse()"), "关闭必须同步撤销旧操作许可");
assert.equal(/onEnableBeatPlanChange\(!/.test(editorialSrc), false, "不得绕过控制器直接反转状态");
assert.ok(editorialSrc.includes("onEnableBeatPlanChange") && editorialSrc.includes("onEnableCriticChange") && editorialSrc.includes("onAllowMcpChange"), "三个受控回调必须保留");
assert.ok(editorialSrc.includes("onOpenPlaybook"), "本书编审铁律入口必须保留");

const reviewSrc = readUtf8Strict("src/yanfield/components/editor/AgentReview.tsx");
for (const token of [
  "composedPath()",
  "data-testid=\"agent-inline-review\"",
  "data-testid=\"agent-touch-confirm-bar\"",
  "data-touch-mode",
  "[data-markup-toolbar]",
  "type StopAnchor",
  "unitNavIndex",
  "manualNavIndex",
  "navEntries",
  "data-review-stop",
  "data-change-index",
  "[data-prose-scroll]",
  "prefers-reduced-motion",
  "getBoundingClientRect",
  "ResizeObserver",
  "cancelAnimationFrame",
  "removeEventListener",
]) {
  assert.ok(reviewSrc.includes(token), `AgentReview 缺少关键结构：${token}`);
}
assert.equal(reviewSrc.includes("e.target.closest(\"[data-markup-toolbar]\")"), false, "AgentReview 不得退回被 shadow 边界重定向的 e.target.closest");
for (const business of [
  "acceptWholeUnit",
  "applyUnitCustomText",
  "buildUnifiedReviewCommit",
  "commitAgent",
  "findLockViolations",
  "resolveManualBlock",
  "applyTouchIntent",
  "TouchMarkupSheet",
  "MarkupUndoBubble",
  "removeMarkupOp",
]) {
  assert.ok(reviewSrc.includes(business), `AgentReview 业务语义依赖不得丢失：${business}`);
}
assert.ok(reviewSrc.includes("patchHitsUnit"), "patchIndex 必须匹配真实修订");
assert.ok(reviewSrc.includes("patchAssociations"), "补丁必须经统一关联映射到修订单元");
assert.ok(reviewSrc.includes("patch.paragraphIndex"), "补丁关联必须使用 paragraphIndex");
assert.ok(reviewSrc.includes("table.sectionBlocks[paragraphIndex - 1]"), "paragraphIndex 必须对应真实正文段落");
assert.ok(reviewSrc.includes("hits.length === 1 ? hits[0] : null"), "补丁存在歧义或无匹配时不得静默误关联");
assert.ok(reviewSrc.includes("patchesForUnit"), "reason 与 origin 必须共用统一补丁归属结果");
assert.ok(reviewSrc.includes("const target = patchAssociations[patchNumber]"), "focus 必须使用补丁关联结果定位");
assert.ok(reviewSrc.includes("navigationByScope"), "每个审阅 scope 必须建立完整导航条目");
assert.ok(reviewSrc.includes("summarizeManualEdits(sectionBlocks"), "非当前章节的手动批改也必须计入全局导航");
assert.ok(reviewSrc.includes("stopKey"), "导航位置必须用稳定停靠键抵抗手动批改插入/还原");
assert.ok(reviewSrc.includes("barRect.bottom - scrollerRect.top"), "滚动偏移必须基于工具栏与滚动容器真实矩形");
assert.ok(reviewSrc.includes("upperBound"), "滚动必须按容器最大滚动范围钳制");
assert.ok(reviewSrc.includes("scrollTicketRef"), "连续跳转与观察器回调必须按统一序列防止旧帧污染");
assert.ok(reviewSrc.includes("scrollRequestRef"), "显式定位请求与普通导航重排必须区分");
assert.ok(reviewSrc.includes("readLayoutGeometry"), "必须按真实容器/工具栏几何变化判断是否重对齐");
assert.ok(reviewSrc.includes("MutationObserver"), "几何变化需覆盖祖先样式变化（安全区/容器宽）");
assert.ok(reviewSrc.includes("editingRef.current"), "手动编辑期间必须保护当前编辑位置");
assert.ok(reviewSrc.includes("patchMergedFlags[index] === false"), "显式未合入补丁不得参与关联");
assert.ok(reviewSrc.includes("patches.map((patch, index) => resolve(patch, index))"), "补丁关联必须保留原始 patchIndex，不得过滤数组");
assert.ok(reviewSrc.includes("manualEditorByScope"), "未完成手动编辑必须按 scope 归属保存");
assert.ok(reviewSrc.includes("inlineEditorByScope"), "AI 微调草稿必须按 scope 归属保存");
assert.ok(reviewSrc.includes("applyManualEditor"), "导航与提交必须复用 scope 草稿归属计算");
assert.ok(reviewSrc.includes("manualOwner.scopeKey !== submitScopeKey"), "提交前必须再次校验编辑归属");
assert.ok(reviewSrc.includes("selectionPopupByScope"), "划词浮层不得跨章节复用");
assert.ok(reviewSrc.includes("touchSheetByScope"), "触屏批改抽屉不得跨章节复用");
assert.ok(reviewSrc.includes("undoConfirm?.scopeKey === scopeKey"), "撤销确认必须校验当前 scope");
assert.ok(reviewSrc.includes("otherScopeEdits"), "必须检测其他章节的未提交编辑");
assert.ok(reviewSrc.includes("crossScopeGuard"), "其他章节存在未提交编辑时必须提交前确认");
assert.ok(reviewSrc.includes("data-testid=\"agent-cross-scope-guard\""), "提交前确认面板必须可识别");
assert.ok(reviewSrc.includes("change.id !== changeId"), "仅在不会结束本轮审阅时才允许保留其他章节编辑");
assert.ok(reviewSrc.includes("clearScopeEdits"), "已提交章节必须清除自身临时草稿");
assert.ok(reviewSrc.includes("keepOthers"), "必须支持保留其他章节编辑并继续本轮审阅");
assert.ok(reviewSrc.includes("applySuccessCleanup"), "草稿清理必须延后到对应请求成功之后");
assert.ok(reviewSrc.includes("discardOthers"), "放弃其他章节编辑必须按用户确认范围在成功后清理");
assert.ok(reviewSrc.includes("resolveSubmitMode"), "确认时必须按当前审阅状态重新计算提交模式");
assert.ok(reviewSrc.includes("confirmCrossScopeGuard"), "确认面板必须经统一确认入口校验时效");
assert.ok(reviewSrc.includes("editRevisionRef"), "编辑或审阅选择变化必须撤销过期确认");
assert.equal(reviewSrc.includes("卸载组件"), false, "不得向用户展示内部技术术语");
assert.ok(reviewSrc.includes("if (busyRef.current) return;"), "在途期间必须用同步 busyRef 阻止产生新编辑");

/* ------------------------------ 量化门禁 ------------------------------ */

function metricsFor(currentRel, baselineRel) {
  const current = tokens(readUtf8Strict(currentRel));
  const baseline = tokens(readBaseline(baselineRel));
  const similarity = sequenceRatio(current, baseline);
  return {
    tokens: current.length,
    baselineTokens: baseline.length,
    tokenSim: similarity.ratio,
    win32: windowCoverage(current, baseline),
    longest: similarity.longest,
  };
}

const editorialVsPicker = metricsFor(
  "src/yanfield/components/ai/EditorialOptionsPopover.tsx",
  "src/yanfield/components/ai/ModelPicker.tsx",
);
assert.ok(editorialVsPicker.tokenSim < 0.25, `Editorial vs ModelPicker tokenSim ${editorialVsPicker.tokenSim.toFixed(4)} 必须 < 0.25`);
assert.ok(editorialVsPicker.win32 < 0.05, `Editorial vs ModelPicker win32 ${(editorialVsPicker.win32 * 100).toFixed(2)}% 必须 < 5%`);
assert.ok(editorialVsPicker.longest < 60, `Editorial vs ModelPicker longest ${editorialVsPicker.longest} 必须 < 60`);
assert.ok(editorialVsPicker.longest < 45, `Editorial 重构逻辑 longest ${editorialVsPicker.longest} 必须严格 < 45`);

const editorialVsKit = metricsFor(
  "src/yanfield/components/ai/EditorialOptionsPopover.tsx",
  "src/yanfield/components/ui/kit.tsx",
);
assert.ok(editorialVsKit.tokenSim < 0.25, `Editorial vs kit tokenSim ${editorialVsKit.tokenSim.toFixed(4)} 必须 < 0.25`);
assert.ok(editorialVsKit.win32 < 0.05, `Editorial vs kit win32 ${(editorialVsKit.win32 * 100).toFixed(2)}% 必须 < 5%`);
assert.ok(editorialVsKit.longest < 45, `Editorial vs kit longest ${editorialVsKit.longest} 必须严格 < 45`);

const reviewMetrics = metricsFor(
  "src/yanfield/components/editor/AgentReview.tsx",
  "src/yanfield/components/editor/AgentReview.tsx",
);
assert.ok(reviewMetrics.tokenSim < 0.32, `AgentReview tokenSim ${reviewMetrics.tokenSim.toFixed(4)} 必须 < 0.32`);
assert.ok(reviewMetrics.win32 < 0.03, `AgentReview win32 ${(reviewMetrics.win32 * 100).toFixed(2)}% 必须 < 3%`);
assert.ok(reviewMetrics.longest < 150, `AgentReview longest ${reviewMetrics.longest} 必须 < 150`);

const reviewLines = reviewSrc.split(/\r?\n/);
const regionStart = reviewLines.findIndex((line) => line.includes("type StopAnchor"));
const regionEnd = reviewLines.findIndex((line) => line.includes("const startInlineEdit"));
assert.ok(regionStart > 0 && regionEnd > regionStart, "应能定位 AgentReview 重构逻辑区域");
const regionTokens = tokens(reviewLines.slice(regionStart, regionEnd).join("\n"));
const baseReviewTokens = tokens(readBaseline("src/yanfield/components/editor/AgentReview.tsx"));
const regionLongest = sequenceRatio(regionTokens, baseReviewTokens).longest;
assert.ok(regionLongest < 45, `AgentReview 导航/定位/滚动重构逻辑 longest ${regionLongest} 必须严格 < 45`);
const patchRegionStart = reviewLines.findIndex((line) => line.includes("const patchAssociations"));
const patchRegionEnd = reviewLines.findIndex((line) => line.includes("const locksApi"));
assert.ok(patchRegionStart > 0 && patchRegionEnd > patchRegionStart, "应能定位 AgentReview 补丁关联与 focus 定位区域");
const patchRegionTokens = tokens(reviewLines.slice(patchRegionStart, patchRegionEnd).join("\n"));
const patchLongest = sequenceRatio(patchRegionTokens, baseReviewTokens).longest;
assert.ok(patchLongest < 45, `AgentReview 补丁关联与 focus 定位逻辑 longest ${patchLongest} 必须严格 < 45`);

/* ------------------------------ 测试登记 ------------------------------ */

const pkg = JSON.parse(readUtf8Strict("package.json"));
assert.ok(pkg.scripts["test:audit"].includes("scripts/audit-remediation-4b2.test.mjs"), "4b2 静态回归必须登记 test:audit");
assert.ok(pkg.scripts["test:e2e:ui"].includes("scripts/audit-remediation-4b2-ui.test.mjs"), "4b2 浏览器回归必须登记 test:e2e:ui");
assert.ok(fs.existsSync(abs("scripts/audit-remediation-4b2-ui.test.mjs")), "4b2 UI 测试文件必须存在");

console.log(
  `[remediation-4b2] Editorial vs ModelPicker: tokens=${editorialVsPicker.tokens} tokenSim=${editorialVsPicker.tokenSim.toFixed(4)} win32=${(editorialVsPicker.win32 * 100).toFixed(2)}% longest=${editorialVsPicker.longest}`,
);
console.log(
  `[remediation-4b2] Editorial vs kit: tokens=${editorialVsKit.tokens} tokenSim=${editorialVsKit.tokenSim.toFixed(4)} win32=${(editorialVsKit.win32 * 100).toFixed(2)}% longest=${editorialVsKit.longest}`,
);
console.log(
  `[remediation-4b2] AgentReview: tokens=${reviewMetrics.tokens} tokenSim=${reviewMetrics.tokenSim.toFixed(4)} win32=${(reviewMetrics.win32 * 100).toFixed(2)}% longest=${reviewMetrics.longest} | refactoredLogic longest=${regionLongest} | patchFocusLongest=${patchLongest}`,
);
console.log("[remediation-4b2] red-line, business contracts, registration and quantitative gates passed");
