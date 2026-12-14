/**
 * 备份 / 恢复的对外数据形状。这里只放类型与限额常量：
 * 打包、校验与迁移逻辑在 backup 相关实现里，不在此处。
 */

const MEBIBYTE = 1024 * 1024;

/** 备份文件扩展名与单文件上限（128 MiB）。 */
export const BACKUP_EXTENSION = ".yanfield";
export const MAX_BACKUP_FILE = 128 * MEBIBYTE;

/** 预演阶段可安全自愈的弱引用修复动作。 */
export interface BackupRepair {
  code: string;
  path: string;
  action: string;
  count: number;
}

/** 预演阶段不阻断导入、但需要提示用户的告警。 */
export interface BackupWarning {
  code: string;
  path: string;
  message: string;
}

/** 阻断导入的结构化错误项，与 `ApiError.details.errors` 同构。 */
export interface BackupBlockingError {
  code: string;
  path: string;
  message: string;
  expected?: string;
  actual?: string;
  limit?: number;
  supportedMax?: number;
}

export interface BackupBook {
  id: string;
  title: string;
  chapters: number;
  notes: number;
  conversations: number;
  existing?: boolean;
}

/** 备份携带的编辑器偏好：全局一份 + 按作品各一份。 */
export interface BackupPreferences {
  global?: Record<string, string>;
  books?: Record<string, Record<string, string>>;
}

export interface BackupPreview {
  scope: "all" | "books";
  createdAt: string;
  books: BackupBook[];
  localBooks: number;
  includesKeys: boolean;
  fingerprint: string;
  /** 备份文件内的数据 Schema 版本。 */
  schema: number;
  /** 当前应用会升级到的目标 Schema 版本。 */
  targetSchema: number;
  /** 需要跨越的 Schema 迁移步数；未来版本为 -1。 */
  migrationSteps: number;
  migratable: boolean;
  /** 预演可安全自愈的弱引用/旧字段修复。 */
  repairs: BackupRepair[];
  warnings: BackupWarning[];
  /** 与 ApiError.details.errors 同构的结构化阻断项。 */
  blockingErrors: BackupBlockingError[];
  assetSummary: { count: number; totalBytes: number; verified: boolean };
}

export type RecoveryStatus =
  | "PREPARING"
  | "READY"
  | "ROLLING_BACK"
  | "ROLLED_BACK"
  | "FAILED_RECONCILED"
  | "CLEANED"
  | "LEGACY"
  | "CORRUPT";

export interface RecoveryEntry {
  recoveryId: string;
  status: RecoveryStatus;
  phase?: string;
  createdAt: string;
  expiresAt?: string;
  reason?: string;
  sourceBackupName?: string;
  sourceSchema?: number;
  assetSafe: boolean;
  legacySnapshot: boolean;
  assetCount: number;
  dbSizeBytes: number;
  recoveryFile: string;
  canRollback: boolean;
  canCleanup: boolean;
  pinned?: boolean;
  reconcileAction?: string;
  corruptError?: { code: string; path: string };
}

export interface BackupImportResult {
  books: number;
  rebuiltMemoryBooks?: number;
  recoveryFile?: string;
  preferences: BackupPreferences;
  recoveryId?: string;
  assetSafe?: boolean;
  workspaceRevision?: string;
  assetStats?: { movedOld: number; writtenNew: number };
  schema?: number;
  targetSchema?: number;
  migrationSteps?: number;
  repairs?: BackupRepair[];
  warnings?: BackupWarning[];
}
