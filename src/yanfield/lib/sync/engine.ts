/**
 * M2 实体级同步引擎（桌面主进程 / Node 单测专用，不进浏览器 bundle）。
 *
 * 本地主写不变：拉取经 repo 层写本地库，推送经 hub REST（expectedUpdatedAt 乐观锁）。
 * 基线三方决策见 decide.ts；冲突只标记不合并（diff3 留给 M3），绝不覆盖双端变更。
 * 删除语义：清单缺席 + 基线存在 = 对端删除；守卫（锁定金句/存证）拒绝时只报告不强删。
 * 令牌只进 Authorization 头；错误信息一律脱敏，不落日志明文。
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import * as repo from "@/lib/repo";
import { getWorkspaceRevision, tx } from "@/lib/db";
import { countWords } from "@/lib/ui/cn";
import { hasChapterLocks, reanchorChapterLocks } from "@/lib/locks/repo";
import { countProvenanceByChapter, countProvenanceByNovel } from "@/lib/review/repo";
import { isWorkspaceMutationLocked } from "@/lib/workspace/mutation-lock";
import type { Chapter, Novel, Volume } from "@/lib/types";
import { SyncBaselineStore, entityKey, SYNC_CONFLICT_DIR } from "./baseline";
import { decideEntity, sameEntity } from "./decide";
import { mergeChapter, mergeValue3, type ChapterVersion, type MergeConflict } from "./merge";
import type {
  BaselineEntry,
  SyncChapterMeta,
  SyncConflict,
  SyncEntityKind,
  SyncEntitySnapshot,
  SyncManifest,
  SyncNovelMeta,
  SyncReport,
  SyncVolumeMeta,
} from "./types";

export interface SyncEngineOptions {
  hubUrl: string;
  token: string;
  baselineDir: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  novelIds?: string[];
}

const DEFAULT_TIMEOUT_MS = 30_000;

/* ------------------------------ 进程级串行化 ------------------------------ */

/**
 * 同一 baselineDir 的同步轮次与冲突解决必须串行：并发跑会读到彼此写了一半的
 * sync-state.json / sync-base/，直接造成丢稿与基线错乱。
 */
const baselineQueues = new Map<string, Promise<void>>();

function withBaselineLock<T>(baselineDir: string, task: () => Promise<T>): Promise<T> {
  const key = path.resolve(baselineDir);
  const prev = baselineQueues.get(key) ?? Promise.resolve();
  const run = prev.then(task, task);
  const tail = run.then(() => undefined, () => undefined);
  baselineQueues.set(key, tail);
  void tail.then(() => {
    if (baselineQueues.get(key) === tail) baselineQueues.delete(key);
  });
  return run;
}

/** 本地版本在「读快照 → 写回」之间被作者改过：本次覆盖必须中止，留待下轮重新裁决。 */
class LocalVersionChangedError extends Error {
  constructor(readonly chapterId: string) {
    super(`local chapter changed during sync: ${chapterId}`);
    this.name = "LocalVersionChangedError";
  }
}

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function sanitize(error: unknown, token: string): string {
  let text = error instanceof Error ? error.message : String(error);
  if (token) text = text.split(token).join("***");
  return text.replace(/Bearer\s+\S+/gi, "Bearer ***").slice(0, 300);
}

interface HubResponse {
  status: number;
  body: Record<string, unknown> | null;
}

async function hubFetch(
  opts: SyncEngineOptions,
  method: string,
  apiPath: string,
  body?: Record<string, unknown>,
): Promise<HubResponse> {
  const base = opts.hubUrl.replace(/\/+$/, "");
  const url = `${base}/yanfield/api${apiPath}`;
  const hubOrigin = new URL(base).origin;
  if (new URL(url).origin !== hubOrigin) throw new Error("sync url escaped hub origin");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  try {
    const res = await (opts.fetchImpl ?? fetch)(url, {
      method,
      headers: {
        ...(body ? { "content-type": "application/json" } : {}),
        authorization: `Bearer ${opts.token}`,
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    let json: Record<string, unknown> | null = null;
    try {
      json = (await res.json()) as Record<string, unknown>;
    } catch {
      /* 非 JSON 响应 */
    }
    return { status: res.status, body: json };
  } finally {
    clearTimeout(timer);
  }
}

/* ------------------------------ 快照构造 ------------------------------ */

function novelFields(n: Novel): Record<string, unknown> {
  return {
    title: n.title, subtitle: n.subtitle, author: n.author, genre: n.genre, tags: n.tags,
    synopsis: n.synopsis, coverKey: n.coverKey, status: n.status, wordGoal: n.wordGoal,
    targetChapters: n.targetChapters, styleGuide: n.styleGuide, pov: n.pov, forbiddenWords: n.forbiddenWords,
  };
}

function novelStruct(n: { title: string; subtitle: string; author: string; genre: string; tags: string[]; synopsis: string; coverKey: string; status: string; wordGoal: number; targetChapters: number; styleGuide: string; pov: string; forbiddenWords: string[] }): string {
  return JSON.stringify([n.title, n.subtitle, n.author, n.genre, n.tags, n.synopsis, n.coverKey, n.status, n.wordGoal, n.targetChapters, n.styleGuide, n.pov, n.forbiddenWords]);
}

function novelSnapshot(n: Novel): SyncEntitySnapshot {
  const struct = novelStruct(n);
  return { kind: "novel", id: n.id, novelId: n.id, updatedAt: n.updatedAt, hash: sha256(struct), struct };
}

function remoteNovelSnapshot(m: SyncNovelMeta): SyncEntitySnapshot {
  const struct = novelStruct(m);
  return { kind: "novel", id: m.id, novelId: m.id, updatedAt: m.updatedAt, hash: sha256(struct), struct };
}

function volumeSnapshot(v: Volume): SyncEntitySnapshot {
  const struct = JSON.stringify([v.title, v.summary, v.orderIndex]);
  return { kind: "volume", id: v.id, novelId: v.novelId, updatedAt: v.updatedAt, hash: sha256(struct), struct };
}

function remoteVolumeSnapshot(v: SyncVolumeMeta, novelId: string): SyncEntitySnapshot {
  const struct = JSON.stringify([v.title, v.summary, v.orderIndex]);
  return { kind: "volume", id: v.id, novelId, updatedAt: v.updatedAt, hash: sha256(struct), struct };
}

function chapterStruct(c: { title: string; orderIndex: number; status: string; volumeId: string | null; summary: string; notes: string }): string {
  return JSON.stringify([c.title, c.orderIndex, c.status, c.volumeId ?? null, c.summary, c.notes]);
}

function chapterSnapshot(c: Chapter): SyncEntitySnapshot {
  return { kind: "chapter", id: c.id, novelId: c.novelId, updatedAt: c.updatedAt, hash: sha256(c.content), struct: chapterStruct(c) };
}

function remoteChapterSnapshot(c: SyncChapterMeta, novelId: string): SyncEntitySnapshot {
  return { kind: "chapter", id: c.id, novelId, updatedAt: c.updatedAt, hash: c.contentHash, struct: chapterStruct(c) };
}

/* ------------------------------ 基线/冲突工件 ------------------------------ */

interface SyncContext {
  opts: SyncEngineOptions;
  store: SyncBaselineStore;
  entries: Map<string, BaselineEntry>;
  report: SyncReport;
}

function setBaseline(ctx: SyncContext, snap: SyncEntitySnapshot, updatedAt: string, content?: string): void {
  const key = entityKey(snap.kind, snap.id);
  const prev = ctx.entries.get(key);
  let contentRef = prev?.contentRef;
  if (snap.kind === "chapter" && content !== undefined) contentRef = ctx.store.writeBaseContent(key, content);
  ctx.entries.set(key, { ...snap, updatedAt, contentRef, syncedAt: new Date().toISOString() });
}

function dropBaseline(ctx: SyncContext, kind: SyncEntityKind, id: string): void {
  const key = entityKey(kind, id);
  const prev = ctx.entries.get(key);
  if (prev?.contentRef) ctx.store.removeBaseContent(prev.contentRef);
  ctx.entries.delete(key);
}

function dropNovelBaseline(ctx: SyncContext, novelId: string): void {
  for (const [key, entry] of [...ctx.entries]) {
    if (entry.novelId === novelId) {
      if (entry.contentRef) ctx.store.removeBaseContent(entry.contentRef);
      ctx.entries.delete(key);
    }
  }
}

function recordConflict(
  ctx: SyncContext,
  kind: SyncEntityKind,
  id: string,
  novelId: string,
  decision: "conflict" | "conflict-delete",
  versions: { base?: SyncConflict["base"]; local?: SyncConflict["local"]; remote?: SyncConflict["remote"] },
  extra?: { mergePreview?: string; mergeConflicts?: MergeConflict[] },
): void {
  const conflict: SyncConflict = { key: entityKey(kind, id), kind, id, novelId, decision, at: new Date().toISOString(), ...versions, ...extra };
  ctx.store.writeConflict(conflict);
  ctx.report.conflicts.push(conflict);
}

function versionOf(snap: SyncEntitySnapshot | BaselineEntry | undefined, content?: string) {
  if (!snap) return undefined;
  return { updatedAt: snap.updatedAt, hash: snap.hash, struct: snap.struct, ...(content !== undefined ? { content } : {}) };
}

/** 推送 409：重拉对端当前版本 → 收敛或冲突（绝不覆盖）。 */
async function resolvePush409(
  ctx: SyncContext,
  kind: SyncEntityKind,
  id: string,
  novelId: string,
  localSnap: SyncEntitySnapshot,
  localContent?: string,
): Promise<void> {
  const path = kind === "novel" ? `/novels/${id}` : kind === "volume" ? `/volumes/${id}` : `/chapters/${id}`;
  const res = await hubFetch(ctx.opts, "GET", path);
  if (res.status !== 200 || !res.body) {
    recordConflict(ctx, kind, id, novelId, "conflict", { local: versionOf(localSnap, localContent) });
    return;
  }
  const body = res.body as Record<string, unknown>;
  const remoteSnap: SyncEntitySnapshot =
    kind === "chapter"
      ? { kind, id, novelId, updatedAt: String(body.updatedAt), hash: sha256(String(body.content ?? "")), struct: chapterStruct(body as unknown as Chapter) }
      : kind === "volume"
        ? volumeSnapshot(body as unknown as Volume)
        : novelSnapshot(body as unknown as Novel);
  if (sameEntity(localSnap, remoteSnap)) {
    setBaseline(ctx, localSnap, remoteSnap.updatedAt, localContent);
    ctx.report.converged += 1;
  } else {
    recordConflict(ctx, kind, id, novelId, "conflict", {
      base: versionOf(ctx.entries.get(entityKey(kind, id)), ctx.store.readBaseContent(ctx.entries.get(entityKey(kind, id))?.contentRef)),
      local: versionOf(localSnap, localContent),
      remote: versionOf(remoteSnap, kind === "chapter" ? String(body.content ?? "") : undefined),
    });
  }
}

/* ------------------------------ M3 合并裁决 ------------------------------ */

function chapterVersionOf(c: Chapter): ChapterVersion {
  return { content: c.content, title: c.title, summary: c.summary, notes: c.notes, status: c.status, orderIndex: c.orderIndex, volumeId: c.volumeId };
}

/** 本地章写入：镜像 PATCH 路由副作用（字数口径/档案 stale/锁重锚/位置移动）。 */
function writeLocalChapter(
  cid: string,
  patch: Partial<Chapter>,
  placement?: { volumeId: string | null; orderIndex: number },
  expectedUpdatedAt?: string,
): Chapter {
  return tx(() => {
    const current = repo.getChapter(cid);
    if (!current) throw new Error(`chapter not found: ${cid}`);
    // 并发护栏：tx 内重查当前版本，与抓取快照时不一致说明作者刚刚落笔，绝不能覆盖
    if (expectedUpdatedAt !== undefined && current.updatedAt !== expectedUpdatedAt) {
      throw new LocalVersionChangedError(cid);
    }
    const next = repo.updateChapter(cid, patch);
    if (patch.content !== undefined && patch.content !== current.content) {
      repo.markArchiveStale(cid);
      repo.markArchivesStaleAfter(current.novelId, current.orderIndex);
      reanchorChapterLocks(cid);
    }
    if (placement && (placement.volumeId !== current.volumeId || placement.orderIndex !== current.orderIndex)) {
      return repo.moveChapter(cid, placement);
    }
    return next;
  });
}

/** 章冲突三方裁决：有基线 → diff3 自动合并回写双端；无基线/dirty → 冲突工件保双端。 */
async function arbitrateChapterConflict(
  ctx: SyncContext,
  cid: string,
  novelId: string,
  base: BaselineEntry | undefined,
  local: Chapter,
  remoteMeta: SyncChapterMeta,
): Promise<void> {
  const full = await hubFetch(ctx.opts, "GET", `/chapters/${cid}`);
  if (full.status !== 200 || !full.body) throw new Error(`get chapter HTTP ${full.status}`);
  const rc = full.body as unknown as Chapter;
  const baseContent = ctx.store.readBaseContent(base?.contentRef);
  const localSnap = chapterSnapshot(local);
  const remoteSnap = remoteChapterSnapshot(remoteMeta, novelId);
  if (!base || baseContent === undefined) {
    recordConflict(ctx, "chapter", cid, novelId, "conflict", {
      base: versionOf(base, baseContent),
      local: versionOf(localSnap, local.content),
      remote: versionOf(remoteSnap, rc.content),
    });
    return;
  }
  const [bTitle, bOrder, bStatus, bVolume, bSummary, bNotes] = JSON.parse(base.struct) as [string, number, string, string | null, string, string];
  const baseVer: ChapterVersion = { content: baseContent, title: bTitle, summary: bSummary, notes: bNotes, status: bStatus, orderIndex: bOrder, volumeId: bVolume };
  const merged = mergeChapter(baseVer, chapterVersionOf(local), chapterVersionOf(rc));
  if (!merged.clean) {
    recordConflict(ctx, "chapter", cid, novelId, "conflict", {
      base: versionOf(base, baseContent),
      local: versionOf(localSnap, local.content),
      remote: versionOf(remoteSnap, rc.content),
    }, { mergePreview: merged.content, mergeConflicts: merged.conflicts });
    return;
  }
  // 先推送 Hub，成功后才写回本地 SQLite：Hub 返回 409 时本地库保持作者原稿，绝不被预先篡改
  const res = await hubFetch(ctx.opts, "PATCH", `/chapters/${cid}`, {
    title: merged.fields.title,
    content: merged.content,
    summary: merged.fields.summary,
    notes: merged.fields.notes,
    status: merged.fields.status,
    expectedUpdatedAt: rc.updatedAt,
  });
  if (res.status === 409) {
    recordConflict(ctx, "chapter", cid, novelId, "conflict", {
      base: versionOf(base, baseContent),
      // 本地未改动的原稿（不是合并预览），面板据此做真三方对照
      local: versionOf(localSnap, local.content),
      remote: versionOf(remoteSnap, rc.content),
    }, { mergePreview: merged.content, mergeConflicts: merged.conflicts });
    return;
  }
  if (res.status !== 200 || !res.body) throw new Error(`merge push chapter HTTP ${res.status}`);
  let updatedAt = String(res.body.updatedAt);
  const updated = writeLocalChapter(cid, {
    title: merged.fields.title,
    content: merged.content,
    summary: merged.fields.summary,
    notes: merged.fields.notes,
    status: merged.fields.status as Chapter["status"],
    wordCount: countWords(merged.content),
  }, { volumeId: merged.fields.volumeId, orderIndex: merged.fields.orderIndex }, local.updatedAt);
  if (merged.fields.volumeId !== rc.volumeId || merged.fields.orderIndex !== rc.orderIndex) {
    const moved = await hubFetch(ctx.opts, "POST", `/chapters/${cid}/move`, { volumeId: merged.fields.volumeId, orderIndex: merged.fields.orderIndex });
    if (moved.status === 200 && moved.body) updatedAt = String(moved.body.updatedAt);
    else throw new Error(`merge move chapter HTTP ${moved.status}`);
  }
  setBaseline(ctx, chapterSnapshot(updated), updatedAt, merged.content);
  ctx.report.merged += 1;
}

/** 书/卷冲突字段级三方：干净 → 本地应用 + 推送；同字段双改 → 工件。 */
async function arbitrateFieldsConflict(
  ctx: SyncContext,
  kind: "novel" | "volume",
  id: string,
  novelId: string,
  base: BaselineEntry | undefined,
  localSnap: SyncEntitySnapshot | undefined,
  remoteSnap: SyncEntitySnapshot | undefined,
  localObj: Record<string, unknown>,
  remoteObj: Record<string, unknown>,
): Promise<void> {
  const fieldNames = kind === "novel"
    ? ["title", "subtitle", "author", "genre", "tags", "synopsis", "coverKey", "status", "wordGoal", "targetChapters", "styleGuide", "pov", "forbiddenWords"]
    : ["title", "summary", "orderIndex"];
  if (!base || !localSnap || !remoteSnap) {
    recordConflict(ctx, kind, id, novelId, "conflict", { base: versionOf(base), local: versionOf(localSnap), remote: versionOf(remoteSnap) });
    return;
  }
  const baseValues = JSON.parse(base.struct) as unknown[];
  const merged: Record<string, unknown> = {};
  const fieldConflicts: MergeConflict[] = [];
  fieldNames.forEach((name, i) => {
    const r = mergeValue3(baseValues[i], localObj[name], remoteObj[name]);
    merged[name] = r.value;
    if (r.conflict) fieldConflicts.push({ type: "field", field: name, base: JSON.stringify(baseValues[i] ?? null), local: JSON.stringify(localObj[name] ?? null), remote: JSON.stringify(remoteObj[name] ?? null) });
  });
  if (fieldConflicts.length > 0) {
    recordConflict(ctx, kind, id, novelId, "conflict", { base: versionOf(base), local: versionOf(localSnap), remote: versionOf(remoteSnap) }, { mergeConflicts: fieldConflicts });
    return;
  }
  const localPatch = { ...merged };
  const pushPayload = { ...merged };
  if (kind === "volume") {
    if (localPatch.orderIndex === localObj.orderIndex) delete localPatch.orderIndex;
    if (pushPayload.orderIndex === remoteObj.orderIndex) delete pushPayload.orderIndex;
  }
  const updated = kind === "novel"
    ? tx(() => repo.updateNovel(id, localPatch as Partial<Novel>))
    : tx(() => repo.updateVolume(id, localPatch as Partial<Volume>));
  if (Object.keys(pushPayload).length === 0) {
    setBaseline(ctx, remoteSnap, remoteSnap.updatedAt);
    ctx.report.converged += 1;
    return;
  }
  const res = await hubFetch(ctx.opts, "PATCH", `/${kind === "novel" ? "novels" : "volumes"}/${id}`, { ...pushPayload, expectedUpdatedAt: remoteSnap.updatedAt });
  if (res.status === 200 && res.body) {
    const snap = kind === "novel" ? novelSnapshot(updated as Novel) : volumeSnapshot(updated as Volume);
    setBaseline(ctx, snap, String(res.body.updatedAt));
    ctx.report.merged += 1;
  } else if (res.status === 409) {
    recordConflict(ctx, kind, id, novelId, "conflict", { base: versionOf(base), local: versionOf(localSnap), remote: versionOf(remoteSnap) });
  } else {
    throw new Error(`merge push ${kind} HTTP ${res.status}`);
  }
}

/* ------------------------------ 逐书同步 ------------------------------ */

async function syncNovel(ctx: SyncContext, id: string): Promise<void> {
  const { report } = ctx;
  const hubRes = await hubFetch(ctx.opts, "GET", `/novels/${id}/sync-manifest`);
  const localNovel = repo.getNovel(id);
  const baseNovel = ctx.entries.get(entityKey("novel", id));

  if (hubRes.status === 404) {
    if (localNovel) {
      const local = novelSnapshot(localNovel);
      const decision = decideEntity({ base: baseNovel, local, remote: undefined });
      if (decision === "create-remote") {
        const created = await hubFetch(ctx.opts, "POST", "/novels", { id, ...novelFields(localNovel) });
        if (created.status !== 201 || !created.body) throw new Error(`create novel HTTP ${created.status}`);
        setBaseline(ctx, local, String(created.body.updatedAt));
        report.createdRemote += 1;
        const manifest = await hubFetch(ctx.opts, "GET", `/novels/${id}/sync-manifest`);
        if (manifest.status === 200 && manifest.body) {
          await syncVolumes(ctx, id, manifest.body as unknown as SyncManifest);
          await syncChapters(ctx, id, manifest.body as unknown as SyncManifest);
        }
      } else if (decision === "delete-local") {
        if (countProvenanceByNovel(id) > 0) {
          report.errors.push({ key: entityKey("novel", id), code: "delete-guarded", message: "novel has provenance records; kept local" });
          return;
        }
        repo.deleteNovel(id);
        dropNovelBaseline(ctx, id);
        report.deletedLocal += 1;
      } else if (decision === "conflict-delete") {
        recordConflict(ctx, "novel", id, id, "conflict-delete", { base: versionOf(baseNovel), local: versionOf(local) });
      }
    } else if (baseNovel) {
      dropNovelBaseline(ctx, id);
      report.converged += 1;
    }
    return;
  }
  if (hubRes.status !== 200 || !hubRes.body) throw new Error(`sync-manifest HTTP ${hubRes.status}`);
  const manifest = hubRes.body as unknown as SyncManifest;

  if (!localNovel) {
    const remote = remoteNovelSnapshot(manifest.novel);
    const decision = decideEntity({ base: baseNovel, local: undefined, remote });
    if (decision === "create-local") {
      const full = await hubFetch(ctx.opts, "GET", `/novels/${id}`);
      if (full.status !== 200 || !full.body) throw new Error(`get novel HTTP ${full.status}`);
      const created = repo.createNovel({ ...(full.body as unknown as Novel), id });
      setBaseline(ctx, novelSnapshot(created), created.updatedAt);
      report.createdLocal += 1;
      await syncVolumes(ctx, id, manifest);
      await syncChapters(ctx, id, manifest);
    } else if (decision === "delete-remote") {
      const del = await hubFetch(ctx.opts, "DELETE", `/novels/${id}`);
      if (del.status === 200) {
        dropNovelBaseline(ctx, id);
        report.deletedRemote += 1;
      } else {
        report.errors.push({ key: entityKey("novel", id), code: "remote-delete-failed", message: `HTTP ${del.status}` });
      }
    } else if (decision === "conflict-delete") {
      recordConflict(ctx, "novel", id, id, "conflict-delete", { base: versionOf(baseNovel), remote: versionOf(remote) });
    }
    return;
  }

  const localSnap = novelSnapshot(localNovel);
  const remoteSnap = remoteNovelSnapshot(manifest.novel);
  const decision = decideEntity({ base: baseNovel, local: localSnap, remote: remoteSnap });
  if (decision === "push") {
    const res = await hubFetch(ctx.opts, "PATCH", `/novels/${id}`, { ...novelFields(localNovel), expectedUpdatedAt: manifest.novel.updatedAt });
    if (res.status === 200 && res.body) {
      setBaseline(ctx, localSnap, String(res.body.updatedAt));
      report.pushed += 1;
    } else if (res.status === 409) {
      await resolvePush409(ctx, "novel", id, id, localSnap);
    } else {
      throw new Error(`push novel HTTP ${res.status}`);
    }
  } else if (decision === "pull") {
    const full = await hubFetch(ctx.opts, "GET", `/novels/${id}`);
    if (full.status !== 200 || !full.body) throw new Error(`get novel HTTP ${full.status}`);
    const updated = tx(() => repo.updateNovel(id, novelFields(full.body as unknown as Novel) as Partial<Novel>));
    setBaseline(ctx, remoteSnap, updated.updatedAt);
    report.pulled += 1;
  } else if (decision === "converge") {
    setBaseline(ctx, localSnap, localNovel.updatedAt);
    report.converged += 1;
  } else if (decision === "conflict") {
    await arbitrateFieldsConflict(ctx, "novel", id, id, baseNovel, localSnap, remoteSnap, localNovel as unknown as Record<string, unknown>, manifest.novel as unknown as Record<string, unknown>);
  } else {
    report.noop += 1;
  }
  await syncVolumes(ctx, id, manifest);
  await syncChapters(ctx, id, manifest);
}

async function syncVolumes(ctx: SyncContext, novelId: string, manifest: SyncManifest): Promise<void> {
  const { report } = ctx;
  const localVols = repo.listVolumes(novelId);
  const ids = new Set<string>([
    ...localVols.map((v) => v.id),
    ...manifest.volumes.map((v) => v.id),
    ...[...ctx.entries.values()].filter((e) => e.kind === "volume" && e.novelId === novelId).map((e) => e.id),
  ]);
  for (const vid of ids) {
    const key = entityKey("volume", vid);
    try {
      const local = localVols.find((v) => v.id === vid);
      const remote = manifest.volumes.find((v) => v.id === vid);
      const base = ctx.entries.get(key);
      const localSnap = local ? volumeSnapshot(local) : undefined;
      const remoteSnap = remote ? remoteVolumeSnapshot(remote, novelId) : undefined;
      const decision = decideEntity({ base, local: localSnap, remote: remoteSnap });
      if (decision === "noop") { report.noop += 1; continue; }
      if (decision === "create-remote" && local && localSnap) {
        const res = await hubFetch(ctx.opts, "POST", "/volumes", { novelId, id: vid, title: local.title, summary: local.summary, orderIndex: local.orderIndex });
        if (res.status !== 201 || !res.body) throw new Error(`create volume HTTP ${res.status}`);
        setBaseline(ctx, localSnap, String(res.body.updatedAt));
        report.createdRemote += 1;
      } else if (decision === "create-local" && remote && remoteSnap) {
        const created = repo.createVolume(novelId, { id: vid, title: remote.title, summary: remote.summary, orderIndex: remote.orderIndex });
        setBaseline(ctx, remoteSnap, created.updatedAt);
        report.createdLocal += 1;
      } else if (decision === "push" && local && localSnap && remote) {
        const fields: Record<string, unknown> = {};
        if (local.title !== remote.title) fields.title = local.title;
        if (local.summary !== remote.summary) fields.summary = local.summary;
        if (local.orderIndex !== remote.orderIndex) fields.orderIndex = local.orderIndex;
        const res = await hubFetch(ctx.opts, "PATCH", `/volumes/${vid}`, { ...fields, expectedUpdatedAt: remote.updatedAt });
        if (res.status === 200 && res.body) {
          setBaseline(ctx, localSnap, String(res.body.updatedAt));
          report.pushed += 1;
        } else if (res.status === 409) {
          await resolvePush409(ctx, "volume", vid, novelId, localSnap);
        } else {
          throw new Error(`push volume HTTP ${res.status}`);
        }
      } else if (decision === "pull" && remote && remoteSnap && local) {
        const updated = tx(() => repo.updateVolume(vid, {
          title: remote.title,
          summary: remote.summary,
          ...(remote.orderIndex !== local.orderIndex ? { orderIndex: remote.orderIndex } : {}),
        }));
        setBaseline(ctx, remoteSnap, updated.updatedAt);
        report.pulled += 1;
      } else if (decision === "delete-local") {
        repo.deleteVolume(vid);
        dropBaseline(ctx, "volume", vid);
        report.deletedLocal += 1;
      } else if (decision === "delete-remote") {
        const del = await hubFetch(ctx.opts, "DELETE", `/volumes/${vid}`);
        if (del.status === 200) {
          dropBaseline(ctx, "volume", vid);
          report.deletedRemote += 1;
        } else {
          report.errors.push({ key, code: "remote-delete-failed", message: `HTTP ${del.status}` });
        }
      } else if (decision === "delete-converge") {
        dropBaseline(ctx, "volume", vid);
        report.converged += 1;
      } else if (decision === "converge" && localSnap) {
        setBaseline(ctx, localSnap, localSnap.updatedAt);
        report.converged += 1;
      } else if (decision === "conflict" && local && remote) {
        await arbitrateFieldsConflict(ctx, "volume", vid, novelId, base, localSnap, remoteSnap, local as unknown as Record<string, unknown>, remote as unknown as Record<string, unknown>);
      } else if (decision === "conflict" || decision === "conflict-delete") {
        recordConflict(ctx, "volume", vid, novelId, decision, { base: versionOf(base), local: versionOf(localSnap), remote: versionOf(remoteSnap) });
      }
    } catch (error) {
      report.errors.push({ key, code: "volume-sync-failed", message: sanitize(error, ctx.opts.token) });
    }
  }
}

async function syncChapters(ctx: SyncContext, novelId: string, manifest: SyncManifest): Promise<void> {
  const { report } = ctx;
  const localChs = repo.listChapters(novelId, true);
  const ids = new Set<string>([
    ...localChs.map((c) => c.id),
    ...manifest.chapters.map((c) => c.id),
    ...[...ctx.entries.values()].filter((e) => e.kind === "chapter" && e.novelId === novelId).map((e) => e.id),
  ]);
  for (const cid of ids) {
    const key = entityKey("chapter", cid);
    try {
      const local = localChs.find((c) => c.id === cid);
      const remote = manifest.chapters.find((c) => c.id === cid);
      const base = ctx.entries.get(key);
      const localSnap = local ? chapterSnapshot(local) : undefined;
      const remoteSnap = remote ? remoteChapterSnapshot(remote, novelId) : undefined;
      const decision = decideEntity({ base, local: localSnap, remote: remoteSnap });
      if (decision === "noop") { report.noop += 1; continue; }
      if (decision === "create-remote" && local && localSnap) {
        const created = await hubFetch(ctx.opts, "POST", "/chapters", { novelId, id: cid, volumeId: local.volumeId, title: local.title, content: local.content, orderIndex: local.orderIndex });
        if (created.status !== 201 || !created.body) throw new Error(`create chapter HTTP ${created.status}`);
        const patched = await hubFetch(ctx.opts, "PATCH", `/chapters/${cid}`, { summary: local.summary, notes: local.notes, status: local.status, expectedUpdatedAt: String(created.body.updatedAt) });
        if (patched.status !== 200 || !patched.body) throw new Error(`finalize chapter HTTP ${patched.status}`);
        setBaseline(ctx, localSnap, String(patched.body.updatedAt), local.content);
        report.createdRemote += 1;
      } else if (decision === "create-local" && remote && remoteSnap) {
        const full = await hubFetch(ctx.opts, "GET", `/chapters/${cid}`);
        if (full.status !== 200 || !full.body) throw new Error(`get chapter HTTP ${full.status}`);
        const rc = full.body as unknown as Chapter;
        const created = repo.createChapter(novelId, { id: cid, title: rc.title, content: rc.content, volumeId: rc.volumeId, orderIndex: rc.orderIndex });
        const updated = tx(() => repo.updateChapter(created.id, { summary: rc.summary, notes: rc.notes, status: rc.status, wordCount: countWords(rc.content) }));
        setBaseline(ctx, remoteSnap, updated.updatedAt, rc.content);
        report.createdLocal += 1;
      } else if (decision === "push" && local && localSnap && remote) {
        const fields: Record<string, unknown> = {};
        if (local.title !== remote.title) fields.title = local.title;
        if (local.summary !== remote.summary) fields.summary = local.summary;
        if (local.notes !== remote.notes) fields.notes = local.notes;
        if (local.status !== remote.status) fields.status = local.status;
        if (localSnap.hash !== remote.contentHash) fields.content = local.content;
        let updatedAt = remote.updatedAt;
        if (Object.keys(fields).length > 0) {
          const res = await hubFetch(ctx.opts, "PATCH", `/chapters/${cid}`, { ...fields, expectedUpdatedAt: remote.updatedAt });
          if (res.status === 200 && res.body) {
            updatedAt = String(res.body.updatedAt);
          } else if (res.status === 409) {
            await resolvePush409(ctx, "chapter", cid, novelId, localSnap, local.content);
            continue;
          } else {
            throw new Error(`push chapter HTTP ${res.status}`);
          }
        }
        if (local.volumeId !== remote.volumeId || local.orderIndex !== remote.orderIndex) {
          const moved = await hubFetch(ctx.opts, "POST", `/chapters/${cid}/move`, { volumeId: local.volumeId, orderIndex: local.orderIndex });
          if (moved.status === 200 && moved.body) updatedAt = String(moved.body.updatedAt);
          else if (moved.status !== 200) throw new Error(`move chapter HTTP ${moved.status}`);
        }
        setBaseline(ctx, localSnap, updatedAt, local.content);
        report.pushed += 1;
      } else if (decision === "pull" && remote && remoteSnap) {
        const full = await hubFetch(ctx.opts, "GET", `/chapters/${cid}`);
        if (full.status !== 200 || !full.body) throw new Error(`get chapter HTTP ${full.status}`);
        const rc = full.body as unknown as Chapter;
        // 传入抓取前的本地 updatedAt：tx 内重查不一致即中止覆盖，留待下轮重新裁决
        const updated = writeLocalChapter(cid, { title: rc.title, content: rc.content, summary: rc.summary, notes: rc.notes, status: rc.status, wordCount: countWords(rc.content) }, local ? { volumeId: rc.volumeId, orderIndex: rc.orderIndex } : undefined, local?.updatedAt);
        setBaseline(ctx, remoteSnap, updated.updatedAt, rc.content);
        report.pulled += 1;
      } else if (decision === "delete-local") {
        if (hasChapterLocks(cid) || countProvenanceByChapter(cid) > 0) {
          report.errors.push({ key, code: "delete-guarded", message: "chapter has locks/provenance; kept local" });
          continue;
        }
        repo.deleteChapter(cid);
        dropBaseline(ctx, "chapter", cid);
        report.deletedLocal += 1;
      } else if (decision === "delete-remote") {
        const del = await hubFetch(ctx.opts, "DELETE", `/chapters/${cid}`);
        if (del.status === 200) {
          dropBaseline(ctx, "chapter", cid);
          report.deletedRemote += 1;
        } else {
          report.errors.push({ key, code: "remote-delete-failed", message: `HTTP ${del.status}` });
        }
      } else if (decision === "delete-converge") {
        dropBaseline(ctx, "chapter", cid);
        report.converged += 1;
      } else if (decision === "converge" && localSnap && local) {
        setBaseline(ctx, localSnap, local.updatedAt, local.content);
        report.converged += 1;
      } else if (decision === "conflict" && local && remote) {
        await arbitrateChapterConflict(ctx, cid, novelId, base, local, remote);
      } else if (decision === "conflict" || decision === "conflict-delete") {
        let remoteContent: string | undefined;
        if (remote) {
          const full = await hubFetch(ctx.opts, "GET", `/chapters/${cid}`);
          if (full.status === 200 && full.body) remoteContent = String((full.body as Record<string, unknown>).content ?? "");
        }
        recordConflict(ctx, "chapter", cid, novelId, decision, {
          base: versionOf(base, ctx.store.readBaseContent(base?.contentRef)),
          local: versionOf(localSnap, local?.content),
          remote: versionOf(remoteSnap, remoteContent),
        });
      }
    } catch (error) {
      // 本地版本在同步途中被作者改动：本次放弃覆盖，不记错误，留待下一轮重新裁决
      if (error instanceof LocalVersionChangedError) continue;
      report.errors.push({ key, code: "chapter-sync-failed", message: sanitize(error, ctx.opts.token) });
    }
  }
}

/** 单轮双向同步：hub 无状态，基线只存客户端；冲突标记不合并，守卫拒绝只报告。 */
export async function runSyncOnce(opts: SyncEngineOptions): Promise<SyncReport> {
  return withBaselineLock(opts.baselineDir, () => runSyncOnceUnlocked(opts));
}

async function runSyncOnceUnlocked(opts: SyncEngineOptions): Promise<SyncReport> {
  const report: SyncReport = {
    startedAt: new Date().toISOString(), finishedAt: "", ok: true, novels: 0,
    pulled: 0, pushed: 0, createdRemote: 0, createdLocal: 0, deletedLocal: 0, deletedRemote: 0,
    converged: 0, merged: 0, noop: 0, conflicts: [], errors: [],
  };
  // 整库恢复/回滚期间绝不能同步：本地库与资产正在被整体替换
  if (isWorkspaceMutationLocked()) {
    report.errors.push({ code: "workspace-mutation-locked", message: "工作区正在恢复或回滚，已跳过本轮同步" });
    report.finishedAt = new Date().toISOString();
    report.ok = false;
    return report;
  }
  const store = new SyncBaselineStore(opts.baselineDir);
  const loaded = store.load();
  const workspaceRevision = getWorkspaceRevision();
  let entries = loaded.entries;
  if (loaded.workspaceRevision !== workspaceRevision) {
    // 基线写入后发生过整库恢复或回滚：旧基线与旧正文缓存整体失效。
    // 以无基线状态重新比对 —— 一切差异都标为冲突，绝不覆盖云端。
    entries = new Map();
    store.clearBaseContents();
  }
  const ctx: SyncContext = { opts, store, entries, report };
  try {
    const hubList = await hubFetch(opts, "GET", "/novels");
    if (hubList.status !== 200 || !hubList.body) throw new Error(`hub /novels HTTP ${hubList.status}`);
    const hubIds = ((hubList.body.items ?? []) as Array<{ id: string }>).map((n) => String(n.id));
    const localIds = repo.listNovels().map((n) => n.id);
    let ids = [...new Set([...hubIds, ...localIds])];
    if (opts.novelIds?.length) ids = ids.filter((id) => opts.novelIds!.includes(id));
    for (const id of ids) {
      report.novels += 1;
      try {
        await syncNovel(ctx, id);
      } catch (error) {
        report.errors.push({ key: entityKey("novel", id), code: "novel-sync-failed", message: sanitize(error, opts.token) });
      }
    }
  } catch (error) {
    report.errors.push({ code: "hub-unreachable", message: sanitize(error, opts.token) });
  }
  report.finishedAt = new Date().toISOString();
  try {
    store.save(entries, report.finishedAt, workspaceRevision);
  } catch (error) {
    report.errors.push({ code: "baseline-save-failed", message: sanitize(error, opts.token) });
  }
  report.ok = report.errors.length === 0;
  return report;
}

/* ------------------------------ M3 冲突解决 ------------------------------ */

export type ConflictResolutionAction = "keep-local" | "keep-remote" | "use-merged" | "copy-remote";

/**
 * 同步基线/冲突工件的统一目录：数据库同目录（便携模式跟随 DB，不写死 userData）。
 * 桌面 worker、API 路由与测试必须共用它，否则面板会读不到工件。
 */
export function syncBaselineDir(dbPath: string): string {
  return path.dirname(dbPath);
}

export interface ResolveConflictOptions {
  baselineDir: string;
  file: string;
  action: ConflictResolutionAction;
}

export interface ResolveConflictResult {
  ok: boolean;
  action?: ConflictResolutionAction;
  key?: string;
  error?: string;
  /** use-merged 仍有未解决冲突时，为保住远端冲突段落改写而生成的副本章 ID。 */
  preservedRemoteCopyId?: string;
}

export interface SyncConflictSummary {
  file: string;
  kind: SyncEntityKind;
  id: string;
  novelId: string;
  decision: string;
  at: string;
  hasMergePreview: boolean;
}

const CONFLICT_FILE_PATTERN = /^[A-Za-z0-9_-]+\.json$/;
const NOVEL_FIELD_NAMES = ["title", "subtitle", "author", "genre", "tags", "synopsis", "coverKey", "status", "wordGoal", "targetChapters", "styleGuide", "pov", "forbiddenWords"] as const;

/** 冲突工件清单（只回相对文件名，绝不暴露绝对用户路径）。 */
export function listSyncConflicts(baselineDir: string): SyncConflictSummary[] {
  const dir = path.join(baselineDir, SYNC_CONFLICT_DIR);
  let names: string[] = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const items: SyncConflictSummary[] = [];
  for (const name of names) {
    if (!CONFLICT_FILE_PATTERN.test(name)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")) as SyncConflict;
      if (!parsed?.key || !parsed.kind || !parsed.id) continue;
      items.push({ file: name, kind: parsed.kind, id: parsed.id, novelId: parsed.novelId, decision: parsed.decision, at: parsed.at, hasMergePreview: Boolean(parsed.mergePreview) });
    } catch { /* 损坏工件跳过 */ }
  }
  return items.sort((a, b) => b.at.localeCompare(a.at));
}

export function readSyncConflict(baselineDir: string, file: string): SyncConflict | null {
  if (!CONFLICT_FILE_PATTERN.test(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(path.join(baselineDir, SYNC_CONFLICT_DIR, file), "utf8")) as SyncConflict;
  } catch {
    return null;
  }
}

/**
 * 冲突解决（基线语义经 G17–G19 实证）：
 * - keep-local：基线 := 远端版本 → 下轮 push 本地；远端缺席则清基线 → create-remote；本地缺席则下轮 delete-remote；
 * - keep-remote：远端版本应用到本地（缺席则重建）→ 基线 := 远端 → 下轮 noop；
 * - use-merged：合并预览写本地正文 → 基线 := 远端 → 下轮 push 合并结果；
 * - copy-remote：远端正文建副本章（自动新 ID）→ 原件按 keep-local 语义。
 * 成功后删除工件；绝不静默覆盖未选择的一侧。
 */
export async function resolveSyncConflict(opts: ResolveConflictOptions): Promise<ResolveConflictResult> {
  return withBaselineLock(opts.baselineDir, () => resolveSyncConflictUnlocked(opts));
}

async function resolveSyncConflictUnlocked(opts: ResolveConflictOptions): Promise<ResolveConflictResult> {
  const artifact = readSyncConflict(opts.baselineDir, opts.file);
  if (!artifact) return { ok: false, error: "冲突工件不存在" };
  const store = new SyncBaselineStore(opts.baselineDir);
  const loaded = store.load();
  const workspaceRevision = getWorkspaceRevision();
  // 整库恢复/回滚后旧基线整体失效：不得把过期条目带回新一轮
  if (loaded.workspaceRevision !== workspaceRevision) store.clearBaseContents();
  const entries = loaded.workspaceRevision === workspaceRevision ? loaded.entries : new Map<string, BaselineEntry>();
  const key = entityKey(artifact.kind, artifact.id);
  const setBase = (v: SyncConflict["remote"]) => {
    if (!v) { entries.delete(key); return; }
    let contentRef = entries.get(key)?.contentRef;
    if (artifact.kind === "chapter" && v.content !== undefined) contentRef = store.writeBaseContent(key, v.content);
    entries.set(key, { kind: artifact.kind, id: artifact.id, novelId: artifact.novelId, updatedAt: v.updatedAt, hash: v.hash, struct: v.struct, contentRef, syncedAt: new Date().toISOString() });
  };
  const applyRemoteToLocal = (): boolean => {
    const v = artifact.remote;
    if (!v) return false;
    if (artifact.kind === "chapter") {
      const [title, orderIndex, status, volumeId, summary, notes] = JSON.parse(v.struct) as [string, number, string, string | null, string, string];
      const content = v.content ?? "";
      if (!repo.getChapter(artifact.id)) {
        if (!repo.getNovel(artifact.novelId)) return false;
        const created = repo.createChapter(artifact.novelId, { id: artifact.id, title, content, volumeId, orderIndex });
        tx(() => repo.updateChapter(created.id, { summary, notes, status: status as Chapter["status"], wordCount: countWords(content) }));
        return true;
      }
      writeLocalChapter(artifact.id, { title, content, summary, notes, status: status as Chapter["status"], wordCount: countWords(content) }, { volumeId, orderIndex });
      return true;
    }
    if (artifact.kind === "volume") {
      const [title, summary, orderIndex] = JSON.parse(v.struct) as [string, string, number];
      if (!repo.getVolume(artifact.id)) {
        if (!repo.getNovel(artifact.novelId)) return false;
        repo.createVolume(artifact.novelId, { id: artifact.id, title, summary, orderIndex });
        return true;
      }
      tx(() => repo.updateVolume(artifact.id, { title, summary, orderIndex }));
      return true;
    }
    const values = JSON.parse(v.struct) as unknown[];
    const patch = Object.fromEntries(NOVEL_FIELD_NAMES.map((n, i) => [n, values[i]])) as Partial<Novel>;
    if (!repo.getNovel(artifact.id)) {
      repo.createNovel({ ...(patch as Novel), id: artifact.id, title: String(patch.title ?? "未命名作品") });
      return true;
    }
    tx(() => repo.updateNovel(artifact.id, patch));
    return true;
  };
  try {
    let preservedRemoteCopyId: string | undefined;
    if (opts.action === "keep-local") {
      setBase(artifact.remote);
    } else if (opts.action === "keep-remote") {
      if (!applyRemoteToLocal()) return { ok: false, error: "远端版本缺失或父级作品已不存在" };
      setBase(artifact.remote);
    } else if (opts.action === "use-merged") {
      if (artifact.kind !== "chapter" || !artifact.mergePreview) return { ok: false, error: "该冲突没有合并预览" };
      const current = repo.getChapter(artifact.id);
      if (!current) return { ok: false, error: "本地实体已不存在" };
      // 合并预览在冲突区域只保留本地侧：若仍有未解决冲突，直接采用会让远端冲突段落改写被静默丢弃。
      // 先把远端版本落成副本章保底，再写入合并预览 —— 任何一侧都不会凭空消失。
      const unresolved = artifact.mergeConflicts?.length ?? 0;
      let preserved: Chapter | undefined;
      if (unresolved > 0) {
        if (artifact.remote?.content === undefined) {
          return { ok: false, error: "该冲突仍有未解决冲突且缺少远端正文，无法在保留远端改写的前提下采用合并" };
        }
        preserved = repo.createChapter(current.novelId, {
          title: `冲突副本 · ${current.title}`,
          content: artifact.remote.content,
          volumeId: current.volumeId,
          orderIndex: current.orderIndex + 1,
        });
      }
      try {
        writeLocalChapter(artifact.id, { content: artifact.mergePreview, wordCount: countWords(artifact.mergePreview) }, undefined, current.updatedAt);
      } catch (error) {
        // writeLocalChapter 只抛错、从不返回 null：写入失败（含本地版本在解决途中被作者改动）
        // 必须回滚刚建的保底副本，绝不 setBase、绝不删工件，让作者可以重新裁决。
        if (preserved) {
          try { repo.deleteChapter(preserved.id); } catch { /* best effort 回滚 */ }
        }
        return { ok: false, error: sanitize(error, "") };
      }
      if (preserved) preservedRemoteCopyId = preserved.id;
      setBase(artifact.remote);
    } else if (opts.action === "copy-remote") {
      if (artifact.kind !== "chapter" || artifact.remote?.content === undefined) return { ok: false, error: "该冲突没有远端正文可副本" };
      const current = repo.getChapter(artifact.id);
      if (!current) return { ok: false, error: "本地实体已不存在" };
      repo.createChapter(current.novelId, { title: `冲突副本 · ${current.title}`, content: artifact.remote.content, volumeId: current.volumeId, orderIndex: current.orderIndex + 1 });
      setBase(artifact.remote);
    } else {
      return { ok: false, error: "未知解决动作" };
    }
    store.save(entries, new Date().toISOString(), workspaceRevision);
    fs.rmSync(path.join(opts.baselineDir, SYNC_CONFLICT_DIR, opts.file), { force: true });
    return { ok: true, action: opts.action, key, ...(preservedRemoteCopyId ? { preservedRemoteCopyId } : {}) };
  } catch (error) {
    return { ok: false, error: sanitize(error, "") };
  }
}

