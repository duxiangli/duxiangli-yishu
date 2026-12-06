/**
 * Card P0-1 Unit, Concurrency, Security & Latency Test Suite
 * Tests per-book memory.db PRAGMAs, exact DDL invariants, 6 state transitions,
 * event-sourced World Ledger replay, Epistemic known/blindSpots isolation,
 * entity-level upstream cascade, 2-phase sequence reorder sync, FTS5/LIKE safety,
 * Windows WAL handle release, and 220-chapter replay latency (<20ms).
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = process.cwd();
const dir = await mkdtemp(path.join(tmpdir(), "yanfield-memory-p01-"));
process.env.YANFIELD_DB_PATH = path.join(dir, "yanfield.db");
process.env.YANFIELD_IN_DSH = "0";
delete process.env.YANFIELD_SECRET_KEY;

let closeAll;

try {
  const outfile = path.join(dir, "memory-engine-bundle.mjs");
  const nextStub = path.join(dir, "next-server.mjs");
  await writeFile(nextStub, "export const NextResponse = { json: (body, init) => ({ status: init?.status ?? 200, body }) };\n");

  await build({
    stdin: {
      contents: [
        'export * from "@/lib/types"',
        'export * from "@/lib/memory/db"',
        'export * from "@/lib/memory/schema"',
        'export * from "@/lib/memory/replay"',
        'export * from "@/lib/memory/state-machine"',
        'export * from "@/lib/memory/repo"',
      ].join("\n"),
      resolveDir: root,
      sourcefile: "memory-engine-entry.ts",
    },
    bundle: true,
    format: "esm",
    platform: "node",
    outfile,
    alias: { "@": path.join(root, "src/yanfield"), "next/server": nextStub },
    logLevel: "silent",
  });

  const mod = await import(pathToFileURL(outfile).href);
  closeAll = mod.closeAllBookMemoryDbs;

  const novelId = "nov_mem_test_1";
  const db = mod.getBookMemoryDb(novelId);

  // 1. PRAGMA & Schema verification
  assert.equal(db.prepare("PRAGMA foreign_keys").get().foreign_keys, 1);
  assert.equal(String(db.prepare("PRAGMA journal_mode").get().journal_mode).toLowerCase(), "wal");
  assert.equal(db.prepare("PRAGMA synchronous").get().synchronous, 1); // NORMAL
  assert.equal(db.prepare("PRAGMA busy_timeout").get().timeout ?? db.prepare("PRAGMA busy_timeout").get().busy_timeout, 5000);
  assert.equal(db.prepare("PRAGMA temp_store").get().temp_store, 2); // MEMORY

  const metaRows = db.prepare("SELECT key, value FROM schema_meta").all();
  const meta = Object.fromEntries(metaRows.map((r) => [r.key, r.value]));
  assert.equal(meta.schema_version, "1");
  assert.equal(meta.fts_tokenizer, "trigram");

  const expectedRegularTables = [
    "schema_meta",
    "chapters",
    "entities",
    "chapter_diffs",
    "diff_entity_refs",
    "facts",
    "knowledge_edges",
    "hooks",
    "hook_entities",
    "summaries",
    "chapter_contents",
    "entity_aliases",
    "extraction_runs",
    "conflict_queue",
    "memory_change_log",
  ];
  const actualTables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'chapter_fts%'")
    .all()
    .map((r) => r.name);
  for (const tbl of expectedRegularTables) {
    assert.equal(actualTables.includes(tbl), true, `Missing regular table: ${tbl}`);
  }
  assert.equal(actualTables.length, expectedRegularTables.length, `Expected ${expectedRegularTables.length} regular tables, got ${actualTables.length}: ${actualTables.join(", ")}`);
  const ftsTables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'chapter_fts'").all();
  assert.equal(ftsTables.length, 1, "Missing virtual table chapter_fts");
  const triggerNames = db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all().map((r) => r.name).sort();
  assert.deepEqual(triggerNames, [
    "trg_chapter_contents_ad",
    "trg_chapter_contents_ai",
    "trg_chapter_contents_au",
  ]);

  // Path traversal & invalid novelId guard
  assert.throws(() => mod.bookMemoryDir("../escape"), /Invalid novelId/);
  assert.throws(() => mod.bookMemoryDir("a/b"), /Invalid novelId/);

  // Seed entities
  mod.upsertMemoryEntity(novelId, {
    id: "ent_lin",
    type: "character",
    name: "林深",
    aliases: ["林探"],
    baseState: { location: "青城渡口", hp: 100, inventory: ["油纸灯"] },
  });
  mod.upsertMemoryEntity(novelId, {
    id: "ent_shen",
    type: "character",
    name: "沈青",
    baseState: { location: "城北茶肆", hp: 90, inventory: [] },
  });
  mod.upsertMemoryEntity(novelId, {
    id: "ent_sword",
    type: "item",
    name: "寒铁剑",
    baseState: { owner: "ent_lin", status: "完好" },
  });

  // Seed 4 chapters
  const ch1 = mod.upsertMemoryChapter(novelId, { id: "ch1", seqOrder: 1, title: "第一章 渡口", bodyText: "林深在青城渡口捡到残片。暗号%100_密钥\\密印。" });
  const ch2 = mod.upsertMemoryChapter(novelId, { id: "ch2", seqOrder: 2, title: "第二章 茶肆", bodyText: "沈青在城北茶肆密会，完全不知林深已拿到密档。" });
  const ch3 = mod.upsertMemoryChapter(novelId, { id: "ch3", seqOrder: 3, title: "第三章 寒铁", bodyText: "铁匠铺内火光冲天。" });
  const ch4 = mod.upsertMemoryChapter(novelId, { id: "ch4", seqOrder: 4, title: "第四章 对峙", bodyText: "林深与沈青在古寺正殿对峙。" });
  assert.equal(ch1.state, "drafting");

  // 2. State machine & concurrency lock guards
  const ex1 = mod.beginBookChapterExtraction(novelId, "ch1", "job_1");
  assert.equal(mod.getMemoryChapter(novelId, "ch1").lockedByJobId, "job_1");
  assert.throws(
    () => mod.beginBookChapterExtraction(novelId, "ch1", "job_concurrent"),
    (err) => err.code === "EXTRACTION_LOCKED_OR_INVALID_STATE",
  );
  // Direct extracting -> verified must be rejected
  assert.throws(
    () => mod.verifyBookChapterDiff(novelId, { chapterId: "ch1", diffId: "nonexistent" }),
    (err) => err.code === "INVALID_STATE_TRANSITION",
  );

  // Mid-extraction edit guard (stale content hash)
  const staleRes = mod.completeBookChapterExtraction(novelId, {
    chapterId: "ch1",
    jobId: "job_1",
    sourceContentHash: "wrong_stale_hash",
    proposal: { entity_ops: [], chapter_summary_200: "过期摘要" },
  });
  assert.deepEqual(staleRes, { accepted: false, reason: "stale_content_hash" });
  const afterStale = mod.getMemoryChapter(novelId, "ch1");
  assert.equal(afterStale.state, "dirty");
  assert.equal(afterStale.dirtyReason, "self_edited");
  assert.equal(afterStale.lockedByJobId, null);

  // Direct dirty -> verified must be rejected
  assert.throws(
    () => mod.verifyBookChapterDiff(novelId, { chapterId: "ch1", diffId: "nonexistent" }),
    (err) => err.code === "INVALID_STATE_TRANSITION",
  );

  // Extraction failure guard (dirty -> extracting -> fail -> dirty, preserves verified if existed)
  mod.beginBookChapterExtraction(novelId, "ch1", "job_fail");
  assert.equal(mod.failBookChapterExtraction(novelId, "ch1", "job_fail"), true);
  assert.equal(mod.getMemoryChapter(novelId, "ch1").state, "dirty");
  assert.equal(mod.getMemoryChapter(novelId, "ch1").lockedByJobId, null);

  // Verify direct drafting -> verified is blocked
  assert.throws(
    () => mod.verifyBookChapterDiff(novelId, { chapterId: "ch2", diffId: "nonexistent" }),
    (err) => err.code === "INVALID_STATE_TRANSITION",
  );

  // Complete ch1 extraction validly
  const ex1Ok = mod.beginBookChapterExtraction(novelId, "ch1", "job_1b");
  const comp1 = mod.completeBookChapterExtraction(novelId, {
    chapterId: "ch1",
    jobId: "job_1b",
    sourceContentHash: ex1Ok.contentHash,
    proposal: {
      time_cursor_delta: "崇祯八年二月初九·辰时",
      entity_ops: [
        { op: "set", entity_id: "ent_lin", field: "location", old: "青城渡口", new: "古寺暗室", evidence: "林深潜入古寺暗室" },
        { op: "append", entity_id: "ent_lin", field: "inventory", new: "密档残片" },
      ],
      knowledge_edges: [
        {
          id: "ke_lin_secret",
          character_id: "ent_lin",
          fact_id: "fact_secret_1",
          fact_code: "FACT-001",
          fact_summary: "钦差密档被调包成空白账本。",
          is_secret: true,
          source_type: "witnessed",
          confidence: "certain",
          evidence_excerpt: "林深亲手展开密档残片",
        },
        {
          id: "ke_public_1",
          character_id: "ent_lin",
          fact_id: "fact_public_1",
          fact_summary: "城门因大雪封道。",
          is_secret: false,
          source_type: "initial",
          confidence: "certain",
        },
        {
          id: "ke_rejected_candidate",
          character_id: "ent_shen",
          fact_id: "fact_secret_1",
          source_type: "heard",
          confidence: "misinformed",
        },
      ],
      chapter_summary_200: "林深在渡口获得密档残片并潜入古寺暗室。",
    },
  });
  assert.equal(comp1.accepted, true);
  assert.equal(mod.getMemoryChapter(novelId, "ch1").state, "pending_review");

  // Author selectively approves only Lin's edges (rejecting Shen's candidate edge!) + plants hook
  const ver1 = mod.verifyBookChapterDiff(novelId, {
    chapterId: "ch1",
    diffId: comp1.diffId,
    approvedEdgeIds: ["ke_lin_secret", "ke_public_1"],
    approvedHooks: [
      {
        op: "plant",
        hook_id: "hook_1",
        title: "调包的密档",
        description: "空白账本背后的真账在谁手里",
        expected_payoff_seq: 4,
        priority: "high",
        entity_ids: ["ent_lin"],
      },
      {
        op: "plant",
        hook_id: "hook_2",
        title: "无关闲笔",
        description: "第 10 章才回收且仅挂靠寒铁剑",
        expected_payoff_seq: 10,
        priority: "low",
        entity_ids: ["ent_sword"],
      },
    ],
    chapterSummary200: "林深拿到调包密档并潜入古寺暗室（作者核准版）。",
  });
  assert.equal(mod.getMemoryChapter(novelId, "ch1").state, "verified");

  // Partial unique index enforces max 1 verified diff per chapter
  assert.throws(() => {
    db.prepare(`
      INSERT INTO chapter_diffs (id, chapter_id, seq_order, diff_version, source_content_hash, status)
      VALUES ('diff_dup', 'ch1', 1, 99, 'abc', 'verified')
    `).run();
  }, /UNIQUE constraint failed/);

  // Invalid JSON check constraint guard
  assert.throws(() => {
    db.prepare(`INSERT INTO entities (id, type, name, aliases_json) VALUES ('ent_bad', 'character', '坏数据', '{bad')`).run();
  }, /CHECK constraint failed|malformed JSON/);

  // Seed & verify ch2 with a 'misinformed' edge for Shen on fact_secret_1, plus ch3 certain edge, ch4 reading ent_lin
  const ex2 = mod.beginBookChapterExtraction(novelId, "ch2", "job_2");
  const comp2 = mod.completeBookChapterExtraction(novelId, {
    chapterId: "ch2",
    jobId: "job_2",
    sourceContentHash: ex2.contentHash,
    proposal: {
      time_cursor_delta: "崇祯八年二月初九·午时",
      entity_ops: [{ op: "set", entity_id: "ent_shen", field: "location", old: "城北茶肆", new: "驿馆后院" }],
      knowledge_edges: [
        {
          id: "ke_shen_misinformed",
          character_id: "ent_shen",
          fact_id: "fact_secret_1",
          source_type: "heard",
          confidence: "misinformed",
          evidence_excerpt: "沈青误信谣言以为密档已焚毁",
        },
      ],
      chapter_summary_200: "沈青转移至驿馆后院并误信密档已毁。",
    },
  });
  mod.verifyBookChapterDiff(novelId, {
    chapterId: "ch2",
    diffId: comp2.diffId,
    approvedEdgeIds: ["ke_shen_misinformed"],
    chapterSummary200: "沈青转移至驿馆后院并误信密档已毁。",
  });

  // Misinformed edge must NEVER enter knownFacts and must NOT clear true secret blindSpots
  const shenAtCh3 = mod.getBookCharacterEpistemic(novelId, "ent_shen", 3);
  assert.equal(shenAtCh3.knownFacts.length, 0);
  assert.equal(shenAtCh3.misinformedFacts.some((f) => f.id === "fact_secret_1" && f.confidence === "misinformed"), true);
  assert.equal(shenAtCh3.blindSpots.some((b) => b.id === "fact_secret_1"), true);

  const ex3 = mod.beginBookChapterExtraction(novelId, "ch3", "job_3");
  const comp3 = mod.completeBookChapterExtraction(novelId, {
    chapterId: "ch3",
    jobId: "job_3",
    sourceContentHash: ex3.contentHash,
    proposal: {
      entity_ops: [{ op: "set", entity_id: "ent_sword", field: "status", new: "重铸开锋" }],
      knowledge_edges: [
        {
          id: "ke_shen_learns_truth",
          character_id: "ent_shen",
          fact_id: "fact_secret_1",
          source_type: "witnessed",
          confidence: "certain",
          evidence_excerpt: "沈青暗中验看真账本",
        },
      ],
      chapter_summary_200: "寒铁剑重铸开锋，沈青查明密档调包真相。",
    },
  });
  mod.verifyBookChapterDiff(novelId, {
    chapterId: "ch3",
    diffId: comp3.diffId,
    approvedEdgeIds: ["ke_shen_learns_truth"],
    chapterSummary200: "寒铁剑重铸开锋，沈青查明密档调包真相。",
  });

  const ex4 = mod.beginBookChapterExtraction(novelId, "ch4", "job_4");
  const comp4 = mod.completeBookChapterExtraction(novelId, {
    chapterId: "ch4",
    jobId: "job_4",
    sourceContentHash: ex4.contentHash,
    proposal: {
      entity_ops: [{ op: "set", entity_id: "ent_lin", field: "hp", new: 80 }],
      entity_refs: [{ entity_id: "ent_shen", access_type: "read" }],
      chapter_summary_200: "林深与沈青对峙受伤。",
    },
  });
  mod.verifyBookChapterDiff(novelId, { chapterId: "ch4", diffId: comp4.diffId, chapterSummary200: "林深与沈青对峙受伤。" });

  // Secondary content_hash guard inside verifyBookChapterDiff (edit occurs during pending_review)
  const ch4DirtyTestStart = mod.markBookChapterDirty(novelId, "ch4", "manual_mark");
  void ch4DirtyTestStart;
  const ex4Review = mod.beginBookChapterExtraction(novelId, "ch4", "job_4_review_stale");
  const comp4Review = mod.completeBookChapterExtraction(novelId, {
    chapterId: "ch4",
    jobId: "job_4_review_stale",
    sourceContentHash: ex4Review.contentHash,
    proposal: { entity_ops: [{ op: "set", entity_id: "ent_lin", field: "hp", new: 75 }] },
  });
  assert.equal(comp4Review.accepted, true);
  // Simulate external edit mutating chapters.content_hash while ch4 is pending_review
  db.prepare("UPDATE chapters SET content_hash = 'edited_during_review_hash' WHERE id = 'ch4'").run();
  assert.throws(
    () => mod.verifyBookChapterDiff(novelId, { chapterId: "ch4", diffId: comp4Review.diffId }),
    (err) => err.code === "STALE_CONTENT_HASH",
  );
  // Rejection and dirty transition must have persisted cleanly after STALE_CONTENT_HASH
  assert.equal(db.prepare("SELECT status FROM chapter_diffs WHERE id = ?").get(comp4Review.diffId).status, "rejected");
  assert.equal(mod.getMemoryChapter(novelId, "ch4").state, "dirty");
  assert.equal(mod.getMemoryChapter(novelId, "ch4").dirtyReason, "self_edited");
  // Restore ch4 back to verified so downstream cascade & reorder assertions proceed cleanly
  const ex4Fix = mod.beginBookChapterExtraction(novelId, "ch4", "job_4_fix");
  const comp4Fix = mod.completeBookChapterExtraction(novelId, {
    chapterId: "ch4",
    jobId: "job_4_fix",
    sourceContentHash: ex4Fix.contentHash,
    proposal: {
      entity_ops: [{ op: "set", entity_id: "ent_lin", field: "hp", new: 80 }],
      entity_refs: [{ entity_id: "ent_shen", access_type: "read" }],
      chapter_summary_200: "林深与沈青对峙受伤。",
    },
  });
  mod.verifyBookChapterDiff(novelId, { chapterId: "ch4", diffId: comp4Fix.diffId, chapterSummary200: "林深与沈青对峙受伤。" });

  // 3. Dual-track replay & epistemic isolation before chapter 4
  const snapAtCh4 = mod.getBookReplaySnapshot(novelId, 4);
  assert.equal(snapAtCh4.timeCursor, "崇祯八年二月初九·午时");
  assert.equal(snapAtCh4.appliedDiffCount, 3);
  assert.equal(snapAtCh4.entities.ent_lin.location, "古寺暗室");
  assert.deepEqual(snapAtCh4.entities.ent_lin.inventory, ["油纸灯", "密档残片"]);
  assert.equal(snapAtCh4.entities.ent_shen.location, "驿馆后院");
  assert.equal(snapAtCh4.entities.ent_sword.status, "重铸开锋");

  const linEpistemic = mod.getBookCharacterEpistemic(novelId, "ent_lin", 4);
  assert.equal(linEpistemic.knownFacts.some((f) => f.id === "fact_secret_1"), true);
  assert.equal(linEpistemic.blindSpots.length, 0);

  const shenEpistemic = mod.getBookCharacterEpistemic(novelId, "ent_shen", 4);
  assert.equal(shenEpistemic.knownFacts.some((f) => f.id === "fact_secret_1" && f.confidence === "certain"), true, "Ch3 certain edge unlocks fact_secret_1 by ch4");
  assert.equal(shenEpistemic.misinformedFacts.length, 0, "Ch3 certain edge supersedes earlier misinformed state");
  assert.equal(shenEpistemic.blindSpots.some((b) => b.id === "fact_secret_1"), false, "Learned secret leaves blindSpots");
  assert.equal(shenEpistemic.blindSpots.some((b) => b.id === "fact_public_1"), false, "Public fact (is_secret=0) must NOT be in blindSpots");

  // L4 hooks query: before chapter 3 with cast [ent_lin] -> hook_1 matches, hook_2 excluded (due 10 > 6 and ent_sword not in cast)
  const hooksForCh3 = mod.getBookRelevantHooks(novelId, 3, ["ent_lin"]);
  assert.deepEqual(hooksForCh3.map((h) => h.id), ["hook_1"]);
  // Priority ordering: high > normal > low when empty cast + close payoff window
  const hooksUrgent = mod.getBookRelevantHooks(novelId, 8, []);
  assert.deepEqual(hooksUrgent.map((h) => h.id), ["hook_1", "hook_2"]);

  // 4. Entity-level upstream_cascade dirtying (including read/mentioned-only downstream chapter):
  // Add ch5 which ONLY 'mentioned' ent_lin (zero writes) -> edit ch1 (writes ent_lin) -> ch4 and ch5 both become dirty(upstream_cascade), while ch3 (ent_sword only) stays verified!
  mod.upsertMemoryChapter(novelId, { id: "ch5", seqOrder: 5, title: "第五章 暗影", bodyText: "远方传来关于林深佩剑的议论。" });
  const ex5 = mod.beginBookChapterExtraction(novelId, "ch5", "job_5");
  const comp5 = mod.completeBookChapterExtraction(novelId, {
    chapterId: "ch5",
    jobId: "job_5",
    sourceContentHash: ex5.contentHash,
    proposal: {
      entity_ops: [],
      entity_refs: [{ entity_id: "ent_lin", access_type: "mentioned" }],
      chapter_summary_200: "远方传闻提及林深。",
    },
  });
  mod.verifyBookChapterDiff(novelId, {
    chapterId: "ch5",
    diffId: comp5.diffId,
    entityRefs: [{ entity_id: "ent_lin", access_type: "mentioned" }],
    approvedHooks: [{ op: "trigger", hook_id: "hook_1" }, { op: "close", hook_id: "hook_2" }],
    chapterSummary200: "远方传闻提及林深。",
  });

  mod.markBookChapterDirty(novelId, "ch1", "self_edited");
  assert.equal(mod.getMemoryChapter(novelId, "ch1").state, "dirty");
  const ch1ExRetry = mod.beginBookChapterExtraction(novelId, "ch1", "job_1_retry");
  const ch1CompRetry = mod.completeBookChapterExtraction(novelId, {
    chapterId: "ch1",
    jobId: "job_1_retry",
    sourceContentHash: ch1ExRetry.contentHash,
    proposal: {
      entity_ops: [{ op: "set", entity_id: "ent_lin", field: "location", new: "客栈二楼" }],
      chapter_summary_200: "改写第一章：林深在客栈二楼。",
    },
  });
  const ch1VerRetry = mod.verifyBookChapterDiff(novelId, {
    chapterId: "ch1",
    diffId: ch1CompRetry.diffId,
    chapterSummary200: "改写第一章：林深在客栈二楼。",
  });
  // Old verified diff was superseded
  const ch1Diffs = mod.listChapterDiffs(novelId, "ch1");
  assert.equal(ch1Diffs.filter((d) => d.status === "verified").length, 1);
  assert.equal(ch1Diffs.filter((d) => d.status === "superseded").length, 1);
  assert.equal(ch1VerRetry.cascadedChapterIds.includes("ch4"), true);
  assert.equal(ch1VerRetry.cascadedChapterIds.includes("ch5"), true, "Downstream mentioned-only ch5 must cascade dirty");
  assert.equal(mod.getMemoryChapter(novelId, "ch3").state, "verified", "Unrelated ch3 (ent_sword) must remain verified");
  assert.equal(mod.getMemoryChapter(novelId, "ch4").state, "dirty");
  assert.equal(mod.getMemoryChapter(novelId, "ch4").dirtyReason, "upstream_cascade");
  assert.equal(mod.getMemoryChapter(novelId, "ch5").dirtyReason, "upstream_cascade");

  // 5. Two-phase chapter reordering sync & causal dirtying (adjacent swap + cross-chapter move)
  // Seed an arc summary spanning ch2..ch4 to verify cross-range stale marking
  db.prepare(`
    INSERT INTO summaries (id, level, start_seq, end_seq, chapter_id, content, token_estimate, status)
    VALUES ('sum_arc_1', 'arc', 2, 4, NULL, '二至四章弧线摘要', 12, 'verified')
  `).run();

  // Adjacent swap: swap ch2 and ch3 -> [ch1, ch3, ch2, ch4, ch5]
  const swapped = mod.reorderMemoryChapters(novelId, ["ch1", "ch3", "ch2", "ch4", "ch5"]);
  assert.deepEqual(swapped.map((c) => [c.id, c.seqOrder]), [
    ["ch1", 1],
    ["ch3", 2],
    ["ch2", 3],
    ["ch4", 4],
    ["ch5", 5],
  ]);

  // Cross-chapter move: move ch4 before ch2 -> [ch1, ch4, ch3, ch2, ch5]
  const reordered = mod.reorderMemoryChapters(novelId, ["ch1", "ch4", "ch3", "ch2", "ch5"]);
  assert.deepEqual(reordered.map((c) => [c.id, c.seqOrder]), [
    ["ch1", 1],
    ["ch4", 2],
    ["ch3", 3],
    ["ch2", 4],
    ["ch5", 5],
  ]);
  // Verify synced seq_order across ALL dependent tables
  assert.equal(db.prepare("SELECT seq_order FROM chapter_diffs WHERE chapter_id = 'ch4' AND status = 'verified'").get().seq_order, 2);
  assert.equal(db.prepare("SELECT seq_order FROM diff_entity_refs WHERE chapter_id = 'ch4' LIMIT 1").get().seq_order, 2);
  assert.equal(db.prepare("SELECT seq_order FROM knowledge_edges WHERE chapter_id = 'ch3' AND status = 'verified'").get().seq_order, 3);
  assert.equal(db.prepare("SELECT seq_order FROM chapter_contents WHERE chapter_id = 'ch2'").get().seq_order, 4);
  assert.equal(db.prepare("SELECT origin_seq_order FROM facts WHERE id = 'fact_secret_1'").get().origin_seq_order, 1);
  const hook1Row = db.prepare("SELECT planted_seq_order, expected_payoff_seq FROM hooks WHERE id = 'hook_1'").get();
  assert.equal(hook1Row.planted_seq_order, 1);
  assert.equal(hook1Row.expected_payoff_seq, 2);
  const hook2Row = db.prepare("SELECT closed_seq_order FROM hooks WHERE id = 'hook_2'").get();
  assert.equal(hook2Row.closed_seq_order, 5);
  assert.equal(db.prepare("SELECT start_seq, end_seq, status FROM summaries WHERE chapter_id = 'ch3'").get().start_seq, 3);
  assert.equal(db.prepare("SELECT status FROM summaries WHERE id = 'sum_arc_1'").get().status, "stale");
  assert.equal(mod.getMemoryChapter(novelId, "ch1").state, "verified", "Untouched seq 1 stays verified");
  assert.equal(mod.getMemoryChapter(novelId, "ch2").dirtyReason, "chapter_reordered");
  assert.equal(mod.getMemoryChapter(novelId, "ch3").dirtyReason, "chapter_reordered");

  // 6. FTS5 trigram + LIKE escaping security (Patch 4a)
  const ftsHits = mod.searchMemoryChapters(novelId, "林深在青城渡口");
  assert.equal(ftsHits.length >= 1, true);
  assert.equal(ftsHits[0].matchMode, "fts5");
  assert.equal(ftsHits[0].chapterId, "ch1");

  // Injection payload must not throw FTS syntax errors
  const injHits = mod.searchMemoryChapters(novelId, 'foo" OR 1=1 NEAR(a b)');
  assert.equal(Array.isArray(injHits), true);

  // 2-char LIKE escaping: '%', '_', and '\' must match literally, not as wildcards
  assert.equal(mod.searchMemoryChapters(novelId, "林深").some((h) => h.chapterId === "ch1"), true);
  assert.equal(mod.searchMemoryChapters(novelId, "%1")[0].chapterId, "ch1");
  assert.equal(mod.searchMemoryChapters(novelId, "_密")[0].chapterId, "ch1");
  assert.equal(mod.searchMemoryChapters(novelId, "\\密")[0].chapterId, "ch1");
  assert.equal(mod.searchMemoryChapters(novelId, "%%").length, 0);
  assert.equal(mod.searchMemoryChapters(novelId, "__").length, 0);

  // Update body text via notify hook and check FTS trigger update
  mod.notifyMemoryChapterContentEditedIfIndexed(novelId, "ch3", "<p>全新玄铁锻剑秘闻。</p>", ch3.title);
  assert.equal(mod.getMemoryChapter(novelId, "ch3").dirtyReason, "self_edited");
  assert.equal(mod.searchMemoryChapters(novelId, "玄铁锻剑")[0].chapterId, "ch3");

  // 7. 220-chapter realistic replay & epistemic latency benchmark (<20ms)
  const perfBookId = "nov_mem_perf_220";
  const perfDb = mod.getBookMemoryDb(perfBookId);
  mod.memoryTx(perfDb, () => {
    mod.upsertMemoryEntity(perfBookId, { id: "hero", type: "character", name: "主角", baseState: { hp: 100, step: 0, skills: ["基础剑法"], attrs: { power: 1 } } });
    mod.upsertMemoryEntity(perfBookId, { id: "ally", type: "character", name: "同伴", baseState: { location: "山门" } });
    mod.upsertMemoryEntity(perfBookId, { id: "rival", type: "character", name: "宿敌", baseState: { status: "潜伏" } });
    mod.upsertMemoryEntity(perfBookId, { id: "relic", type: "item", name: "古玉", baseState: { owner: "hero", charge: 0 } });
    mod.upsertMemoryEntity(perfBookId, { id: "city", type: "location", name: "洛阳", baseState: { alert: "平静" } });
    const now = mod.memoryNowIso();
    const insChap = perfDb.prepare(`
      INSERT INTO chapters (id, seq_order, volume_no, title, file_path, content_hash, word_count, state, verified_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 3000, 'verified', ?, ?)
    `);
    const insDiff = perfDb.prepare(`
      INSERT INTO chapter_diffs (id, chapter_id, seq_order, diff_version, source_content_hash, status, time_cursor_delta, entity_ops_json, created_at, reviewed_at)
      VALUES (?, ?, ?, 1, ?, 'verified', ?, ?, ?, ?)
    `);
    const insFact = perfDb.prepare(`
      INSERT INTO facts (id, code, summary, is_secret, origin_chapter_id, origin_seq_order, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 'active', ?)
    `);
    const insEdge = perfDb.prepare(`
      INSERT INTO knowledge_edges (id, character_id, fact_id, chapter_id, seq_order, source_type, confidence, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'verified', ?)
    `);
    for (let i = 1; i <= 220; i++) {
      const cid = `p_ch_${i}`;
      const hash = `h_${i}`;
      insChap.run(cid, i, Math.ceil(i / 22), `第${i}章`, `chapters/${i}.md`, hash, now, now);
      const ops = [
        { op: "set", entity_id: "hero", field: "step", new: i },
        { op: "merge", entity_id: "hero", field: "attrs", new: { power: i * 2 } },
        { op: "append", entity_id: "hero", field: "skills", new: `招式${i % 12}` },
        { op: "set", entity_id: "relic", field: "charge", new: i % 10 },
        { op: "set", entity_id: "city", field: "alert", new: i % 5 === 0 ? "戒严" : "平静" },
      ];
      insDiff.run(`p_diff_${i}`, cid, i, hash, `第${i}日`, JSON.stringify(ops), now, now);
      const fid = `p_fact_${i}`;
      const isSecret = i % 2 === 0 ? 1 : 0;
      insFact.run(fid, `PF-${i}`, `第${i}章情报线索`, isSecret, cid, i, now);
      insEdge.run(`p_ke_hero_${i}`, "hero", fid, cid, i, "witnessed", "certain", now);
      if (i % 4 === 0) {
        insEdge.run(`p_ke_ally_${i}`, "ally", fid, cid, i, "heard", i % 8 === 0 ? "misinformed" : "certain", now);
      }
    }
  });

  const tStart = performance.now();
  const snap200 = mod.replayWorldState(perfDb, 200);
  const replayMs = performance.now() - tStart;
  assert.equal(snap200.appliedDiffCount, 199);
  assert.equal(snap200.timeCursor, "第199日");
  assert.equal(snap200.entities.hero.step, 199);
  assert.equal(snap200.entities.hero.attrs.power, 398);
  assert.equal(snap200.entities.relic.charge, 9);
  assert.equal(replayMs < 20, true, `220-chapter replay exceeded 20ms: ${replayMs.toFixed(2)}ms`);

  const tEpStart = performance.now();
  const allyEp200 = mod.queryCharacterEpistemic(perfDb, "ally", 200);
  const epistemicMs = performance.now() - tEpStart;
  assert.equal(epistemicMs < 20, true, `220-chapter epistemic query exceeded 20ms: ${epistemicMs.toFixed(2)}ms`);
  assert.equal(allyEp200.knownFacts.every((f) => f.confidence !== "misinformed"), true);
  assert.equal(allyEp200.misinformedFacts.length > 0, true);
  assert.equal(allyEp200.blindSpots.length > 0, true);

  // Verify replayWorldState uses live chapters.seq_order even if chapter_diffs.seq_order is stale
  perfDb.prepare("UPDATE chapter_diffs SET seq_order = 999 WHERE chapter_id = 'p_ch_2'").run();
  const snapAfterStaleDiffSeq = mod.replayWorldState(perfDb, 4);
  assert.equal(snapAfterStaleDiffSeq.appliedDiffCount, 3);
  assert.equal(snapAfterStaleDiffSeq.entities.hero.step, 3);
  assert.equal(snapAfterStaleDiffSeq.timeCursor, "第3日");

  // 8. Windows WAL handle release & file removal (Patch 1)
  const dbFilePath = mod.bookMemoryDbPath(novelId);
  assert.equal(existsSync(dbFilePath), true);
  mod.removeBookMemoryDbFiles(novelId);
  assert.equal(existsSync(dbFilePath), false);
  assert.equal(existsSync(`${dbFilePath}-wal`), false);
  assert.equal(existsSync(`${dbFilePath}-shm`), false);

  console.log(`Memory engine P0-1 ok (replay@200=${replayMs.toFixed(2)}ms, 220 verified diffs)`);
} finally {
  closeAll?.();
  await rm(dir, { recursive: true, force: true });
}
