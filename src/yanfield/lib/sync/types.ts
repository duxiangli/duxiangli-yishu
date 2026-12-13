/**
 * M2 实体级同步共享类型（纯类型，无运行时依赖）。
 * 镜像冷备（整库快照）与实体同步职责分离；基线只存客户端，hub 无状态。
 */

export interface SyncNovelMeta {
  id: string;
  updatedAt: string;
  title: string;
  status: string;
  subtitle: string;
  author: string;
  genre: string;
  tags: string[];
  synopsis: string;
  coverKey: string;
  wordGoal: number;
  targetChapters: number;
  styleGuide: string;
  pov: string;
  forbiddenWords: string[];
}

export interface SyncVolumeMeta {
  id: string;
  updatedAt: string;
  orderIndex: number;
  title: string;
  summary: string;
}

export interface SyncChapterMeta {
  id: string;
  volumeId: string | null;
  orderIndex: number;
  status: string;
  title: string;
  summary: string;
  notes: string;
  updatedAt: string;
  wordCount: number;
  contentHash: string;
}

export interface SyncManifest {
  novel: SyncNovelMeta;
  volumes: SyncVolumeMeta[];
  chapters: SyncChapterMeta[];
}

export type SyncEntityKind = "novel" | "volume" | "chapter";

/** 决策用实体快照：hash + struct 相等即视为同一版本（updatedAt 不参与，规避重排兄弟噪声）。 */
export interface SyncEntitySnapshot {
  kind: SyncEntityKind;
  id: string;
  novelId: string;
  updatedAt: string;
  hash: string;
  struct: string;
}

export interface BaselineEntry extends SyncEntitySnapshot {
  /** 章正文基线缓存文件名（M3 diff3 的 merge base）。 */
  contentRef?: string;
  syncedAt: string;
}

export type SyncDecision =
  | "noop"
  | "push"
  | "pull"
  | "converge"
  | "conflict"
  | "conflict-delete"
  | "create-remote"
  | "create-local"
  | "delete-local"
  | "delete-remote"
  | "delete-converge";

import type { MergeConflict } from "./merge";

export interface SyncConflict {
  key: string;
  kind: SyncEntityKind;
  id: string;
  novelId: string;
  decision: "conflict" | "conflict-delete";
  at: string;
  base?: { updatedAt: string; hash: string; struct: string; content?: string };
  local?: { updatedAt: string; hash: string; struct: string; content?: string };
  remote?: { updatedAt: string; hash: string; struct: string; content?: string };
  /** M3：自动合并预览（dirty 时仅供面板展示，绝不回写）。 */
  mergePreview?: string;
  mergeConflicts?: MergeConflict[];
}

export interface SyncError {
  key?: string;
  code: string;
  message: string;
}

export interface SyncReport {
  startedAt: string;
  finishedAt: string;
  ok: boolean;
  novels: number;
  pulled: number;
  pushed: number;
  createdRemote: number;
  createdLocal: number;
  deletedLocal: number;
  deletedRemote: number;
  converged: number;
  merged: number;
  noop: number;
  conflicts: SyncConflict[];
  errors: SyncError[];
}
