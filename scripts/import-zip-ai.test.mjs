/**
 * I-1 专项自动化验收测试（全程 100% 离线，零外网）：
 * - Group 1: 完整 5 类工程包分拣 + 多人物合集自动拆分 + Markdown 转富文本清洗
 * - Group 2: Mock AI 纠正模糊文件名（笔记A.md / 草稿2.txt）+ 非法 JSON 自动降级阶段 1
 * - Group 3: overrides 覆写分类 + 单事务原子填入 + Per-Book memory.db (entities/entity_aliases/ledger/*.json) 双轨同步
 * - Group 4: GBK 非 UTF-8 标志位中文文件名与正文编码自愈
 * - Group 5: Zip-Slip (../../evil.txt) 与 Zip-Bomb (>5MB / >100x) 400 拒绝
 * - Group 6: Standalone 独立版 401 鉴权 + 完整 HTTP multipart analyze -> apply 端到端闭环
 * - Group 7: rule_only 模式 0 外部 AI 请求验证
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";
import { DatabaseSync } from "node:sqlite";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-i1-zip-"));
const dbPath = path.join(tmpDir, "yanfield.db");

// Helper: build a standards-compliant ZIP buffer in pure Node (supports custom raw filename bytes & UTF-8 flag)
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildCustomZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.isBuffer(entry.nameBytes)
      ? entry.nameBytes
      : Buffer.from(entry.name, "utf8");
    const rawData = Buffer.isBuffer(entry.data)
      ? entry.data
      : Buffer.from(entry.data, "utf8");
    const useDeflate = entry.deflate !== false;
    const compData = useDeflate ? deflateRawSync(rawData) : rawData;
    const method = useDeflate ? 8 : 0;
    const flags = entry.utf8Flag === false ? 0x0000 : 0x0800;
    const crc = crc32(rawData);

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compData.length, 18);
    local.writeUInt32LE(rawData.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compData.length, 20);
    central.writeUInt32LE(rawData.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);

    localParts.push(local, compData);
    centralParts.push(central);
    offset += local.length + compData.length;
  }

  const cdBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

// Local 127.0.0.1 Mock AI server for Group 2 & Group 7
let mockAiMode = "valid";
let mockAiCalls = 0;
const mockAiServer = http.createServer((req, res) => {
  let body = "";
  req.on("data", (d) => { body += String(d); });
  req.on("end", () => {
    mockAiCalls += 1;
    if (mockAiMode === "invalid") {
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("NOT VALID JSON AT ALL {{{");
      return;
    }
    const parsed = JSON.parse(body || "{}");
    const prompt = String(parsed.userPrompt || "");
    const m = prompt.match(/\[[\s\S]*\]/);
    const reqItems = m ? JSON.parse(m[0]) : [];
    const outItems = reqItems.map((it) => {
      if (it.sourcePath.includes("笔记A")) {
        return {
          itemId: it.itemId,
          category: "dossier",
          confidence: 0.94,
          title: "陈默",
          reason: "AI 语义识别为人物档案",
          fields: {
            entityType: "character",
            aliases: ["陈管事", "老陈"],
            role: "supporting",
            traits: "沉稳精明",
            bio: "漕运码头总管事，暗中掌握暗账。",
          },
        };
      }
      if (it.sourcePath.includes("草稿2")) {
        return {
          itemId: it.itemId,
          category: "setting",
          confidence: 0.91,
          title: "江南盐引制度",
          reason: "AI 语义识别为世界观制度设定",
          fields: { settingCategory: "faction", tags: ["盐政", "制度"] },
        };
      }
      return {
        itemId: it.itemId,
        category: it.ruleCategory,
        confidence: 0.9,
      };
    });
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ suggestedBookTitle: "AI识别测试书", items: outItems }));
  });
});

await new Promise((r) => mockAiServer.listen(0, "127.0.0.1", r));
const mockAiUrl = `http://127.0.0.1:${mockAiServer.address().port}/mock-ai`;

// Start real standalone server
const serverProc = spawn(process.execPath, [path.join(root, "dist/standalone/server.mjs")], {
  env: {
    ...process.env,
    YANFIELD_DB_PATH: dbPath,
    YANFIELD_PORT: "0",
    DEEPSEEK_API_KEY: "",
    YANFIELD_ZIP_AI_MOCK_URL: mockAiUrl,
  },
  stdio: ["ignore", "pipe", "pipe"],
});

let sOut = "";
let sErr = "";
serverProc.stdout.on("data", (d) => { sOut += String(d); });
serverProc.stderr.on("data", (d) => { sErr += String(d); });

async function stopServer() {
  if (serverProc.exitCode !== null) return;
  serverProc.kill();
  await new Promise((r) => {
    const t = setTimeout(r, 3000);
    serverProc.once("exit", () => { clearTimeout(t); r(); });
  });
}

let failed = true;
try {
  const ready = await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`standalone timeout\n${sOut}\n${sErr}`)), 30000);
    const check = () => {
      for (const line of sOut.split(/\r?\n/)) {
        try {
          const p = JSON.parse(line);
          if (p.event === "yanfield-standalone-ready") { clearTimeout(t); resolve(p); return; }
        } catch {}
      }
    };
    serverProc.stdout.on("data", check);
    check();
  });

  const baseUrl = `${ready.url}/yanfield`;
  const token = ready.token;

  async function uploadZip(zipBuf, fileName, mode = "rule_only", withAuth = true) {
    const form = new FormData();
    form.append("file", new Blob([zipBuf], { type: "application/zip" }), fileName);
    form.append("mode", mode);
    const headers = withAuth ? { "x-yanfield-token": token } : {};
    const res = await fetch(`${baseUrl}/api/import/zip/analyze`, { method: "POST", headers, body: form });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { status: res.status, json, rawText: text };
  }

  async function applyZip(body, withAuth = true) {
    const headers = { "Content-Type": "application/json", ...(withAuth ? { "x-yanfield-token": token } : {}) };
    const res = await fetch(`${baseUrl}/api/import/zip/apply`, { method: "POST", headers, body: JSON.stringify(body) });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { status: res.status, json, rawText: text };
  }

  // ---------------------------------------------------------------------------
  // Group 6a: Standalone 401 Auth Guard
  // ---------------------------------------------------------------------------
  const tinyZip = buildCustomZip([{ name: "01_正文/第一章.md", data: "夜雨微凉。" }]);
  const unauthAnalyze = await uploadZip(tinyZip, "test.zip", "rule_only", false);
  assert.equal(unauthAnalyze.status, 401, "Unauthenticated /api/import/zip/analyze must return 401");
  const unauthApply = await applyZip({ analysisId: "fake", targetMode: "new_book" }, false);
  assert.equal(unauthApply.status, 401, "Unauthenticated /api/import/zip/apply must return 401");

  // ---------------------------------------------------------------------------
  // Group 1 & Group 7: Full 5-category engineering package (rule_only -> 0 AI calls)
  // ---------------------------------------------------------------------------
  mockAiCalls = 0;
  const fullZip = buildCustomZip([
    {
      name: "01_正文/第一卷/第一章_初入青城.md",
      data: "### 夜色渡口\n\n沈砚立在石阶上，袖中藏着**青铜令符**。\n\n> 账本比潮水来得更急。\n\n---\n\n远处传来更鼓声。",
    },
    {
      name: "02_大纲/总纲与分章纲.md",
      data: "# 总纲\n\n全书围绕江南漕运暗账展开三卷布局。\n\n## 第一卷\n初探青城渡口，查明盐引亏空。",
    },
    {
      name: "03_世界观/漕运制度.txt",
      data: "大燕朝漕运分南北两司，凡过闸商船皆须持官府火漆文牒方得放行。",
    },
    {
      name: "04_人物档案/核心幕僚合集.md",
      data: [
        "# 核心幕僚合集",
        "",
        "### 1. 徐温（新晋核心幕僚）",
        "- 性别：男",
        "- 身份：刑部主事",
        "- 别名：徐大人、温卿",
        "- 性格：心思缜密，外圆内方",
        "- 核心作用：辅佐主角查核漕运旧账",
        "- 秘密：早年曾暗中替林府销过一笔税单",
        "",
        "### 2. 沈砚（巡察使）",
        "- 性别：男",
        "- 身份：钦差巡察使",
        "- 别名：沈大人",
        "- 性格：冷峻果决",
        "- 核心作用：主角，主线调查推动者",
        "",
        "### 3. 柳青（账房先生）",
        "- 性别：女",
        "- 身份：渡口老账房",
        "- 别名：青姨",
        "- 性格：口硬心软",
        "- 核心作用：提供关键暗账线索",
      ].join("\n"),
    },
    {
      name: "05_叙事/文风与伏笔规矩.md",
      data: "# 叙事与伏笔\n\n文风克制冷峻，少用现代网络词。\n\n- 伏笔：青铜令符背面的缺口对应三年前沉船案\n- 伏笔：账本缺页藏在城隍庙香炉下",
    },
    {
      name: "__MACOSX/._hidden.md",
      data: "ignored",
    },
  ]);

  const g1 = await uploadZip(fullZip, "青城暗账工程包.zip", "rule_only");
  assert.equal(g1.status, 200, `Group 1 analyze failed: ${g1.rawText}`);
  assert.equal(mockAiCalls, 0, "rule_only mode must make 0 external AI requests (Group 7)");
  assert.equal(g1.json.summary.counts.chapters, 1);
  assert.equal(g1.json.summary.counts.outlines, 1);
  assert.equal(g1.json.summary.counts.settings, 1);
  assert.equal(g1.json.summary.counts.dossiers, 3, "Multi-character collection must split into 3 dossiers");
  assert.equal(g1.json.summary.counts.narrative, 1);
  const dossierNames = g1.json.items.filter((i) => i.category === "dossier").map((i) => i.title);
  assert.deepEqual(dossierNames, ["徐温", "沈砚", "柳青"]);
  console.log("[import-zip-ai] Group 1 & 7 passed (5-category sort + 3-character split + rule_only 0 AI calls)");

  // ---------------------------------------------------------------------------
  // Group 3: User overrides + atomic apply + memory.db dual-track sync + clean HTML
  // ---------------------------------------------------------------------------
  const outlineItem = g1.json.items.find((i) => i.category === "outline");
  const applied = await applyZip({
    analysisId: g1.json.analysisId,
    targetMode: "new_book",
    bookTitle: "青城暗账（测试落盘）",
    overrides: [
      { itemId: outlineItem.itemId, title: "总纲与三卷脉络（已微调）" },
    ],
  });
  assert.equal(applied.status, 201, `Group 3 apply failed: ${applied.rawText}`);
  const bookId = applied.json.bookId;
  assert.equal(applied.json.counts.chapters, 1);
  assert.equal(applied.json.counts.dossiers, 3);
  assert.equal(applied.json.counts.settings, 1);
  assert.equal(applied.json.counts.outlines, 1);
  assert.equal(applied.json.counts.narrative, 1);
  assert.ok(applied.json.counts.memoryEntities >= 4);

  // Verify chapter HTML has NO raw ### or ** markers
  const chListRes = await fetch(`${baseUrl}/api/chapters?novelId=${encodeURIComponent(bookId)}`, {
    headers: { "x-yanfield-token": token },
  });
  const chList = await chListRes.json();
  assert.equal(chList.items.length, 1);
  const chHtml = chList.items[0].content;
  assert.ok(chHtml.includes("<h3>夜色渡口</h3>"), `Expected <h3> in chapter HTML, got: ${chHtml}`);
  assert.ok(chHtml.includes("<strong>青铜令符</strong>"), `Expected <strong> in chapter HTML, got: ${chHtml}`);
  assert.equal(chHtml.includes("###"), false, "Chapter HTML must NOT contain raw ### markdown");
  assert.equal(chHtml.includes("**"), false, "Chapter HTML must NOT contain raw ** markdown");

  // Verify Per-Book memory.db (entities, entity_aliases, hooks, static_zone_version) + ledger/*.json
  const bookMemDir = path.join(tmpDir, "books", bookId);
  const memDbPath = path.join(bookMemDir, "memory.db");
  assert.ok(fs.existsSync(memDbPath), "Per-Book memory.db must exist after ZIP apply");
  assert.ok(fs.existsSync(path.join(bookMemDir, "ledger", "entities.json")), "ledger/entities.json must be flushed");
  assert.ok(fs.existsSync(path.join(bookMemDir, "ledger", "aliases.json")), "ledger/aliases.json must be flushed");

  const memDb = new DatabaseSync(memDbPath, { readOnly: true });
  try {
    const entCount = memDb.prepare("SELECT COUNT(*) AS c FROM entities").get().c;
    const aliasCount = memDb.prepare("SELECT COUNT(*) AS c FROM entity_aliases").get().c;
    const hookCount = memDb.prepare("SELECT COUNT(*) AS c FROM hooks").get().c;
    const ver = Number(memDb.prepare("SELECT value FROM schema_meta WHERE key = 'static_zone_version'").get().value);
    assert.ok(entCount >= 4, `Expected >=4 memory entities, got ${entCount}`);
    assert.ok(aliasCount >= 3, `Expected >=3 entity aliases synced, got ${aliasCount}`);
    assert.ok(hookCount >= 2, `Expected >=2 initial foreshadow hooks, got ${hookCount}`);
    assert.ok(ver >= 2, `Expected static_zone_version >= 2, got ${ver}`);
  } finally {
    memDb.close();
  }
  console.log("[import-zip-ai] Group 3 & 6 passed (401 auth + overrides + clean HTML + memory.db & ledger/*.json sync)");

  // ---------------------------------------------------------------------------
  // Group 2: Mock AI corrects ambiguous filenames + graceful fallback on invalid JSON
  // ---------------------------------------------------------------------------
  const ambigZip = buildCustomZip([
    { name: "笔记A.md", data: "陈默常年守在漕运码头，外号陈管事，手握半本暗账。" },
    { name: "草稿2.txt", data: "江南盐引每年春冬两季核发，盐商须先纳银两再领引票。" },
  ]);

  mockAiMode = "valid";
  mockAiCalls = 0;
  const g2Valid = await uploadZip(ambigZip, "模糊命名包.zip", "ai");
  assert.equal(g2Valid.status, 200);
  assert.equal(g2Valid.json.summary.usedAi, true);
  assert.ok(mockAiCalls >= 1);
  const noteA = g2Valid.json.items.find((i) => i.sourcePath === "笔记A.md");
  const draft2 = g2Valid.json.items.find((i) => i.sourcePath === "草稿2.txt");
  assert.equal(noteA?.category, "dossier", "Mock AI must reclassify 笔记A.md as dossier");
  assert.equal(draft2?.category, "setting", "Mock AI must reclassify 草稿2.txt as setting");

  // Now return invalid JSON from Mock AI -> must retry once and gracefully fall back to Stage 1 rules
  mockAiMode = "invalid";
  mockAiCalls = 0;
  const g2Fallback = await uploadZip(ambigZip, "降级测试包.zip", "ai");
  assert.equal(g2Fallback.status, 200, "Invalid AI JSON must gracefully fall back to Stage 1 without crashing");
  assert.equal(g2Fallback.json.summary.usedAi, false);
  assert.equal(mockAiCalls, 2, "Must perform 1 initial call + 1 repair retry before falling back");
  assert.ok(g2Fallback.json.summary.aiFallbackReason);
  console.log("[import-zip-ai] Group 2 passed (Mock AI reclassification + invalid JSON retry & Stage-1 fallback)");

  // ---------------------------------------------------------------------------
  // Group 4: GBK Chinese filename & content self-healing (utf8Flag=false)
  // ---------------------------------------------------------------------------
  // GBK bytes for "01_正文/第一章.txt":
  // 正=D5 FD, 文=CE C4, 第=B5 DA, 一=D2 BB, 章=D5 C2
  const gbkNameBytes = Buffer.from([
    0x30, 0x31, 0x5f, 0xd5, 0xfd, 0xce, 0xc4, 0x2f,
    0xb5, 0xda, 0xd2, 0xbb, 0xd5, 0xc2, 0x2e, 0x74, 0x78, 0x74,
  ]);
  // GBK bytes for "江南夜雨微凉": 江=BD AD, 南=C4 CF, 夜=D2 B9, 雨=D3 EA, 微=CE A2, 凉=C1 B9
  const gbkBodyBytes = Buffer.from([
    0xbd, 0xad, 0xc4, 0xcf, 0xd2, 0xb9, 0xd3, 0xea, 0xce, 0xa2, 0xc1, 0xb9,
  ]);
  const gbkZip = buildCustomZip([
    { nameBytes: gbkNameBytes, data: gbkBodyBytes, utf8Flag: false },
  ]);
  const g4 = await uploadZip(gbkZip, "gbk-archive.zip", "rule_only");
  assert.equal(g4.status, 200, `GBK ZIP failed: ${g4.rawText}`);
  assert.equal(g4.json.items[0].sourcePath, "01_正文/第一章.txt");
  assert.equal(g4.json.items[0].category, "chapter");
  assert.ok(g4.json.items[0].previewText.includes("江南夜雨微凉"));
  assert.equal(g4.json.items[0].previewText.includes("\uFFFD"), false, "GBK decode must not produce replacement chars");
  console.log("[import-zip-ai] Group 4 passed (GBK Chinese filename & content self-healing)");

  // ---------------------------------------------------------------------------
  // Group 5: Zip-Slip & Zip-Bomb security guards (HTTP 400 rejection)
  // ---------------------------------------------------------------------------
  const slipZip = buildCustomZip([
    { name: "../../evil.txt", data: "malicious payload" },
  ]);
  const g5Slip = await uploadZip(slipZip, "slip.zip", "rule_only");
  assert.equal(g5Slip.status, 400, "Zip-Slip must be rejected with 400");
  assert.equal(g5Slip.json?.error?.code, "ZIP_SLIP_REJECTED");

  // Zip-Bomb: 6MB of repeated 'A' compresses to ~6KB (>100x ratio and >5MB single file cap)
  const bombZip = buildCustomZip([
    { name: "01_正文/bomb.txt", data: Buffer.alloc(6 * 1024 * 1024, 0x41), deflate: true },
  ]);
  const g5Bomb = await uploadZip(bombZip, "bomb.zip", "rule_only");
  assert.equal(g5Bomb.status, 400, "Zip-Bomb (>5MB / >100x) must be rejected with 400");
  assert.equal(g5Bomb.json?.error?.code, "ZIP_BOMB_REJECTED");
  console.log("[import-zip-ai] Group 5 passed (Zip-Slip & Zip-Bomb rejected with 400)");

  // Verify yanfield.db SCHEMA_VERSION remains 19（梗库 v19 之后；本脚本直读独立进程库，无 bundle 常量可比）
  const mainDb = new DatabaseSync(dbPath, { readOnly: true });
  try {
    assert.equal(Number(mainDb.prepare("PRAGMA user_version").get().user_version), 19);
  } finally {
    mainDb.close();
  }

  console.log("[import-zip-ai] ALL 7 GROUPS PASSED");
  failed = false;
} catch (err) {
  console.error(err instanceof Error ? (err.stack || err.message) : String(err));
} finally {
  await stopServer();
  await new Promise((r) => mockAiServer.close(r));
  try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch {}
  if (failed) process.exit(1);
}
