/**
 * 云端中枢 → 本机镜像冷备（纯 Node，可单测）。
 *
 * 流程：带 Bearer 拉取 /yanfield/api/admin/backup/snapshot → 流式写入 cloud-mirrors/ 下的 .tmp
 * → node:sqlite 只读校验 PRAGMA quick_check === "ok" 且 PRAGMA user_version === 19
 * → 原子重命名为 yanfield-mirror-<timestamp>.db → 按保留份数清理最旧镜像。
 *
 * 任何失败都只删除本次的 .tmp，绝不覆盖或破坏已有正常镜像，也绝不触碰本机离线 .db。
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { normalizeHubUrl } from "./cloud-config";

export const MIRROR_DIR_NAME = "cloud-mirrors";
export const MIRROR_FILE_PREFIX = "yanfield-mirror-";
export const MIRROR_FILE_SUFFIX = ".db";
export const MIRROR_TMP_SUFFIX = ".tmp";
export const MIRROR_SCHEMA_VERSION = 19;
export const MIRROR_SNAPSHOT_PATH = "/yanfield/api/admin/backup/snapshot";
export const DEFAULT_MIRROR_TIMEOUT_MS = 120_000;

export interface MirrorFileInfo {
  file: string;
  path: string;
  sizeBytes: number;
  modifiedAt: number;
}

export function mirrorDirectory(userDataDirectory: string): string {
  return path.join(userDataDirectory, MIRROR_DIR_NAME);
}

export function isMirrorFileName(name: string): boolean {
  return name.startsWith(MIRROR_FILE_PREFIX) && name.endsWith(MIRROR_FILE_SUFFIX);
}

/** 最新的镜像排在最前面；读取失败的条目直接跳过。 */
export function listMirrorFiles(directory: string): MirrorFileInfo[] {
  let entries: string[];
  try {
    entries = fs.readdirSync(directory);
  } catch {
    return [];
  }
  const files: MirrorFileInfo[] = [];
  for (const name of entries) {
    if (!isMirrorFileName(name)) continue;
    const full = path.join(directory, name);
    try {
      const stat = fs.statSync(full);
      if (!stat.isFile()) continue;
      files.push({ file: name, path: full, sizeBytes: stat.size, modifiedAt: stat.mtimeMs });
    } catch {
      /* 读不到元数据的镜像不计入 */
    }
  }
  return files.sort((a, b) => b.modifiedAt - a.modifiedAt || b.file.localeCompare(a.file));
}

/** 只保留最近 keepCount 份，返回被清理的文件名。 */
export function pruneMirrorFiles(directory: string, keepCount: number): string[] {
  const keep = Math.max(1, Math.floor(Number.isFinite(keepCount) ? keepCount : 1));
  const removed: string[] = [];
  for (const info of listMirrorFiles(directory).slice(keep)) {
    try {
      fs.rmSync(info.path, { force: true });
      removed.push(info.file);
    } catch {
      /* 删不掉的旧镜像保留，不影响本次备份 */
    }
  }
  return removed;
}

export interface MirrorVerification {
  ok: boolean;
  quickCheck: string[];
  userVersion: number;
  reason?: string;
}

function describe(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.replace(/Bearer\s+\S+/gi, "Bearer ***").slice(0, 200);
}

/** 只读打开镜像文件做完整性与 schema 版本校验。 */
export function verifyMirrorFile(file: string, expectedSchemaVersion = MIRROR_SCHEMA_VERSION): MirrorVerification {
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(file, { readOnly: true });
  } catch (error) {
    return { ok: false, quickCheck: [], userVersion: -1, reason: `无法打开镜像文件：${describe(error)}` };
  }
  try {
    const quickCheck = (db.prepare("PRAGMA quick_check").all() as Array<{ quick_check: unknown }>).map((row) =>
      String(row.quick_check),
    );
    const versionRow = db.prepare("PRAGMA user_version").get() as { user_version?: unknown } | undefined;
    const userVersion = Number(versionRow?.user_version ?? -1);
    if (quickCheck.length !== 1 || quickCheck[0] !== "ok") {
      return {
        ok: false,
        quickCheck,
        userVersion,
        reason: `完整性校验未通过：${quickCheck.join("; ") || "quick_check 没有结果"}`,
      };
    }
    if (userVersion !== expectedSchemaVersion) {
      return {
        ok: false,
        quickCheck,
        userVersion,
        reason: `Schema 版本不符：期望 ${expectedSchemaVersion}，实际 ${userVersion}`,
      };
    }
    return { ok: true, quickCheck, userVersion };
  } catch (error) {
    return { ok: false, quickCheck: [], userVersion: -1, reason: `镜像文件不可读：${describe(error)}` };
  } finally {
    try {
      db.close();
    } catch {
      /* 关闭失败不影响校验结论 */
    }
  }
}

export type MirrorPullStatus =
  | "ok"
  | "invalid-url"
  | "missing-token"
  | "unauthorized"
  | "rate-limited"
  | "http-error"
  | "download-failed"
  | "verify-failed";

export interface MirrorPullInput {
  hubUrl: string;
  token: string;
  mirrorDir: string;
  keepCount?: number;
  fetchImpl?: typeof fetch;
  now?: () => Date;
  expectedSchemaVersion?: number;
  timeoutMs?: number;
}

export interface MirrorPullResult {
  ok: boolean;
  status: MirrorPullStatus;
  /** 中文失败原因；成功时为空。 */
  reason?: string;
  file?: string;
  path?: string;
  sizeBytes?: number;
  removed?: string[];
  schemaVersion?: number;
}

function timestampName(now: Date): string {
  return now.toISOString().replace(/[:.]/g, "-");
}

async function writeResponseToFile(response: Response, target: string): Promise<void> {
  const handle = await fsp.open(target, "w");
  try {
    const body = response.body as AsyncIterable<Uint8Array> | null;
    if (body && typeof (body as AsyncIterable<Uint8Array>)[Symbol.asyncIterator] === "function") {
      for await (const chunk of body) {
        await handle.write(chunk);
      }
    } else {
      await handle.write(Buffer.from(await response.arrayBuffer()));
    }
  } finally {
    await handle.close();
  }
}

/**
 * 拉取一次云端快照并落成本机镜像。
 * 失败时只清理本次 .tmp；已有镜像与本机离线 .db 都不会被触碰。
 */
export async function pullCloudMirror(input: MirrorPullInput): Promise<MirrorPullResult> {
  const hubUrl = normalizeHubUrl(input.hubUrl);
  if (!hubUrl) {
    return { ok: false, status: "invalid-url", reason: "中枢地址不合法：仅支持 http:// 或 https:// 地址" };
  }
  const token = typeof input.token === "string" ? input.token.trim() : "";
  if (!token) return { ok: false, status: "missing-token", reason: "尚未填写访问令牌" };

  const keepCount = Math.max(1, Math.floor(input.keepCount ?? 14));
  const expectedSchemaVersion = input.expectedSchemaVersion ?? MIRROR_SCHEMA_VERSION;
  const now = input.now?.() ?? new Date();
  const fetchImpl = input.fetchImpl ?? fetch;

  fs.mkdirSync(input.mirrorDir, { recursive: true });
  const base = `${MIRROR_FILE_PREFIX}${timestampName(now)}${MIRROR_FILE_SUFFIX}`;
  let targetName = base;
  for (let suffix = 1; fs.existsSync(path.join(input.mirrorDir, targetName)); suffix += 1) {
    targetName = base.replace(MIRROR_FILE_SUFFIX, `-${suffix}${MIRROR_FILE_SUFFIX}`);
  }
  const target = path.join(input.mirrorDir, targetName);
  const temporary = `${target}${MIRROR_TMP_SUFFIX}`;
  const cleanup = () => {
    try {
      fs.rmSync(temporary, { force: true });
    } catch {
      /* 清理失败不影响已有镜像 */
    }
  };

  let response: Response;
  try {
    response = await fetchImpl(`${hubUrl}${MIRROR_SNAPSHOT_PATH}`, {
      method: "GET",
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(input.timeoutMs ?? DEFAULT_MIRROR_TIMEOUT_MS),
    });
  } catch (error) {
    cleanup();
    return { ok: false, status: "download-failed", reason: `无法连接云端中枢：${describe(error)}` };
  }
  if (response.status === 401 || response.status === 403) {
    cleanup();
    return { ok: false, status: "unauthorized", reason: "口令错误：访问令牌无效（401）" };
  }
  if (response.status === 429) {
    cleanup();
    return { ok: false, status: "rate-limited", reason: "限频锁定：云端中枢暂时拒绝请求，请稍后再试" };
  }
  if (!response.ok) {
    cleanup();
    return { ok: false, status: "http-error", reason: `云端返回异常状态 ${response.status}` };
  }

  try {
    await writeResponseToFile(response, temporary);
  } catch (error) {
    cleanup();
    return { ok: false, status: "download-failed", reason: `镜像下载中断：${describe(error)}` };
  }

  const verification = verifyMirrorFile(temporary, expectedSchemaVersion);
  if (!verification.ok) {
    cleanup();
    return { ok: false, status: "verify-failed", reason: verification.reason ?? "镜像校验未通过" };
  }

  try {
    fs.renameSync(temporary, target);
  } catch (error) {
    cleanup();
    return { ok: false, status: "download-failed", reason: `镜像落盘失败：${describe(error)}` };
  }

  let sizeBytes = 0;
  try {
    sizeBytes = fs.statSync(target).size;
  } catch {
    /* 大小读不到时按 0 上报，不影响备份本身 */
  }
  const removed = pruneMirrorFiles(input.mirrorDir, keepCount);
  return {
    ok: true,
    status: "ok",
    file: targetName,
    path: target,
    sizeBytes,
    removed,
    schemaVersion: verification.userVersion,
  };
}
