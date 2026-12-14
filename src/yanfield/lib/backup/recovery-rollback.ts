import { createHash } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { copyFile, mkdir, open, readFile, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { bumpWorkspaceRevision, closeDatabase, getDb, getDbPath } from "@/lib/db";
import { booksRootDir, closeAllBookMemoryDbs } from "@/lib/memory/db";
import { rebuildBookMemoryFromDisk } from "@/lib/memory/ledger";
import { liveAssetsRoot, getRecoveryManifest, validateRecoveryArtifacts } from "./recovery-service";
import { recoveryApiError } from "./recovery-api";
import { captureDatabaseSnapshot, copyDirectory, moveDirectory } from "./recovery-transaction";
import {
  transitionRecoveryManifest,
  writeRecoveryManifestAtomic,
  type RecoveryManifest,
} from "./recovery-journal";

async function verifyLiveAssets(manifest: RecoveryManifest): Promise<void> {
  for (const asset of manifest.assets) {
    const target = path.resolve(liveAssetsRoot(), asset.relPath);
    if (target !== liveAssetsRoot() && !target.startsWith(`${liveAssetsRoot()}${path.sep}`)) {
      throw recoveryApiError(409, "RECOVERY_INVALID", "RECOVERY_ARTIFACT_CORRUPT", `recovery.${manifest.recoveryId}.assets.${asset.relPath}`, "恢复资产路径不安全")
    }
    let bytes: Buffer
    try { bytes = await readFile(target) } catch {
      throw recoveryApiError(409, "RECOVERY_INVALID", "RECOVERY_ARTIFACT_MISSING", `recovery.${manifest.recoveryId}.assets.${asset.relPath}`, "回滚后的资产文件缺失")
    }
    if (bytes.length !== asset.sizeBytes || createHash("sha256").update(bytes).digest("hex") !== asset.sha256) {
      throw recoveryApiError(409, "RECOVERY_INVALID", "RECOVERY_ARTIFACT_CORRUPT", `recovery.${manifest.recoveryId}.assets.${asset.relPath}`, "回滚后的资产校验失败")
    }
  }
}

async function fsyncFile(file: string): Promise<void> {
  const handle = await open(file, "r+");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function replaceDatabase(snapshotPath: string): Promise<{ schemaVersion: number; books: number }> {
  const target = getDbPath()
  closeDatabase()
  // 绝不原地覆盖：先在同目录写临时文件并 fsync，再原子 rename 替换主库，
  // 中途崩溃/断电时 target 要么是旧库要么是新库，不会出现写了一半的半损库。
  const tmp = `${target}.rollback.tmp`
  await rm(tmp, { force: true })
  try {
    await copyFile(snapshotPath, tmp)
    await fsyncFile(tmp)
    // 数据库已关闭并 checkpoint：先清旧 WAL/SHM，再原子替换主库文件
    await rm(`${target}-wal`, { force: true })
    await rm(`${target}-shm`, { force: true })
    await rename(tmp, target)
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => undefined)
    throw error
  }
  const db = getDb()
  const integrity = db.prepare("PRAGMA integrity_check").get() as { integrity_check?: string } | undefined
  if (integrity?.integrity_check !== "ok") {
    throw recoveryApiError(409, "RECOVERY_INVALID", "RECOVERY_ARTIFACT_CORRUPT", "recovery.current.db", "回滚后的数据库完整性检查失败")
  }
  const schemaVersion = Number((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version)
  const books = Number((db.prepare("SELECT COUNT(*) AS count FROM novels").get() as { count: number }).count)
  return { schemaVersion, books }
}

/** A failed swap must reopen the post-restore database, never a partially written target. */
async function replaceDatabaseWithFallback(snapshotPath: string, fallbackPath: string): Promise<{ schemaVersion: number; books: number }> {
  try {
    return await replaceDatabase(snapshotPath)
  } catch (error) {
    await replaceDatabase(fallbackPath).catch(() => undefined)
    throw error
  }
}

async function restorePostRestoreState(postRestore: string): Promise<void> {
  closeAllBookMemoryDbs()
  await replaceDatabase(path.join(postRestore, "db.sqlite"))
  await moveDirectory(liveAssetsRoot(), path.join(postRestore, "rollback-failed-assets"))
  await moveDirectory(path.join(postRestore, "assets"), liveAssetsRoot())
  const postRestoreBooks = path.join(postRestore, "books")
  if (existsSync(postRestoreBooks)) {
    await moveDirectory(postRestoreBooks, booksRootDir())
    rebuildExistingBookMemoriesFromDisk()
  }
}

function rebuildExistingBookMemoriesFromDisk(): void {
  const root = booksRootDir()
  if (!existsSync(root)) return
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue
    const bookDir = path.join(root, entry.name)
    if (existsSync(path.join(bookDir, "chapters")) || existsSync(path.join(bookDir, "ledger"))) {
      try {
        rebuildBookMemoryFromDisk(entry.name, { syncToMainDb: false })
      } catch {
        /* best effort rebuild for non-critical derived index */
      }
    }
  }
}

/** CAPTURE_CURRENT 半途失败时把已搬走的现场搬回原位，让 journal 能收敛回可重试的 READY。 */
async function restoreCapturedState(postRestore: string): Promise<void> {
  const capturedAssets = path.join(postRestore, "assets");
  const capturedBooks = path.join(postRestore, "books");
  if (existsSync(capturedAssets)) {
    await moveDirectory(liveAssetsRoot(), path.join(postRestore, "capture-failed-assets"));
    await moveDirectory(capturedAssets, liveAssetsRoot());
  }
  if (existsSync(capturedBooks)) {
    await moveDirectory(booksRootDir(), path.join(postRestore, "capture-failed-books"));
    await moveDirectory(capturedBooks, booksRootDir());
  }
  // 半途失败的快照不可复用，删掉避免 resume 误用
  await rm(path.join(postRestore, "db.sqlite"), { force: true });
}

/**
 * Three-phase rollback. The workspace mutation lock must be held by the caller.
 * The recovery snapshot is copied, never moved, so an interrupted swap can resume.
 */
export async function rollbackRecovery(id: string): Promise<{
  recoveryId: string;
  status: "ROLLED_BACK";
  schemaVersion: number;
  assetCount: number;
  books: number;
  workspaceRevision: string;
}> {
  const { manifest: current, dir } = await getRecoveryManifest(id)
  if (current.status === "ROLLED_BACK") {
    throw recoveryApiError(409, "RECOVERY_STATE_CONFLICT", "RECOVERY_ALREADY_ROLLED_BACK", `recovery.${id}.status`, "恢复日志已经回滚，不能重复回滚")
  }
  if (current.status !== "READY") {
    throw recoveryApiError(409, "RECOVERY_STATE_CONFLICT", "RECOVERY_NOT_READY", `recovery.${id}.status`, "恢复日志当前不是可回滚状态")
  }
  const validated = await validateRecoveryArtifacts(id)
  const manifest = validated.manifest
  const postRestore = path.join(dir, "post-restore")
  await mkdir(postRestore, { recursive: true })

  let phaseManifest = transitionRecoveryManifest(manifest, "ROLLING_BACK", "CAPTURE_CURRENT")
  await writeRecoveryManifestAtomic(dir, phaseManifest)
  try {
    closeAllBookMemoryDbs()
    await captureDatabaseSnapshot(path.join(postRestore, "db.sqlite"))
    await moveDirectory(liveAssetsRoot(), path.join(postRestore, "assets"))
    if (existsSync(booksRootDir())) {
      await moveDirectory(booksRootDir(), path.join(postRestore, "books"))
    }
  } catch (error) {
    // CAPTURE_CURRENT 半途失败必须同样补偿并收敛状态，否则 journal 永久卡在 ROLLING_BACK，
    // 而 resumeRecoveryRollback 又因现场不完整直接 409，形成死锁。
    try {
      await restoreCapturedState(postRestore)
      const ready = transitionRecoveryManifest(phaseManifest, "READY", "DONE")
      await writeRecoveryManifestAtomic(dir, ready)
    } catch { /* keep ROLLING_BACK for cold-start reconciliation */ }
    throw error
  }

  phaseManifest = { ...phaseManifest, phase: "APPLYING_RESTORE" }
  await writeRecoveryManifestAtomic(dir, phaseManifest)
  await copyDirectory(path.join(dir, "assets"), liveAssetsRoot())
  const journalBooks = path.join(dir, "books")
  if (existsSync(journalBooks)) {
    await copyDirectory(journalBooks, booksRootDir())
  }

  let result: { schemaVersion: number; books: number }
  try {
    result = await replaceDatabaseWithFallback(validated.dbPath, path.join(postRestore, "db.sqlite"))
    await verifyLiveAssets(manifest)
    if (existsSync(journalBooks)) rebuildExistingBookMemoriesFromDisk()
  } catch (error) {
    // Restore both halves of the post-restore state so READY remains retryable.
    // If compensation itself fails, keep ROLLING_BACK for cold-start resume.
    try {
      await restorePostRestoreState(postRestore)
      const ready = transitionRecoveryManifest(phaseManifest, "READY", "DONE")
      await writeRecoveryManifestAtomic(dir, ready)
    } catch { /* keep ROLLING_BACK for cold-start reconciliation */ }
    throw error
  }

  const workspaceRevision = bumpWorkspaceRevision()
  const rolled = transitionRecoveryManifest(phaseManifest, "ROLLED_BACK", "DONE")
  await writeRecoveryManifestAtomic(dir, rolled)
  return {
    recoveryId: id,
    status: "ROLLED_BACK",
    schemaVersion: result.schemaVersion,
    assetCount: manifest.assets.length,
    books: result.books,
    workspaceRevision,
  }
}

/** Idempotent cold-start continuation for a journal left in APPLYING_RESTORE. */
export async function resumeRecoveryRollback(id: string): Promise<{
  recoveryId: string;
  status: "ROLLED_BACK";
  schemaVersion: number;
  assetCount: number;
  books: number;
  workspaceRevision: string;
}> {
  const { manifest: current, dir } = await getRecoveryManifest(id)
  if (current.status === "ROLLED_BACK") {
    throw recoveryApiError(409, "RECOVERY_STATE_CONFLICT", "RECOVERY_ALREADY_ROLLED_BACK", `recovery.${id}.status`, "恢复日志已经回滚，不能重复回滚")
  }
  if (current.status !== "ROLLING_BACK") {
    throw recoveryApiError(409, "RECOVERY_STATE_CONFLICT", "RECOVERY_NOT_READY", `recovery.${id}.status`, "恢复日志当前不是可续跑的回滚状态")
  }
  const validated = await validateRecoveryArtifacts(id, { allowRollingBack: true })
  const manifest = validated.manifest
  const postRestore = path.join(dir, "post-restore")
  try { await stat(postRestore) } catch {
    throw recoveryApiError(409, "RECOVERY_STATE_CONFLICT", "RECOVERY_IN_PROGRESS", `recovery.${id}.status`, "回滚现场尚未捕获，无法续跑")
  }
  const phaseManifest: RecoveryManifest = { ...manifest, phase: "APPLYING_RESTORE" }
  await writeRecoveryManifestAtomic(dir, phaseManifest)
  closeAllBookMemoryDbs()
  await copyDirectory(path.join(dir, "assets"), liveAssetsRoot())
  const journalBooks = path.join(dir, "books")
  if (existsSync(journalBooks)) {
    await copyDirectory(journalBooks, booksRootDir())
  }
  const result = await replaceDatabaseWithFallback(validated.dbPath, path.join(postRestore, "db.sqlite"))
  await verifyLiveAssets(manifest)
  if (existsSync(journalBooks)) rebuildExistingBookMemoriesFromDisk()
  const workspaceRevision = bumpWorkspaceRevision()
  const rolled = transitionRecoveryManifest(phaseManifest, "ROLLED_BACK", "DONE")
  await writeRecoveryManifestAtomic(dir, rolled)
  return {
    recoveryId: id,
    status: "ROLLED_BACK",
    schemaVersion: result.schemaVersion,
    assetCount: manifest.assets.length,
    books: result.books,
    workspaceRevision,
  }
}
