/**
 * 版本化迁移注册表。
 *
 * `MIGRATIONS[i]` 把库从 `user_version = i` 升到 `i + 1`；发布之后只允许**追加**，
 * 已上线的步骤不再修改——否则老用户的库会停在半新半旧的结构上。
 * `SCHEMA_VERSION` 由步骤数推导，当前为 19。
 *
 * 升级前后的一致性由 connection 层负责（先快照、再整体事务、失败全回滚），
 * 这里的每一步只做「改结构 / 搬数据」。
 */
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { DB } from "./connection";
import {
  CHAPTER_LOCK_SCHEMA,
  CHAPTER_VERSION_SCHEMA,
  CODEX_ORDER_SCHEMA,
  LOCATION_SCHEMA,
  MEME_SCHEMA,
  RAG_SCHEMA,
  REVIEW_SCHEMA,
  SANDBOX_SCHEMA,
  SPARK_SCHEMA,
  UNIVERSE_SCHEMA,
  WRITING_DAILY_SCHEMA,
  backfillFullTextIndex,
  createFullTextIndex,
} from "./schema";

export interface MigrationStep {
  /** 目标版本号：执行完这一步，user_version 应当等于 `version`。 */
  readonly version: number;
  /** 给日志与排错看的一句话说明。 */
  readonly label: string;
  up(db: DB): void;
}

/** 升级快照的保留份数。 */
export const MIGRATION_SNAPSHOT_KEEP = 3;

function columnsOf(db: DB, table: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return new Set(rows.map((row) => row.name));
}

function addColumnIfMissing(db: DB, table: string, column: string, ddl: string): void {
  if (columnsOf(db, table).has(column)) return;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
}

/** 旧地点卡没有类型字段，按名字后缀猜一个：作者后面可以自己改。 */
function guessLocationKind(title: string): string {
  if (/[国朝邦]$/.test(title)) return "country";
  if (/[州郡府省县地区]$/.test(title)) return "region";
  if (/[镇乡]$/.test(title)) return "town";
  if (/[村]$/.test(title)) return "village";
  if (/[渡口关驿]$/.test(title)) return "route";
  if (/[宫殿楼阁塔寺]$/.test(title)) return "building";
  if (/[城]$/.test(title)) return "city";
  return "region";
}

export const MIGRATIONS: readonly MigrationStep[] = [
  {
    version: 1,
    label: "基线：补齐版本化之前开发期数据库缺失的列",
    up(db) {
      for (const column of ["cached_input_tokens", "cache_reported_input_tokens"]) {
        addColumnIfMissing(db, "ai_logs", column, "INTEGER NOT NULL DEFAULT 0");
      }
      addColumnIfMissing(db, "world_settings", "importance", "TEXT NOT NULL DEFAULT 'medium'");
    },
  },
  {
    version: 2,
    label: "地点卡：场景发生的地方与世界观规则分开存",
    up(db) {
      db.exec(LOCATION_SCHEMA);
    },
  },
  {
    version: 3,
    label: "世界观去掉「地点」分类，旧 geography 条目并进地点卡",
    up(db) {
      const rows = db
        .prepare("SELECT * FROM world_settings WHERE category = 'geography'")
        .all() as Array<{
        id: string;
        novel_id: string;
        parent_id: string | null;
        title: string;
        importance: string | null;
        summary: string | null;
        content: string | null;
        tags: string | null;
        ai_visible: number | null;
        reveal_at_chapter: number | null;
        pinned: number | null;
        created_at: string;
        updated_at: string;
      }>;
      const novelOf = new Map(rows.map((row) => [row.id, row.novel_id]));
      const insert = db.prepare(
        `INSERT INTO locations (id,novel_id,name,kind,importance,summary,sensory,tags,ai_visible,reveal_at_chapter,pinned,created_at,updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      );
      for (const row of rows) {
        const importance = row.importance === "high" || row.importance === "low" ? row.importance : "medium";
        insert.run(
          row.id,
          row.novel_id,
          row.title,
          guessLocationKind(row.title),
          importance,
          row.summary ?? "",
          row.content ?? "",
          row.tags ?? "[]",
          row.ai_visible ?? 1,
          row.reveal_at_chapter,
          row.pinned ?? 0,
          row.created_at,
          row.updated_at,
        );
      }
      // 目标行全部写完之后再补层级：外键就不依赖旧行的读取顺序。
      const setParent = db.prepare("UPDATE locations SET parent_id = ? WHERE id = ?");
      for (const row of rows) {
        if (row.parent_id && novelOf.get(row.parent_id) === row.novel_id) setParent.run(row.parent_id, row.id);
      }
      db.exec(
        "UPDATE world_settings SET parent_id = NULL WHERE parent_id IN (SELECT id FROM world_settings WHERE category = 'geography')",
      );
      db.exec("DELETE FROM world_settings WHERE category = 'geography'");
    },
  },
  {
    version: 4,
    label: "地点层级化：settlement 拆进 town",
    up(db) {
      db.exec("UPDATE locations SET kind = 'town' WHERE kind = 'settlement'");
    },
  },
  {
    version: 5,
    label: "章纲加悬念 / 转折强度",
    up(db) {
      addColumnIfMissing(db, "chapter_blueprints", "suspense", "TEXT NOT NULL DEFAULT 'medium'");
      addColumnIfMissing(db, "chapter_blueprints", "twist", "TEXT NOT NULL DEFAULT 'medium'");
    },
  },
  {
    version: 6,
    label: "资料列表顺序独立成表",
    up(db) {
      db.exec(CODEX_ORDER_SCHEMA);
    },
  },
  {
    version: 7,
    label: "章节正文版本历史",
    up(db) {
      db.exec(CHAPTER_VERSION_SCHEMA);
    },
  },
  {
    version: 8,
    label: "FTS5 全文索引（trigram，适合中文子串）",
    up(db) {
      createFullTextIndex(db);
      backfillFullTextIndex(db);
    },
  },
  {
    version: 9,
    label: "本地 RAG 分块与向量",
    up(db) {
      db.exec(RAG_SCHEMA);
    },
  },
  {
    version: 10,
    label: "闪念收件箱",
    up(db) {
      db.exec(SPARK_SCHEMA);
    },
  },
  {
    version: 11,
    label: "系列宇宙、地图迁徙、道具账本、情绪板与图片资产",
    up(db) {
      db.exec(UNIVERSE_SCHEMA);
    },
  },
  {
    version: 12,
    label: "吃书体检、原创存证与试读批注",
    up(db) {
      db.exec(REVIEW_SCHEMA);
    },
  },
  {
    version: 13,
    label: "编剧圆桌与剧情沙盘分支",
    up(db) {
      db.exec(SANDBOX_SCHEMA);
    },
  },
  {
    version: 14,
    label: "按作品记录每日正文净变化",
    up(db) {
      db.exec(WRITING_DAILY_SCHEMA);
    },
  },
  {
    version: 15,
    label: "章节级不可变金句",
    up(db) {
      db.exec(CHAPTER_LOCK_SCHEMA);
    },
  },
  {
    version: 16,
    label: "锁金句是否在同章重复",
    up(db) {
      addColumnIfMissing(db, "chapter_locks", "ambiguous", "INTEGER NOT NULL DEFAULT 0");
    },
  },
  {
    version: 17,
    label: "章节快照保存当时的锁金句",
    up(db) {
      addColumnIfMissing(db, "chapter_versions", "locks", "TEXT");
    },
  },
  {
    version: 18,
    label: "梗库、单书分类订阅与使用记录",
    up(db) {
      db.exec(MEME_SCHEMA);
    },
  },
  {
    version: 19,
    label: "梗库四维分级、发酵追踪与防雷自检字段（复用 meme_usages 扩展，不新建平行表）",
    up(db) {
      const memeColumns: Array<[string, string]> = [
        // 四维坐标来源类型（argot/meme/allusion/trend_core），与 settings JSON 里的同步源 kind 无关。
        ["source_kind", "TEXT NOT NULL DEFAULT 'meme'"],
        // 生命力分档可空：NULL = 未分级，避免旧数据全库误报红点。
        ["vitality_tier", "TEXT"],
        ["trigger_mechanisms", "TEXT NOT NULL DEFAULT '[]'"],
        ["carrier_form", "TEXT NOT NULL DEFAULT 'construction'"],
        ["audience_layer", "TEXT"],
        ["origin_engine", "TEXT"],
        ["allowed_factions", "TEXT NOT NULL DEFAULT '[]'"],
        ["forbidden_factions", "TEXT NOT NULL DEFAULT '[]'"],
        ["propagation_path", "TEXT NOT NULL DEFAULT ''"],
        // NULL = 入库待埋；只有作者标记或首次正文埋设后才进入发酵流转。
        ["fermentation_stage", "TEXT"],
        ["literal_transparency", "TEXT NOT NULL DEFAULT 'medium'"],
        ["shell_swap_ready", "INTEGER NOT NULL DEFAULT 0"],
      ];
      for (const [name, ddl] of memeColumns) addColumnIfMissing(db, "memes", name, ddl);

      const usageColumns: Array<[string, string]> = [
        ["fermentation_stage", "TEXT"],
        ["scene_summary", "TEXT"],
        ["characters", "TEXT"],
        ["anchor_detail", "TEXT"],
      ];
      for (const [name, ddl] of usageColumns) addColumnIfMissing(db, "meme_usages", name, ddl);

      db.exec("CREATE INDEX IF NOT EXISTS idx_memes_scope_stage ON memes(COALESCE(novel_id, ''), fermentation_stage)");
      db.exec("CREATE INDEX IF NOT EXISTS idx_memes_scope_tier ON memes(COALESCE(novel_id, ''), vitality_tier)");
    },
  },
];

export const SCHEMA_VERSION = MIGRATIONS.length;

export function readUserVersion(db: DB): number {
  return Number((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version);
}

export function writeUserVersion(db: DB, version: number): void {
  db.exec(`PRAGMA user_version = ${version}`);
}

/** 从 `from` 顺序执行到最新版本（供备份校验用的内存库与升级流程共用）。 */
export function applyMigrations(db: DB, from: number): void {
  for (let index = from; index < SCHEMA_VERSION; index += 1) MIGRATIONS[index].up(db);
}

/* ------------------------------------------------------------------ *
 * 升级前快照
 * ------------------------------------------------------------------ */

const SNAPSHOT_SUFFIX = /^\d+-\d{8}(?:-\d{6}|T\d{9}Z-[a-f0-9-]{36})\.db$/;

function snapshotPrefix(dbPath: string): { dir: string; prefix: string } {
  return {
    dir: path.dirname(dbPath),
    prefix: `${path.basename(dbPath, path.extname(dbPath))}.backup-v`,
  };
}

/**
 * 用 `VACUUM INTO` 落一份整库快照：它会把已提交的 WAL 内容一并写进去，
 * 因此无需先 checkpoint。快照失败必须中断升级——宁可不升，也不能没有退路。
 */
export function snapshotBeforeMigrate(db: DB, dbPath: string, from: number): void {
  const { dir, prefix } = snapshotPrefix(dbPath);
  const stamp = new Date().toISOString().replace(/[-:.]/g, "");
  const target = path.join(dir, `${prefix}${from}-${stamp}-${randomUUID()}.db`);
  try {
    db.prepare("VACUUM INTO ?").run(target);
    if (process.platform !== "win32") fs.chmodSync(target, 0o600);
  } catch {
    throw new Error("无法创建升级前的数据库备份，升级已停止。请检查磁盘空间和数据库目录的写入权限后重试");
  }
}

/** 只保留最近 N 份升级快照；清理失败不影响升级结果。 */
export function pruneMigrationSnapshots(dbPath: string): void {
  const { dir, prefix } = snapshotPrefix(dbPath);
  try {
    const stale = fs
      .readdirSync(dir)
      .filter((name) => name.startsWith(prefix) && SNAPSHOT_SUFFIX.test(name.slice(prefix.length)))
      .map((name) => ({ name, time: fs.statSync(path.join(dir, name)).mtimeMs }))
      .sort((left, right) => right.time - left.time)
      .slice(MIGRATION_SNAPSHOT_KEEP);
    for (const file of stale) fs.unlinkSync(path.join(dir, file.name));
  } catch {
    /* 下次升级再清 */
  }
}
