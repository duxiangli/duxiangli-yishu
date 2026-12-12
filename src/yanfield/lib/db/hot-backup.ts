/**
 * WAL 在线一致热备份（服务端专用）。
 *
 * 用 node:sqlite 原生 VACUUM INTO 生成独立快照文件：包含 WAL 中已提交的数据，
 * 不需要停写，也绝不直接读取写入中的主 .db 裸文件。
 *
 * 目标路径一律走参数绑定（VACUUM INTO ?），单引号等特殊字符由 SQLite 自行处理，
 * 不做字符串拼接，从根上杜绝路径注入。
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ApiError } from "@/lib/api-utils";
import { getDb } from "./index";

export interface HotBackupSnapshot {
  path: string;
  fileName: string;
  sizeBytes: number;
  schemaVersion: number;
  createdAt: string;
  /** 临时快照目录（仅 createTempHotBackup 生成，清理时一并删除）。 */
  tempDir?: string;
}

export interface SnapshotInspection {
  quickCheck: string[];
  userVersion: number;
}

/** 只读打开快照做完整性校验；quick_check 必须只返回一行 ok。 */
export function inspectSnapshot(snapshotPath: string): SnapshotInspection {
  const db = new DatabaseSync(snapshotPath, { readOnly: true });
  try {
    const quickCheck = (db.prepare("PRAGMA quick_check").all() as Array<{ quick_check: unknown }>).map((row) =>
      String(row.quick_check),
    );
    const userVersion = Number((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version);
    return { quickCheck, userVersion };
  } finally {
    db.close();
  }
}

/**
 * 对当前运行库执行一次在线热备份。
 * 目标文件必须尚不存在（VACUUM INTO 的硬性要求），同名残留会先清掉再执行。
 */
export function createHotBackup(target: string): HotBackupSnapshot {
  const resolved = path.resolve(target);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  if (fs.existsSync(resolved)) fs.unlinkSync(resolved);
  try {
    getDb().prepare("VACUUM INTO ?").run(resolved);
  } catch (error) {
    try {
      if (fs.existsSync(resolved)) fs.unlinkSync(resolved);
    } catch {
      /* 清理失败不影响错误上报 */
    }
    throw new ApiError(
      `热备份失败：${error instanceof Error ? error.message : "未知错误"}`,
      500,
      { code: "BACKUP_SNAPSHOT_FAILED" },
    );
  }
  const inspection = inspectSnapshot(resolved);
  if (inspection.quickCheck.length !== 1 || inspection.quickCheck[0] !== "ok") {
    try {
      fs.unlinkSync(resolved);
    } catch {
      /* 丢弃损坏快照 */
    }
    throw new ApiError("热备份快照未通过完整性校验，已丢弃", 500, {
      code: "BACKUP_SNAPSHOT_INVALID",
      issues: inspection.quickCheck,
    });
  }
  return {
    path: resolved,
    fileName: path.basename(resolved),
    sizeBytes: fs.statSync(resolved).size,
    schemaVersion: inspection.userVersion,
    createdAt: new Date().toISOString(),
  };
}

/** 在系统临时目录生成一次性快照，供下载接口使用。 */
export function createTempHotBackup(): HotBackupSnapshot {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "yanfield-snapshot-"));
  try {
    const snapshot = createHotBackup(path.join(tempDir, `yanfield-${randomUUID()}.db`));
    return { ...snapshot, tempDir };
  } catch (error) {
    removeSnapshot({ path: "", tempDir });
    throw error;
  }
}

/** 删除快照文件及其临时目录；幂等，任何失败都不抛出。 */
export function removeSnapshot(snapshot: Pick<HotBackupSnapshot, "path" | "tempDir">): void {
  try {
    if (snapshot.path && fs.existsSync(snapshot.path)) fs.unlinkSync(snapshot.path);
  } catch {
    /* 忽略 */
  }
  try {
    if (snapshot.tempDir && fs.existsSync(snapshot.tempDir)) fs.rmSync(snapshot.tempDir, { recursive: true, force: true });
  } catch {
    /* 忽略 */
  }
}
