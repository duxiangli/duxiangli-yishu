/**
 * SQLite 连接与会话层：进程内单例、PRAGMA 基线、版本化升级、嵌套事务与查询助手。
 *
 * 依赖方向（零环）：connection → schema / migrations / path；
 * `provider-credentials` 只收一个 db 取值器，反向不依赖本模块。
 */
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getDbPath } from "./path";
import { createBaseSchema } from "./schema";
import {
  SCHEMA_VERSION,
  applyMigrations,
  pruneMigrationSnapshots,
  readUserVersion,
  snapshotBeforeMigrate,
  writeUserVersion,
} from "./migrations";
import { migrateLegacyProviderKeys, registerDefaultDbGetter } from "@/lib/secrets/provider-credentials";

export type DB = DatabaseSync;
export type Row = Record<string, unknown>;

const WORKSPACE_REVISION_KEY = "workspace.revision";
const BUSY_TIMEOUT_MS = 5000;
const NEWER_DATABASE_ERROR = "数据库由更新版本的易书创建，请升级易书后再打开";

let instance: DB | null = null;
let transactionDepth = 0;

/* ------------------------------------------------------------------ *
 * PRAGMA
 * ------------------------------------------------------------------ */

function enableWal(db: DB): void {
  db.exec("PRAGMA journal_mode = WAL");
}

function enableForeignKeys(db: DB): void {
  db.exec("PRAGMA foreign_keys = ON");
}

function hasAnyTable(db: DB): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' LIMIT 1").get());
}

/** 非 Windows 上把库目录收到 0700、库文件收到 0600（失败只当尽力而为）。 */
function restrictPermissions(dbPath: string): void {
  if (process.platform === "win32") return;
  try {
    fs.chmodSync(path.dirname(dbPath), 0o700);
  } catch {
    /* 目录可能是共享的，跳过 */
  }
  for (const file of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
    try {
      fs.chmodSync(file, 0o600);
    } catch {
      /* 文件尚未生成 */
    }
  }
}

/* ------------------------------------------------------------------ *
 * 升级
 * ------------------------------------------------------------------ */

/**
 * 把库推进到 `SCHEMA_VERSION`。
 *
 * 顺序：开启 WAL / 外键 → 迁移旧 Key → 落快照 → 单事务迁移 → 清理快照。
 * WAL 必须在快照之前打开，否则 `VACUUM INTO` 拿不到仍留在 WAL 里的已提交数据。
 */
function upgrade(db: DB, dbPath: string): void {
  const current = readUserVersion(db);
  if (current > SCHEMA_VERSION) throw new Error(NEWER_DATABASE_ERROR);

  const fresh = !hasAnyTable(db);
  if (!fresh) migrateLegacyProviderKeys(db);
  if (current === SCHEMA_VERSION) return;

  if (!fresh) snapshotBeforeMigrate(db, dbPath, current);

  db.exec("BEGIN IMMEDIATE");
  try {
    // 另一个进程可能趁我们做快照时已经升级完，进入事务后必须重读一次。
    const version = readUserVersion(db);
    if (version > SCHEMA_VERSION) throw new Error(NEWER_DATABASE_ERROR);
    if (version < SCHEMA_VERSION) {
      createBaseSchema(db);
      applyMigrations(db, version);
      writeUserVersion(db, SCHEMA_VERSION);
    }
    db.exec("COMMIT");
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      /* 事务可能已被 SQLite 回滚 */
    }
    throw error;
  }

  if (!fresh) pruneMigrationSnapshots(dbPath);
}

/* ------------------------------------------------------------------ *
 * 生命周期
 * ------------------------------------------------------------------ */

/** 备份校验用的内存库：结构与正式库完全一致，但不落盘。 */
export function openBackupDatabase(): DB {
  const scratch = new DatabaseSync(":memory:");
  createBaseSchema(scratch);
  applyMigrations(scratch, 0);
  return scratch;
}

export function getDb(): DB {
  if (instance) return instance;
  const dbPath = getDbPath();
  fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 });
  const opened = new DatabaseSync(dbPath);
  opened.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
  try {
    enableWal(opened);
    enableForeignKeys(opened);
    upgrade(opened, dbPath);
    enableForeignKeys(opened);
    enableWal(opened);
  } catch (error) {
    opened.close();
    throw error;
  }
  restrictPermissions(dbPath);
  instance = opened;
  return opened;
}

export function closeDatabase(): void {
  transactionDepth = 0;
  if (!instance) return;
  instance.close();
  instance = null;
}

registerDefaultDbGetter(getDb);

/* ------------------------------------------------------------------ *
 * 事务
 * ------------------------------------------------------------------ */

/**
 * 可重入事务：最外层开 `BEGIN IMMEDIATE`（立刻拿写锁，避免升级/恢复互踩），
 * 内层用 SAVEPOINT，因此内层失败只回滚内层，外层仍可继续提交。
 */
export function tx<T>(fn: () => T): T {
  const db = getDb();
  if (transactionDepth === 0) {
    db.exec("BEGIN IMMEDIATE");
    transactionDepth = 1;
    try {
      const result = fn();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      try {
        db.exec("ROLLBACK");
      } catch {
        /* 已经被 SQLite 回滚 */
      }
      throw error;
    } finally {
      transactionDepth = 0;
    }
  }

  const savepoint = `yf_sp_${transactionDepth}`;
  db.exec(`SAVEPOINT ${savepoint}`);
  transactionDepth += 1;
  try {
    const result = fn();
    db.exec(`RELEASE SAVEPOINT ${savepoint}`);
    return result;
  } catch (error) {
    try {
      db.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
      db.exec(`RELEASE SAVEPOINT ${savepoint}`);
    } catch {
      /* savepoint 可能已被回滚 */
    }
    throw error;
  } finally {
    transactionDepth -= 1;
  }
}

/* ------------------------------------------------------------------ *
 * 查询助手
 * ------------------------------------------------------------------ */

export function all<T = Row>(sql: string, params: unknown[] = []): T[] {
  return getDb().prepare(sql).all(...(params as never[])) as T[];
}

export function get<T = Row>(sql: string, params: unknown[] = []): T | undefined {
  return getDb().prepare(sql).get(...(params as never[])) as T | undefined;
}

export function run(sql: string, params: unknown[] = []) {
  return getDb().prepare(sql).run(...(params as never[]));
}

export function exec(sql: string) {
  getDb().exec(sql);
}

/* ------------------------------------------------------------------ *
 * 工作区令牌
 * ------------------------------------------------------------------ */

function writeWorkspaceRevision(revision: string): string {
  run(
    "INSERT INTO app_settings (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at",
    [WORKSPACE_REVISION_KEY, JSON.stringify(revision), nowIso()],
  );
  return revision;
}

/** 工作区级缓存失效令牌：整库替换（恢复 / 回滚）后必须换新。 */
export function getWorkspaceRevision(): string {
  const row = get<{ value: string }>("SELECT value FROM app_settings WHERE key = ?", [WORKSPACE_REVISION_KEY]);
  if (row) {
    try {
      const value: unknown = JSON.parse(row.value);
      if (typeof value === "string" && /^[a-f0-9-]{36}$/i.test(value)) return value;
    } catch {
      /* 值损坏，下面重建 */
    }
  }
  return writeWorkspaceRevision(randomUUID());
}

/** 强制换新（恢复后的库可能带着旧令牌）。 */
export function bumpWorkspaceRevision(): string {
  return writeWorkspaceRevision(randomUUID());
}

/* ------------------------------------------------------------------ *
 * 序列化
 * ------------------------------------------------------------------ */

export function parseJson<T>(value: unknown, fallback: T): T {
  if (typeof value !== "string" || value.length === 0) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export function toJson(value: unknown): string {
  return JSON.stringify(value ?? null);
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function boolOf(value: unknown): boolean {
  return value === 1 || value === true || value === "1";
}

export function numOrNull(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}
