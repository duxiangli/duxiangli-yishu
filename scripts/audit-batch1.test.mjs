/**
 * Batch 1（数据丢失与死锁紧急止血）回归自测：
 * 纯 node:assert + mkdtemp 临时目录，零外网（hub 全部由 fetchImpl 内存桩提供），跑完清理。
 *
 * - B1  后台 SSE activeStreams 泄漏：enqueue 抛错后必须退订并扣减，且 cancel/whenFinished 不重复扣减
 * - B2  AI 补丁锚点未命中：tryMerge 返 null、run.ts 段号路径必须校验锚点、chief-editor 不整段覆写
 * - B3  记忆引擎孤儿锁：error 列名修正后 recoverStaleExtractionLock 真正回收，beginExtraction 可重新拿锁
 * - B4  同步写本地：抓取后本地版本被改 → 中止覆盖、留待下轮（绝不丢稿）
 * - B5  基线 revision 不符（整库恢复/回滚）→ 旧基线与 sync-base 整体失效，差异标冲突不覆盖云端
 * - B6  use-merged 仍有未解决冲突 → 远端冲突段落改写落成副本章，绝不静默丢弃
 * - B7  同一 baselineDir 的 runSyncOnce 串行化
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-audit-batch1-"));
process.env.YANFIELD_DB_PATH = path.join(dir, "yanfield.db");
process.env.YANFIELD_IN_DSH = "0";
delete process.env.YANFIELD_SECRET_KEY;

const baselineDir = dir;
let failed = false;
let closeDatabase;
let closeAllBookMemoryDbs;

/* ------------------------------ 打包 ------------------------------ */

// SSE 只测清理不变量：把与本次无关的重型依赖（api-utils → seed/db、background → agent loop）换成最小桩
const stubApiUtils = path.join(dir, "stub-api-utils.mjs");
fs.writeFileSync(stubApiUtils, "export class ApiError extends Error { constructor(message, status = 400, details) { super(message); this.status = status; this.details = details; } }\n", "utf8");
const stubBackground = path.join(dir, "stub-background.mjs");
fs.writeFileSync(stubBackground, "export function hasActiveBackgroundRuns() { return false }\n", "utf8");

const sseOut = path.join(dir, "sse-bundle.mjs");
await esbuild.build({
  entryPoints: [path.join(root, "src/yanfield/app/api/ai/sse.ts")],
  outfile: sseOut,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  external: ["node:sqlite"],
  alias: { "@": path.join(root, "src/yanfield") },
  plugins: [{
    name: "batch1-stubs",
    setup(build) {
      build.onResolve({ filter: /^@\/lib\/api-utils$/ }, () => ({ path: stubApiUtils }));
      build.onResolve({ filter: /^@\/lib\/ai\/agent\/background$/ }, () => ({ path: stubBackground }));
    },
  }],
  logLevel: "silent",
});

const coreEntry = path.join(dir, "core-entry.ts");
const coreOut = path.join(dir, "core-bundle.mjs");
fs.writeFileSync(coreEntry, [
  `export * as repo from ${JSON.stringify(path.join(root, "src/yanfield/lib/repo.ts"))};`,
  `export * as dbMod from ${JSON.stringify(path.join(root, "src/yanfield/lib/db/index.ts"))};`,
  `export * as engine from ${JSON.stringify(path.join(root, "src/yanfield/lib/sync/engine.ts"))};`,
  `export * as merge from ${JSON.stringify(path.join(root, "src/yanfield/lib/sync/merge.ts"))};`,
  `export * as patchMerge from ${JSON.stringify(path.join(root, "src/yanfield/lib/ai/agent/patch-merge.ts"))};`,
  `export * as chief from ${JSON.stringify(path.join(root, "src/yanfield/lib/ai/agent/v2/chief-editor.ts"))};`,
  `export * as memDb from ${JSON.stringify(path.join(root, "src/yanfield/lib/memory/db.ts"))};`,
  `export * as memSm from ${JSON.stringify(path.join(root, "src/yanfield/lib/memory/state-machine.ts"))};`,
].join("\n"), "utf8");
await esbuild.build({
  entryPoints: [coreEntry],
  outfile: coreOut,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  external: ["node:sqlite"],
  alias: { "@": path.join(root, "src/yanfield") },
  logLevel: "silent",
});

const sse = await import(pathToFileURL(sseOut).href);
const core = await import(pathToFileURL(coreOut).href);
const { repo, dbMod, engine, merge, patchMerge, chief, memDb, memSm } = core;
closeDatabase = dbMod.closeDatabase;
closeAllBookMemoryDbs = memDb.closeAllBookMemoryDbs;

const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

try {
  /* ======================================================================
   * B1：后台 SSE activeStreams 泄漏死锁
   * ==================================================================== */
  {
    let unsubscribeCount = 0;
    let listener = null;
    let resolveFinished;
    const whenFinished = new Promise((resolve) => { resolveFinished = resolve; });
    const entry = {
      key: "bg_batch1",
      runId: "run_batch1",
      snapshot: {},
      finished: false,
      cancelRequested: false,
      whenFinished,
      subscribe(fn) {
        listener = fn;
        return () => { unsubscribeCount += 1; };
      },
    };

    // 让 controller.enqueue 抛错，模拟「控制器已关闭/断流」。
    // 用 ReadableStream 子类 + Proxy 控制器精确注入；同时用最小 Response 桩绕开 undici 的 brand 校验
    //（undici 拒绝自定义 ReadableStream 实例，且会记忆首次创建的 TextEncoder，故都不走全局替换）。
    let enqueueShouldThrow = false;
    const RealReadableStream = globalThis.ReadableStream;
    const RealResponse = globalThis.Response;
    class ProbeReadableStream extends RealReadableStream {
      constructor(source, strategy) {
        super({
          ...source,
          start(controller) {
            const proxy = new Proxy(controller, {
              get(target, prop) {
                if (prop === "enqueue") {
                  return (chunk) => {
                    if (enqueueShouldThrow) throw new Error("controller already closed");
                    return target.enqueue(chunk);
                  };
                }
                const value = target[prop];
                return typeof value === "function" ? value.bind(target) : value;
              },
            });
            source.start(proxy);
          },
        }, strategy);
      }
    }
    globalThis.ReadableStream = ProbeReadableStream;
    globalThis.Response = class { constructor(body, init) { this.body = body; this.headers = init?.headers; } };
    const response = sse.backgroundSseResponse(entry);
    globalThis.ReadableStream = RealReadableStream;
    globalThis.Response = RealResponse;

    assert.equal(sse.hasActiveAiStreams(), true, "start 之后必须计入活跃流");
    assert.equal(unsubscribeCount, 0, "正常订阅期不得提前退订");

    // 关键回归：enqueue 抛错必须走统一释放（退订 + activeStreams--），旧实现只置 closed 导致永久泄漏
    enqueueShouldThrow = true;
    listener({ type: "text", text: "boom" });
    assert.equal(unsubscribeCount, 1, "enqueue 抛错后必须立即退订");
    assert.equal(sse.hasActiveAiStreams(), false, "enqueue 抛错后必须立即扣减 activeStreams");

    // 后续事件不得再次触发释放
    listener({ type: "text", text: "boom-2" });
    assert.equal(unsubscribeCount, 1, "释放必须严格只执行一次");

    // whenFinished 与 cancel 两条路径不得重复扣减
    resolveFinished();
    await whenFinished;
    await sleep(0);
    try { await response.body?.cancel(); } catch { /* 已关闭 */ }
    assert.equal(unsubscribeCount, 1, "whenFinished/cancel 不得重复退订");
    assert.equal(sse.hasActiveAiStreams(), false, "activeStreams 不得被重复扣减成负数或残留");
    console.log("[audit-batch1] B1 passed (SSE leak: unsubscribe + activeStreams-- exactly once)");
  }

  /* ======================================================================
   * B2：AI 补丁按段号命中未校验锚点 → 静默整段覆盖
   * ==================================================================== */
  {
    const target = "第一段：陆沉在漕船上核对账目，雾气渐起。";
    // 合法的整段替换 / 空锚点契约不变
    assert.equal(patchMerge.tryMergePatchIntoParagraph(target, target, "新整段"), "新整段");
    assert.equal(patchMerge.tryMergePatchIntoParagraph(target, "", "新整段"), "新整段");
    // 局部锚点命中：严格保留未命中的前后文
    assert.equal(
      patchMerge.tryMergePatchIntoParagraph(target, "核对账目", "逐页核对账目"),
      "第一段：陆沉在漕船上逐页核对账目，雾气渐起。",
    );
    // 关键回归：锚点未命中必须返回 null，绝不能用 replacementText 整段吃掉原段
    assert.equal(patchMerge.tryMergePatchIntoParagraph(target, "完全不存在的锚点文本", "替换文本"), null);
    assert.equal(
      patchMerge.mergePatchIntoParagraph(target, "完全不存在的锚点文本", "替换文本"),
      target,
      "兼容入口在锚点未命中时必须保留原段",
    );

    // chief-editor：块定位成功但锚点无法真正合入（归一化命中、精确未命中且过短）→ 记为未能定位
    const html = "<p>甲，乙。丙丁</p>";
    const applied = chief.applyPatchesToChapterHtml(html, [
      { paragraphIndex: 1, anchorQuote: "甲乙丙", replacementText: "替换文本", reason: "r" },
    ]);
    assert.equal(applied.blockIndexByPatch[0], -1, "锚点无法合入必须记为未能定位");
    assert.equal(applied.finalBlocks[0], "甲，乙。丙丁", "原段必须原样保留，不得被整段覆写");

    // run.ts：段号路径必须校验锚点真实命中，并改用不静默覆写的 helper
    const runSrc = fs.readFileSync(path.join(root, "src/yanfield/lib/ai/agent/run.ts"), "utf8");
    assert.ok(runSrc.includes("anchorHits(blocks[pIdx], orig)"), "run.ts 段号路径必须校验锚点真实命中");
    assert.ok(runSrc.includes("tryMergePatchIntoParagraph"), "run.ts 必须改用不静默覆写的 helper");
    assert.ok(!runSrc.includes("mergePatchIntoParagraph("), "run.ts 不得再走静默整段覆写的旧入口");
    console.log("[audit-batch1] B2 passed (anchor miss never overwrites the whole paragraph)");
  }

  /* ======================================================================
   * B2b：mergeValue3 数组引用比较 Bug
   * ==================================================================== */
  {
    const base = { tags: ["a", "b"] };
    // 两侧是不同引用但内容相同 → 必须判为同一版本，不得误报字段冲突
    assert.deepEqual(merge.mergeValue3(base.tags, ["a", "b"], ["a", "b"]), { value: ["a", "b"], conflict: false });
    // 本地未改、远端改 → 取远端（字段级三方合并真正生效）
    assert.deepEqual(merge.mergeValue3(["a"], ["a"], ["a", "b"]), { value: ["a", "b"], conflict: false });
    // 两侧都改且相异 → 冲突，保留本地
    assert.deepEqual(merge.mergeValue3(["a"], ["l"], ["r"]), { value: ["l"], conflict: true });
    console.log("[audit-batch1] B2b passed (mergeValue3 structural equality for arrays/objects)");
  }

  /* ======================================================================
   * B3：记忆引擎孤儿锁回收（error 列名修正）
   * ==================================================================== */
  {
    const smSrc = fs.readFileSync(path.join(root, "src/yanfield/lib/memory/state-machine.ts"), "utf8");
    assert.ok(!smSrc.includes("error_message"), "state-machine.ts 不得再写不存在的 error_message 列");
    assert.ok(smSrc.includes('error.code === "CHAPTER_NOT_FOUND"'), "beginExtraction 只允许吞掉章节不存在");

    const memoryDb = memDb.getBookMemoryDb("nov_batch1");
    const staleIso = new Date(Date.now() - 3_600_000).toISOString();
    memoryDb.prepare(`
      INSERT INTO chapters (id, seq_order, volume_no, title, file_path, content_hash, state, locked_by_job_id, updated_at)
      VALUES ('ch1', 1, 1, 'Ch1', 'chapters/ch1.md', 'h1', 'extracting', 'job_stale', ?)
    `).run(staleIso);
    memoryDb.prepare(`
      INSERT INTO extraction_runs (id, chapter_id, content_hash, prompt_version, model, status, started_at)
      VALUES ('run1', 'ch1', 'h1', 'v1', 'mock', 'running', ?)
    `).run(staleIso);

    // 旧实现会因 `no such column: error_message` 抛错，锁永远回收不掉
    const recovered = memSm.recoverStaleExtractionLock(memoryDb, "ch1", 60_000, Date.now());
    assert.equal(recovered, true, "超时孤儿锁必须被回收");
    const run = memoryDb.prepare("SELECT status, error FROM extraction_runs WHERE id = 'run1'").get();
    assert.equal(run.status, "failed");
    assert.equal(run.error, "stale_lock_recovered", "孤儿 run 必须写入 error 列");
    const chapter = memoryDb.prepare("SELECT state, locked_by_job_id FROM chapters WHERE id = 'ch1'").get();
    assert.equal(chapter.state, "dirty");
    assert.equal(chapter.locked_by_job_id, null);

    // 回收后必须能重新拿到锁（否则整条抽取链路永久卡死）
    const granted = memSm.beginExtraction(memoryDb, "ch1", "job_new", { staleTtlMs: 60_000, nowMs: Date.now() });
    assert.equal(granted.seqOrder, 1);
    const locked = memoryDb.prepare("SELECT state, locked_by_job_id FROM chapters WHERE id = 'ch1'").get();
    assert.equal(locked.state, "extracting");
    assert.equal(locked.locked_by_job_id, "job_new");
    console.log("[audit-batch1] B3 passed (stale extraction lock recovered via corrected `error` column)");
  }

  /* ======================================================================
   * 同步夹具：内存 hub（fetchImpl），零外网
   * ==================================================================== */
  repo.createNovel({ id: "nov_t", title: "同步测试书" });
  repo.createChapter("nov_t", { id: "ch_t", title: "第一章", content: "<p>基线正文。</p>" });

  const hubState = {
    remoteContent: "<p>基线正文。</p>",
    onGetChapter: null,
    inflight: 0,
    maxInflight: 0,
    delayMs: 0,
  };

  const jsonRes = (status, body) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  const hubFetchImpl = async (url, init) => {
    hubState.inflight += 1;
    hubState.maxInflight = Math.max(hubState.maxInflight, hubState.inflight);
    try {
      if (hubState.delayMs > 0) await sleep(hubState.delayMs);
      const method = (init?.method ?? "GET").toUpperCase();
      const apiPath = new URL(String(url)).pathname.replace(/^\/yanfield\/api/, "");
      if (apiPath === "/novels" && method === "GET") return jsonRes(200, { items: [{ id: "nov_t" }] });
      if (apiPath === "/novels/nov_t/sync-manifest" && method === "GET") {
        const novel = repo.getNovel("nov_t");
        // 远端镜像本地（除 ch_t 正文由 hubState 控制），保证其余实体恒为 noop/converge
        const chapters = repo.listChapters("nov_t", true).map((chapter) => ({
          id: chapter.id, volumeId: chapter.volumeId, orderIndex: chapter.orderIndex, status: chapter.status,
          title: chapter.title, summary: chapter.summary, notes: chapter.notes, updatedAt: chapter.updatedAt,
          wordCount: chapter.wordCount,
          contentHash: sha256(chapter.id === "ch_t" ? hubState.remoteContent : chapter.content),
        }));
        return jsonRes(200, {
          novel: {
            id: "nov_t", updatedAt: novel.updatedAt, title: novel.title, status: novel.status,
            subtitle: novel.subtitle, author: novel.author, genre: novel.genre, tags: novel.tags,
            synopsis: novel.synopsis, coverKey: novel.coverKey, wordGoal: novel.wordGoal,
            targetChapters: novel.targetChapters, styleGuide: novel.styleGuide, pov: novel.pov,
            forbiddenWords: novel.forbiddenWords,
          },
          volumes: [],
          chapters,
        });
      }
      if (apiPath === "/chapters" && method === "POST") {
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        return jsonRes(201, { id: body.id, updatedAt: new Date().toISOString() });
      }
      const chapterMatch = apiPath.match(/^\/chapters\/([^/]+)$/);
      if (chapterMatch) {
        const chapter = repo.getChapter(decodeURIComponent(chapterMatch[1]));
        if (!chapter) return jsonRes(404, { error: "not found" });
        if (method === "PATCH") return jsonRes(200, { ...chapter, updatedAt: new Date().toISOString() });
        if (method === "GET") {
          const body = {
            ...chapter,
            content: chapter.id === "ch_t" ? hubState.remoteContent : chapter.content,
          };
          // 钩子：在「已读本地快照」与「写回本地」之间制造作者并发落笔
          if (chapter.id === "ch_t" && hubState.onGetChapter) {
            const hook = hubState.onGetChapter;
            hubState.onGetChapter = null;
            hook();
          }
          return jsonRes(200, body);
        }
      }
      return jsonRes(404, { error: `unhandled ${method} ${apiPath}` });
    } finally {
      hubState.inflight -= 1;
    }
  };

  const syncOpts = {
    hubUrl: "http://127.0.0.1:59999",
    token: "audit-batch1-token",
    baselineDir,
    novelIds: ["nov_t"],
    fetchImpl: hubFetchImpl,
  };

  // 首轮：本地与远端一致 → converge，基线落盘并写入 workspaceRevision
  {
    const report = await engine.runSyncOnce(syncOpts);
    assert.equal(report.ok, true, JSON.stringify(report.errors));
    const state = JSON.parse(fs.readFileSync(path.join(baselineDir, "sync-state.json"), "utf8"));
    assert.ok(state.entries["chapter:ch_t"], "首轮必须建立章基线");
    assert.equal(state.workspaceRevision, dbMod.getWorkspaceRevision(), "基线必须记录工作区修订号");
    console.log("[audit-batch1] sync fixture ready (baseline + workspaceRevision persisted)");
  }

  /* ======================================================================
   * B4：并发丢稿 —— 抓取后本地版本已变，写回必须中止
   * ==================================================================== */
  {
    hubState.remoteContent = "<p>远端新正文。</p>";
    const baseBefore = JSON.parse(fs.readFileSync(path.join(baselineDir, "sync-state.json"), "utf8"));
    hubState.onGetChapter = () => {
      // 作者在同步途中落笔
      repo.updateChapter("ch_t", { content: "<p>作者刚写的正文。</p>" });
    };
    const report = await engine.runSyncOnce(syncOpts);
    assert.equal(repo.getChapter("ch_t").content, "<p>作者刚写的正文。</p>", "并发落笔绝不能被远端覆盖");
    assert.equal(report.pulled, 0, "版本不符必须中止本次拉取覆盖");
    assert.equal(report.errors.length, 0, "中止覆盖不是错误，留待下轮重新裁决");
    const baseAfter = JSON.parse(fs.readFileSync(path.join(baselineDir, "sync-state.json"), "utf8"));
    assert.equal(
      baseAfter.entries["chapter:ch_t"].hash,
      baseBefore.entries["chapter:ch_t"].hash,
      "中止覆盖时不得推进章基线",
    );
    console.log("[audit-batch1] B4 passed (local version mismatch aborts overwrite, no data loss)");
  }

  /* ======================================================================
   * B5：恢复/回滚后基线失效
   * ==================================================================== */
  {
    assert.equal(fs.existsSync(path.join(baselineDir, "sync-base")), true, "前置：必须存在正文基线缓存");
    // 模拟整库恢复/回滚 bump 了工作区修订号
    const bumped = dbMod.bumpWorkspaceRevision();
    const report = await engine.runSyncOnce(syncOpts);
    assert.ok(report.conflicts.length >= 1, "基线失效后一切差异必须标为冲突");
    assert.equal(report.conflicts[0].decision, "conflict");
    assert.equal(repo.getChapter("ch_t").content, "<p>作者刚写的正文。</p>", "本地绝不能被覆盖");
    assert.equal(fs.existsSync(path.join(baselineDir, "sync-base")), false, "旧 sync-base 必须整体清空");
    const state = JSON.parse(fs.readFileSync(path.join(baselineDir, "sync-state.json"), "utf8"));
    assert.equal(state.entries["chapter:ch_t"], undefined, "旧章基线必须失效");
    assert.equal(state.workspaceRevision, bumped, "新基线必须记录当前工作区修订号");
    console.log("[audit-batch1] B5 passed (workspace revision mismatch invalidates baseline + sync-base)");
  }

  /* ======================================================================
   * B6：use-merged 不得静默丢弃远端冲突段落改写
   * ==================================================================== */
  {
    repo.createChapter("nov_t", { id: "ch_m", title: "合并章", content: "<p>A-L</p><p>B</p>" });
    const struct = JSON.stringify(["合并章", 0, "draft", null, "", ""]);
    const artifact = {
      key: "chapter:ch_m",
      kind: "chapter",
      id: "ch_m",
      novelId: "nov_t",
      decision: "conflict",
      at: new Date().toISOString(),
      base: { updatedAt: "2026-01-01T00:00:00.000Z", hash: sha256("<p>A</p><p>B</p>"), struct, content: "<p>A</p><p>B</p>" },
      local: { updatedAt: "2026-01-01T00:00:01.000Z", hash: sha256("<p>A-L</p><p>B</p>"), struct, content: "<p>A-L</p><p>B</p>" },
      remote: { updatedAt: "2026-01-01T00:00:02.000Z", hash: sha256("<p>A-R</p><p>B</p>"), struct, content: "<p>A-R</p><p>B</p>" },
      mergePreview: "<p>A-L</p><p>B</p>",
      mergeConflicts: [{ type: "paragraph", index: 0, base: "<p>A</p>", local: "<p>A-L</p>", remote: "<p>A-R</p>" }],
    };
    const conflictsDir = path.join(baselineDir, "conflicts");
    fs.mkdirSync(conflictsDir, { recursive: true });
    const file = "chapter-ch_m-batch1.json";
    fs.writeFileSync(path.join(conflictsDir, file), JSON.stringify(artifact, null, 2), "utf8");

    const resolved = await engine.resolveSyncConflict({ baselineDir, file, action: "use-merged" });
    assert.equal(resolved.ok, true, JSON.stringify(resolved));
    assert.ok(resolved.preservedRemoteCopyId, "仍有未解决冲突时必须报告保底副本章");
    assert.equal(repo.getChapter("ch_m").content, artifact.mergePreview, "原件必须写入合并预览");
    const copies = repo.listChapters("nov_t", true).filter((c) => c.title.startsWith("冲突副本"));
    assert.equal(copies.length, 1, "远端冲突段落改写必须落成副本章保底");
    assert.equal(copies[0].content, artifact.remote.content, "副本必须完整保留远端正文");
    assert.equal(fs.existsSync(path.join(conflictsDir, file)), false, "解决后工件必须删除");
    console.log("[audit-batch1] B6 passed (use-merged preserves remote conflict rewrite as a copy chapter)");
  }

  /* ======================================================================
   * B7：同一 baselineDir 的同步轮次串行化
   * ==================================================================== */
  {
    hubState.delayMs = 15;
    hubState.maxInflight = 0;
    const [first, second] = await Promise.all([
      engine.runSyncOnce(syncOpts),
      engine.runSyncOnce(syncOpts),
    ]);
    hubState.delayMs = 0;
    assert.equal(first.ok, true, JSON.stringify(first.errors));
    assert.equal(second.ok, true, JSON.stringify(second.errors));
    assert.equal(hubState.maxInflight, 1, "同一 baselineDir 的同步轮次必须串行，不得交错读写基线");
    console.log("[audit-batch1] B7 passed (runSyncOnce serialized per baselineDir)");
  }

  console.log("[audit-batch1] ALL GROUPS PASSED");
} catch (error) {
  failed = true;
  console.error("[audit-batch1] FAILED:", error);
} finally {
  try { closeAllBookMemoryDbs?.(); } catch { /* best effort */ }
  try { closeDatabase?.(); } catch { /* best effort */ }
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
  delete process.env.YANFIELD_DB_PATH;
  delete process.env.YANFIELD_IN_DSH;
}
process.exitCode = failed ? 1 : 0;
