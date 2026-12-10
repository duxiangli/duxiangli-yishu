/**
 * AI 诊断增强第一期确定性回归测试（全本地 127.0.0.1 Mock Server，0 真实外网，不动用户主库）：
 * - Group 1: 脏档案串号/过期/缺失复现（第4章《第四章 一碗稠粥买三条命》被档案标成第2章且正文更新更晚 -> 检出 MISMATCH + STALE + 硬指令，以及前章 MISSING 与 memory.db 脏态）
 * - Group 2: 表层预扫与题材感知（高频加重副词 [Pxx]、古风/历史检出现代词 + 复核提示、现代都市自动静默 0 误报、总长严格 <= 1000 字且保底硬指令）
 * - Group 3: 归因解析与「按诊断修改正文」分流隔离（4 类混合报告仅带入 [正文硬伤] + 隔离指令、0 条正文硬伤识别、无标签旧报告平滑回退）
 * - Group 4: 端到端上下文注入与技能隔离（continuity_auditor 请求含 [前置体检单] + 4 类归因 + 双边 [Pxx] 铁证；scene_writer 绝不注入 [前置体检单]）
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-audit-preflight-"));
const dbPath = path.join(tmpDir, "yanfield.db");

process.env.YANFIELD_DB_PATH = dbPath;
process.env.YANFIELD_DATA_DIR = tmpDir;
process.env.YANFIELD_ALLOW_LOCAL_AI_FOR_TEST = "1";

const capturedRequests = [];

function sendOaiSse(res, content) {
  res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
  res.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`);
  res.write("data: [DONE]\n\n");
  res.end();
}

const mockServer = http.createServer((req, res) => {
  const url = new URL(req.url || "/", "http://127.0.0.1");
  let rawBody = "";
  req.on("data", (chunk) => {
    rawBody += String(chunk);
  });
  req.on("end", () => {
    if (!url.pathname.endsWith("/v1/chat/completions")) {
      res.writeHead(404);
      res.end();
      return;
    }
    const body = rawBody ? JSON.parse(rawBody) : {};
    capturedRequests.push(body);
    sendOaiSse(
      res,
      "一、优先修改清单\n1. [档案串号/过期] 档案序号与真实第四章不符。\n【定位】档案与真实第4章不符。\n【改法】仅提交记忆补丁修正档案，不改动正文。\n\n二、简要核验结论\n时间线与当前章正文自洽。",
    );
  });
});

async function buildTestBundle() {
  const entryPath = path.join(tmpDir, "entry.ts");
  const outPath = path.join(tmpDir, "bundle.mjs");
  fs.writeFileSync(
    entryPath,
    `
export * as dbMod from ${JSON.stringify(path.join(root, "src/yanfield/lib/db/index.ts"))};
export * as repo from ${JSON.stringify(path.join(root, "src/yanfield/lib/repo.ts"))};
export * as memDb from ${JSON.stringify(path.join(root, "src/yanfield/lib/memory/db.ts"))};
export * as preflightMod from ${JSON.stringify(path.join(root, "src/yanfield/lib/ai/agent/audit-preflight.ts"))};
export * as attributionMod from ${JSON.stringify(path.join(root, "src/yanfield/lib/ai/agent/audit-attribution.ts"))};
export * as skillsMod from ${JSON.stringify(path.join(root, "src/yanfield/lib/ai/agent/v2/skills.ts"))};
export * as agentRunMod from ${JSON.stringify(path.join(root, "src/yanfield/lib/ai/agent/run.ts"))};
export * as aiProfilesStore from ${JSON.stringify(path.join(root, "src/yanfield/lib/ai/providers/store.ts"))};
`,
    "utf8",
  );
  await esbuild.build({
    entryPoints: [entryPath],
    outfile: outPath,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    external: ["node:sqlite"],
    alias: { "@": path.join(root, "src/yanfield") },
    logLevel: "silent",
  });
  return import(pathToFileURL(outPath).href);
}

let mod = null;

try {
  await new Promise((resolve) => mockServer.listen(0, "127.0.0.1", resolve));
  const { port } = mockServer.address();
  const baseUrl = `http://127.0.0.1:${port}/v1`;

  mod = await buildTestBundle();
  const { dbMod, repo, memDb, preflightMod, attributionMod, skillsMod, agentRunMod, aiProfilesStore } = mod;

  // 确认数据库 schema 未被修改（保持 SCHEMA_VERSION = 19）
  const userVer = dbMod.getDb().prepare("PRAGMA user_version").get().user_version;
  assert.equal(userVer, 19, "数据库 SCHEMA_VERSION / user_version 必须保持 19 不变");

  // ==========================================================================
  // Group 1: 脏档案串号 & 过期 & 缺失复现（真实 SQLite + memory.db）
  // ==========================================================================
  const novel = repo.createNovel({
    title: "漕帮暗录",
    genre: "历史架空",
    tags: ["晚明", "漕运", "权谋"],
    synopsis: "晚明大运河漕帮少年在寒冬中求生。",
    styleGuide: "严禁现代词汇，保持晚明写实口吻。",
  });
  repo.saveNovelOutline(novel.id, {
    premise: "晚明运河码头，主角以一碗稠粥换三条性命",
    theme: "乱世求生",
    tone: "写实古风",
    worldRules: ["严禁使用现代工业与互联网词汇", "运河冬夜结冰不可行大船"],
  });

  const ch1 = repo.createChapter(novel.id, { title: "第一章 码头寒夜", content: "<p>大雪封河，灶膛只剩一点余烬。</p>" });
  const ch2 = repo.createChapter(novel.id, { title: "第二章 残破渡口", content: "<p>渡口木桩结着厚冰。</p>" });
  const ch3 = repo.createChapter(novel.id, { title: "第三章 盐引风波", content: "<p>老掌柜把盐引锁进铁箱，并未分粥。</p>" });
  const ch4Content = [
    "<p>天色未明，陆沉端起瓷碗，竟然发现碗底沉着半块碎银。</p>",
    "<p>旁边的老舵工死死盯着他，指节发白，硬生生咽下了到嘴边的话。</p>",
    "<p>陆沉心里盘算着这笔买卖的底层逻辑，大概率五分钟内就会有人来掀棚子，这逻辑说不通。</p>",
    "<p>寒风卷过搭板，远处灯笼晃了两下，又竟然悄无声息地灭了。</p>",
  ].join("");
  const ch4 = repo.createChapter(novel.id, {
    title: "第四章 一碗稠粥买三条命",
    content: ch4Content,
  });

  // 制造典型串号 + 过期脏档案：真实第 4 章，却在 story_archives 里被错标成第 2 章且更新时间明显滞后
  const dirtyArchive = repo.upsertArchive({
    novelId: novel.id,
    chapterId: ch4.id,
    chapterTitle: "第四章 一碗稠粥买三条命",
    chapterSummary: "第2章《第四章 一碗稠粥买三条命》：陆沉在码头分粥救下三人。",
    keyEvents: ["分粥救人"],
    status: "fresh",
  });
  const db = dbMod.getDb();
  db.prepare("UPDATE story_archives SET order_index = 2, updated_at = '2026-01-01T00:00:00.000Z' WHERE id = ?").run(
    dirtyArchive.id,
  );
  db.prepare("UPDATE chapters SET updated_at = '2026-01-01T02:00:00.000Z' WHERE id = ?").run(ch4.id);

  // 同时验证 memory.db 中存在 dirty / 串号章节记录时也能只读检出
  const mdb = memDb.getBookMemoryDb(novel.id);
  mdb
    .prepare(
      `INSERT INTO chapters (id, seq_order, volume_no, title, file_path, content_hash, word_count, state, updated_at)
       VALUES (?, ?, 1, ?, ?, 'h1', 120, 'dirty', '2026-01-01T00:00:00.000Z')`,
    )
    .run(ch2.id, 9, "第九章 错位旧标题", "chapters/009.md");

  const preflight1 = preflightMod.buildAuditPreflightBlock({
    novelId: novel.id,
    chapterId: ch4.id,
  });
  assert.ok(preflight1.text.startsWith(preflightMod.AUDIT_PREFLIGHT_MARKER), "体检单必须以 [前置体检单] 开头");
  assert.equal(preflight1.hasDirtyArchive, true, "必须识别存在脏档案");
  const archFinding = preflight1.findings.find((f) => f.archiveId === dirtyArchive.id);
  assert.ok(archFinding, "必须定位到具体的脏 story_archive");
  assert.ok(archFinding.tags.includes("MISMATCH"), "第4章被标成第2章必须检出 MISMATCH");
  assert.ok(archFinding.tags.includes("STALE"), "正文更新时间晚于档案必须检出 STALE");
  assert.ok(preflight1.text.includes("MISMATCH"), "输出文本必须显式标出 MISMATCH");
  assert.ok(preflight1.text.includes("STALE"), "输出文本必须显式标出 STALE");
  assert.ok(preflight1.text.includes(dirtyArchive.id), "输出文本必须列出涉及的 archiveId");
  assert.ok(preflight1.text.includes(ch4.id), "输出文本必须列出涉及的 chapterId");
  assert.ok(
    preflight1.text.includes(preflightMod.AUDIT_DIRTY_ARCHIVE_DIRECTIVE),
    "命中 MISMATCH/STALE 时必须输出禁止据此报正文硬伤的硬指令",
  );
  const missingPrev = preflight1.findings.find((f) => f.tags.includes("MISSING") && f.chapterId === ch3.id);
  assert.ok(missingPrev, "紧邻前章（第3章）无档案且无已核验记忆时必须检出 MISSING");
  const memFinding = preflight1.findings.find((f) => f.source === "memory_db" && f.chapterId === ch2.id);
  assert.ok(
    memFinding && memFinding.tags.includes("MISMATCH") && memFinding.tags.includes("STALE"),
    "memory.db 中串号且 dirty 的章节记录也必须被只读检出",
  );
  assert.ok(
    preflight1.text.length <= preflightMod.HARD_AUDIT_PREFLIGHT_MAX_CHARS,
    `体检单长度 ${preflight1.text.length} 不得超过 1000 字上限`,
  );
  console.log("[ai-audit-preflight] Group 1 passed (MISMATCH + STALE + MISSING + directive + memory.db)");

  // ==========================================================================
  // Group 2: 表层预扫 & 题材感知 & 长度预算
  // ==========================================================================
  // 2a) 古风/历史题材：命中加重副词 [Pxx] 与现代词 + 复核提示，且不重复把「硬生生」记成「生生」、不把「底层逻辑」重复记成「逻辑」
  assert.equal(preflight1.surface.historicalMode, true, "晚明历史题材必须开启现代词违和预扫");
  const jingran = preflight1.surface.emphaticHits.find((h) => h.term === "竟然");
  assert.deepEqual(jingran?.paragraphs, [1, 4], "「竟然」必须准确定位到 [P1] 与 [P4]");
  const yingsheng = preflight1.surface.emphaticHits.find((h) => h.term === "硬生生");
  assert.deepEqual(yingsheng?.paragraphs, [2], "「硬生生」必须定位到 [P2]");
  const shengsheng = preflight1.surface.emphaticHits.find((h) => h.term === "生生");
  assert.equal(shengsheng, undefined, "命中「硬生生」时不得重复误记为「生生」");
  assert.ok(
    preflight1.surface.anachronismHits.some((h) => h.term === "底层逻辑" && h.paragraphs.includes(3)),
    "古风题材必须检出 [P3] 的「底层逻辑」",
  );
  assert.ok(
    preflight1.surface.anachronismHits.some((h) => h.term === "逻辑" && h.paragraphs.includes(3)),
    "古风题材必须检出 [P3] 独立的「逻辑」",
  );
  assert.ok(
    preflight1.surface.anachronismHits.some((h) => h.term === "分钟" && h.paragraphs.includes(3)),
    "古风题材必须检出 [P3] 的「分钟」",
  );
  assert.ok(
    preflight1.text.includes(preflightMod.AUDIT_ANACHRONISM_DISCLAIMER),
    "现代词提示必须附带结合语境复核、穿越者独白勿误判提示",
  );

  // 2b) 现代都市题材：同样正文含「逻辑」「分钟」，现代词预扫必须自动静默（0 误报）
  const urbanResult = preflightMod.buildAuditPreflightFromData({
    novel: {
      title: "写字楼浮沉录",
      genre: "现代都市",
      tags: ["职场", "商战"],
      synopsis: "互联网产品经理在现代都市写字楼的职场打拼。",
      styleGuide: "明快口语，真实都市节奏。",
      forbiddenWords: [],
    },
    outline: {
      premise: "现代都市产品经理五分钟完成方案复盘",
      theme: "成长",
      tone: "现代现实",
      mainPlot: "创业与竞争",
      ending: "独立创业",
      subplots: [],
      worldRules: ["真实北京现代写字楼背景"],
    },
    chapters: [{ id: "ch_u1", seq: 1, title: "第1章 周一例会", updatedAt: "2026-01-01T00:00:00.000Z" }],
    currentChapterId: "ch_u1",
    currentChapterContent: ch4Content,
    archives: [],
  });
  assert.equal(urbanResult.surface.historicalMode, false, "现代都市作品必须关闭现代词违和预扫");
  assert.equal(urbanResult.surface.anachronismHits.length, 0, "现代都市作品现代词预扫必须 0 误报");
  assert.ok(!urbanResult.text.includes("疑似现代词"), "现代都市体检单不得出现现代词告警");
  assert.ok(urbanResult.surface.emphaticHits.length > 0, "现代都市仍保留高频加重副词预扫");

  // 2c) 高密度超长章节 + 大量脏档案：严格受 <= 1000 字硬顶约束，且单高频词最多列出 8 个代表段落、必保硬指令
  const denseParagraphs = Array.from({ length: 24 }, (_, idx) =>
    `<p>第${idx + 1}段：他竟然死死攥住袖口，狠狠拍案，重重叹息，硬生生压下怒火，浑身一震，倒吸一口凉气，指节发白，喉结滚动，扯了扯嘴角，还盘算逻辑、效率、流程、反馈、分钟、秒钟、赋能、闭环、复盘、抓手、内卷、破防。</p>`,
  ).join("");
  const manyDirtyArchives = Array.from({ length: 12 }, (_, idx) => ({
    id: `arch_dirty_${idx + 1}`,
    novelId: novel.id,
    chapterId: ch4.id,
    chapterTitle: `第${idx + 10}章 错乱标题${idx + 1}`,
    orderIndex: idx + 10,
    chapterSummary: `第${idx + 10}章摘要错乱内容`,
    keyEvents: [],
    characterChanges: [],
    foreshadowUpdates: [],
    status: "stale",
    sourceWordCount: 1000,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  }));
  const capped = preflightMod.buildAuditPreflightFromData({
    novel,
    outline: repo.getNovelOutline(novel.id),
    chapters: [{ id: ch4.id, seq: 4, title: ch4.title, updatedAt: "2026-01-02T00:00:00.000Z" }],
    currentChapterId: ch4.id,
    currentChapterContent: denseParagraphs,
    archives: manyDirtyArchives,
  });
  assert.ok(
    capped.text.length <= preflightMod.HARD_AUDIT_PREFLIGHT_MAX_CHARS,
    `高密度压测下体检单长度 ${capped.text.length} 必须严格 <= 1000 字`,
  );
  assert.ok(
    capped.text.includes(preflightMod.AUDIT_DIRTY_ARCHIVE_DIRECTIVE),
    "即使触发长度截断也必须完整保留脏档案硬指令",
  );
  assert.ok(!capped.text.includes("[P9]"), "单高频词最多展示 8 个代表段落，不得展开到 [P9]");
  console.log("[ai-audit-preflight] Group 2 passed (surface prescan + genre gating + <=1000 budget cap)");

  // ==========================================================================
  // Group 3: 归因解析与「按诊断修改正文」分流隔离
  // ==========================================================================
  const mixedReport = `一、优先修改清单

1. [error] [正文硬伤] 碗里碎银重量与前文铁称读数冲突
【定位】当前章 [P1]「碗底沉着半块碎银」与第2章 [P8]「碎银早已典当换米」冲突。
【改法】改为「碗底沉着半枚铜钱」，保持物证自洽。

2. [warn] [档案串号/过期] arch_xxx 错把第4章记为第2章
【定位】档案 arch_xxx 摘要头标为第2章，与真实第4章《一碗稠粥买三条命》不符。
【改法】仅提交 propose_memory_patch 刷新该档案，不改当前章正文。

3. [warn] [前章遗留矛盾] 盐引数量与第3章未对齐
【定位】当前章 [P3]「三张盐引」与第3章 [P6]「两张盐引」不一致。
【改法】请作者拍板是以第3章为准还是以第4章为准。

4. [info] [疑点待拍板] 「底层逻辑」疑似穿越者内心独白
【定位】当前章 [P3]「心里盘算着这笔买卖的底层逻辑」。
【改法】若为主角现代魂内心戏可保留，否则改为「门道」。

5. [warn] [正文硬伤] 称谓笔误把「搭板」写成「跳板」
【定位】当前章 [P4]「寒风卷过跳板」与第3章 [P11]「搭板」不统一。
【改法】统一改为「搭板」。

二、简要核验结论
时间线总体连贯，仅上述两处正文硬伤待修。`;

  const parsedMixed = attributionMod.parseAuditAttribution(mixedReport);
  assert.equal(parsedMixed.hasStructuredTags, true);
  assert.deepEqual(parsedMixed.counts, {
    proseDefect: 2,
    archiveIssue: 1,
    priorChapterConflict: 1,
    openQuestion: 1,
    total: 5,
  });

  const routedMixed = attributionMod.buildAuditPatchOnlyScenePack(mixedReport, "【改稿纪律】测试纪律");
  assert.equal(routedMixed.noProseDefects, false);
  assert.ok(routedMixed.scenePackText.includes("碗里碎银重量与前文铁称读数冲突"), "必须带入第 1 条 [正文硬伤]");
  assert.ok(routedMixed.scenePackText.includes("称谓笔误把「搭板」写成「跳板」"), "必须带入第 2 条 [正文硬伤]");
  assert.ok(
    routedMixed.scenePackText.includes(attributionMod.AUDIT_PATCH_ONLY_ISOLATION_DIRECTIVE),
    "必须附带对非正文硬伤类的隔离指令",
  );
  assert.ok(
    !routedMixed.scenePackText.includes("arch_xxx 错把第4章记为第2章"),
    "[档案串号/过期] 条目内容不得混入正文待修改清单",
  );
  assert.ok(
    !routedMixed.scenePackText.includes("盐引数量与第3章未对齐"),
    "[前章遗留矛盾] 条目内容不得未经拍板混入正文待修改清单",
  );
  assert.ok(
    !routedMixed.scenePackText.includes("疑似穿越者内心独白"),
    "[疑点待拍板] 条目内容不得未经拍板混入正文待修改清单",
  );

  // 0 条 [正文硬伤] 报告
  const zeroProseReport = `一、优先修改清单
1. [档案串号/过期] arch_dirty 序号错乱，正文无误。
【定位】arch_dirty 指向 ch4 但标成第2章。
【改法】只更新档案，不动正文。
2. [疑点待拍板] 主角内心现代词是否刻意保留。
【定位】当前章 [P3]「底层逻辑」。
【改法】请作者确认。`;
  const routedZero = attributionMod.buildAuditPatchOnlyScenePack(zeroProseReport, "【改稿纪律】测试纪律");
  assert.equal(routedZero.summary.hasStructuredTags, true);
  assert.equal(routedZero.summary.counts.proseDefect, 0);
  assert.equal(routedZero.noProseDefects, true, "0 条 [正文硬伤] 时必须正确标记 noProseDefects=true");
  assert.ok(routedZero.scenePackText.includes("本次诊断未发现 [正文硬伤]"), "0 硬伤载荷必须明示无正文硬伤");
  assert.ok(routedZero.scenePackText.includes(attributionMod.AUDIT_PATCH_ONLY_ISOLATION_DIRECTIVE));

  // 旧格式无标签报告：平滑兼容
  const legacyReport = `一、优先修改清单\n1. 【定位】吃水深度与浅滩不符。【改法】调浅吃水。`;
  const routedLegacy = attributionMod.buildAuditPatchOnlyScenePack(legacyReport, "【改稿纪律】测试纪律");
  assert.equal(routedLegacy.summary.hasStructuredTags, false);
  assert.equal(routedLegacy.noProseDefects, false);
  assert.ok(routedLegacy.scenePackText.includes("吃水深度与浅滩不符"), "旧格式无标签报告必须平滑保留完整内容");
  console.log("[ai-audit-preflight] Group 3 passed (4-tag parsing + patchOnly isolation + 0-defect + legacy fallback)");

  // ==========================================================================
  // Group 4: 端到端上下文注入与技能隔离（continuity_auditor vs scene_writer）
  // ==========================================================================
  const profState = await aiProfilesStore.createAiProfile({
    name: "Audit Preflight Mock",
    protocol: "openai_chat",
    baseUrl,
    model: "mock-auditor",
    contextWindow: 128000,
    maxOutputTokens: 4096,
    capabilities: {
      streaming: true,
      structuredOutput: "json_object",
      promptCaching: "implicit_prefix",
      reasoning: false,
      vision: false,
    },
    allowLocalhost: true,
    apiKey: "test-key",
    setAsDefault: true,
  });
  const profileId = profState.profiles[0].id;
  assert.ok(profileId, "mock profile 创建成功");

  // 4a) continuity_auditor 请求必须包含 [前置体检单]、4 类归因标签与双边 [Pxx] 铁证要求
  capturedRequests.length = 0;
  for await (const _ev of agentRunMod.runAgent({
    novelId: novel.id,
    chapterId: ch4.id,
    skill: "continuity_auditor",
    message: "请审计当前第4章的逻辑与设定一致性。",
    modelSelection: profileId,
  })) {
    // consume stream
  }
  assert.ok(capturedRequests.length >= 1, "continuity_auditor 必须向 mock server 发出至少 1 次请求");
  const auditSystemPrompt = capturedRequests[0].messages
    .filter((m) => m.role === "system")
    .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
    .join("\n");

  assert.ok(auditSystemPrompt.includes(preflightMod.AUDIT_PREFLIGHT_MARKER), "continuity_auditor 请求必须注入 [前置体检单]");
  assert.ok(auditSystemPrompt.includes("MISMATCH"), "continuity_auditor 请求中的体检单必须含 MISMATCH");
  assert.ok(auditSystemPrompt.includes("STALE"), "continuity_auditor 请求中的体检单必须含 STALE");
  assert.ok(auditSystemPrompt.includes(preflightMod.AUDIT_DIRTY_ARCHIVE_DIRECTIVE), "必须注入脏档案硬指令");
  for (const tag of ["[正文硬伤]", "[档案串号/过期]", "[前章遗留矛盾]", "[疑点待拍板]"]) {
    assert.ok(auditSystemPrompt.includes(tag), `continuity_auditor system prompt 必须包含归因标签 ${tag}`);
  }
  assert.ok(auditSystemPrompt.includes("双边铁证门槛"), "continuity_auditor 必须包含双边铁证门槛规则");
  assert.ok(auditSystemPrompt.includes("[Pxx]"), "continuity_auditor 必须包含 [Pxx] 双边定位锚点要求");
  assert.ok(
    skillsMod.getAgentSkill("continuity_auditor").readOnly === true,
    "continuity_auditor 必须保持严格只读",
  );

  // 4b) scene_writer 普通续写请求绝不注入 [前置体检单]
  capturedRequests.length = 0;
  for await (const _ev of agentRunMod.runAgent({
    novelId: novel.id,
    chapterId: ch4.id,
    skill: "scene_writer",
    message: "接着写两段夜色中的码头动静。",
    modelSelection: profileId,
    enableCritic: false,
  })) {
    // consume stream
  }
  assert.ok(capturedRequests.length >= 1, "scene_writer 必须发出至少 1 次请求");
  const writerSystemPrompt = capturedRequests[0].messages
    .filter((m) => m.role === "system")
    .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
    .join("\n");
  assert.ok(
    !writerSystemPrompt.includes(preflightMod.AUDIT_PREFLIGHT_MARKER),
    "普通写作技能 scene_writer 绝不得被注入 [前置体检单]",
  );
  console.log("[ai-audit-preflight] Group 4 passed (end-to-end context injection & skill isolation)");
  console.log("[ai-audit-preflight] ALL 4 GROUPS PASSED");
} finally {
  try {
    mod?.memDb?.closeAllBookMemoryDbs?.();
  } catch {
    /* ignore */
  }
  try {
    mod?.dbMod?.closeDb?.();
  } catch {
    /* ignore */
  }
  await new Promise((resolve) => mockServer.close(resolve));
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    /* ignore Windows file lock cleanup race */
  }
}
