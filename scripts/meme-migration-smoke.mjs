/**
 * 梗库 Schema v19 迁移冒烟（纯本地临时库，不碰真实用户数据）：
 * - S01 空库冷启动：SCHEMA + 0→19 迁移，user_version=19，列齐全，memes.enabled 默认 false
 * - S02 v18 → v19 平滑升级：先造 v19 库写入旧式数据，再降级回 v18（删列 + user_version=18），最后用全新模块实例重新迁移
 * - S03 旧数据零丢失 + 新列安全回填（fermentation_stage / vitality_tier / audience_layer 必须为 NULL，严禁 seeded 或误分级）
 * - S04 meme_usages 出场轨迹扩展列可空、旧记录兼容；手动指定发酵阶段放行跳级与回退
 * - S05 备份校验库 openBackupDatabase() 能跑完 v19
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = process.cwd();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-meme-migration-"));
const dbPath = path.join(dir, "yanfield.db");
process.env.YANFIELD_DB_PATH = dbPath;
process.env.YANFIELD_DATA_DIR = dir;

const MEME_V19_COLUMNS = [
  "source_kind",
  "vitality_tier",
  "trigger_mechanisms",
  "carrier_form",
  "audience_layer",
  "origin_engine",
  "allowed_factions",
  "forbidden_factions",
  "propagation_path",
  "fermentation_stage",
  "literal_transparency",
  "shell_swap_ready",
];
const USAGE_V19_COLUMNS = ["fermentation_stage", "scene_summary", "characters", "anchor_detail"];

async function bundle(name) {
  const outfile = path.join(dir, `${name}.mjs`);
  await build({
    stdin: {
      contents: [
        'export * as db from "@/lib/db"',
        'export * as repo from "@/lib/repo"',
        'export * as memes from "@/lib/memes/repo"',
      ].join("\n"),
      resolveDir: root,
      sourcefile: `${name}-entry.ts`,
    },
    bundle: true,
    format: "esm",
    platform: "node",
    outfile,
    external: ["node:sqlite"],
    alias: { "@": path.join(root, "src/yanfield") },
    logLevel: "silent",
  });
  return import(pathToFileURL(outfile).href);
}

function columnsOf(mod, table) {
  return mod.db.all(`PRAGMA table_info(${table})`).map((row) => String(row.name));
}

try {
  // S01: 空库冷启动
  const first = await bundle("first");
  first.db.getDb();
  assert.equal(first.db.SCHEMA_VERSION, 19, `SCHEMA_VERSION 应为 19，实际 ${first.db.SCHEMA_VERSION}`);
  assert.equal(Number(first.db.get("PRAGMA user_version").user_version), 19, "冷启动后 user_version 应为 19");
  for (const column of MEME_V19_COLUMNS) {
    assert.ok(columnsOf(first, "memes").includes(column), `memes 缺少 v19 列 ${column}`);
  }
  for (const column of USAGE_V19_COLUMNS) {
    assert.ok(columnsOf(first, "meme_usages").includes(column), `meme_usages 缺少 v19 列 ${column}`);
  }
  assert.equal(first.repo.getSettings().memes.enabled, false, "memes.enabled 必须默认 false（零侵入）");
  console.log("[meme-migration] S01 passed (cold start -> v19 + columns + memes.enabled default false)");

  // 写入旧式数据（不带任何 v19 字段）
  const legacy = first.memes.createMeme({ phrase: "脚价", category: "行话", tags: ["漕运"], tone: "冷", intensity: "medium", adaptation: "auto", cooldownDays: 14, source: "码头苦力口头" });
  assert.equal(legacy.fermentationStage, null, "新建条目发酵阶段必须是 null（入库待埋）");
  const novel = first.repo.createNovel({ title: "迁移验收作品" });
  const volume = first.repo.createVolume(novel.id, { title: "第一卷" });
  const chapter = first.repo.createChapter(novel.id, { title: "第一章", volumeId: volume.id, content: "<p>陆沉盯着吃水线。</p>" });
  const usage = first.memes.recordMemeOccurrence({ memeId: legacy.id, novelId: novel.id, chapterId: chapter.id, sceneSummary: "码头验粮", characters: ["陆沉"], anchorDetail: "俯身看吃水线" });
  assert.equal(usage.chapterNum, 1);

  // S02: 降级回 v18（删索引 + 删列 + user_version=18），模拟旧库
  first.db.run("DROP INDEX IF EXISTS idx_memes_scope_stage");
  first.db.run("DROP INDEX IF EXISTS idx_memes_scope_tier");
  for (const column of MEME_V19_COLUMNS) first.db.run(`ALTER TABLE memes DROP COLUMN ${column}`);
  for (const column of USAGE_V19_COLUMNS) first.db.run(`ALTER TABLE meme_usages DROP COLUMN ${column}`);
  first.db.run("PRAGMA user_version = 18");
  assert.equal(Number(first.db.get("PRAGMA user_version").user_version), 18);
  assert.ok(!columnsOf(first, "memes").includes("vitality_tier"), "降级后 memes 不应再有 v19 列");
  console.log("[meme-migration] S02 passed (downgraded fixture to v18)");

  // S03 + S04: 全新模块实例重新打开 → v18 → v19 平滑升级
  const second = await bundle("second");
  second.db.getDb();
  assert.equal(Number(second.db.get("PRAGMA user_version").user_version), 19, "升级后 user_version 应为 19");
  for (const column of MEME_V19_COLUMNS) {
    assert.ok(columnsOf(second, "memes").includes(column), `升级后 memes 缺少列 ${column}`);
  }
  for (const column of USAGE_V19_COLUMNS) {
    assert.ok(columnsOf(second, "meme_usages").includes(column), `升级后 meme_usages 缺少列 ${column}`);
  }

  const migrated = second.memes.getMeme(legacy.id);
  assert.ok(migrated, "旧梗记录必须保留");
  assert.equal(migrated.phrase, "脚价", "旧数据必须零丢失");
  assert.equal(migrated.category, "行话");
  assert.deepEqual(migrated.tags, ["漕运"]);
  assert.equal(migrated.cooldownDays, 14);
  assert.equal(migrated.sourceKind, "meme", "回填安全默认来源类型");
  assert.equal(migrated.vitalityTier, null, "旧数据必须保持未分级（NULL），严禁回填 T3/T4 触发全库出戏红点");
  assert.equal(migrated.carrierForm, "construction");
  assert.equal(migrated.audienceLayer, null, "旧数据必须保持未分级（NULL）");
  assert.equal(migrated.literalTransparency, "medium");
  assert.equal(migrated.shellSwapReady, false);
  assert.equal(migrated.fermentationStage, null, "迁移回填严禁 seeded，必须保持 null（入库待埋）");
  assert.deepEqual(migrated.triggerMechanisms, []);
  assert.deepEqual(migrated.allowedFactions, []);
  assert.deepEqual(migrated.forbiddenFactions, []);
  assert.equal(migrated.propagationPath, "");
  assert.equal(migrated.originEngine, null);
  console.log("[meme-migration] S03 passed (v18 -> v19 upgrade + zero data loss + safe defaults)");

  const migratedUsages = second.memes.listMemeOccurrences({ memeId: legacy.id, novelId: novel.id });
  assert.equal(migratedUsages.length, 1, "旧出场记录必须保留");
  assert.equal(migratedUsages[0].chapterNum, 1);
  assert.equal(migratedUsages[0].fermentationStage, null, "旧出场记录的扩展列必须保持 NULL");
  assert.equal(migratedUsages[0].sceneSummary, null);
  assert.equal(migratedUsages[0].characters, null);
  assert.equal(migratedUsages[0].anchorDetail, null);

  // 迁移后新功能可用：推荐逐级阶段 + 手动指定（放行跳级/回退，仅用 stepwise 提示）+ 防雷上下文聚合
  assert.equal(second.memes.nextMemeFermentationStage(legacy.id), "seeded", "未埋设条目推荐下一阶段必须是 seeded");
  const seeded = second.memes.setMemeFermentationStage(legacy.id, "seeded");
  assert.equal(seeded.meme.fermentationStage, "seeded", "手动指定 seeded 必须写入成功");
  assert.equal(seeded.stepwise, true, "null -> seeded 属逐级推进，stepwise 应为 true");
  assert.equal(second.memes.nextMemeFermentationStage(legacy.id), "calibrated", "seeded 之后推荐 calibrated");
  const skipped = second.memes.setMemeFermentationStage(legacy.id, "recalled");
  assert.equal(skipped.meme.fermentationStage, "recalled", "跳级必须放行，不得抛错阻断写入");
  assert.equal(skipped.stepwise, false, "跳级时 stepwise 必须为 false，供 UI 给温和提示");
  const rolledBack = second.memes.setMemeFermentationStage(legacy.id, "calibrated");
  assert.equal(rolledBack.meme.fermentationStage, "calibrated", "回退必须放行");
  assert.equal(rolledBack.stepwise, false, "回退时 stepwise 必须为 false");
  const unplaced = second.memes.setMemeFermentationStage(legacy.id, null);
  assert.equal(unplaced.meme.fermentationStage, null, "手动回到入库待埋必须允许");
  assert.equal(unplaced.stepwise, false);
  const context = second.memes.listMemeGuardrailContext(novel.id);
  assert.equal(context.occurrencesByMemeId.get(legacy.id)?.length, 1);
  console.log("[meme-migration] S04 passed (meme_usages trajectory columns nullable + manual fermentation stage allows skip/rollback after upgrade)");

  // S05: 备份校验库能跑完 v19（openBackupDatabase 只执行 SCHEMA + 0→19 迁移，不写 user_version）
  const scratch = second.db.openBackupDatabase();
  const scratchColumns = scratch.prepare("PRAGMA table_info(memes)").all().map((row) => String(row.name));
  for (const column of MEME_V19_COLUMNS) {
    assert.ok(scratchColumns.includes(column), `备份校验库缺少 v19 列 ${column}`);
  }
  const scratchUsageColumns = scratch.prepare("PRAGMA table_info(meme_usages)").all().map((row) => String(row.name));
  for (const column of USAGE_V19_COLUMNS) {
    assert.ok(scratchUsageColumns.includes(column), `备份校验库 meme_usages 缺少 v19 列 ${column}`);
  }
  console.log("[meme-migration] S05 passed (openBackupDatabase reaches v19)");

  console.log("[meme-migration] ALL 5 GROUPS PASSED");
} finally {
  // Windows 下连接未释放时 WAL 文件会被锁，清理失败不得掩盖真实断言结果
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    /* 忽略临时目录清理失败 */
  }
}
