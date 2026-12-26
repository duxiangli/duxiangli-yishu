/**
 * 洁净室 Phase CR-2a 契约测试（test-first）：锁定核心 SQLite 存储 / 迁移 / 版本历史 / Seed 的公开行为。
 *
 * 覆盖：
 *  - db/index：冷启动 PRAGMA 基线（user_version 19 / WAL / foreign_keys / busy_timeout）、FTS 触发器同步、
 *    嵌套 tx 的 SAVEPOINT 语义、workspaceRevision、closeDatabase 后干净重连；
 *  - 旧库升级：v13 库自动升到 v19，升级前同目录快照 + 最近 3 份保留 + 历史行无损；
 *  - db/data-path：win32 / darwin / linux 与 YANFIELD_DB_PATH（含相对路径）的精确输出；
 *  - db/chapter-versions：快照创建、倒序列表、单条读取、恢复前自动留存、删除；
 *  - db/codex-order：排序键读写与覆盖；
 *  - lib/repo：门面导出键集合 == 6 个子模块并集；
 *  - seed：ensureReady 幂等与示例作品结构完整。
 *
 * 纯 node:assert + 隔离临时目录，零外网。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const abs = (rel) => path.join(root, rel);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-cr2a-"));

const dbPathA = path.join(dir, "yanfield.db");
const dbPathB = path.join(dir, "seed.db");
const dbPathC = path.join(dir, "legacy.db");

process.env.YANFIELD_DB_PATH = dbPathA;
process.env.YANFIELD_IN_DSH = "0";
process.env.YANFIELD_ALLOW_LOCAL_AI_FOR_TEST = "1";
delete process.env.YANFIELD_SECRET_KEY;
delete process.env.YANFIELD_DATA_DIR;

/* ------------------------------ 打包 ------------------------------ */

const bundle = path.join(dir, "cr2a.mjs");
const entry = path.join(dir, "entry.ts");
const modules = [
  ["db", "src/yanfield/lib/db/index.ts"],
  ["dataPath", "src/yanfield/lib/db/data-path.mjs"],
  ["chapterVersions", "src/yanfield/lib/db/chapter-versions.ts"],
  ["codexOrder", "src/yanfield/lib/db/codex-order.ts"],
  ["repo", "src/yanfield/lib/repo.ts"],
  ["repoAi", "src/yanfield/lib/repo/ai.ts"],
  ["repoCodex", "src/yanfield/lib/repo/codex.ts"],
  ["repoManuscript", "src/yanfield/lib/repo/manuscript.ts"],
  ["repoMetrics", "src/yanfield/lib/repo/metrics.ts"],
  ["repoShared", "src/yanfield/lib/repo/shared.ts"],
  ["repoWorkspace", "src/yanfield/lib/repo/workspace.ts"],
  ["seed", "src/yanfield/lib/seed.ts"],
  ["cn", "src/yanfield/lib/ui/cn.ts"],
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
  logLevel: "silent",
});

const mod = await import(pathToFileURL(bundle).href);
const { db, dataPath, chapterVersions, codexOrder, repo, seed, cn } = mod;
const repoParts = [mod.repoAi, mod.repoCodex, mod.repoManuscript, mod.repoMetrics, mod.repoShared, mod.repoWorkspace];

function switchDatabase(nextPath) {
  db.closeDatabase();
  process.env.YANFIELD_DB_PATH = nextPath;
}

function rawOpen(file) {
  return new DatabaseSync(file);
}

try {
  /* ================================================================
   * G1 冷启动基线 + FTS 触发器
   * ============================================================== */
  {
    const handle = db.getDb();
    assert.ok(handle, "getDb() 必须返回连接");

    const version = db.get("PRAGMA user_version").user_version;
    assert.equal(version, 19, "SCHEMA_VERSION 必须保持 19");
    assert.equal(db.SCHEMA_VERSION, 19, "导出的 SCHEMA_VERSION 必须为 19");

    const journal = db.get("PRAGMA journal_mode").journal_mode;
    assert.equal(String(journal).toLowerCase(), "wal", "必须启用 WAL");
    const fk = db.get("PRAGMA foreign_keys").foreign_keys;
    assert.equal(Number(fk), 1, "必须启用外键约束");
    const busy = Number(db.get("PRAGMA busy_timeout").timeout ?? db.get("PRAGMA busy_timeout").busy_timeout);
    assert.ok(busy >= 5000, `busy_timeout 至少 5000ms，实际 ${busy}`);

    const novel = repo.createNovel({ title: "FTS 契约书" });
    const chapter = repo.createChapter(novel.id, { title: "第一章", content: "<p>青石阶上有潮气</p>" });
    const hitCount = (entityId) =>
      db.get("SELECT COUNT(*) AS n FROM yanfield_fts WHERE entity_id = ?", [entityId]).n;
    assert.equal(hitCount(chapter.id), 1, "章节新增必须写入 FTS 索引");

    repo.updateChapter(chapter.id, { content: "<p>青石阶上只剩风</p>" });
    assert.equal(hitCount(chapter.id), 1, "章节更新必须重建索引且不留旧行");
    const indexRow = db.get("SELECT content FROM yanfield_fts WHERE entity_id = ?", [chapter.id]);
    assert.match(String(indexRow.content), /只剩风/, "索引内容必须与最新正文一致");

    repo.deleteChapter(chapter.id);
    assert.equal(hitCount(chapter.id), 0, "章节删除必须清理索引");
    console.log("[cr2a] G1 passed (cold start pragmas + FTS insert/update/delete sync)");
  }

  /* ================================================================
   * G2 嵌套事务 SAVEPOINT
   * ============================================================== */
  {
    const readKey = (key) => db.get("SELECT value FROM app_settings WHERE key = ?", [key])?.value;

    db.tx(() => {
      db.run("INSERT INTO app_settings (key,value,updated_at) VALUES (?,?,?)", ["cr2a.outer", "1", "now"]);
      db.tx(() => {
        db.run("INSERT INTO app_settings (key,value,updated_at) VALUES (?,?,?)", ["cr2a.inner-ok", "1", "now"]);
      });
    });
    assert.equal(readKey("cr2a.outer"), "1", "外层提交后写必须落盘");
    assert.equal(readKey("cr2a.inner-ok"), "1", "内层成功必须随外层一起落盘");

    db.tx(() => {
      db.run("INSERT INTO app_settings (key,value,updated_at) VALUES (?,?,?)", ["cr2a.outer-2", "1", "now"]);
      try {
        db.tx(() => {
          db.run("INSERT INTO app_settings (key,value,updated_at) VALUES (?,?,?)", ["cr2a.inner-fail", "1", "now"]);
          throw new Error("inner boom");
        });
      } catch {
        /* 内层失败被业务吞掉，外层continue */
      }
    });
    assert.equal(readKey("cr2a.outer-2"), "1", "内层回滚不得影响外层已写数据");
    assert.equal(readKey("cr2a.inner-fail"), undefined, "内层抛错必须回滚内层");

    assert.throws(() => {
      db.tx(() => {
        db.run("INSERT INTO app_settings (key,value,updated_at) VALUES (?,?,?)", ["cr2a.outer-fail", "1", "now"]);
        throw new Error("outer boom");
      });
    }, /outer boom/);
    assert.equal(readKey("cr2a.outer-fail"), undefined, "外层抛错必须回滚整个事务");
    console.log("[cr2a] G2 passed (nested SAVEPOINT: inner ok / inner fail isolated / outer fail rolls back)");
  }

  /* ================================================================
   * G3 workspaceRevision
   * ============================================================== */
  {
    const first = db.getWorkspaceRevision();
    assert.match(first, /^[0-9a-f-]{36}$/i, "revision 必须是 uuid");
    assert.equal(db.getWorkspaceRevision(), first, "未 bump 时必须稳定");

    const bumped = db.bumpWorkspaceRevision();
    assert.notEqual(bumped, first, "bump 必须换新令牌");
    assert.equal(db.getWorkspaceRevision(), bumped, "bump 之后读到的必须是新令牌");

    const again = db.bumpWorkspaceRevision();
    assert.notEqual(again, bumped, "连续 bump 必须持续换新");
    console.log("[cr2a] G3 passed (workspaceRevision stable then monotonically renewed by bump)");
  }

  /* ================================================================
   * G4 closeDatabase 后重连
   * ============================================================== */
  {
    const before = repo.listNovels().length;
    db.closeDatabase();
    const reopened = db.getDb();
    assert.ok(reopened, "close 之后必须能重新连上");
    assert.equal(repo.listNovels().length, before, "重连后数据仍在");
    assert.equal(String(db.get("PRAGMA journal_mode").journal_mode).toLowerCase(), "wal", "重连仍是 WAL");
    console.log("[cr2a] G4 passed (closeDatabase + clean reconnect keeps data and pragmas)");
  }

  /* ================================================================
   * G5 章节版本历史闭环
   * ============================================================== */
  {
    const novel = repo.createNovel({ title: "版本契约书" });
    const volume = repo.createVolume(novel.id, { title: "第一卷" });
    const chapter = repo.createChapter(novel.id, {
      title: "第一章 起潮",
      volumeId: volume.id,
      content: "<p>第一稿正文</p>",
    });

    assert.equal(chapterVersions.hasChapterVersions(chapter.id), false, "新章节没有历史版本");

    const created = chapterVersions.createChapterVersion(chapter.id, chapter.updatedAt);
    assert.equal(created.source, "manual");
    assert.equal(created.chapterTitle, "第一章 起潮");
    assert.equal(created.wordCount, chapter.wordCount);
    assert.match(created.id, /^version_/);

    const list = chapterVersions.listChapterVersions(chapter.id);
    assert.equal(list.length, 1);
    assert.equal(list[0].id, created.id);

    const detail = chapterVersions.getChapterVersion(chapter.id, created.id);
    assert.equal(detail.content, "<p>第一稿正文</p>", "单条读取必须带正文");
    assert.equal(detail.locks === undefined || Array.isArray(detail.locks), true);

    assert.throws(
      () => chapterVersions.createChapterVersion(chapter.id, "1999-01-01T00:00:00.000Z"),
      (error) => error.status === 409,
      "乐观锁过期必须 409",
    );

    const edited = repo.updateChapter(chapter.id, { content: "<p>第二稿正文，加了几句话。</p>" });
    const restored = chapterVersions.restoreChapterVersion(chapter.id, created.id, edited.updatedAt);
    assert.equal(restored.content, "<p>第一稿正文</p>", "恢复必须回到快照正文");

    const afterRestore = chapterVersions.listChapterVersions(chapter.id);
    assert.equal(afterRestore.length, 2, "恢复前必须自动留存一份当前快照");
    assert.equal(afterRestore[0].source, "before_restore", "列表按时间倒序，最新的在前");
    assert.equal(chapterVersions.hasChapterVersions(chapter.id), true);

    const newest = afterRestore[0];
    chapterVersions.deleteChapterVersion(chapter.id, newest.id);
    assert.equal(chapterVersions.listChapterVersions(chapter.id).length, 1);
    assert.throws(
      () => chapterVersions.deleteChapterVersion(chapter.id, newest.id),
      (error) => error.status === 404,
      "删除不存在的版本必须 404",
    );
    console.log("[cr2a] G5 passed (create/list/get/restore with before_restore snapshot/delete lifecycle)");
  }

  /* ================================================================
   * G6 codex 排序
   * ============================================================== */
  {
    const novel = repo.createNovel({ title: "排序契约书" });
    assert.deepEqual(codexOrder.getCodexOrder(novel.id), {}, "未写入时必须为空对象");

    codexOrder.saveCodexOrder(novel.id, "characters", ["c2", "c1"]);
    codexOrder.saveCodexOrder(novel.id, "world", ["w1"]);
    assert.deepEqual(codexOrder.getCodexOrder(novel.id), { characters: ["c2", "c1"], world: ["w1"] });

    codexOrder.saveCodexOrder(novel.id, "characters", ["c1", "c2", "c3"]);
    assert.deepEqual(
      codexOrder.getCodexOrder(novel.id).characters,
      ["c1", "c2", "c3"],
      "同组再次保存必须覆盖而不是追加",
    );
    console.log("[cr2a] G6 passed (codex order read/write/overwrite per group)");
  }

  /* ================================================================
   * G7 repo 门面导出完整性
   *
   * 门面并非子模块的简单并集：manuscript / codex / ai / workspace 是整份再导出，
   * metrics / shared 走显式白名单（shared 的 s/n/b/norm/patch 是内部紧凑助手，
   * 不该出现在服务端数据访问层门面上）。
   * ============================================================== */
  {
    const keysOf = (part) => Object.keys(part).filter((key) => key !== "default");
    const passThrough = [mod.repoAi, mod.repoCodex, mod.repoManuscript, mod.repoWorkspace];
    const curated = {
      metrics: ["recordWordDelta", "recordAiTokens"],
      shared: [],
    };
    const expected = new Set([...passThrough.flatMap(keysOf), ...Object.values(curated).flat()]);
    const actual = new Set(Object.keys(repo));

    const missing = [...expected].filter((key) => !actual.has(key));
    assert.deepEqual(missing, [], "整份再导出的子模块与白名单键必须全部出现在门面");
    assert.deepEqual([...actual].filter((key) => !expected.has(key)), [], "门面不得凭空多出导出");

    for (const leak of ["s", "n", "b", "norm", "patch", "localDayRange", "tokenBucket"]) {
      assert.equal(actual.has(leak), false, `内部助手 ${leak} 不得泄漏到 repo 门面`);
    }
    assert.ok(actual.size > 80, `repo 导出规模异常：${actual.size}`);
    console.log(`[cr2a] G7 passed (repo barrel = ${actual.size} exports: 4 个整份 + 2 个白名单键)`);
  }

  /* ================================================================
   * G8 data-path 平台分派
   * ============================================================== */
  {
    const home = path.win32.join("C:", "Users", "duxiangli");
    assert.equal(
      dataPath.defaultDataDir({ APPDATA: path.win32.join(home, "AppData", "Roaming") }, "win32", home),
      path.win32.join(home, "AppData", "Roaming", "Yanfield"),
    );
    assert.equal(
      dataPath.defaultDataDir({}, "win32", home),
      path.win32.join(home, "AppData", "Roaming", "Yanfield"),
      "无 APPDATA 时回落到 ~/AppData/Roaming",
    );
    assert.equal(
      dataPath.defaultDataDir({}, "darwin", "/Users/duxiangli"),
      "/Users/duxiangli/Library/Application Support/Yanfield",
    );
    assert.equal(dataPath.defaultDataDir({}, "linux", "/home/duxiangli"), "/home/duxiangli/.local/share/yanfield");
    assert.equal(
      dataPath.defaultDataDir({ XDG_DATA_HOME: "/data" }, "linux", "/home/duxiangli"),
      "/data/yanfield",
    );

    assert.equal(
      dataPath.resolveDbPath({ APPDATA: path.win32.join(home, "AppData", "Roaming") }, "win32", home),
      path.win32.join(home, "AppData", "Roaming", "Yanfield", "yanfield.db"),
    );
    assert.equal(
      dataPath.resolveDbPath({}, "linux", "/home/duxiangli"),
      "/home/duxiangli/.local/share/yanfield/yanfield.db",
    );
    assert.equal(dataPath.DB_FILE_NAME, "yanfield.db");

    const override = dataPath.resolveDbPath({ YANFIELD_DB_PATH: path.join(dir, "custom.db") }, "win32", home);
    assert.equal(override, path.join(dir, "custom.db"), "YANFIELD_DB_PATH 优先且必须是绝对路径");
    const relative = dataPath.resolveDbPath({ YANFIELD_DB_PATH: "relative/dir/x.db" }, "linux", "/home/x");
    assert.equal(relative, path.resolve("relative/dir/x.db"), "相对路径按进程 cwd 解析");
    assert.equal(
      dataPath.resolveDbPath({ YANFIELD_DB_PATH: "   " }, "linux", "/home/x"),
      "/home/x/.local/share/yanfield/yanfield.db",
      "空白覆盖值视为未设置",
    );
    console.log("[cr2a] G8 passed (data-path: win32/darwin/linux + XDG + YANFIELD_DB_PATH absolute/relative/blank)");
  }

  /* ================================================================
   * G9 旧库升级：v13 → v19，自动快照并保留最近 3 份
   * ============================================================== */
  {
    switchDatabase(dbPathC);
    db.getDb();
    const legacyNovel = repo.createNovel({ title: "旧库书稿" });
    const legacyChapter = repo.createChapter(legacyNovel.id, { title: "旧章节", content: "<p>旧正文</p>" });
    db.closeDatabase();

    const asLegacy = rawOpen(dbPathC);
    asLegacy.exec("PRAGMA user_version = 13");
    const legacyRows = asLegacy.prepare("SELECT COUNT(*) AS n FROM chapters").get().n;
    asLegacy.close();
    assert.equal(Number(legacyRows), 1, "造出的旧库应含 1 章");

    const backups = () =>
      fs.readdirSync(dir).filter((name) => name.startsWith("legacy.backup-v13-") && name.endsWith(".db"));

    db.getDb();
    assert.equal(db.get("PRAGMA user_version").user_version, 19, "v13 必须自动升到 v19");
    assert.equal(backups().length, 1, "升级前必须生成一份同目录快照");

    const snapshotFile = path.join(dir, backups()[0]);
    const snapshot = rawOpen(snapshotFile);
    const snapshotRows = snapshot.prepare("SELECT title FROM chapters").all();
    snapshot.close();
    assert.deepEqual(snapshotRows.map((row) => row.title), ["旧章节"], "快照必须包含升级前的历史行");

    assert.equal(repo.getNovel(legacyNovel.id)?.title, "旧库书稿", "升级后历史数据必须无损");
    assert.equal(repo.getChapter(legacyChapter.id)?.content, "<p>旧正文</p>");

    for (let attempt = 0; attempt < 3; attempt += 1) {
      db.closeDatabase();
      const again = rawOpen(dbPathC);
      again.exec("PRAGMA user_version = 13");
      again.close();
      db.getDb();
    }
    assert.equal(backups().length, 3, "升级快照最多保留最近 3 份");
    assert.equal(db.get("PRAGMA user_version").user_version, 19);
    assert.equal(repo.listChapters(legacyNovel.id).length, 1, "反复升级不得改变数据");
    console.log("[cr2a] G9 passed (v13 → v19 auto-upgrade, pre-migration snapshot, keep 3 backups, rows intact)");
  }

  /* ================================================================
   * G10 seed 幂等与示例作品结构
   * ============================================================== */
  {
    switchDatabase(dbPathB);
    await seed.ensureReady();
    assert.equal(seed.isReady(), true, "ensureReady 完成后必须置位");

    const novels = repo.listNovels();
    assert.equal(novels.length, 1, "首次启动必须恰好写入一部示例作品");
    const novel = novels[0];

    const volumes = repo.listVolumes(novel.id);
    assert.ok(volumes.length >= 2, `示例作品至少 2 卷，实际 ${volumes.length}`);

    const chapters = repo.listChapters(novel.id);
    assert.ok(chapters.length >= 4, `示例作品至少 4 章，实际 ${chapters.length}`);
    const written = chapters.filter((chapter) => chapter.content.trim().length > 0);
    assert.ok(written.length >= 4, `至少 4 章有非空正文，实际 ${written.length}`);
    for (const chapter of written) {
      assert.equal(
        chapter.wordCount,
        cn.countWords(chapter.content),
        `章节「${chapter.title}」的字数必须与正文口径一致`,
      );
      assert.equal(cn.countWords(chapter.content) > 0, true);
    }

    assert.ok(repo.listCharacters(novel.id).length >= 3, "示例作品要有角色卡");
    assert.ok(repo.listWorld(novel.id).length >= 2, "示例作品要有世界观条目");
    assert.ok(repo.listLocations(novel.id).length >= 1, "示例作品要有地点");
    assert.ok(repo.listForeshadows(novel.id).length >= 2, "示例作品要有伏笔");
    assert.ok(repo.listBlueprints(novel.id).length >= 1, "示例作品要有章纲");

    const outline = repo.getNovelOutline(novel.id, false);
    assert.ok(outline.premise.length > 0, "示例作品要有全书大纲前提");
    assert.ok(Array.isArray(outline.worldRules) && outline.worldRules.length > 0, "示例作品要有世界硬规则");

    const beforeCounts = {
      novels: repo.listNovels().length,
      chapters: repo.listChapters(novel.id).length,
      characters: repo.listCharacters(novel.id).length,
    };
    await seed.ensureReady();
    await seed.ensureReady();
    assert.deepEqual(
      {
        novels: repo.listNovels().length,
        chapters: repo.listChapters(novel.id).length,
        characters: repo.listCharacters(novel.id).length,
      },
      beforeCounts,
      "重复 ensureReady 不得重复插入默认数据",
    );

    // P1-01 回归：resetDemo 只能替换已登记的示例作品，绝不按书名/作者误删用户自建书稿
    const userBooks = ["长夜行", "潮信", "自建对照"].map((title) => {
      const book = repo.createNovel({ title, author: "独立作者甲", genre: "悬疑", synopsis: `${title} 的自建简介` });
      const chapter = repo.createChapter(book.id, { title: `${title}·第一章`, content: `<p>${title} 的自建正文</p>` }, { trackWriting: false });
      return { id: book.id, title, chapterId: chapter.id };
    });
    const previousDemoId = novel.id;
    const resetResult = seed.resetDemo();
    assert.equal(resetResult.ok, true, "resetDemo 应返回成功");
    assert.notEqual(resetResult.novelId, previousDemoId, "重置后应生成新的示例作品 ID");
    assert.equal(repo.getNovel(previousDemoId), undefined, "原登记示例作品应被替换删除");
    for (const book of userBooks) {
      const kept = repo.getNovel(book.id);
      assert.ok(kept, `用户自建书稿《${book.title}》不得被 resetDemo 误删`);
      assert.equal(kept.title, book.title);
      const keptChapter = repo.getChapter(book.chapterId);
      assert.ok(keptChapter, `用户自建书稿《${book.title}》的章节不得被级联清空`);
      assert.ok(keptChapter.content.includes(book.title), `用户自建书稿《${book.title}》正文必须 100% 完整保留`);
    }
    assert.equal(repo.listNovels().length, 4, "重置后应为 3 本用户自建书 + 1 本新示例作品");

    // 原创性：示例作品不得残留上游示例文本（本批次重写要求）
    assert.notEqual(novel.title, "潮信", "示例作品必须换成原创书名，不得沿用上游《潮信》");
    const allText = [novel.title, novel.subtitle, novel.synopsis, ...written.map((chapter) => chapter.content)].join("\n");
    for (const marker of ["周晚", "潮信", "陈伯", "小满", "顾衡"]) {
      assert.equal(allText.includes(marker), false, `示例作品不得出现上游人物/设定「${marker}」`);
    }
    console.log(`[cr2a] G10 passed (seed idempotent; demo book 「${novel.title}」 ${volumes.length} 卷 / ${chapters.length} 章 / 原创文本)`);
  }

  console.log("[cr2a] ALL GROUPS PASSED");
} catch (error) {
  console.error("[cr2a] FAILED:", error);
  process.exitCode = 1;
} finally {
  try {
    db.closeDatabase();
  } catch {
    /* 未打开时忽略 */
  }
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
}
