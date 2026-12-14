/**
 * 易书 Yishu — SQLite 访问层公开门面（node:sqlite，同步 API，零原生依赖）。
 *
 * 这里只做再导出，实现分散在同目录的四个模块：
 *  - `connection.ts`：连接生命周期、PRAGMA 基线、嵌套事务、工作区令牌、查询与序列化助手
 *  - `schema.ts`：v19 建表清单（按领域分组的声明式 DDL 与 FTS 触发器）
 *  - `migrations.ts`：版本化迁移注册表、升级前快照与保留策略
 *  - `path.ts` / `data-path.mjs`：库文件位置（系统数据目录或 YANFIELD_DB_PATH 覆盖）
 *
 * 现有导出名与签名保持不变；新增的只是上述模块的再导出。
 */
export type { DB, Row } from "./connection";
export {
  all,
  boolOf,
  bumpWorkspaceRevision,
  closeDatabase,
  exec,
  get,
  getDb,
  getWorkspaceRevision,
  nowIso,
  numOrNull,
  openBackupDatabase,
  parseJson,
  run,
  toJson,
  tx,
} from "./connection";
export { SCHEMA_VERSION, applyMigrations as applySchemaMigrations } from "./migrations";
export { getDbPath, hasCustomDbPath, setPluginDbPath } from "./path";
