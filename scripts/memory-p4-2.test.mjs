/**
 * Card P4-2 End-to-End & Semantic Guard Verification Suite:
 * 1. R8 normalization & evidence disambiguation (paragraph_index, context_before, ambiguous, fabricated quote -> R11 cascade)
 * 2. R3 intra-batch whitelist & R13 topological sort (valid chains + 3 invalid counter-examples: missing depends_on, type mismatch, cycle)
 * 3. R11 backend cascade-rejection anti-bypass (422 when child submitted without parent)
 * 4. R14 planted-hook channel (plant with description ok, plant with hook_id rejected, close without hook_id rejected, intra-batch ref to hook blocked by R3)
 * 5. R9 chapter summary unregistered proper-noun detection
 * 6. extraction_runs failure-retry partial unique index, idempotent reuse (reusedRun: true), reviewDurationMs telemetry, and forced high risk on knowledge_edge
 * 7. Dual-track ledger/extraction_runs.json flush, cold delete memory.db* rebuild, and .yanfield backup remap
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = process.cwd();
const dir = await mkdtemp(path.join(tmpdir(), "yanfield-memory-p42-"));
const dbPath = path.join(dir, "yanfield.db");
process.env.YANFIELD_DB_PATH = dbPath;
process.env.YANFIELD_IN_DSH = "0";
delete process.env.YANFIELD_SECRET_KEY;

let closeDatabase;
let closeAllMemory;

try {
  const outfile = path.join(dir, "memory-p42-bundle.mjs");
  const nextStub = path.join(dir, "next-server.mjs");
  await writeFile(
    nextStub,
    "export const NextResponse = { json: (body, init) => ({ status: init?.status ?? 200, body }) };\n",
  );

  await build({
    stdin: {
      contents: [
        'export { closeDatabase } from "@/lib/db"',
        'export * from "@/lib/repo/manuscript"',
        'export * from "@/lib/memory/db"',
        'export * from "@/lib/memory/repo"',
        'export * from "@/lib/memory/normalize"',
        'export * from "@/lib/memory/extraction-guards"',
        'export * from "@/lib/memory/extractor"',
        'export * from "@/lib/memory/ledger"',
        'export * from "@/lib/memory/disk-writer"',
      ].join("\n"),
      resolveDir: root,
      sourcefile: "memory-p42-entry.ts",
    },
    bundle: true,
    format: "esm",
    platform: "node",
    outfile,
    alias: { "@": path.join(root, "src/yanfield"), "next/server": nextStub },
    logLevel: "silent",
  });

  const mod = await import(pathToFileURL(outfile).href);
  closeDatabase = mod.closeDatabase;
  closeAllMemory = mod.closeAllBookMemoryDbs;

  const novel = mod.createNovel({ title: "P4-2 抽取防线测试书", genre: "悬疑", targetWords: 100000 });
  const novelId = novel.id;
  const db = mod.getBookMemoryDb(novelId);

  mod.upsertMemoryEntity(novelId, {
    id: "char_shen",
    type: "character",
    name: "沈砚",
    aliases: ["沈书吏"],
    baseState: { location: "北码头", condition: "正常" },
  });
  mod.upsertMemoryEntity(novelId, {
    id: "item_seal",
    type: "item",
    name: "青铜印",
    aliases: [],
    baseState: { owner: "沈砚" },
  });

  const rawChapterBody =
    "第一段：\u200B清晨   雾浓，沈砚发现青铜印遗失在北码头。\r\n" +
    "第二段：\uFEFF午后雨歇，客栈里又传出青铜印遗失的消息。\r\n" +
    "第三段：沈砚在西院石阶下找到半张焦黑文书。";

  const chMain = mod.createChapter(novelId, {
    title: "第一章 · 雾锁北码头",
    content: `<p>${rawChapterBody.replace(/\r\n/g, "</p><p>")}</p>`,
  });
  mod.upsertMemoryChapter(novelId, {
    id: chMain.id,
    seqOrder: 1,
    volumeNo: 1,
    title: chMain.title,
    bodyText: rawChapterBody,
  });

  // ===========================================================================
  // Group 1: R8 normalization & disambiguation + fabricated quote -> R11 cascade
  // ===========================================================================
  {
    const norm = mod.normalizeMemoryText(rawChapterBody);
    assert.ok(!norm.includes("\r") && !norm.includes("\u200B") && !norm.includes("\uFEFF"), "normalizeMemoryText must strip CR and zero-width chars");
    assert.ok(!norm.includes("   "), "normalizeMemoryText must collapse multiple spaces");

    // Disambiguate by paragraph_index = 1
    const byPara = mod.locateEvidenceQuote(rawChapterBody, { quote: "青铜印遗失", paragraph_index: 1 });
    assert.equal(byPara.found, true);
    assert.equal(byPara.ambiguous, false);
    assert.equal(byPara.paragraphIndex, 1);

    // Disambiguate by context_before = "沈砚发现" -> paragraph 0
    const byBefore = mod.locateEvidenceQuote(rawChapterBody, { quote: "青铜印遗失", context_before: "沈砚发现" });
    assert.equal(byBefore.found, true);
    assert.equal(byBefore.ambiguous, false);
    assert.equal(byBefore.paragraphIndex, 0);

    // No disambiguation -> picks first + marks ambiguous + keeps 2 candidate offsets
    const amb = mod.locateEvidenceQuote(rawChapterBody, { quote: "青铜印遗失" });
    assert.equal(amb.found, true);
    assert.equal(amb.ambiguous, true);
    assert.equal(amb.positions.length, 2);
    assert.equal(amb.start, amb.positions[0].start);

    // Fabricated quote -> rejected by R8 and cascades via R11 to dependent knowledge_edge
    const r8Batch = mod.validateAndFilterExtractionBatch(db, rawChapterBody, [
      {
        local_id: "NEW_FACT_BAD",
        kind: "new_fact",
        depends_on: [],
        evidence: { quote: "这是正文里根本不存在的伪造台词" },
      },
      {
        local_id: "EDGE_DEP",
        kind: "knowledge_edge",
        depends_on: ["NEW_FACT_BAD"],
        evidence: { quote: "沈砚在西院石阶下找到半张焦黑文书" },
        references: [
          { field: "character_id", refId: "char_shen", expectedKind: "entity", expectedEntityType: "character" },
          { field: "fact_ref", refId: "NEW_FACT_BAD", expectedKind: "fact" },
        ],
      },
    ]);
    assert.equal(r8Batch.rejectedIds.includes("NEW_FACT_BAD"), true, "Fabricated quote must be rejected by R8");
    assert.equal(r8Batch.rejectedIds.includes("EDGE_DEP"), true, "Dependent edge must be cascade-rejected by R11");
    assert.ok(r8Batch.warnings.some((w) => w.code === "R8_QUOTE_NOT_FOUND"));
    assert.ok(r8Batch.warnings.some((w) => w.code === "R11_CASCADE_REJECTED" && w.localId === "EDGE_DEP"));
  }
  console.log("[memory-p4-2] Group 1 passed (R8 normalization + disambiguation + hallucination reject + R11 cascade)");

  // ===========================================================================
  // Group 2: R3 intra-batch whitelist & R13 topological sort + 3 invalid counter-examples
  // ===========================================================================
  {
    const validBatch = mod.validateAndFilterExtractionBatch(db, rawChapterBody, [
      // Deliberately provide child BEFORE parent to verify topological sorting
      {
        local_id: "EDGE_1",
        kind: "knowledge_edge",
        depends_on: ["NEW_FACT_1"],
        evidence: { quote: "沈砚在西院石阶下找到半张焦黑文书" },
        references: [
          { field: "character_id", refId: "char_shen", expectedKind: "entity", expectedEntityType: "character" },
          { field: "fact_ref", refId: "NEW_FACT_1", expectedKind: "fact" },
        ],
      },
      {
        local_id: "EVT_1",
        kind: "event",
        depends_on: ["DIFF_1"],
        produced_diffs: ["DIFF_1"],
        evidence: { quote: "沈砚发现青铜印遗失" },
      },
      {
        local_id: "NEW_FACT_1",
        kind: "new_fact",
        depends_on: [],
        evidence: { quote: "找到半张焦黑文书" },
      },
      {
        local_id: "DIFF_1",
        kind: "state_diff",
        depends_on: [],
        evidence: { quote: "青铜印遗失", paragraph_index: 0 },
        references: [{ field: "entity_id", refId: "item_seal", expectedKind: "entity" }],
      },
    ]);
    assert.equal(validBatch.acceptedIds.length, 4, `All 4 valid items must pass: ${JSON.stringify(validBatch.warnings)}`);
    assert.ok(validBatch.topologicalOrder.indexOf("NEW_FACT_1") < validBatch.topologicalOrder.indexOf("EDGE_1"));
    assert.ok(validBatch.topologicalOrder.indexOf("DIFF_1") < validBatch.topologicalOrder.indexOf("EVT_1"));
    const edgeItem = validBatch.items.find((i) => i.local_id === "EDGE_1");
    assert.equal(edgeItem?.risk, "high", "knowledge_edge must ALWAYS be classified as risk='high'");

    // Counter-example A: missing depends_on declaration
    const missingDep = mod.validateAndFilterExtractionBatch(db, rawChapterBody, [
      { local_id: "NEW_FACT_1", kind: "new_fact", depends_on: [] },
      {
        local_id: "EDGE_NO_DEP",
        kind: "knowledge_edge",
        depends_on: [], // forgot NEW_FACT_1!
        references: [{ field: "fact_ref", refId: "NEW_FACT_1", expectedKind: "fact" }],
      },
    ]);
    assert.equal(missingDep.rejectedIds.includes("EDGE_NO_DEP"), true, "Missing depends_on must be blocked by R3");

    // Counter-example B: entity_type mismatch (referencing 'item' where 'character' expected)
    const typeMismatch = mod.validateAndFilterExtractionBatch(db, rawChapterBody, [
      {
        local_id: "EDGE_BAD_TYPE",
        kind: "knowledge_edge",
        depends_on: [],
        references: [{ field: "character_id", refId: "item_seal", expectedKind: "entity", expectedEntityType: "character" }],
      },
    ]);
    assert.equal(typeMismatch.rejectedIds.includes("EDGE_BAD_TYPE"), true, "Entity type mismatch must be blocked by R3");

    // Counter-example C: cycle in depends_on -> throws 422 EXTRACTION_CYCLE_DETECTED
    assert.throws(
      () =>
        mod.validateAndFilterExtractionBatch(db, rawChapterBody, [
          { local_id: "CYC_A", kind: "new_fact", depends_on: ["CYC_B"] },
          { local_id: "CYC_B", kind: "new_fact", depends_on: ["CYC_A"] },
        ]),
      (err) => err?.code === "EXTRACTION_CYCLE_DETECTED" && err?.status === 422,
      "Cycle in depends_on must throw 422 EXTRACTION_CYCLE_DETECTED",
    );
  }
  console.log("[memory-p4-2] Group 2 passed (R3 whitelist + R13 topological order + 3 invalid counter-examples)");

  // ===========================================================================
  // Group 3: R11 backend anti-bypass (422 when child submitted without parent)
  // ===========================================================================
  {
    assert.throws(
      () =>
        mod.assertConfirmDependencies(new Set(["EDGE_1"]), [
          { local_id: "NEW_FACT_1", depends_on: [] },
          { local_id: "EDGE_1", depends_on: ["NEW_FACT_1"] },
        ]),
      (err) => err?.code === "DANGLING_DEPENDENCY" && err?.status === 422,
      "Bypassing UI to confirm child without parent must throw 422 DANGLING_DEPENDENCY",
    );
  }
  console.log("[memory-p4-2] Group 3 passed (R11 backend anti-bypass 422 DANGLING_DEPENDENCY)");

  // ===========================================================================
  // Group 4: R14 planted-hook channel validation
  // ===========================================================================
  {
    const hookBatch = mod.validateAndFilterExtractionBatch(db, rawChapterBody, [
      {
        local_id: "HOOK_OK",
        kind: "hook_op",
        depends_on: [],
        hookOp: { op: "plant", description: "焦黑文书背后的幕后主使" },
      },
      {
        local_id: "HOOK_BAD_PLANT_ID",
        kind: "hook_op",
        depends_on: [],
        hookOp: { op: "plant", hook_id: "hook_existing", description: "非法带 hook_id 的新埋伏笔" },
      },
      {
        local_id: "HOOK_BAD_CLOSE",
        kind: "hook_op",
        depends_on: [],
        hookOp: { op: "close" },
      },
      {
        local_id: "EDGE_REF_HOOK",
        kind: "knowledge_edge",
        depends_on: ["HOOK_OK"],
        references: [{ field: "fact_ref", refId: "HOOK_OK", expectedKind: "fact" }],
      },
    ]);
    assert.equal(hookBatch.acceptedIds.includes("HOOK_OK"), true, "Valid plant hook must pass");
    assert.equal(hookBatch.rejectedIds.includes("HOOK_BAD_PLANT_ID"), true, "Plant hook with hook_id must be rejected by R14");
    assert.equal(hookBatch.rejectedIds.includes("HOOK_BAD_CLOSE"), true, "Close hook without existing hook_id must be rejected by R14");
    assert.equal(hookBatch.rejectedIds.includes("EDGE_REF_HOOK"), true, "Intra-batch reference to planted hook must be blocked by R3/R14");
  }
  console.log("[memory-p4-2] Group 4 passed (R14 planted-hook channel + non-whitelist isolation)");

  // ===========================================================================
  // Group 5: R9 chapter summary unregistered proper-noun check
  // ===========================================================================
  {
    const cleanTerms = mod.checkSummaryUnregisteredTerms(db, "沈砚在北码头遗失青铜印，并查获「清江令」线索。", ["清江令"]);
    assert.equal(cleanTerms.length, 0, `Registered + batch-declared terms must pass R9, got ${JSON.stringify(cleanTerms)}`);

    const unregTerms = mod.checkSummaryUnregisteredTerms(db, "沈砚追查「幽冥阁」余党，发现「幽冥阁」暗藏火药。");
    assert.ok(unregTerms.includes("幽冥阁"), `Expected R9 to detect unregistered term 幽冥阁, got ${JSON.stringify(unregTerms)}`);
  }
  console.log("[memory-p4-2] Group 5 passed (R9 summary unregistered proper-noun compliance)");

  // ===========================================================================
  // Group 6: extraction_runs failure-retry + idempotent reuse + reviewDurationMs telemetry
  // ===========================================================================
  {
    const chapRow = db.prepare("SELECT content_hash FROM chapters WHERE id = ?").get(chMain.id);
    const contentHash = String(chapRow.content_hash);

    // 1. Insert a FAILED run for (chapter_id, content_hash, prompt_version)
    db.prepare(`
      INSERT INTO extraction_runs (id, chapter_id, content_hash, prompt_version, model, status, error, started_at, finished_at)
      VALUES ('erun_failed_1', ?, ?, ?, 'yanfield-demo', 'failed', 'simulated timeout', datetime('now'), datetime('now'))
    `).run(chMain.id, contentHash, mod.EXTRACTION_PROMPT_VERSION);

    // 2. Retry extraction for the SAME triple -> must SUCCEED (partial unique index ignores 'failed')
    const ext1 = await mod.extractChapterMemoryDiff({
      novelId,
      chapterId: chMain.id,
      trigger: "manual",
    });
    assert.equal(ext1.skipped, false);
    assert.equal(ext1.reusedRun, false);
    assert.ok(ext1.extractionRunId);

    // 3. Call extractChapterMemoryDiff again without force -> must reuse succeeded run (reusedRun: true)
    const ext2 = await mod.extractChapterMemoryDiff({
      novelId,
      chapterId: chMain.id,
      trigger: "manual",
    });
    assert.equal(ext2.skipped, false);
    assert.equal(ext2.reusedRun, true, "Idempotent repeat extraction must return reusedRun=true");
    assert.equal(ext2.extractionRunId, ext1.extractionRunId);

    // 4. Confirm with reviewDurationMs = 42300 -> persisted to extraction_runs.review_duration_ms
    const confirmRes = mod.confirmChapterMemoryDiff(novelId, chMain.id, {
      diffId: ext1.diffId,
      time_cursor_delta: ext1.proposal.time_cursor_delta,
      touched_entity_ids: ext1.proposal.touched_entity_ids,
      entity_ops: ext1.proposal.entity_ops,
      new_facts: ext1.proposal.new_facts,
      knowledge_edges: ext1.proposal.knowledge_edges,
      hook_ops: ext1.proposal.hook_ops,
      summary_200: ext1.proposal.proposed_summary_200,
      reviewDurationMs: 42300,
    });
    assert.ok(confirmRes.verifiedAt);

    const runRow = db
      .prepare("SELECT status, review_duration_ms FROM extraction_runs WHERE id = ?")
      .get(ext1.extractionRunId);
    assert.equal(runRow?.status, "succeeded");
    assert.equal(Number(runRow?.review_duration_ms), 42300);

    // Verify failed audit row is still preserved alongside succeeded row
    const allRuns = db.prepare("SELECT status FROM extraction_runs WHERE chapter_id = ?").all(chMain.id);
    assert.equal(allRuns.length, 2, "Both failed audit row and succeeded row must coexist");
  }
  console.log("[memory-p4-2] Group 6 passed (failed retry + idempotent reuse + reviewDurationMs=42300)");

  // ===========================================================================
  // Group 7: Dual-track ledger/extraction_runs.json + cold rebuild + .yanfield backup remap
  // ===========================================================================
  {
    const runsJsonPath = path.join(dir, "books", novelId, "ledger", "extraction_runs.json");
    assert.ok(existsSync(runsJsonPath), "ledger/extraction_runs.json must exist on disk");
    const diskRuns = JSON.parse(await readFile(runsJsonPath, "utf8"));
    assert.equal(diskRuns.length, 2);
    assert.ok(diskRuns.some((r) => r.status === "failed"));
    assert.ok(diskRuns.some((r) => r.status === "succeeded" && r.reviewDurationMs === 42300));

    // Cold delete memory.db* and rebuild
    mod.removeBookMemoryDbFiles(novelId);
    assert.equal(existsSync(path.join(dir, "books", novelId, "memory.db")), false);
    const rebuildReport = mod.rebuildBookMemoryFromDisk(novelId, { syncToMainDb: false });
    assert.equal(rebuildReport.rebuiltExtractionRuns, 2);

    const dbRebuilt = mod.getBookMemoryDb(novelId);
    const rebuiltRuns = dbRebuilt.prepare("SELECT status, review_duration_ms FROM extraction_runs").all();
    assert.equal(rebuiltRuns.length, 2);
    assert.ok(rebuiltRuns.some((r) => r.status === "succeeded" && Number(r.review_duration_ms) === 42300));

    // Backup collect + deep remap
    const backups = mod.collectMemoryBookBackups([novelId]);
    assert.equal(backups.length, 1);
    assert.ok(backups[0].files.some((f) => f.relativePath === "ledger/extraction_runs.json"));
    const idMap = new Map([
      [novelId, "nov_copied_p42"],
      [chMain.id, "ch_remapped_p42"],
    ]);
    const remapped = mod.remapMemoryBookBackup(backups[0], idMap);
    const remappedRunsFile = remapped.files.find((f) => f.relativePath === "ledger/extraction_runs.json");
    assert.ok(remappedRunsFile);
    const remappedRuns = JSON.parse(remappedRunsFile.content);
    assert.equal(remappedRuns.length, 2);
    assert.ok(remappedRuns.every((r) => r.chapterId === "ch_remapped_p42"));
  }
  console.log("[memory-p4-2] Group 7 passed (ledger/extraction_runs.json + cold rebuild + .yanfield backup remap)");
  console.log("[memory-p4-2] ALL 7 GROUPS PASSED");
} finally {
  try {
    closeAllMemory?.();
  } catch {
    /* ignore */
  }
  try {
    closeDatabase?.();
  } catch {
    /* ignore */
  }
  await rm(dir, { recursive: true, force: true }).catch(() => {});
}
