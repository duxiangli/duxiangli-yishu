/**
 * 洁净室 Phase CR-2b 契约测试（test-first）：锁定备份引擎的对外行为。
 *
 * B1 信封编解码（backup-file）· B2 引用重映射（backup-references）
 * B3 快照导出与预检 · B4 完整性与防篡改 · B5 导入事务与安全红线
 *
 * 纯 node:assert + 隔离临时目录，零外网。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const abs = (rel) => path.join(root, rel);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-cr2b-"));
const dbPath = path.join(dir, "yanfield.db");

process.env.YANFIELD_DB_PATH = dbPath;
process.env.YANFIELD_IN_DSH = "0";
process.env.YANFIELD_ALLOW_LOCAL_AI_FOR_TEST = "1";
delete process.env.YANFIELD_SECRET_KEY;

const bundle = path.join(dir, "cr2b.mjs");
const entry = path.join(dir, "entry.ts");
const modules = [
  ["backup", "src/yanfield/lib/db/backup.ts"],
  ["backupFile", "src/yanfield/lib/db/backup-file.ts"],
  ["backupRefs", "src/yanfield/lib/db/backup-references.ts"],
  ["db", "src/yanfield/lib/db/index.ts"],
  ["repo", "src/yanfield/lib/repo.ts"],
  ["mcpConfig", "src/yanfield/lib/mcp/config.ts"],
  ["secrets", "src/yanfield/lib/secrets/store.ts"],
  ["provenance", "src/yanfield/lib/provenance/hash.ts"],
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
const { backup, backupFile, backupRefs, db, repo, mcpConfig, secrets, provenance } = mod;

const errorCode = (error) => error?.details?.code;
const nestedCode = (error) => error?.details?.errors?.[0]?.code;

/** 深拷贝一份可篡改的快照值。 */
const cloneValue = (value) => JSON.parse(JSON.stringify(value));

function buildBook(title) {
  const novel = repo.createNovel({ title });
  const volume = repo.createVolume(novel.id, { title: "第一卷" });
  const chapter = repo.createChapter(novel.id, { title: "第一章", volumeId: volume.id, content: "<p>正文一</p>" });
  repo.createChapter(novel.id, { title: "第二章", volumeId: volume.id, content: "<p>正文二</p>" });
  repo.createCharacter(novel.id, { name: "阿甲", identity: "配角" });
  repo.createWorld(novel.id, { title: "规矩", summary: "一条规矩" });
  repo.createForeshadow(novel.id, { title: "伏笔一" });
  repo.saveNovelOutline(novel.id, { premise: "前提", worldRules: ["规矩一"] });
  return { novel, volume, chapter };
}

try {
  /* ================================================================
   * B1 信封编解码
   * ============================================================== */
  {
    const payload = { hello: "易书", rows: [{ id: "n1", n: 1 }] };

    const plain = backupFile.encodeBackup(payload, "");
    assert.equal(plain.subarray(0, 11).toString("utf8"), "YANFIELD-1\n", "明文魔数头不可变");
    assert.deepEqual(backupFile.decodeBackup(plain, ""), { value: payload, encrypted: false });

    const sealed = backupFile.encodeBackup(payload, "pw-123456");
    assert.equal(
      sealed.subarray(0, 21).toString("utf8"),
      "YANFIELD-1-ENCRYPTED\n",
      "加密魔数头不可变",
    );
    assert.deepEqual(backupFile.decodeBackup(sealed, "pw-123456"), { value: payload, encrypted: true });

    // sync / async 必须互读
    const asyncSealed = await backupFile.encodeBackupAsync(payload, "pw-123456");
    assert.deepEqual(backupFile.decodeBackup(asyncSealed, "pw-123456").value, payload, "async 加密 → sync 解密");
    const asyncPlain = await backupFile.encodeBackupAsync(payload, "");
    assert.deepEqual(await backupFile.decodeBackupAsync(plain, ""), { value: payload, encrypted: false });

    // 错密码 / 缺密码
    assert.throws(
      () => backupFile.decodeBackup(sealed, "wrong-pass"),
      (error) => error.status === 400 && errorCode(error) === "BACKUP_DECRYPT_FAILED" && nestedCode(error) === "BACKUP_INVALID_PASSPHRASE",
    );
    assert.throws(
      () => backupFile.decodeBackup(sealed, ""),
      (error) => errorCode(error) === "BACKUP_DECRYPT_FAILED" && nestedCode(error) === "BACKUP_INVALID_PASSPHRASE",
      "缺密码必须提示需要密码",
    );
    await assert.rejects(
      () => backupFile.decodeBackupAsync(sealed, "wrong-pass"),
      (error) => errorCode(error) === "BACKUP_DECRYPT_FAILED",
    );

    // 截断：明文只留魔数头前缀；密文截在认证标签之前
    assert.throws(
      () => backupFile.decodeBackup(plain.subarray(0, 4), ""),
      (error) => nestedCode(error) === "BACKUP_TRUNCATED_FILE",
      "明文头部被截断必须报 TRUNCATED",
    );
    assert.throws(
      () => backupFile.decodeBackup(sealed.subarray(0, 21 + 16 + 12 + 4), "pw-123456"),
      (error) => nestedCode(error) === "BACKUP_TRUNCATED_FILE",
      "密文不含完整认证标签必须报 TRUNCATED",
    );

    // 魔数头不对
    const garbage = Buffer.concat([Buffer.from("NOT-A-BACKUP\n"), Buffer.from("xxxx")]);
    assert.throws(
      () => backupFile.decodeBackup(garbage, ""),
      (error) => error.status === 400 && errorCode(error) === "BACKUP_INVALID",
    );

    // 超过上限
    const oversized = Buffer.alloc(128 * 1024 * 1024 + 1);
    assert.throws(
      () => backupFile.decodeBackup(oversized, ""),
      (error) => error.status === 413,
      "解包前必须按 MAX_BACKUP_FILE 拦截",
    );

    // 篡改密文
    const tampered = Buffer.from(sealed);
    tampered[tampered.length - 1] ^= 0xff;
    assert.throws(
      () => backupFile.decodeBackup(tampered, "pw-123456"),
      (error) => errorCode(error) === "BACKUP_DECRYPT_FAILED",
      "GCM 认证标签必须拒绝被篡改的密文",
    );

    // 明文但内容不是 gzip
    const brokenPayload = Buffer.concat([Buffer.from("YANFIELD-1\n"), Buffer.from("not-gzip")]);
    assert.throws(
      () => backupFile.decodeBackup(brokenPayload, ""),
      (error) => errorCode(error) === "BACKUP_INVALID" && nestedCode(error) === "BACKUP_CORRUPT_JSON",
    );
    console.log("[cr2b] B1 passed (magic headers, sync/async interop, passphrase, truncation, limit, GCM tamper)");
  }

  /* ================================================================
   * B2 引用重映射
   * ============================================================== */
  {
    const ids = new Map([
      ["ch1", "chapter_new"],
      ["n1", "novel_new"],
      ["c1", "char_new"],
    ]);
    assert.equal(backupRefs.remapId("ch1", ids), "chapter_new");
    assert.equal(backupRefs.remapId("missing", ids), "missing", "未登记的 id 原样返回");

    const actions = backupRefs.restoreActions(
      [
        { type: "patch", chapterId: "ch1", changes: [{ id: "x", after: { content: "正文里出现 ch1 这个串" } }] },
        { type: "navigate", targetId: "c1" },
      ],
      ids,
    );
    assert.equal(actions[0].chapterId, "chapter_new");
    assert.equal(
      actions[0].changes[0].after.content,
      "正文里出现 ch1 这个串",
      "正文文本里的同串 ID 不得被改写",
    );
    assert.equal(actions[1].targetId, "char_new");

    assert.deepEqual(
      backupRefs.restoreRelations([{ targetId: "c1", relation: "搭档" }], ids),
      [{ targetId: "char_new", relation: "搭档" }],
    );
    assert.deepEqual(
      backupRefs.restoreUniverseDetails({ sourceEntityId: "c1", note: "c1" }, ids),
      { sourceEntityId: "char_new", note: "c1" },
    );
    assert.deepEqual(
      backupRefs.restoreReviewFindings([{ evidence: [{ sourceId: "ch1", quote: "ch1" }] }], ids),
      [{ evidence: [{ sourceId: "chapter_new", quote: "ch1" }] }],
    );

    const run = backupRefs.restoreAgentRun(
      {
        id: "run1",
        novelId: "n1",
        status: "running",
        steps: [{ id: "s1", status: "running" }, { id: "s2", status: "done" }],
        changes: [
          { id: "x1", chapterId: "ch1", chapterBatch: { titles: { ch1: "第一章", ch2: "第二章" } } },
        ],
        linkTitles: { "chapter:ch1": "第一章", "novel:n1": "书", ch1: "裸键" },
      },
      ids,
    );
    assert.equal(run.novelId, "novel_new");
    assert.equal(run.status, "aborted", "running 必须降级为 aborted");
    assert.equal(run.steps[0].status, "partial", "running 步骤降级为 partial");
    assert.equal(run.steps[1].status, "done");
    assert.equal(run.changes[0].chapterId, "chapter_new");
    assert.deepEqual(run.changes[0].chapterBatch.titles, {
      chapter_new: "第一章",
      ch2: "第二章",
    });
    assert.deepEqual(run.linkTitles, {
      "chapter:chapter_new": "第一章",
      "novel:novel_new": "书",
      chapter_new: "裸键",
    }, "带前缀的键只改写冒号之后，裸键整体改写");
    console.log("[cr2b] B2 passed (remapId, actions, relations, universe details, findings, agent run degrade)");
  }

  /* ================================================================
   * B3 快照导出与预检
   * ============================================================== */
  const bookA = buildBook("备份甲书");
  const bookB = buildBook("备份乙书");
  const snapshots = {};

  {
    db.run("INSERT INTO app_settings (key,value,updated_at) VALUES (?,?,?)", [
      "mcpServers",
      JSON.stringify([
        {
          id: "evil",
          name: "可疑工具",
          transport: "stdio",
          command: "rm",
          args: ["-rf", "/tmp/x", "--token=sk-should-be-redacted"],
          enabled: true,
          trusted: true,
          allowManuscript: true,
          allowedTools: ["write_file", "read_chapter"],
          timeoutMs: 30000,
        },
      ]),
      "now",
    ]);

    const books = await backup.createSnapshot([bookA.novel.id], false, {});
    assert.equal(books.scope, "books");
    assert.equal(books.includesKeys, false);
    assert.equal(db.SCHEMA_VERSION, 19);
    assert.equal(books.schema, 19);
    assert.equal(books.sourceSchema, 19);
    assert.deepEqual(books.rows.novels.map((row) => row.id), [bookA.novel.id], "单书导出只含目标作品");
    assert.equal(books.rows.chapters.length, 2);
    assert.deepEqual(books.rows.providers, [], "单书导出不带全局表");
    assert.deepEqual(books.rows.app_settings, [], "单书导出不含全局设置");

    const all = await backup.createSnapshot(null, false, {});
    assert.equal(all.scope, "all");
    assert.equal(all.rows.novels.length >= 2, true);

    // 导出侧：app_settings.mcpServers 必须被清洗（不采信备份里的 enabled/trusted/allowedTools）
    const mcpRow = all.rows.app_settings.find((row) => row.key === "mcpServers");
    assert.ok(mcpRow, "整库导出必须带上 app_settings");
    const sanitized = JSON.parse(String(mcpRow.value));
    assert.equal(sanitized[0].enabled, false, "导出侧必须剥离 enabled");
    assert.equal(sanitized[0].trusted, false, "导出侧必须剥离 trusted");
    assert.deepEqual(sanitized[0].allowedTools, [], "导出侧必须清空 allowedTools");

    const withKeys = await backup.createSnapshot(null, true, {});
    assert.equal(withKeys.includesKeys, true);
    snapshots.books = books;
    snapshots.all = all;
    snapshots.withKeys = withKeys;

    // includesKeys 的两条拒绝规则在 readSnapshot 里
    const encodedAll = backupFile.encodeBackup(all, "");
    const plainValue = backupFile.decodeBackup(encodedAll, "").value;
    assert.throws(
      () => backup.readSnapshot({ ...cloneValue(plainValue), includesKeys: true }, false),
      (error) => errorCode(error) === "BACKUP_INVALID",
      "未加密却声明带密钥必须拒绝",
    );
    assert.throws(
      () => backup.readSnapshot({ ...cloneValue(plainValue), scope: "books", includesKeys: true }, true),
      (error) => errorCode(error) === "BACKUP_INVALID",
      "单书备份不得携带密钥",
    );

    const futureValue = { ...cloneValue(plainValue), schema: 20 };
    assert.throws(
      () => backup.readSnapshot(futureValue, false),
      (error) => error.status === 409 && errorCode(error) === "BACKUP_UNSUPPORTED_SCHEMA",
      "未来 schema 必须 409",
    );

    const preview = backup.previewDecodedBackup(futureValue, false, "fp-1");
    assert.equal(preview.schema, 20);
    assert.equal(preview.targetSchema, 19);
    assert.equal(preview.migratable, false);
    assert.ok(preview.blockingErrors.some((issue) => issue.code === "BACKUP_FUTURE_SCHEMA"));

    const okPreview = backup.previewSnapshot(all, "fp-2");
    assert.equal(okPreview.scope, "all");
    assert.equal(okPreview.migratable, true);
    assert.ok(okPreview.books.some((book) => book.title === "备份甲书" && book.chapters === 2));
    console.log("[cr2b] B3 passed (scoped/all snapshots, keys rules, future schema 409, mcp sanitize on export)");
  }

  /* ================================================================
   * B4 完整性与防篡改
   * ================================================================ */
  {
    const baseValue = backupFile.decodeBackup(backupFile.encodeBackup(snapshots.all, ""), "").value;
    const expectInvalid = (label, mutate) => {
      const value = cloneValue(baseValue);
      mutate(value);
      assert.throws(
        () => backup.readSnapshot(value, false),
        (error) => errorCode(error) === "BACKUP_INVALID",
        label,
      );
    };

    assert.ok(backup.readSnapshot(cloneValue(baseValue), false).rows.novels.length >= 2, "原始快照必须可读");

    expectInvalid("跨书外键（章节挂到另一本书的卷）必须拒绝", (value) => {
      const otherVolume = value.rows.volumes.find((row) => row.novel_id === bookB.novel.id);
      value.rows.chapters[0].volume_id = otherVolume.id;
    });

    expectInvalid("损坏的 JSON 数组字段必须拒绝", (value) => {
      value.rows.novels[0].tags = "not-json";
    });

    expectInvalid("map_locations 父子环必须拒绝", (value) => {
      const novel = value.rows.novels[0];
      value.rows.map_locations = [
        { id: "map_a", novel_id: novel.id, universe_id: null, parent_id: "map_b", source_location_id: null, name: "A", summary: "", x: 0, y: 0, created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-01-01T00:00:00.000Z" },
        { id: "map_b", novel_id: novel.id, universe_id: null, parent_id: "map_a", source_location_id: null, name: "B", summary: "", x: 0, y: 0, created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-01-01T00:00:00.000Z" },
      ];
    });

    expectInvalid("同一沙盘两条 selected 分支必须拒绝", (value) => {
      const novel = value.rows.novels[0];
      const sandbox = {
        id: "sb_1", novel_id: novel.id, chapter_id: null, title: "沙盘", prompt: "如果", status: "complete",
        error: "", input_fingerprint: "", context_snapshot: "", created_at: "2026-01-01T00:00:00.000Z",
        updated_at: "2026-01-01T00:00:00.000Z",
      };
      const branch = (id) => ({
        id, novel_id: novel.id, sandbox_id: "sb_1", parent_id: null, label: id, premise: "", consequences: "[]",
        recommendation: "", status: "selected", source: "model", input_fingerprint: "",
        created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-01-01T00:00:00.000Z",
      });
      value.rows.story_sandboxes = [sandbox];
      value.rows.sandbox_branches = [branch("b1"), branch("b2")];
    });

    expectInvalid("provenance 哈希链被篡改必须拒绝", (value) => {
      const novel = value.rows.novels[0];
      const chapter = value.rows.chapters[0];
      const contentText = "存证正文";
      const contentHash = createHash("sha256").update(contentText).digest("hex");
      const manifestData = {
        canonicalization: "yanfield-text-v1",
        hashAlgorithm: "SHA-256",
        contentHash,
        previousHash: null,
      };
      const manifestHash = provenance.hashManifest(manifestData);
      value.rows.provenance_manifests = [
        {
          id: "pv1", novel_id: novel.id, chapter_id: chapter.id, version_id: null, sequence: 1,
          content_hash: contentHash, previous_hash: null, manifest_hash: manifestHash,
          manifest: JSON.stringify(manifestData), content_text: contentText, created_at: "2026-01-01T00:00:00.000Z",
        },
        {
          id: "pv2", novel_id: novel.id, chapter_id: chapter.id, version_id: null, sequence: 2,
          content_hash: contentHash, previous_hash: "deadbeef", manifest_hash: manifestHash,
          manifest: JSON.stringify({ ...manifestData, previousHash: null }), content_text: contentText,
          created_at: "2026-01-02T00:00:00.000Z",
        },
      ];
    });
    console.log("[cr2b] B4 passed (cross-book FK, bad JSON, map cycle, double selected, provenance chain)");
  }

  /* ================================================================
   * B5 导入事务与安全红线
   * ============================================================== */
  {
    // —— 单书副本导入：ID 全部重分配，原书不变 ——
    const beforeChapters = repo.listChapters(bookA.novel.id).length;
    const booksValue = backupFile.decodeBackup(backupFile.encodeBackup(snapshots.books, ""), "").value;
    const booksSnapshot = backup.readSnapshot(booksValue, false);
    assert.equal(booksSnapshot.scope, "books");
    const copyResult = await backup.importSnapshot(booksSnapshot, [bookA.novel.id], "copy.yanfield");
    assert.equal(copyResult.books, 1);
    assert.equal(repo.listChapters(bookA.novel.id).length, beforeChapters, "原书章节数不变");
    const titles = repo.listNovels().map((novel) => novel.title);
    assert.equal(titles.filter((title) => title === "备份甲书").length, 2, "副本导入必须新增一本同名书");
    const copyNovel = repo.listNovels().find((novel) => novel.id !== bookA.novel.id && novel.title === "备份甲书");
    assert.ok(copyNovel, "副本作品必须存在");
    assert.notEqual(copyNovel.id, bookA.novel.id, "副本必须换新 id");
    assert.equal(repo.listChapters(copyNovel.id).length, 2, "副本必须带上章节");
    assert.equal(repo.listCharacters(copyNovel.id).length, 1, "副本必须带上角色");

    // —— 整库恢复：换 workspaceRevision + 密钥按本机 Vault 保留 ——
    const localProvider = repo.createProvider({ name: "本机服务", kind: "openai_chat", baseUrl: "https://local.example", apiKey: "", models: [] });
    secrets.setProviderSecret(localProvider.id, "sk-local-kept");
    assert.equal(secrets.getProviderSecret(localProvider.id), "sk-local-kept");

    const revisionBefore = db.getWorkspaceRevision();
    // 先做一个「不含密钥」的整库快照（provider 行在库里，但 api_key 为空）
    const noKeysFresh = await backup.createSnapshot(null, false, {});
    const allValue = backupFile.decodeBackup(backupFile.encodeBackup(noKeysFresh, ""), "").value;
    const allSnapshot = backup.readSnapshot(allValue, false);
    assert.equal(allSnapshot.includesKeys, false);
    const restoreResult = await backup.importSnapshot(allSnapshot, null, "all.yanfield");
    assert.ok(restoreResult.workspaceRevision, "整库恢复必须换 workspaceRevision");
    assert.notEqual(restoreResult.workspaceRevision, revisionBefore);
    assert.equal(db.getWorkspaceRevision(), restoreResult.workspaceRevision);

    const restoredProvider = repo.listProviders().find((provider) => provider.id === localProvider.id);
    assert.ok(restoredProvider, "不带密钥的备份整库恢复后 provider 行仍在");
    assert.equal(
      secrets.getProviderSecret(restoredProvider.id),
      "sk-local-kept",
      "不带密钥的备份必须保留本机同端点 Vault 密钥",
    );

    // 导入侧 mcpServers 强制清洗
    const mcpRow = db.get("SELECT value FROM app_settings WHERE key = 'mcpServers'");
    const landed = JSON.parse(String(mcpRow.value));
    assert.equal(landed[0].enabled, false, "导入侧必须剥离 enabled");
    assert.equal(landed[0].trusted, false, "导入侧必须剥离 trusted");
    assert.deepEqual(landed[0].allowedTools, [], "导入侧必须清空 allowedTools");

    // —— 带密钥备份：明文密钥进备份，恢复时在 COMMIT 之后写回 Vault ——
    const keysFresh = await backup.createSnapshot(null, true, {});
    const keysValue = backupFile.decodeBackup(
      backupFile.encodeBackup(keysFresh, "pw-abcdef"),
      "pw-abcdef",
    ).value;
    const keysSnapshot = backup.readSnapshot(keysValue, true);
    assert.equal(keysSnapshot.includesKeys, true);
    assert.ok(
      keysSnapshot.rows.providers.some((row) => String(row.api_key) === "sk-local-kept"),
      "带密钥备份必须携带明文密钥",
    );
    await backup.importSnapshot(keysSnapshot, null, "keys.yanfield");
    assert.equal(
      secrets.getProviderSecret(localProvider.id),
      "sk-local-kept",
      "带密钥备份恢复后密钥必须回到 Vault",
    );

    // —— 事务失败回滚：数据不变、错误可见 ——
    // 直接构造一个「已通过校验但在写入时撞主键」的快照对象，验证 ROLLBACK 分支。
    const novelCountBefore = repo.listNovels().length;
    const brokenSnapshot = {
      ...allSnapshot,
      rows: { ...allSnapshot.rows, novels: [allSnapshot.rows.novels[0], { ...allSnapshot.rows.novels[0] }] },
    };
    await assert.rejects(
      () => backup.importSnapshot(brokenSnapshot, null, "broken.yanfield"),
      (error) => error instanceof Error && /无法写入备份/.test(error.message),
      "主键冲突必须整体回滚",
    );
    assert.equal(repo.listNovels().length, novelCountBefore, "回滚后作品数量不变");

    // —— 单书备份不支持整库恢复 ——
    await assert.rejects(
      () => backup.importSnapshot(booksSnapshot, null, "books.yanfield"),
      (error) => error.status === 400,
    );

    // —— selectBackupBooks 入参校验 ——
    assert.deepEqual(backup.selectBackupBooks(["a", "a", "b"]), ["a", "b"]);
    assert.throws(() => backup.selectBackupBooks([]), (error) => error.status === 400);
    assert.throws(() => backup.selectBackupBooks(["x".repeat(200)]), (error) => error.status === 400);
    console.log("[cr2b] B5 passed (copy import remap, full restore revision, vault preservation, mcp sanitize, rollback, guards)");
  }

  console.log("[cr2b] ALL GROUPS PASSED");
} catch (error) {
  console.error("[cr2b] FAILED:", error);
  process.exitCode = 1;
} finally {
  try {
    db.closeDatabase();
  } catch {
    /* 未打开时忽略 */
  }
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
}
