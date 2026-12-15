/**
 * 洁净室 Phase CR-3c-1 契约测试（test-first）：锁定 22 个 agent 工具/编辑/章节编排模块。
 *
 * C1 契约、工具 schema 与轻辅助：validatePatch/proseHtml/sameFields、itemSchema/writeSchema/proseSchema、
 *    agentLinkKey/agentLinkField、displayAgentReply/terminalReply、chapterReadPage、requestedChapterTool
 * C2 上下文/资料/正文编辑：resolveAgentContextBudget/stableJson/writerMessages、prepareMaterial、
 *    stageFields/organizeNotes、escapeProse/writerPlainText/prepareProseEdit/applyProsePatches/editProse
 * C3 章节操作闭环：chapterPositions/reindexChapters/hasChapterConflict/chapterDependencies、
 *    directory/split/pair/batch 的 stage → apply → undo 全链路与 suggestChapterTailRepair
 *
 * 纯 node:assert + 隔离临时目录，零外网。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const abs = (rel) => path.join(root, rel);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-cr3c1-"));
const dbPath = path.join(dir, "yanfield.db");

process.env.YANFIELD_DB_PATH = dbPath;
process.env.YANFIELD_IN_DSH = "0";
process.env.YANFIELD_ALLOW_LOCAL_AI_FOR_TEST = "1";
delete process.env.YANFIELD_SECRET_KEY;
delete process.env.YANFIELD_DATA_DIR;
delete process.env.DEEPSEEK_API_KEY;

/* ------------------------------ 打包 ------------------------------ */

const bundle = path.join(dir, "cr3c1.mjs");
const entry = path.join(dir, "entry.ts");
const modules = [
  ["types", "src/yanfield/lib/ai/agent/types.ts"],
  ["schema", "src/yanfield/lib/ai/agent/schema.ts"],
  ["tools", "src/yanfield/lib/ai/agent/tools.ts"],
  ["client", "src/yanfield/lib/ai/agent/client.ts"],
  ["links", "src/yanfield/lib/ai/agent/links.ts"],
  ["instructions", "src/yanfield/lib/ai/agent/instructions.ts"],
  ["thoughts", "src/yanfield/lib/ai/agent/thoughts.ts"],
  ["recap", "src/yanfield/lib/ai/agent/recap.ts"],
  ["receipt", "src/yanfield/lib/ai/agent/receipt.ts"],
  ["reply", "src/yanfield/lib/ai/agent/reply.ts"],
  ["readPage", "src/yanfield/lib/ai/agent/read-page.ts"],
  ["chapterTool", "src/yanfield/lib/ai/agent/chapter-tool.ts"],
  ["materials", "src/yanfield/lib/ai/agent/materials.ts"],
  ["contextMod", "src/yanfield/lib/ai/agent/context.ts"],
  ["completeMod", "src/yanfield/lib/ai/agent/complete.ts"],
  ["changesMod", "src/yanfield/lib/ai/agent/changes.ts"],
  ["proseEdit", "src/yanfield/lib/ai/agent/prose-edit.ts"],
  ["proseMod", "src/yanfield/lib/ai/agent/prose.ts"],
  ["chapterDirectory", "src/yanfield/lib/ai/agent/chapter-directory.ts"],
  ["chapterSplit", "src/yanfield/lib/ai/agent/chapter-split.ts"],
  ["chapterPair", "src/yanfield/lib/ai/agent/chapter-pair.ts"],
  ["chapterBatch", "src/yanfield/lib/ai/agent/chapter-batch.ts"],
  ["repo", "src/yanfield/lib/repo.ts"],
  ["db", "src/yanfield/lib/db/index.ts"],
  ["cn", "src/yanfield/lib/ui/cn.ts"],
];
fs.writeFileSync(
  entry,
  modules.map(([name, rel]) => `export * as ${name} from ${JSON.stringify(abs(rel))};`).join("\n"),
  "utf8",
);

await esbuild.build({
  entryPoints: [entry],
  outfile: bundle,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  external: ["node:sqlite"],
  alias: {
    "@": abs("src/yanfield"),
    "next/server": abs("src/shims/next-server.ts"),
  },
  banner: { js: "import { createRequire as __yfCreateRequire } from \"node:module\"; const require = __yfCreateRequire(import.meta.url);" },
  logLevel: "silent",
});

const mod = await import(pathToFileURL(bundle).href);
const {
  types, schema, tools, client, links, instructions, thoughts, recap, receipt, reply, readPage, chapterTool,
  materials, contextMod, completeMod, changesMod, proseEdit, proseMod,
  chapterDirectory, chapterSplit, chapterPair, chapterBatch,
  repo, db, cn,
} = mod;

const iso = () => new Date().toISOString();
function makeRun(novelId, chapterId = null, extra = {}) {
  const stamp = iso();
  return {
    id: "run_contract",
    novelId,
    chapterId,
    request: "帮我改这一章",
    status: "running",
    summary: "",
    error: "",
    steps: [],
    changes: [],
    references: [],
    usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0, latencyMs: 0 },
    model: "demo-model",
    provider: "demo",
    preview: "",
    createdAt: stamp,
    updatedAt: stamp,
    ...extra,
  };
}
function observedMap(chapters) {
  const map = new Map();
  for (const chapter of chapters) map.set(`chapter:${chapter.id}`, repo.getChapter(chapter.id));
  return map;
}

try {
  /* ================================================================
   * C1 契约、工具 schema、事件与轻辅助
   * ============================================================== */
  {
    // links
    assert.equal(links.agentLinkKey("chapter", "ch1"), "chapter:ch1");
    assert.equal(links.agentLinkKey("volume", "vol1"), "volume:vol1");
    assert.deepEqual(links.agentLinkField("chapter", "volumeId"), { kind: "volume", label: "所属卷" });
    assert.deepEqual(links.agentLinkField("foreshadow", "payoffChapterId"), { kind: "chapter", label: "回收章节" });
    assert.equal(links.agentLinkField("character", "name"), undefined);
    assert.equal(links.agentLinkField("chapter", "toString"), undefined, "不能命中原型链字段");

    // schema
    assert.deepEqual(schema.validatePatch("character", { name: "  陆知白  ", role: "protagonist" }), {
      name: "陆知白",
      role: "protagonist",
    });
    assert.throws(() => schema.validatePatch("character", {}), /没有可修改的字段/);
    assert.throws(() => schema.validatePatch("character", { name: "" }));
    assert.throws(() => schema.validatePatch("character", { role: "boss" }));
    assert.throws(() => schema.validatePatch("character", { name: "甲", unknownField: 1 }), "patch schema 必须 strict");
    assert.equal(schema.proseHtml("第一段\n\n第二段 <b>不解析</b> & 原样"), "<p>第一段</p><p>第二段 &lt;b&gt;不解析&lt;/b&gt; &amp; 原样</p>");
    assert.equal(schema.proseHtml("   "), "");
    assert.equal(schema.sameFields({ b: 1, a: [1, 2] }, { a: [1, 2], b: 1 }), true);
    assert.equal(schema.sameFields({ a: [1, 2] }, { a: [2, 1] }), false);
    assert.equal(schema.sameFields({ a: { y: 1, x: 2 } }, { a: { x: 2, y: 1 } }), true);
    assert.equal(schema.sameFields(null, {}), false);

    // tools schema
    const parsedItem = tools.itemSchema.parse({
      kind: "character",
      fields: { name: "阿箬" },
      evidence: [{ field: "name", sourceId: "ch_1", quote: "阿箬提着油壶" }],
    });
    assert.equal(parsedItem.kind, "character");
    assert.equal(parsedItem.fields.name, "阿箬");
    assert.throws(() => tools.itemSchema.parse({ kind: "character", fields: { name: "阿箬" }, extra: 1 }));
    assert.throws(() => tools.itemSchema.parse({ kind: "outline", fields: { premise: "x" } }), "outline 必须带 id");
    assert.equal(tools.itemSchema.parse({ kind: "outline", id: "nov1", fields: { premise: "更夫的夜" } }).kind, "outline");

    const writeInput = tools.writeSchema.parse({ reason: "按作者要求整理", items: [{ anything: true }] });
    assert.equal(writeInput.items.length, 1);
    assert.throws(() => tools.writeSchema.parse({ reason: "x", items: [] }));
    assert.throws(() => tools.writeSchema.parse({ reason: "x", items: [{}], extra: 1 }));

    assert.equal(
      tools.proseSchema.parse({ mode: "patch", id: "ch_1", reason: "改错字", instruction: "改", edits: [{ original: "旧", replacement: "新" }] }).mode,
      "patch",
    );
    assert.equal(
      tools.proseSchema.parse({ mode: "selection", id: "ch_1", reason: "润色", instruction: "更顺" }).mode,
      "selection",
    );
    assert.equal(
      tools.proseSchema.parse({ mode: "append", id: "ch_1", reason: "续写", instruction: "往下写", words: 500 }).words,
      500,
    );
    assert.equal(
      tools.proseSchema.parse({ mode: "rewrite", reason: "整章重写", instruction: "重写", title: "新章" }).mode,
      "rewrite",
    );
    assert.throws(() => tools.proseSchema.parse({ mode: "append", id: "ch_1", reason: "续写", instruction: "写", words: 0 }));
    assert.ok(Array.isArray(tools.agentTools) && tools.agentTools.some((tool) => tool.name === "edit_prose"));
    const editProseTool = tools.agentTools.find((tool) => tool.name === "edit_prose");
    assert.equal(editProseTool.parameters.type, "object");
    assert.deepEqual(editProseTool.parameters.properties.mode.enum, ["patch", "selection", "append", "rewrite"]);

    // reply
    assert.equal(reply.terminalReply({ calls: [{ name: "respond", args: { message: "  写好了  " } }] }), "写好了");
    assert.equal(reply.terminalReply({ calls: [{ name: "read", args: { message: "x" } }] }), undefined);
    assert.equal(reply.terminalReply({ calls: [{ name: "respond", args: { message: " " } }] }), undefined);
    assert.equal(reply.terminalReply({ calls: [] }), undefined);
    assert.equal(reply.terminalReply(null), undefined);
    const legacy = '{"calls":[{"name":"respond","args":{"message":"已完成审阅"}}]}\n\n补充说明';
    assert.equal(reply.displayAgentReply(legacy), "已完成审阅\n\n补充说明");
    assert.equal(reply.displayAgentReply("普通回复\n\n第二段"), "普通回复\n\n第二段");
    assert.equal(reply.displayAgentReply("{不是 JSON\n\n后文"), "{不是 JSON\n\n后文");

    // read-page
    const longRow = { id: "ch_x", title: "长章", wordCount: 9000, content: "甲".repeat(9000) };
    const page = readPage.chapterReadPage(longRow, 100, 500);
    assert.equal(page.content.length, 500);
    assert.equal(page.contentOffset, 100);
    assert.equal(page.contentEnd, 600);
    assert.equal(page.contentTotal, 9000);
    assert.equal(page.nextOffset, 600);
    assert.equal(page.truncated, true);
    const tail = readPage.chapterReadPage(longRow, 8950, 500);
    assert.equal(tail.content.length, 50);
    assert.equal(tail.nextOffset, null);
    assert.equal(tail.truncated, false);
    const huge = readPage.chapterReadPage({ id: "ch_big", title: "巨型章", wordCount: 9999, content: "乙".repeat(12000) }, 0, 12000);
    assert.ok(JSON.stringify(huge).length <= readPage.TOOL_RECEIPT_LIMIT, "回执必须压进上限");
    assert.ok(huge.content.length < 12000 && huge.truncated === true);
    assert.equal(huge.id, "ch_big");
    assert.equal(readPage.TOOL_RECEIPT_LIMIT, 4000);

    // chapter-tool 前缀路由
    assert.equal(chapterTool.requestedChapterTool("拆章：把第二章拆开"), "split_chapter");
    assert.equal(chapterTool.requestedChapterTool("  Move Chapter: to end"), "move_chapter");
    assert.equal(chapterTool.requestedChapterTool("重命名章节：改标题"), "rename_chapter");
    assert.equal(chapterTool.requestedChapterTool("删除章节: 删除"), "delete_chapter");
    assert.equal(chapterTool.requestedChapterTool("合并章节：合一起"), "merge_chapters");
    assert.equal(chapterTool.requestedChapterTool("跨章移动段落：挪过去"), "move_chapter_blocks");
    assert.equal(chapterTool.requestedChapterTool("organize chapters: swap"), "organize_chapters");
    assert.equal(chapterTool.requestedChapterTool("帮我看看这一章"), undefined);
    assert.equal(chapterTool.requestedChapterTool("普通：带冒号但不是工具"), undefined);

    // recap / receipt / thoughts / instructions 的基础契约
    const pendingChange = { id: "c1", state: "pending" };
    assert.equal(recap.proposalsNeedRecap([pendingChange], ""), true);
    assert.equal(recap.proposalsNeedRecap([pendingChange], "已完成。"), true);
    assert.equal(recap.proposalsNeedRecap([pendingChange], "completed!"), true);
    assert.equal(recap.proposalsNeedRecap([pendingChange], "已经改好了，请审阅"), false);
    assert.equal(recap.proposalsNeedRecap([{ id: "c1", state: "applied" }], ""), false);

    const receiptValue = receipt.proposalReceipt({
      id: "chg_1",
      title: "陆知白",
      state: "pending",
      before: { identity: "更楼更夫，熟悉每条巷子的更点", state: "平静" },
      after: { identity: "更楼更夫，熟悉每条巷子的更点与灯号", state: "平静" },
    });
    assert.equal(receiptValue.changeId, "chg_1");
    assert.deepEqual(receiptValue.changedFields, ["identity", "state"]);
    assert.equal(receiptValue.fieldChanges.length, 2);
    assert.ok(receiptValue.possible === undefined || Array.isArray(receiptValue.possiblyRemoved));
    assert.ok(receiptValue.possiblyRemoved.some((item) => item.field === "identity" && item.text.includes("熟悉每条巷子的更点")) === false, "未丢失的原句不算 removed");
    assert.ok(typeof receiptValue.semantics === "string" && receiptValue.semantics.includes("完整替换"));

    // streamThoughts：reasoning 产出 delta/end，正文 delta 结束思考
    {
      const run = makeRun("nov_x");
      const chunks = [
        { type: "reasoning", text: "先看" },
        { type: "reasoning", text: "再想" },
        { type: "delta", text: "正文" },
      ];
      const events = [];
      for await (const item of thoughts.streamThoughts(run, chunks)) events.push(item);
      const thinking = events.filter((item) => item.type === "agent-thinking");
      assert.equal(thinking[0].phase, "start");
      assert.equal(thinking.filter((item) => item.phase === "delta").length, 2);
      assert.equal(thinking.some((item) => item.phase === "end" && item.thought.text === "先看再想"), true);
      assert.equal(events.some((item) => item.type === "delta" && item.text === "正文"), true);
      assert.equal(run.thoughts.length, 1);
      assert.equal(run.thoughts[0].text, "先看再想");
    }
    assert.ok(typeof instructions.AGENT_INSTRUCTIONS === "string" && instructions.AGENT_INSTRUCTIONS.length > 50);
    assert.equal(client.isAgentCommitting("run_x"), false);
    assert.equal(client.AGENT_UPDATED, "yanfield:agent-updated");

    console.log("[cr3c1] C1 passed (schema/tools/links/reply/read-page/chapter-tool/recap/receipt/thoughts)");
  }

  /* ================================================================
   * C2 上下文、资料整理与正文编辑
   * ============================================================== */
  {
    // context budget
    const budgetNovel = repo.createNovel({ title: "预算测试" });
    assert.equal(contextMod.resolveAgentContextBudget(budgetNovel.id, 8000, 12000, 1000), 12000);
    assert.equal(contextMod.resolveAgentContextBudget(budgetNovel.id, 8000, 0, 1000), 6200);
    assert.equal(contextMod.resolveAgentContextBudget(budgetNovel.id, 0, 0, 1000), 0);
    assert.equal(contextMod.resolveAgentContextBudget(budgetNovel.id, 1500, 0, 2000), 1, "至少保留 1 token");

    // stableJson
    assert.equal(
      contextMod.stableJson({ b: 1, a: { d: 2, c: [3, { z: 1, y: 2 }] } }),
      '{"a":{"c":[3,{"y":2,"z":1}],"d":2},"b":1}',
    );

    // writerMessages
    const messages = contextMod.writerMessages({
      style: "冷静克制，短句为主",
      customInstruction: "不要使用成语",
      forbiddenWords: ["赋能", "闭环"],
      styleAssets: "【文风样段】\n雨停之后，巷子显得很长。",
      materials: [
        ["character:c2", { name: "阿箬", createdAt: "2026-01-01", updatedAt: "2026-01-02" }],
        ["character:c1", { name: "陆知白", createdAt: "2026-01-01" }],
        ["character:current", { name: "当前角色" }],
      ],
      currentKey: "character:current",
      current: { title: "第一章", content: "正文" },
      request: "把这一句改得更顺",
      instruction: "润色句子",
      words: 300,
      minimumWords: 255,
      mode: "selection",
      selection: [{ id: 1, text: "原句" }],
      changes: [{ kind: "character", name: "陶九" }],
      locks: ["早一步的梆子"],
      memeText: "【热梗参考】这里可轻用一句。",
      memoryConstraintBlock: "【记忆约束】不可违背的硬事实。",
      memoryContextMarkdown: "【记忆上下文】人物关系。",
      preset: { system: "系统预设正文", user: "预设指引正文" },
    });
    assert.equal(messages.every((message) => message.role === "system" || message.role === "user"), true);
    const systemText = messages[0].content;
    assert.ok(systemText.startsWith("【记忆约束】不可违背的硬事实。\n\n系统预设正文\n\n"));
    assert.equal(systemText.includes("冷静克制，短句为主"), true);
    assert.ok(systemText.includes("禁用词：赋能、闭环"));
    assert.ok(systemText.includes("【文风样段】\n雨停之后，巷子显得很长。"));
    assert.ok(systemText.includes("【锁定金句（必须逐字保留）】\n1. 早一步的梆子"));
    assert.ok(messages[1].content.includes("预设指引正文"));
    assert.ok(messages[2].content.includes("【记忆上下文】人物关系。"));
    const materialMessage = messages.find((message) => message.content.includes("referenceMaterials"));
    const parsedMaterials = JSON.parse(materialMessage.content).referenceMaterials;
    assert.deepEqual(parsedMaterials.map((row) => row.key), ["character:c1", "character:c2"], "材料按键排序且排除当前对象");
    assert.equal(parsedMaterials.find((row) => row.key === "character:c1").value.createdAt, undefined, "剔除 createdAt/updatedAt");
    const taskMessage = JSON.parse(messages.at(-1).content);
    assert.equal(taskMessage.proseTask, "润色句子");
    assert.equal(taskMessage.mode, "selection");
    assert.equal(taskMessage.minimumWords, 255);
    assert.equal(taskMessage.outputRule.includes("replacements"), true);
    assert.equal(taskMessage.selection[0].text, "原句");
    assert.equal(taskMessage.candidateChanges[0].name, "陶九");
    assert.equal(taskMessage.customInstruction, "不要使用成语");
    // append 模式与草稿修订输出规则
    const appendMessages = contextMod.writerMessages({
      style: "", customInstruction: "", forbiddenWords: [], materials: [], current: {}, request: "", instruction: "续写",
      words: 500, mode: "append", appendDraft: "草稿正文", changes: [],
    });
    const appendTask = JSON.parse(appendMessages.at(-1).content);
    assert.equal(appendTask.outputRule.includes("只输出完整替换后的新增部分"), true);
    const appendFresh = JSON.parse(contextMod.writerMessages({
      style: "", customInstruction: "", forbiddenWords: [], materials: [], current: {}, request: "", instruction: "续写",
      words: 500, mode: "append", changes: [],
    }).at(-1).content);
    assert.equal(appendFresh.outputRule, "只输出接在本章末尾的新段落。");
    assert.equal(JSON.parse(contextMod.writerMessages({
      style: "", customInstruction: "", forbiddenWords: [], materials: [], current: {}, request: "", instruction: "改写",
      words: 500, mode: "rewrite", changes: [],
    }).at(-1).content).outputRule, "输出完整本章正文。");

    const candidate = contextMod.candidateContext({
      id: "chg_1",
      kind: "chapter",
      targetId: "ch_target",
      before: { title: "旧", wordCount: 1 },
      after: { content: "<p>四个字</p>" },
    });
    assert.equal(candidate.id, "ch_target");
    assert.equal(candidate.wordCount, cn.countWords("<p>四个字</p>"));
    assert.equal(candidate.title, "旧");

    // prepareMaterial
    const sources = [
      { id: "s1", title: "第一章", text: "陆知白是更楼更夫，腰间挂着旧梆子。", candidate: true },
      { id: "s2", title: "第二章", text: "阿箬在巷口点灯，她不认识陆知白。", candidate: false },
    ];
    const existingRows = [
      { kind: "character", id: "char_lu", fields: { name: "陆知白", aliases: ["白哥"], identity: "更楼更夫", appearance: "" } },
    ];
    const prepared = materials.prepareMaterial(
      {
        kind: "character",
        fields: { name: "陆知白", identity: "更夫", appearance: "瘦高", currentState: "疲惫", personality: "沉默" },
        evidence: [
          { field: "identity", sourceId: "s1", quote: "陆知白是更楼更夫" },
          { field: "appearance", sourceId: "s1", quote: "陆知白是更楼更夫，腰间挂着旧梆子" },
          { field: "identity", sourceId: "missing", quote: "不存在来源" },
          { field: "identity", sourceId: "s2", quote: "阿箬在巷口点灯" },
        ],
      },
      sources,
      existingRows,
    );
    assert.equal(prepared.kind, "character");
    assert.equal(prepared.targetId, "char_lu");
    assert.equal(prepared.title, "陆知白");
    assert.equal(prepared.fields.identity, undefined, "已有事实不被覆盖");
    assert.equal(prepared.fields.appearance, "瘦高", "仅填空白字段");
    assert.equal(prepared.fields.personality, undefined, "人物性格类字段不由整理步骤填写");
    assert.equal(prepared.evidence.length, 1, "只保留支持已采纳字段且来源有效的证据");
    assert.equal(prepared.evidence[0].title, "第一章");
    assert.equal(prepared.evidence[0].candidate, true);
    // 新卡：别名数组并集、身份键写入、无支持证据则跳过
    const createdPrepared = materials.prepareMaterial(
      {
        kind: "world",
        fields: { title: "更漏亭", summary: "更夫报时之处", content: "亭内悬旧灯", tags: ["场所"] },
        evidence: [
          { field: "summary", sourceId: "s1", quote: "更楼更夫" },
          { field: "content", sourceId: "s1", quote: "腰间挂着旧梆子" },
        ],
      },
      [{ id: "s1", title: "第一章", text: "更漏亭里悬着旧灯，更夫在此报时。", candidate: false }],
      [],
    );
    // 上述 quotes 不在文本里，应被判无效
    assert.deepEqual(createdPrepared.fields, {});
    assert.equal(createdPrepared.evidence.length, 0);
    const createdOk = materials.prepareMaterial(
      {
        kind: "location",
        fields: { name: "更漏亭", kind: "building", summary: "更夫报时之处" },
        evidence: [
          { field: "summary", sourceId: "s1", quote: "更漏亭里悬着旧灯" },
          { field: "kind", sourceId: "s1", quote: "更漏亭里悬着旧灯" },
        ],
      },
      [{ id: "s1", title: "第一章", text: "更漏亭里悬着旧灯，更夫在此报时。", candidate: false }],
      [],
    );
    assert.equal(createdOk.targetId, null);
    assert.equal(createdOk.fields.name, "更漏亭");
    assert.equal(createdOk.fields.kind, "building");
    assert.equal(createdOk.title, "更漏亭");
    assert.throws(
      () => materials.prepareMaterial({ kind: "world", fields: { summary: "无标题" }, evidence: [] }, sources, []),
      /资料缺少名称/,
    );
    assert.throws(
      () =>
        materials.prepareMaterial(
          {
            kind: "character",
            fields: { name: "阿箬" },
            evidence: [{ field: "name", sourceId: "s2", quote: "阿箬在巷口点灯" }],
          },
          sources,
          [
            { kind: "character", id: "c_a", fields: { name: "阿箬" } },
            { kind: "character", id: "c_b", fields: { name: "小箬", aliases: ["阿箬"] } },
          ],
        ),
      /同名或别名对应多张卡片/,
    );
    // 别名数组并集
    const aliasMerged = materials.prepareMaterial(
      {
        kind: "character",
        fields: { name: "陆知白", aliases: ["白哥", "更夫老陆"] },
        evidence: [{ field: "aliases", sourceId: "s1", quote: "陆知白是更楼更夫" }],
      },
      sources,
      [{ kind: "character", id: "char_lu", fields: { name: "陆知白", aliases: ["白哥"] } }],
    );
    assert.deepEqual(aliasMerged.fields, { aliases: ["白哥", "更夫老陆"] });
    assert.ok(materials.MATERIAL_PROMPT.length > 100 && materials.MATERIAL_PROMPT.includes("cards"));

    // prose-edit
    assert.equal(proseEdit.escapeProse("甲 & <乙> \"丙\""), "甲 &amp; &lt;乙&gt; \"丙\"");
    assert.equal(proseEdit.writerPlainText("  ```html\n<p>正文一段</p>\n```  "), "正文一段");
    assert.equal(proseEdit.writerPlainText("直接正文\n第二行"), "直接正文\n第二行");
    assert.equal(proseEdit.writerPlainText("<p>甲</p>"), "甲");

    const html = "<p>他走进巷子，把伞收了。</p>\n<p>第二段保持不变。</p>";
    const edit = proseEdit.prepareProseEdit(html, "他走进巷子，把伞收了。");
    assert.deepEqual(edit.fragments, [{ id: 1, text: "他走进巷子，把伞收了。" }]);
    const patched = proseEdit.applyProsePatches(html, edit.patches(new Map([[1, "他走进巷子，收好伞。"]])));
    assert.equal(patched, "<p>他走进巷子，收好伞。</p>\n<p>第二段保持不变。</p>");
    const noop = proseEdit.prepareProseEdit(html, "他走进巷子，把伞收了。").patches(new Map([[1, "他走进巷子，把伞收了。  "]]));
    assert.deepEqual(noop, [], "首尾空白修剪后相同应无补丁");
    // 多行选区（<br> 切分段落）
    const brHtml = "<p>第一行<br>第二行</p>";
    const multi = proseEdit.prepareProseEdit(brHtml, "第一行\n第二行");
    assert.equal(multi.fragments.length, 2);
    const multiPatched = proseEdit.applyProsePatches(brHtml, multi.patches(new Map([[2, "第二行改"]])));
    assert.equal(multiPatched, "<p>第一行<br>第二行改</p>");
    // HTML 转义安全
    const escapedPatch = proseEdit.applyProsePatches(html, proseEdit.prepareProseEdit(html, "他走进巷子，把伞收了。").patches(new Map([[1, "他进了<b>巷子</b> & 收伞"]])));
    assert.equal(escapedPatch, "<p>他进了&lt;b&gt;巷子&lt;/b&gt; &amp; 收伞</p>\n<p>第二段保持不变。</p>");
    // 未命中 / 重复 / 范围不符
    assert.throws(() => proseEdit.prepareProseEdit(html, "不存在的片段"), /选区已变化或无法定位/);
    const dupHtml = "<p>重复句。</p><p>重复句。</p>";
    assert.throws(() => proseEdit.prepareProseEdit(dupHtml, "重复句。"), /选区已变化或无法定位/);
    assert.throws(() => proseEdit.prepareProseEdit(html, "他走进", { from: 5, to: 8 }), /选区已变化或无法定位/);
    // applyProsePatches 重叠检查与逆序应用
    assert.throws(
      () => proseEdit.applyProsePatches("abcdef", [
        { from: 1, to: 4, value: "X" },
        { from: 2, to: 5, value: "Y" },
      ]),
      /范围重叠/,
    );
    assert.equal(
      proseEdit.applyProsePatches("abcdef", [
        { from: 1, to: 2, value: "B" },
        { from: 4, to: 5, value: "E" },
      ]),
      "aBcdEf",
    );
    assert.equal(proseEdit.editProse("<p>甲乙丙</p>", [{ original: "乙", replacement: "丁" }]), "<p>甲丁丙</p>");
    assert.throws(() => proseEdit.editProse("<p>甲乙</p>", [{ original: "甲", replacement: "甲\n乙" }]), /段落结构/);
    assert.throws(() => proseEdit.editProse("<p>甲乙</p>", [{ original: "甲\n乙", replacement: "丙" }]), /段落结构/);

    // stageFields / organizeNotes（临时数据库 + 轻量 workspace）
    const fieldNovel = repo.createNovel({ title: "资料整理测试" });
    const fieldChapter = repo.createChapter(fieldNovel.id, { title: "第一章 梆子", content: "<p>陆知白是更楼更夫，腰间挂着旧梆子。</p>" });
    const fieldRun = makeRun(fieldNovel.id);
    const observed = new Map([
      ["chapter:" + fieldChapter.id, { id: fieldChapter.id, title: fieldChapter.title, content: fieldChapter.content }],
    ]);
    const fakeWorkspace = {
      observed,
      chapterIndex: null,
      chapterPages: new Map(),
      permitted: () => undefined,
      candidate: () => undefined,
      reviewedChapterBody: () => undefined,
      cards: () => [],
      mentioned: () => false,
      outlineTitle: () => "",
    };
    const staged = changesMod.stageFields(
      {
        kind: "character",
        fields: { name: "陆知白", identity: "更楼更夫" },
        evidence: [{ field: "identity", sourceId: fieldChapter.id, quote: "陆知白是更楼更夫" }],
      },
      "按作者要求整理资料",
      fieldRun,
      fakeWorkspace,
    );
    assert.equal(staged.kind, "character");
    assert.equal(staged.title, "陆知白");
    assert.equal(staged.targetId, null);
    assert.equal(staged.after.identity, "更楼更夫");
    assert.equal(staged.evidence.length, 1);
    assert.equal(staged.evidence[0].title, "第一章 梆子");
    assert.equal(staged.evidence[0].candidate, false);
    // 同名无内容变化返回同一候选；同名不同内容报错
    const again = changesMod.stageFields(
      {
        kind: "character",
        fields: { name: "陆知白", identity: "更楼更夫" },
        evidence: [{ field: "identity", sourceId: fieldChapter.id, quote: "陆知白是更楼更夫" }],
      },
      "再写一遍",
      fieldRun,
      fakeWorkspace,
    );
    assert.equal(again.id, staged.id);
    assert.throws(
      () =>
        changesMod.stageFields(
          {
            kind: "character",
            fields: { name: "陆知白", identity: "另一个人" },
            evidence: [{ field: "identity", sourceId: fieldChapter.id, quote: "陆知白是更楼更夫" }],
          },
          "改名",
          fieldRun,
          fakeWorkspace,
        ),
      /已有同名待审阅候选/,
    );
    // 引用必须来自已读取正文且支持字段
    assert.throws(
      () =>
        changesMod.stageFields(
          {
            kind: "world",
            fields: { title: "更漏亭", summary: "报时之处" },
            evidence: [{ field: "summary", sourceId: fieldChapter.id, quote: "并不存在的引文" }],
          },
          "新建设定",
          fieldRun,
          fakeWorkspace,
        ),
      /引用必须来自已读取正文/,
    );
    assert.throws(
      () =>
        changesMod.stageFields(
          {
            kind: "world",
            fields: { title: "更漏亭", summary: "报时之处" },
            evidence: [{ field: "content", sourceId: fieldChapter.id, quote: "陆知白是更楼更夫" }],
          },
          "新建设定",
          fieldRun,
          fakeWorkspace,
        ),
      /引用必须来自已读取正文/,
    );
    // 修改已存在资料前必须已读取
    const existingChar = repo.createCharacter(fieldNovel.id, { name: "阿箬" });
    assert.throws(
      () =>
        changesMod.stageFields(
          { kind: "character", id: existingChar.id, fields: { identity: "点灯人" } },
          "补充身份",
          fieldRun,
          fakeWorkspace,
        ),
      /修改前请先读取目标对象/,
    );
    observed.set("character:" + existingChar.id, { ...existingChar });
    const updated = changesMod.stageFields(
      { kind: "character", id: existingChar.id, fields: { identity: "点灯人" } },
      "补充身份",
      fieldRun,
      fakeWorkspace,
    );
    assert.equal(updated.targetId, existingChar.id);
    assert.equal(updated.title, "阿箬");
    assert.equal(updated.before, observed.get("character:" + existingChar.id));

    // organizeNotes：完整资料整理成功路径 + 预算拦截 + 空来源拦截
    const noteRun = makeRun(fieldNovel.id);
    const chapterChange = {
      id: "chg_prose_1", kind: "chapter", targetId: fieldChapter.id, title: "第一章 梆子", reason: "正文",
      before: {}, after: { content: "<p>陆知白是更楼更夫，腰间挂着旧梆子。</p>" }, state: "pending",
    };
    noteRun.changes.push(chapterChange);
    const noteWorkspace = { ...fakeWorkspace, observed: new Map(), cards: () => [], chapterIndex: null };
    const jsonReply = JSON.stringify({
      cards: [
        {
          kind: "character",
          fields: { name: "陆知白", identity: "更楼更夫" },
          evidence: [{ field: "identity", sourceId: "chg_prose_1", quote: "陆知白是更楼更夫" }],
        },
      ],
    });
    const mockComplete = async function* () {
      yield { type: "delta", text: jsonReply };
    };
    const organized = await changesMod.organizeNotes(
      noteRun,
      noteWorkspace,
      { novelId: fieldNovel.id, message: "从新稿整理资料" },
      mockComplete,
      0,
      new Set(["chg_prose_1"]),
    );
    assert.equal(organized.changes.length, 1);
    assert.equal(organized.changes[0].kind, "character");
    assert.equal(organized.changes[0].targetId, null);
    assert.equal(organized.changes[0].title, "陆知白");
    assert.equal(organized.changes[0].after.identity, "更楼更夫");
    assert.equal(organized.changes[0].evidence.length, 1);
    await assert.rejects(
      () =>
        changesMod.organizeNotes(
          noteRun,
          noteWorkspace,
          { novelId: fieldNovel.id, message: "整理" },
          mockComplete,
          1,
          new Set(["chg_prose_1"]),
        ),
      /超过预算|没有可用于整理/,
    );
    await assert.rejects(
      () =>
        changesMod.organizeNotes(
          makeRun(fieldNovel.id),
          noteWorkspace,
          { novelId: fieldNovel.id, message: "整理" },
          mockComplete,
          0,
          new Set(),
        ),
      /没有可用于整理的正文/,
    );

    console.log("[cr3c1] C2 passed (budget/stableJson/writerMessages/prepareMaterial/prose-edit/stageFields/organizeNotes)");
  }

  /* ================================================================
   * C3 章节操作闭环
   * ============================================================== */
  {
    const novel = repo.createNovel({ title: "章节操作契约" });
    const volA = repo.createVolume(novel.id, { title: "第一卷" });
    const volB = repo.createVolume(novel.id, { title: "第二卷" });
    const a = repo.createChapter(novel.id, { title: "第一章 巷口", volumeId: volA.id, content: "<p>第一段甲。</p><p>第二段乙。</p><p>第三段丙。</p>" });
    const b = repo.createChapter(novel.id, { title: "第二章 更楼", volumeId: volA.id, content: "<p>第一章 更楼的段落一。</p><p>段落二重叠。</p><p>段落三重叠。</p>" });
    const c = repo.createChapter(novel.id, { title: "第三章 灯下", volumeId: volB.id, content: "<p>灯下段落。</p>" });

    // chapterPositions / reindexChapters
    const positionsA = chapterDirectory.chapterPositions(novel.id, new Set([volA.id]));
    assert.deepEqual(positionsA.map((entry) => entry.id), [a.id, b.id]);
    assert.deepEqual(chapterDirectory.chapterPositions(novel.id, new Set([volA.id, volB.id])).map((e) => e.id).sort(), [a.id, b.id, c.id].sort());
    assert.equal(chapterDirectory.chapterDependencies(a.id).length, 0);

    // hasChapterConflict：待审章节改动命中目标/锚点/卷
    const conflictRun = makeRun(novel.id);
    const directoryRun = makeRun(novel.id);
    const observed = observedMap([a, b, c]);
    // rename a -> conflict run is directoryRun itself? stage a rename then check conflict
    const renameChange = chapterDirectory.stageChapterDirectoryAction(
      directoryRun,
      { id: a.id, kind: "rename", title: "第一章 巷口（改）", reason: "改标题" },
      observed,
    );
    assert.equal(renameChange.kind, "chapter");
    assert.equal(renameChange.chapterDirectory.kind, "rename");
    assert.equal(renameChange.after.title, "第一章 巷口（改）");
    assert.equal(renameChange.state, "pending");
    // 已存在待审改动时，同章节其他操作冲突
    assert.throws(
      () =>
        chapterDirectory.stageChapterDirectoryAction(
          directoryRun,
          { id: a.id, kind: "rename", title: "另一个标题", reason: "再改" },
          observed,
        ),
      /已有待审改动/,
    );
    // hasChapterConflict 直接检查
    assert.equal(chapterDirectory.hasChapterConflict(directoryRun, [a.id], new Set([volA.id])), true);
    assert.equal(chapterDirectory.hasChapterConflict(directoryRun, [c.id], new Set([volB.id])), false);
    assert.equal(chapterDirectory.hasChapterConflict(directoryRun, [a.id], new Set([volA.id]), [renameChange]), false);
    // apply / undo
    const conflictBefore = chapterDirectory.chapterPositions(novel.id, new Set([volA.id]));
    chapterDirectory.applyChapterDirectoryAction(directoryRun, renameChange);
    assert.equal(repo.getChapter(a.id).title, "第一章 巷口（改）");
    assert.equal(renameChange.state, "applied");
    assert.equal(renameChange.appliedId, a.id);
    assert.equal(renameChange.saved.title, "第一章 巷口（改）");
    chapterDirectory.undoChapterDirectoryAction(directoryRun, renameChange);
    assert.equal(repo.getChapter(a.id).title, "第一章 巷口");
    assert.equal(renameChange.state, "reverted");

    // move：b 移到 a 之前（同卷排序变更）
    const moveRun = makeRun(novel.id);
    const moveObserved = observedMap([a, b, c]);
    const moveChange = chapterDirectory.stageChapterDirectoryAction(
      moveRun,
      { id: b.id, kind: "move", anchorId: a.id, placement: "before", reason: "挪到前面" },
      moveObserved,
    );
    assert.equal(moveChange.chapterDirectory.kind, "move");
    assert.equal(moveChange.chapterDirectory.anchorId, a.id);
    assert.deepEqual(moveChange.chapterDirectory.orderBefore.map((e) => e.id), [a.id, b.id]);
    chapterDirectory.applyChapterDirectoryAction(moveRun, moveChange);
    assert.deepEqual(chapterDirectory.chapterPositions(novel.id, new Set([volA.id])).map((e) => e.id), [b.id, a.id]);
    assert.equal(moveChange.state, "applied");
    chapterDirectory.undoChapterDirectoryAction(moveRun, moveChange);
    assert.deepEqual(chapterDirectory.chapterPositions(novel.id, new Set([volA.id])).map((e) => e.id), [a.id, b.id]);
    assert.equal(moveChange.state, "reverted");
    // 无变化移动应拒绝
    assert.throws(
      () =>
        chapterDirectory.stageChapterDirectoryAction(
          makeRun(novel.id),
          { id: a.id, kind: "move", anchorId: b.id, placement: "before", reason: "无变化" },
          observedMap([a, b]),
        ),
      /内容没有变化/,
    );
    // 跨卷移动
    const crossRun = makeRun(novel.id);
    const crossChange = chapterDirectory.stageChapterDirectoryAction(
      crossRun,
      { id: c.id, kind: "move", anchorId: a.id, placement: "after", reason: "并入第一卷" },
      observedMap([a, b, c]),
    );
    chapterDirectory.applyChapterDirectoryAction(crossRun, crossChange);
    assert.equal(repo.getChapter(c.id).volumeId, volA.id);
    assert.deepEqual(chapterDirectory.chapterPositions(novel.id, new Set([volA.id])).map((e) => e.id), [a.id, c.id, b.id]);
    assert.deepEqual(chapterDirectory.chapterPositions(novel.id, new Set([volB.id])).map((e) => e.id), []);
    chapterDirectory.undoChapterDirectoryAction(crossRun, crossChange);
    assert.equal(repo.getChapter(c.id).volumeId, volB.id);
    assert.deepEqual(chapterDirectory.chapterPositions(novel.id, new Set([volA.id])).map((e) => e.id), [a.id, b.id]);

    // delete：无依赖可删可撤；有依赖被 blockers 标记且 apply 拒绝
    const deleteRun = makeRun(novel.id);
    const deleteChange = chapterDirectory.stageChapterDirectoryAction(
      deleteRun,
      { id: c.id, kind: "delete", reason: "删掉第三章" },
      observedMap([a, b, c]),
    );
    assert.equal(deleteChange.op, "delete");
    assert.deepEqual(deleteChange.chapterDirectory.blockers, []);
    chapterDirectory.applyChapterDirectoryAction(deleteRun, deleteChange);
    assert.equal(repo.getChapter(c.id), undefined);
    assert.deepEqual(chapterDirectory.chapterPositions(novel.id, new Set([volA.id, volB.id])).map((e) => e.id).sort(), [a.id, b.id].sort());
    chapterDirectory.undoChapterDirectoryAction(deleteRun, deleteChange);
    assert.ok(repo.getChapter(c.id));
    assert.equal(repo.getChapter(c.id).title, "第三章 灯下");
    assert.deepEqual(chapterDirectory.chapterPositions(novel.id, new Set([volA.id, volB.id])).map((e) => e.id).sort(), [a.id, b.id, c.id].sort());

    const blockedRun = makeRun(novel.id);
    repo.saveBlueprint(a.id, { goal: "让更夫发现早一步的梆子" });
    assert.deepEqual(chapterDirectory.chapterDependencies(a.id), ["章纲"]);
    const blockedChange = chapterDirectory.stageChapterDirectoryAction(
      blockedRun,
      { id: a.id, kind: "delete", reason: "删掉第一章" },
      observedMap([a, b, c]),
    );
    assert.deepEqual(blockedChange.chapterDirectory.blockers, ["章纲"]);
    assert.throws(() => chapterDirectory.applyChapterDirectoryAction(blockedRun, blockedChange), /仍有关联资料或会话/);

    console.log("[cr3c1] C3a passed (directory positions/conflict/rename/move/cross-volume/delete/undo)");

    // chapter-split
    const splitSource = repo.createChapter(novel.id, {
      title: "第四章 分卷",
      volumeId: volA.id,
      content: "<p>开头段落。</p><p>切分段落一。</p><p>切分段落二。</p>",
    });
    const splitRun = makeRun(novel.id);
    const splitObserved = new Map([["chapter:" + splitSource.id, repo.getChapter(splitSource.id)]]);
    const splitChange = chapterSplit.stageChapterSplit(
      splitRun,
      {
        id: splitSource.id,
        anchor: "切分段落一",
        destination: { kind: "new", title: "第五章 余波" },
        reason: "拆成两章",
      },
      splitObserved,
    );
    assert.equal(splitChange.chapterSplit.title, "第五章 余波");
    assert.equal(splitChange.after.content, "<p>开头段落。</p>");
    assert.equal(splitChange.chapterSplit.content, "<p>切分段落一。</p><p>切分段落二。</p>");
    assert.equal(splitChange.chapterSplit.orderBefore.length, 3);
    chapterSplit.applyChapterSplit(splitRun, splitChange);
    assert.equal(splitChange.state, "applied");
    assert.equal(repo.getChapter(splitSource.id).content, "<p>开头段落。</p>");
    const splitDestination = splitChange.chapterSplit.saved;
    assert.ok(splitDestination && repo.getChapter(splitDestination.id).title === "第五章 余波");
    assert.equal(repo.getChapter(splitDestination.id).content, "<p>切分段落一。</p><p>切分段落二。</p>");
    const orderedAfterSplit = repo.listChapters(novel.id, false).filter((ch) => ch.volumeId === volA.id).map((ch) => ch.id);
    assert.equal(orderedAfterSplit.indexOf(splitDestination.id), orderedAfterSplit.indexOf(splitSource.id) + 1);
    chapterSplit.undoChapterSplit(splitRun, splitChange);
    assert.equal(splitChange.state, "reverted");
    assert.equal(repo.getChapter(splitDestination.id), undefined);
    assert.equal(repo.getChapter(splitSource.id).content, "<p>开头段落。</p><p>切分段落一。</p><p>切分段落二。</p>");
    // 锚点不唯一 / 首段 / 空头拒绝
    assert.throws(
      () =>
        chapterSplit.stageChapterSplit(
          makeRun(novel.id),
          { id: splitSource.id, anchor: "切分段落", destination: { kind: "new", title: "第六章" }, reason: "拆" },
          observedMap([splitSource]),
        ),
      /无法唯一确定|拆章/,
    );
    assert.throws(
      () =>
        chapterSplit.stageChapterSplit(
          makeRun(novel.id),
          { id: splitSource.id, anchor: "开头段落", destination: { kind: "new", title: "第六章" }, reason: "拆" },
          observedMap([splitSource]),
        ),
      /拆章/,
    );
    // existing 目标：已含完整待移正文则可，
    const existingTail = repo.createChapter(novel.id, {
      title: "已存在后半章", volumeId: volA.id,
      content: "<p>切分段落一。</p><p>切分段落二。</p>",
    });
    const existingSplitRun = makeRun(novel.id);
    const existingObserved = observedMap([splitSource, existingTail]);
    const existingSplit = chapterSplit.stageChapterSplit(
      existingSplitRun,
      {
        id: splitSource.id,
        anchor: "切分段落一",
        destination: { kind: "existing", id: existingTail.id },
        reason: "合并回已有后半章",
      },
      existingObserved,
    );
    assert.equal(existingSplit.chapterSplit.existing.id, existingTail.id);
    assert.equal(existingSplit.chapterSplit.title, "已存在后半章");
    chapterSplit.applyChapterSplit(existingSplitRun, existingSplit);
    assert.equal(repo.getChapter(splitSource.id).content, "<p>开头段落。</p>");
    assert.equal(repo.getChapter(existingTail.id).content, "<p>切分段落一。</p><p>切分段落二。</p>");
    assert.equal(repo.getChapter(existingTail.id).title, "已存在后半章");
    chapterSplit.undoChapterSplit(existingSplitRun, existingSplit);
    assert.equal(repo.getChapter(existingTail.id).content, "<p>切分段落一。</p><p>切分段落二。</p>");
    // 不包含完整待移正文的 existing 拒绝
    const wrongExisting = repo.createChapter(novel.id, { title: "不完整", volumeId: volA.id, content: "<p>切分段落一。</p>" });
    assert.throws(
      () =>
        chapterSplit.stageChapterSplit(
          makeRun(novel.id),
          { id: splitSource.id, anchor: "切分段落一", destination: { kind: "existing", id: wrongExisting.id }, reason: "拆" },
          observedMap([splitSource, wrongExisting]),
        ),
      /未包含完整的待移正文/,
    );

    // chapter-pair：merge 与 transfer
    const mergeFirst = repo.createChapter(novel.id, { title: "合并上", volumeId: volB.id, content: "<p>上半章。</p>" });
    const mergeSecond = repo.createChapter(novel.id, { title: "合并下", volumeId: volB.id, content: "<p>下半章。</p>" });
    const mergeRun = makeRun(novel.id);
    const mergeChange = chapterPair.stageChapterPair(
      mergeRun,
      { kind: "merge", id: mergeFirst.id, secondId: mergeSecond.id, reason: "合成一章" },
      observedMap([mergeFirst, mergeSecond]),
    );
    assert.equal(mergeChange.chapterPair.kind, "merge");
    assert.equal(mergeChange.after.content, "<p>上半章。</p><p>下半章。</p>");
    assert.equal(mergeChange.chapterPair.moved, "<p>下半章。</p>");
    chapterPair.applyChapterPair(mergeRun, mergeChange);
    assert.equal(repo.getChapter(mergeFirst.id).content, "<p>上半章。</p><p>下半章。</p>");
    assert.equal(repo.getChapter(mergeSecond.id), undefined);
    assert.equal(mergeChange.state, "applied");
    chapterPair.undoChapterPair(mergeRun, mergeChange);
    assert.equal(repo.getChapter(mergeFirst.id).content, "<p>上半章。</p>");
    assert.equal(repo.getChapter(mergeSecond.id).content, "<p>下半章。</p>");
    assert.equal(mergeChange.state, "reverted");
    // 非相邻不能合并
    const farChapter = repo.createChapter(novel.id, { title: "隔章", volumeId: volB.id, content: "<p>远处。</p>" });
    repo.setChapterPositions(novel.id, [
      { id: mergeFirst.id, volumeId: volB.id, orderIndex: 0 },
      { id: farChapter.id, volumeId: volB.id, orderIndex: 1 },
      { id: mergeSecond.id, volumeId: volB.id, orderIndex: 2 },
    ]);
    assert.throws(
      () =>
        chapterPair.stageChapterPair(
          makeRun(novel.id),
          { kind: "merge", id: mergeFirst.id, secondId: mergeSecond.id, reason: "跨章合并" },
          observedMap([mergeFirst, mergeSecond, farChapter]),
        ),
      /只能合并同一卷中按顺序相邻/,
    );
    repo.setChapterPositions(novel.id, [
      { id: mergeFirst.id, volumeId: volB.id, orderIndex: 0 },
      { id: mergeSecond.id, volumeId: volB.id, orderIndex: 1 },
      { id: farChapter.id, volumeId: volB.id, orderIndex: 2 },
    ]);
    // 后章有依赖不能合并
    repo.saveBlueprint(mergeSecond.id, { goal: "后章目标" });
    const blockedMergeRun = makeRun(novel.id);
    const blockedMerge = chapterPair.stageChapterPair(
      blockedMergeRun,
      { kind: "merge", id: mergeFirst.id, secondId: mergeSecond.id, reason: "合并" },
      observedMap([mergeFirst, mergeSecond]),
    );
    assert.deepEqual(blockedMerge.chapterPair.blockers, ["章纲"]);
    assert.throws(() => chapterPair.applyChapterPair(blockedMergeRun, blockedMerge), /仍有关联资料或会话/);

    // transfer：移动块
    const transFirst = repo.createChapter(novel.id, { title: "转出", volumeId: volB.id, content: "<p>保留段。</p><p>移动段一。</p><p>移动段二。</p>" });
    const transSecond = repo.createChapter(novel.id, { title: "转入", volumeId: volB.id, content: "<p>接收段。</p>" });
    const transferRun = makeRun(novel.id);
    const transferChange = chapterPair.stageChapterPair(
      transferRun,
      {
        kind: "transfer",
        id: transFirst.id,
        secondId: transSecond.id,
        range: { from: "移动段一", through: "移动段二" },
        insert: { anchor: "接收段", placement: "after" },
        reason: "把这两段挪过去",
      },
      observedMap([transFirst, transSecond]),
    );
    assert.equal(transferChange.chapterPair.kind, "transfer");
    assert.equal(transferChange.chapterPair.moved, "<p>移动段一。</p><p>移动段二。</p>");
    assert.equal(transferChange.after.content, "<p>保留段。</p>");
    assert.equal(transferChange.chapterPair.nextContent, "<p>接收段。</p><p>移动段一。</p><p>移动段二。</p>");
    chapterPair.applyChapterPair(transferRun, transferChange);
    assert.equal(repo.getChapter(transFirst.id).content, "<p>保留段。</p>");
    assert.equal(repo.getChapter(transSecond.id).content, "<p>接收段。</p><p>移动段一。</p><p>移动段二。</p>");
    chapterPair.undoChapterPair(transferRun, transferChange);
    assert.equal(repo.getChapter(transFirst.id).content, "<p>保留段。</p><p>移动段一。</p><p>移动段二。</p>");
    assert.equal(repo.getChapter(transSecond.id).content, "<p>接收段。</p>");
    // edge 范围与越界
    assert.throws(
      () =>
        chapterPair.stageChapterPair(
          makeRun(novel.id),
          {
            kind: "transfer", id: transFirst.id, secondId: transSecond.id,
            range: { edge: "end", count: 99 }, insert: { edge: "end" }, reason: "移动",
          },
          observedMap([transFirst, transSecond]),
        ),
      /没有这么多段落/,
    );
    // transfer undo 后第二篇被修改时拒绝撤回
    const transferRun2 = makeRun(novel.id);
    const transferChange2 = chapterPair.stageChapterPair(
      transferRun2,
      {
        kind: "transfer", id: transFirst.id, secondId: transSecond.id,
        range: { edge: "start", count: 1 }, insert: { edge: "start" }, reason: "移动首段",
      },
      observedMap([transFirst, transSecond]),
    );
    chapterPair.applyChapterPair(transferRun2, transferChange2);
    repo.updateChapter(transSecond.id, { content: "<p>被外部修改。</p>" });
    assert.throws(() => chapterPair.undoChapterPair(transferRun2, transferChange2), /已有后续修改/);
    // 还原现场
    repo.updateChapter(transSecond.id, { content: "<p>接收段。</p>" });
    repo.updateChapter(transFirst.id, { content: "<p>保留段。</p><p>移动段一。</p><p>移动段二。</p>" });

    console.log("[cr3c1] C3b passed (split new/existing, pair merge/transfer apply/undo & guards)");

    // chapter-batch：标题 + 过渡 + 移动 + 回滚
    const batchNovel = repo.createNovel({ title: "批量整理契约" });
    const batchVol = repo.createVolume(batchNovel.id, { title: "卷" });
    const b1 = repo.createChapter(batchNovel.id, { title: "甲章", volumeId: batchVol.id, content: "<p>甲段一。</p><p>甲段二。</p><p>共享尾段。</p>" });
    const b2 = repo.createChapter(batchNovel.id, { title: "乙章", volumeId: batchVol.id, content: "<p>共享尾段。</p>" });
    const batchRun = makeRun(batchNovel.id);
    const batchObserved = observedMap([b1, b2]);
    const batchChange = chapterBatch.stageChapterBatch(
      batchRun,
      {
        changes: [
          { id: b1.id, title: "甲章改名", transition: { edge: "end", text: "过渡一句" } },
          { id: b2.id, summary: "乙章摘要" },
        ],
        moves: [{ id: b2.id, anchorId: b1.id, placement: "before" }],
        reason: "整理这一卷",
      },
      batchObserved,
      new Map([[b1.id, 1000], [b2.id, 1000]]),
    );
    assert.equal(batchChange.chapterBatch.volumeId, batchVol.id);
    assert.equal(batchChange.chapterBatch.entries.length, 2);
    const e1 = batchChange.chapterBatch.entries.find((entry) => entry.before.id === b1.id);
    const e2 = batchChange.chapterBatch.entries.find((entry) => entry.before.id === b2.id);
    assert.equal(e1.after.title, "甲章改名");
    assert.equal(e1.after.content, "<p>甲段一。</p><p>甲段二。</p><p>共享尾段。</p><p>过渡一句</p>");
    assert.equal(e2.after.summary, "乙章摘要");
    assert.deepEqual(batchChange.chapterBatch.orderAfter.map((entry) => entry.id), [b2.id, b1.id]);
    chapterBatch.applyChapterBatch(batchRun, batchChange);
    assert.equal(batchChange.state, "applied");
    assert.equal(repo.getChapter(b1.id).title, "甲章改名");
    assert.equal(repo.getChapter(b1.id).content, "<p>甲段一。</p><p>甲段二。</p><p>共享尾段。</p><p>过渡一句</p>");
    assert.equal(repo.getChapter(b2.id).summary, "乙章摘要");
    assert.deepEqual(repo.listChapters(batchNovel.id, false).filter((ch) => ch.volumeId === batchVol.id).map((ch) => ch.id), [b2.id, b1.id]);
    chapterBatch.undoChapterBatch(batchRun, batchChange);
    assert.equal(batchChange.state, "reverted");
    assert.equal(repo.getChapter(b1.id).title, "甲章");
    assert.equal(repo.getChapter(b1.id).content, "<p>甲段一。</p><p>甲段二。</p><p>共享尾段。</p>");
    assert.equal(repo.getChapter(b2.id).summary, "");
    assert.deepEqual(repo.listChapters(batchNovel.id, false).filter((ch) => ch.volumeId === batchVol.id).map((ch) => ch.id), [b1.id, b2.id]);
    // 同卷冲突与重复改动校验
    assert.throws(
      () =>
        chapterBatch.stageChapterBatch(
          makeRun(batchNovel.id),
          { changes: [{ id: b1.id, title: "x" }, { id: b1.id, title: "y" }], moves: [], reason: "重复" },
          observedMap([b1, b2]),
          new Map(),
        ),
      /改动重复/,
    );
    assert.throws(
      () =>
        chapterBatch.stageChapterBatch(
          makeRun(batchNovel.id),
          { changes: [], moves: [{ id: b1.id, anchorId: b1.id, placement: "before" }], reason: "自移" },
          observedMap([b1, b2]),
          new Map(),
        ),
      /另一章作为移动位置/,
    );
    // 重复章尾：至少 2 个共享尾段才足够作为证据；suggestChapterTailRepair 给出建议
    repo.updateChapter(b1.id, { content: "<p>甲段一。</p><p>甲段二。</p><p>共享尾一。</p><p>共享尾二。</p>" });
    repo.updateChapter(b2.id, { content: "<p>共享尾一。</p><p>共享尾二。</p>" });
    const tailSuggestion = chapterBatch.suggestChapterTailRepair(batchNovel.id, b1.id);
    assert.ok(tailSuggestion);
    assert.equal(tailSuggestion.duplicateTailIn, b2.id);
    assert.equal(tailSuggestion.paragraphs, 2);
    const tailRun = makeRun(batchNovel.id);
    const tailChange = chapterBatch.stageChapterBatch(
      tailRun,
      { changes: [{ id: b1.id, duplicateTailIn: b2.id }], moves: [], reason: "去掉重复章尾" },
      observedMap([repo.getChapter(b1.id), repo.getChapter(b2.id)]),
      new Map([[b1.id, 1000], [b2.id, 1000]]),
    );
    const tailEntry = tailChange.chapterBatch.entries.find((entry) => entry.before.id === b1.id);
    assert.equal(tailEntry.removedBlocks, 2);
    assert.equal(tailEntry.removedText, "<p>共享尾一。</p><p>共享尾二。</p>");
    assert.equal(tailEntry.after.content, "<p>甲段一。</p><p>甲段二。</p>");
    chapterBatch.applyChapterBatch(tailRun, tailChange);
    assert.equal(repo.getChapter(b1.id).content, "<p>甲段一。</p><p>甲段二。</p>");
    assert.equal(repo.getChapter(b2.id).content, "<p>共享尾一。</p><p>共享尾二。</p>");
    chapterBatch.undoChapterBatch(tailRun, tailChange);
    assert.equal(repo.getChapter(b1.id).content, "<p>甲段一。</p><p>甲段二。</p><p>共享尾一。</p><p>共享尾二。</p>");
    // 无重复尾段时拒绝
    assert.throws(
      () =>
        chapterBatch.stageChapterBatch(
          makeRun(batchNovel.id),
          { changes: [{ id: b2.id, duplicateTailIn: b1.id }], moves: [], reason: "无重复" },
          observedMap([repo.getChapter(b1.id), repo.getChapter(b2.id)]),
          new Map(),
        ),
      /未找到可安全截去的重复章尾/,
    );
    // 摘要要求读完整章
    assert.throws(
      () =>
        chapterBatch.stageChapterBatch(
          makeRun(batchNovel.id),
          { changes: [{ id: b1.id, summary: "写摘要" }], moves: [], reason: "补摘要" },
          observedMap([repo.getChapter(b1.id), repo.getChapter(b2.id)]),
          new Map([[b1.id, 1]]),
        ),
      /填写章节摘要前请按 nextOffset 读完整章正文/,
    );

    console.log("[cr3c1] C3c passed (batch organize/tails/summary guards/undo & suggestions)");
    console.log("[cr3c1] ALL GROUPS PASSED");
  }
} finally {
  try {
    if (typeof db?.closeDatabase === "function") db.closeDatabase();
  } catch {
    /* 清理失败不掩盖断言错误 */
  }
  fs.rmSync(dir, { recursive: true, force: true });
}
