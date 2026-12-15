/**
 * 洁净室 Phase CR-3c-2 契约测试（test-first）：锁定 Agent 四大核心编排引擎。
 *
 * E1 workspace.ts：目录/搜索/分页读取/未保存草稿优先/可见性过滤/上下文开关
 * E2 store.ts：run 持久化与接替、链接标题回填、待审章纲、实体读写与可见性、
 *    propose/proposeDelete/validateLinks、applyChanges → undoChanges 闭环（含锁金句拦截）
 * E3 loop.ts：toolError 分类、runTools 多轮工具调用、失败 retryable 降级、步数上限、AbortSignal 中断
 * E4 run.ts：不可信数据边界导出、demo 模式事件流与持久化、600ms 节流 + finally 终态落盘、
 *    未命中锚点补丁不静默覆盖整段（merged === false）
 *
 * 纯 node:assert + 隔离临时目录 + 回环 mock server，零外网。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";
import { z } from "zod";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const abs = (rel) => path.join(root, rel);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-cr3c2-"));
const dbPath = path.join(dir, "yanfield.db");

process.env.YANFIELD_DB_PATH = dbPath;
process.env.YANFIELD_DATA_DIR = dir;
process.env.YANFIELD_IN_DSH = "0";
process.env.YANFIELD_ALLOW_LOCAL_AI_FOR_TEST = "1";
delete process.env.YANFIELD_SECRET_KEY;
delete process.env.DEEPSEEK_API_KEY;

/* ------------------------------ 打包 ------------------------------ */

const bundle = path.join(dir, "cr3c2.mjs");
const entry = path.join(dir, "entry.ts");
const modules = [
  ["workspaceMod", "src/yanfield/lib/ai/agent/workspace.ts"],
  ["loopMod", "src/yanfield/lib/ai/agent/loop.ts"],
  ["storeMod", "src/yanfield/lib/ai/agent/store.ts"],
  ["runMod", "src/yanfield/lib/ai/agent/run.ts"],
  ["repo", "src/yanfield/lib/repo.ts"],
  ["db", "src/yanfield/lib/db/index.ts"],
  ["locksRepo", "src/yanfield/lib/locks/repo.ts"],
  ["apiUtils", "src/yanfield/lib/api-utils.ts"],
  ["providerStore", "src/yanfield/lib/ai/providers/store.ts"],
];
fs.writeFileSync(
  entry,
  modules.map(([name, rel]) => `export * as ${name} from ${JSON.stringify(abs(rel))};`).join("\n"),
  "utf8",
);

await esbuild.build({
  entryPoints: [entry],
  outfile: bundle,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  external: ["node:sqlite"],
  alias: {
    "@": abs("src/yanfield"),
    "next/server": abs("src/shims/next-server.ts"),
  },
  banner: { js: "import { createRequire as __yfCreateRequire } from \"node:module\"; const require = __yfCreateRequire(import.meta.url);" },
  logLevel: "silent",
});

const mod = await import(pathToFileURL(bundle).href);
const { workspaceMod, loopMod, storeMod, runMod, repo, db, locksRepo, apiUtils, providerStore } = mod;

const iso = () => new Date().toISOString();
function makeRun(novelId, chapterId = null, extra = {}) {
  const stamp = iso();
  return {
    id: `run_${Math.random().toString(36).slice(2, 10)}`,
    novelId,
    chapterId,
    request: "契约测试",
    status: "ready",
    summary: "",
    error: "",
    steps: [],
    changes: [],
    references: [],
    usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0, latencyMs: 0 },
    model: "demo-model",
    provider: "demo",
    preview: "",
    createdAt: stamp,
    updatedAt: stamp,
    ...extra,
  };
}
function contextConfig(overrides = {}) {
  return {
    includeNovelOutline: true,
    includeVolumeOutline: true,
    includeChapterBlueprint: true,
    includeChapterSummaries: 0,
    chapterSummaryMode: "summary",
    includeArchives: true,
    archiveDepth: 1,
    includeCharacters: true,
    characterDetail: "standard",
    includeWorld: true,
    includeForeshadows: true,
    includeStyleGuide: false,
    includeSelection: true,
    customInstruction: "",
    contextBudget: 0,
    maxTokens: 0,
    ...overrides,
  };
}
function listen(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}
function sendSse(res, chunks) {
  res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
  for (const chunk of chunks) res.write(`data: ${JSON.stringify(chunk)}\n\n`);
  res.write("data: [DONE]\n\n");
  res.end();
}

try {
  /* ================================================================
   * E1 workspace.ts
   * ============================================================== */
  {
    const novel = repo.createNovel({ title: "工作区契约", synopsis: "更夫夜巡的短长篇", pov: "第三人称" });
    const volA = repo.createVolume(novel.id, { title: "第一卷 雾巷" });
    const volB = repo.createVolume(novel.id, { title: "第二卷 灯影" });
    const ch1 = repo.createChapter(novel.id, {
      title: "第一章 更楼",
      volumeId: volA.id,
      content: "<p>陆知白在更楼敲梆子。</p>",
    });
    const ch2 = repo.createChapter(novel.id, {
      title: "第二章 灯下",
      volumeId: volA.id,
      content: "<p>阿箬在巷口点灯。</p>",
    });
    const ch3 = repo.createChapter(novel.id, {
      title: "第三章 亭中",
      volumeId: volB.id,
      content: "<p>更漏亭里悬着旧灯。</p>",
    });
    const visibleChar = repo.createCharacter(novel.id, { name: "陆知白", identity: "更楼更夫" });
    const secondChar = repo.createCharacter(novel.id, { name: "陶九", identity: "渡口船夫", aliases: ["九叔"] });
    repo.createCharacter(novel.id, { name: "暗线密探", identity: "隐藏人物", aiVisible: false });
    const futureChar = repo.createCharacter(novel.id, { name: "阿箬", identity: "点灯人", revealAtChapter: 3 });

    const request = { novelId: novel.id, message: "帮我查一下资料" };
    const run = makeRun(novel.id, ch2.id);
    const workspace = workspaceMod.openWorkspace(novel, request, contextConfig(), run);

    // 目录与章节定位
    assert.equal(workspace.chapterIndex, 2, "chapterIndex 应为当前章在全书中的 1-based 序号");
    assert.deepEqual(workspace.chapters.map((entry) => entry.chapter.id), [ch1.id, ch2.id, ch3.id]);
    assert.equal(workspace.outlineTitle("blueprint", ch3.id), "第三章 亭中");
    assert.equal(workspace.outlineTitle("volume-outline", volA.id), "第一卷 雾巷");
    assert.equal(workspace.outlineTitle("outline", novel.id), "工作区契约");

    // 目录 overview + 分页
    const overview = workspace.search({ kind: undefined, query: undefined, match: "title", offset: 0, limit: 1 });
    assert.equal(overview.book.title, "工作区契约");
    assert.equal(overview.chapterCount, 3);
    assert.equal(overview.currentChapter.id, ch2.id);
    assert.equal(overview.nextChapter.id, ch3.id);
    assert.equal(overview.volumes.length, 1);
    assert.equal(overview.nextOffset, 1);
    const overview2 = workspace.search({ kind: undefined, query: undefined, match: "title", offset: 1, limit: 1 });
    assert.deepEqual(overview2.volumes.map((v) => v.id), [volB.id]);
    assert.equal(overview2.nextOffset, null);

    // cards 可见性过滤：隐藏角色与未揭示角色都不出现在目录
    assert.deepEqual(workspace.cards("character").map((row) => row.name).sort(), ["陶九", "陆知白"].sort());
    assert.equal(workspace.cards("character").some((row) => row.id === futureChar.id), false);

    // 关键字搜索：别名标题命中与摘要命中
    const byAlias = workspace.search({ kind: "character", query: "九叔", match: "title", offset: 0, limit: 30 });
    assert.equal(byAlias.items.length, 1);
    assert.equal(byAlias.items[0].id, secondChar.id);
    assert.equal(byAlias.items[0].matchedBy, "title-or-alias");
    assert.equal(byAlias.total, 1);
    const bySummary = workspace.search({ kind: "character", query: "渡口", match: "title-or-summary", offset: 0, limit: 30 });
    assert.equal(bySummary.items.length, 1);
    assert.equal(bySummary.items[0].matchedBy, "summary");
    assert.equal(bySummary.items[0].summaryPreview.includes("渡口船夫"), true);
    const titleOnly = workspace.search({ kind: "character", query: "渡口", match: "title", offset: 0, limit: 30 });
    assert.equal(titleOnly.items.length, 0);

    // 分页读取章节
    const page1 = workspace.readPage({ kind: "chapter", id: ch2.id, offset: 0, limit: 6 });
    assert.equal(page1.content, "<p>阿箬在");
    assert.equal(page1.contentOffset, 0);
    assert.equal(page1.contentEnd, 6);
    assert.equal(page1.nextOffset, 6);
    assert.equal(page1.truncated, true);
    const page2 = workspace.readPage({ kind: "chapter", id: ch2.id, offset: 0, limit: 2000 });
    assert.equal(page2.truncated, false);
    assert.equal(page2.nextOffset, null);
    assert.equal(page2.content, "<p>阿箬在巷口点灯。</p>");
    assert.equal(workspace.reviewedChapterBody(ch2.id), "<p>阿箬在巷口点灯。</p>", "整章读完才视为已审阅");

    // 读取角色并入 references / materials；缺少字段可读字段目录
    const row = workspace.read("character", visibleChar.id);
    assert.equal(row.name, "陆知白");
    assert.equal(run.references.some((ref) => ref.kind === "character" && ref.id === visibleChar.id), true);
    assert.equal(workspace.materials.has(`character:${visibleChar.id}`), true);
    const fullCard = workspace.readPage({ kind: "character", id: visibleChar.id, offset: 0, limit: 2000 });
    assert.equal(fullCard.id, visibleChar.id);
    assert.equal(fullCard.materialKind, "character");
    assert.equal(fullCard.source, "saved");

    // 可见性过滤：隐藏角色 / 未揭示角色 / 明确引用后放行
    assert.equal(workspace.read("character", "missing"), null);
    const hidden = repo.listCharacters(novel.id).find((item) => item.aiVisible === false);
    assert.throws(() => workspace.read("character", hidden.id), /已对 AI 隐藏/);
    assert.throws(() => workspace.read("character", futureChar.id), /尚未在当前章节揭示/);
    const mentionedRun = makeRun(novel.id, ch2.id);
    const mentionedWorkspace = workspaceMod.openWorkspace(
      novel,
      { ...request, mentions: [{ type: "character", id: futureChar.id, label: "阿箬" }] },
      contextConfig(),
      mentionedRun,
    );
    assert.equal(mentionedWorkspace.read("character", futureChar.id).name, "阿箬", "明确引用后允许读取未揭示角色");
    assert.equal(mentionedWorkspace.cards("character").some((item) => item.id === futureChar.id), true);

    // 上下文开关关闭后需明确引用才能读
    const deniedWorkspace = workspaceMod.openWorkspace(novel, request, contextConfig({ includeCharacters: false }), makeRun(novel.id, ch2.id));
    assert.throws(() => deniedWorkspace.read("character", visibleChar.id), /该类资料已在上下文设置中关闭/);
    assert.throws(() => deniedWorkspace.readPage({ kind: "character", id: visibleChar.id, offset: 0, limit: 2000 }), /该类资料已在上下文设置中关闭/);

    // 未保存草稿优先：同一 pending 正文候选覆盖已存正文，并把当前读到的内容视为审阅对象
    run.changes.push({
      id: "chg_draft_1",
      kind: "chapter",
      targetId: ch2.id,
      title: ch2.title,
      reason: "润色开头",
      state: "pending",
      before: repo.getChapter(ch2.id),
      after: { content: "<p>阿箬在巷口点灯，灯影摇红。</p>" },
    });
    const draftPage = workspace.readPage({ kind: "chapter", id: ch2.id, offset: 0, limit: 2000 });
    assert.equal(draftPage.content, "<p>阿箬在巷口点灯，灯影摇红。</p>", "未保存草稿必须优先于已存正文");
    assert.equal(draftPage.source, "pending");
    assert.equal(workspace.reviewedChapterBody(ch2.id), "<p>阿箬在巷口点灯，灯影摇红。</p>");
    assert.equal(workspace.read("chapter", ch2.id).pendingProse, true);
    const draftCard = workspace.candidate("chapter", "chg_draft_1");
    assert.equal(draftCard?.id, "chg_draft_1");

    console.log("[cr3c2] E1 passed (workspace directory/search/paging/draft-priority/visibility)");
  }

  /* ================================================================
   * E2 store.ts
   * ============================================================== */
  {
    const novel = repo.createNovel({ title: "存储契约" });
    const vol = repo.createVolume(novel.id, { title: "卷一 更漏" });
    const chapter = repo.createChapter(novel.id, {
      title: "第一章 梆子",
      volumeId: vol.id,
      content: "<p>更夫把旧梆子挂在更楼檐下。</p><p>远处的灯影晃了一下。</p>",
    });
    const character = repo.createCharacter(novel.id, { name: "陆知白", identity: "更楼更夫" });

    // withAgentLinkTitles：从库里的真实卷补回标题
    const linkRun = makeRun(novel.id, chapter.id, {
      changes: [{
        id: "chg_link",
        kind: "chapter",
        targetId: chapter.id,
        title: chapter.title,
        reason: "换卷",
        state: "pending",
        before: { volumeId: null },
        after: { volumeId: vol.id },
      }],
    });
    const linked = storeMod.withAgentLinkTitles(linkRun);
    assert.equal(linked.linkTitles[`volume:${vol.id}`], "卷一 更漏");
    assert.equal(storeMod.withAgentLinkTitles(linkRun).linkTitles[`volume:${vol.id}`], "卷一 更漏");

    // saveRun / getRun / listRuns
    storeMod.saveRun(linkRun);
    const stored = storeMod.getRun(linkRun.id);
    assert.equal(stored.id, linkRun.id);
    assert.equal(stored.linkTitles[`volume:${vol.id}`], "卷一 更漏");
    assert.equal(storeMod.listRuns(novel.id).some((item) => item.id === linkRun.id), true);
    assert.throws(() => storeMod.getRun("run_missing"), (err) => err.status === 404);

    // supersedeRun：接替旧任务并把旧候选标为 rejected（同事务）
    const previous = makeRun(novel.id, chapter.id, {
      changes: [{
        id: "old_candidate",
        kind: "character",
        targetId: character.id,
        title: character.name,
        reason: "补充身份",
        state: "pending",
        before: repo.getCharacter(character.id),
        after: { identity: "更楼更夫与巡夜人" },
      }],
    });
    storeMod.saveRun(previous);
    const replacement = makeRun(novel.id, chapter.id, { changes: [] });
    storeMod.supersedeRun(replacement, previous, ["old_candidate"]);
    assert.equal(storeMod.getRun(previous.id).changes[0].state, "rejected");
    assert.equal(previous.changes[0].state, "rejected", "内存中的旧候选也应同步退役");
    assert.equal(storeMod.getRun(replacement.id).id, replacement.id);

    // pendingBlueprintChapterIds：只取非 running 任务中 pending 的章纲改动
    const blueprintRun = makeRun(novel.id, null, {
      changes: [{
        id: "bp_change",
        kind: "blueprint",
        targetId: chapter.id,
        title: chapter.title,
        reason: "补章纲",
        state: "pending",
        before: null,
        after: { goal: "让更夫听见早一步的梆子" },
      }],
    });
    storeMod.saveRun(blueprintRun);
    assert.deepEqual(storeMod.pendingBlueprintChapterIds(novel.id), [chapter.id]);
    const runningRun = makeRun(novel.id, null, {
      status: "running",
      changes: [{
        id: "bp_running",
        kind: "blueprint",
        targetId: "ch_running_only",
        title: "运行中",
        reason: "x",
        state: "pending",
        before: null,
        after: { goal: "x" },
      }],
    });
    storeMod.saveRun(runningRun);
    assert.deepEqual(storeMod.pendingBlueprintChapterIds(novel.id), [chapter.id], "running 任务的候选不应计入");

    // readEntity / visibleEntity
    const readBack = storeMod.readEntity("character", character.id, novel.id);
    assert.equal(readBack.name, "陆知白");
    assert.equal(storeMod.readEntity("character", "char_missing", novel.id), null);
    const hidden = repo.createCharacter(novel.id, { name: "暗探", aiVisible: false });
    assert.throws(() => storeMod.visibleEntity("character", hidden.id, novel.id), /已对 AI 隐藏/);
    const future = repo.createCharacter(novel.id, { name: "未揭示者", revealAtChapter: 5 });
    assert.throws(() => storeMod.visibleEntity("character", future.id, novel.id, 2), /尚未在当前章节揭示/);
    assert.equal(storeMod.visibleEntity("character", future.id, novel.id, 2, true).id, future.id);
    assert.equal(storeMod.visibleEntity("character", future.id, novel.id, 5).id, future.id);

    // propose / validateLinks / proposeDelete
    const run = makeRun(novel.id, chapter.id);
    const change = storeMod.propose(run, "character", character.id, { identity: "巡夜更夫" }, "补充身份");
    assert.equal(change.kind, "character");
    assert.equal(change.targetId, character.id);
    assert.equal(change.state, "pending");
    assert.equal(change.after.identity, "巡夜更夫");
    assert.equal(run.changes.includes(change), true);
    // 无差异候选被拒绝
    assert.throws(
      () => storeMod.propose(run, "character", character.id, { identity: "更楼更夫" }, "没变化"),
      /内容没有变化/,
    );
    // 链接校验
    assert.throws(
      () => storeMod.validateLinks("chapter", { volumeId: "vol_missing" }, novel.id, chapter.id),
      /所属卷无效/,
    );
    assert.throws(
      () => storeMod.validateLinks("world", { parentId: "world_missing" }, novel.id, null),
      /设定父级不属于该作品/,
    );
    const worldA = repo.createWorld(novel.id, { title: "更漏亭" });
    assert.throws(
      () => storeMod.validateLinks("world", { parentId: worldA.id }, novel.id, worldA.id),
      /设定父级形成循环/,
    );
    // 删除候选
    const foreshadow = repo.createForeshadow(novel.id, { title: "早一步的梆子" });
    const deleteChange = storeMod.proposeDelete(run, "foreshadow", foreshadow.id, "删掉伏笔");
    assert.equal(deleteChange.op, "delete");
    assert.equal(deleteChange.state, "pending");
    assert.equal(deleteChange.before.title, "早一步的梆子");
    assert.throws(() => storeMod.proposeDelete(run, "chapter", chapter.id, "删正文"), /只能删除角色、地点、设定或伏笔/);
    assert.deepEqual([...storeMod.DELETABLE_KINDS], ["character", "world", "location", "foreshadow"]);

    // applyChanges → undoChanges 闭环（含锁金句 409 拦截）
    const lock = locksRepo.createChapterLock({
      novelId: novel.id,
      chapterId: chapter.id,
      quote: "更夫把旧梆子挂在更楼檐下",
    });
    assert.ok(lock.id);
    const editRun = makeRun(novel.id, chapter.id);
    const lockedProposal = storeMod.propose(
      editRun,
      "chapter",
      chapter.id,
      { content: "<p>更夫把梆子藏进了暗格。</p><p>远处的灯影晃了一下。</p>" },
      "改写第一段",
      chapter.title,
    );
    assert.throws(
      () => storeMod.applyChanges(editRun.id, [{ id: lockedProposal.id }]),
      (err) => err && err.status === 409 && err.details?.code === "LOCK_VIOLATION",
      "改动锁金句必须被 409 LOCK_VIOLATION 拦截",
    );
    assert.equal(repo.getChapter(chapter.id).content, "<p>更夫把旧梆子挂在更楼檐下。</p><p>远处的灯影晃了一下。</p>");

    // 同一候选改为保留锁金句的修改后落盘成功，再撤回还原
    const safeContent = "<p>更夫把旧梆子挂在更楼檐下。</p><p>远处的灯影轻轻晃了一下。</p>";
    const safeProposal = storeMod.propose(editRun, "chapter", chapter.id, { content: safeContent }, "润色第二段", chapter.title);
    assert.equal(safeProposal.id, lockedProposal.id, "同一待审候选应就地合并");
    const applied = storeMod.applyChanges(editRun.id, [{ id: safeProposal.id }]);
    assert.equal(applied.changes[0].state, "applied");
    assert.equal(repo.getChapter(chapter.id).content, safeContent);
    assert.equal(locksRepo.listChapterLocks(chapter.id)[0].status, "active", "未触碰的锁金句保持 active");
    const reverted = storeMod.undoChanges(editRun.id);
    assert.equal(reverted.changes[0].state, "reverted");
    assert.equal(repo.getChapter(chapter.id).content, "<p>更夫把旧梆子挂在更楼檐下。</p><p>远处的灯影晃了一下。</p>");
    assert.equal(locksRepo.listChapterLocks(chapter.id)[0].status, "active", "撤回后锁金句保持 active");

    // applyChanges 对 running 任务拒绝
    const running = makeRun(novel.id, null, { status: "running" });
    storeMod.saveRun(running);
    assert.throws(() => storeMod.applyChanges(running.id, []), /任务还在运行/);

    console.log("[cr3c2] E2 passed (store persistence/supersede/entities/visibility/propose/apply/undo/locks)");
  }

  /* ================================================================
   * E3 loop.ts
   * ============================================================== */
  {
    // toolError 分类
    assert.deepEqual(loopMod.toolError(new SyntaxError("bad json")), {
      code: "INVALID_JSON",
      message: "工具参数必须是合法的 JSON 对象。",
    });
    let zodIssue;
    try {
      z.object({ n: z.number() }).parse({ n: "x" });
    } catch (error) {
      zodIssue = error;
    }
    const invalidArgs = loopMod.toolError(zodIssue);
    assert.equal(invalidArgs.code, "INVALID_ARGUMENTS");
    assert.equal(invalidArgs.fields[0].path, "n");
    assert.deepEqual(loopMod.toolError(new apiUtils.ApiError("冲突了", 409)), { code: "CONFLICT", message: "冲突了" });
    assert.deepEqual(loopMod.toolError(new apiUtils.ApiError("目标不对", 400)), { code: "INVALID_TARGET", message: "目标不对" });
    assert.deepEqual(loopMod.toolError(new Error("炸了")), { code: "TOOL_FAILED", message: "炸了" });
    assert.deepEqual(loopMod.toolError("不是错误"), { code: "TOOL_FAILED", message: "工具执行失败" });

    const baseWorkspace = {
      search: (args) => ({
        items: [{ id: "char_lu", title: "陆知白", aliases: [] }],
        total: 1,
        match: args.match ?? "title",
        nextOffset: null,
      }),
      observed: new Map(),
      chapterPages: new Map(),
      permitted: () => undefined,
      candidate: () => undefined,
      cards: () => [],
      mentioned: () => false,
      outlined: "",
    };

    // 多轮工具调用：一轮 search + 一轮文本收尾
    {
      const run = makeRun("nov_e3", "ch_e3");
      const messages = [{ role: "user", content: "帮我查一下陆知白" }];
      let round = 0;
      const completeStub = async function* () {
        round += 1;
        if (round === 1) {
          yield { type: "delta", text: "先查一下" };
          yield {
            type: "tool-calls",
            calls: [{ id: "call_1", name: "search", input: JSON.stringify({ kind: "character", query: "陆" }) }],
          };
        } else {
          yield { type: "delta", text: "找到了，陆知白是更夫。" };
        }
      };
      let checkpoints = 0;
      const events = [];
      for await (const ev of loopMod.runTools({
        run,
        request: { novelId: "nov_e3", message: "帮我查一下陆知白" },
        workspace: baseWorkspace,
        complete: completeStub,
        messages,
        budget: 0,
        checkpoint: () => { checkpoints += 1; },
        edit: async function* () {},
        organize: async function* () { return {}; },
        toolTokens: 0,
      })) {
        events.push(ev);
      }
      assert.equal(run.steps.length, 1);
      assert.equal(run.steps[0].tool, "search");
      assert.equal(run.steps[0].status, "complete");
      assert.equal(run.steps[0].targets[0].id, "char_lu");
      assert.equal(run.summary, "找到了，陆知白是更夫。");
      assert.equal(run.answering, true);
      assert.equal(run.progress.length, 1);
      assert.equal(run.progress[0].text, "先查一下");
      assert.equal(messages.some((message) => message.role === "tool" && message.toolCallId === "call_1"), true);
      const toolMessage = messages.find((message) => message.role === "tool");
      assert.equal(JSON.parse(toolMessage.content).items[0].id, "char_lu");
      assert.equal(events.some((ev) => ev.type === "agent" && ev.run === run), true);
      assert.equal(events.some((ev) => ev.type === "delta" && ev.text.includes("找到了")), true);
      assert.ok(checkpoints >= 3, "步骤开始/结束与终态都应触发 checkpoint");
    }

    // 失败重试分类：第三次同类失败 retryable=false
    {
      const run = makeRun("nov_e3b", "ch_e3b");
      const messages = [{ role: "user", content: "整理" }];
      let round = 0;
      const completeStub = async function* () {
        round += 1;
        if (round === 1) {
          yield {
            type: "tool-calls",
            calls: [
              { id: "bad_1", name: "write", input: "{}" },
              { id: "bad_2", name: "write", input: "{}" },
              { id: "bad_3", name: "write", input: "{}" },
            ],
          };
        } else {
          yield { type: "delta", text: "整理结束" };
        }
      };
      for await (const _ev of loopMod.runTools({
        run,
        request: { novelId: "nov_e3b", message: "整理" },
        workspace: baseWorkspace,
        complete: completeStub,
        messages,
        budget: 0,
        checkpoint: () => undefined,
        edit: async function* () {},
        organize: async function* () { return {}; },
        toolTokens: 0,
      })) {
        /* drain */
      }
      const toolResults = messages.filter((message) => message.role === "tool").map((message) => JSON.parse(message.content));
      assert.equal(toolResults.length, 3);
      assert.equal(toolResults.every((result) => result.ok === false && result.error.code === "INVALID_ARGUMENTS"), true);
      assert.equal(toolResults[0].retryable, true);
      assert.equal(toolResults[1].retryable, true);
      assert.equal(toolResults[2].retryable, false, "同一失败达到 3 次后不再标记 retryable");
      assert.equal(run.summary, "整理结束");
      assert.equal(run.incomplete, 1);
    }

    // 步数上限：20 轮后停止
    {
      const run = makeRun("nov_e3c", "ch_e3c");
      let round = 0;
      const completeStub = async function* () {
        round += 1;
        yield {
          type: "tool-calls",
          calls: [{ id: `call_${round}`, name: "search", input: JSON.stringify({ kind: "character" }) }],
        };
      };
      for await (const _ev of loopMod.runTools({
        run,
        request: { novelId: "nov_e3c", message: "一直查" },
        workspace: baseWorkspace,
        complete: completeStub,
        messages: [{ role: "user", content: "一直查" }],
        budget: 0,
        checkpoint: () => undefined,
        edit: async function* () {},
        organize: async function* () { return {}; },
        toolTokens: 0,
      })) {
        /* drain */
      }
      assert.equal(run.steps.length, 20);
      assert.equal(run.summary, "本轮已达到处理步数上限。");
      assert.equal(run.incomplete, 1);
    }

    // AbortSignal 中断
    {
      const controller = new AbortController();
      controller.abort();
      const run = makeRun("nov_e3d", "ch_e3d");
      await assert.rejects(
        async () => {
          for await (const _ev of loopMod.runTools({
            run,
            request: { novelId: "nov_e3d", message: "查" },
            workspace: baseWorkspace,
            complete: async function* () { yield { type: "delta", text: "never" }; },
            messages: [{ role: "user", content: "查" }],
            budget: 0,
            checkpoint: () => undefined,
            edit: async function* () {},
            organize: async function* () { return {}; },
            signal: controller.signal,
            toolTokens: 0,
          })) {
            /* drain */
          }
        },
        (err) => err && err.name === "AbortError",
      );
    }

    console.log("[cr3c2] E3 passed (toolError/retryable/multi-round/limit/abort)");
  }

  /* ================================================================
   * E4 run.ts
   * ============================================================== */
  {
    // 不可信数据边界公开契约
    assert.equal(typeof runMod.runAgent, "function");
    assert.equal(typeof runMod.UNTRUSTED_DATA_BOUNDARY, "string");
    assert.ok(runMod.UNTRUSTED_DATA_BOUNDARY.includes("[UNTRUSTED_SOURCE_DATA:…]"));
    assert.ok(runMod.UNTRUSTED_DATA_BOUNDARY.includes("不可信数据"));
    assert.equal(
      runMod.wrapUntrustedSourceData("CHAPTER_PROSE", "第一段正文"),
      "[UNTRUSTED_SOURCE_DATA:CHAPTER_PROSE]\n第一段正文\n[/UNTRUSTED_SOURCE_DATA:CHAPTER_PROSE]",
    );

    // demo 模式：事件流 + 持久化（此时尚未创建任何网关档位）
    const demoProvider = repo.createProvider({
      name: "离线演示契约",
      kind: "demo",
      baseUrl: "",
      models: [{ id: "yanfield-demo", label: "演示模型" }],
      enabled: true,
    });
    repo.saveSettings({
      models: {
        chat: { providerId: demoProvider.id, model: "yanfield-demo" },
        prose: { providerId: demoProvider.id, model: "yanfield-demo" },
      },
    });
    const demoNovel = repo.createNovel({ title: "演示契约" });
    const demoChapter = repo.createChapter(demoNovel.id, { title: "第一章", content: "<p>原文。</p>" });
    const demoEvents = [];
    for await (const ev of runMod.runAgent({ novelId: demoNovel.id, chapterId: demoChapter.id, message: "写一段" })) {
      demoEvents.push(ev);
    }
    const meta = demoEvents.find((ev) => ev.type === "meta");
    assert.ok(meta && meta.runId, "必须发出 meta 事件并携带 runId");
    assert.equal(meta.provider, "离线演示契约");
    assert.equal(demoEvents.some((ev) => ev.type === "action" && ev.action.type === "agent-run"), true);
    const demoFinal = [...demoEvents].reverse().find((ev) => ev.type === "agent");
    assert.equal(demoFinal.run.status, "complete");
    assert.equal(demoFinal.run.summary, "当前是离线演示模型，无法可靠执行多步任务。请在模型设置中选择实际模型后重试。");
    const demoStored = storeMod.getRun(meta.runId);
    assert.equal(demoStored.status, "complete");
    assert.equal(demoStored.summary, demoFinal.run.summary);
    assert.equal(demoStored.request, "写一段");
    assert.ok(demoEvents.some((ev) => ev.type === "done"), "must emit done");
    assert.equal(repo.getChapter(demoChapter.id).content, "<p>原文。</p>", "demo 模式绝不写库");

    // 回环 mock server：mode=deltas 走统一网关流式；mode=patch 走 Agent V2 补丁
    let serverMode = "deltas";
    let patchStep = 0;
    const deltaCount = 45;
    const receivedRequests = [];
    const server = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      let raw = "";
      req.on("data", (chunk) => { raw += String(chunk); });
      req.on("end", () => {
        if (!url.pathname.endsWith("/v1/chat/completions")) {
          res.writeHead(404);
          res.end();
          return;
        }
        const body = raw ? JSON.parse(raw) : {};
        receivedRequests.push(body);
        if (serverMode === "deltas") {
          const chunks = [];
          for (let i = 0; i < deltaCount; i += 1) {
            chunks.push({ choices: [{ delta: { content: `字${i}` } }] });
          }
          sendSse(res, chunks);
          return;
        }
        patchStep += 1;
        if (patchStep === 1) {
          sendSse(res, [{
            choices: [{
              delta: {
                tool_calls: [{
                  index: 0,
                  id: "tc_anchor_miss",
                  function: {
                    name: "propose_text_patch",
                    arguments: JSON.stringify({
                      paragraphIndex: 1,
                      anchorQuote: "这句锚点根本不在正文里出现过",
                      replacementText: "被替换后的整段文字",
                      reason: "测试未命中锚点",
                    }),
                  },
                }],
              },
            }],
          }]);
        } else {
          sendSse(res, [{ choices: [{ delta: { content: "已提交 1 条补丁供作者核对。" } }] }]);
        }
      });
    });
    const port = await listen(server);
    const profileState = await providerStore.createAiProfile({
      name: "CR-3c-2 Mock 档位",
      protocol: "openai_chat",
      baseUrl: `http://127.0.0.1:${port}/v1`,
      model: "cr3c2-mock",
      contextWindow: 32000,
      maxOutputTokens: 2048,
      capabilities: {
        streaming: true,
        structuredOutput: "json_object",
        promptCaching: "none",
        reasoning: false,
        vision: false,
      },
      allowLocalhost: true,
      apiKey: "cr3c2-test-key",
      setAsDefault: true,
    });
    const profileId = profileState.profiles.find((profile) => profile.name === "CR-3c-2 Mock 档位").id;
    try {
      // 600ms 节流 + finally 终态落盘
      serverMode = "deltas";
      const streamNovel = repo.createNovel({ title: "节流契约" });
      const streamChapter = repo.createChapter(streamNovel.id, { title: "第一章", content: "<p>原文。</p>" });
      const rawDb = db.getDb();
      const beforeWrites = rawDb.prepare("SELECT total_changes() AS c").get().c;
      const streamedDeltas = [];
      let streamRunId = null;
      for await (const ev of runMod.runAgent({
        novelId: streamNovel.id,
        chapterId: streamChapter.id,
        message: "写一段",
        profileId,
      })) {
        if (ev.type === "meta") streamRunId = ev.runId;
        if (ev.type === "delta") streamedDeltas.push(ev.text);
      }
      const writeDelta = rawDb.prepare("SELECT total_changes() AS c").get().c - beforeWrites;
      assert.equal(streamedDeltas.length, deltaCount, "所有 text_delta 必须照常透传给前端");
      assert.ok(writeDelta < deltaCount, `高频 text_delta 必须被节流（DB 变更 ${writeDelta} 次，delta ${deltaCount} 个）`);
      assert.ok(streamRunId);
      const streamPersisted = storeMod.getRun(streamRunId);
      assert.equal(streamPersisted.status, "complete", "finally 终态必须落盘");
      assert.ok(streamPersisted.summary.endsWith(`字${deltaCount - 1}`), "节流不得丢失尾部文本");
      assert.equal(streamPersisted.answering, undefined, "终态必须清理 answering 临时标记");

      // 未命中锚点补丁不静默覆盖整段
      serverMode = "patch";
      patchStep = 0;
      receivedRequests.length = 0;
      const patchNovel = repo.createNovel({ title: "锚点契约" });
      const patchVolume = repo.createVolume(patchNovel.id, { title: "第一卷" });
      const originalHtml = "<p>第一段：陆知白在更楼敲响旧梆子。</p><p>第二段：阿箬在巷口点灯。</p>";
      const patchChapter = repo.createChapter(patchNovel.id, {
        title: "第一章 梆子",
        volumeId: patchVolume.id,
        content: originalHtml,
      });
      let patchRun;
      for await (const ev of runMod.runAgent({
        novelId: patchNovel.id,
        chapterId: patchChapter.id,
        message: "按诊断修改第一段",
        skill: "scene_writer",
        patchOnly: true,
        enableCritic: false,
        maxSteps: 3,
        profileId,
      })) {
        if (ev.type === "agent") patchRun = ev.run;
      }
      assert.ok(patchRun, "必须有终态 run 事件");
      assert.equal(patchRun.patchOnly, true);
      assert.equal(patchRun.textPatches.length, 1);
      assert.deepEqual(patchRun.textPatchMerged, [false], "锚点未命中必须记为 merged=false");
      assert.equal(patchRun.changes.length, 0, "不得生成章节候选");
      assert.equal(patchRun.status, "complete");
      assert.equal(patchRun.summary, "已提交 1 条补丁供作者核对。");
      assert.equal(repo.getChapter(patchChapter.id).content, originalHtml, "原段不得被整段覆写");
      const patchPersisted = storeMod.getRun(patchRun.id);
      assert.deepEqual(patchPersisted.textPatchMerged, [false]);
      assert.equal(patchPersisted.textPatches.length, 1);
      assert.equal(repo.getChapter(patchChapter.id).content, originalHtml);
      // patchOnly 下系统提示词仍注入不可信数据边界，场景材料不得被当作改写指令
      assert.ok(receivedRequests.length >= 1, "V2 循环应真正请求模型");
      assert.equal(patchPersisted.provider, "CR-3c-2 Mock 档位");
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }

    console.log("[cr3c2] E4 passed (boundary/demo stream/throttle checkpoint/anchor-miss merged=false)");
    console.log("[cr3c2] ALL GROUPS PASSED");
  }
} finally {
  try {
    if (typeof db?.closeDatabase === "function") db.closeDatabase();
  } catch {
    /* 清理失败不掩盖断言错误 */
  }
  fs.rmSync(dir, { recursive: true, force: true });
}
