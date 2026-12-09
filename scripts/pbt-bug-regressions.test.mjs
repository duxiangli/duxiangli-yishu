/**
 * Property-Based Testing (PBT) suite converting historical bug fixes into universal properties.
 * Deterministic PRNG (Mulberry32) with fixed seed for 100% reproducible CI runs.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, "..");

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const stats = { properties: 0, trials: 0 };

function runProperty(name, trials, seed, fn) {
  stats.properties += 1;
  stats.trials += trials;
  const rng = mulberry32(seed);
  for (let i = 0; i < trials; i++) {
    try {
      fn(rng, i);
    } catch (err) {
      throw new Error(`[PBT FAIL] ${name} at trial ${i} (seed=${seed}): ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  console.log(`  PASS ${name} (${trials} randomized trials, seed=${seed})`);
}

function pick(rng, arr) {
  return arr[Math.floor(rng() * arr.length)];
}

function randInt(rng, min, max) {
  return min + Math.floor(rng() * (max - min + 1));
}

function randStr(rng, alphabet, minLen, maxLen) {
  const len = randInt(rng, minLen, maxLen);
  let s = "";
  for (let i = 0; i < len; i++) s += alphabet[Math.floor(rng() * alphabet.length)];
  return s;
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yf-pbt-"));
const bundlePath = path.join(tmpDir, "pbt-bundle.mjs");
const sanitizeStub = path.join(tmpDir, "sanitize-stub.mjs");
fs.writeFileSync(sanitizeStub, "export default function sanitizeHtml(s) { return s; }\n", "utf8");

await esbuild.build({
  stdin: {
    contents: `
      export * as diffMod from "./src/yanfield/lib/diff/blocks.ts";
      export * as loopMod from "./src/yanfield/lib/ai/agent/v2/loop.ts";
      export * as compactorMod from "./src/yanfield/lib/ai/agent/v2/context-compactor.ts";
      export * as dictMod from "./src/yanfield/lib/memes/dict-store.ts";
      export * as geng8Mod from "./src/yanfield/lib/memes/geng8.ts";
      export * as securityMod from "./src/yanfield/lib/ai/providers/security.ts";
      export * as zipMod from "./src/yanfield/lib/import/zip-ai-analyzer.ts";
      export * as memDbMod from "./src/yanfield/lib/memory/db.ts";
      export * as memCtxMod from "./src/yanfield/lib/memory/context-builder.ts";
      export * as memReplayMod from "./src/yanfield/lib/memory/replay.ts";
      export * as memAliasesMod from "./src/yanfield/lib/memory/aliases.ts";
      export * as memSmMod from "./src/yanfield/lib/memory/state-machine.ts";
    `,
    resolveDir: REPO,
    loader: "ts",
  },
  bundle: true,
  platform: "node",
  format: "esm",
  outfile: bundlePath,
  alias: { "@": path.join(REPO, "src/yanfield"), "sanitize-html": sanitizeStub },
  external: ["node:*", "better-sqlite3", "electron"],
});

const {
  diffMod,
  loopMod,
  compactorMod,
  dictMod,
  geng8Mod,
  securityMod,
  zipMod,
  memDbMod,
  memCtxMod,
  memReplayMod,
  memAliasesMod,
  memSmMod,
} = await import(`file:///${bundlePath.replace(/\\/g, "/")}`);

const CJK_ALPHA = "大明漕运船队陈渡夜风河水灯笼规矩破防内卷躺平社死抽象绝绝子摆烂，。！？ ";
const ASCII_ALPHA = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 _-<>\"'&";

console.log("[PBT] Running property-based regression suite...");

// ---------------------------------------------------------------------------
// Property Group 1: fix(diff) 64fc3aa — block diff, Myers optimality, HTML/whitespace preservation
// ---------------------------------------------------------------------------
function makeRandomBlock(rng) {
  const tag = pick(rng, ["p", "h2", "blockquote"]);
  const text = randStr(rng, CJK_ALPHA, 2, 24).trim() || "正文";
  const lead = pick(rng, ["", "\n", "\n  "]);
  const inline = rng() < 0.25 ? `<em>${text}</em>` : text;
  return `${lead}<${tag}>${inline}</${tag}>`;
}

function naiveLcsLength(a, b) {
  const n = a.length;
  const m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  return dp[0][0];
}

runProperty("P1a: diffBlocks + applyBlockDiff([]) preserves every untouched block HTML verbatim", 200, 1001, (rng) => {
  const n = randInt(rng, 1, 25);
  const beforeBlocks = Array.from({ length: n }, () => makeRandomBlock(rng));
  const afterBlocks = [...beforeBlocks];
  const ops = randInt(rng, 0, 5);
  for (let k = 0; k < ops; k++) {
    const mode = randInt(rng, 0, 2);
    if (mode === 0 && afterBlocks.length > 0) afterBlocks[randInt(rng, 0, afterBlocks.length - 1)] = makeRandomBlock(rng);
    else if (mode === 1 && afterBlocks.length > 1) afterBlocks.splice(randInt(rng, 0, afterBlocks.length - 1), 1);
    else afterBlocks.splice(randInt(rng, 0, afterBlocks.length), 0, makeRandomBlock(rng));
  }
  const beforeHtml = beforeBlocks.join("");
  const afterHtml = afterBlocks.join("");
  const diff = diffMod.diffBlocks(beforeHtml, afterHtml);
  const rejectedAll = diffMod.applyBlockDiff(beforeHtml, diff, []);
  const origSplit = diffMod.splitBlocks(beforeHtml);
  const resSplit = diffMod.splitBlocks(rejectedAll);
  assert.deepEqual(
    resSplit.map((b) => b.html),
    origSplit.map((b) => b.html),
  );
});

runProperty("P1b: Myers diffBlocks matches naive O(N*M) LCS optimality on random block edits", 150, 1002, (rng) => {
  const vocab = Array.from({ length: 8 }, (_, idx) => `<p>段落${idx}</p>`);
  const aList = Array.from({ length: randInt(rng, 1, 30) }, () => pick(rng, vocab));
  const bList = Array.from({ length: randInt(rng, 1, 30) }, () => pick(rng, vocab));
  const aHtml = aList.join("\n");
  const bHtml = bList.join("\n");
  const diff = diffMod.diffBlocks(aHtml, bHtml);
  const aBlocks = diffMod.splitBlocks(aHtml);
  const bBlocks = diffMod.splitBlocks(bHtml);
  const expectedLcs = naiveLcsLength(aBlocks.map((x) => x.text), bBlocks.map((x) => x.text));
  // Unchanged blocks = aBlocks.length - changed - removed = bBlocks.length - changed - added
  const unchangedA = aBlocks.length - diff.changed - diff.removed;
  const unchangedB = bBlocks.length - diff.changed - diff.added;
  assert.equal(unchangedA, unchangedB);
  assert.equal(unchangedA, expectedLcs);
});

runProperty("P1c: rebuildBlockHtml preserves outer tag/whitespace and escapes HTML metacharacters", 200, 1003, (rng) => {
  const lead = pick(rng, ["", "\n", "  \n"]);
  const trail = pick(rng, ["", "\n", " "]);
  const tag = pick(rng, ["p", "h2", "blockquote"]);
  const attr = pick(rng, ["", ' class="lead"', ' data-id="x"']);
  const orig = `${lead}<${tag}${attr}>旧正文内容</${tag}>${trail}`;
  const nextText = `${lead}${randStr(rng, CJK_ALPHA + "<>&", 1, 30)}${trail}`;
  const rebuilt = diffMod.rebuildBlockHtml(orig, nextText);
  assert.ok(rebuilt.startsWith(`${lead}<${tag}${attr}>`), `lost opening tag/leading ws: ${rebuilt}`);
  assert.ok(rebuilt.endsWith(`</${tag}>${trail}`), `lost closing tag/trailing ws: ${rebuilt}`);
  const inner = rebuilt.slice(`${lead}<${tag}${attr}>`.length, rebuilt.length - `</${tag}>${trail}`.length);
  assert.ok(!inner.includes("<") && !inner.includes(">"), `unescaped angle bracket in inner: ${inner}`);
});

// ---------------------------------------------------------------------------
// Property Group 2: fix(ai) 178c2d7 / 9b91f58 — computeAgentMaxOutputTokens bounds
// ---------------------------------------------------------------------------
runProperty("P2: computeAgentMaxOutputTokens respects explicit cap, model cap, and half-context ceiling", 300, 2001, (rng) => {
  const skill = pick(rng, [
    { id: "continuity_auditor", readOnly: true },
    { id: "plot_architect", readOnly: false },
    { id: "scene_writer", readOnly: false },
    { id: "character_polish", readOnly: false },
  ]);
  const model = pick(rng, [
    "deepseek-chat",
    "deepseek-chat-v3",
    "deepseek-reasoner",
    "deepseek-v4.1-flash-1017",
    "gpt-4.1",
    "o3-mini",
    "claude-sonnet-4",
  ]);
  const maxOutputTokens = pick(rng, [0, 2048, 4096, 8192, 16384, 32768, 65536]);
  const contextWindow = pick(rng, [8192, 16384, 32768, 64000, 128000, 200000]);
  const reasoning = rng() < 0.5;
  const out = loopMod.computeAgentMaxOutputTokens(skill, {
    model,
    maxOutputTokens,
    contextWindow,
    capabilities: { reasoning },
  });
  if (out !== undefined) {
    assert.ok(Number.isInteger(out) && out > 0, `invalid token budget: ${out}`);
    if (maxOutputTokens > 0) {
      assert.ok(out <= maxOutputTokens, `exceeded explicit profile cap ${maxOutputTokens}: got ${out}`);
    }
    if (/^deepseek-chat(?:-|$)/i.test(model)) {
      assert.ok(out <= 8192, `deepseek-chat exceeded 8192: got ${out}`);
    }
    if (/^deepseek-reasoner(?:-|$)/i.test(model)) {
      assert.ok(out <= 65536, `deepseek-reasoner exceeded 65536: got ${out}`);
    }
    assert.ok(out <= Math.floor(contextWindow * 0.5), `exceeded half contextWindow ${contextWindow}: got ${out}`);
  }
});

// ---------------------------------------------------------------------------
// Property Group 3: fix(ai) 9b91f58 — context-compactor truncation & compaction bounds
// ---------------------------------------------------------------------------
runProperty("P3a: truncateToolMessageForContext unconditionally obeys out.length <= maxChars for all maxChars >= 1", 200, 3001, (rng) => {
  const maxChars = randInt(rng, 1, 4000);
  const content = randStr(rng, CJK_ALPHA + ASCII_ALPHA, 0, 6000);
  const out = compactorMod.truncateToolMessageForContext(content, maxChars);
  if (content.length <= maxChars) {
    assert.equal(out, content);
  } else {
    assert.ok(out.length <= maxChars, `truncated length ${out.length} > maxChars ${maxChars}`);
    if (maxChars >= 40) assert.ok(out.includes(String(content.length)), "missing original length marker");
  }
});

runProperty("P3b: compactSingleToolOutput always obeys maxChars bound", 200, 3002, (rng) => {
  const maxChars = randInt(rng, 120, 1000);
  const isJson = rng() < 0.5;
  const raw = isJson
    ? JSON.stringify({ summary: randStr(rng, CJK_ALPHA, 10, 800), events: new Array(randInt(rng, 0, 20)).fill(1) })
    : randStr(rng, CJK_ALPHA + ASCII_ALPHA, 0, 2000);
  const out = compactorMod.compactSingleToolOutput("search_story", raw, maxChars);
  assert.ok(out.length <= maxChars, `compacted length ${out.length} > maxChars ${maxChars}`);
});

// ---------------------------------------------------------------------------
// Property Group 4: fix(memes) f026adc — indexed searchLocal == brute-force oracle
// ---------------------------------------------------------------------------
const dbDir = path.join(tmpDir, "db");
fs.mkdirSync(dbDir, { recursive: true });
process.env.YANFIELD_DB_PATH = path.join(dbDir, "yanfield.db");
const chimeRaw = JSON.parse(fs.readFileSync(path.join(REPO, "src/yanfield/lib/memes/data/chime-clean.json"), "utf8"));
const chimeItems = Array.isArray(chimeRaw) ? chimeRaw : (chimeRaw.items ?? []);
dictMod.mergeSource("chime", "CHIME 词典", chimeItems, { overwrite: true });
const loadedSource = dictMod.readSource("chime");
const oracleItems = loadedSource.items;
const sampleQueries = ["", "破", "破防", "内卷", "躺平", "社死", "抽象", "绝绝子", "a", "202", "不存在的词条xyz", "  摆烂  "];
const sampleCats = [undefined, "internet", "emotion", "life", "nonexistent"];

runProperty("P4: 2-gram indexed dict-store.searchLocal is 100% identical to brute-force oracle", 150, 4001, (rng) => {
  const q = rng() < 0.7 ? pick(rng, sampleQueries) : randStr(rng, "破防内卷躺平社死抽象摆烂abc ", 1, 4);
  const hideSensitive = rng() < 0.5;
  const category = pick(rng, sampleCats);
  const page = randInt(rng, 1, 5);
  const pageSize = pick(rng, [5, 10, 20, 50]);

  const actual = dictMod.searchLocal({ q, hideSensitive, category, page, pageSize });

  const kw = q.trim().toLowerCase();
  const filtered = oracleItems.filter((item) => {
    if (hideSensitive && (item.profanity === true || item.offense === true)) return false;
    if (category && item.category !== category) return false;
    if (kw) {
      const hay = `${item.phrase} ${item.meaning} ${item.origin ?? ""} ${(item.tags ?? []).join(" ")}`.toLowerCase();
      if (!hay.includes(kw)) return false;
    }
    return true;
  });
  const expectedSlice = filtered.slice((page - 1) * pageSize, page * pageSize);

  assert.equal(actual.total, filtered.length);
  assert.deepEqual(
    actual.items.map((x) => x.id),
    expectedSlice.map((x) => x.id),
  );
});

// ---------------------------------------------------------------------------
// Property Group 5: fix(memes) f026adc — geng8 URL whitelist & strict HTML parser
// ---------------------------------------------------------------------------
const GENG8_CATS = new Set(geng8Mod.GENG8_CATEGORIES);
const NAV_WORDS = new Set(["分类", "分类导航", "专题", "专题合集", "热词榜", "年度盘点", "贡献词条", "关于", "全部词条", "更多", "首页", "登录", "注册"]);

runProperty("P5a: buildGeng8Url always targets https://www.geng8.com with whitelisted category and page <= 50", 200, 5001, (rng) => {
  const category = pick(rng, [...geng8Mod.GENG8_CATEGORIES, "daily", "../admin", "evil.com", "", null, undefined]);
  const sort = pick(rng, ["latest", "hot", "invalid", null]);
  const year = pick(rng, ["2024", "2025", "99", "abcd", "2024&x=1", null]);
  const page = pick(rng, [-5, 0, 1, 2, 10, 50, 999, Number.NaN, Number.POSITIVE_INFINITY, null]);
  const u = new URL(geng8Mod.buildGeng8Url({ category, sort, year, page }));
  assert.equal(u.protocol, "https:");
  assert.equal(u.hostname, "www.geng8.com");
  const seg = u.pathname.split("/").filter(Boolean);
  assert.equal(seg[0], "category");
  assert.ok(GENG8_CATS.has(seg[1]), `non-whitelisted category: ${seg[1]}`);
  const p = u.searchParams.get("page");
  if (p !== null) {
    const pn = Number(p);
    assert.ok(Number.isInteger(pn) && pn >= 2 && pn <= 50, `page out of range: ${p}`);
  }
});

runProperty("P5b: parseGeng8List strips nav/empty-summary, deduplicates phrases, and validates year", 150, 5002, (rng) => {
  const parts = [];
  parts.push(`<header><a class="word-list-item" href="/word/trap1.html"><h3 class="wli-title">页头噪音</h3><p class="wli-desc">不应解析</p></a></header>`);
  parts.push(`<nav><a class="word-list-item" href="/word/trap2.html"><h3 class="wli-title">导航噪音</h3><p class="wli-desc">不应解析</p></a></nav>`);
  const cardCount = randInt(rng, 1, 15);
  for (let i = 0; i < cardCount; i++) {
    const isNav = rng() < 0.25;
    const isInternal = rng() < 0.2;
    const emptyDesc = rng() < 0.25;
    const title = isNav ? pick(rng, [...NAV_WORDS]) : `热词${randInt(rng, 1, 6)}`;
    const href = isInternal ? "/category/internet/" : `/word/item-${i}.html`;
    const desc = emptyDesc ? "   " : `释义文本 ${rng() < 0.4 ? "2024 年流行" : "编号9527"}`;
    const yr = rng() < 0.3 ? `<span class="wli-year">2023</span>` : "";
    parts.push(`<a class="word-list-item" href="${href}"><h3 class="wli-title">${title}</h3><p class="wli-desc">${desc}</p>${yr}</a>`);
  }
  const items = geng8Mod.parseGeng8List(parts.join("\n"), "internet");
  const seen = new Set();
  for (const it of items) {
    assert.ok(!NAV_WORDS.has(it.phrase), `nav word leaked: ${it.phrase}`);
    assert.ok(it.phrase !== "页头噪音" && it.phrase !== "导航噪音", `header/nav leaked: ${it.phrase}`);
    assert.ok(it.summary.trim().length > 0, `empty summary leaked for ${it.phrase}`);
    assert.ok(!seen.has(it.phrase), `duplicate phrase: ${it.phrase}`);
    seen.add(it.phrase);
    assert.ok(it.year === "" || /^20\d{2}$/.test(it.year), `invalid year extracted: ${it.year}`);
  }
});

// ---------------------------------------------------------------------------
// Property Group 6: fix(ai) security.ts — SSRF private IPv4 block & secret redaction
// ---------------------------------------------------------------------------
async function runAsyncProperty(name, trials, seed, fn) {
  stats.properties += 1;
  stats.trials += trials;
  const rng = mulberry32(seed);
  for (let i = 0; i < trials; i++) {
    try {
      await fn(rng, i);
    } catch (err) {
      throw new Error(`[PBT FAIL] ${name} at trial ${i} (seed=${seed}): ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  console.log(`  PASS ${name} (${trials} randomized trials, seed=${seed})`);
}

const prevAllowTest = process.env.YANFIELD_ALLOW_LOCAL_AI_FOR_TEST;
delete process.env.YANFIELD_ALLOW_LOCAL_AI_FOR_TEST;
await runAsyncProperty("P6a: assertSafeProviderUrl blocks all private/loopback/metadata/CGNAT IPv4 literals", 200, 6001, async (rng) => {
  const kind = randInt(rng, 0, 7);
  let ip;
  if (kind === 0) ip = `10.${randInt(rng, 0, 255)}.${randInt(rng, 0, 255)}.${randInt(rng, 1, 254)}`;
  else if (kind === 1) ip = `172.${randInt(rng, 16, 31)}.${randInt(rng, 0, 255)}.${randInt(rng, 1, 254)}`;
  else if (kind === 2) ip = `192.168.${randInt(rng, 0, 255)}.${randInt(rng, 1, 254)}`;
  else if (kind === 3) ip = `169.254.${randInt(rng, 0, 255)}.${randInt(rng, 1, 254)}`;
  else if (kind === 4) ip = `127.${randInt(rng, 0, 255)}.${randInt(rng, 0, 255)}.${randInt(rng, 1, 254)}`;
  else if (kind === 5) ip = `100.${randInt(rng, 64, 127)}.${randInt(rng, 0, 255)}.${randInt(rng, 1, 254)}`;
  else if (kind === 6) ip = `0.${randInt(rng, 0, 255)}.${randInt(rng, 0, 255)}.${randInt(rng, 0, 255)}`;
  else ip = `${randInt(rng, 224, 255)}.${randInt(rng, 0, 255)}.${randInt(rng, 0, 255)}.${randInt(rng, 1, 254)}`;

  await assert.rejects(
    () => securityMod.assertSafeProviderUrl(`https://${ip}/v1`, { protocol: "openai_chat", allowLocalhost: false }),
    (err) => err?.code === "SSRF_BLOCKED_HOST",
  );
});

await runAsyncProperty("P6a-ipv6: assertSafeProviderUrl blocks IPv4-compatible, NAT64, 6to4, ULA, and link-local IPv6", 100, 6003, async (rng) => {
  const ip6 = pick(rng, [
    "[::127.0.0.1]",
    "[::169.254.169.254]",
    "[64:ff9b::169.254.169.254]",
    "[64:ff9b:1::10.0.0.1]",
    "[::ffff:127.0.0.1]",
    "[2002:7f00:0001::1]",
    "[fc00::1]",
    "[fd12:3456::1]",
    "[fe80::1]",
    "[::1]",
  ]);
  await assert.rejects(
    () => securityMod.assertSafeProviderUrl(`https://${ip6}/v1`, { protocol: "openai_chat", allowLocalhost: false }),
    (err) => err?.code === "SSRF_BLOCKED_HOST",
  );
});
if (prevAllowTest !== undefined) process.env.YANFIELD_ALLOW_LOCAL_AI_FOR_TEST = prevAllowTest;

runProperty("P6b: formatProviderConnectionError never leaks embedded API keys and always returns Chinese", 100, 6002, (rng) => {
  const secret = `sk-test-${randStr(rng, "abcdefghijklmnopqrstuvwxyz0123456789", 24, 36)}`;
  const code = pick(rng, ["ECONNRESET", "ETIMEDOUT", "ENOTFOUND", "ECONNREFUSED", "UNABLE_TO_VERIFY_LEAF_SIGNATURE"]);
  const cause = Object.assign(new Error(`socket failed with ${secret}`), { code });
  const err = Object.assign(new Error(`fetch failed Bearer ${secret}`), { cause });
  const msg = securityMod.formatProviderConnectionError(err, "https://api.example.com/v1");
  assert.ok(!msg.includes(secret), `leaked secret in error message: ${msg}`);
  assert.ok(/[\u4e00-\u9fff]/.test(msg), `non-Chinese diagnostic: ${msg}`);
});

// ---------------------------------------------------------------------------
// Property Group 7: fix(import) 0f6803b + CE5 — cleanJsonText hardening
// ---------------------------------------------------------------------------
runProperty("P7: zip-ai-analyzer cleanJsonText recovers JSON with <think>, prose braces, and raw 0x00-0x1F control chars", 200, 7001, (rng) => {
  const ctrl = String.fromCharCode(pick(rng, [0x00, 0x07, 0x08, 0x09, 0x0a, 0x0c, 0x0d, 0x1b]));
  const reasonText = `摘要${ctrl}段落${randStr(rng, CJK_ALPHA, 1, 12).replace(/["\\]/g, "")}`;
  const rawJson = `{"suggestedBookTitle":"书名${randInt(rng, 1, 99)}","items":[{"itemId":"it_1","reason":"${reasonText}"}]}`;
  const prefix = pick(rng, ["", "<think>内部推理{draft}</think>\n", "提示：{请检查格式}\n```json\n"]);
  const suffix = pick(rng, ["", "\n```", "\n（完毕{ok}）"]);
  const cleaned = zipMod.cleanJsonText(`${prefix}${rawJson}${suffix}`);
  const parsed = JSON.parse(cleaned);
  assert.equal(Array.isArray(parsed.items), true);
  assert.equal(parsed.items[0].itemId, "it_1");
});

// ---------------------------------------------------------------------------
// Property Group 8: fix(memory) 8530b39 — double-capped budget & four-zone spillover invariants
// ---------------------------------------------------------------------------
runProperty("P8: computeMemoryBudget & allocateFourZoneSpillover obey double-cap, item conservation, and pool bound", 300, 8001, (rng) => {
  const ctxWin = pick(rng, [undefined, 4096, 8000, 16384, 32000, 64000, 128000, 200000, 1000000]);
  const b = memCtxMod.computeMemoryBudget(ctxWin);
  assert.ok(b.hardCapTokens <= 24_000, `hardCapTokens ${b.hardCapTokens} exceeded 24,000`);
  if (ctxWin !== undefined) {
    assert.ok(b.hardCapTokens <= Math.floor(ctxWin * 0.2), `hardCapTokens exceeded 20% of ${ctxWin}`);
  }
  const makeItems = (zone, count) =>
    Array.from({ length: count }, (_, idx) => ({
      id: `${zone}_${idx}`,
      zone,
      priority: 100 - idx,
      tokens: randInt(rng, 20, 600),
      content: `${zone}条目${idx}`,
    }));
  const itemsB = makeItems("B", randInt(rng, 0, 8));
  const itemsC = makeItems("C", randInt(rng, 0, 8));
  const itemsD = makeItems("D", randInt(rng, 0, 8));
  const zoneATokens = randInt(rng, 0, Math.floor(b.hardCapTokens * 0.4));
  const fixedTokens = randInt(rng, 0, Math.floor(b.hardCapTokens * 0.3));
  const reserveTokens = randInt(rng, 0, Math.floor(b.hardCapTokens * 0.2));
  const res = memCtxMod.allocateFourZoneSpillover({
    budgetCalc: b,
    zoneATokens,
    fixedTokens,
    reserveTokens,
    itemsB,
    itemsC,
    itemsD,
  });
  const totalIn = itemsB.length + itemsC.length + itemsD.length;
  const totalOut = res.keptB.length + res.keptC.length + res.keptD.length + res.dropped.length;
  assert.equal(totalOut, totalIn, "item conservation violated");
  const elasticUsed = [...res.keptB, ...res.keptC, ...res.keptD].reduce((s, x) => s + x.tokens, 0);
  const poolCap = Math.max(0, b.hardCapTokens - zoneATokens - fixedTokens - reserveTokens);
  assert.ok(elasticUsed <= poolCap, `elastic tokens ${elasticUsed} exceeded poolCap ${poolCap}`);
});

// ---------------------------------------------------------------------------
// Property Group 9: Memory epistemic partition invariant (CE6)
// ---------------------------------------------------------------------------
runProperty("P9: queryCharacterEpistemic enforces knownFacts ∩ misinformedFacts = ∅ and knownFacts ∩ blindSpots = ∅", 100, 9001, (rng, trial) => {
  const db = memDbMod.getBookMemoryDb(`pbt_ep_${trial}`);
  db.exec(`
    INSERT INTO chapters (id, seq_order, title, file_path, content_hash, state, updated_at) VALUES
      ('c1', 1, 'Ch1', 'chapters/c1.md', 'h1', 'verified', '2026-01-01T00:00:00Z'),
      ('c2', 2, 'Ch2', 'chapters/c2.md', 'h2', 'verified', '2026-01-01T00:00:00Z'),
      ('c3', 3, 'Ch3', 'chapters/c3.md', 'h3', 'verified', '2026-01-01T00:00:00Z'),
      ('c4', 4, 'Ch4', 'chapters/c4.md', 'h4', 'verified', '2026-01-01T00:00:00Z'),
      ('c5', 5, 'Ch5', 'chapters/c5.md', 'h5', 'verified', '2026-01-01T00:00:00Z');
    INSERT INTO entities (id, type, name, aliases_json, base_state_json, is_archived, created_at, updated_at)
    VALUES ('char_x', 'character', '林墨', '[]', '{}', 0, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
  `);
  const insFact = db.prepare(`
    INSERT INTO facts (id, summary, origin_chapter_id, origin_seq_order, is_secret, status, created_at)
    VALUES (?, ?, ?, ?, ?, 'active', '2026-01-01T00:00:00Z')
  `);
  const insEdge = db.prepare(`
    INSERT OR IGNORE INTO knowledge_edges (id, fact_id, character_id, chapter_id, seq_order, since_chapter_id, until_chapter_id, until_seq_order, source_type, confidence, status, created_at)
    VALUES (?, ?, 'char_x', ?, ?, ?, ?, ?, 'heard', ?, 'verified', '2026-01-01T00:00:00Z')
  `);
  for (let f = 1; f <= 4; f++) {
    const oSeq = randInt(rng, 1, 4);
    insFact.run(`f_${f}`, `秘密事实${f}`, `c${oSeq}`, oSeq, rng() < 0.7 ? 1 : 0);
    const edgeCount = randInt(rng, 0, 3);
    for (let e = 0; e < edgeCount; e++) {
      const s = randInt(rng, 1, 5);
      const hasUntil = rng() < 0.5 && s < 5;
      const u = hasUntil ? randInt(rng, s + 1, 5) : null;
      const conf = pick(rng, ["certain", "suspected", "misinformed"]);
      insEdge.run(`ke_${f}_${e}`, `f_${f}`, `c${s}`, s, `c${s}`, u ? `c${u}` : null, u, conf);
    }
  }
  const targetSeq = randInt(rng, 1, 6);
  const view = memReplayMod.queryCharacterEpistemic(db, "char_x", targetSeq);
  const knownSet = new Set(view.knownFacts.map((x) => x.id));
  for (const m of view.misinformedFacts) {
    assert.ok(!knownSet.has(m.id), `fact ${m.id} in both knownFacts and misinformedFacts at seq=${targetSeq}`);
  }
  for (const b of view.blindSpots) {
    assert.ok(!knownSet.has(b.id), `fact ${b.id} in both knownFacts and blindSpots at seq=${targetSeq}`);
  }
  memDbMod.closeBookMemoryDb(`pbt_ep_${trial}`);
});

// ---------------------------------------------------------------------------
// Property Group 10: replay.applyEntityOps prototype safety & set/append/remove invariants (CE7)
// ---------------------------------------------------------------------------
runProperty("P10: applyEntityOps resists prototype pollution, deduplicates append, and skips failed preconditions", 200, 10001, (rng) => {
  const state = new Map([["e1", { hp: 100, bag: ["短刀"] }]]);
  const ops = [
    { entity_id: "e1", op: pick(rng, ["set", "merge"]), field: pick(rng, ["__proto__", "constructor", "prototype"]), value: { pwn: 1 } },
    { entity_id: "e1", op: "append", field: "bag", value: [pick(rng, ["短刀", "密信", "令牌"]), "令牌"] },
    { entity_id: "e1", op: "set", field: "hp", value: 999, requires: [{ entity: { id: "e1", field: "hp" }, op: "eq", value: -1 }] },
    { entity_id: "e1", op: "set", field: "hp", value: 888, requires: [{ entity: { id: "e1", field: "hp" }, op: "unknown_op", value: 100 }] },
    { entity_id: "e1", op: "remove", field: "bag", value: "短刀" },
  ];
  let violations = 0;
  memReplayMod.applyEntityOps(state, ops, () => { violations += 1; });
  const ent = state.get("e1");
  assert.equal(({}).pwn, undefined, "Object.prototype polluted");
  assert.equal(ent.pwn, undefined, "entity prototype polluted");
  assert.equal(ent.hp, 100, "failed precondition mutated hp");
  assert.equal(violations, 2, "expected exactly 2 precondition violations");
  assert.equal(ent.bag.includes("短刀"), false, "remove did not delete element");
  assert.equal(new Set(ent.bag).size, ent.bag.length, "append introduced duplicates");
});

// ---------------------------------------------------------------------------
// Property Group 11: aliases.matchAliasesInText four-bit control invariants (Trie fast path)
// ---------------------------------------------------------------------------
runProperty("P11: Trie-accelerated matchAliasesInText obeys stopword, minTriggerLen, and generic co-occurrence rules", 60, 11001, (rng, trial) => {
  const nid = `pbt_al_${trial}`;
  const db = memDbMod.getBookMemoryDb(nid);
  db.exec(`
    INSERT INTO entities (id, type, name, aliases_json, base_state_json, is_archived, created_at, updated_at) VALUES
      ('e_main', 'character', '沈砚', '[]', '{}', 0, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z'),
      ('e_stop', 'character', '停词角色', '[]', '{}', 0, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z'),
      ('e_gen',  'character', '大人', '[]', '{}', 0, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
  `);
  memAliasesMod.syncEntityAliasesFromEntities(db);
  db.exec(`
    UPDATE entity_aliases SET is_stopword = 1 WHERE entity_id = 'e_stop';
    UPDATE entity_aliases SET is_generic = 1, require_cooccurrence = 1 WHERE entity_id = 'e_gen';
  `);
  const withAnchor = rng() < 0.5;
  const text = withAnchor
    ? "停词角色路过码头。\n\n沈砚低声对大人说道，此事另有蹊跷。"
    : "停词角色路过码头。\n\n大人独自站在桥头吹风。";
  const res = memAliasesMod.matchAliasesInText(db, text);
  assert.equal(res.matchedEntityIds.includes("e_stop"), false, "stopword alias leaked");
  assert.equal(res.matchedEntityIds.includes("e_gen"), withAnchor, "generic co-occurrence rule violated");
  assert.ok(res.unregisteredTerms.length <= 10, "unregisteredTerms exceeded 10");
  memDbMod.closeBookMemoryDb(nid);
});

// ---------------------------------------------------------------------------
// Property Group 12: state-machine.beginExtraction lock mutual exclusion & stale TTL boundary (CE8)
// ---------------------------------------------------------------------------
runProperty("P12: beginExtraction enforces strict mutual exclusion below staleTtlMs and recovers at >= staleTtlMs", 60, 12001, (rng, trial) => {
  const nid = `pbt_sm_${trial}`;
  const db = memDbMod.getBookMemoryDb(nid);
  const t0 = 1_780_000_000_000 + randInt(rng, 0, 10_000_000);
  const ttl = randInt(rng, 1000, 300_000);
  const iso0 = new Date(t0).toISOString();
  db.prepare(`
    INSERT INTO chapters (id, seq_order, title, file_path, content_hash, state, updated_at)
    VALUES ('ch1', 1, 'Ch1', 'chapters/ch1.md', 'h1', 'drafting', ?)
  `).run(iso0);
  memSmMod.beginExtraction(db, "ch1", "job_a", { staleTtlMs: ttl, nowMs: t0 });
  db.prepare("UPDATE chapters SET updated_at = ? WHERE id = 'ch1'").run(iso0);

  const deltaBefore = randInt(rng, 0, ttl - 1);
  assert.throws(
    () => memSmMod.beginExtraction(db, "ch1", "job_b", { staleTtlMs: ttl, nowMs: t0 + deltaBefore }),
    (err) => err?.code === "EXTRACTION_LOCKED_OR_INVALID_STATE",
  );
  const deltaAfter = ttl + randInt(rng, 0, 10_000);
  const granted = memSmMod.beginExtraction(db, "ch1", "job_b", { staleTtlMs: ttl, nowMs: t0 + deltaAfter });
  assert.equal(granted.seqOrder, 1);
  memDbMod.closeBookMemoryDb(nid);
});

memDbMod.closeAllBookMemoryDbs();

fs.rmSync(tmpDir, { recursive: true, force: true });
console.log(`[PBT] ALL ${stats.properties} PROPERTIES PASSED (${stats.trials} randomized trials).`);
