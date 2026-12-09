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
import { getProviderSecret } from "@/lib/secrets/store";
import type {
  Meme,
  MemeEnrichedCard,
  MemeHistoryCategory,
  MemeLifecycle,
  MemeLiveSyncSourcePublic,
  MemeLiveSyncStatusSummary,
  MemePlatform,
} from "@/lib/types";
import {
  BUILTIN_MEME_SOURCES,
  type MemeLiveSourceRecord,
} from "./adapters";
import { getMeme, updateMeme } from "./repo";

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

/* ============================================================================
 * 源配置只读摘要 API 服务层（热搜抓取已永久下线）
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
