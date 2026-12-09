/**
 * M-1 L2 热梗库五平台实时抓取、跨平台去重合并、冷却/互斥锁、手工/置顶/屏蔽保护与按需 AI 提炼引擎。
 *
 * 设计红线：
 * 1. 不改动 yanfield.db SCHEMA_VERSION = 18：同步源配置、ETag/Last-Modified、跨平台元数据与屏蔽指纹
 *    保存在 <dataDir>/memes-live-sync.json（原子落盘）；可选 Cookie 保存在本地加密凭据库 secrets/store.ts；
 * 2. 默认 liveSync.enabled = false，冷启动 0 外部请求；
 * 3. 手工条目与已置顶条目永不被覆盖或清理；已屏蔽条目记住 dedupKey 永不复活。
 */
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { resolveTarget } from "@/lib/ai/engine";
import { streamCompletion } from "@/lib/ai/provider";
import { getDbPath } from "@/lib/db/path";
import { getSettings } from "@/lib/repo";
import { deleteProviderSecret, getProviderSecret, setProviderSecret } from "@/lib/secrets/store";
import type {
  Meme,
  MemeEnrichedCard,
  MemeHistoryCatalogItem,
  MemeHistoryCategory,
  MemeLifecycle,
  MemeLiveSyncSourcePublic,
  MemeLiveSyncSourceResult,
  MemeLiveSyncStatusSummary,
  MemePlatform,
} from "@/lib/types";
import { uid } from "@/lib/ui/cn";
import {
  assertSafeFeedUrl,
  assertSafeHistoryArchiveUrl,
  BUILTIN_MEME_SOURCES,
  FeedSecurityError,
  fetchHistoryArchiveSource,
  fetchSourceWithFallback,
  type MemeLiveSourceRecord,
  type NormalizedFeedItem,
} from "./adapters";
import { getHistoryCatalogByIds, listHistoryCatalog, mapCatalogCategoryLabel } from "./history";
import { createMeme, getMeme, listMemes, softDeleteMeme, updateMeme } from "./repo";

const MAX_SYNC_CONCURRENCY = 5;
const MAX_SYNCED_ACTIVE_MEMES = 400;
const DEFAULT_ARCHIVE_POOL_LIMIT = 2000;
const COOKIE_SECRET_PREFIX = "meme_source_cookie:";

export class MemeLiveSyncError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details?: Record<string, unknown>;

  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "MemeLiveSyncError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface MemeLiveMetaEntry {
  dedupKey: string;
  platforms: MemePlatform[];
  heatScore: number;
  pinned: boolean;
  muted: boolean;
  firstSeenAt: string;
  lastSeenAt: string;
  sourceUrl?: string;
  summary?: string;
  isLiveSync: boolean;
  enrichedCard?: MemeEnrichedCard;
  lifecycle?: MemeLifecycle;
  era?: string;
  historyCategory?: MemeHistoryCategory;
  firstSeenDate?: string;
  lastSeenDate?: string;
}

interface MemeLiveSyncStateFile {
  version: 1;
  config: {
    enabled: boolean;
    syncIntervalMinutes: number;
    retentionDays: number;
    archivePoolLimit: number;
    lastSyncAt: string | null;
  };
  sources: MemeLiveSourceRecord[];
  memeMeta: Record<string, MemeLiveMetaEntry>;
  mutedDedupKeys: string[];
}

let syncInProgress = false;

function stateFilePath(): string {
  return path.join(path.dirname(getDbPath()), "memes-live-sync.json");
}

function defaultState(): MemeLiveSyncStateFile {
  return {
    version: 1,
    config: {
      enabled: false,
      syncIntervalMinutes: 60,
      retentionDays: 7,
      archivePoolLimit: DEFAULT_ARCHIVE_POOL_LIMIT,
      lastSyncAt: null,
    },
    sources: BUILTIN_MEME_SOURCES.map((s) => ({ ...s })),
    memeMeta: {},
    mutedDedupKeys: [],
  };
}

function readState(): MemeLiveSyncStateFile {
  const file = stateFilePath();
  if (!fs.existsSync(file)) return defaultState();
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<MemeLiveSyncStateFile>;
    const base = defaultState();
    const existingById = new Map((parsed.sources ?? []).map((s) => [s.id, s]));
    // 保证 5 个内置平台始终存在且保留用户已配置的 enabled / fallbackUrl / primaryUrl / lastSyncAt
    const mergedBuiltins = BUILTIN_MEME_SOURCES.map((builtin) => {
      const saved = existingById.get(builtin.id);
      return saved ? { ...builtin, ...saved, id: builtin.id, kind: "builtin" as const, platform: builtin.platform } : { ...builtin };
    });
    const customSources = (parsed.sources ?? []).filter(
      (s) => !BUILTIN_MEME_SOURCES.some((b) => b.id === s.id),
    );
    return {
      version: 1,
      config: {
        // 梗库已去热点化：实时抓取永久关闭，忽略历史状态文件里的 enabled=true（迁移态强制关闭）
        enabled: false,
        syncIntervalMinutes: clampInt(parsed.config?.syncIntervalMinutes ?? 60, 15, 1440),
        retentionDays: clampInt(parsed.config?.retentionDays ?? 7, 1, 90),
        archivePoolLimit: clampInt(parsed.config?.archivePoolLimit ?? DEFAULT_ARCHIVE_POOL_LIMIT, 100, 10000),
        lastSyncAt: typeof parsed.config?.lastSyncAt === "string" ? parsed.config.lastSyncAt : null,
      },
      sources: [...mergedBuiltins, ...customSources],
      memeMeta: parsed.memeMeta && typeof parsed.memeMeta === "object" ? parsed.memeMeta : {},
      mutedDedupKeys: Array.isArray(parsed.mutedDedupKeys)
        ? [...new Set(parsed.mutedDedupKeys.filter((k): k is string => typeof k === "string"))]
        : [],
    };
  } catch {
    return defaultState();
  }
}

function writeState(state: MemeLiveSyncStateFile): void {
  const file = stateFilePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, "utf8");
    fs.renameSync(tmp, file);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* ignore */
    }
    throw err;
  }
}

function clampInt(val: unknown, min: number, max: number): number {
  const n = typeof val === "number" ? Math.round(val) : Number.parseInt(String(val ?? ""), 10);
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, n));
}

function cookieSecretKey(sourceId: string): string {
  return `${COOKIE_SECRET_PREFIX}${sourceId}`;
}

function hasSourceCookie(sourceId: string): boolean {
  try {
    return Boolean(getProviderSecret(cookieSecretKey(sourceId)));
  } catch {
    return false;
  }
}

function readSourceCookie(sourceId: string): string | null {
  try {
    return getProviderSecret(cookieSecretKey(sourceId)) ?? null;
  } catch {
    return null;
  }
}

function toPublicSource(src: MemeLiveSourceRecord): MemeLiveSyncSourcePublic {
  return {
    id: src.id,
    name: src.name,
    platform: src.platform,
    kind: src.kind,
    enabled: src.enabled,
    primaryUrl: src.primaryUrl,
    fallbackUrl: src.fallbackUrl ?? null,
    historyArchiveUrl: src.historyArchiveUrl ?? null,
    hasCookie: hasSourceCookie(src.id),
    lastSyncAt: src.lastSyncAt ?? null,
    lastError: src.lastError ?? null,
  };
}

function toDateOnly(iso: string | undefined | null): string | undefined {
  if (!iso) return undefined;
  const m = String(iso).match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : undefined;
}

function deriveEra(iso: string | undefined | null): string {
  const d = toDateOnly(iso);
  return d ? d.slice(0, 7) : new Date().toISOString().slice(0, 7);
}

/**
 * 跨平台归一化去重指纹：
 * 去除首尾空白、#...# / 【...】 / [...] 外壳与标点并转小写，求 SHA-256。
 */
export function computeMemeDedupKey(rawTitle: string): string {
  const normalized = rawTitle
    .trim()
    .replace(/^[#【\[\(（「『《"'\s]+|[#】\]\)）」』》"'\s]+$/g, "")
    .replace(/[\s\p{P}\p{S}]+/gu, "")
    .toLowerCase();
  return createHash("sha256").update(normalized || rawTitle.trim().toLowerCase(), "utf8").digest("hex");
}

function cleanDisplayTitle(rawTitle: string): string {
  return rawTitle
    .trim()
    .replace(/^#([^#]+)#$/, "$1")
    .replace(/^【([^】]+)】$/, "$1")
    .trim()
    .slice(0, 120);
}

function platformLabel(platform: MemePlatform): string {
  switch (platform) {
    case "bilibili":
      return "B站";
    case "weibo":
      return "微博";
    case "zhihu":
      return "知乎";
    case "douyin":
      return "抖音";
    case "tieba":
      return "贴吧";
    default:
      return "订阅源";
  }
}

function formatSourceText(platforms: MemePlatform[]): string {
  const labels = platforms.map(platformLabel);
  return labels.length > 1 ? `多平台热榜(${labels.join("/")})` : `${labels[0] ?? "实时"}热榜`;
}

function computeNormalizedHeat(rawHeat: number, platformCount: number): number {
  const base = Math.max(10, Math.min(100, Math.round(Math.log10(Math.max(10, rawHeat)) * 16)));
  const resonanceBonus = Math.max(0, platformCount - 1) * 18;
  return Math.min(150, base + resonanceBonus);
}

/* ============================================================================
 * 源配置管理 API 服务层
 * ============================================================================ */

export function getMemeLiveSyncSummary(): MemeLiveSyncStatusSummary {
  const state = readState();
  return {
    liveSyncEnabled: state.config.enabled,
    syncIntervalMinutes: state.config.syncIntervalMinutes,
    retentionDays: state.config.retentionDays,
    archivePoolLimit: state.config.archivePoolLimit,
    lastSyncAt: state.config.lastSyncAt,
    sources: state.sources.map(toPublicSource),
  };
}

export async function addCustomMemeSource(input: {
  name: string;
  kind: "rss" | "custom_json";
  primaryUrl: string;
  fallbackUrl?: string | null;
  historyArchiveUrl?: string | null;
  enabled?: boolean;
}): Promise<MemeLiveSyncSourcePublic> {
  const name = String(input.name ?? "").trim().slice(0, 60);
  if (!name) throw new MemeLiveSyncError(400, "INVALID_SOURCE_NAME", "请填写订阅源名称");
  if (input.kind !== "rss" && input.kind !== "custom_json") {
    throw new MemeLiveSyncError(400, "INVALID_SOURCE_KIND", "自定义源仅支持 rss 或 custom_json");
  }
  await assertSafeFeedUrl(input.primaryUrl);
  if (input.fallbackUrl?.trim()) {
    await assertSafeFeedUrl(input.fallbackUrl.trim());
  }
  if (input.historyArchiveUrl?.trim()) {
    await assertSafeHistoryArchiveUrl(input.historyArchiveUrl.trim());
  }

  const state = readState();
  const created: MemeLiveSourceRecord = {
    id: uid("msrc"),
    name,
    platform: "custom",
    kind: input.kind,
    enabled: input.enabled !== false,
    primaryUrl: input.primaryUrl.trim(),
    fallbackUrl: input.fallbackUrl?.trim() || null,
    historyArchiveUrl: input.historyArchiveUrl?.trim() || null,
    lastSyncAt: null,
    lastError: null,
  };
  state.sources.push(created);
  writeState(state);
  return toPublicSource(created);
}

export async function patchMemeLiveSyncSources(input: {
  liveSyncEnabled?: boolean;
  syncIntervalMinutes?: number;
  retentionDays?: number;
  archivePoolLimit?: number;
  sourceId?: string;
  enabled?: boolean;
  name?: string;
  primaryUrl?: string;
  fallbackUrl?: string | null;
  historyArchiveUrl?: string | null;
  cookie?: string | null;
}): Promise<MemeLiveSyncStatusSummary> {
  const state = readState();

  if (typeof input.liveSyncEnabled === "boolean") {
    state.config.enabled = input.liveSyncEnabled;
  }
  if (input.syncIntervalMinutes !== undefined) {
    state.config.syncIntervalMinutes = clampInt(input.syncIntervalMinutes, 15, 1440);
  }
  if (input.retentionDays !== undefined) {
    state.config.retentionDays = clampInt(input.retentionDays, 1, 90);
  }
  if (input.archivePoolLimit !== undefined) {
    state.config.archivePoolLimit = clampInt(input.archivePoolLimit, 100, 10000);
  }

  if (input.sourceId) {
    const src = state.sources.find((s) => s.id === input.sourceId);
    if (!src) {
      throw new MemeLiveSyncError(404, "SOURCE_NOT_FOUND", `未找到热梗源 ${input.sourceId}`);
    }
    if (typeof input.enabled === "boolean") src.enabled = input.enabled;
    if (typeof input.name === "string" && input.name.trim()) src.name = input.name.trim().slice(0, 60);
    if (typeof input.primaryUrl === "string" && input.primaryUrl.trim()) {
      await assertSafeFeedUrl(input.primaryUrl.trim());
      src.primaryUrl = input.primaryUrl.trim();
      src.etag = null;
      src.lastModified = null;
    }
    if (input.fallbackUrl !== undefined) {
      const fb = typeof input.fallbackUrl === "string" ? input.fallbackUrl.trim() : "";
      if (fb) await assertSafeFeedUrl(fb);
      src.fallbackUrl = fb || null;
    }
    if (input.historyArchiveUrl !== undefined) {
      const ha = typeof input.historyArchiveUrl === "string" ? input.historyArchiveUrl.trim() : "";
      if (ha) await assertSafeHistoryArchiveUrl(ha);
      src.historyArchiveUrl = ha || null;
    }
    if (input.cookie !== undefined) {
      const cleanCookie = typeof input.cookie === "string" ? input.cookie.trim() : "";
      if (cleanCookie) {
        setProviderSecret(cookieSecretKey(src.id), cleanCookie);
      } else {
        deleteProviderSecret(cookieSecretKey(src.id));
      }
    }
  }

  writeState(state);
  return getMemeLiveSyncSummary();
}

export function deleteCustomMemeSource(sourceId: string): void {
  if (BUILTIN_MEME_SOURCES.some((b) => b.id === sourceId)) {
    throw new MemeLiveSyncError(400, "CANNOT_DELETE_BUILTIN_SOURCE", "内置五平台源仅可禁用，不可删除");
  }
  const state = readState();
  const next = state.sources.filter((s) => s.id !== sourceId);
  if (next.length === state.sources.length) {
    throw new MemeLiveSyncError(404, "SOURCE_NOT_FOUND", `未找到热梗源 ${sourceId}`);
  }
  state.sources = next;
  writeState(state);
  try {
    deleteProviderSecret(cookieSecretKey(sourceId));
  } catch {
    /* best effort */
  }
}

/* ============================================================================
 * 列表筛选合并 & 置顶/屏蔽标记
 * ============================================================================ */

export function attachLiveMetaToMemes(
  items: Meme[],
  filters?: {
    platform?: string;
    freshness?: string;
    pinnedOnly?: boolean;
    includeMuted?: boolean;
    tab?: "live" | "history" | "enabled" | "all";
    era?: string;
    historyCategory?: string;
    dateFrom?: string;
    dateTo?: string;
  },
): Meme[] {
  const state = readState();
  const nowMs = Date.now();
  const platformFilter = filters?.platform?.trim() || "all";
  const freshness = filters?.freshness?.trim() || "all";
  const pinnedOnly = filters?.pinnedOnly === true;
  const includeMuted = filters?.includeMuted === true;
  const tab = filters?.tab ?? "live";
  const eraFilter = filters?.era?.trim().toLowerCase() || "";
  const historyCatFilter = filters?.historyCategory?.trim().toLowerCase() || "";
  const dateFrom = filters?.dateFrom?.trim() || "";
  const dateTo = filters?.dateTo?.trim() || "";

  const enriched = items.map((meme): Meme => {
    const meta = state.memeMeta[meme.id];
    if (!meta) {
      const firstDate = toDateOnly(meme.createdAt);
      const lastDate = toDateOnly(meme.updatedAt || meme.createdAt);
      return {
        ...meme,
        platforms: [],
        pinned: false,
        muted: false,
        isLiveSync: false,
        lifecycle: "active",
        era: deriveEra(meme.createdAt),
        historyCategory: "manual",
        firstSeenDate: firstDate,
        lastSeenDate: lastDate,
      };
    }
    const lifecycle: MemeLifecycle = meta.lifecycle === "archived" ? "archived" : "active";
    const firstSeenDate = meta.firstSeenDate ?? toDateOnly(meta.firstSeenAt || meme.createdAt);
    const lastSeenDate = meta.lastSeenDate ?? toDateOnly(meta.lastSeenAt || meme.updatedAt || meme.createdAt);
    const historyCategory: MemeHistoryCategory =
      meta.historyCategory ?? (meta.isLiveSync ? "trending" : "manual");
    const era = meta.era ?? deriveEra(meta.firstSeenAt || meme.createdAt);
    return {
      ...meme,
      platforms: meta.platforms,
      dedupKey: meta.dedupKey,
      heatScore: meta.heatScore,
      pinned: meta.pinned,
      muted: meta.muted,
      firstSeenAt: meta.firstSeenAt,
      lastSeenAt: meta.lastSeenAt,
      sourceUrl: meta.sourceUrl,
      summary: meta.summary,
      isLiveSync: meta.isLiveSync,
      enrichedCard: meta.enrichedCard,
      lifecycle,
      era,
      historyCategory,
      firstSeenDate,
      lastSeenDate,
    };
  });

  return enriched
    .filter((meme) => {
      if (!includeMuted && meme.muted) return false;
      if (pinnedOnly && !meme.pinned) return false;

      if (tab === "live") {
        if (meme.lifecycle === "archived") return false;
      } else if (tab === "enabled") {
        if (meme.lifecycle === "archived" || !meme.enabled) return false;
      } else if (tab === "history") {
        const isHistorical =
          meme.lifecycle === "archived" ||
          meme.historyCategory === "historical_internet" ||
          meme.historyCategory === "historical_idiom";
        if (!isHistorical) return false;
      }

      if (eraFilter && eraFilter !== "all") {
        if ((meme.era ?? "").toLowerCase() !== eraFilter) return false;
      }

      if (historyCatFilter && historyCatFilter !== "all") {
        if ((meme.historyCategory ?? "").toLowerCase() !== historyCatFilter) return false;
      }

      if (dateFrom) {
        const refDate = meme.lastSeenDate ?? meme.firstSeenDate ?? "";
        if (!refDate || refDate < dateFrom) return false;
      }
      if (dateTo) {
        const refDate = meme.firstSeenDate ?? meme.lastSeenDate ?? "";
        if (!refDate || refDate > dateTo) return false;
      }

      if (platformFilter && platformFilter !== "all") {
        if (platformFilter === "manual") {
          if (meme.isLiveSync) return false;
        } else if (platformFilter === "multi") {
          if ((meme.platforms?.length ?? 0) < 2) return false;
        } else {
          if (!(meme.platforms ?? []).includes(platformFilter as MemePlatform)) return false;
        }
      }

      if (freshness === "24h" || freshness === "72h") {
        const refTs = Date.parse(meme.lastSeenAt ?? meme.updatedAt ?? meme.createdAt);
        const maxAgeMs = (freshness === "24h" ? 24 : 72) * 3_600_000;
        if (Number.isFinite(refTs) && nowMs - refTs > maxAgeMs) return false;
      }

      return true;
    })
    .sort((a, b) => {
      if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
      const heatDiff = (b.heatScore ?? 0) - (a.heatScore ?? 0);
      if (heatDiff !== 0) return heatDiff;
      return (b.lastSeenAt ?? b.updatedAt).localeCompare(a.lastSeenAt ?? a.updatedAt);
    });
}

export function setMemeLiveFlags(
  memeId: string,
  patch: { pinned?: boolean; muted?: boolean; lifecycle?: MemeLifecycle },
): Meme {
  const meme = getMeme(memeId);
  if (!meme) throw new MemeLiveSyncError(404, "MEME_NOT_FOUND", "热梗不存在");

  const state = readState();
  const dedupKey = state.memeMeta[memeId]?.dedupKey ?? computeMemeDedupKey(meme.phrase);
  const now = new Date().toISOString();
  const today = toDateOnly(now);
  const existing: MemeLiveMetaEntry = state.memeMeta[memeId] ?? {
    dedupKey,
    platforms: [],
    heatScore: 0,
    pinned: false,
    muted: false,
    firstSeenAt: meme.createdAt || now,
    lastSeenAt: meme.updatedAt || now,
    firstSeenDate: toDateOnly(meme.createdAt) ?? today,
    lastSeenDate: toDateOnly(meme.updatedAt) ?? today,
    isLiveSync: false,
    lifecycle: "active",
    era: deriveEra(meme.createdAt || now),
    historyCategory: "manual",
  };

  if (typeof patch.pinned === "boolean") existing.pinned = patch.pinned;
  if (typeof patch.muted === "boolean") {
    existing.muted = patch.muted;
    if (patch.muted) {
      if (!state.mutedDedupKeys.includes(existing.dedupKey)) {
        state.mutedDedupKeys.push(existing.dedupKey);
      }
    } else {
      state.mutedDedupKeys = state.mutedDedupKeys.filter((k) => k !== existing.dedupKey);
    }
  }
  if (patch.lifecycle === "active" || patch.lifecycle === "archived") {
    existing.lifecycle = patch.lifecycle;
    if (patch.lifecycle === "active") {
      existing.lastSeenAt = now;
      existing.lastSeenDate = today;
      updateMeme(memeId, { enabled: true });
    } else {
      updateMeme(memeId, { enabled: false });
    }
  }

  state.memeMeta[memeId] = existing;
  writeState(state);
  const refreshed = getMeme(memeId) ?? meme;
  return attachLiveMetaToMemes([refreshed], { includeMuted: true, tab: "all" })[0];
}

/* ============================================================================
 * 并发抓取、跨平台去重入库与过期归档
 * ============================================================================ */

export interface SyncMemesResult {
  status: "ok" | "partial" | "skipped_cooldown" | "skipped_disabled";
  inserted: number;
  updated: number;
  mergedCrossPlatform: number;
  archived: number;
  totalActive: number;
  sourceResults: MemeLiveSyncSourceResult[];
}

export async function syncLiveMemes(input: {
  mode: "manual" | "auto";
  sourceIds?: string[];
  force?: boolean;
}): Promise<SyncMemesResult> {
  const state = readState();

  if (input.mode === "auto") {
    const appMemesEnabled = getSettings().memes.enabled === true;
    if (!appMemesEnabled || !state.config.enabled) {
      return {
        status: "skipped_disabled",
        inserted: 0,
        updated: 0,
        mergedCrossPlatform: 0,
        archived: 0,
        totalActive: listMemes({ novelId: null }).length,
        sourceResults: [],
      };
    }
    if (!input.force && state.config.lastSyncAt) {
      const elapsedMs = Date.now() - Date.parse(state.config.lastSyncAt);
      const intervalMs = state.config.syncIntervalMinutes * 60_000;
      if (Number.isFinite(elapsedMs) && elapsedMs < intervalMs) {
        return {
          status: "skipped_cooldown",
          inserted: 0,
          updated: 0,
          mergedCrossPlatform: 0,
          archived: 0,
          totalActive: listMemes({ novelId: null }).length,
          sourceResults: [],
        };
      }
    }
  }

  if (syncInProgress) {
    throw new MemeLiveSyncError(409, "SYNC_IN_PROGRESS", "热梗同步正在进行中，请稍候");
  }

  syncInProgress = true;
  try {
    const targetSources = state.sources.filter((src) => {
      if (input.sourceIds?.length) return input.sourceIds.includes(src.id);
      return src.enabled;
    });

    const sourceResults: MemeLiveSyncSourceResult[] = [];
    const fetchedItems: NormalizedFeedItem[] = [];
    const now = new Date().toISOString();

    // 并发上限 5，单源 try/catch 彻底隔离
    for (let i = 0; i < targetSources.length; i += MAX_SYNC_CONCURRENCY) {
      const batch = targetSources.slice(i, i + MAX_SYNC_CONCURRENCY);
      const settled = await Promise.all(
        batch.map(async (src) => {
          try {
            const cookie = readSourceCookie(src.id);
            const res = await fetchSourceWithFallback(src, cookie);
            src.lastSyncAt = now;
            if (res.etag !== undefined) src.etag = res.etag;
            if (res.lastModified !== undefined) src.lastModified = res.lastModified;
            src.lastError = res.ok ? null : (res.error ?? "同步失败");
            return { src, res };
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            src.lastSyncAt = now;
            src.lastError = msg;
            return {
              src,
              res: {
                ok: false,
                usedFallback: false,
                cached304: false,
                statusCode: err instanceof FeedSecurityError ? err.status : undefined,
                items: [] as NormalizedFeedItem[],
                error: msg,
              },
            };
          }
        }),
      );

      for (const { src, res } of settled) {
        sourceResults.push({
          sourceId: src.id,
          platform: src.platform,
          ok: res.ok,
          usedFallback: res.usedFallback,
          cached304: res.cached304,
          statusCode: res.statusCode,
          itemCount: res.items.length,
          ...(res.error ? { error: res.error } : {}),
        });
        if (res.ok && res.items.length > 0) {
          fetchedItems.push(...res.items);
        }
      }
    }

    // 跨平台批次内先按 dedupKey 聚合
    const mutedSet = new Set(state.mutedDedupKeys);
    const aggregated = new Map<
      string,
      {
        title: string;
        summary: string;
        url: string;
        tags: Set<string>;
        platforms: Set<MemePlatform>;
        maxHeat: number;
      }
    >();

    for (const item of fetchedItems) {
      const displayTitle = cleanDisplayTitle(item.title);
      if (!displayTitle) continue;
      const dedupKey = computeMemeDedupKey(displayTitle);
      if (mutedSet.has(dedupKey)) continue;

      const cur = aggregated.get(dedupKey);
      if (cur) {
        cur.platforms.add(item.platform);
        for (const tag of item.tags) cur.tags.add(tag);
        if (item.heat > cur.maxHeat) cur.maxHeat = item.heat;
        if (!cur.summary && item.summary) cur.summary = item.summary;
        if (!cur.url && item.url) cur.url = item.url;
      } else {
        aggregated.set(dedupKey, {
          title: displayTitle,
          summary: item.summary,
          url: item.url,
          tags: new Set(item.tags),
          platforms: new Set([item.platform]),
          maxHeat: item.heat,
        });
      }
    }

    // 建立现有库索引（dedupKey -> memeId）
    const existingMemes = listMemes({ novelId: null });
    const existingById = new Map(existingMemes.map((m) => [m.id, m]));
    const memeIdByDedupKey = new Map<string, string>();
    for (const m of existingMemes) {
      const meta = state.memeMeta[m.id];
      const dk = meta?.dedupKey ?? computeMemeDedupKey(m.phrase);
      if (!memeIdByDedupKey.has(dk)) memeIdByDedupKey.set(dk, m.id);
    }

    let inserted = 0;
    let updated = 0;
    let mergedCrossPlatform = 0;

    for (const [dedupKey, entry] of aggregated.entries()) {
      const existingId = memeIdByDedupKey.get(dedupKey);
      if (existingId) {
        const existingMeme = existingById.get(existingId);
        const existingMeta = state.memeMeta[existingId];
        // 绝对保护：手工条目与已置顶条目永不被同步覆盖
        if (!existingMeta?.isLiveSync || existingMeta.pinned) {
          continue;
        }
        if (existingMeta.muted) {
          continue;
        }

        const prevPlatformCount = existingMeta.platforms.length;
        const mergedPlatforms = [...new Set([...existingMeta.platforms, ...entry.platforms])];
        const heatScore = computeNormalizedHeat(entry.maxHeat, mergedPlatforms.length);
        const today = toDateOnly(now);
        existingMeta.platforms = mergedPlatforms;
        existingMeta.heatScore = Math.max(existingMeta.heatScore, heatScore);
        existingMeta.lastSeenAt = now;
        existingMeta.lastSeenDate = today;
        if (!existingMeta.firstSeenDate) existingMeta.firstSeenDate = toDateOnly(existingMeta.firstSeenAt) ?? today;
        if (!existingMeta.era) existingMeta.era = deriveEra(existingMeta.firstSeenAt || now);
        if (!existingMeta.historyCategory) existingMeta.historyCategory = "trending";
        const wasArchived = existingMeta.lifecycle === "archived";
        existingMeta.lifecycle = "active";
        if (!existingMeta.summary && entry.summary) existingMeta.summary = entry.summary;
        if (!existingMeta.sourceUrl && entry.url) existingMeta.sourceUrl = entry.url;

        if (existingMeme) {
          const nextTags = [...new Set([...existingMeme.tags, ...entry.tags])].slice(0, 10);
          updateMeme(existingId, {
            tags: nextTags,
            source: formatSourceText(mergedPlatforms),
            ...(wasArchived ? { enabled: true } : {}),
          });
        }
        updated += 1;
        if (mergedPlatforms.length >= 2 && mergedPlatforms.length > prevPlatformCount) {
          mergedCrossPlatform += 1;
        }
      } else {
        const platforms = [...entry.platforms];
        const heatScore = computeNormalizedHeat(entry.maxHeat, platforms.length);
        const today = toDateOnly(now);
        const created = createMeme({
          novelId: null,
          phrase: entry.title,
          category: platforms.length > 1 ? "跨平台热梗" : `${platformLabel(platforms[0])}热梗`,
          tags: [...entry.tags].slice(0, 10),
          intensity: "medium",
          adaptation: "auto",
          cooldownDays: 7,
          source: formatSourceText(platforms),
          enabled: true,
        });
        state.memeMeta[created.id] = {
          dedupKey,
          platforms,
          heatScore,
          pinned: false,
          muted: false,
          firstSeenAt: now,
          lastSeenAt: now,
          firstSeenDate: today,
          lastSeenDate: today,
          era: deriveEra(now),
          historyCategory: "trending",
          lifecycle: "active",
          sourceUrl: entry.url || undefined,
          summary: entry.summary || undefined,
          isLiveSync: true,
        };
        memeIdByDedupKey.set(dedupKey, created.id);
        inserted += 1;
        if (platforms.length >= 2) mergedCrossPlatform += 1;
      }
    }

    // M-2 过期归档留存（替代物理删除）与 400 条活跃上限 + 历史池 LRU 上限裁剪（绝不触碰手工与已置顶条目）
    const retentionMs = state.config.retentionDays * 86_400_000;
    const nowMs = Date.now();
    const activeAfterUpsert = listMemes({ novelId: null });
    const syncedCandidates: Array<{ id: string; lastSeenMs: number }> = [];
    const archivedPool: Array<{ id: string; lastSeenMs: number }> = [];
    let archived = 0;

    for (const m of activeAfterUpsert) {
      const meta = state.memeMeta[m.id];
      if (!meta || !meta.isLiveSync || meta.pinned) continue;
      const lastSeenMs = Date.parse(meta.lastSeenAt || m.updatedAt || now);
      const safeTs = Number.isFinite(lastSeenMs) ? lastSeenMs : nowMs;
      if (meta.lifecycle === "archived") {
        archivedPool.push({ id: m.id, lastSeenMs: safeTs });
        continue;
      }
      if (nowMs - safeTs > retentionMs) {
        meta.lifecycle = "archived";
        updateMeme(m.id, { enabled: false });
        archivedPool.push({ id: m.id, lastSeenMs: safeTs });
        archived += 1;
      } else {
        syncedCandidates.push({ id: m.id, lastSeenMs: safeTs });
      }
    }

    if (syncedCandidates.length > MAX_SYNCED_ACTIVE_MEMES) {
      syncedCandidates.sort((a, b) => b.lastSeenMs - a.lastSeenMs);
      for (const overflow of syncedCandidates.slice(MAX_SYNCED_ACTIVE_MEMES)) {
        const meta = state.memeMeta[overflow.id];
        if (meta) meta.lifecycle = "archived";
        updateMeme(overflow.id, { enabled: false });
        archivedPool.push(overflow);
        archived += 1;
      }
    }

    const poolLimit = state.config.archivePoolLimit || DEFAULT_ARCHIVE_POOL_LIMIT;
    if (archivedPool.length > poolLimit) {
      archivedPool.sort((a, b) => b.lastSeenMs - a.lastSeenMs);
      for (const evicted of archivedPool.slice(poolLimit)) {
        softDeleteMeme(evicted.id);
        delete state.memeMeta[evicted.id];
      }
    }

    state.config.lastSyncAt = now;
    writeState(state);

    const anyOk = sourceResults.some((r) => r.ok);
    const anyFail = sourceResults.some((r) => !r.ok);
    const totalActive = attachLiveMetaToMemes(listMemes({ novelId: null })).length;

    return {
      status: anyFail && anyOk ? "partial" : "ok",
      inserted,
      updated,
      mergedCrossPlatform,
      archived,
      totalActive,
      sourceResults,
    };
  } finally {
    syncInProgress = false;
  }
}

/* ============================================================================
 * 按需 AI 提炼梗卡（默认 0 Token；仅用户显式触发 POST /api/memes/enrich）
 * ============================================================================ */

function deterministicEnrichCard(meme: Meme, summary?: string): MemeEnrichedCard {
  const ctx = summary ? `源于热点「${summary.slice(0, 60)}」` : `源于近期网络热议「${meme.phrase}」`;
  return {
    meaning: `「${meme.phrase}」：${ctx}，常用于快速点题、反讽或制造轻松共鸣。`,
    usageContext: "适合人物吐槽、群像互怼、弹幕式旁白或高反差日常场景，注意控制频率避免出戏。",
    sampleDialogue: `“别提了，这事儿现在简直就是‘${meme.phrase}’本尊。”`,
    genreTags: [...new Set([meme.category || "通用", "网感对话", "轻喜剧"])].slice(0, 5),
  };
}

export async function enrichMemesToCards(memeIds: string[]): Promise<Array<{ id: string; enrichedCard: MemeEnrichedCard }>> {
  const uniqueIds = [...new Set(memeIds.map((id) => id.trim()).filter(Boolean))];
  if (uniqueIds.length === 0 || uniqueIds.length > 10) {
    throw new MemeLiveSyncError(400, "INVALID_MEME_IDS", "每次提炼需选择 1–10 条热梗");
  }

  const state = readState();
  const results: Array<{ id: string; enrichedCard: MemeEnrichedCard }> = [];

  let target: ReturnType<typeof resolveTarget> | null = null;
  try {
    target = resolveTarget("chat");
  } catch {
    target = null;
  }

  for (const id of uniqueIds) {
    const meme = getMeme(id);
    if (!meme) continue;
    const meta = state.memeMeta[id];
    let card: MemeEnrichedCard | null = null;

    if (target && target.provider.kind !== "demo") {
      try {
        let raw = "";
        for await (const chunk of streamCompletion({
          provider: target.provider,
          model: target.model,
          thinkingLevel: "off",
          temperature: 0.2,
          maxTokens: 500,
          messages: [
            {
              role: "system",
              content:
                '你是网文热梗编辑。将给定热梗提炼为写作梗卡，只输出 JSON：{"meaning":"...","usageContext":"...","sampleDialogue":"...","genreTags":["..."]}。禁止 Markdown 包裹。',
            },
            {
              role: "user",
              content: `热梗：${meme.phrase}\n背景摘要：${meta?.summary ?? "无"}\n分类：${meme.category}`,
            },
          ],
        })) {
          if (chunk.type === "delta") raw += chunk.text;
        }
        const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
        const parsed = JSON.parse(cleaned) as Partial<MemeEnrichedCard>;
        if (parsed.meaning && parsed.usageContext && parsed.sampleDialogue) {
          card = {
            meaning: String(parsed.meaning).slice(0, 200),
            usageContext: String(parsed.usageContext).slice(0, 200),
            sampleDialogue: String(parsed.sampleDialogue).slice(0, 200),
            genreTags: Array.isArray(parsed.genreTags)
              ? parsed.genreTags.filter((t): t is string => typeof t === "string").slice(0, 6)
              : ["网感对话"],
          };
        }
      } catch {
        card = null;
      }
    }

    if (!card) {
      card = deterministicEnrichCard(meme, meta?.summary);
    }

    const now = new Date().toISOString();
    const existingMeta = state.memeMeta[id] ?? {
      dedupKey: computeMemeDedupKey(meme.phrase),
      platforms: [],
      heatScore: 0,
      pinned: false,
      muted: false,
      firstSeenAt: meme.createdAt || now,
      lastSeenAt: meme.updatedAt || now,
      isLiveSync: false,
    };
    existingMeta.enrichedCard = card;
    state.memeMeta[id] = existingMeta;

    const mergedTags = [...new Set([...meme.tags, ...card.genreTags])].slice(0, 10);
    updateMeme(id, { tags: mergedTags });
    results.push({ id, enrichedCard: card });
  }

  writeState(state);
  return results;
}

/** 仅供测试/后台工具调整本地 lastSeenAt 以验证过期归档 */
export function _setMemeLastSeenForTest(memeId: string, isoTimestamp: string): void {
  const state = readState();
  if (state.memeMeta[memeId]) {
    state.memeMeta[memeId].lastSeenAt = isoTimestamp;
    state.memeMeta[memeId].lastSeenDate = toDateOnly(isoTimestamp);
    writeState(state);
  }
}

/* ============================================================================
 * M-2 历史归档浏览、内置离线历史梗精选库与按日期拉取历史归档
 * ============================================================================ */

export interface BrowseMemeHistoryResult {
  archivedItems: Meme[];
  catalogItems: MemeHistoryCatalogItem[];
  archiveSources: MemeLiveSyncSourcePublic[];
  eras: string[];
}

export function browseMemeHistory(input: {
  novelId?: string | null;
  era?: string;
  category?: string;
  group?: string;
  genre?: string;
  q?: string;
  dateFrom?: string;
  dateTo?: string;
} = {}): BrowseMemeHistoryResult {
  const state = readState();
  const allDbMemes = listMemes({ novelId: input.novelId ?? null, query: input.q });
  const archivedItems = attachLiveMetaToMemes(allDbMemes, {
    tab: "history",
    era: input.era,
    historyCategory: input.category,
    dateFrom: input.dateFrom,
    dateTo: input.dateTo,
  });

  const importedKeys = new Set<string>();
  const allUnfiltered = listMemes({ novelId: input.novelId ?? null });
  for (const m of allUnfiltered) {
    const meta = state.memeMeta[m.id];
    if (meta?.lifecycle === "archived") continue;
    importedKeys.add(meta?.dedupKey ?? computeMemeDedupKey(m.phrase));
  }

  const catalogItems = listHistoryCatalog({
    era: input.era,
    category: input.category,
    group: input.group,
    genre: input.genre,
    q: input.q,
    importedKeys,
    dedupKeyFn: computeMemeDedupKey,
  });

  const archiveSources = state.sources
    .filter((s) => Boolean(s.historyArchiveUrl?.trim()))
    .map(toPublicSource);

  const eraSet = new Set<string>(["2010s", "2020s", "ming_qing", "classic"]);
  for (const m of archivedItems) {
    if (m.era) eraSet.add(m.era);
  }

  return {
    archivedItems,
    catalogItems,
    archiveSources,
    eras: [...eraSet].sort((a, b) => b.localeCompare(a)),
  };
}

export interface PullMemeHistoryResult {
  mode: "catalog" | "remote_archive";
  inserted: number;
  skipped: number;
  restored: number;
  items: Meme[];
  previewItems?: Array<{
    title: string;
    summary: string;
    tags: string[];
    era: string;
    targetDate: string;
    alreadyImported: boolean;
  }>;
  sourceId?: string;
  era?: string;
}

export async function pullMemeHistory(input: {
  mode: "catalog" | "remote_archive";
  novelId?: string | null;
  catalogIds?: string[];
  sourceId?: string;
  date?: string;
  yearMonth?: string;
  selectedTitles?: string[];
  previewOnly?: boolean;
  enableImported?: boolean;
}): Promise<PullMemeHistoryResult> {
  const novelId = input.novelId ?? null;
  const enableImported = input.enableImported !== false;
  const state = readState();
  const now = new Date().toISOString();
  const today = toDateOnly(now);

  const existingMemes = listMemes({ novelId });
  const memeByDedupKey = new Map<string, Meme>();
  for (const m of existingMemes) {
    const dk = state.memeMeta[m.id]?.dedupKey ?? computeMemeDedupKey(m.phrase);
    if (!memeByDedupKey.has(dk)) memeByDedupKey.set(dk, m);
  }

  if (input.mode === "catalog") {
    const ids = Array.isArray(input.catalogIds) ? input.catalogIds : [];
    const selected = getHistoryCatalogByIds(ids);
    if (selected.length === 0) {
      throw new MemeLiveSyncError(400, "EMPTY_CATALOG_SELECTION", "请至少选择一条历史梗或典故");
    }

    let inserted = 0;
    let skipped = 0;
    let restored = 0;
    const touchedIds: string[] = [];

    for (const item of selected) {
      const dk = computeMemeDedupKey(item.title);
      const existing = memeByDedupKey.get(dk);
      if (existing) {
        const meta = state.memeMeta[existing.id];
        if (meta?.lifecycle === "archived") {
          meta.lifecycle = "active";
          meta.lastSeenAt = now;
          meta.lastSeenDate = today;
          updateMeme(existing.id, { enabled: enableImported });
          restored += 1;
          touchedIds.push(existing.id);
        } else {
          skipped += 1;
          touchedIds.push(existing.id);
        }
        continue;
      }

      const created = createMeme({
        novelId,
        phrase: item.title,
        category: mapCatalogCategoryLabel(item.category),
        tags: item.genreTags.slice(0, 10),
        intensity: "medium",
        adaptation: "auto",
        cooldownDays: 14,
        source: "history_catalog",
        enabled: enableImported,
      });

      state.memeMeta[created.id] = {
        dedupKey: dk,
        platforms: [],
        heatScore: 60,
        pinned: false,
        muted: false,
        firstSeenAt: now,
        lastSeenAt: now,
        firstSeenDate: today,
        lastSeenDate: today,
        summary: item.summary,
        isLiveSync: false,
        lifecycle: "active",
        era: item.era,
        historyCategory: item.category,
        enrichedCard: {
          meaning: item.summary,
          usageContext: item.usageContext,
          sampleDialogue: item.sampleDialogue,
          genreTags: [...item.genreTags],
        },
      };
      memeByDedupKey.set(dk, created);
      inserted += 1;
      touchedIds.push(created.id);
    }

    writeState(state);
    const hydrated = attachLiveMetaToMemes(
      touchedIds.map((id) => getMeme(id)).filter((m): m is Meme => Boolean(m)),
      { tab: "all", includeMuted: true },
    );
    return { mode: "catalog", inserted, skipped, restored, items: hydrated };
  }

  if (input.mode === "remote_archive") {
    const sourceId = typeof input.sourceId === "string" ? input.sourceId.trim() : "";
    const src = sourceId
      ? state.sources.find((s) => s.id === sourceId)
      : state.sources.find((s) => Boolean(s.historyArchiveUrl?.trim()));
    if (!src) {
      throw new MemeLiveSyncError(404, "ARCHIVE_SOURCE_NOT_FOUND", "未找到已配置历史归档地址的热梗源");
    }

    const res = await fetchHistoryArchiveSource(src, {
      date: input.date,
      yearMonth: input.yearMonth,
    });
    if (!res.ok) {
      throw new MemeLiveSyncError(res.statusCode && res.statusCode >= 400 ? res.statusCode : 502, "ARCHIVE_FETCH_FAILED", res.error ?? "历史归档拉取失败");
    }

    const cleanedItems = res.items
      .map((item) => ({
        ...item,
        displayTitle: cleanDisplayTitle(item.title),
      }))
      .filter((item) => Boolean(item.displayTitle));

    if (input.previewOnly) {
      return {
        mode: "remote_archive",
        inserted: 0,
        skipped: 0,
        restored: 0,
        items: [],
        sourceId: src.id,
        era: res.era,
        previewItems: cleanedItems.map((item) => ({
          title: item.displayTitle,
          summary: item.summary,
          tags: item.tags,
          era: res.era,
          targetDate: res.targetDate,
          alreadyImported: memeByDedupKey.has(computeMemeDedupKey(item.displayTitle)),
        })),
      };
    }

    const selectedSet = Array.isArray(input.selectedTitles) && input.selectedTitles.length > 0
      ? new Set(input.selectedTitles.map((t) => computeMemeDedupKey(t)))
      : null;

    let inserted = 0;
    let skipped = 0;
    let restored = 0;
    const touchedIds: string[] = [];

    for (const item of cleanedItems) {
      const dk = computeMemeDedupKey(item.displayTitle);
      if (selectedSet && !selectedSet.has(dk)) continue;
      if (state.mutedDedupKeys.includes(dk)) {
        skipped += 1;
        continue;
      }

      const existing = memeByDedupKey.get(dk);
      if (existing) {
        const meta = state.memeMeta[existing.id];
        if (meta?.lifecycle === "archived") {
          meta.lifecycle = "active";
          meta.lastSeenAt = now;
          meta.lastSeenDate = res.targetDate;
          updateMeme(existing.id, { enabled: enableImported });
          restored += 1;
        } else {
          skipped += 1;
        }
        touchedIds.push(existing.id);
        continue;
      }

      const created = createMeme({
        novelId,
        phrase: item.displayTitle,
        category: `${platformLabel(src.platform)}历史归档`,
        tags: [...item.tags, res.era].slice(0, 10),
        intensity: "medium",
        adaptation: "auto",
        cooldownDays: 7,
        source: `${src.name}归档(${res.era})`,
        enabled: enableImported,
      });

      state.memeMeta[created.id] = {
        dedupKey: dk,
        platforms: [src.platform],
        heatScore: computeNormalizedHeat(item.heat, 1),
        pinned: false,
        muted: false,
        firstSeenAt: `${res.targetDate}T00:00:00.000Z`,
        lastSeenAt: now,
        firstSeenDate: res.targetDate,
        lastSeenDate: res.targetDate,
        sourceUrl: item.url || undefined,
        summary: item.summary || undefined,
        isLiveSync: false,
        lifecycle: "active",
        era: res.era,
        historyCategory: "historical_internet",
      };
      memeByDedupKey.set(dk, created);
      inserted += 1;
      touchedIds.push(created.id);
    }

    writeState(state);
    const hydrated = attachLiveMetaToMemes(
      touchedIds.map((id) => getMeme(id)).filter((m): m is Meme => Boolean(m)),
      { tab: "all", includeMuted: true },
    );
    return {
      mode: "remote_archive",
      inserted,
      skipped,
      restored,
      items: hydrated,
      sourceId: src.id,
      era: res.era,
    };
  }

  throw new MemeLiveSyncError(400, "INVALID_PULL_MODE", "mode 仅支持 catalog 或 remote_archive");
}
