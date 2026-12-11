/**
 * AgentReview 段内逐处（改动点级）审阅与原地微调单元测试：
 * 1. 同段多处改动点（模拟「腕口 → 杯口」+「删『竟然』」）：独立开关任意一处精准拼接最终段落；
 * 2. 局部开关后再进行原地微调 customText（杯口 → 碗口），确认最终写回文本为「碗口粗的毛竹当场被巨力压成两截！」；
 * 3. 触发整段「还原」清空逐处开关与手动微调，完全恢复原文；「重置为 AI 建议」退回自动 diff 态；
 * 4. 服务端 applyChanges(blockOverrides) 完整保留块级 HTML/块间空白、支持 undo 与锁金句校验，且与 prose-purity-gate 完全兼容。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-review-hunks-"));
const dbPath = path.join(tmpDir, "yanfield.db");

process.env.YANFIELD_DB_PATH = dbPath;
process.env.YANFIELD_DATA_DIR = tmpDir;

const entryFile = path.join(tmpDir, "entry.ts");
const outFile = path.join(tmpDir, "bundle.mjs");
fs.writeFileSync(
  entryFile,
  `
export * as blocksMod from "${path.join(root, "src/yanfield/lib/diff/blocks.ts").replace(/\\/g, "/")}";
export * as reviewMod from "${path.join(root, "src/yanfield/lib/editor/agent-review.ts").replace(/\\/g, "/")}";
export * as hunksMod from "${path.join(root, "src/yanfield/lib/editor/review-hunks.ts").replace(/\\/g, "/")}";
export * as purityMod from "${path.join(root, "src/yanfield/lib/ai/agent/prose-purity-gate.ts").replace(/\\/g, "/")}";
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
});

const mod = await import(pathToFileURL(outFile).href);

try {
  const beforeHtml = [
    "<h2>第三章 断竹</h2>",
    "\n\n",
    "<p>腕口粗的毛竹竟然当场被巨力压成两截！</p>",
    "\n",
    "<blockquote>陆沉收刀入鞘，目光未离断口。</blockquote>",
  ].join("");
  const afterHtml = [
    "<h2>第三章 断竹</h2>",
    "\n\n",
    "<p>杯口粗的毛竹当场被巨力压成两截！</p>",
    "\n",
    "<blockquote>陆沉收刀入鞘，目光未离断口。</blockquote>",
  ].join("");

  const diff = mod.blocksMod.diffBlocks(beforeHtml, afterHtml);
  const units = mod.reviewMod.reviewUnits(beforeHtml, afterHtml);
  assert.equal(units.length, 1, "应产出 1 个文字修订单元");
  const unit = units[0];
  assert.equal(unit.type, "changed");

  // =========================================================================
  // Case 1: 同段多处改动点（腕→杯 + 删「竟然」）独立开关
  // =========================================================================
  {
    const { hunks } = mod.hunksMod.getUnitInlineHunks(unit);
    assert.equal(hunks.length, 2, `应拆出 2 个独立改动点，实际 ${hunks.length}`);
    assert.deepEqual(
      hunks.map((h) => ({ id: h.id, kind: h.kind, before: h.beforeText, after: h.afterText })),
      [
        { id: "h0", kind: "replace", before: "腕", after: "杯" },
        { id: "h1", kind: "delete", before: "竟然", after: "" },
      ],
    );

    // 1a) 退回「腕→杯」，仅保留「删『竟然』」
    const draftKeepDeleteOnly = mod.hunksMod.toggleUnitHunk(unit, undefined, "h0");
    const outcomeKeepDeleteOnly = mod.hunksMod.resolveUnitReview(unit, draftKeepDeleteOnly);
    assert.equal(outcomeKeepDeleteOnly.reviewed, true);
    assert.equal(outcomeKeepDeleteOnly.willApply, true);
    assert.equal(outcomeKeepDeleteOnly.isPartial, true);
    assert.equal(outcomeKeepDeleteOnly.acceptedHunks, 1);
    assert.equal(outcomeKeepDeleteOnly.totalHunks, 2);
    assert.equal(outcomeKeepDeleteOnly.needsOverride, true);
    assert.equal(outcomeKeepDeleteOnly.effectiveText, "腕口粗的毛竹当场被巨力压成两截！");

    const payload1a = mod.hunksMod.buildReviewCommitPayload(units, { [unit.id]: draftKeepDeleteOnly }, "reviewed");
    assert.deepEqual(payload1a.blocks, [unit.id]);
    assert.equal(payload1a.blockOverrides[unit.id], "腕口粗的毛竹当场被巨力压成两截！");
    const merged1a = mod.blocksMod.applyBlockDiff(beforeHtml, diff, payload1a.blocks, payload1a.blockOverrides);
    assert.equal(
      merged1a,
      "<h2>第三章 断竹</h2>\n\n<p>腕口粗的毛竹当场被巨力压成两截！</p>\n<blockquote>陆沉收刀入鞘，目光未离断口。</blockquote>",
      "部分采纳时必须精准拼接目标段落并原样保留周围块与空白",
    );

    // 1b) 退回「删『竟然』」，仅保留「腕→杯」
    const draftKeepReplaceOnly = mod.hunksMod.toggleUnitHunk(unit, undefined, "h1");
    const outcomeKeepReplaceOnly = mod.hunksMod.resolveUnitReview(unit, draftKeepReplaceOnly);
    assert.equal(outcomeKeepReplaceOnly.isPartial, true);
    assert.equal(outcomeKeepReplaceOnly.acceptedHunks, 1);
    assert.equal(outcomeKeepReplaceOnly.effectiveText, "杯口粗的毛竹竟然当场被巨力压成两截！");

    const payload1b = mod.hunksMod.buildReviewCommitPayload(units, { [unit.id]: draftKeepReplaceOnly }, "reviewed");
    const merged1b = mod.blocksMod.applyBlockDiff(beforeHtml, diff, payload1b.blocks, payload1b.blockOverrides);
    assert.ok(merged1b.includes("<p>杯口粗的毛竹竟然当场被巨力压成两截！</p>"));

    // 1c) 两处全部退回（0/2）-> 生效文本等于原文，不触发写入
    const draftAllRevertedByHunks = mod.hunksMod.toggleUnitHunk(unit, draftKeepDeleteOnly, "h1");
    const outcomeZero = mod.hunksMod.resolveUnitReview(unit, draftAllRevertedByHunks);
    assert.equal(outcomeZero.acceptedHunks, 0);
    assert.equal(outcomeZero.willApply, false);
    assert.equal(outcomeZero.effectiveText, "腕口粗的毛竹竟然当场被巨力压成两截！");
    const payloadZero = mod.hunksMod.buildReviewCommitPayload(units, { [unit.id]: draftAllRevertedByHunks }, "reviewed");
    assert.deepEqual(payloadZero.blocks, []);
    console.log("[agent-review-hunks] Case 1 passed (multi-hunk independent toggles & precise paragraph merge)");
  }

  // =========================================================================
  // Case 2: 局部开关后再原地微调 customText（杯口 → 碗口）+ 重置为 AI 建议
  // =========================================================================
  {
    // 先局部开关（模拟先退回 h0 再切回 h0，或直接基于当前生效文本进入微调）
    let draft = mod.hunksMod.toggleUnitHunk(unit, undefined, "h0");
    assert.equal(mod.hunksMod.resolveUnitReview(unit, draft).effectiveText, "腕口粗的毛竹当场被巨力压成两截！");
    draft = mod.hunksMod.toggleUnitHunk(unit, draft, "h0");
    const initialForEdit = mod.hunksMod.resolveUnitReview(unit, draft).effectiveText;
    assert.equal(initialForEdit, "杯口粗的毛竹当场被巨力压成两截！", "进入微调时的初始值应反映当前生效文本");

    // 作者把「杯口」改成「碗口」
    const editedText = initialForEdit.replace("杯口", "碗口");
    const customDraft = mod.hunksMod.applyUnitCustomText(draft, editedText);
    const customOutcome = mod.hunksMod.resolveUnitReview(unit, customDraft);
    assert.equal(customOutcome.reviewed, true);
    assert.equal(customOutcome.willApply, true);
    assert.equal(customOutcome.isCustomized, true);
    assert.equal(customOutcome.isPartial, false);
    assert.equal(customOutcome.needsOverride, true);
    assert.equal(customOutcome.effectiveText, "碗口粗的毛竹当场被巨力压成两截！");

    const payload = mod.hunksMod.buildReviewCommitPayload(units, { [unit.id]: customDraft }, "reviewed");
    assert.deepEqual(payload.blocks, [unit.id]);
    assert.equal(payload.blockOverrides[unit.id], "碗口粗的毛竹当场被巨力压成两截！");
    const merged = mod.blocksMod.applyBlockDiff(beforeHtml, diff, payload.blocks, payload.blockOverrides);
    assert.equal(
      merged,
      "<h2>第三章 断竹</h2>\n\n<p>碗口粗的毛竹当场被巨力压成两截！</p>\n<blockquote>陆沉收刀入鞘，目光未离断口。</blockquote>",
      "最终写回文本必须为「碗口粗的毛竹当场被巨力压成两截！」且不破坏段落格式",
    );

    // 点击整段「保留」在已微调态下保留 customText 并折叠确认
    const acceptedCustom = mod.hunksMod.acceptWholeUnit(customDraft);
    assert.equal(acceptedCustom.decision, true);
    assert.equal(acceptedCustom.customText, "碗口粗的毛竹当场被巨力压成两截！");
    assert.equal(mod.hunksMod.resolveUnitReview(unit, acceptedCustom).effectiveText, "碗口粗的毛竹当场被巨力压成两截！");

    // 点击「重置为 AI 建议」清空微调退回自动 diff 态
    const resetDraft = mod.hunksMod.resetUnitToAiSuggestion();
    const resetOutcome = mod.hunksMod.resolveUnitReview(unit, resetDraft);
    assert.equal(resetOutcome.isCustomized, false);
    assert.equal(resetOutcome.reviewed, false);
    assert.equal(resetOutcome.effectiveText, "杯口粗的毛竹当场被巨力压成两截！");
    console.log("[agent-review-hunks] Case 2 passed (partial toggle -> inline customText -> exact commit & reset to AI)");
  }

  // =========================================================================
  // Case 3: 整段「还原」彻底清空逐处开关与手动微调，完全恢复原文
  // =========================================================================
  {
    const partial = mod.hunksMod.toggleUnitHunk(unit, undefined, "h0");
    const customized = mod.hunksMod.applyUnitCustomText(partial, "碗口粗的毛竹当场被巨力压成两截！");
    assert.equal(mod.hunksMod.resolveUnitReview(unit, customized).isCustomized, true);

    const reverted = mod.hunksMod.revertWholeUnit();
    assert.equal(reverted.decision, false);
    assert.equal(reverted.hunkChoices, undefined, "还原必须清空逐处开关");
    assert.equal(reverted.customText, undefined, "还原必须清空手动微调");

    const revertedOutcome = mod.hunksMod.resolveUnitReview(unit, reverted);
    assert.equal(revertedOutcome.reviewed, true);
    assert.equal(revertedOutcome.willApply, false);
    assert.equal(revertedOutcome.isCustomized, false);
    assert.equal(revertedOutcome.isPartial, false);
    assert.equal(revertedOutcome.acceptedHunks, 0);
    assert.equal(revertedOutcome.effectiveText, "腕口粗的毛竹竟然当场被巨力压成两截！");

    assert.deepEqual(mod.hunksMod.buildReviewCommitPayload(units, { [unit.id]: reverted }, "reviewed").blocks, []);
    assert.deepEqual(mod.hunksMod.buildReviewCommitPayload(units, { [unit.id]: reverted }, "all").blocks, []);
    console.log("[agent-review-hunks] Case 3 passed (whole-paragraph revert clears hunks & customText, restores original)");
  }

  // =========================================================================
  // Case 4: 服务端 applyChanges(blockOverrides) 落盘 + 锁金句校验 + Undo + prose-purity-gate 兼容
  // =========================================================================
  {
    const novel = mod.repo.createNovel({ title: "审阅微调验收书" });
    const vol = mod.repo.createVolume(novel.id, { title: "第一卷" });
    const chapter = mod.repo.createChapter(novel.id, {
      title: "第三章 断竹",
      volumeId: vol.id,
      content: beforeHtml,
    });
    // 给未改动段落加一条锁金句，确认回写后锁金句锚点完整保留
    mod.locksRepo.createChapterLock({
      novelId: novel.id,
      chapterId: chapter.id,
      quote: "陆沉收刀入鞘，目光未离断口。",
      prefix: "",
      suffix: "",
    });

    const run = {
      id: "run_hunk_test_1",
      novelId: novel.id,
      chapterId: chapter.id,
      request: "按诊断修改第三章",
      summary: "已提交 1 处修订",
      provider: "test",
      model: "test-model",
      status: "ready",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0, latencyMs: 0 },
      steps: [],
      changes: [],
    };
    const change = mod.storeMod.propose(run, "chapter", chapter.id, { content: afterHtml }, "修改量词并删加重词", chapter.title);

    // 非法 blockOverrides（不在已选 blocks 内）必须返回 400
    assert.throws(
      () =>
        mod.storeMod.applyChanges(run.id, [
          { id: change.id, blocks: [unit.id], blockOverrides: { invalid_block_id: "非法越界" } },
        ]),
      (err) => err && err.status === 400,
      "越界 blockOverrides 必须被服务端 400 拒绝",
    );

    // 正常提交「杯口 → 碗口」微调稿
    const applied = mod.storeMod.applyChanges(run.id, [
      {
        id: change.id,
        blocks: [unit.id],
        blockOverrides: { [unit.id]: "碗口粗的毛竹当场被巨力压成两截！" },
      },
    ]);
    assert.equal(applied.changes[0].state, "applied");
    const savedChapter = mod.repo.getChapter(chapter.id);
    assert.equal(
      savedChapter.content,
      "<h2>第三章 断竹</h2>\n\n<p>碗口粗的毛竹当场被巨力压成两截！</p>\n<blockquote>陆沉收刀入鞘，目光未离断口。</blockquote>",
      "落盘正文必须为微调后的精确文本并保留周围格式",
    );
    const locksAfter = mod.locksRepo.listChapterLocks(chapter.id);
    assert.equal(locksAfter.length, 1);
    assert.equal(locksAfter[0].status, "active", "未触碰的锁金句在回写后必须保持 active");

    // 撤回（Undo）必须恢复原始章节内容
    mod.storeMod.undoChanges(run.id);
    assert.equal(mod.repo.getChapter(chapter.id).content, beforeHtml, "撤回后必须字节级恢复原章内容");

    // 确认 prose-purity-gate 门禁未受影响
    assert.equal(mod.purityMod.validatePatchProsePurity("碗口粗的毛竹当场被巨力压成两截！").ok, true);
    assert.equal(mod.purityMod.validatePatchProsePurity("## 本轮执行结果（未改动任何正文）").ok, false);
    console.log("[agent-review-hunks] Case 4 passed (server applyChanges blockOverrides + lock reanchor + undo + prose-purity-gate intact)");
  }

  // =========================================================================
  // Case 5: 实测高危回归 —— 部分保留 1/2 后点击卡片「确认当前/保留」与顶部「全部保留/确认审阅结果」绝不重置为全采纳
  // =========================================================================
  {
    const tail80 =
      "，却认得那枚印信上的纹路，当年在运河码头亲眼见过官差拿着一模一样的铜牌把人拖上官船，那夜寒风刮得芦苇哗哗作响，至今想起来他后背还直发凉，手心里全是冷汗。";
    const beforeReal = `<p>赵铁柱听完这番话，高大如铁塔般的身躯微微一颤，他不识字${tail80}</p>`;
    const afterTruncated = `<p>赵铁柱听完这番话，他不识字</p>`;
    const realDiff = mod.blocksMod.diffBlocks(beforeReal, afterTruncated);
    const realUnits = mod.reviewMod.reviewUnits(beforeReal, afterTruncated);
    assert.equal(realUnits.length, 1);
    const realUnit = realUnits[0];
    const { hunks: realHunks } = mod.hunksMod.getUnitInlineHunks(realUnit);
    assert.equal(realHunks.length, 2, `应拆出 2 个删除 hunk，实际 ${realHunks.length}`);
    assert.ok(realHunks[0].beforeText.includes("高大如铁塔般的身躯微微一颤"));
    assert.equal(realHunks[1].beforeText, tail80);

    // 1) 用户点击退回 Hunk 2（保留后半段 80 字）-> 部分保留 1/2
    const partialDraft = mod.hunksMod.toggleUnitHunk(realUnit, undefined, realHunks[1].id);
    const partialOutcome = mod.hunksMod.resolveUnitReview(realUnit, partialDraft);
    assert.equal(partialOutcome.isPartial, true);
    assert.equal(partialOutcome.acceptedHunks, 1);
    assert.equal(partialOutcome.effectiveText, `赵铁柱听完这番话，他不识字${tail80}`);

    // 2) 用户点击卡片右上角「确认当前/保留」（acceptWholeUnit）收起卡片 -> 绝不得清空 hunkChoices！
    const confirmedDraft = mod.hunksMod.acceptWholeUnit(partialDraft);
    assert.equal(confirmedDraft.decision, true);
    assert.deepEqual(confirmedDraft.hunkChoices, partialDraft.hunkChoices, "确认收起后必须保留用户的局部 hunkChoices");
    const collapsedOutcome = mod.hunksMod.resolveUnitReview(realUnit, confirmedDraft);
    assert.equal(collapsedOutcome.isPartial, true);
    assert.equal(collapsedOutcome.willApply, true);
    assert.equal(collapsedOutcome.needsOverride, true);
    assert.equal(
      collapsedOutcome.effectiveText,
      `赵铁柱听完这番话，他不识字${tail80}`,
      "收起态展示文本必须严格保留后半段 80 字，仅删去「，高大如铁塔般的身躯微微一颤」",
    );

    // 3) 无论点顶部「确认审阅结果」(reviewed) 还是「全部保留」(all)，blockOverrides 都必须精准保留后半段全文
    for (const mode of ["reviewed", "all"]) {
      const payload = mod.hunksMod.buildReviewCommitPayload(realUnits, { [realUnit.id]: confirmedDraft }, mode);
      assert.deepEqual(payload.blocks, [realUnit.id]);
      assert.equal(
        payload.blockOverrides[realUnit.id],
        `赵铁柱听完这番话，他不识字${tail80}`,
        `mode=${mode} 落盘载荷必须严格保留后半段全文，绝不重置为全采纳`,
      );
      const merged = mod.blocksMod.applyBlockDiff(beforeReal, realDiff, payload.blocks, payload.blockOverrides);
      assert.equal(merged, `<p>赵铁柱听完这番话，他不识字${tail80}</p>`);
    }
    console.log("[agent-review-hunks] Case 5 passed (partial-keep confirm/collapse & keep-all preserve hunkChoices and tail text)");
  }

  console.log("[agent-review-hunks] ALL 5 CASES PASSED");
} finally {
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {}
}
