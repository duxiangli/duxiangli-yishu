/**
 * 洁净室 Phase CR-4a 契约测试（test-first）：锁定 lib/diff/blocks.ts 与 lib/editor/** 22 个模块。
 *
 * G1 块级 diff：splitBlocks / rebuildBlockHtml（内联标签、空白保留、HTML 实体）、
 *    diffInline、diffBlocks（增/删/改/混合、Myers 与 DP 回退）、applyBlockDiff（逐块接受、
 *    overrides、manualBlockOverrides / manualInsertAfter、幂等与无损）。
 * G2 编辑器纯工具：find、save-queue、draft-recovery、codex-order、world-tree、normalize、
 *    reorder、hand-off、agent-review、settings、types、events。
 * G3 React Context / Hooks 契约：bridge / navigation / hooks 导出完整性、SSR 安全渲染、
 *    纯 helper 行为、浏览器边界（22 文件不得引入 node:*）。
 *
 * 纯 node:assert + esbuild 打包，零外网、零 DOM。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const abs = (rel) => path.join(root, rel);
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-cr4a-"));
const outFile = path.join(tmpDir, "bundle.mjs");

/* ------------------------------ 打包 ------------------------------ */

const moduleMap = [
  ["blocks", "src/yanfield/lib/diff/blocks.ts"],
  ["editorTypes", "src/yanfield/lib/editor/types.ts"],
  ["settings", "src/yanfield/lib/editor/settings.ts"],
  ["find", "src/yanfield/lib/editor/find.ts"],
  ["findHighlight", "src/yanfield/lib/editor/find-highlight.ts"],
  ["handOff", "src/yanfield/lib/editor/hand-off.ts"],
  ["agentReview", "src/yanfield/lib/editor/agent-review.ts"],
  ["draftRecovery", "src/yanfield/lib/editor/draft-recovery.ts"],
  ["events", "src/yanfield/lib/editor/events.ts"],
  ["inactiveSelection", "src/yanfield/lib/editor/inactive-selection.ts"],
  ["saveQueue", "src/yanfield/lib/editor/save-queue.ts"],
  ["codexOrder", "src/yanfield/lib/editor/codex-order.ts"],
  ["normalize", "src/yanfield/lib/editor/normalize.ts"],
  ["worldTree", "src/yanfield/lib/editor/world-tree.ts"],
  ["reorder", "src/yanfield/lib/editor/reorder.ts"],
  ["selectionReference", "src/yanfield/lib/editor/selection-reference.ts"],
  ["bridge", "src/yanfield/lib/editor/bridge.tsx"],
  ["navigation", "src/yanfield/lib/editor/navigation.tsx"],
  ["useChapterContent", "src/yanfield/lib/editor/useChapterContent.ts"],
  ["useEditorBridgeValue", "src/yanfield/lib/editor/useEditorBridgeValue.ts"],
  ["useNovelTree", "src/yanfield/lib/editor/useNovelTree.ts"],
  ["useChapterDraft", "src/yanfield/lib/editor/useChapterDraft.ts"],
];

const entrySource = [
  ...moduleMap.map(([name, rel]) => `export * as ${name} from "./${rel}";`),
  `export * as React from "react";`,
  `export { renderToString } from "react-dom/server";`,
].join("\n");

await esbuild.build({
  stdin: { contents: entrySource, resolveDir: root, loader: "tsx", sourcefile: "cr4a-entry.tsx" },
  outfile: outFile,
  bundle: true,
  platform: "node",
  format: "esm",
  jsx: "automatic",
  target: "node22",
  external: ["node:sqlite"],
  alias: {
    "@": abs("src/yanfield"),
    "next/server": abs("src/shims/next-server.ts"),
  },
  plugins: [{
    name: "root-package-json",
    setup(build) {
      build.onResolve({ filter: /^@\/package\.json$/ }, () => ({ path: abs("package.json") }));
    },
  }],
  banner: {
    js: "import { createRequire as __yfCreateRequire } from \"node:module\"; const require = __yfCreateRequire(import.meta.url);",
  },
  logLevel: "silent",
});

const mod = await import(pathToFileURL(outFile).href);
const {
  blocks, editorTypes: editorTypeMod, settings, find, findHighlight, handOff,
  agentReview, draftRecovery, events, inactiveSelection, saveQueue, codexOrder,
  normalize, worldTree, reorder, selectionReference, bridge, navigation,
  useChapterContent, useEditorBridgeValue, useNovelTree, useChapterDraft,
  React, renderToString,
} = mod;

/* ================================================================
 * G1. lib/diff/blocks.ts
 * ================================================================ */
{
  const { splitBlocks, rebuildBlockHtml, diffInline, diffBlocks, applyBlockDiff } = blocks;

  /* ---- splitBlocks ---- */
  assert.deepEqual(splitBlocks(""), []);
  assert.deepEqual(splitBlocks("   \n\t "), []);
  assert.deepEqual(splitBlocks(null), [], "null 输入按空正文处理");

  const chapter = [
    "<h2>第二章 码头</h2>",
    "\n\n<p>第一段：江风如刀，<em>灯火</em>摇晃。</p>",
    "\n<blockquote>第三段：说书人拍板。</blockquote>",
  ].join("");
  const chapterBlocks = splitBlocks(chapter);
  assert.equal(chapterBlocks.length, 3, "顶层标签拆成 3 块");
  assert.equal(chapterBlocks[0].html, "<h2>第二章 码头</h2>");
  assert.equal(chapterBlocks[0].text, "第二章 码头");
  assert.equal(chapterBlocks[1].html, "\n\n<p>第一段：江风如刀，<em>灯火</em>摇晃。</p>");
  assert.equal(chapterBlocks[1].text, "\n\n第一段：江风如刀，灯火摇晃。");
  assert.equal(chapterBlocks[2].html, "\n<blockquote>第三段：说书人拍板。</blockquote>");
  assert.equal(chapterBlocks[2].text, "\n第三段：说书人拍板。");
  for (const block of chapterBlocks) {
    assert.match(block.id, /^b\d+_[a-z0-9]+$/, "块 id 稳定形如 b<index>_<hash>");
  }
  assert.deepEqual(
    splitBlocks(chapter).map((block) => block.id),
    chapterBlocks.map((block) => block.id),
    "同输入拆分幂等",
  );

  // 嵌套列表为一个顶层块，列表项间文本带换行
  const listBlocks = splitBlocks("<ul><li>甲</li><li>乙</li></ul>");
  assert.equal(listBlocks.length, 1);
  assert.equal(listBlocks[0].text, "甲\n乙");
  assert.equal(listBlocks[0].html, "<ul><li>甲</li><li>乙</li></ul>");

  // 空元素（br / img）不破坏嵌套；HTML 实体解码；注释不撕裂块
  const voidBlocks = splitBlocks('<p>甲<br>乙<img src="x.png">丙<!-- 注 -->丁</p>\n<p>戊</p>');
  assert.equal(voidBlocks.length, 2);
  assert.equal(voidBlocks[0].text, "甲\n乙丙丁");
  assert.equal(voidBlocks[1].html, "\n<p>戊</p>");
  assert.equal(voidBlocks[1].text, "\n戊");

  const entityBlocks = splitBlocks("<p>a &amp; b &lt;c&gt; &quot;d&quot; &nbsp; &#39;e&#39;</p>");
  assert.equal(entityBlocks.length, 1);
  assert.equal(entityBlocks[0].text, "a & b <c> \"d\"   'e'");

  // 首个标签前的裸文本独立成块
  const leadText = splitBlocks("前言<p>甲</p>");
  assert.equal(leadText.length, 2);
  assert.equal(leadText[0].html, "前言");
  assert.equal(leadText[0].text, "前言");
  assert.equal(leadText[1].html, "<p>甲</p>");

  /* ---- rebuildBlockHtml ---- */
  assert.equal(rebuildBlockHtml("<p>旧文</p>", "新文"), "<p>新文</p>");
  assert.equal(
    rebuildBlockHtml('\n\n<h2 class="chapter">旧标题</h2>', "新标题"),
    '\n\n<h2 class="chapter">新标题</h2>',
    "保留块前导空白、标签与属性",
  );
  assert.equal(
    rebuildBlockHtml("<p>甲 &amp; 乙</p>", "丙 & 丁 < 戊 > 己"),
    "<p>丙 &amp; 丁 &lt; 戊 &gt; 己</p>",
    "文本中的 & < > 转义",
  );
  assert.equal(
    rebuildBlockHtml("<p>旧<em>强调</em>文本</p>", "纯文本"),
    "<p>纯文本</p>",
    "含内联标签时保守回退为纯段落",
  );
  assert.equal(
    rebuildBlockHtml("\n<p>带<strong>结构</strong>的块</p>", "改写"),
    "\n<p>改写</p>",
    "保守回退仍保留前导空白",
  );
  assert.equal(
    rebuildBlockHtml("\n<p>旧</p>", "\n新"),
    "\n<p>新</p>",
    "nextText 自带前导空白时剥离，不得塞进标签内部",
  );
  assert.equal(rebuildBlockHtml("裸文本", "新文本"), "<p>新文本</p>", "无标签包裹回退为段落");
  assert.equal(rebuildBlockHtml("裸文本\n", "新文本"), "<p>新文本</p>\n", "无标签回退保留尾部空白");
  assert.equal(
    rebuildBlockHtml('<p data-x="1">旧</p>\n', "新"),
    '<p data-x="1">新</p>\n',
    "保留尾部空白与属性",
  );
  assert.equal(
    rebuildBlockHtml("<blockquote>旧</blockquote>", "新"),
    "<blockquote>新</blockquote>",
    "保留 blockquote 等非 p 顶层标签",
  );

  /* ---- diffInline ---- */
  assert.deepEqual(diffInline("", ""), []);
  assert.deepEqual(diffInline("相同", "相同"), [{ type: "same", text: "相同" }]);
  assert.deepEqual(diffInline("腕口粗", "杯口粗"), [
    { type: "del", text: "腕" },
    { type: "add", text: "杯" },
    { type: "same", text: "口粗" },
  ]);
  assert.deepEqual(diffInline("甲乙", "甲乙丙丁"), [
    { type: "same", text: "甲乙" },
    { type: "add", text: "丙丁" },
  ]);
  assert.deepEqual(diffInline("甲乙丙丁", "甲乙"), [
    { type: "same", text: "甲乙" },
    { type: "del", text: "丙丁" },
  ]);

  // 超长互异中段走 del+add 回退路径（aMid * bMid > 60000）
  const longA = "甲".repeat(260);
  const longB = "乙".repeat(260);
  const huge = diffInline(longA, longB);
  assert.equal(huge.length, 2);
  assert.deepEqual(huge, [
    { type: "del", text: longA },
    { type: "add", text: longB },
  ]);

  // 性质：重建原文/新文、相邻同类型合并
  const beforeText = "腕口粗的毛竹竟然当场被巨力压成两截！";
  const afterText = "杯口粗的竹竿当场被压断了。";
  const inline = diffInline(beforeText, afterText);
  assert.equal(
    inline.filter((part) => part.type !== "add").map((part) => part.text).join(""),
    beforeText,
  );
  assert.equal(
    inline.filter((part) => part.type !== "del").map((part) => part.text).join(""),
    afterText,
  );
  assert.ok(inline.every((part, i) => i === 0 || part.type !== inline[i - 1].type), "相邻同类型必须合并");
  assert.ok(inline.every((part) => part.text.length > 0), "不产出空片段");

  /* ---- diffBlocks ---- */
  assert.deepEqual(diffBlocks("<p>同</p>", "<p>同</p>"), {
    items: [],
    added: 0,
    removed: 0,
    changed: 0,
  });

  const b1 = "<p>第一段</p>\n<p>第二段</p>";
  const a1 = "<p>第一段</p>\n<p>第二段改</p>";
  const d1 = diffBlocks(b1, a1);
  assert.equal(d1.changed, 1);
  assert.equal(d1.added, 0);
  assert.equal(d1.removed, 0);
  assert.equal(d1.items.length, 1);
  const changedItem = d1.items[0];
  assert.equal(changedItem.type, "changed");
  assert.equal(changedItem.id, splitBlocks(b1)[1].id);
  assert.equal(changedItem.before, "\n<p>第二段</p>");
  assert.equal(changedItem.after, "\n<p>第二段改</p>");
  assert.equal(changedItem.beforeText, "\n第二段");
  assert.equal(changedItem.afterText, "\n第二段改");
  assert.equal(changedItem.anchorId, splitBlocks(b1)[0].id, "changed 锚点为其前一已匹配块");
  assert.ok(Array.isArray(changedItem.inline) && changedItem.inline.length > 0);

  // 纯新增：锚定到最后一个已匹配块之后
  const b2 = "<p>甲</p>\n<p>乙</p>";
  const a2 = "<p>甲</p>\n<p>乙</p>\n<p>丙</p>";
  const d2 = diffBlocks(b2, a2);
  assert.equal(d2.added, 1);
  assert.equal(d2.changed, 0);
  assert.equal(d2.removed, 0);
  assert.equal(d2.items[0].type, "added");
  assert.equal(d2.items[0].after, "\n<p>丙</p>");
  assert.equal(d2.items[0].afterText, "\n丙");
  assert.equal(d2.items[0].anchorId, splitBlocks(b2)[1].id);
  assert.equal(d2.items[0].before, undefined);

  // 正文开头新增：anchorId 为 null
  const dStart = diffBlocks("<p>原一</p>", "<p>新零</p><p>原一</p>");
  assert.equal(dStart.added, 1);
  assert.equal(dStart.items[0].anchorId, null);
  assert.equal(dStart.items[0].afterText, "新零");

  // 删除：锚点到前一已匹配块
  const dDel = diffBlocks("<p>甲</p><p>乙</p><p>丙</p>", "<p>甲</p>");
  assert.equal(dDel.removed, 2);
  assert.equal(dDel.changed, 0);
  assert.equal(dDel.added, 0);
  assert.deepEqual(dDel.items.map((item) => item.type), ["removed", "removed"]);
  assert.deepEqual(dDel.items.map((item) => item.beforeText), ["乙", "丙"]);
  assert.equal(dDel.items[0].anchorId, splitBlocks("<p>甲</p><p>乙</p><p>丙</p>")[0].id);

  // 混合：改一笔 + 删一段
  const dMixed = diffBlocks("<p>甲</p><p>乙</p><p>丙</p>", "<p>甲</p><p>乙改</p>");
  assert.equal(dMixed.changed, 1);
  assert.equal(dMixed.removed, 1);
  assert.equal(dMixed.added, 0);
  assert.deepEqual(dMixed.items.map((item) => item.type), ["changed", "removed"]);
  assert.equal(dMixed.items[1].beforeText, "丙");
  assert.equal(
    dMixed.items.length,
    dMixed.changed + dMixed.removed + dMixed.added,
    "items 数量等于各类计数之和",
  );

  // 空正文 → 两段：全部为 added
  const dEmpty = diffBlocks("", "<p>第一</p><p>第二</p>");
  assert.equal(dEmpty.added, 2);
  assert.deepEqual(dEmpty.items.map((item) => item.type), ["added", "added"]);
  assert.ok(dEmpty.items.every((item) => item.anchorId === null));

  // 空白/换行差异也算 changed（文本严格比较）
  const dWs = diffBlocks("<p>甲</p>\n<p>乙</p>", "<p>甲</p>\n\n<p>乙</p>");
  assert.equal(dWs.changed, 1);
  assert.equal(dWs.items[0].beforeText, "\n乙");
  assert.equal(dWs.items[0].afterText, "\n\n乙");

  // 空文本块：只有 html 不同时仍视为变化（空块 <p></p> 与 <p></p> 相等）
  assert.equal(diffBlocks("<p></p><p>甲</p>", "<p></p><p>甲</p>").items.length, 0);

  // DP 回退分支：300 段全部改写，D > 256 且 (an+1)*(bm+1) <= 1e6
  const manyBefore = Array.from({ length: 300 }, (_, i) => `<p>旧${i}</p>`).join("");
  const manyAfter = Array.from({ length: 300 }, (_, i) => `<p>新${i}</p>`).join("");
  const dMany = diffBlocks(manyBefore, manyAfter);
  assert.equal(dMany.changed, 300);
  assert.equal(dMany.added, 0);
  assert.equal(dMany.removed, 0);
  assert.equal(dMany.items.length, 300);

  // 随机多次编辑：每个 items 都能被 applyBlockDiff 全接受后还原为 after
  const randomBefore = [
    "<h2>第一章 起</h2>",
    "\n<p>甲段原文。</p>",
    "\n<p>乙段原文。</p>",
    "<blockquote>丙段引文。</blockquote>",
    "\n<p>丁段原文。</p>",
  ].join("");
  const randomAfter = [
    "<h2>第一章 起</h2>",
    "\n<p>甲段原文。</p>",
    "\n<p>乙段改文。</p>",
    "\n<p>新增段。</p>",
    "<blockquote>丙段引文。</blockquote>",
    "\n<p>丁段原文。</p>",
    "\n<p>末尾新增。</p>",
  ].join("");
  const randomDiff = diffBlocks(randomBefore, randomAfter);
  assert.equal(
    applyBlockDiff(randomBefore, randomDiff, randomDiff.items.map((item) => item.id)),
    randomAfter,
    "全接受后应字节级还原新正文",
  );

  /* ---- applyBlockDiff ---- */
  const before = "<h2>标题</h2>\n<p>甲段</p>\n<p>乙段</p>";
  const after = "<h2>标题</h2>\n\n<p>甲段改</p>\n<p>乙段</p>\n<p>丙段</p>";
  const diff = diffBlocks(before, after);
  const changedId = diff.items.find((item) => item.type === "changed").id;
  const addedId = diff.items.find((item) => item.type === "added").id;

  // 全不接受：原文原样返回
  assert.equal(applyBlockDiff(before, diff, []), before);
  // 全接受：新文原样返回
  assert.equal(applyBlockDiff(before, diff, [changedId, addedId]), after);
  // 只接受改动段
  const onlyChanged = applyBlockDiff(before, diff, [changedId]);
  assert.equal(onlyChanged, "<h2>标题</h2>\n\n<p>甲段改</p>\n<p>乙段</p>");
  // 只接受新增段
  const onlyAdded = applyBlockDiff(before, diff, [addedId]);
  assert.equal(onlyAdded, "<h2>标题</h2>\n<p>甲段</p>\n<p>乙段</p>\n<p>丙段</p>");

  // changed override：在 before 外壳上 rebuild
  const overriddenChanged = applyBlockDiff(before, diff, [changedId], { [changedId]: "甲段微调" });
  assert.equal(overriddenChanged, "<h2>标题</h2>\n<p>甲段微调</p>\n<p>乙段</p>");
  // added 单段 override
  const overriddenAdded = applyBlockDiff(before, diff, [addedId], { [addedId]: "丙段微调" });
  assert.ok(overriddenAdded.endsWith("\n<p>丙段微调</p>"));
  // added 多段 override：按空行拆成多个段落，保留原块前导空白
  const overriddenMulti = applyBlockDiff(before, diff, [addedId], {
    [addedId]: "新增第一段\n\n新增第二段",
  });
  assert.ok(
    overriddenMulti.endsWith("\n<p>新增第一段</p>\n<p>新增第二段</p>"),
    `多段 override 应拆段并保留前导空白，实际 ${JSON.stringify(overriddenMulti)}`,
  );

  // manualBlockOverrides / manualInsertAfter（0 处 AI 改动也可独立落盘）
  const manualBefore = "<p>甲</p>\n<p>乙</p>";
  const manualBlocks = splitBlocks(manualBefore);
  const noDiff = diffBlocks(manualBefore, manualBefore);
  assert.equal(noDiff.items.length, 0);
  const manualResult = applyBlockDiff(manualBefore, noDiff, [], undefined, {
    manualBlockOverrides: {
      [manualBlocks[0].id]: null,
      [manualBlocks[1].id]: "乙改",
    },
    manualInsertAfter: {
      [manualBlocks[1].id]: ["新增一", "   ", "新增二"],
    },
  });
  assert.equal(
    manualResult,
    "\n<p>乙改</p><p>新增一</p><p>新增二</p>",
    "整段删（null）+ 原地改 + 段后新增（空串跳过）",
  );
  // 未列出 manualOptions 时不改变原文
  assert.equal(
    applyBlockDiff(manualBefore, noDiff, [], undefined, {
      manualBlockOverrides: { [manualBlocks[1].id]: "乙改" },
    }),
    "<p>甲</p>\n<p>乙改</p>",
  );

  // 删除块 + 段后新增：新增依附锚点块，即使锚点块被删也保留
  const delAnchorBefore = "<p>甲</p><p>乙</p>";
  const delAnchorDiff = diffBlocks(delAnchorBefore, "<p>甲</p><p>乙</p><p>丙</p>");
  const delAnchorAddedId = delAnchorDiff.items[0].id;
  const delAnchorBlocks = splitBlocks(delAnchorBefore);
  const withDeletedAnchor = applyBlockDiff(
    delAnchorBefore,
    delAnchorDiff,
    [delAnchorAddedId],
    undefined,
    { manualBlockOverrides: { [delAnchorBlocks[1].id]: null } },
  );
  assert.equal(withDeletedAnchor, "<p>甲</p><p>丙</p>");

  console.log("[cr4a] G1 blocks passed (split/rebuild/inline/diffBlocks/applyBlockDiff)");
}

/* ================================================================
 * G2. 编辑器纯工具
 * ================================================================ */
{
  /* ---- find.ts ---- */
  const { collectTextSegments, findMatches, stepMatchIndex, clampMatchIndex, sortMatchesForReplacement } = find;
  const textblock = (children) => ({
    isTextblock: true,
    forEach(cb) {
      for (const child of children) cb(child.text === undefined ? {} : { text: child.text }, child.offset);
    },
  });
  const fakeDoc = {
    descendants(cb) {
      cb(textblock([{ text: "你好世界你好", offset: 0 }]), 0);
      cb({ isTextblock: false, forEach() { throw new Error("非文本块不应遍历子节点"); } }, 20);
      cb(textblock([{ text: "标题", offset: 0 }, { offset: 2 }, { text: "后缀", offset: 3 }]), 40);
      cb(textblock([{ text: "aaa", offset: 0 }]), 80);
    },
  };
  const segments = collectTextSegments(fakeDoc);
  assert.deepEqual(
    segments.map((s) => [s.from, s.to, s.text]),
    [
      [1, 7, "你好世界你好"],
      [41, 43, "标题"],
      [44, 46, "后缀"],
      [81, 84, "aaa"],
    ],
    "文本块位置按 pos+1 起算，非文本子节点截断并重开段",
  );

  const hits = findMatches(segments, "你好");
  assert.deepEqual(
    hits.map((m) => [m.from, m.to, m.text, m.segmentIndex, m.index]),
    [
      [1, 3, "你好", 0, 0],
      [5, 7, "你好", 0, 4],
    ],
  );
  assert.deepEqual(findMatches(segments, "aa").map((m) => [m.from, m.to]), [[81, 83]], "不重叠命中");
  assert.deepEqual(findMatches(segments, "标题"), [
    { from: 41, to: 43, text: "标题", segmentIndex: 1, index: 0 },
  ]);
  assert.deepEqual(findMatches(segments, ""), [], "空查询无命中");
  assert.deepEqual(findMatches(segments, "世界你好世"), []);
  assert.deepEqual(findMatches(segments, "AAA"), []);
  assert.deepEqual(findMatches(segments, "aaa").length, 1);

  assert.equal(stepMatchIndex(0, 0, 1), 0);
  assert.equal(stepMatchIndex(-1, 3, 1), 0);
  assert.equal(stepMatchIndex(5, 3, 1), 0);
  assert.equal(stepMatchIndex(5, 3, -1), 2);
  assert.equal(stepMatchIndex(2, 3, 1), 0, "从最后一处向后回到第一处");
  assert.equal(stepMatchIndex(0, 3, -1), 2, "从第一处向前回到最后一处");
  assert.equal(stepMatchIndex(1, 3, 1), 2);
  assert.equal(stepMatchIndex(1, 3, -1), 0);

  assert.equal(clampMatchIndex(-5, 3), 0);
  assert.equal(clampMatchIndex(9, 3), 2);
  assert.equal(clampMatchIndex(1, 3), 1);
  assert.equal(clampMatchIndex(4, 0), 0);

  const unsorted = hits.slice();
  const sorted = sortMatchesForReplacement(unsorted);
  assert.deepEqual(sorted.map((m) => m.from), [5, 1], "替换顺序从后往前");
  assert.deepEqual(unsorted.map((m) => m.from), [1, 5], "不得原地修改入参");

  /* ---- find-highlight / inactive-selection 导出 ---- */
  assert.ok(findHighlight.findHighlightKey && typeof findHighlight.findHighlightKey.getState === "function", "findHighlightKey 必须是 PluginKey");
  assert.equal(typeof findHighlight.revealProsePosition, "function");
  assert.equal(findHighlight.FindHighlight.name, "yanfieldFind");
  assert.equal(inactiveSelection.InactiveSelection.name, "yanfieldInactiveSelection");

  /* ---- save-queue.ts ---- */
  const { createSaveQueue } = saveQueue;
  {
    let pending = 2;
    let calls = 0;
    let active = 0;
    let maxActive = 0;
    const saveNext = async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      calls += 1;
      pending -= 1;
      active -= 1;
    };
    const run = createSaveQueue(() => pending > 0, saveNext);
    await Promise.all([run(), run()]);
    assert.equal(calls, 2, "两项待保存各写一次，不重复");
    assert.equal(maxActive, 1, "保存严格串行");
    assert.equal(pending, 0);

    // 保存期间新增修改：同一轮队列继续排干
    let pending2 = 1;
    const progress = [];
    const run2 = createSaveQueue(() => pending2 > 0, async () => {
      progress.push(pending2);
      pending2 -= 1;
      if (progress.length === 1) pending2 = 1; // 模拟保存过程中又产生新改动
    });
    await run2();
    assert.deepEqual(progress, [1, 1], "保存期间新增的改动必须继续写入");

    // 错误隔离：一次失败后 inFlight 释放，后续调用可重试成功
    let attempts = 0;
    let pending3 = 1;
    const run3 = createSaveQueue(() => pending3 > 0, async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("boom-save");
      pending3 = 0;
    });
    await assert.rejects(run3(), /boom-save/);
    assert.equal(pending3, 1, "失败后仍保持待保存");
    await run3();
    assert.equal(attempts, 2);
    assert.equal(pending3, 0);
  }

  /* ---- draft-recovery.ts ---- */
  const { sameChapterDraft, readRecoveryDraft, writeRecoveryDraft, removeMatchingRecoveryDraft, clearRecoveryDrafts } = draftRecovery;
  const makeStorage = () => {
    const map = new Map();
    return {
      _map: map,
      getItem: (key) => (map.has(key) ? map.get(key) : null),
      setItem: (key, value) => { map.set(key, String(value)); },
      removeItem: (key) => { map.delete(key); },
      key: (index) => [...map.keys()][index] ?? null,
      get length() { return map.size; },
    };
  };
  const sampleDraft = {
    chapterId: "ch_1",
    expectedUpdatedAt: "2026-01-01T00:00:00.000Z",
    title: "第一章",
    content: "<p>正文</p>",
    summary: "摘要",
    status: "draft",
    wordCount: 12,
  };
  {
    const storage = makeStorage();
    assert.equal(readRecoveryDraft(storage, "ch_1"), null, "无备份返回 null");
    writeRecoveryDraft(storage, sampleDraft);
    assert.ok(storage._map.has("yanfield:editor:recovery:ch_1"), "按章节前缀落键");
    const raw = JSON.parse(storage.getItem("yanfield:editor:recovery:ch_1"));
    assert.equal(raw.version, 1);
    assert.deepEqual(readRecoveryDraft(storage, "ch_1"), sampleDraft);

    assert.equal(sameChapterDraft(sampleDraft, { ...sampleDraft }), true);
    assert.equal(sameChapterDraft(sampleDraft, { ...sampleDraft, title: "改" }), false);
    assert.equal(sameChapterDraft(sampleDraft, { ...sampleDraft, status: "done" }), false);
    assert.equal(
      sameChapterDraft(sampleDraft, { ...sampleDraft, expectedUpdatedAt: "other" }),
      true,
      "版本戳不参与草稿一致性比较",
    );

    // 内容不同的草稿不删除备份
    removeMatchingRecoveryDraft(storage, { ...sampleDraft, content: "<p>别的</p>" });
    assert.deepEqual(readRecoveryDraft(storage, "ch_1"), sampleDraft);
    // 一致时删除
    removeMatchingRecoveryDraft(storage, { ...sampleDraft });
    assert.equal(readRecoveryDraft(storage, "ch_1"), null);

    // 整库恢复：只清前缀键
    storage.setItem("yanfield:editor:recovery:a", "{}");
    storage.setItem("yanfield:editor:recovery:b", "{}");
    storage.setItem("unrelated:key", "keep");
    clearRecoveryDrafts(storage);
    assert.equal(storage.getItem("yanfield:editor:recovery:a"), null);
    assert.equal(storage.getItem("yanfield:editor:recovery:b"), null);
    assert.equal(storage.getItem("unrelated:key"), "keep");

    // 损坏 JSON 抛出；结构非法抛出「临时草稿格式无效」
    storage.setItem("yanfield:editor:recovery:bad_json", "{oops");
    assert.throws(() => readRecoveryDraft(storage, "bad_json"));
    const badPayloads = [
      { version: 2, draft: sampleDraft },
      { version: 1, draft: { ...sampleDraft, status: "bogus" } },
      { version: 1, draft: { ...sampleDraft, chapterId: "other" } },
      { version: 1, draft: { ...sampleDraft, wordCount: "12" } },
      { version: 1 },
    ];
    for (const payload of badPayloads) {
      storage.setItem("yanfield:editor:recovery:ch_1", JSON.stringify(payload));
      assert.throws(() => readRecoveryDraft(storage, "ch_1"), /临时草稿格式无效/);
    }
    // expectedUpdatedAt 允许 null / 缺省
    storage.setItem(
      "yanfield:editor:recovery:ch_2",
      JSON.stringify({ version: 1, draft: { ...sampleDraft, chapterId: "ch_2", expectedUpdatedAt: null } }),
    );
    assert.equal(readRecoveryDraft(storage, "ch_2").expectedUpdatedAt, null);
    storage.setItem(
      "yanfield:editor:recovery:ch_3",
      JSON.stringify({ version: 1, draft: { ...sampleDraft, chapterId: "ch_3", expectedUpdatedAt: undefined } }),
    );
    assert.equal(readRecoveryDraft(storage, "ch_3").expectedUpdatedAt, undefined);
  }

  /* ---- codex-order.ts ---- */
  const { CODEX_GROUPS, orderCodexEntries, moveCodexEntry } = codexOrder;
  assert.deepEqual([...CODEX_GROUPS], ["characters", "locations", "world", "items", "foreshadows"]);
  const codexEntries = [{ id: "b" }, { id: "a" }, { id: "z" }, { id: "c" }];
  assert.deepEqual(
    orderCodexEntries(codexEntries, ["c", "a"], (entry) => entry.id).map((entry) => entry.id),
    ["c", "a", "b", "z"],
    "按给定顺序排序，未列出的保持原相对顺序排在末尾",
  );
  assert.deepEqual(
    orderCodexEntries(codexEntries, [], (entry) => entry.id).map((entry) => entry.id),
    ["b", "a", "z", "c"],
    "空顺序不改变相对顺序",
  );
  const ids = ["a", "b", "c"];
  const moved = moveCodexEntry(ids, "a", "c", false);
  assert.deepEqual(moved, ["b", "a", "c"]);
  assert.deepEqual(ids, ["a", "b", "c"], "moveCodexEntry 不得原地修改");
  assert.deepEqual(moveCodexEntry(ids, "c", "a", true), ["a", "c", "b"]);
  assert.equal(moveCodexEntry(ids, "b", "b", false), ids, "落回原位返回原数组");
  assert.equal(moveCodexEntry(ids, "a", "missing", true), ids, "锚点不存在返回原数组");
  assert.equal(moveCodexEntry(ids, "missing", "a", true), ids, "被移动项不存在返回原数组");

  /* ---- normalize.ts ---- */
  const { toItems, toOne } = normalize;
  assert.deepEqual(toItems([1, 2]), [1, 2]);
  assert.deepEqual(toItems({ items: [3] }), [3]);
  assert.deepEqual(toItems({ items: "no" }), []);
  assert.deepEqual(toItems({ other: 1 }), []);
  assert.deepEqual(toItems(null), []);
  assert.deepEqual(toItems("abc"), []);
  assert.equal(toOne(null), null);
  assert.equal(toOne(undefined), null);
  assert.equal(toOne([]), null);
  assert.deepEqual(toOne([{ id: 1 }, { id: 2 }]), { id: 1 });
  assert.deepEqual(toOne({ id: 3 }), { id: 3 });

  /* ---- world-tree.ts ---- */
  const { worldRows } = worldTree;
  const cards = [
    { id: "a", parentId: null },
    { id: "b", parentId: "a" },
    { id: "c", parentId: "a" },
    { id: "d", parentId: "b" },
    { id: "orphan", parentId: "missing" },
  ];
  assert.deepEqual(
    worldRows(cards).map((row) => [row.setting.id, row.depth]),
    [["a", 0], ["b", 1], ["d", 2], ["c", 1], ["orphan", 0]],
    "默认全展开，孤儿卡作为根仍可见",
  );
  assert.deepEqual(
    worldRows(cards, new Set(["b"])).map((row) => [row.setting.id, row.depth]),
    [["a", 0], ["b", 1], ["c", 1], ["orphan", 0]],
    "折叠节点隐藏其子树",
  );
  assert.deepEqual(
    worldRows(cards, new Set(["a"])).map((row) => [row.setting.id, row.depth]),
    [["a", 0], ["orphan", 0]],
    "折叠根节点仍显示根自身",
  );
  const cyclic = [
    { id: "x", parentId: "y" },
    { id: "y", parentId: "x" },
    { id: "z", parentId: "x" },
  ];
  const cyclicRows = worldRows(cyclic);
  assert.equal(cyclicRows.length, 3, "环引用每张卡只出现一次");
  assert.equal(new Set(cyclicRows.map((row) => row.setting.id)).size, 3);
  assert.deepEqual(
    worldRows([{ id: "a", parentId: null }, { id: "a", parentId: null }]).map((row) => row.setting.id),
    ["a"],
    "重复 id 去重",
  );

  /* ---- reorder.ts ---- */
  const { sameListOrderIndex } = reorder;
  assert.equal(sameListOrderIndex(-1, 2), null);
  assert.equal(sameListOrderIndex(2, 2), null, "插在自己前面等于原位");
  assert.equal(sameListOrderIndex(2, 3), null, "插在自己后面等于原位");
  assert.equal(sameListOrderIndex(2, 4), 3, "向后拖到含末尾位置");
  assert.equal(sameListOrderIndex(2, 0), 0, "向前拖到开头");
  assert.equal(sameListOrderIndex(2, 1), 1);
  assert.equal(sameListOrderIndex(0, 1), null);

  /* ---- hand-off.ts ---- */
  assert.equal(handOff.HAND_OFF_EVENT, "yanfield:hand-off");
  assert.equal(handOff.takeHandOff(), null);
  const dispatchedEvents = [];
  const prevWindow = globalThis.window;
  globalThis.window = { dispatchEvent: (event) => { dispatchedEvents.push(event); return true; } };
  try {
    handOff.handToAssistant({ reference: null, taskId: "t1", taskLabel: "任务", prompt: "写" });
    assert.equal(dispatchedEvents.length, 1);
    assert.equal(dispatchedEvents[0].type, "yanfield:hand-off");
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  }
  const taken = handOff.takeHandOff();
  assert.equal(taken.taskId, "t1");
  assert.equal(handOff.takeHandOff(), null, "取走后清空，避免重复消费");

  handOff.referenceCardInAssistant("character", null, "未保存角色", { name: "甲" });
  const cardNull = handOff.takeHandOff();
  assert.equal(cardNull.reference, null);
  assert.equal(cardNull.referenceOnly, true);
  assert.equal(cardNull.taskId, "reference-card");
  assert.ok(cardNull.taskLabel.includes("未保存角色"));
  assert.equal(cardNull.prompt, "");
  assert.deepEqual(cardNull.snapshot, { kind: "character", id: null, fields: { name: "甲" } });

  handOff.referenceCardInAssistant("world", "w1", "世界", {});
  const cardRef = handOff.takeHandOff();
  assert.deepEqual(cardRef.reference, { type: "world", id: "w1", label: "世界" });
  assert.deepEqual(cardRef.snapshot, { kind: "world", id: "w1", fields: {} });

  const wholeHandOff = handOff.buildChiefEditorShortcutHandOff({ chapterId: "ch1", selection: "   " });
  assert.equal(wholeHandOff.skillId, "chief_editor");
  assert.equal(wholeHandOff.autoSend, false);
  assert.equal(wholeHandOff.patchOnly, false);
  assert.equal(wholeHandOff.selection, undefined);
  assert.deepEqual(wholeHandOff.reference, { type: "chapter", id: "ch1", label: "当前章节" });
  assert.ok(wholeHandOff.prompt.includes("当前章节"));
  assert.equal(wholeHandOff.taskId, "shortcut-chief_editor");

  const selectionHandOff = handOff.buildChiefEditorShortcutHandOff({
    chapterId: "ch1",
    selection: "  选中片段  ",
  });
  assert.equal(selectionHandOff.selection, "选中片段");
  assert.ok(selectionHandOff.prompt.includes("选中片段"));
  assert.equal(selectionHandOff.autoSend, false);
  const noChapterRef = handOff.buildChiefEditorShortcutHandOff({});
  assert.equal(noChapterRef.reference, null);

  assert.deepEqual(handOff.WORLD_HANDOFF_TASKS.map((task) => task.id), ["derive-world", "fill-world"]);
  assert.ok(handOff.WORLD_HANDOFF_TASKS.every((task) => task.label.length > 0 && task.prompt.length > 0));
  assert.deepEqual(
    handOff.CHARACTER_HANDOFF_TASKS.map((task) => task.id),
    ["derive-character", "fill-character"],
  );
  assert.deepEqual(
    handOff.FORESHADOW_HANDOFF_TASKS.map((task) => task.id),
    ["derive-foreshadow", "fill-foreshadow"],
  );

  /* ---- agent-review.ts ---- */
  const { chapterReviewSections, reviewKey, autoReviewChange, updateAgentReview, reviewUnits } = agentReview;
  assert.equal(reviewKey("r1", "c1"), "r1:c1");

  const pendingRun = {
    id: "run_1",
    status: "ready",
    updatedAt: "2026-01-02T00:00:00.000Z",
    changes: [
      { id: "chg_char", kind: "character", state: "pending" },
      { id: "chg_op", kind: "chapter", state: "pending", chapterSplit: { entries: [] } },
      {
        id: "chg_a", kind: "chapter", state: "pending", targetId: "ch_a", title: "甲",
        before: { content: "" }, after: { content: "<p>甲</p>" },
      },
      {
        id: "chg_b", kind: "chapter", state: "pending", targetId: "ch_b", title: "乙",
        before: { content: "" }, after: { content: "<p>乙</p>" },
      },
    ],
  };
  assert.equal(autoReviewChange(pendingRun, new Set(), null).id, "chg_a", "默认选第一个 pending 章节候选");
  assert.equal(autoReviewChange(pendingRun, new Set(), "ch_b").id, "chg_b", "优先当前打开章节");
  assert.equal(
    autoReviewChange(pendingRun, new Set(["run_1:chg_a", "run_1:chg_b"]), "ch_b"),
    null,
    "已看过的候选不重复弹出",
  );
  assert.equal(autoReviewChange({ ...pendingRun, status: "running" }, new Set(), null), null);
  assert.equal(autoReviewChange({ ...pendingRun, status: "failed" }, new Set(), null), null);

  const reviewCurrent = { run: pendingRun, changeId: "chg_a" };
  const newerRun = { ...pendingRun, updatedAt: "2026-01-03T00:00:00.000Z" };
  assert.equal(updateAgentReview(null, newerRun), null);
  const mergedReview = updateAgentReview(reviewCurrent, newerRun);
  assert.equal(mergedReview.run, newerRun);
  assert.equal(mergedReview.changeId, "chg_a");
  assert.equal(updateAgentReview(reviewCurrent, { ...newerRun, id: "run_other" }), reviewCurrent);
  assert.equal(
    updateAgentReview(reviewCurrent, { ...pendingRun, updatedAt: "2026-01-01T00:00:00.000Z" }),
    reviewCurrent,
    "旧于当前 run 的快照被忽略",
  );
  const committedRun = {
    ...newerRun,
    changes: pendingRun.changes.map((change) =>
      change.id === "chg_a" ? { ...change, state: "applied" } : change,
    ),
  };
  assert.equal(updateAgentReview(reviewCurrent, committedRun), null, "当前候选项已落定则关闭审阅");
  const cloneRun = {
    ...newerRun,
    changes: pendingRun.changes.map((change) => ({ ...change })),
  };
  const mergedClone = updateAgentReview(reviewCurrent, cloneRun);
  assert.equal(mergedClone.run, cloneRun);
  assert.equal(mergedClone.changeId, "chg_a");

  // chapterReviewSections
  assert.deepEqual(chapterReviewSections({ kind: "character" }), []);
  assert.deepEqual(
    chapterReviewSections({
      kind: "chapter", id: "op", title: "拆章", state: "pending",
      chapterDirectory: { entries: [] },
      before: { content: "<p>旧</p>" }, after: { content: "<p>新</p>" },
    }),
    [],
    "章节操作不是正文审阅段",
  );
  const batchChange = {
    kind: "chapter", id: "batch", title: "批次", state: "pending",
    chapterBatch: {
      entries: [
        { before: { id: "b1", title: "一", content: "<p>旧一</p>" }, after: { title: "一改", content: "<p>新一</p>" } },
        { before: { id: "b2", title: "二", content: "<p>二</p>" }, after: { content: "<p>二</p>" } },
      ],
    },
  };
  assert.deepEqual(chapterReviewSections(batchChange), [
    { chapterId: "b1", title: "一改", before: "<p>旧一</p>", after: "<p>新一</p>" },
  ]);
  const batchApplied = {
    ...batchChange,
    state: "applied",
    chapterBatch: {
      entries: [
        {
          before: { id: "b1", title: "一", content: "<p>旧一</p>" },
          after: { content: "<p>新一</p>" },
          saved: { content: "<p>已存一</p>" },
        },
        {
          before: { id: "b2", title: "二", content: "<p>二</p>" },
          after: { content: "<p>新二</p>" },
          saved: { content: "<p>二</p>" },
        },
      ],
    },
  };
  assert.deepEqual(chapterReviewSections(batchApplied), [
    { chapterId: "b1", title: "一", before: "<p>旧一</p>", after: "<p>已存一</p>" },
  ], "已应用批次用 saved.content，且保存结果与原文相同的条目不展示");

  const singleChange = {
    kind: "chapter", id: "c1", targetId: "ch1", title: "第一章", state: "pending",
    before: { content: "<p>旧</p>" }, after: { content: "<p>新</p>" },
  };
  assert.deepEqual(chapterReviewSections(singleChange), [
    { chapterId: "ch1", title: "第一章", before: "<p>旧</p>", after: "<p>新</p>" },
  ]);
  const appliedSingle = {
    ...singleChange, state: "applied", appliedId: "ch_real", saved: { content: "<p>已存</p>" },
  };
  assert.deepEqual(chapterReviewSections(appliedSingle), [
    { chapterId: "ch_real", title: "第一章", before: "<p>旧</p>", after: "<p>已存</p>" },
  ]);
  assert.deepEqual(chapterReviewSections({ ...singleChange, after: {} }), []);
  assert.deepEqual(
    chapterReviewSections({ ...singleChange, before: {} }),
    [{ chapterId: "ch1", title: "第一章", before: "", after: "<p>新</p>" }],
  );

  // reviewUnits
  const beforeU = "<p>甲</p><p>乙</p>";
  const afterU = "<p>甲</p><p>乙改</p>";
  const baseDiff = blocks.diffBlocks(beforeU, afterU);
  const units = reviewUnits(beforeU, afterU);
  assert.equal(units.length, 1);
  assert.equal(units[0].type, "changed");
  assert.equal(units[0].beforeText, "乙");
  assert.equal(units[0].afterText, "乙改");
  assert.deepEqual(units[0].ids, [baseDiff.items[0].id], "常规改动保留原 diff id");
  assert.equal(units[0].id, baseDiff.items[0].id);

  const newUnits = reviewUnits("", "<p>第一</p><p>第二</p>");
  assert.equal(newUnits.length, 1, "空章多段新增合并为一个审阅单元");
  assert.equal(newUnits[0].id, "new-content");
  assert.equal(newUnits[0].type, "added");
  assert.equal(newUnits[0].anchorId, null);
  assert.equal(newUnits[0].afterText, "第一\n\n第二");
  assert.equal(newUnits[0].ids.length, 2);
  assert.deepEqual(newUnits[0].ids, blocks.diffBlocks("", "<p>第一</p><p>第二</p>").items.map((item) => item.id));

  const spaceOnlyUnits = reviewUnits("<p>   </p>", "<p>甲</p>");
  assert.equal(spaceOnlyUnits.length, 1);
  assert.equal(spaceOnlyUnits[0].id, "new-content");
  assert.equal(spaceOnlyUnits[0].afterText, "甲");
  assert.deepEqual(reviewUnits("<p>甲</p>", "<p>甲</p>"), []);

  /* ---- settings.ts ---- */
  const { DEFAULT_EDITOR_LAYOUT, EDITOR_FONT_WEIGHTS, readEditorLayoutSettings } = settings;
  assert.deepEqual([...EDITOR_FONT_WEIGHTS], [300, 400, 500, 600]);
  assert.deepEqual(DEFAULT_EDITOR_LAYOUT, {
    editorFontWeight: 400,
    editorLetterSpacing: 0.02,
    paragraphSpacing: 12,
    pagePaddingX: 64,
    pagePaddingY: 48,
    maxContentWidth: 720,
    showStatusBar: true,
    showInlineHints: true,
    motionEnabled: true,
  });
  assert.deepEqual(readEditorLayoutSettings(undefined), DEFAULT_EDITOR_LAYOUT);
  assert.deepEqual(readEditorLayoutSettings(null), DEFAULT_EDITOR_LAYOUT);
  assert.deepEqual(readEditorLayoutSettings({}), DEFAULT_EDITOR_LAYOUT);

  const clamped = readEditorLayoutSettings({
    editorFontWeight: 340,
    editorLetterSpacing: 1,
    paragraphSpacing: -5,
    pagePaddingX: 5,
    pagePaddingY: 999,
    maxContentWidth: 500,
    showStatusBar: false,
    showInlineHints: "no",
    motionEnabled: false,
  });
  assert.equal(clamped.editorFontWeight, 300, "字重吸附到最近允许档位（低）");
  assert.equal(clamped.editorLetterSpacing, 0.1, "字距上限 0.1");
  assert.equal(clamped.paragraphSpacing, 0, "段间距下限 0");
  assert.equal(clamped.pagePaddingX, 16, "左右内边距下限 16");
  assert.equal(clamped.pagePaddingY, 160, "上下内边距上限 160");
  assert.equal(clamped.maxContentWidth, 620, "非零最大宽度归一到 620–1100");
  assert.equal(clamped.showStatusBar, false);
  assert.equal(clamped.showInlineHints, true, "非布尔值回落默认");
  assert.equal(clamped.motionEnabled, false);

  const high = readEditorLayoutSettings({
    editorFontWeight: 999,
    editorLetterSpacing: -1,
    paragraphSpacing: 999,
    pagePaddingX: 999,
    pagePaddingY: 1,
    maxContentWidth: 2000,
  });
  assert.equal(high.editorFontWeight, 600);
  assert.equal(high.editorLetterSpacing, 0);
  assert.equal(high.paragraphSpacing, 40);
  assert.equal(high.pagePaddingX, 160);
  assert.equal(high.pagePaddingY, 16);
  assert.equal(high.maxContentWidth, 1100);
  assert.equal(high.showStatusBar, true);

  const mid = readEditorLayoutSettings({
    editorFontWeight: 550,
    editorLetterSpacing: 0.05,
    paragraphSpacing: 20,
    pagePaddingX: 80,
    pagePaddingY: 60,
    maxContentWidth: 0,
  });
  assert.equal(mid.editorFontWeight, 500, "字重吸附到最近允许档位（平局取较小档）");
  assert.equal(mid.editorLetterSpacing, 0.05);
  assert.equal(mid.paragraphSpacing, 20);
  assert.equal(mid.pagePaddingX, 80);
  assert.equal(mid.pagePaddingY, 60);
  assert.equal(mid.maxContentWidth, 0, "0 = 自适应宽度");
  assert.equal(readEditorLayoutSettings({ maxContentWidth: 800 }).maxContentWidth, 800);
  assert.equal(readEditorLayoutSettings({ editorFontWeight: NaN, maxContentWidth: Infinity }).maxContentWidth, 720);
  assert.equal(readEditorLayoutSettings({ editorFontWeight: NaN }).editorFontWeight, 400);
  assert.equal(readEditorLayoutSettings({ maxContentWidth: "800" }).maxContentWidth, 720);
  assert.equal(readEditorLayoutSettings({ editorFontWeight: 420 }).editorFontWeight, 400);
  assert.equal(readEditorLayoutSettings({ editorFontWeight: 450 }).editorFontWeight, 400);

  /* ---- types.ts ---- */
  const { flattenChapters, findChapter, findVolumeOfChapter, volumeWordCount } = editorTypeMod;
  const tree = {
    novel: { id: "n1" },
    volumes: [
      { id: "v1", chapters: [{ id: "c1", wordCount: 100 }, { id: "c2", wordCount: 50 }] },
      { id: "v2", chapters: [{ id: "c3", wordCount: 30 }] },
    ],
    looseChapters: [{ id: "c4", wordCount: 20 }],
  };
  assert.deepEqual(flattenChapters(tree).map((chapter) => chapter.id), ["c1", "c2", "c3", "c4"]);
  assert.deepEqual(flattenChapters(null), []);
  assert.equal(findChapter(tree, "c3").id, "c3");
  assert.equal(findChapter(tree, "c4").id, "c4");
  assert.equal(findChapter(tree, "missing"), null);
  assert.equal(findChapter(tree, null), null);
  assert.equal(findChapter(null, "c1"), null);
  assert.equal(findVolumeOfChapter(tree, "c2").id, "v1");
  assert.equal(findVolumeOfChapter(tree, "c4"), null);
  assert.equal(findVolumeOfChapter(tree, null), null);
  assert.equal(findVolumeOfChapter(null, "c1"), null);
  assert.equal(volumeWordCount(tree.volumes[0]), 150);
  assert.equal(volumeWordCount({ id: "v3", chapters: [{ id: "c9" }, { id: "c10", wordCount: 7 }] }), 7);

  /* ---- events.ts ---- */
  assert.equal(events.FOCUS_AI_EVENT, "yanfield:editor-focus-ai");
  assert.equal(events.SELECTION_EVENT, "yanfield:editor-selection");
  // SSR 无 window：静默不抛错
  assert.doesNotThrow(() => events.emitFocusAi());
  assert.doesNotThrow(() => events.emitSelection({ chapterId: null, text: "", from: 0, to: 0, empty: true }));

  const captured = [];
  const prevWin = globalThis.window;
  globalThis.window = { dispatchEvent: (event) => { captured.push(event); return true; } };
  try {
    events.emitFocusAi();
    events.emitSelection({ chapterId: "ch1", text: "选", from: 1, to: 2, empty: false });
    events.emitSelection({ chapterId: "ch1", text: "选", from: 1, to: 2, empty: false });
  } finally {
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
  }
  assert.equal(captured.length, 3);
  assert.equal(captured[0].type, "yanfield:editor-focus-ai");
  assert.equal(captured[1].type, "yanfield:editor-selection");
  assert.deepEqual(captured[1].detail, { chapterId: "ch1", text: "选", from: 1, to: 2, empty: false });
  assert.equal(captured[2].type, "yanfield:editor-selection");

  /* ---- selection-reference.ts (type-only module) ---- */
  assert.equal(typeof selectionReference, "object", "selection-reference 类型模块可正常导入");

  console.log("[cr4a] G2 editor utils passed (find/save-queue/draft-recovery/codex/world-tree/normalize/reorder/hand-off/agent-review/settings/types/events)");
}

/* ================================================================
 * G3. React Context / Hooks 契约（SSR 渲染，无 DOM）
 * ================================================================ */
{
  const h = React.createElement;
  const render = (element) => renderToString(element);

  /* ---- 导出完整性 ---- */
  assert.equal(typeof bridge.EditorBridgeProvider, "function");
  assert.equal(typeof bridge.useEditorBridge, "function");
  assert.equal(typeof bridge.textToInsertHtml, "function");
  assert.equal(typeof navigation.isSaveShortcut, "function");
  assert.equal(typeof navigation.createEditorSaveGuard, "function");
  assert.equal(typeof navigation.navigateAfterSaving, "function");
  assert.equal(typeof navigation.EditorSaveGuardProvider, "function");
  assert.equal(typeof navigation.useEditorSaveGuard, "function");
  assert.equal(typeof useChapterContent.useChapterContent, "function");
  assert.equal(typeof useEditorBridgeValue.useEditorBridgeValue, "function");
  assert.equal(typeof useNovelTree.useNovelTree, "function");
  assert.equal(typeof useChapterDraft.useChapterDraft, "function");

  /* ---- bridge.textToInsertHtml ---- */
  const { textToInsertHtml } = bridge;
  assert.equal(textToInsertHtml(""), "");
  assert.equal(textToInsertHtml("   \n "), "");
  assert.equal(textToInsertHtml(undefined), "");
  assert.equal(textToInsertHtml("一段文字"), "<p>一段文字</p>");
  assert.equal(textToInsertHtml("甲\r\n\r\n乙"), "<p>甲</p><p>乙</p>", "空行拆段并归一 CRLF");
  assert.equal(textToInsertHtml("甲\n乙"), "<p>甲<br>乙</p>", "段内换行转 <br>");
  assert.equal(textToInsertHtml("用 **重点** 表达"), "<p>用 <strong>重点</strong> 表达</p>");
  assert.equal(textToInsertHtml("a < b & c > d"), "<p>a &lt; b &amp; c &gt; d</p>");
  assert.equal(textToInsertHtml("  <p>已有</p>"), "<p>已有</p>", "以 < 开头的 HTML 片段原样返回");
  assert.equal(textToInsertHtml("甲\n\n乙\n\n丙"), "<p>甲</p><p>乙</p><p>丙</p>");

  /* ---- EditorBridgeProvider / useEditorBridge SSR ---- */
  function BridgeProbe() {
    const value = bridge.useEditorBridge();
    return h("span", null, value ? value.getHtml() : "none");
  }
  assert.equal(
    render(h(bridge.EditorBridgeProvider, { value: { getHtml: () => "BRIDGE_OK" } }, h(BridgeProbe))),
    "<span>BRIDGE_OK</span>",
  );
  assert.equal(
    render(h(bridge.EditorBridgeProvider, { value: null }, h(BridgeProbe))),
    "<span>none</span>",
  );
  assert.equal(render(h(BridgeProbe)), "<span>none</span>", "无 Provider 时返回 null 而非抛错");

  /* ---- navigation.isSaveShortcut ---- */
  const keyEvent = (overrides = {}) => ({
    key: "s", code: "KeyS", ctrlKey: true, metaKey: false, altKey: false,
    shiftKey: false, isComposing: false, defaultPrevented: false, ...overrides,
  });
  assert.equal(navigation.isSaveShortcut(keyEvent()), true);
  assert.equal(navigation.isSaveShortcut(keyEvent({ ctrlKey: false, metaKey: true })), true);
  assert.equal(navigation.isSaveShortcut(keyEvent({ key: "S" })), true);
  assert.equal(navigation.isSaveShortcut(keyEvent({ code: "" })), true, "按 key 兜底识别 S");
  assert.equal(navigation.isSaveShortcut(keyEvent({ key: "x" })), true, "按 code=KeyS 识别");
  assert.equal(navigation.isSaveShortcut(keyEvent({ key: "x", code: "" })), false);
  assert.equal(navigation.isSaveShortcut(keyEvent({ shiftKey: true })), false);
  assert.equal(navigation.isSaveShortcut(keyEvent({ altKey: true })), false);
  assert.equal(navigation.isSaveShortcut(keyEvent({ isComposing: true })), false);
  assert.equal(navigation.isSaveShortcut(keyEvent({ defaultPrevented: true })), false);
  assert.equal(navigation.isSaveShortcut(keyEvent({ key: "Process" })), false);
  assert.equal(navigation.isSaveShortcut(keyEvent({ ctrlKey: false, metaKey: false })), false);

  /* ---- createEditorSaveGuard ---- */
  {
    const guard = navigation.createEditorSaveGuard();
    let calls = 0;
    const save = async () => { calls += 1; };
    const off1 = guard.register(save);
    await guard.flush();
    assert.equal(calls, 1);
    off1();
    await guard.flush();
    assert.equal(calls, 1, "注销后不再 flush");

    // 只有当前登记的 save 能被清理
    const g = navigation.createEditorSaveGuard();
    let a = 0;
    let b = 0;
    const saveA = async () => { a += 1; };
    const saveB = async () => { b += 1; };
    const offA = g.register(saveA);
    const offB = g.register(saveB);
    offA();
    await g.flush();
    assert.equal(a, 0);
    assert.equal(b, 1);
    offB();
    await g.flush();
    assert.equal(b, 1);

    // 同章节串行、不同章节并行
    const g3 = navigation.createEditorSaveGuard();
    const order = [];
    let releaseFirst;
    const first = g3.runExclusive("ch1", () => new Promise((resolve) => {
      order.push("start1");
      releaseFirst = () => { order.push("end1"); resolve("one"); };
    }));
    const second = g3.runExclusive("ch1", async () => {
      order.push("start2");
      return "two";
    });
    const other = g3.runExclusive("ch2", async () => {
      order.push("other");
      return "o";
    });
    assert.deepEqual(order, ["start1", "other"], "同章节第二个任务必须等待，不同章节可并行");
    releaseFirst();
    const results = await Promise.all([first, second, other]);
    assert.deepEqual(results, ["one", "two", "o"]);
    assert.deepEqual(order, ["start1", "other", "end1", "start2"]);
    // 队列清理后可继续复用
    assert.equal(await g3.runExclusive("ch1", async () => "again"), "again");

    // 操作抛错：释放锁，后续任务继续
    const g4 = navigation.createEditorSaveGuard();
    await assert.rejects(
      g4.runExclusive("ch9", async () => { throw new Error("fail-op"); }),
      /fail-op/,
    );
    assert.equal(await g4.runExclusive("ch9", async () => "next"), "next");

    // navigateAfterSaving：先保存再导航
    const steps = [];
    await navigation.navigateAfterSaving(
      async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        steps.push("save");
      },
      () => steps.push("nav"),
    );
    assert.deepEqual(steps, ["save", "nav"]);
  }

  /* ---- EditorSaveGuardProvider / useEditorSaveGuard SSR ---- */
  function GuardProbe() {
    const guard = navigation.useEditorSaveGuard();
    return h("span", null, typeof guard.runExclusive === "function" ? "guard-ok" : "guard-bad");
  }
  assert.equal(
    render(h(navigation.EditorSaveGuardProvider, null, h(GuardProbe))),
    "<span>guard-ok</span>",
  );
  let guardError = null;
  try {
    render(h(GuardProbe));
  } catch (error) {
    guardError = error;
  }
  assert.ok(guardError && String(guardError.message).includes("EditorSaveGuardProvider 未挂载"));

  /* ---- useEditorBridgeValue(null) SSR ---- */
  function BridgeValueProbe({ editor }) {
    const value = useEditorBridgeValue.useEditorBridgeValue(editor);
    return h("span", null, value === null ? "null" : "set");
  }
  assert.equal(render(h(BridgeValueProbe, { editor: null })), "<span>null</span>");

  /* ---- useChapterContent(null) SSR ---- */
  function ContentProbe() {
    const result = useChapterContent.useChapterContent(null);
    return h("span", null, [
      result.data === undefined ? "undef" : "set",
      result.error === undefined ? "undef" : "set",
      typeof result.refresh,
    ].join("|"));
  }
  assert.equal(render(h(ContentProbe)), "<span>undef|undef|function</span>");

  /* ---- useNovelTree SSR 初始态 ---- */
  function TreeProbe() {
    const result = useNovelTree.useNovelTree({ novelId: "nov_test" });
    const actionKeys = [
      "createVolume", "renameVolume", "deleteVolume", "moveVolume",
      "createChapter", "renameChapter", "deleteChapter", "moveChapter",
      "patchChapterLocal", "refresh",
    ];
    return h("span", null, [
      result.tree === null ? "null" : "set",
      result.initialChapter === null ? "null" : "set",
      result.loading,
      result.error === null ? "null" : "err",
      result.notFound,
      actionKeys.every((key) => typeof result.actions[key] === "function"),
    ].join("|"));
  }
  assert.equal(render(h(TreeProbe)), "<span>null|null|true|null|false|true</span>");

  /* ---- useChapterDraft SSR 初始态 ---- */
  function DraftProbe() {
    const api = useChapterDraft.useChapterDraft({
      chapter: null,
      onPersist: async () => { throw new Error("SSR 不应触发写入"); },
    });
    const apiKeys = [
      "draft", "saveState", "lastSavedAt", "hasUnsaved", "hasUnsavedNow",
      "getSavedRevision", "recoveryDraft", "hasConflict", "restoreRecovery",
      "discardRecovery", "setTitle", "setContent", "setSummary", "setStatus",
      "flush", "cancel", "adoptSaved",
    ];
    return h("span", null, [
      api.draft === null ? "null" : "set",
      api.saveState,
      api.lastSavedAt === null ? "null" : "set",
      api.hasUnsaved,
      api.hasConflict,
      api.recoveryDraft === null ? "null" : "set",
      apiKeys.every((key) => key in api),
    ].join("|"));
  }
  assert.equal(render(h(DraftProbe)), "<span>null|idle|null|false|false|null|true</span>");

  /* ---- 22 个文件不得引入 node:*（浏览器 / SSR 边界） ---- */
  for (const [, rel] of moduleMap) {
    const source = fs.readFileSync(abs(rel), "utf8");
    assert.ok(!/["']node:/.test(source), `${rel} 不得引入 node:* 模块`);
  }

  console.log("[cr4a] G3 React context/hooks & browser boundary passed");
}

console.log("[cr4a] ALL GROUPS PASSED (G1/G2/G3)");
