/**
 * Card P4-1 End-to-End & Unit Verification Suite:
 * 1. Zone A byte-level stability (no timestamps/dynamic chapter numbers) & static_zone_version increment
 * 2. Double-cap + Spillover budget math invariants (full-load, under-load, item-boundary dropped[], configurable 32K cap)
 * 3. Chinese generic co-occurrence, DB CHECK constraint, 2-char short_alias_fallback, stopword block, UNREGISTERED_TERMS
 * 4. local_rewrite lightweight assembly (Zone B = 0 tokens, cap <= 12000, 300-char before/after, epistemic isolation)
 * 5. Dual-track ledger/aliases.json flush, cold delete memory.db* rebuild, and .yanfield backup copy-import ID remap
 * 6. Standalone server auth (401) & /yanfield/api/memory/aliases CRUD smoke
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = process.cwd();
const dir = await mkdtemp(path.join(tmpdir(), "yanfield-memory-p41-"));
const dbPath = path.join(dir, "yanfield.db");
process.env.YANFIELD_DB_PATH = dbPath;
process.env.YANFIELD_IN_DSH = "0";
delete process.env.YANFIELD_SECRET_KEY;

let closeDatabase;
let closeAllMemory;

try {
  // Bundle server modules for Groups 1–5
  const outfile = path.join(dir, "memory-p41-bundle.mjs");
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
        'export * from "@/lib/memory/state-machine"',
        'export * from "@/lib/memory/aliases"',
        'export * from "@/lib/memory/context-builder"',
        'export * from "@/lib/memory/ledger"',
        'export * from "@/lib/memory/disk-writer"',
      ].join("\n"),
      resolveDir: root,
      sourcefile: "memory-p41-entry.ts",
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

  // Prepare fixture novel
  const novel = mod.createNovel({ title: "P4-1 缓存溢出与别名测试书", genre: "悬疑", targetWords: 120000 });
  const novelId = novel.id;
  const db = mod.getBookMemoryDb(novelId);

  mod.upsertMemoryEntity(novelId, {
    id: "char_shen",
    type: "character",
    name: "沈砚",
    aliases: ["沈书吏"],
    baseState: { location: "清江浦官仓", condition: "警觉" },
  });
  mod.upsertMemoryEntity(novelId, {
    id: "char_zhou",
    type: "character",
    name: "周管事",
    aliases: [],
    baseState: { location: "西院仓房", condition: "从容" },
  });
  mod.upsertMemoryEntity(novelId, {
    id: "item_yupei",
    type: "item",
    name: "青龙玉佩",
    aliases: ["玉佩"],
    baseState: { owner: "沈砚" },
  });
  mod.upsertMemoryChapter(novelId, {
    id: "ch_1",
    seqOrder: 1,
    volumeNo: 1,
    title: "第一章 · 官仓初探",
    bodyText: "沈砚在官仓中查验底账。",
  });
  mod.upsertMemoryChapter(novelId, {
    id: "ch_12",
    seqOrder: 12,
    volumeNo: 1,
    title: "第十二章 · 暗夜对峙",
    bodyText: "次日清晨，沈砚在客栈大堂等候消息。",
  });

  // Add verified volume summary, arc summary, and active hook (to verify local_rewrite skips Zone B)
  db.prepare(`
    INSERT INTO summaries (id, level, start_seq, end_seq, chapter_id, content, token_estimate, status, updated_at)
    VALUES
      ('sum_vol_1', 'volume', 1, 30, NULL, '第一卷总纲：清江浦官仓底账案牵出运河漕运贪腐网络。', 40, 'verified', datetime('now')),
      ('sum_arc_1_10', 'arc', 1, 10, NULL, '第1-10章归档：沈砚发现火耗账目异常并追查青铜印去向。', 40, 'verified', datetime('now'))
  `).run();

  mod.upsertMemoryHook(novelId, {
    id: "hook_seal",
    title: "失踪的青铜印",
    description: "沈砚遗失的青铜印尚未查明下落",
    plantedChapterId: "ch_1",
    plantedSeqOrder: 1,
    state: "open",
    priority: "high",
    entityIds: ["char_shen"],
  });

  // Facts & epistemic edges for char_zhou (misinformed + blindSpot)
  mod.upsertMemoryFact(novelId, {
    id: "fact_fire_fake",
    summary: "官仓底账早已在仓库失火中烧毁（伪造假象）",
    originChapterId: "ch_1",
    originSeqOrder: 1,
    isSecret: true,
    isActive: true,
  });
  mod.upsertMemoryFact(novelId, {
    id: "fact_real_ledger",
    summary: "沈砚已经暗中抄录了真正的官仓底账副本",
    originChapterId: "ch_1",
    originSeqOrder: 1,
    isSecret: true,
    isActive: true,
  });
  const begin = mod.beginBookChapterExtraction(novelId, "ch_1", "job_p41");
  const prop = mod.completeBookChapterExtraction(novelId, {
    chapterId: "ch_1",
    jobId: "job_p41",
    sourceContentHash: begin.contentHash,
    proposal: {
      time_cursor_delta: "崇祯八年二月初九",
      entity_ops: [],
      knowledge_edges: [
        {
          character_id: "char_zhou",
          fact_id: "fact_fire_fake",
          source_type: "document",
          confidence: "misinformed",
          evidence_excerpt: "周管事深信底账已被烧毁",
        },
        {
          character_id: "char_shen",
          fact_id: "fact_real_ledger",
          source_type: "witnessed",
          confidence: "certain",
          evidence_excerpt: "沈砚连夜抄录真账",
        },
      ],
      hooks: [],
      chapter_summary_200: "第一章摘要：沈砚抄录真账，周管事被假火险文书蒙蔽。",
    },
  });
  assert.equal(prop.accepted, true);
  mod.verifyBookChapterDiff(novelId, { chapterId: "ch_1", diffId: prop.diffId });

  // ===========================================================================
  // Group 1: Zone A byte-level stability & static_zone_version increment
  // ===========================================================================
  {
    const spec1 = {
      writingRules: "克制白描，严禁剧透角色未知信息。",
      styleGuide: "明清官场悬疑语感",
      forbiddenWords: ["突然", "仿佛"],
    };
    const r1 = mod.buildDeterministicMemoryContext({
      novelId,
      targetSeq: 12,
      castEntityIds: ["char_shen"],
      staticZoneSpec: spec1,
    });
    const r2 = mod.buildDeterministicMemoryContext({
      novelId,
      targetSeq: 12,
      castEntityIds: ["char_shen"],
      staticZoneSpec: spec1,
    });

    assert.equal(r1.zones?.A.cacheable, true);
    assert.equal(r1.zones?.B.cacheable, false);
    assert.equal(r1.zones?.C.cacheable, false);
    assert.equal(r1.zones?.D.cacheable, false);
    assert.equal(r1.zones?.A.content, r2.zones?.A.content, "Zone A content must be byte-identical across repeated calls");
    assert.equal(r1.cachePrefixTokens, r2.cachePrefixTokens, "cachePrefixTokens must be identical");
    assert.equal(r1.staticZoneVersion, 1);
    assert.equal(r2.staticZoneVersion, 1);
    assert.ok(!/\d{4}-\d{2}-\d{2}T/.test(r1.zones?.A.content ?? ""), "Zone A must NOT contain ISO timestamps");
    assert.ok(!(r1.zones?.A.content ?? "").includes("第12章"), "Zone A must NOT contain dynamic chapter numbers");

    // Mutate Zone A spec -> staticZoneVersion must increment to 2
    const r3 = mod.buildDeterministicMemoryContext({
      novelId,
      targetSeq: 12,
      castEntityIds: ["char_shen"],
      staticZoneSpec: { ...spec1, styleGuide: "冷峻短句，增加动作细节" },
    });
    assert.equal(r3.staticZoneVersion, 2, "staticZoneVersion must increment when Zone A content changes");
  }
  console.log("[memory-p4-1] Group 1 passed (Zone A byte-level stability + static_zone_version increment)");

  // ===========================================================================
  // Group 2: Double-cap + Spillover budget math invariants
  // ===========================================================================
  {
    // Default absCap = 24000; configurable up to 32000
    assert.equal(mod.computeMemoryBudget(1_000_000).hardCapTokens, 24_000);
    assert.equal(mod.computeMemoryBudget(1_000_000, { budgetAbsCap: 32_000 }).hardCapTokens, 32_000);

    // Full-load fixture: hardCapTokens = 1000, fixedTotal = 200 -> poolAfterReserve = 800
    // bMin = 200, cMin = 360, dMin = 240
    const calc = mod.computeMemoryBudget(5_000); // hardCapTokens = 1000
    assert.equal(calc.hardCapTokens, 1000);

    const fullRes = mod.allocateFourZoneSpillover({
      budgetCalc: calc,
      zoneATokens: 50,
      fixedTokens: 100,
      reserveTokens: 50,
      itemsB: [
        { id: "b1", zone: "B", priority: 100, tokens: 120, content: "B1 full sentence." },
        { id: "b2", zone: "B", priority: 90, tokens: 80, content: "B2 full sentence." },
        { id: "b3_drop", zone: "B", priority: 80, tokens: 60, content: "B3 dropped." },
      ],
      itemsD: [
        { id: "d1", zone: "D", priority: 100, tokens: 140, content: "D1 full sentence." },
        { id: "d2", zone: "D", priority: 90, tokens: 100, content: "D2 full sentence." },
        { id: "d3_drop", zone: "D", priority: 80, tokens: 50, content: "D3 dropped." },
      ],
      itemsC: [
        { id: "c1", zone: "C", priority: 100, tokens: 200, content: "C1 full card." },
        { id: "c2", zone: "C", priority: 90, tokens: 160, content: "C2 full card." },
        { id: "c3_drop", zone: "C", priority: 80, tokens: 90, content: "C3 dropped card." },
      ],
    });
    const fb = fullRes.budget;
    assert.equal(fb.bMin + fb.cMin + fb.dMin, fb.poolAfterReserve);
    assert.equal(fb.cCap, fb.cMin + fb.spilloverFromB + fb.spilloverFromD);
    assert.equal(fb.totalUsed, fb.hardCapTokens);
    assert.equal(fb.headroomUnused, 0);
    assert.equal(fullRes.dropped.length, 3);
    assert.deepEqual(
      fullRes.dropped.map((d) => d.itemId),
      ["b3_drop", "d3_drop", "c3_drop"],
    );
    // Item-boundary invariant: kept items retain exact original content with zero mid-sentence slicing
    assert.equal(fullRes.keptC[0].content, "C1 full card.");

    // Under-load + spillover fixture: B uses 50/200 (spill 150), D uses 40/240 (spill 200) -> cCap = 360 + 350 = 710
    const underRes = mod.allocateFourZoneSpillover({
      budgetCalc: calc,
      zoneATokens: 50,
      fixedTokens: 100,
      reserveTokens: 50,
      itemsB: [{ id: "b1", zone: "B", priority: 100, tokens: 50, content: "B1" }],
      itemsD: [{ id: "d1", zone: "D", priority: 100, tokens: 40, content: "D1" }],
      itemsC: [
        { id: "c1", zone: "C", priority: 100, tokens: 300, content: "C1" },
        { id: "c2", zone: "C", priority: 90, tokens: 250, content: "C2" },
      ],
    });
    const ub = underRes.budget;
    assert.equal(ub.spilloverFromB, 150);
    assert.equal(ub.spilloverFromD, 200);
    assert.equal(ub.spilloverTotal, 350);
    assert.equal(ub.cCap, 710);
    assert.equal(underRes.keptC.length, 2, "Spillover from B+D must allow both C items (550 <= 710)");
    assert.ok(ub.totalUsed < ub.hardCapTokens);
    assert.equal(ub.totalUsed + ub.headroomUnused, ub.hardCapTokens);
  }
  console.log("[memory-p4-1] Group 2 passed (Double-cap + Spillover math invariants & item-boundary trimming)");

  // ===========================================================================
  // Group 3: Generic co-occurrence, DB CHECK constraint, short fallback, stopwords, UNREGISTERED_TERMS
  // ===========================================================================
  {
    // DB CHECK constraint: is_generic=1 with require_cooccurrence=0 must fail
    assert.throws(
      () => {
        db.prepare(`
          INSERT INTO entity_aliases (id, entity_type, entity_id, alias_text, char_len, is_primary, is_generic, is_stopword, require_cooccurrence, min_trigger_len, weight)
          VALUES ('bad_gen', 'character', 'char_zhou', '大人', 2, 0, 1, 0, 0, 2, 1.0)
        `).run();
      },
      /CHECK/i,
      "SQLite CHECK constraint must reject is_generic=1 with require_cooccurrence=0",
    );

    // Register generic alias "大人" (with requireCooccurrence: true) and stopword alias "管事"
    mod.createEntityAlias(novelId, {
      entityType: "character",
      entityId: "char_zhou",
      aliasText: "大人",
      isGeneric: true,
      requireCooccurrence: true,
      weight: 0.9,
    });
    mod.createEntityAlias(novelId, {
      entityType: "character",
      entityId: "char_zhou",
      aliasText: "老陈",
      isStopword: true,
      weight: 1.0,
    });

    // Generic alone ("大人") + stopword ("老陈") must NOT trigger char_zhou
    const soloRes = mod.matchAliasesInText(db, "大堂里人人都在喊大人，又提到老陈的旧事。");
    assert.equal(soloRes.matchedEntityIds.includes("char_zhou"), false, "Generic alone and stopword must NOT trigger");

    // Same paragraph with non-generic "沈砚" + generic "大人" -> char_zhou MUST trigger with cooccurrenceWith="沈砚"
    const coRes = mod.matchAliasesInText(db, "沈砚推门而入，冷眼看着座上的大人。");
    assert.equal(coRes.matchedEntityIds.includes("char_shen"), true);
    assert.equal(coRes.matchedEntityIds.includes("char_zhou"), true, "Generic alias must trigger when co-occurring with non-generic in same paragraph");
    const zhouTrace = coRes.trace.find((t) => t.entityId === "char_zhou");
    assert.equal(zhouTrace?.cooccurrenceWith, "沈砚");

    // 2-char short alias "玉佩" -> short_alias_fallback
    const shortRes = mod.matchAliasesInText(db, "桌角放着一枚温润的玉佩。");
    const yupeiTrace = shortRes.trace.find((t) => t.entityId === "item_yupei");
    assert.ok(yupeiTrace, "2-char alias '玉佩' must match");
    assert.equal(yupeiTrace.matchedBy, "short_alias_fallback");

    // Unregistered proper noun repeated across 2 paragraphs -> UNREGISTERED_TERMS warning
    const unregCtx = mod.buildDeterministicMemoryContext({
      novelId,
      targetSeq: 12,
      castEntityIds: ["char_shen"],
      sceneInputText: "第一段提到暗藏「玄铁令」的木匣。\n第二段再次提起「玄铁令」与密道机关。",
    });
    const unregWarn = (unregCtx.warnings ?? []).find((w) => w.code === "UNREGISTERED_TERMS");
    assert.ok(
      unregWarn && unregWarn.code === "UNREGISTERED_TERMS" && unregWarn.terms.includes("玄铁令"),
      `Expected UNREGISTERED_TERMS containing 玄铁令, got ${JSON.stringify(unregCtx.warnings)}`,
    );
  }
  console.log("[memory-p4-1] Group 3 passed (CHECK constraint + generic co-occurrence + short fallback + stopword + UNREGISTERED_TERMS)");

  // ===========================================================================
  // Group 4: local_rewrite lightweight assembly
  // ===========================================================================
  {
    const beforeLong = "前".repeat(450);
    const afterLong = "后".repeat(450);
    const mainCtx = mod.buildDeterministicMemoryContext({
      novelId,
      targetSeq: 12,
      castEntityIds: ["char_zhou"],
      contextWindow: 128_000,
    });
    const localCtx = mod.buildLocalRewriteMemoryContext({
      novelId,
      targetSeq: 12,
      contextWindow: 128_000,
      targetCharacterIds: ["char_zhou"],
      selectionText: "周管事冷笑一声，早知沈砚抄录了官仓底账的真相。",
      beforeContext: beforeLong,
      afterContext: afterLong,
      instruction: "按周管事当前认知重写",
    });

    assert.equal(localCtx.mode, "local_rewrite");
    assert.equal(localCtx.staticZoneVersion, mainCtx.staticZoneVersion, "Zone A version must match main assembly");
    assert.equal(localCtx.zones?.A.content, mainCtx.zones?.A.content, "Zone A content must be byte-identical to main assembly");
    assert.equal(localCtx.zones?.B.tokens, 0, "local_rewrite must strictly skip Zone B");
    assert.equal(localCtx.zones?.B.content, "");
    assert.equal(localCtx.zones?.B.itemIds.length, 0);
    assert.ok(localCtx.hardCapTokens <= 12_000, `local_rewrite hardCapTokens must be <= 12000, got ${localCtx.hardCapTokens}`);
    assert.ok(localCtx.usedTokens <= localCtx.hardCapTokens);
    assert.ok(!localCtx.contextBlocksMarkdown.includes("第一卷总纲"), "Volume summary must NOT appear in local_rewrite");
    assert.ok(!localCtx.contextBlocksMarkdown.includes("失踪的青铜印"), "Hooks must NOT appear in local_rewrite");
    assert.ok(localCtx.zones?.D.content.includes("前".repeat(300)) && !localCtx.zones?.D.content.includes("前".repeat(301)), "beforeContext must be capped at 300 chars");
    assert.ok(localCtx.zones?.D.content.includes("后".repeat(300)) && !localCtx.zones?.D.content.includes("后".repeat(301)), "afterContext must be capped at 300 chars");
    assert.ok(localCtx.systemConstraintBlock.includes("官仓底账早已在仓库失火中烧毁"), "Target character misinformed fact must be preserved");
    assert.ok(localCtx.systemConstraintBlock.includes("沈砚已经暗中抄录了真正的官仓底账副本"), "Target character blindSpot must be preserved");
    assert.ok(localCtx.systemConstraintBlock.includes("局部改写硬约束"));
  }
  console.log("[memory-p4-1] Group 4 passed (local_rewrite skips Zone B, <=12K cap, 300-char window, epistemic isolation)");

  // ===========================================================================
  // Group 5: Dual-track ledger/aliases.json + cold rebuild + .yanfield remap
  // ===========================================================================
  {
    mod.flushBookLedgerToDisk(novelId);
    const aliasesJsonPath = path.join(dir, "books", novelId, "ledger", "aliases.json");
    assert.ok(existsSync(aliasesJsonPath), "ledger/aliases.json must exist on disk");
    const diskAliases = JSON.parse(await readFile(aliasesJsonPath, "utf8"));
    const genericDisk = diskAliases.find((a) => a.aliasText === "大人");
    const stopDisk = diskAliases.find((a) => a.aliasText === "老陈");
    assert.equal(genericDisk?.isGeneric, true);
    assert.equal(genericDisk?.requireCooccurrence, true);
    assert.equal(stopDisk?.isStopword, true);

    // Cold delete memory.db* and rebuild
    mod.removeBookMemoryDbFiles(novelId);
    assert.equal(existsSync(path.join(dir, "books", novelId, "memory.db")), false);
    const report = mod.rebuildBookMemoryFromDisk(novelId, { syncToMainDb: false });
    assert.ok((report.rebuiltAliases ?? 0) >= 4, `Expected rebuiltAliases >= 4, got ${report.rebuiltAliases}`);

    const rebuiltAliases = mod.listEntityAliases(novelId);
    const genericRebuilt = rebuiltAliases.find((a) => a.aliasText === "大人");
    const stopRebuilt = rebuiltAliases.find((a) => a.aliasText === "老陈");
    assert.equal(genericRebuilt?.isGeneric, true);
    assert.equal(genericRebuilt?.requireCooccurrence, true);
    assert.equal(stopRebuilt?.isStopword, true);

    // Backup collect + remap (simulating .yanfield book copy-import)
    const backups = mod.collectMemoryBookBackups([novelId]);
    assert.equal(backups.length, 1);
    assert.ok(backups[0].files.some((f) => f.relativePath === "ledger/aliases.json"), "Backup must include ledger/aliases.json");
    const idMap = new Map([
      [novelId, "nov_copied_p41"],
      ["char_zhou", "char_zhou_remapped"],
      ["char_shen", "char_shen_remapped"],
    ]);
    const remapped = mod.remapMemoryBookBackup(backups[0], idMap);
    const remappedAliasFile = remapped.files.find((f) => f.relativePath === "ledger/aliases.json");
    assert.ok(remappedAliasFile, "Remapped backup must preserve ledger/aliases.json");
    const remappedAliases = JSON.parse(remappedAliasFile.content);
    const remappedGeneric = remappedAliases.find((a) => a.aliasText === "大人");
    assert.equal(remappedGeneric?.entityId, "char_zhou_remapped", "entityId must be remapped on copy-import");
    assert.equal(remappedGeneric?.isGeneric, true);
    assert.equal(remappedGeneric?.requireCooccurrence, true);
  }
  console.log("[memory-p4-1] Group 5 passed (ledger/aliases.json flush + cold rebuild + .yanfield backup remap)");

  // Close in-process DB handles cleanly before spawning standalone server for Group 6
  closeAllMemory();
  closeDatabase();

  // ===========================================================================
  // Group 6: Standalone auth (401) & /yanfield/api/memory/aliases CRUD smoke
  // ===========================================================================
  const serverPath = path.join(root, "dist", "standalone", "server.mjs");
  assert.ok(existsSync(serverPath), "dist/standalone/server.mjs must exist");

  const proc = spawn(process.execPath, [serverPath], {
    cwd: root,
    env: {
      ...process.env,
      YANFIELD_DB_PATH: dbPath,
      YANFIELD_PORT: "0",
      YANFIELD_HOST: "127.0.0.1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let baseUrl = "";
  let token = "";
  try {
    await new Promise((resolve, reject) => {
      let stdout = "";
      const timer = setTimeout(() => reject(new Error(`Standalone startup timeout: ${stdout}`)), 15000);
      proc.stdout.on("data", (chunk) => {
        stdout += chunk.toString();
        for (const line of stdout.split(/\r?\n/)) {
          if (!line.trim().startsWith("{")) continue;
          try {
            const parsed = JSON.parse(line);
            if (parsed.event === "yanfield-standalone-ready") {
              baseUrl = parsed.url;
              token = parsed.token;
              clearTimeout(timer);
              resolve();
            }
          } catch {
            /* wait */
          }
        }
      });
      proc.stderr.on("data", (c) => {
        stdout += c.toString();
      });
      proc.on("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`Standalone exited early with ${code}: ${stdout}`));
      });
    });

    // Unauthenticated must be rejected with 401
    const unauth = await fetch(`${baseUrl}/yanfield/api/memory/aliases?novelId=${novelId}`);
    assert.equal(unauth.status, 401, "Unauthenticated GET /api/memory/aliases must return 401");

    async function api(routePath, init = {}) {
      const res = await fetch(`${baseUrl}/yanfield${routePath}`, {
        ...init,
        headers: {
          "Content-Type": "application/json",
          "x-yanfield-token": token,
          Origin: baseUrl,
          "Sec-Fetch-Site": "same-origin",
          ...(init.headers ?? {}),
        },
      });
      const text = await res.text();
      return { status: res.status, json: text ? JSON.parse(text) : null };
    }

    // POST -> GET -> PATCH -> DELETE
    const createRes = await api("/api/memory/aliases", {
      method: "POST",
      body: JSON.stringify({
        novelId,
        entityType: "character",
        entityId: "char_shen",
        aliasText: "沈大人",
        isGeneric: true,
        requireCooccurrence: true,
      }),
    });
    assert.equal(createRes.status, 201, `POST /api/memory/aliases failed: ${JSON.stringify(createRes)}`);
    const aliasId = createRes.json.alias.id;

    const listRes = await api(`/api/memory/aliases?novelId=${novelId}&entityId=char_shen`);
    assert.equal(listRes.status, 200);
    assert.ok(listRes.json.aliases.some((a) => a.id === aliasId && a.aliasText === "沈大人"));

    const patchRes = await api("/api/memory/aliases", {
      method: "PATCH",
      body: JSON.stringify({ novelId, id: aliasId, isStopword: true }),
    });
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.json.alias.isStopword, true);

    const delRes = await api(`/api/memory/aliases?novelId=${novelId}&id=${aliasId}`, { method: "DELETE" });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.json.deleted, true);

    // Verify ledger/aliases.json reflects deletion
    const afterDelDisk = JSON.parse(await readFile(path.join(dir, "books", novelId, "ledger", "aliases.json"), "utf8"));
    assert.equal(afterDelDisk.some((a) => a.id === aliasId), false);
  } finally {
    if (proc.exitCode === null) {
      proc.kill();
      await new Promise((r) => {
        const t = setTimeout(r, 3000);
        proc.once("exit", () => {
          clearTimeout(t);
          r();
        });
      });
    }
  }
  console.log("[memory-p4-1] Group 6 passed (standalone 401 auth + /api/memory/aliases CRUD & disk flush)");
  console.log("[memory-p4-1] ALL 6 GROUPS PASSED");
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
