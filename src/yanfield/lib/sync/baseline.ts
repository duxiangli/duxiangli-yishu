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

  load(): { entries: Map<string, BaselineEntry>; lastSyncAt?: string } {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.stateFile, "utf8")) as BaselineFile;
      if (parsed?.version !== 1 || typeof parsed.entries !== "object" || parsed.entries === null) {
        return { entries: new Map() };
      }
      const entries = new Map<string, BaselineEntry>();
      for (const [key, entry] of Object.entries(parsed.entries)) {
        if (entry && typeof entry.hash === "string" && typeof entry.struct === "string") entries.set(key, entry);
      }
      return { entries, lastSyncAt: parsed.lastSyncAt };
    } catch {
      return { entries: new Map() };
    }
  }

  save(entries: Map<string, BaselineEntry>, lastSyncAt: string): void {
    const file: BaselineFile = { version: 1, entries: Object.fromEntries(entries), lastSyncAt };
    atomicWrite(this.stateFile, JSON.stringify(file, null, 2));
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
