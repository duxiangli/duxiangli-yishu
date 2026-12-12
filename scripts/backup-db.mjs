/**
 * WAL 在线一致热备份 CLI。
 *
 * 用 node:sqlite 原生 VACUUM INTO 生成独立时间戳快照，随后只读打开快照跑 PRAGMA quick_check，
 * 并按 --keep N 滚动保留最近 N 份（默认 14），自动清理过期旧备份。
 *
 * 用法：
 *   node scripts/backup-db.mjs [--db <数据库文件>] [--dir <备份目录>] [--keep N]
 */
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { resolveDbPath } from "../src/yanfield/lib/db/data-path.mjs";

const args = process.argv.slice(2);

function option(name, fallback) {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
}

const keep = Number(option("--keep", "14"));
if (!Number.isInteger(keep) || keep < 1) {
  console.error("[yanfield-backup] --keep 必须是 >= 1 的整数");
  process.exit(1);
}

const dbPath = path.resolve(option("--db", process.env.YANFIELD_DB_PATH?.trim() || resolveDbPath()));
if (!fs.existsSync(dbPath)) {
  console.error(`[yanfield-backup] 数据库文件不存在：${dbPath}`);
  process.exit(1);
}

const dir = path.resolve(option("--dir", path.join(path.dirname(dbPath), "backups")));
fs.mkdirSync(dir, { recursive: true });

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const target = path.join(dir, `yanfield-${stamp}.db`);
// VACUUM INTO 要求目标尚不存在：同名残留先清掉
if (fs.existsSync(target)) fs.unlinkSync(target);

const source = new DatabaseSync(dbPath, { readOnly: true });
try {
  // 目标路径走参数绑定，单引号等特殊字符由 SQLite 处理，不做字符串拼接
  source.prepare("VACUUM INTO ?").run(target);
} catch (error) {
  console.error(`[yanfield-backup] 热备份失败：${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
} finally {
  source.close();
}

const check = new DatabaseSync(target, { readOnly: true });
let issues = [];
let userVersion = 0;
try {
  issues = check.prepare("PRAGMA quick_check").all().map((row) => String(row.quick_check));
  userVersion = Number(check.prepare("PRAGMA user_version").get().user_version);
} finally {
  check.close();
}

if (issues.length !== 1 || issues[0] !== "ok") {
  fs.unlinkSync(target);
  console.error(`[yanfield-backup] 快照未通过完整性校验，已丢弃：${issues.join("; ")}`);
  process.exit(1);
}

const snapshots = fs
  .readdirSync(dir)
  .filter((name) => /^yanfield-.*\.db$/.test(name))
  .map((name) => ({ name, time: fs.statSync(path.join(dir, name)).mtimeMs }))
  .sort((a, b) => b.time - a.time);

const removed = [];
for (const stale of snapshots.slice(keep)) {
  try {
    fs.unlinkSync(path.join(dir, stale.name));
    removed.push(stale.name);
  } catch {
    /* 清理失败不影响本次备份结论 */
  }
}

console.log(
  JSON.stringify({
    ok: true,
    snapshot: target,
    sizeBytes: fs.statSync(target).size,
    schemaVersion: userVersion,
    kept: Math.min(snapshots.length, keep),
    removed,
  }),
);
