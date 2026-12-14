/**
 * M2 同步基线存储：<userData>/sync-state.json（原子落盘）+ sync-base/ 正文基线缓存
 * + conflicts/ 冲突工件。全部新增状态在客户端，主库 SCHEMA_VERSION=19 零变更。
 */
import fs from "node:fs";
import path from "node:path";
import type { BaselineEntry, SyncConflict } from "./types";

export const SYNC_STATE_FILE = "sync-state.json";
export const SYNC_BASE_DIR = "sync-base";
export const SYNC_CONFLICT_DIR = "conflicts";

export function entityKey(kind: string, id: string): string {
  return `${kind}:${id}`;
}

interface BaselineFile {
  version: 1;
  entries: Record<string, BaselineEntry>;
  lastSyncAt?: string;
  /** 基线写入时的工作区修订号；整库恢复/回滚会 bump 它，不一致即表示旧基线整体失效。 */
  workspaceRevision?: string;
}

function atomicWrite(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, text, "utf8");
  fs.renameSync(tmp, file);
}

export class SyncBaselineStore {
  constructor(private readonly dir: string) {}

  private get stateFile(): string {
    return path.join(this.dir, SYNC_STATE_FILE);
  }

  load(): { entries: Map<string, BaselineEntry>; lastSyncAt?: string; workspaceRevision?: string } {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.stateFile, "utf8")) as BaselineFile;
      if (parsed?.version !== 1 || typeof parsed.entries !== "object" || parsed.entries === null) {
        return { entries: new Map() };
      }
      const entries = new Map<string, BaselineEntry>();
      for (const [key, entry] of Object.entries(parsed.entries)) {
        if (entry && typeof entry.hash === "string" && typeof entry.struct === "string") entries.set(key, entry);
      }
      return {
        entries,
        lastSyncAt: parsed.lastSyncAt,
        workspaceRevision: typeof parsed.workspaceRevision === "string" ? parsed.workspaceRevision : undefined,
      };
    } catch {
      return { entries: new Map() };
    }
  }

  save(entries: Map<string, BaselineEntry>, lastSyncAt: string, workspaceRevision?: string): void {
    const file: BaselineFile = { version: 1, entries: Object.fromEntries(entries), lastSyncAt, workspaceRevision };
    atomicWrite(this.stateFile, JSON.stringify(file, null, 2));
  }

  /** 整库恢复/回滚后调用：清空正文基线缓存，让下一轮以无基线状态重新比对。 */
  clearBaseContents(): void {
    try {
      fs.rmSync(path.join(this.dir, SYNC_BASE_DIR), { recursive: true, force: true });
    } catch {
      /* 清不掉的基线缓存不影响同步正确性 */
    }
  }

  writeBaseContent(key: string, content: string): string {
    const ref = `${key.replace(/[:\\/]/g, "-")}.txt`;
    atomicWrite(path.join(this.dir, SYNC_BASE_DIR, ref), content);
    return ref;
  }

  readBaseContent(ref: string | undefined): string | undefined {
    if (!ref) return undefined;
    try {
      return fs.readFileSync(path.join(this.dir, SYNC_BASE_DIR, ref), "utf8");
    } catch {
      return undefined;
    }
  }

  removeBaseContent(ref: string | undefined): void {
    if (!ref) return;
    try {
      fs.rmSync(path.join(this.dir, SYNC_BASE_DIR, ref), { force: true });
    } catch {
      /* 清不掉的基线缓存不影响同步正确性 */
    }
  }

  writeConflict(conflict: SyncConflict): string {
    const stamp = conflict.at.replace(/[:.]/g, "-");
    const file = path.join(this.dir, SYNC_CONFLICT_DIR, `${conflict.kind}-${conflict.id}-${stamp}.json`);
    atomicWrite(file, JSON.stringify(conflict, null, 2));
    return file;
  }
}
