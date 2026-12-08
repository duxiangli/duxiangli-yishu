/**
 * P4-3 自动化验收测试套件：
 * 1. knowledge_edges 部分唯一索引双重验证（NULL 初始边防重 + superseded 后可新建 active/verified 边）
 * 2. 认知半开区间 [since, until) 边界查询、同态/异态重叠判定与章节重排引发的时间线倒置与自动清理
 * 3. 重放前置条件 requires（eq/ne/in/not_in/contains/not_contains/exists/absent）不满足跳过与 conflict_queue 落盘
 * 4. 二次重提三态对账（keep / update / withdraw / insert，永不物理 DELETE）+ 手工条目锁保护 + memory_change_log
 * 5. chapter_diffs 单调递增 diff_seq（永不重置为 1）+ UNIQUE (chapter_id, diff_seq) 约束
 * 6. 冲突裁决（keep_new/keep_old/manual/ignored）+ 未决冲突 > 5 门禁阻断（E_CONFLICT_BACKLOG_BLOCKED）与降至 <= 5 放行
 * 7. 双轨持久化（ledger/conflicts.json + ledger/change_log.jsonl）、删库冷重建与 .yanfield 备份重映射往返
 * 8. P4-3 之前旧库无损热升级（ensureBookMemorySchema）+ yanfield.db SCHEMA_VERSION = 19 一致性验证
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-p4-3-"));
const dbFile = path.join(tmpDir, "yanfield.db");
process.env.YANFIELD_DB_PATH = dbFile;

let closeAllBookMemoryDbs = null;
let closeMainDb = null;

try {
  const nextStub = path.join(tmpDir, "next-server-stub.mjs");
  fs.writeFileSync(nextStub, "export const NextResponse = { json: (b, i) => ({ body: b, status: i?.status ?? 200 }) };\n");

  const outfile = path.join(tmpDir, "memory-p4-3-bundle.mjs");
  await build({
    stdin: {
      contents: `
        export * from "./src/yanfield/lib/db/index.ts";
        export * from "./src/yanfield/lib/memory/db.ts";
        export * from "./src/yanfield/lib/memory/ddl.ts";
        export * from "./src/yanfield/lib/memory/repo.ts";
        export * from "./src/yanfield/lib/memory/replay.ts";
        export * from "./src/yanfield/lib/memory/conflicts.ts";
        export * from "./src/yanfield/lib/memory/reconcile.ts";
        export * from "./src/yanfield/lib/memory/state-machine.ts";
        export * from "./src/yanfield/lib/memory/disk-writer.ts";
        export * from "./src/yanfield/lib/memory/ledger.ts";
        export * from "./src/yanfield/lib/memory/extractor.ts";
        export { runAgent } from "./src/yanfield/lib/ai/agent/run.ts";
        export { createNovel, createChapter, getNovel } from "./src/yanfield/lib/repo/manuscript.ts";
      `,
      resolveDir: root,
      sourcefile: "memory-p4-3-entry.ts",
    },
    bundle: true,
    format: "esm",
    platform: "node",
    outfile,
    alias: { "@": path.join(root, "src/yanfield"), "next/server": nextStub },
    logLevel: "silent",
  });

  const mod = await import(pathToFileURL(outfile).href);
  closeAllBookMemoryDbs = mod.closeAllBookMemoryDbs;
  closeMainDb = mod.closeDb;

  // Verify main DB stays at SCHEMA_VERSION = 19（梗库 v19 之后；user_version 必须与迁移链长度一致）
  const mainDb = mod.getDb();
  const mainSchemaVer = Number(mainDb.prepare("PRAGMA user_version").get().user_version);
  assert.equal(mod.SCHEMA_VERSION, 19, `db 模块 SCHEMA_VERSION 应为 19，实际 ${mod.SCHEMA_VERSION}`);
  assert.equal(mainSchemaVer, mod.SCHEMA_VERSION, `yanfield.db user_version must equal SCHEMA_VERSION, got ${mainSchemaVer}`);

  // Create a real novel in main DB so extractor & runAgent work end-to-end
  const novel = mod.createNovel({ title: "P4-3 冲突与对账验收", summary: "测试半开区间、重放前置与二次重提" });
  const novelId = novel.id;
  const db = mod.getBookMemoryDb(novelId);

  // Seed chapters & entities
  for (let i = 1; i <= 10; i += 1) {
    mod.upsertMemoryChapter(novelId, {
      id: `ch_${i}`,
      seqOrder: i,
      title: `第${i}章`,
      bodyText: `第${i}章正文：林深与沈青在青城渡口展开调查，追查失落的玉佩与密信。`,
    });
  }
  mod.upsertMemoryEntity(novelId, {
    id: "char_lin",
    type: "character",
    name: "林深",
    baseState: { location: "青城渡口", status: "健康", inventory: ["油纸灯"] },
  });
  mod.upsertMemoryEntity(novelId, {
    id: "char_shen",
    type: "character",
    name: "沈青",
    baseState: { location: "茶肆", status: "潜伏", inventory: [] },
  });

  const fact1 = mod.upsertMemoryFact(novelId, {
    id: "fact_jade",
    summary: "玉佩内藏半张河图残卷",
    isSecret: true,
    originChapterId: "ch_1",
    originSeqOrder: 1,
  });
  const fact2 = mod.upsertMemoryFact(novelId, {
    id: "fact_spy",
    summary: "驿丞是北境暗桩",
    isSecret: true,
    originChapterId: "ch_2",
    originSeqOrder: 2,
  });

  // ---------------------------------------------------------------------------
  // 1. Partial unique index dual test (NULL initial dedup + superseded replacement)
  // ---------------------------------------------------------------------------
  db.prepare(`
    INSERT INTO knowledge_edges (
      id, character_id, fact_id, chapter_id, seq_order, since_chapter_id,
      source_type, confidence, status, source, origin_run_id
    )
    VALUES ('ke_init_1', 'char_lin', ?, NULL, 0, NULL, 'initial', 'certain', 'verified', 'manual', NULL)
  `).run(fact1.id);

  assert.throws(() => {
    db.prepare(`
      INSERT INTO knowledge_edges (
        id, character_id, fact_id, chapter_id, seq_order, since_chapter_id,
        source_type, confidence, status, source, origin_run_id
      )
      VALUES ('ke_init_dup', 'char_lin', ?, NULL, 0, NULL, 'initial', 'suspected', 'active', 'manual', NULL)
    `).run(fact1.id);
  }, /UNIQUE constraint failed/, "Duplicate active/verified NULL-since initial edge must be rejected");

  // Mark old edge superseded -> inserting new active/verified edge succeeds
  db.prepare("UPDATE knowledge_edges SET status = 'superseded', superseded_by = 'ke_init_2' WHERE id = 'ke_init_1'").run();
  db.prepare(`
    INSERT INTO knowledge_edges (
      id, character_id, fact_id, chapter_id, seq_order, since_chapter_id,
      source_type, confidence, status, source, origin_run_id
    )
    VALUES ('ke_init_2', 'char_lin', ?, NULL, 0, NULL, 'initial', 'certain', 'verified', 'llm', 'run_init')
  `).run(fact1.id);
  assert.equal(
    db.prepare("SELECT status FROM knowledge_edges WHERE id = 'ke_init_2'").get().status,
    "verified",
    "New verified edge must succeed after old edge is marked superseded",
  );

  // ---------------------------------------------------------------------------
  // 2. Half-open [since, until) query + overlap detection + reorder inversion
  // ---------------------------------------------------------------------------
  // Shen suspects fact_spy during [ch_5, ch_10), then learns certain at [ch_10, +∞)
  db.prepare(`
    INSERT INTO knowledge_edges (
      id, character_id, fact_id, chapter_id, seq_order,
      since_chapter_id, until_chapter_id, until_seq_order,
      source_type, confidence, status, source, origin_run_id
    )
    VALUES ('ke_shen_5_10', 'char_shen', ?, 'ch_5', 5, 'ch_5', 'ch_10', 10, 'heard', 'suspected', 'verified', 'llm', 'run_5')
  `).run(fact2.id);

  db.prepare(`
    INSERT INTO knowledge_edges (
      id, character_id, fact_id, chapter_id, seq_order,
      since_chapter_id, until_chapter_id, until_seq_order,
      source_type, confidence, status, source, origin_run_id
    )
    VALUES ('ke_shen_10_inf', 'char_shen', ?, 'ch_10', 10, 'ch_10', NULL, NULL, 'witnessed', 'certain', 'verified', 'llm', 'run_10')
  `).run(fact2.id);

  const shenAt9 = mod.queryCharacterEpistemic(db, "char_shen", 9);
  assert.equal(shenAt9.knownFacts.length, 1);
  assert.equal(shenAt9.knownFacts[0].confidence, "suspected", "At ch 9, [5, 10) suspected edge must be active");

  const shenAt10 = mod.queryCharacterEpistemic(db, "char_shen", 10);
  assert.equal(shenAt10.knownFacts.length, 1);
  assert.equal(shenAt10.knownFacts[0].confidence, "certain", "At ch 10, [5, 10) expired and [10, +inf) certain edge must be active");

  // Clean scan: non-overlapping [5,10) and [10,+inf) produces 0 timeline conflicts
  let scan = mod.scanTimelineConflicts(db);
  assert.equal(scan.detected.length, 0, "Adjacent half-open intervals [5,10) and [10,+inf) must not overlap");

  // Same-state overlap is allowed (no conflict): add suspected edge [ch_6, ch_8)
  db.prepare(`
    INSERT INTO knowledge_edges (
      id, character_id, fact_id, chapter_id, seq_order,
      since_chapter_id, until_chapter_id, until_seq_order,
      source_type, confidence, status, source, origin_run_id
    )
    VALUES ('ke_shen_same_overlap', 'char_shen', ?, 'ch_6', 6, 'ch_6', 'ch_8', 8, 'deduced', 'suspected', 'verified', 'llm', 'run_6')
  `).run(fact2.id);
  scan = mod.scanTimelineConflicts(db);
  assert.equal(scan.detected.length, 0, "Same-confidence overlapping interval must NOT trigger conflict");

  // Different-state overlap DOES trigger knowledge_state_overlap: add misinformed edge [ch_7, ch_9)
  db.prepare(`
    INSERT INTO knowledge_edges (
      id, character_id, fact_id, chapter_id, seq_order,
      since_chapter_id, until_chapter_id, until_seq_order,
      source_type, confidence, status, source, origin_run_id
    )
    VALUES ('ke_shen_diff_overlap', 'char_shen', ?, 'ch_7', 7, 'ch_7', 'ch_9', 9, 'heard', 'misinformed', 'verified', 'llm', 'run_7')
  `).run(fact2.id);
  scan = mod.scanTimelineConflicts(db);
  assert.equal(
    scan.detected.some((c) => c.conflictType === "knowledge_state_overlap"),
    true,
    "Different-confidence overlapping intervals must trigger knowledge_state_overlap",
  );
  // Clean up test overlap edge
  db.prepare("UPDATE knowledge_edges SET status = 'withdrawn' WHERE id IN ('ke_shen_same_overlap', 'ke_shen_diff_overlap')").run();
  scan = mod.scanTimelineConflicts(db);
  assert.equal(scan.clearedCount >= 1, true, "Withdrawing overlapping edge must auto-clear conflict");

  // Hook planted at ch_3, closed at ch_8
  mod.upsertMemoryHook(novelId, {
    id: "hook_seal",
    title: "封条暗印",
    description: "驿站暗室门上的蜡封印记",
    plantedChapterId: "ch_3",
    plantedSeqOrder: 3,
    state: "closed",
    closedChapterId: "ch_8",
    closedSeqOrder: 8,
  });

  // Reorder ch_10 before ch_5 AND ch_8 before ch_3 -> triggers both knowledge_time_inverted & foreshadow_time_inverted!
  mod.reorderMemoryChapters(novelId, [
    "ch_1", "ch_2", "ch_8", "ch_3", "ch_4", "ch_10", "ch_5", "ch_6", "ch_7", "ch_9",
  ]);
  const openAfterReorder = mod.listConflicts(db, { resolution: "open" });
  assert.equal(
    openAfterReorder.some((c) => c.conflictType === "knowledge_time_inverted" && c.severity === "error"),
    true,
    "Reordering until_chapter before since_chapter must trigger knowledge_time_inverted",
  );
  assert.equal(
    openAfterReorder.some((c) => c.conflictType === "foreshadow_time_inverted" && c.severity === "error"),
    true,
    "Reordering closed_chapter before planted_chapter must trigger foreshadow_time_inverted",
  );

  // Restore original order -> timeline conflicts auto-cleared
  mod.reorderMemoryChapters(novelId, [
    "ch_1", "ch_2", "ch_3", "ch_4", "ch_5", "ch_6", "ch_7", "ch_8", "ch_9", "ch_10",
  ]);
  const openAfterRestore = mod.listConflicts(db, { resolution: "open" });
  assert.equal(openAfterRestore.length, 0, "Restoring chapter order must auto-clear timeline conflicts");

  // ---------------------------------------------------------------------------
  // 3. Replay preconditions (requires) skip + conflict_queue
  // ---------------------------------------------------------------------------
  const ex1 = mod.beginBookChapterExtraction(novelId, "ch_1", "job_req_1");
  const comp1 = mod.completeBookChapterExtraction(novelId, {
    chapterId: "ch_1",
    jobId: "job_req_1",
    sourceContentHash: ex1.contentHash,
    proposal: {
      entity_ops: [
        {
          op: "set",
          entity_id: "char_lin",
          field: "location",
          new: "古寺暗室",
          requires: [
            { entity: { id: "char_lin", field: "status" }, op: "eq", value: "重伤" }, // Unmet (actual: "健康")
          ],
        },
        {
          op: "append",
          entity_id: "char_lin",
          field: "inventory",
          value: "密信",
          requires: [
            { entity: { id: "char_lin", field: "inventory" }, op: "contains", value: "油纸灯" }, // Met!
            { entity: { id: "char_lin", field: "status" }, op: "ne", value: "死亡" }, // Met!
          ],
        },
      ],
      chapter_summary_200: "第一章重放前置条件验证。",
    },
  });
  assert.equal(comp1.accepted, true);
  mod.verifyBookChapterDiff(novelId, { chapterId: "ch_1", diffId: comp1.diffId });

  const snapAt2 = mod.replayWorldState(db, 2, { recordConflicts: true });
  assert.equal(snapAt2.entities.char_lin.location, "青城渡口", "Op with unmet requires must be skipped");
  assert.deepEqual(snapAt2.entities.char_lin.inventory, ["油纸灯", "密信"], "Op with met requires must apply");
  assert.equal(snapAt2.preconditionViolations?.length, 1);
  const precondConflicts = mod.listConflicts(db, { resolution: "open" }).filter((c) => c.conflictType === "replay_precondition");
  assert.equal(precondConflicts.length, 1);
  assert.equal(precondConflicts[0].severity, "error");
  // Resolve it so later counts start clean
  mod.resolveConflict(db, precondConflicts[0].id, "ignored", "cleaned after replay test");

  // ---------------------------------------------------------------------------
  // 4. Second re-extraction three-state reconciliation + manual protection + change_log
  // ---------------------------------------------------------------------------
  // Seed chapter 2 with 3 LLM edges (keep, update, withdraw) + 1 manual edge (protected)
  const factKeep = mod.upsertMemoryFact(novelId, { id: "fact_k", summary: "保持不变的线索", originChapterId: "ch_1", originSeqOrder: 1 });
  const factUpd = mod.upsertMemoryFact(novelId, { id: "fact_u", summary: "将被更新的线索", originChapterId: "ch_1", originSeqOrder: 1 });
  const factWdr = mod.upsertMemoryFact(novelId, { id: "fact_w", summary: "将被撤回的线索", originChapterId: "ch_1", originSeqOrder: 1 });
  const factManual = mod.upsertMemoryFact(novelId, { id: "fact_m", summary: "作者手工录入的核心秘密", originChapterId: "ch_1", originSeqOrder: 1 });
  const factNew = mod.upsertMemoryFact(novelId, { id: "fact_n", summary: "二次重提新发现的线索", originChapterId: "ch_1", originSeqOrder: 1 });

  // First extraction pass on ch_2 via applyReconciledChapterEntries
  const pass1 = mod.applyReconciledChapterEntries(db, {
    chapterId: "ch_2",
    seqOrder: 2,
    runId: "run_ch2_v1",
    edges: [
      { characterId: "char_lin", factId: factKeep.id, sourceType: "witnessed", confidence: "certain", evidenceExcerpt: "原文依据A" },
      { characterId: "char_lin", factId: factUpd.id, sourceType: "heard", confidence: "suspected", evidenceExcerpt: "旧依据B" },
      { characterId: "char_lin", factId: factWdr.id, sourceType: "deduced", confidence: "suspected", evidenceExcerpt: "旧依据C" },
    ],
  });
  assert.equal(pass1.insertedCount, 3);

  // Author manually inserts a manual edge on ch_2 (source='manual', origin_run_id=NULL)
  db.prepare(`
    INSERT INTO knowledge_edges (
      id, character_id, fact_id, chapter_id, seq_order, since_chapter_id,
      source_type, confidence, evidence_excerpt, status, source, origin_run_id
    )
    VALUES ('ke_manual_lock', 'char_lin', ?, 'ch_2', 2, 'ch_2', 'document', 'certain', '作者手录不可覆盖', 'verified', 'manual', NULL)
  `).run(factManual.id);

  // Second re-extraction pass on ch_2
  const pass2 = mod.applyReconciledChapterEntries(db, {
    chapterId: "ch_2",
    seqOrder: 2,
    runId: "run_ch2_v2",
    edges: [
      { characterId: "char_lin", factId: factKeep.id, sourceType: "witnessed", confidence: "certain", evidenceExcerpt: "原文依据A" }, // keep
      { characterId: "char_lin", factId: factUpd.id, sourceType: "witnessed", confidence: "certain", evidenceExcerpt: "新依据B" }, // update
      // factWdr omitted -> withdraw
      { characterId: "char_lin", factId: factNew.id, sourceType: "document", confidence: "certain", evidenceExcerpt: "新依据N" }, // insert
      { characterId: "char_lin", factId: factManual.id, sourceType: "heard", confidence: "misinformed", evidenceExcerpt: "LLM误判" }, // manual_conflict!
    ],
  });
  assert.equal(pass2.keptCount, 1, "Unchanged LLM edge must be kept");
  assert.equal(pass2.updatedCount, 1, "Modified LLM edge must be updated (superseded + new)");
  assert.equal(pass2.withdrawnCount, 1, "Removed LLM edge must be withdrawn");
  assert.equal(pass2.insertedCount, 1, "New LLM edge must be inserted");
  assert.equal(pass2.manualConflictCount, 1, "Colliding manual edge must produce manual_conflict");

  // Verify old updated edge is superseded with superseded_by pointing to new verified edge
  const updEdges = db.prepare("SELECT id, status, superseded_by, confidence FROM knowledge_edges WHERE fact_id = ? AND chapter_id = 'ch_2' ORDER BY rowid ASC").all(factUpd.id);
  assert.equal(updEdges.length, 2);
  assert.equal(updEdges[0].status, "superseded");
  assert.equal(updEdges[0].superseded_by, updEdges[1].id);
  assert.equal(updEdges[1].status, "verified");
  assert.equal(updEdges[1].confidence, "certain");

  // Verify withdrawn edge still exists in DB (never physically deleted)
  const wdrEdge = db.prepare("SELECT status FROM knowledge_edges WHERE fact_id = ? AND chapter_id = 'ch_2'").get(factWdr.id);
  assert.equal(wdrEdge?.status, "withdrawn", "Withdrawn edge must be soft-marked, never physically deleted");

  // Verify manual edge is completely untouched
  const manualRow = db.prepare("SELECT status, confidence, evidence_excerpt FROM knowledge_edges WHERE id = 'ke_manual_lock'").get();
  assert.equal(manualRow.status, "verified");
  assert.equal(manualRow.confidence, "certain");
  assert.equal(manualRow.evidence_excerpt, "作者手录不可覆盖");

  // Verify manual_entry_conflict in conflict_queue + memory_change_log actions
  const manualConflicts = mod.listConflicts(db, { resolution: "open" }).filter((c) => c.conflictType === "manual_entry_conflict");
  assert.equal(manualConflicts.length, 1);
  assert.equal(manualConflicts[0].severity, "warn");

  const ch2Logs = mod.listMemoryChangeLogs(db, { chapterId: "ch_2" });
  const logActions = new Set(ch2Logs.map((l) => l.action));
  for (const act of ["insert", "keep", "update", "withdraw", "manual_conflict"]) {
    assert.equal(logActions.has(act), true, `memory_change_log missing expected action '${act}'`);
  }

  // ---------------------------------------------------------------------------
  // 5. Monotonic diff_seq (never resets to 1) + UNIQUE(chapter_id, diff_seq)
  // ---------------------------------------------------------------------------
  const seq1 = mod.nextChapterDiffSeq(db, "ch_3");
  assert.equal(seq1, 1);
  const ex3a = mod.beginBookChapterExtraction(novelId, "ch_3", "job_seq_1");
  const comp3a = mod.completeBookChapterExtraction(novelId, {
    chapterId: "ch_3",
    jobId: "job_seq_1",
    sourceContentHash: ex3a.contentHash,
    proposal: { entity_ops: [], chapter_summary_200: "第三次抽取 v1" },
  });
  mod.verifyBookChapterDiff(novelId, { chapterId: "ch_3", diffId: comp3a.diffId });

  mod.markBookChapterDirty(novelId, "ch_3", "self_edited");
  const ex3b = mod.beginBookChapterExtraction(novelId, "ch_3", "job_seq_2");
  const comp3b = mod.completeBookChapterExtraction(novelId, {
    chapterId: "ch_3",
    jobId: "job_seq_2",
    sourceContentHash: ex3b.contentHash,
    proposal: { entity_ops: [], chapter_summary_200: "第三次抽取 v2" },
  });
  mod.verifyBookChapterDiff(novelId, { chapterId: "ch_3", diffId: comp3b.diffId });

  const ch3Diffs = db.prepare("SELECT diff_seq FROM chapter_diffs WHERE chapter_id = 'ch_3' ORDER BY diff_seq ASC").all();
  assert.deepEqual(ch3Diffs.map((r) => Number(r.diff_seq)), [1, 2], "diff_seq must increment monotonically");
  assert.throws(() => {
    db.prepare(`
      INSERT INTO chapter_diffs (id, chapter_id, seq_order, diff_version, diff_seq, source_content_hash, status)
      VALUES ('diff_seq_dup', 'ch_3', 3, 99, 2, 'hash', 'rejected')
    `).run();
  }, /UNIQUE constraint failed/, "Duplicate (chapter_id, diff_seq) must be rejected");

  // ---------------------------------------------------------------------------
  // 6. Conflict resolution + >5 backlog gate (E_CONFLICT_BACKLOG_BLOCKED)
  // ---------------------------------------------------------------------------
  // Currently 1 open conflict (manual_entry_conflict). Add 5 more -> total 6 (> 5 -> blocked)
  const extraConflictIds = [];
  for (let i = 1; i <= 5; i += 1) {
    const c = mod.upsertOpenConflict(db, {
      conflictType: "reextraction_mismatch",
      severity: "warn",
      chapterId: "ch_4",
      targetTable: "facts",
      targetId: `mock_target_${i}`,
      summary: `积压测试冲突 #${i}`,
    });
    extraConflictIds.push(c.id);
  }
  const gateBlocked = mod.getUnresolvedConflictGate(db);
  assert.equal(gateBlocked.unresolvedCount, 6);
  assert.equal(gateBlocked.blocked, true, "6 open conflicts (>5) must block new chapter generation");

  // Verify runAgent throws 409 E_CONFLICT_BACKLOG_BLOCKED
  let agentBlockedErr = null;
  try {
    const gen = mod.runAgent({ novelId, message: "请续写下一章正文" });
    await gen.next();
  } catch (err) {
    agentBlockedErr = err;
  }
  assert.ok(agentBlockedErr, "runAgent must throw when unresolved conflicts > 5");
  assert.equal(agentBlockedErr.status, 409);
  assert.match(String(agentBlockedErr.message), /E_CONFLICT_BACKLOG_BLOCKED/);

  // Resolve manual_entry_conflict with keep_new -> count drops to 5 (<= 5 -> unblocked) + manual edge superseded!
  const resolvedManual = mod.resolveConflict(db, manualConflicts[0].id, "keep_new", "作者确认采用新抽取");
  assert.equal(resolvedManual.resolution, "keep_new");
  assert.equal(
    db.prepare("SELECT status FROM knowledge_edges WHERE id = 'ke_manual_lock'").get().status,
    "superseded",
    "Resolving manual_entry_conflict with keep_new must supersede old manual edge",
  );
  const gateUnblocked = mod.getUnresolvedConflictGate(db);
  assert.equal(gateUnblocked.unresolvedCount, 5);
  assert.equal(gateUnblocked.blocked, false, "5 open conflicts (<=5) must unblock generation");

  // ---------------------------------------------------------------------------
  // 7. Dual-track persistence (conflicts.json + change_log.jsonl), cold rebuild & .yanfield remap
  // ---------------------------------------------------------------------------
  mod.flushBookLedgerFromDb(novelId, db);
  const ledgerDir = path.join(mod.bookMemoryDir(novelId), "ledger");
  assert.equal(fs.existsSync(path.join(ledgerDir, "conflicts.json")), true, "ledger/conflicts.json must be flushed");
  assert.equal(fs.existsSync(path.join(ledgerDir, "change_log.jsonl")), true, "ledger/change_log.jsonl must be flushed");

  const beforeConflictCount = Number(db.prepare("SELECT COUNT(*) AS c FROM conflict_queue").get().c);
  const beforeChangeLogCount = Number(db.prepare("SELECT COUNT(*) AS c FROM memory_change_log").get().c);

  // Cold rebuild after deleting memory.db
  const rebuildReport = mod.rebuildBookMemoryFromDisk(novelId, { syncToMainDb: false });
  assert.equal(rebuildReport.rebuiltConflicts, beforeConflictCount, "Cold rebuild must restore all conflict_queue rows");
  assert.equal(rebuildReport.rebuiltChangeLogs, beforeChangeLogCount, "Cold rebuild must restore all memory_change_log rows");

  const rebuiltDb = mod.getBookMemoryDb(novelId);
  const rebuiltEdge = rebuiltDb.prepare("SELECT since_chapter_id, until_chapter_id, until_seq_order, source FROM knowledge_edges WHERE id = 'ke_shen_5_10'").get();
  assert.equal(rebuiltEdge.since_chapter_id, "ch_5");
  assert.equal(rebuiltEdge.until_chapter_id, "ch_10");
  assert.equal(Number(rebuiltEdge.until_seq_order), 10);

  // Backup collect + remap + restore
  const backups = mod.collectMemoryBookBackups([novelId]);
  assert.equal(backups.length, 1);
  assert.equal(backups[0].files.some((f) => f.relativePath === "ledger/conflicts.json"), true);
  assert.equal(backups[0].files.some((f) => f.relativePath === "ledger/change_log.jsonl"), true);

  const remapped = mod.remapMemoryBookBackup(backups[0], new Map([[novelId, `${novelId}_copy`]]));
  const restoredReport = mod.writeMemoryBookFilesAndRebuild(remapped);
  assert.equal(restoredReport.rebuiltConflicts, beforeConflictCount, "Backup remap restore must preserve conflicts");
  assert.equal(restoredReport.rebuiltChangeLogs, beforeChangeLogCount, "Backup remap restore must preserve change logs");

  // ---------------------------------------------------------------------------
  // 8. Legacy pre-P4-3 DB hot-upgrade test
  // ---------------------------------------------------------------------------
  const legacyNovelId = "nov_legacy_pre_p43";
  const legacyDbPath = mod.bookMemoryDbPath(legacyNovelId);
  fs.mkdirSync(path.dirname(legacyDbPath), { recursive: true });
  const rawLegacy = new DatabaseSync(legacyDbPath);
  rawLegacy.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE chapters (
      id TEXT PRIMARY KEY, seq_order INTEGER NOT NULL UNIQUE, volume_no INTEGER NOT NULL DEFAULT 1,
      title TEXT NOT NULL, file_path TEXT NOT NULL UNIQUE, content_hash TEXT NOT NULL, word_count INTEGER NOT NULL DEFAULT 0,
      in_story_time_start TEXT, in_story_time_end TEXT, state TEXT NOT NULL DEFAULT 'drafting',
      dirty_reason TEXT, locked_by_job_id TEXT, verified_at TEXT, updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE entities (
      id TEXT PRIMARY KEY, type TEXT NOT NULL, name TEXT NOT NULL, aliases_json TEXT NOT NULL DEFAULT '[]',
      l1_doc_path TEXT, base_state_json TEXT NOT NULL DEFAULT '{}', is_archived INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE chapter_diffs (
      id TEXT PRIMARY KEY, chapter_id TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
      seq_order INTEGER NOT NULL, diff_version INTEGER NOT NULL DEFAULT 1, source_content_hash TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'proposed', time_cursor_delta TEXT, entity_ops_json TEXT NOT NULL DEFAULT '[]',
      raw_llm_output_json TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), reviewed_at TEXT
    );
    CREATE TABLE facts (
      id TEXT PRIMARY KEY, code TEXT UNIQUE, summary TEXT NOT NULL, is_secret INTEGER NOT NULL DEFAULT 1,
      origin_chapter_id TEXT REFERENCES chapters(id) ON DELETE SET NULL, origin_seq_order INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'obsolete')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE knowledge_edges (
      id TEXT PRIMARY KEY, character_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
      fact_id TEXT NOT NULL REFERENCES facts(id) ON DELETE CASCADE,
      chapter_id TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE, seq_order INTEGER NOT NULL,
      source_type TEXT NOT NULL, confidence TEXT NOT NULL DEFAULT 'certain',
      source_entity_id TEXT, evidence_excerpt TEXT,
      status TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'verified', 'retracted')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    INSERT INTO chapters (id, seq_order, title, file_path, content_hash) VALUES ('ch_old_1', 1, '旧第一章', 'chapters/0001-ch_old_1.md', 'h1');
    INSERT INTO entities (id, type, name) VALUES ('ent_old_1', 'character', '旧主角');
    INSERT INTO facts (id, summary, origin_chapter_id, origin_seq_order) VALUES ('fact_old_1', '旧事实', 'ch_old_1', 1);
    INSERT INTO knowledge_edges (id, character_id, fact_id, chapter_id, seq_order, source_type, confidence, status)
      VALUES ('ke_old_1', 'ent_old_1', 'fact_old_1', 'ch_old_1', 1, 'witnessed', 'certain', 'verified');
    INSERT INTO chapter_diffs (id, chapter_id, seq_order, diff_version, source_content_hash, status)
      VALUES ('diff_old_1', 'ch_old_1', 1, 3, 'h1', 'verified');
  `);
  rawLegacy.close();

  // Open via getBookMemoryDb -> triggers ensureBookMemorySchema hot-upgrade
  const upgradedDb = mod.getBookMemoryDb(legacyNovelId);
  const upEdge = upgradedDb.prepare("SELECT since_chapter_id, source FROM knowledge_edges WHERE id = 'ke_old_1'").get();
  assert.equal(upEdge.since_chapter_id, "ch_old_1", "Legacy edge since_chapter_id must be backfilled");
  assert.equal(upEdge.source, "llm");
  const upDiff = upgradedDb.prepare("SELECT diff_seq FROM chapter_diffs WHERE id = 'diff_old_1'").get();
  assert.equal(Number(upDiff.diff_seq), 3, "Legacy chapter_diffs.diff_seq must be backfilled from diff_version");
  // Verify upgraded CHECK constraints accept superseded/withdrawn
  upgradedDb.prepare("UPDATE knowledge_edges SET status = 'superseded' WHERE id = 'ke_old_1'").run();
  upgradedDb.prepare("UPDATE facts SET status = 'withdrawn' WHERE id = 'fact_old_1'").run();
  assert.equal(upgradedDb.prepare("SELECT status FROM facts WHERE id = 'fact_old_1'").get().status, "withdrawn");

  console.log("[memory-p4-3.test] ALL 8 P4-3 ASSERTION GROUPS PASSED");
} finally {
  try {
    closeAllBookMemoryDbs?.();
  } catch {
    /* ignore */
  }
  try {
    closeMainDb?.();
  } catch {
    /* ignore */
  }
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    /* ignore Windows SQLite handle release delay */
  }
}
