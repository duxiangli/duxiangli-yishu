/**
 * AgentReview 未改动上下文段落可视化批改单元测试与端到端落盘/撤回验收：
 * 1. 同段组合执行「划线删除 + 划线替换 + 后方插入」，断言 renderMarkupSegments 片段顺序与 composeMarkupText 100% 精准，且重叠区间安全拦截；
 * 2. 单点撤销其中一条 MarkupOp 后，其余批改偏移量与合成结果不受破坏；
 * 3. 端到端 applyChanges 原子落盘「AI 改动块 + 未改动块手动批改 + 段后新增段落 + 整段划删」，
 *    验证锁金句防护与 reanchorChapterLocks、纯手动批改（0 AI 块）可独立落盘，以及单步 Undo 字节级恢复原章。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-review-markup-"));
const dbPath = path.join(tmpDir, "yanfield.db");

process.env.YANFIELD_DB_PATH = dbPath;
process.env.YANFIELD_DATA_DIR = tmpDir;

const entryFile = path.join(tmpDir, "entry.ts");
const outFile = path.join(tmpDir, "bundle.mjs");
fs.writeFileSync(
  entryFile,
  `
export * as dbMod from "${path.join(root, "src/yanfield/lib/db/index.ts").replace(/\\/g, "/")}";
export * as blocksMod from "${path.join(root, "src/yanfield/lib/diff/blocks.ts").replace(/\\/g, "/")}";
export * as reviewMod from "${path.join(root, "src/yanfield/lib/editor/agent-review.ts").replace(/\\/g, "/")}";
export * as hunksMod from "${path.join(root, "src/yanfield/lib/editor/review-hunks.ts").replace(/\\/g, "/")}";
export * as markupMod from "${path.join(root, "src/yanfield/lib/editor/review-markup.ts").replace(/\\/g, "/")}";
export * as repo from "${path.join(root, "src/yanfield/lib/repo.ts").replace(/\\/g, "/")}";
export * as storeMod from "${path.join(root, "src/yanfield/lib/ai/agent/store.ts").replace(/\\/g, "/")}";
export * as locksRepo from "${path.join(root, "src/yanfield/lib/locks/repo.ts").replace(/\\/g, "/")}";
`,
  "utf8",
);

await esbuild.build({
  entryPoints: [entryFile],
  bundle: true,
  platform: "node",
  format: "esm",
  outfile: outFile,
  external: ["node:sqlite"],
  alias: { "@": path.join(root, "src/yanfield") },
  logLevel: "silent",
});

const mod = await import(pathToFileURL(outFile).href);

try {
  // 确认数据库 schema 未变动（保持 SCHEMA_VERSION = 19）
  const userVer = mod.dbMod.getDb().prepare("PRAGMA user_version").get().user_version;
  assert.equal(userVer, 19, "数据库 user_version 必须保持 19 不变");

  // =========================================================================
  // Case 1: 同段组合「划线删除 + 划线替换 + 后方插入」+ 重叠冲突拦截
  // =========================================================================
  const originalPara = "夜雾浓重，陆沉竟然提着旧灯笼走上跳板，回头看了一眼码头。";
  // 索引核对：
  // 「竟然」: index 7..9
  // 「跳板」: index 16..18
  // 「码头」后(句号前): offset 26
  const idxJingran = originalPara.indexOf("竟然");
  const idxTiaoban = originalPara.indexOf("跳板");
  const idxAfterMatou = originalPara.indexOf("码头") + "码头".length;

  let ops = [];
  let r = mod.markupMod.addMarkupOp(
    ops,
    { id: "op_del", type: "delete", start: idxJingran, end: idxJingran + 2 },
    originalPara.length,
  );
  assert.equal(r.ok, true);
  ops = r.ops;

  r = mod.markupMod.addMarkupOp(
    ops,
    { id: "op_rep", type: "replace", start: idxTiaoban, end: idxTiaoban + 2, text: "搭板" },
    originalPara.length,
  );
  assert.equal(r.ok, true);
  ops = r.ops;

  r = mod.markupMod.addMarkupOp(
    ops,
    { id: "op_ins", type: "insert", offset: idxAfterMatou, text: "的孤灯" },
    originalPara.length,
  );
  assert.equal(r.ok, true);
  ops = r.ops;

  // 重叠区间必须安全拒绝，不得破坏已有 ops
  const conflictRes = mod.markupMod.addMarkupOp(
    ops,
    { id: "op_bad", type: "delete", start: idxTiaoban - 1, end: idxTiaoban + 1 },
    originalPara.length,
  );
  assert.equal(conflictRes.ok, false, "重叠区间必须被安全拦截");
  assert.equal(conflictRes.ops.length, 3, "拦截失败不得污染原有 ops");

  const segs = mod.markupMod.renderMarkupSegments(originalPara, ops);
  assert.deepEqual(
    segs.map((s) => ({ type: s.type, text: s.text, opId: "opId" in s ? s.opId : undefined })),
    [
      { type: "plain", text: "夜雾浓重，陆沉", opId: undefined },
      { type: "deleted", text: "竟然", opId: "op_del" },
      { type: "plain", text: "提着旧灯笼走上", opId: undefined },
      { type: "deleted", text: "跳板", opId: "op_rep" },
      { type: "inserted", text: "搭板", opId: "op_rep" },
      { type: "plain", text: "，回头看了一眼码头", opId: undefined },
      { type: "inserted", text: "的孤灯", opId: "op_ins" },
      { type: "plain", text: "。", opId: undefined },
    ],
    "renderMarkupSegments 片段顺序、文本与 opId 必须 100% 精准",
  );

  const composedAll = mod.markupMod.composeMarkupText(originalPara, ops);
  assert.equal(
    composedAll,
    "夜雾浓重，陆沉提着旧灯笼走上搭板，回头看了一眼码头的孤灯。",
    "composeMarkupText 必须精确合成组合批改结果",
  );
  console.log("[agent-review-markup] Case 1 passed (delete + replace + insert + overlap guard)");

  // =========================================================================
  // Case 2: 单点撤销中间 op_rep 后，其余 op_del 与 op_ins 偏移与结果不受破坏
  // =========================================================================
  const afterRemoveRep = mod.markupMod.removeMarkupOp(ops, "op_rep");
  assert.equal(afterRemoveRep.length, 2);
  const composedAfterRemove = mod.markupMod.composeMarkupText(originalPara, afterRemoveRep);
  assert.equal(
    composedAfterRemove,
    "夜雾浓重，陆沉提着旧灯笼走上跳板，回头看了一眼码头的孤灯。",
    "撤销 op_rep 后「跳板」应恢复，而删「竟然」与插「的孤灯」必须保持精准无偏移",
  );
  console.log("[agent-review-markup] Case 2 passed (single-op undo preserves remaining offsets)");

  // =========================================================================
  // Case 3: 端到端 applyChanges 原子落盘（AI 改动 + 未改动段手动批改 + 段后加段 + 整段划删）+ 锁金句 + 单步 Undo
  // =========================================================================
  const novel = mod.repo.createNovel({ title: "审阅批改测试书" });
  const beforeHtml = [
    "<p>第一段：江风如刀，这是不可动摇的锁金句。</p>",
    "<p>第二段：腕口粗的毛竹竟然当场被巨力压成两截！</p>",
    `<p>${originalPara}</p>`,
    "<p>第四段：这是待整段划删的冗余过渡句。</p>",
  ].join("\n");
  const afterAiHtml = [
    "<p>第一段：江风如刀，这是不可动摇的锁金句。</p>",
    "<p>第二段：杯口粗的毛竹当场被巨力压成两截！</p>",
    `<p>${originalPara}</p>`,
    "<p>第四段：这是待整段划删的冗余过渡句。</p>",
  ].join("\n");

  const chapter = mod.repo.createChapter(novel.id, { title: "第一章 审阅批改", content: beforeHtml });
  const lock = mod.locksRepo.createChapterLock({
    novelId: novel.id,
    chapterId: chapter.id,
    quote: "这是不可动摇的锁金句",
    occurrenceIndex: 0,
  });
  assert.equal(lock.status, "active");

  const beforeBlocks = mod.blocksMod.splitBlocks(beforeHtml);
  assert.equal(beforeBlocks.length, 4);
  const units = mod.reviewMod.reviewUnits(beforeHtml, afterAiHtml);
  assert.equal(units.length, 1, "AI 仅改动了第 2 段");

  // 构造 AgentRun（挂 pending chapter change）
  const createPendingRun = (runId) => {
    const freshChap = mod.repo.getChapter(chapter.id);
    const run = {
      id: runId,
      novelId: novel.id,
      chapterId: chapter.id,
      request: "审阅修订测试",
      status: "ready",
      summary: "已提交修订",
      error: "",
      steps: [],
      changes: [
        {
          id: `${runId}_chg`,
          kind: "chapter",
          op: "update",
          targetId: chapter.id,
          title: freshChap.title,
          before: freshChap,
          after: { content: afterAiHtml },
          state: "pending",
          reason: "AI 修订第 2 段",
        },
      ],
      references: [],
      usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0, latencyMs: 0 },
      model: "mock",
      provider: "mock",
      preview: "",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    mod.storeMod.saveRun(run);
    return run;
  };

  // 3a) 若手动划删了含锁金句的第 1 段，服务端必须以 409 LOCK_VIOLATION 拒绝且不改库
  const runBlocked = createPendingRun("run_lock_block");
  const blockedManual = {
    blocks: { 0: { deleteBlock: true } },
    insertBlocksAfter: {},
  };
  const blockedPayload = mod.markupMod.buildUnifiedReviewCommit({
    beforeBlocks,
    units,
    unitDrafts: {},
    manualState: blockedManual,
    mode: "all",
  });
  assert.throws(
    () =>
      mod.storeMod.applyChanges(runBlocked.id, [
        {
          id: runBlocked.changes[0].id,
          blocks: blockedPayload.blocks,
          manualBlockOverrides: blockedPayload.manualBlockOverrides,
        },
      ]),
    (err) => err && err.status === 409 && err.details?.code === "LOCK_VIOLATION",
    "手动划删包含锁金句的未改动段落必须触发 409 LOCK_VIOLATION",
  );
  assert.equal(mod.repo.getChapter(chapter.id).content, beforeHtml, "被锁金句阻断后原章必须原封不动");

  // 3b) 合法联合提交：AI 改动第 2 段（仅留删「竟然」+ 微调为「碗口」）+ 第 3 段组合批改 + 第 3 段后新增一段 + 整段划删第 4 段
  const runCombined = createPendingRun("run_combined");
  const unitDrafts = {
    [units[0].id]: mod.hunksMod.applyUnitCustomText(undefined, "第二段：碗口粗的毛竹当场被巨力压成两截！"),
  };
  const manualState = {
    blocks: {
      2: { ops },
      3: { deleteBlock: true },
    },
    insertBlocksAfter: {
      2: ["新增段落：远岸钟声沉沉传来，水面泛起细碎涟漪。"],
    },
  };
  const stats = mod.markupMod.summarizeManualEdits(beforeBlocks, manualState, new Set([units[0].id]));
  assert.equal(stats.editedBlockCount, 2, "应统计 2 个有手动批改的未改动段（第 3 段批改 + 第 4 段删段）");
  assert.equal(stats.insertedParagraphCount, 1, "应统计 1 个新增段落");
  assert.equal(stats.totalMarks, 5, "3 条区间批改 + 1 处整段删 + 1 个新增段 = 5 处手动批改");

  const combinedPayload = mod.markupMod.buildUnifiedReviewCommit({
    beforeBlocks,
    units,
    unitDrafts,
    manualState,
    mode: "reviewed",
  });
  assert.equal(combinedPayload.hasAnyChanges, true);
  assert.deepEqual(combinedPayload.blocks, [units[0].id]);
  assert.equal(combinedPayload.blockOverrides[units[0].id], "第二段：碗口粗的毛竹当场被巨力压成两截！");
  assert.equal(
    combinedPayload.manualBlockOverrides[beforeBlocks[2].id],
    "夜雾浓重，陆沉提着旧灯笼走上搭板，回头看了一眼码头的孤灯。",
  );
  assert.equal(combinedPayload.manualBlockOverrides[beforeBlocks[3].id], null);
  assert.deepEqual(combinedPayload.manualInsertAfter[beforeBlocks[2].id], [
    "新增段落：远岸钟声沉沉传来，水面泛起细碎涟漪。",
  ]);

  const appliedRun = mod.storeMod.applyChanges(runCombined.id, [
    {
      id: runCombined.changes[0].id,
      blocks: combinedPayload.blocks,
      blockOverrides: combinedPayload.blockOverrides,
      manualBlockOverrides: combinedPayload.manualBlockOverrides,
      manualInsertAfter: combinedPayload.manualInsertAfter,
    },
  ]);
  assert.equal(appliedRun.changes[0].state, "applied");

  const savedContent = mod.repo.getChapter(chapter.id).content;
  assert.ok(savedContent.includes("<p>第一段：江风如刀，这是不可动摇的锁金句。</p>"), "第 1 段锁金句原样保留");
  assert.ok(savedContent.includes("<p>第二段：碗口粗的毛竹当场被巨力压成两截！</p>"), "AI 改动块微调结果已落盘");
  assert.ok(
    savedContent.includes("<p>夜雾浓重，陆沉提着旧灯笼走上搭板，回头看了一眼码头的孤灯。</p>"),
    "第 3 段未改动上下文组合批改结果已落盘",
  );
  assert.ok(
    savedContent.includes("<p>新增段落：远岸钟声沉沉传来，水面泛起细碎涟漪。</p>"),
    "第 3 段后新增段落已生成标准 <p> 并落盘",
  );
  assert.ok(!savedContent.includes("这是待整段划删的冗余过渡句"), "第 4 段整段划删已移除");

  const locksAfterApply = mod.locksRepo.listChapterLockViews(chapter.id);
  assert.equal(locksAfterApply.length, 1);
  assert.equal(locksAfterApply[0].status, "active", "落盘后锁金句必须保持 active 并精准重锚");
  assert.equal(locksAfterApply[0].paragraphIndex, 0);

  // 单步 Undo 必须字节级恢复整章原貌
  const undoneRun = mod.storeMod.undoChanges(runCombined.id);
  assert.equal(undoneRun.changes[0].state, "reverted");
  assert.equal(
    mod.repo.getChapter(chapter.id).content,
    beforeHtml,
    "单步 Undo 必须字节级恢复整章原貌（同时撤销 AI 改动 + 手动批改 + 新增段落 + 删段）",
  );
  const locksAfterUndo = mod.locksRepo.listChapterLockViews(chapter.id);
  assert.equal(locksAfterUndo[0].status, "active", "Undo 后锁金句锚点必须保持 active");

  // 3c) 仅保留手动批改（全部 AI 改动都被作者还原 -> blocks: []）也必须允许落盘并支持单步 Undo
  const runManualOnly = createPendingRun("run_manual_only");
  const manualOnlyPayload = mod.markupMod.buildUnifiedReviewCommit({
    beforeBlocks,
    units,
    unitDrafts: { [units[0].id]: mod.hunksMod.revertWholeUnit() },
    manualState: {
      blocks: { 2: { ops } },
      insertBlocksAfter: {},
    },
    mode: "reviewed",
  });
  assert.equal(manualOnlyPayload.hasAnyChanges, true);
  assert.deepEqual(manualOnlyPayload.blocks, [], "AI 改动全部还原时 blocks 应为空数组");
  mod.storeMod.applyChanges(runManualOnly.id, [
    {
      id: runManualOnly.changes[0].id,
      blocks: manualOnlyPayload.blocks,
      manualBlockOverrides: manualOnlyPayload.manualBlockOverrides,
    },
  ]);
  const manualOnlySaved = mod.repo.getChapter(chapter.id).content;
  assert.ok(manualOnlySaved.includes("腕口粗的毛竹竟然当场被巨力压成两截"), "AI 改动块应保持原文");
  assert.ok(manualOnlySaved.includes("走上搭板，回头看了一眼码头的孤灯"), "纯手动批改应成功落盘");
  mod.storeMod.undoChanges(runManualOnly.id);
  assert.equal(mod.repo.getChapter(chapter.id).content, beforeHtml, "纯手动批改单步 Undo 必须字节级恢复原章");

  console.log("[agent-review-markup] Case 3 passed (atomic AI+manual commit, lock guard, manual-only commit, byte-exact undo)");
  console.log("[agent-review-markup] ALL 3 CASES PASSED");
} finally {
  try {
    mod.dbMod.closeDb();
  } catch {
    /* ignore */
  }
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    /* ignore Windows file lock cleanup race */
  }
}
