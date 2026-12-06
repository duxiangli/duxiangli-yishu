/**
 * Card M-1 Offline Deterministic E2E Suite (ZERO real internet requests):
 * 1. 5-platform parsing & ad/gov filtering (Bilibili, Weibo, Zhihu, Douyin, Tieba + RSS)
 * 2. Cross-platform deduplication & resonance (multi-platform merge + platform=multi filter)
 * 3. Single-source fault isolation & fallbackUrl degradation (Zhihu 403 -> RSS fallback, 500 error source isolated)
 * 4. SSRF guard (127.0.0.1, 169.254.169.254, 10.0.0.1, file://, 302 redirect) & cookie privacy (no plaintext in API or .yanfield)
 * 5. ETag 304 caching, auto-mode cooldown throttle (skipped_cooldown), and mutex lock (409 SYNC_IN_PROGRESS)
 * 6. Manual/pinned protection, muted non-resurrection, and POST /api/memes/enrich (offline demo)
 * 7. Standalone auth (401) & cold-start 0 external requests
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = process.cwd();
const dir = await mkdtemp(path.join(tmpdir(), "yanfield-meme-m1-"));
const dbPath = path.join(dir, "yanfield.db");

// -----------------------------------------------------------------------------
// Local Mock HTTP Server simulating 5 platforms + RSS + 500 + 302 + slow + ETag
// -----------------------------------------------------------------------------
let totalMockHits = 0;
let slowDelayMs = 0;
let fallbackReceivedCookie = false;

const mockServer = http.createServer(async (req, res) => {
  totalMockHits += 1;
  const url = req.url ?? "/";

  if (slowDelayMs > 0 && url === "/bilibili") {
    await new Promise((r) => setTimeout(r, slowDelayMs));
  }

  if (url === "/bilibili") {
    if (req.headers["if-none-match"] === '"bili-v1"') {
      res.writeHead(304, { ETag: '"bili-v1"' });
      res.end();
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json", ETag: '"bili-v1"' });
    res.end(
      JSON.stringify({
        list: [
          { show_name: "跨平台爆梗测试", hot_id: 980000 },
          { show_name: "B站独有鬼畜新梗", hot_id: 420000 },
          { show_name: "某推广广告位", is_ad: true, hot_id: 999999 },
        ],
      }),
    );
    return;
  }

  if (url === "/weibo") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        data: {
          realtime: [
            { word: "置顶政务新闻", is_hotgov: 1, raw_hot: 9999999 },
            { word: "微博商业广告", is_ad: 1, raw_hot: 8888888 },
            { word: "#跨平台爆梗测试#", raw_hot: 1200000, label_name: "爆" },
            { word: "微博独有热梗", raw_hot: 510000, label_name: "热" },
          ],
        },
      }),
    );
    return;
  }

  if (url === "/zhihu-403") {
    res.writeHead(403, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "forbidden" }));
    return;
  }

  if (url === "/zhihu-fallback-rss") {
    if (req.headers.cookie) fallbackReceivedCookie = true;
    res.writeHead(200, { "Content-Type": "application/rss+xml; charset=utf-8" });
    res.end(`<?xml version="1.0" encoding="UTF-8"?>
      <rss version="2.0"><channel><title>Zhihu Fallback</title>
        <item>
          <title><![CDATA[知乎热榜回退梗]]></title>
          <description><![CDATA[通过备用 RSS 成功回退获取]]></description>
          <link>https://www.zhihu.com/question/123456</link>
        </item>
      </channel></rss>`);
    return;
  }

  if (url === "/douyin") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        word_list: [
          { word: "【跨平台爆梗测试】", hot_value: 2500000, label: 4 },
          { word: "抖音独有变装梗", hot_value: 680000, label: 1 },
          { word: "抖音广告推广", is_ad: true, hot_value: 900000 },
        ],
      }),
    );
    return;
  }

  if (url === "/tieba") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        data: {
          bang_topic: {
            topic_list: [
              { topic_name: "贴吧热议老哥梗", topic_desc: "贴吧名场面", discuss_num: 185000, topic_url: "https://tieba.baidu.com/hottopic/1" },
              { topic_name: "贴吧置顶广告", is_ad: 1, discuss_num: 999999 },
            ],
          },
        },
      }),
    );
    return;
  }

  if (url === "/custom-rss") {
    res.writeHead(200, { "Content-Type": "application/atom+xml; charset=utf-8" });
    res.end(`<?xml version="1.0" encoding="UTF-8"?>
      <feed xmlns="http://www.w3.org/2005/Atom">
        <entry>
          <title>自定义RSS独有梗</title>
          <summary>来自自定义 Atom 订阅</summary>
          <link href="https://example.com/rss-1"/>
        </entry>
      </feed>`);
    return;
  }

  if (url === "/broken-500") {
    res.writeHead(500, { "Content-Type": "text/plain" });
    res.end("Internal Server Error");
    return;
  }

  if (url === "/redirect-to-private") {
    res.writeHead(302, { Location: "http://169.254.169.254/latest/meta-data/" });
    res.end();
    return;
  }

  res.writeHead(404);
  res.end();
});

await new Promise((resolve) => mockServer.listen(0, "127.0.0.1", resolve));
const mockPort = mockServer.address().port;
const mockBase = `http://127.0.0.1:${mockPort}`;

// -----------------------------------------------------------------------------
// Part A: Direct unit test for Group 4 SSRF guard (with test flag OFF!)
// -----------------------------------------------------------------------------
const ssrfBundle = path.join(dir, "ssrf-bundle.mjs");
await build({
  stdin: {
    contents: 'export { assertSafeFeedUrl, safeFetchFeed } from "@/lib/memes/adapters"',
    resolveDir: root,
    sourcefile: "ssrf-entry.ts",
  },
  bundle: true,
  format: "esm",
  platform: "node",
  outfile: ssrfBundle,
  alias: { "@": path.join(root, "src/yanfield") },
  logLevel: "silent",
});

{
  delete process.env.YANFIELD_ALLOW_LOCAL_FEED_FOR_TEST;
  const ssrfMod = await import(pathToFileURL(ssrfBundle).href);

  await assert.rejects(() => ssrfMod.assertSafeFeedUrl("http://127.0.0.1:8080/a"), /INVALID_FEED_URL|SSRF_BLOCKED|https/);
  await assert.rejects(() => ssrfMod.assertSafeFeedUrl("https://127.0.0.1/a"), /SSRF_BLOCKED|私网/);
  await assert.rejects(() => ssrfMod.assertSafeFeedUrl("https://169.254.169.254/latest/meta-data/"), /SSRF_BLOCKED|私网/);
  await assert.rejects(() => ssrfMod.assertSafeFeedUrl("https://10.0.0.1/internal"), /SSRF_BLOCKED|私网/);
  await assert.rejects(() => ssrfMod.assertSafeFeedUrl("https://[::1]/internal"), /SSRF_BLOCKED|私网/);
  await assert.rejects(() => ssrfMod.assertSafeFeedUrl("https://[::ffff:127.0.0.1]/internal"), /SSRF_BLOCKED|私网/);
  await assert.rejects(() => ssrfMod.assertSafeFeedUrl("https://[::ffff:169.254.169.254]/meta"), /SSRF_BLOCKED|私网/);
  await assert.rejects(() => ssrfMod.assertSafeFeedUrl("file:///etc/passwd"), /INVALID_FEED_URL|https/);

  // 302 redirect to metadata IP must be blocked even when local mock host is allowed
  process.env.YANFIELD_ALLOW_LOCAL_FEED_FOR_TEST = "1";
  await assert.rejects(
    () => ssrfMod.safeFetchFeed(`${mockBase}/redirect-to-private`),
    /INVALID_FEED_URL|SSRF_BLOCKED|https|私网/,
    "302 redirect to cloud metadata IP 169.254.169.254 must be blocked",
  );
  delete process.env.YANFIELD_ALLOW_LOCAL_FEED_FOR_TEST;
  console.log("[meme-live-sync] Group 4a passed (SSRF guard blocks 127.0.0.1, 169.254.169.254, 10.0.0.1, file://, and 302->metadata)");
}

// -----------------------------------------------------------------------------
// Part B: Standalone server E2E (Groups 1–7)
// -----------------------------------------------------------------------------
const serverPath = path.join(root, "dist", "standalone", "server.mjs");
assert.ok(existsSync(serverPath), "dist/standalone/server.mjs must exist (run build-standalone first)");

totalMockHits = 0;

const proc = spawn(process.execPath, [serverPath], {
  cwd: root,
  env: {
    ...process.env,
    YANFIELD_DB_PATH: dbPath,
    YANFIELD_PORT: "0",
    YANFIELD_HOST: "127.0.0.1",
    YANFIELD_ALLOW_LOCAL_FEED_FOR_TEST: "1",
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

  // Group 7a: Cold start 0 external requests & 401 auth guard
  assert.equal(totalMockHits, 0, "Cold start must make 0 external feed requests");
  const unauthSources = await fetch(`${baseUrl}/yanfield/api/memes/sources`);
  assert.equal(unauthSources.status, 401, "Unauthenticated GET /api/memes/sources must return 401");
  const unauthSync = await fetch(`${baseUrl}/yanfield/api/memes/sync`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mode: "manual" }),
  });
  assert.equal(unauthSync.status, 401, "Unauthenticated POST /api/memes/sync must return 401");
  console.log("[meme-live-sync] Group 7 passed (401 auth guard + cold-start 0 external requests)");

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
    const contentType = res.headers.get("content-type") ?? "";
    if (contentType.includes("application/octet-stream")) {
      return { status: res.status, buffer: Buffer.from(await res.arrayBuffer()) };
    }
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = { raw: text };
    }
    return { status: res.status, json, rawText: text };
  }

  // Configure the 5 built-in sources to point to local mock endpoints + Zhihu 403 fallback + optional secret cookie
  const secretCookie = "z_c0=secret_zhihu_cookie_never_leak_999";
  await api("/api/memes/sources", {
    method: "PATCH",
    body: JSON.stringify({ sourceId: "builtin_bilibili", primaryUrl: `${mockBase}/bilibili`, enabled: true }),
  });
  await api("/api/memes/sources", {
    method: "PATCH",
    body: JSON.stringify({ sourceId: "builtin_weibo", primaryUrl: `${mockBase}/weibo`, enabled: true }),
  });
  await api("/api/memes/sources", {
    method: "PATCH",
    body: JSON.stringify({
      sourceId: "builtin_zhihu",
      primaryUrl: `${mockBase}/zhihu-403`,
      fallbackUrl: `${mockBase}/zhihu-fallback-rss`,
      cookie: secretCookie,
      enabled: true,
    }),
  });
  await api("/api/memes/sources", {
    method: "PATCH",
    body: JSON.stringify({ sourceId: "builtin_douyin", primaryUrl: `${mockBase}/douyin`, enabled: true }),
  });
  await api("/api/memes/sources", {
    method: "PATCH",
    body: JSON.stringify({ sourceId: "builtin_tieba", primaryUrl: `${mockBase}/tieba`, enabled: true }),
  });

  // Add 1 custom RSS source + 1 broken 500 source (no fallback)
  const rssRes = await api("/api/memes/sources", {
    method: "POST",
    body: JSON.stringify({ name: "自定义Atom源", kind: "rss", primaryUrl: `${mockBase}/custom-rss` }),
  });
  assert.equal(rssRes.status, 201);
  const brokenRes = await api("/api/memes/sources", {
    method: "POST",
    body: JSON.stringify({ name: "故障500源", kind: "custom_json", primaryUrl: `${mockBase}/broken-500` }),
  });
  assert.equal(brokenRes.status, 201);

  // Group 4b: Cookie privacy + PATCH SSRF check
  const badPatchFb = await api("/api/memes/sources", {
    method: "PATCH",
    body: JSON.stringify({ sourceId: "builtin_zhihu", fallbackUrl: "https://10.0.0.1/bad-mirror" }),
  });
  assert.equal(badPatchFb.status, 400, "PATCH /api/memes/sources must reject private IP fallbackUrl");

  const sourcesGet = await api("/api/memes/sources");
  assert.equal(sourcesGet.status, 200);
  const zhSrc = sourcesGet.json.sources.find((s) => s.id === "builtin_zhihu");
  assert.equal(zhSrc?.hasCookie, true);
  assert.equal(sourcesGet.rawText.includes(secretCookie), false, "GET /api/memes/sources must NEVER leak plaintext cookie");

  const expRes = await api("/api/backup/export", {
    method: "POST",
    body: JSON.stringify({ scope: "all", includeKeys: false }),
  });
  assert.equal(expRes.status, 200);
  assert.equal(expRes.buffer.toString("utf8").includes(secretCookie), false, ".yanfield backup must NEVER leak source cookie");
  console.log("[meme-live-sync] Group 4b passed (cookie privacy: hasCookie=true, zero plaintext in API or .yanfield)");

  // Create 1 manual meme before sync to verify manual protection later
  const manualRes = await api("/api/memes", {
    method: "POST",
    body: JSON.stringify({ phrase: "作者手工自拟梗", category: "自拟", source: "作者笔记" }),
  });
  assert.equal(manualRes.status, 201);
  const manualId = manualRes.json.id;

  // Group 1, 2, 3: Run full manual sync across all 7 sources (5 built-in + 1 RSS + 1 broken 500)
  const sync1 = await api("/api/memes/sync", {
    method: "POST",
    body: JSON.stringify({ mode: "manual" }),
  });
  assert.equal(sync1.status, 200, `Sync 1 failed: ${JSON.stringify(sync1)}`);
  assert.equal(sync1.json.status, "partial", "1 broken source + 6 healthy sources should yield status='partial'");
  assert.ok(sync1.json.inserted >= 6, `Expected >=6 inserted memes, got ${sync1.json.inserted}`);
  assert.ok(sync1.json.mergedCrossPlatform >= 1, "Expected >=1 cross-platform merged meme");

  const zhResult = sync1.json.sourceResults.find((r) => r.sourceId === "builtin_zhihu");
  assert.equal(zhResult?.ok, true, "Zhihu must succeed via fallbackUrl");
  assert.equal(zhResult?.usedFallback, true, "Zhihu must report usedFallback=true");
  assert.equal(fallbackReceivedCookie, false, "fallbackUrl request MUST strip primary platform Cookie");
  const brokenResult = sync1.json.sourceResults.find((r) => r.sourceId === brokenRes.json.source.id);
  assert.equal(brokenResult?.ok, false, "Broken 500 source must fail without blocking others");
  assert.ok(brokenResult?.error);
  console.log("[meme-live-sync] Group 3 passed (Zhihu 403 -> RSS fallback + broken 500 source isolated)");

  // Verify ad/gov filtering & all 5 platforms + RSS present
  const listAll = await api("/api/memes");
  assert.equal(listAll.status, 200);
  const phrases = listAll.json.items.map((m) => m.phrase);
  assert.ok(phrases.includes("跨平台爆梗测试"));
  assert.ok(phrases.includes("B站独有鬼畜新梗"));
  assert.ok(phrases.includes("微博独有热梗"));
  assert.ok(phrases.includes("知乎热榜回退梗"));
  assert.ok(phrases.includes("抖音独有变装梗"));
  assert.ok(phrases.includes("贴吧热议老哥梗"));
  assert.ok(phrases.includes("自定义RSS独有梗"));
  assert.ok(!phrases.includes("置顶政务新闻"), "Weibo hotgov must be filtered");
  assert.ok(!phrases.includes("微博商业广告"), "Weibo is_ad must be filtered");
  assert.ok(!phrases.includes("某推广广告位"), "Bilibili is_ad must be filtered");
  assert.ok(!phrases.includes("抖音广告推广"), "Douyin is_ad must be filtered");
  assert.ok(!phrases.includes("贴吧置顶广告"), "Tieba is_ad must be filtered");
  console.log("[meme-live-sync] Group 1 passed (5 platforms + RSS parsed, ads & hotgov filtered)");

  // Group 2: Cross-platform resonance merge + platform=multi filter
  const multiList = await api("/api/memes?platform=multi");
  assert.equal(multiList.status, 200);
  const resonant = multiList.json.items.find((m) => m.phrase === "跨平台爆梗测试");
  assert.ok(resonant, "Cross-platform meme must be queryable via platform=multi");
  assert.deepEqual([...resonant.platforms].sort(), ["bilibili", "douyin", "weibo"]);
  console.log("[meme-live-sync] Group 2 passed (cross-platform merge across bilibili+weibo+douyin + platform=multi)");

  // Group 5: ETag 304, auto-mode cooldown, and 409 SYNC_IN_PROGRESS mutex
  // Enable global memes + liveSync to test auto cooldown
  await api("/api/settings", { method: "PATCH", body: JSON.stringify({ memes: { enabled: true } }) });
  await api("/api/memes/sources", { method: "PATCH", body: JSON.stringify({ liveSyncEnabled: true, syncIntervalMinutes: 60 }) });

  const autoCool = await api("/api/memes/sync", {
    method: "POST",
    body: JSON.stringify({ mode: "auto" }),
  });
  assert.equal(autoCool.status, 200);
  assert.equal(autoCool.json.status, "skipped_cooldown", "Auto sync within cooldown must return skipped_cooldown");

  // Manual sync on bilibili -> ETag 304
  const etagSync = await api("/api/memes/sync", {
    method: "POST",
    body: JSON.stringify({ mode: "manual", sourceIds: ["builtin_bilibili"] }),
  });
  assert.equal(etagSync.status, 200);
  assert.equal(etagSync.json.sourceResults[0]?.cached304, true, "Bilibili second fetch must hit ETag 304");

  // Concurrency mutex lock -> 409 SYNC_IN_PROGRESS
  slowDelayMs = 450;
  const pSlow = api("/api/memes/sync", {
    method: "POST",
    body: JSON.stringify({ mode: "manual", sourceIds: ["builtin_bilibili"] }),
  });
  await new Promise((r) => setTimeout(r, 80));
  const pConcurrent = await api("/api/memes/sync", {
    method: "POST",
    body: JSON.stringify({ mode: "manual", sourceIds: ["builtin_weibo"] }),
  });
  slowDelayMs = 0;
  await pSlow;
  assert.equal(pConcurrent.status, 409, `Concurrent sync must return 409, got ${JSON.stringify(pConcurrent)}`);
  assert.equal(pConcurrent.json?.error?.code, "SYNC_IN_PROGRESS");
  console.log("[meme-live-sync] Group 5 passed (ETag 304 + auto skipped_cooldown + 409 SYNC_IN_PROGRESS mutex)");

  // Group 6: Manual protection, pinned protection, muted non-resurrection, and POST /api/memes/enrich
  const biliOnly = listAll.json.items.find((m) => m.phrase === "B站独有鬼畜新梗");
  const weiboOnly = listAll.json.items.find((m) => m.phrase === "微博独有热梗");
  assert.ok(biliOnly && weiboOnly);

  // Pin biliOnly, mute weiboOnly
  const pinRes = await api(`/api/memes/${biliOnly.id}`, {
    method: "PATCH",
    body: JSON.stringify({ pinned: true }),
  });
  assert.equal(pinRes.status, 200);
  assert.equal(pinRes.json.pinned, true);

  const muteRes = await api(`/api/memes/${weiboOnly.id}`, {
    method: "PATCH",
    body: JSON.stringify({ muted: true }),
  });
  assert.equal(muteRes.status, 200);
  assert.equal(muteRes.json.muted, true);

  // Age all synced memes to 10 days ago on disk & re-sync -> manual & pinned survive, muted does NOT resurrect
  const liveStatePath = path.join(dir, "memes-live-sync.json");
  const stateJson = JSON.parse(await readFile(liveStatePath, "utf8"));
  const oldIso = new Date(Date.now() - 10 * 86_400_000).toISOString();
  for (const meta of Object.values(stateJson.memeMeta)) {
    meta.lastSeenAt = oldIso;
  }
  await writeFile(liveStatePath, JSON.stringify(stateJson, null, 2));

  // Sync only tieba so weiboOnly is NOT refreshed, then sync weibo to prove muted weiboOnly does NOT resurrect
  await api("/api/memes/sync", { method: "POST", body: JSON.stringify({ mode: "manual", sourceIds: ["builtin_weibo"] }) });
  const afterSync = await api("/api/memes");
  const afterPhrases = afterSync.json.items.map((m) => m.phrase);
  assert.ok(afterPhrases.includes("作者手工自拟梗"), "Manual meme must survive retention cleanup");
  assert.ok(afterPhrases.includes("B站独有鬼畜新梗"), "Pinned meme must survive retention cleanup");
  assert.ok(!afterPhrases.includes("微博独有热梗"), "Muted meme must NOT resurrect on re-sync");

  // Enrich meme card (offline demo fallback)
  const enrichRes = await api("/api/memes/enrich", {
    method: "POST",
    body: JSON.stringify({ memeIds: [biliOnly.id] }),
  });
  assert.equal(enrichRes.status, 200, `Enrich failed: ${JSON.stringify(enrichRes)}`);
  assert.equal(enrichRes.json.items.length, 1);
  assert.ok(enrichRes.json.items[0].enrichedCard.meaning.includes("B站独有鬼畜新梗"));
  assert.ok(enrichRes.json.items[0].enrichedCard.sampleDialogue.length > 0);
  console.log("[meme-live-sync] Group 6 passed (manual/pinned protection + muted non-resurrection + enrich card)");
  console.log("[meme-live-sync] ALL 7 GROUPS PASSED");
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
  await new Promise((resolve) => mockServer.close(resolve));
  await rm(dir, { recursive: true, force: true }).catch(() => {});
}
