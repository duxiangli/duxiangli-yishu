/**
 * Card P3-1 End-to-End Arc Compaction Suite (against dist/standalone/server.mjs):
 * 1. Standalone auth protection (401 without token) + non-10-aligned range (422 INVALID_ARC_RANGE)
 *    + incomplete unit (<10 verified chapters -> 409 ARC_UNIT_INCOMPLETE with blockingChapters)
 * 2. Propose & Confirm flow:
 *    - propose returns sourceFingerprint + structured proposal (including 1 Zod repair retry)
 *      with ZERO silent writes to memory.db summaries or ledger/summaries.json
 *    - author edits proposal & confirms -> commits level='arc' (status='verified') + flushes ledger/summaries.json
 * 3. Stale source guard:
 *    - edit & re-verify chapter 5 after propose -> confirm with old fingerprint returns 409 STALE_ARC_SOURCE
 *      and preserves existing verified arc summary content
 * 4. Edit-chapter auto-stale & context-builder.ts closed loop:
 *    - edit chapter 3 -> 1-10 arc flips to stale (content preserved) -> chapter 15 /api/ai/context lists 1..10 in staleArcRanges
 *    - re-verify chapter 3 + re-propose (receives existingSummary) + confirm -> 1-10 returns to verified
 *    - chapter 15 /api/ai/context now injects l3:arcs with staleArcRanges: []
 * 5. Cold delete memory.db/-wal/-shm + POST /api/memory/rebuild & .yanfield export/copy-import roundtrip:
 *    - level='arc' summary & verified/stale status survive 100% losslessly
 * 6. Cross-boundary chapter reorder (move chapter 12 into position 5):
 *    - zero SQLite UNIQUE(seq_order) error
 *    - both 1-10 and 11-20 arc summaries are marked stale
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

const root = process.cwd();
const dir = await mkdtemp(path.join(tmpdir(), "yanfield-memory-p31-"));
const dbPath = path.join(dir, "yanfield.db");
const serverPath = path.join(root, "dist", "standalone", "server.mjs");
assert.ok(existsSync(serverPath), "dist/standalone/server.mjs must exist (run build-standalone first)");

// -----------------------------------------------------------------------------
// Mock OpenAI-compatible SSE server (programmable response queue)
// -----------------------------------------------------------------------------
const mockQueue = [];

function sendSseCompletion(res, text) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });
  const chunk1 = JSON.stringify({
    id: "chatcmpl-arc-mock",
    object: "chat.completion.chunk",
    choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }],
  });
  const chunk2 = JSON.stringify({
    id: "chatcmpl-arc-mock",
    object: "chat.completion.chunk",
    choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
    usage: { prompt_tokens: 180, completion_tokens: 140, total_tokens: 320 },
  });
  res.write(`data: ${chunk1}\n\n`);
  res.write(`data: ${chunk2}\n\n`);
  res.write("data: [DONE]\n\n");
  res.end();
}

const mockServer = http.createServer(async (req, res) => {
  if (req.method === "POST" && req.url?.startsWith("/v1/chat/completions")) {
    for await (const _ of req) {
      /* drain */
    }
    const next = mockQueue.shift();
    const result = typeof next === "function" ? await next() : next ?? "{}";
    sendSseCompletion(res, typeof result === "string" ? result : JSON.stringify(result));
    return;
  }
  if (req.method === "GET" && req.url?.startsWith("/v1/models")) {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ data: [{ id: "mock-arc-model" }] }));
    return;
  }
  res.writeHead(404);
  res.end();
});

await new Promise((resolve) => mockServer.listen(0, "127.0.0.1", resolve));
const mockPort = mockServer.address().port;
const mockBaseUrl = `http://127.0.0.1:${mockPort}/v1`;

// -----------------------------------------------------------------------------
// Standalone server lifecycle helper (allows clean cold restart for Group 5)
// -----------------------------------------------------------------------------
let currentServer = null;

async function startServer() {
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

  await new Promise((resolve, reject) => {
    let stdout = "";
    const timer = setTimeout(() => reject(new Error(`Standalone server startup timeout. stdout=${stdout}`)), 15000);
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
          /* keep waiting */
        }
      }
    });
    proc.stderr.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    proc.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Standalone server exited early with code ${code}: ${stdout}`));
    });
  });

  async function api(routePath, init = {}) {
    const fullPath = routePath.startsWith("/yanfield/") ? routePath : `/yanfield${routePath}`;
    const headers = {
      ...(init.body instanceof FormData ? {} : { "Content-Type": "application/json" }),
      "x-yanfield-token": token,
      Origin: baseUrl,
      "Sec-Fetch-Site": "same-origin",
      ...(init.headers ?? {}),
    };
    const res = await fetch(`${baseUrl}${fullPath}`, { ...init, headers });
    const contentType = res.headers.get("content-type") ?? "";
    if (contentType.includes("application/octet-stream")) {
      const buf = Buffer.from(await res.arrayBuffer());
      return { status: res.status, buffer: buf, headers: res.headers };
    }
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = { raw: text };
    }
    return { status: res.status, json, headers: res.headers };
  }

  async function stop() {
    if (proc.exitCode !== null) return;
    proc.kill();
    await new Promise((resolve) => {
      const t = setTimeout(resolve, 4000);
      proc.once("exit", () => {
        clearTimeout(t);
        resolve();
      });
    });
  }

  currentServer = { proc, baseUrl, token, api, stop };
  return currentServer;
}

function makeChapterHtml(seq, extra = "") {
  const base = `第${seq}章：清江浦夜雨初歇，沈砚提着灯笼穿行在官仓石阶之间，逐页核对旧账本上的朱砂批注与船运火耗记录，暗中记下每一处被刮改的字迹与印泥痕迹，决定天亮前再赴码头查证证人供词。${extra}`;
  return `<p>${base}</p>`;
}

function makeExtractionMock(seq, charId, extraNote = "") {
  return {
    time_cursor_delta: `崇祯八年二月第${seq}日`,
    touched_entity_ids: [charId],
    entity_ops: [],
    new_facts: [],
    knowledge_edges: [],
    hook_ops: [],
    proposed_summary_200: `第${seq}章摘要：沈砚在清江浦官仓继续追查底账篡改与火耗疑案，并记录关键线索。${extraNote}`,
  };
}

function makeArcProposalMock(title, summaryText) {
  const padded =
    summaryText.length >= 150
      ? summaryText
      : `${summaryText}本单元主线围绕清江浦官仓底账篡改案展开，沈砚多次夜访码头、客栈与西院书房，逐一核对火耗账册、朱砂批注、船运文书与证人口供，逐步厘清各方势力的利害关系、隐藏动机与信息不对称盲区，同时稳住关键证物与青铜印线索，为下一单元的正面对质与真相揭晓埋下扎实伏笔。`;
  return {
    arc_title: title,
    summary_text: padded,
    key_turning_points: [
      "第1章：沈砚初入清江浦官仓发现底账疑点",
      "第5章：码头证人改口并引出火耗暗账",
      "第10章：沈砚锁定幕后主使并保住关键印证",
    ],
    carry_over_hooks: ["失踪的青铜印究竟落入何人之手"],
  };
}

try {
  let srv = await startServer();

  // ===========================================================================
  // Group 1: Standalone auth (401), invalid range (422), incomplete unit (409)
  // ===========================================================================
  {
    const unauthGet = await fetch(`${srv.baseUrl}/yanfield/api/memory/arcs?novelId=nov_x`);
    assert.equal(unauthGet.status, 401, "Unauthenticated GET /api/memory/arcs must return 401");
    const unauthProp = await fetch(`${srv.baseUrl}/yanfield/api/memory/arcs/propose`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ novelId: "nov_x", startSeq: 1, endSeq: 10 }),
    });
    assert.equal(unauthProp.status, 401, "Unauthenticated POST /api/memory/arcs/propose must return 401");
    const unauthConf = await fetch(`${srv.baseUrl}/yanfield/api/memory/arcs/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ novelId: "nov_x", startSeq: 1, endSeq: 10 }),
    });
    assert.equal(unauthConf.status, 401, "Unauthenticated POST /api/memory/arcs/confirm must return 401");
  }

  // Configure mock provider & settings
  const provRes = await srv.api("/api/providers", {
    method: "POST",
    body: JSON.stringify({
      name: "Mock Arc Provider",
      kind: "deepseek",
      baseUrl: mockBaseUrl,
      apiKey: "sk-mock-arc",
      models: [{ id: "mock-arc-model", label: "Mock Arc" }],
      enabled: true,
    }),
  });
  assert.ok(provRes.status === 200 || provRes.status === 201, `Create provider failed: ${JSON.stringify(provRes)}`);
  const providerId = provRes.json.id;

  const setRes = await srv.api("/api/settings", {
    method: "PATCH",
    body: JSON.stringify({
      models: {
        chat: { providerId, model: "mock-arc-model" },
        prose: { providerId, model: "mock-arc-model" },
      },
      memoryAutoExtractOnLeave: false,
    }),
  });
  assert.equal(setRes.status, 200, `Update settings failed: ${JSON.stringify(setRes)}`);

  // Create novel + volume + character + 20 chapters
  const novRes = await srv.api("/api/novels", {
    method: "POST",
    body: JSON.stringify({ title: "清江浦暗账录", author: "测试作者", genre: "悬疑" }),
  });
  assert.ok(novRes.status === 200 || novRes.status === 201);
  const novelId = novRes.json.id;

  const volRes = await srv.api("/api/volumes", {
    method: "POST",
    body: JSON.stringify({ novelId, title: "第一卷 · 运河迷雾" }),
  });
  assert.ok(volRes.status === 200 || volRes.status === 201, `Create volume failed: ${JSON.stringify(volRes)}`);
  const volumeId = volRes.json.id;

  const charRes = await srv.api("/api/characters", {
    method: "POST",
    body: JSON.stringify({ novelId, name: "沈砚", role: "protagonist", summary: "清江浦书吏" }),
  });
  assert.ok(charRes.status === 200 || charRes.status === 201, `Create char failed: ${JSON.stringify(charRes)}`);
  const charId = charRes.json.id;

  const chapters = [];
  for (let i = 1; i <= 20; i += 1) {
    const chRes = await srv.api("/api/chapters", {
      method: "POST",
      body: JSON.stringify({
        novelId,
        volumeId,
        title: `第${i}章 · 查账夜雨`,
        content: makeChapterHtml(i),
      }),
    });
    assert.ok(chRes.status === 200 || chRes.status === 201, `Create ch${i} failed: ${JSON.stringify(chRes)}`);
    chapters.push(chRes.json);
  }

  async function extractAndVerify(ch, seq, extraNote = "") {
    mockQueue.push(makeExtractionMock(seq, charId, extraNote));
    const extRes = await srv.api("/api/memory/extract", {
      method: "POST",
      body: JSON.stringify({ novelId, chapterId: ch.id, trigger: "manual" }),
    });
    assert.equal(extRes.status, 200, `Extract ch${seq} failed: ${JSON.stringify(extRes)}`);
    assert.equal(extRes.json.skipped, false, `Expected non-skipped extraction for ch${seq}: ${JSON.stringify(extRes.json)}`);
    const proposal = extRes.json.proposal;
    const confirmRes = await srv.api(`/api/memory/diffs/${ch.id}`, {
      method: "POST",
      body: JSON.stringify({
        novelId,
        diffId: extRes.json.diffId,
        time_cursor_delta: proposal.time_cursor_delta,
        touched_entity_ids: proposal.touched_entity_ids,
        entity_ops: proposal.entity_ops,
        new_facts: proposal.new_facts,
        knowledge_edges: proposal.knowledge_edges,
        hook_ops: proposal.hook_ops,
        summary_200: proposal.proposed_summary_200,
      }),
    });
    assert.equal(confirmRes.status, 200, `Confirm diff ch${seq} failed: ${JSON.stringify(confirmRes)}`);
    return confirmRes.json;
  }

  // Verify non-10-aligned range -> 422 INVALID_ARC_RANGE
  {
    const badProp = await srv.api("/api/memory/arcs/propose", {
      method: "POST",
      body: JSON.stringify({ novelId, startSeq: 2, endSeq: 11 }),
    });
    assert.equal(badProp.status, 422, `Expected 422 INVALID_ARC_RANGE, got ${JSON.stringify(badProp)}`);
    assert.equal(badProp.json?.error?.code, "INVALID_ARC_RANGE");

    const badConf = await srv.api("/api/memory/arcs/confirm", {
      method: "POST",
      body: JSON.stringify({
        novelId,
        startSeq: 2,
        endSeq: 11,
        expectedSourceFingerprint: "a".repeat(64),
        proposal: makeArcProposalMock("非法区间", "测试"),
      }),
    });
    assert.equal(badConf.status, 422);
    assert.equal(badConf.json?.error?.code, "INVALID_ARC_RANGE");
  }

  // Extract & verify chapters 1..9 only -> propose 1..10 must return 409 ARC_UNIT_INCOMPLETE
  for (let i = 1; i <= 9; i += 1) {
    await extractAndVerify(chapters[i - 1], i);
  }
  {
    const incRes = await srv.api("/api/memory/arcs/propose", {
      method: "POST",
      body: JSON.stringify({ novelId, startSeq: 1, endSeq: 10 }),
    });
    assert.equal(incRes.status, 409, `Expected 409 ARC_UNIT_INCOMPLETE, got ${JSON.stringify(incRes)}`);
    assert.equal(incRes.json?.error?.code, "ARC_UNIT_INCOMPLETE");
    const blocking = incRes.json?.error?.details?.blockingChapters;
    assert.ok(Array.isArray(blocking) && blocking.length === 1 && blocking[0].seqOrder === 10, `Unexpected blockingChapters: ${JSON.stringify(blocking)}`);

    const listRes = await srv.api(`/api/memory/arcs?novelId=${novelId}`);
    assert.equal(listRes.status, 200);
    const unit1 = listRes.json.units.find((u) => u.startSeq === 1 && u.endSeq === 10);
    assert.ok(unit1, "Unit 1-10 must exist in GET /api/memory/arcs");
    assert.equal(unit1.status, "incomplete");
    assert.equal(unit1.verifiedChapterCount, 9);
    assert.equal(unit1.blockingChapters.length, 1);
  }
  console.log("[memory-arc-compaction] Group 1 passed (auth 401 + 422 INVALID_ARC_RANGE + 409 ARC_UNIT_INCOMPLETE)");

  // ===========================================================================
  // Group 2: Propose (with 1 repair retry & zero silent write) + Confirm + Ledger
  // ===========================================================================
  await extractAndVerify(chapters[9], 10);

  const ledgerSummariesPath = path.join(dir, "books", novelId, "ledger", "summaries.json");
  let firstProposal;
  let firstFingerprint;
  {
    const listReady = await srv.api(`/api/memory/arcs?novelId=${novelId}`);
    assert.equal(listReady.status, 200);
    const unit1 = listReady.json.units.find((u) => u.startSeq === 1 && u.endSeq === 10);
    assert.equal(unit1.status, "ready");
    assert.equal(unit1.verifiedChapterCount, 10);
    assert.equal(unit1.existingSummary, null);

    // Push 1 malformed JSON followed by 1 valid JSON to verify repair retry
    mockQueue.push("{not valid json");
    mockQueue.push(
      makeArcProposalMock(
        "第一单元 · 官仓迷雾",
        "第一至十章中，沈砚在清江浦官仓核查旧账时发现火耗记录被大面积刮改，随后走访码头证人并收集朱砂批注，最终锁定幕后主使线索，但贴身青铜印的去向仍成悬案。",
      ),
    );
    const propRes = await srv.api("/api/memory/arcs/propose", {
      method: "POST",
      body: JSON.stringify({ novelId, startSeq: 1, endSeq: 10 }),
    });
    assert.equal(propRes.status, 200, `Propose 1-10 failed: ${JSON.stringify(propRes)}`);
    assert.match(propRes.json.sourceFingerprint, /^[0-9a-f]{64}$/);
    assert.equal(propRes.json.previousSummaryContent, null);
    assert.equal(propRes.json.proposal.arc_title, "第一单元 · 官仓迷雾");
    firstProposal = propRes.json.proposal;
    firstFingerprint = propRes.json.sourceFingerprint;

    // ZERO SILENT WRITE assertion: neither memory.db nor ledger/summaries.json has level='arc' yet
    const listAfterPropose = await srv.api(`/api/memory/arcs?novelId=${novelId}`);
    const unitAfterPropose = listAfterPropose.json.units.find((u) => u.startSeq === 1 && u.endSeq === 10);
    assert.equal(unitAfterPropose.status, "ready", "Propose must NOT silently mark arc verified");
    assert.equal(unitAfterPropose.existingSummary, null, "Propose must NOT silently persist arc summary");

    const diskBeforeConfirm = JSON.parse(await readFile(ledgerSummariesPath, "utf8"));
    const arcBeforeConfirm = diskBeforeConfirm.filter((s) => s.level === "arc" && s.startSeq === 1 && s.endSeq === 10);
    assert.equal(arcBeforeConfirm.length, 0, "ledger/summaries.json must have 0 arc entries before confirm");

    // Author edits proposal and confirms
    const editedProposal = {
      ...firstProposal,
      arc_title: "第一单元 · 清江浦底账案（作者修订版）",
      summary_text: `${firstProposal.summary_text}【作者补充：陆明远此时仍被假文书蒙蔽。】`,
    };
    const confRes = await srv.api("/api/memory/arcs/confirm", {
      method: "POST",
      body: JSON.stringify({
        novelId,
        startSeq: 1,
        endSeq: 10,
        expectedSourceFingerprint: firstFingerprint,
        proposal: editedProposal,
      }),
    });
    assert.equal(confRes.status, 200, `Confirm 1-10 failed: ${JSON.stringify(confRes)}`);
    assert.equal(confRes.json.status, "verified");
    assert.equal(confRes.json.startSeq, 1);
    assert.equal(confRes.json.endSeq, 10);
    assert.ok(confRes.json.content.includes("第一单元 · 清江浦底账案（作者修订版）"));
    assert.ok(confRes.json.content.includes("陆明远此时仍被假文书蒙蔽"));

    const diskAfterConfirm = JSON.parse(await readFile(ledgerSummariesPath, "utf8"));
    const arcDisk = diskAfterConfirm.find((s) => s.level === "arc" && s.startSeq === 1 && s.endSeq === 10);
    assert.ok(arcDisk, "ledger/summaries.json must contain committed level='arc' summary");
    assert.equal(arcDisk.status, "verified");
    assert.ok(arcDisk.content.includes("作者修订版"));
  }
  console.log("[memory-arc-compaction] Group 2 passed (zero silent write + repair retry + confirm + ledger flush)");

  // ===========================================================================
  // Group 3: Stale fingerprint guard (409 STALE_ARC_SOURCE)
  // ===========================================================================
  {
    mockQueue.push(makeArcProposalMock("重算草稿", "用于触发过期指纹测试的草稿摘要。"));
    const propRes = await srv.api("/api/memory/arcs/propose", {
      method: "POST",
      body: JSON.stringify({ novelId, startSeq: 1, endSeq: 10 }),
    });
    assert.equal(propRes.status, 200);
    assert.ok(propRes.json.previousSummaryContent?.includes("作者修订版"), "Propose must include previousSummaryContent for comparison");
    const staleFp = propRes.json.sourceFingerprint;

    // Modify & re-verify Chapter 5
    const patchCh5 = await srv.api(`/api/chapters/${chapters[4].id}`, {
      method: "PATCH",
      body: JSON.stringify({ content: makeChapterHtml(5, "【补写：证人在客栈后巷临时翻供。】") }),
    });
    assert.equal(patchCh5.status, 200);
    await extractAndVerify(chapters[4], 5, "证人在客栈后巷临时翻供");

    // Attempt confirm with outdated fingerprint -> 409 STALE_ARC_SOURCE
    const staleConfirm = await srv.api("/api/memory/arcs/confirm", {
      method: "POST",
      body: JSON.stringify({
        novelId,
        startSeq: 1,
        endSeq: 10,
        expectedSourceFingerprint: staleFp,
        proposal: makeArcProposalMock("过期提案", "不应覆盖既有归档摘要"),
      }),
    });
    assert.equal(staleConfirm.status, 409, `Expected 409 STALE_ARC_SOURCE, got ${JSON.stringify(staleConfirm)}`);
    assert.equal(staleConfirm.json?.error?.code, "STALE_ARC_SOURCE");

    // Existing arc summary content must remain intact (not overwritten by stale proposal)
    const listCheck = await srv.api(`/api/memory/arcs?novelId=${novelId}`);
    const unit1 = listCheck.json.units.find((u) => u.startSeq === 1 && u.endSeq === 10);
    assert.equal(unit1.status, "stale");
    assert.ok(unit1.existingSummary?.content.includes("作者修订版"), "Existing arc content must NOT be overwritten on 409");
    assert.ok(!unit1.existingSummary?.content.includes("过期提案"));
  }
  console.log("[memory-arc-compaction] Group 3 passed (409 STALE_ARC_SOURCE + preserves existing summary)");

  // ===========================================================================
  // Group 4: Edit-chapter auto-stale & context-builder.ts (staleArcRanges / l3:arcs)
  // ===========================================================================
  {
    // First re-compact 1-10 so it is verified again
    mockQueue.push(makeArcProposalMock("第一单元 · 二次归档", "包含第五章证人翻供后的完整单元归档摘要。"));
    const p1 = await srv.api("/api/memory/arcs/propose", {
      method: "POST",
      body: JSON.stringify({ novelId, startSeq: 1, endSeq: 10 }),
    });
    assert.equal(p1.status, 200);
    const c1 = await srv.api("/api/memory/arcs/confirm", {
      method: "POST",
      body: JSON.stringify({
        novelId,
        startSeq: 1,
        endSeq: 10,
        expectedSourceFingerprint: p1.json.sourceFingerprint,
        proposal: p1.json.proposal,
      }),
    });
    assert.equal(c1.status, 200);

    // Chapter 15 context should inject l3:arcs and have NO 1-10 in staleArcRanges
    const ctxVerified = await srv.api("/api/ai/context", {
      method: "POST",
      body: JSON.stringify({ novelId, chapterId: chapters[14].id }),
    });
    assert.equal(ctxVerified.status, 200);
    const mcVerified = ctxVerified.json.memoryContext;
    assert.ok(mcVerified, "memoryContext must be present on /api/ai/context");
    assert.equal(
      mcVerified.staleArcRanges.some((r) => r.startSeq === 1 && r.endSeq === 10),
      false,
      "Verified 1-10 arc must NOT appear in staleArcRanges",
    );
    const arcTag = mcVerified.capsules.find((t) => t.id === "l3:arcs");
    assert.ok(arcTag && arcTag.included, `Expected included l3:arcs capsule, got ${JSON.stringify(mcVerified.capsules)}`);
    assert.ok(
      (mcVerified.contextBlocksMarkdown ?? "").includes("二次归档"),
      "Verified 1-10 arc summary must be injected into Ch15 contextBlocksMarkdown",
    );

    // Edit Chapter 3 -> 1-10 arc immediately flips to stale & Ch15 staleArcRanges includes 1..10
    const patchCh3 = await srv.api(`/api/chapters/${chapters[2].id}`, {
      method: "PATCH",
      body: JSON.stringify({ content: makeChapterHtml(3, "【三章改动：官仓侧门发现焦黑油布。】") }),
    });
    assert.equal(patchCh3.status, 200);

    const listAfterEdit = await srv.api(`/api/memory/arcs?novelId=${novelId}`);
    const unitAfterEdit = listAfterEdit.json.units.find((u) => u.startSeq === 1 && u.endSeq === 10);
    assert.equal(unitAfterEdit.status, "stale");
    assert.ok(unitAfterEdit.blockingChapters.length >= 1, "Unit with dirty ch3 must report blockingChapters until ch3 is re-verified");
    assert.ok(unitAfterEdit.existingSummary?.content.includes("二次归档"), "Stale arc must preserve previous summary text");

    const ctxStale = await srv.api("/api/ai/context", {
      method: "POST",
      body: JSON.stringify({ novelId, chapterId: chapters[14].id }),
    });
    assert.equal(ctxStale.status, 200);
    assert.ok(
      ctxStale.json.memoryContext.staleArcRanges.some((r) => r.startSeq === 1 && r.endSeq === 10),
      `Ch15 staleArcRanges must include 1..10 after Ch3 edit: ${JSON.stringify(ctxStale.json.memoryContext.staleArcRanges)}`,
    );

    // Re-verify Chapter 3, re-propose, and confirm -> returns to verified & l3:arcs restored
    await extractAndVerify(chapters[2], 3, "官仓侧门发现焦黑油布");
    mockQueue.push(makeArcProposalMock("第一单元 · 三次归档", "合并第三章焦黑油布与第五章翻供后的终版归档摘要。"));
    const p2 = await srv.api("/api/memory/arcs/propose", {
      method: "POST",
      body: JSON.stringify({ novelId, startSeq: 1, endSeq: 10 }),
    });
    assert.equal(p2.status, 200);
    assert.ok(p2.json.previousSummaryContent?.includes("二次归档"));

    const c2 = await srv.api("/api/memory/arcs/confirm", {
      method: "POST",
      body: JSON.stringify({
        novelId,
        startSeq: 1,
        endSeq: 10,
        expectedSourceFingerprint: p2.json.sourceFingerprint,
        proposal: p2.json.proposal,
      }),
    });
    assert.equal(c2.status, 200);
    assert.equal(c2.json.status, "verified");

    const ctxRestored = await srv.api("/api/ai/context", {
      method: "POST",
      body: JSON.stringify({ novelId, chapterId: chapters[14].id }),
    });
    assert.equal(ctxRestored.status, 200);
    assert.equal(ctxRestored.json.memoryContext.staleArcRanges.length, 0);
    const restoredTag = ctxRestored.json.memoryContext.capsules.find((t) => t.id === "l3:arcs");
    assert.ok(restoredTag && restoredTag.included, `Expected restored included l3:arcs capsule, got ${JSON.stringify(ctxRestored.json.memoryContext.capsules)}`);
    assert.ok(
      (ctxRestored.json.memoryContext.contextBlocksMarkdown ?? "").includes("三次归档"),
      "Updated 1-10 arc summary must be injected into Ch15 contextBlocksMarkdown",
    );

    // Assert zero duplicate level='arc' rows for 1..10 in ledger/summaries.json after multiple re-compactions
    const diskAfterRecompactions = JSON.parse(await readFile(ledgerSummariesPath, "utf8"));
    const arc110Entries = diskAfterRecompactions.filter((s) => s.level === "arc" && s.startSeq === 1 && s.endSeq === 10);
    assert.equal(arc110Entries.length, 1, `Expected strictly 1 arc summary for 1..10, got ${arc110Entries.length}`);
    assert.equal(arc110Entries[0].status, "verified");
    assert.ok(arc110Entries[0].content.includes("三次归档"));
  }
  console.log("[memory-arc-compaction] Group 4 passed (edit-chapter auto-stale + context-builder l3:arcs loop)");

  // ===========================================================================
  // Group 5: Cold delete memory.db* + rebuild & .yanfield export/copy-import
  // ===========================================================================
  // Also extract & verify chapters 11..20 and compact 11..20 so both units exist for Group 5 & 6
  for (let i = 11; i <= 20; i += 1) {
    await extractAndVerify(chapters[i - 1], i);
  }
  {
    mockQueue.push(makeArcProposalMock("第二单元 · 码头对质", "第十一至二十章中，沈砚在码头当众拆穿假火险文书并逼出幕后账房。"));
    const p11 = await srv.api("/api/memory/arcs/propose", {
      method: "POST",
      body: JSON.stringify({ novelId, startSeq: 11, endSeq: 20 }),
    });
    assert.equal(p11.status, 200);
    const c11 = await srv.api("/api/memory/arcs/confirm", {
      method: "POST",
      body: JSON.stringify({
        novelId,
        startSeq: 11,
        endSeq: 20,
        expectedSourceFingerprint: p11.json.sourceFingerprint,
        proposal: p11.json.proposal,
      }),
    });
    assert.equal(c11.status, 200);
  }

  // Export .yanfield backup BEFORE cold rebuild test
  let backupBuffer;
  {
    const expRes = await srv.api("/api/backup/export", {
      method: "POST",
      body: JSON.stringify({ scope: "books", novelIds: [novelId] }),
    });
    assert.equal(expRes.status, 200, "Backup export failed");
    assert.ok(expRes.buffer && expRes.buffer.length > 0);
    backupBuffer = expRes.buffer;
  }

  // Stop server, delete memory.db / -wal / -shm on disk, restart server, rebuild
  await srv.stop();
  const bookDir = path.join(dir, "books", novelId);
  for (const suffix of ["memory.db", "memory.db-wal", "memory.db-shm"]) {
    await rm(path.join(bookDir, suffix), { force: true });
  }
  assert.equal(existsSync(path.join(bookDir, "memory.db")), false, "memory.db must be deleted before rebuild");

  srv = await startServer();
  {
    const rebRes = await srv.api("/api/memory/rebuild", {
      method: "POST",
      body: JSON.stringify({ novelId }),
    });
    assert.equal(rebRes.status, 200, `Rebuild failed: ${JSON.stringify(rebRes)}`);

    const listAfterRebuild = await srv.api(`/api/memory/arcs?novelId=${novelId}`);
    assert.equal(listAfterRebuild.status, 200);
    const u1 = listAfterRebuild.json.units.find((u) => u.startSeq === 1 && u.endSeq === 10);
    const u2 = listAfterRebuild.json.units.find((u) => u.startSeq === 11 && u.endSeq === 20);
    assert.equal(u1?.status, "verified");
    assert.ok(u1?.existingSummary?.content.includes("三次归档"), "1-10 arc summary must survive cold rebuild losslessly");
    assert.equal(u2?.status, "verified");
    assert.ok(u2?.existingSummary?.content.includes("码头对质"), "11-20 arc summary must survive cold rebuild losslessly");

    // Copy-import .yanfield backup as a brand new novel and verify both arcs survive
    const fingerprint = createHash("sha256").update(backupBuffer).digest("hex");
    const form = new FormData();
    form.set("file", new Blob([backupBuffer], { type: "application/octet-stream" }), "arc-test.yanfield");
    form.set("mode", "copy");
    form.set("fingerprint", fingerprint);
    form.set("novelId", novelId);

    const impRes = await srv.api("/api/backup/import", {
      method: "POST",
      headers: { "x-yanfield-backup": "1" },
      body: form,
    });
    assert.equal(impRes.status, 200, `Backup copy-import failed: ${JSON.stringify(impRes)}`);
    assert.equal(impRes.json?.rebuiltMemoryBooks, 1, `Expected rebuiltMemoryBooks === 1, got ${JSON.stringify(impRes.json)}`);
    const novelsAfterImport = await srv.api("/api/novels");
    assert.equal(novelsAfterImport.status, 200);
    const novelList = Array.isArray(novelsAfterImport.json)
      ? novelsAfterImport.json
      : novelsAfterImport.json?.items ?? novelsAfterImport.json?.novels ?? [];
    const importedNovel = novelList.find((n) => n.id !== novelId);
    assert.ok(importedNovel?.id, `Expected newly copied novel in /api/novels, got ${JSON.stringify(novelList)}`);
    const importedNovelId = importedNovel.id;

    const listImported = await srv.api(`/api/memory/arcs?novelId=${importedNovelId}`);
    assert.equal(listImported.status, 200);
    const iu1 = listImported.json.units.find((u) => u.startSeq === 1 && u.endSeq === 10);
    const iu2 = listImported.json.units.find((u) => u.startSeq === 11 && u.endSeq === 20);
    assert.equal(iu1?.status, "verified");
    assert.ok(iu1?.existingSummary?.content.includes("三次归档"), "Imported copy must preserve 1-10 arc summary");
    assert.equal(iu2?.status, "verified");
    assert.ok(iu2?.existingSummary?.content.includes("码头对质"), "Imported copy must preserve 11-20 arc summary");
  }
  console.log("[memory-arc-compaction] Group 5 passed (cold delete memory.db* rebuild + .yanfield copy-import roundtrip)");

  // ===========================================================================
  // Group 6: Cross-boundary chapter reorder (move Ch12 -> Ch5 position)
  // ===========================================================================
  {
    const moveRes = await srv.api(`/api/chapters/${chapters[11].id}/move`, {
      method: "POST",
      body: JSON.stringify({ volumeId, orderIndex: 4 }),
    });
    assert.equal(moveRes.status, 200, `Cross-boundary chapter move failed: ${JSON.stringify(moveRes)}`);

    const listAfterMove = await srv.api(`/api/memory/arcs?novelId=${novelId}`);
    assert.equal(listAfterMove.status, 200);
    const u1 = listAfterMove.json.units.find((u) => u.startSeq === 1 && u.endSeq === 10);
    const u2 = listAfterMove.json.units.find((u) => u.startSeq === 11 && u.endSeq === 20);
    assert.equal(u1?.status, "stale", "1-10 arc must become stale after moving Ch12 into position 5");
    assert.equal(u2?.status, "stale", "11-20 arc must become stale after moving Ch12 out of 11-20");
  }
  console.log("[memory-arc-compaction] Group 6 passed (cross-boundary chapter reorder marks 1-10 & 11-20 stale without UNIQUE error)");

  console.log("[memory-arc-compaction] ALL 6 GROUPS PASSED");
} finally {
  if (currentServer) {
    await currentServer.stop();
  }
  await new Promise((resolve) => mockServer.close(resolve));
  await rm(dir, { recursive: true, force: true }).catch(() => {});
}
