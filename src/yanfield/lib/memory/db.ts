/**
 * 每作品独立派生 SQLite 连接管理（books/<novelId>/memory.db）
 * 严格隔离每本书句柄、强制执行 PRAGMA、支持显式关闭与 Windows WAL 清理。
 */
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { getDbPath } from "@/lib/db/path";
import { ensureBookMemorySchema, MEMORY_DB_PRAGMAS, MEMORY_SCHEMA_SQL } from "./ddl";
import { assertSafeId, resolveWithinRoot } from "./fs-safe";

interface CachedConnection {
  db: DatabaseSync;
  novelId: string;
}

const connections = new Map<string, CachedConnection>();
const dbToNovelId = new WeakMap<DatabaseSync, string>();
const txDepths = new WeakMap<DatabaseSync, number>();
let savepointSeq = 0;
let exitHookRegistered = false;

function ensureExitHook(): void {
  if (exitHookRegistered) return;
  exitHookRegistered = true;
  process.once("exit", () => {
    closeAllBookMemoryDbs();
  });
}

export function booksRootDir(): string {
  return path.resolve(path.dirname(getDbPath()), "books");
}

export function bookMemoryDir(novelId: string): string {
  const safeId = assertSafeId(novelId, "novelId");
  return resolveWithinRoot(booksRootDir(), safeId);
}

export function bookMemoryDbPath(novelId: string): string {
  return path.join(bookMemoryDir(novelId), "memory.db");
}

export function hasBookMemoryDb(novelId: string): boolean {
  try {
    return fs.existsSync(bookMemoryDbPath(novelId));
  } catch {
    return false;
  }
}

export function hasBookWorkspace(novelId: string): boolean {
  try {
    const dir = bookMemoryDir(novelId);
    return (
      fs.existsSync(bookMemoryDbPath(novelId))
      || fs.existsSync(path.join(dir, "chapters"))
      || fs.existsSync(path.join(dir, "ledger"))
    );
  } catch {
    return false;
  }
}

export function getNovelIdForBookMemoryDb(db: DatabaseSync): string | undefined {
  return dbToNovelId.get(db);
}

export function getMemoryTxDepth(db: DatabaseSync): number {
  return txDepths.get(db) ?? 0;
}

export function getBookMemoryDb(novelId: string): DatabaseSync {
  ensureExitHook();
  const safeId = assertSafeId(novelId, "novelId");
  const dbPath = bookMemoryDbPath(safeId);
  const cached = connections.get(dbPath);
  if (cached) return cached.db;

  const dir = path.dirname(dbPath);
  fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(MEMORY_DB_PRAGMAS);
    db.exec(MEMORY_SCHEMA_SQL);
    ensureBookMemorySchema(db);
  } catch (error) {
    try {
      db.close();
    } catch {
      /* ignore close failure after init error */
    }
    throw error;
  }

  connections.set(dbPath, { db, novelId: safeId });
  dbToNovelId.set(db, safeId);
  return db;
}

export function closeBookMemoryDb(novelId: string): void {
  let dbPath: string;
  try {
    dbPath = bookMemoryDbPath(novelId);
  } catch {
    return;
  }
  const cached = connections.get(dbPath);
  if (!cached) return;
  connections.delete(dbPath);
  try {
    cached.db.close();
  } catch {
    /* ignore double close */
  }
}

export function closeAllBookMemoryDbs(): void {
  for (const [dbPath, entry] of [...connections.entries()]) {
    connections.delete(dbPath);
    try {
      entry.db.close();
    } catch {
      /* ignore */
    }
  }
}

export function removeBookMemoryDbFiles(novelId: string): void {
  const dbPath = bookMemoryDbPath(novelId);
  closeBookMemoryDb(novelId);
  for (const suffix of ["", "-wal", "-shm"]) {
    fs.rmSync(`${dbPath}${suffix}`, { force: true });
  }
}

export function removeBookWorkspaceDir(novelId: string): void {
  const dir = bookMemoryDir(novelId);
  closeBookMemoryDb(novelId);
  fs.rmSync(dir, { recursive: true, force: true });
}

/** 可重入事务（嵌套调用自动升级为 SAVEPOINT） */
export function memoryTx<T>(db: DatabaseSync, fn: () => T): T {
  const depth = txDepths.get(db) ?? 0;
  if (depth > 0) {
    savepointSeq += 1;
    const sp = `yf_mem_sp_${savepointSeq}`;
    db.exec(`SAVEPOINT ${sp}`);
    txDepths.set(db, depth + 1);
    try {
      const result = fn();
      db.exec(`RELEASE SAVEPOINT ${sp}`);
      return result;
    } catch (error) {
      try {
        db.exec(`ROLLBACK TO SAVEPOINT ${sp}`);
        db.exec(`RELEASE SAVEPOINT ${sp}`);
      } catch {
        /* ignore rollback failure */
      }
      throw error;
    } finally {
      txDepths.set(db, depth);
    }
  }

  db.exec("BEGIN IMMEDIATE");
  txDepths.set(db, 1);
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      /* ignore rollback failure */
    }
    throw error;
  } finally {
    txDepths.set(db, 0);
  }
}

export function memoryNowIso(): string {
  return new Date().toISOString();
}
