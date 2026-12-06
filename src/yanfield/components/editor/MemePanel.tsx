"use client";

import * as React from "react";
import {
  Download,
  EyeOff,
  Pencil,
  Pin,
  Plus,
  RefreshCw,
  Settings2,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
} from "lucide-react";
import { Badge, Button, Card, EmptyState, IconButton, Input, Switch, useToast } from "@/components/ui/kit";
import { apiDelete, apiGet, apiPatch, apiPost, apiPut } from "@/lib/client/api";
import { useEditorBridge } from "@/lib/editor/bridge";
import { handToAssistant } from "@/lib/editor/hand-off";
import { filterCoolingMemes, memeCooldownRemainingDays } from "@/lib/memes/cooldown";
import { useT } from "@/lib/i18n";
import type {
  AppSettings,
  Meme,
  MemeAdaptation,
  MemeIntensity,
  MemeLiveSyncSourceResult,
  MemeLiveSyncStatusSummary,
  MemePlatform,
  MemeSubscription,
} from "@/lib/types";
import { cn } from "@/lib/ui/cn";
import type { MemePack } from "@/lib/memes/pack";

interface MemeListResponse {
  items: Meme[];
  subscriptions: MemeSubscription[];
  categories: string[];
}

interface SyncResponse {
  status: string;
  inserted: number;
  updated: number;
  mergedCrossPlatform: number;
  archived: number;
  totalActive: number;
  sourceResults: MemeLiveSyncSourceResult[];
}

const PLATFORM_LABEL: Record<MemePlatform, string> = {
  bilibili: "B站",
  weibo: "微博",
  zhihu: "知乎",
  douyin: "抖音",
  tieba: "贴吧",
  custom: "自定义",
};

const PLATFORM_FILTERS: Array<{ id: string; label: string }> = [
  { id: "all", label: "全部" },
  { id: "multi", label: "多平台爆梗" },
  { id: "bilibili", label: "B站" },
  { id: "weibo", label: "微博" },
  { id: "zhihu", label: "知乎" },
  { id: "douyin", label: "抖音" },
  { id: "tieba", label: "贴吧" },
  { id: "pinned", label: "已置顶" },
  { id: "manual", label: "手工" },
];

function formatRelativeTime(iso: string | null | undefined, tr: ReturnType<typeof useT>): string {
  if (!iso) return tr("尚未更新");
  const diffMs = Date.now() - Date.parse(iso);
  if (!Number.isFinite(diffMs) || diffMs < 60_000) return tr("刚刚");
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 60) return tr("{count} 分钟前", { count: mins });
  const hours = Math.floor(mins / 60);
  if (hours < 24) return tr("{count} 小时前", { count: hours });
  return tr("{count} 天前", { count: Math.floor(hours / 24) });
}

const INTENSITY_LABEL: Record<MemeIntensity, string> = { light: "轻", medium: "中", heavy: "重" };
const ADAPTATION_LABEL: Record<MemeAdaptation, string> = { auto: "自动", direct: "原梗直用", adapted: "题材化用" };
const INTENSITY_ORDER = { light: 1, medium: 2, heavy: 3 } as const;

function categoryEnabled(category: string, subscriptions: MemeSubscription[]): boolean {
  if (!subscriptions.length) return true;
  return subscriptions.some((item) => item.category === category && item.enabled);
}

interface MemePanelProps {
  novelId: string;
  chapterId: string | null;
  config: AppSettings["memes"];
  onInserted?: () => void;
}

export function MemePanel({ novelId, chapterId, config, onInserted }: MemePanelProps) {
  const tr = useT();
  const { toast } = useToast();
  const bridge = useEditorBridge();
  const [data, setData] = React.useState<MemeListResponse>({ items: [], subscriptions: [], categories: [] });
  const [loading, setLoading] = React.useState(true);
  const [query, setQuery] = React.useState("");
  const [category, setCategory] = React.useState("");
  const [platformFilter, setPlatformFilter] = React.useState("all");
  const [freshness, setFreshness] = React.useState<"all" | "24h" | "72h">("all");
  const [syncSummary, setSyncSummary] = React.useState<MemeLiveSyncStatusSummary | null>(null);
  const [syncing, setSyncing] = React.useState(false);
  const [enrichingId, setEnrichingId] = React.useState<string | null>(null);
  const [sourcesOpen, setSourcesOpen] = React.useState(false);
  const [customName, setCustomName] = React.useState("");
  const [customKind, setCustomKind] = React.useState<"rss" | "custom_json">("rss");
  const [customUrl, setCustomUrl] = React.useState("");
  const [fallbackDrafts, setFallbackDrafts] = React.useState<Record<string, string>>({});
  const [cookieDrafts, setCookieDrafts] = React.useState<Record<string, string>>({});
  const [adding, setAdding] = React.useState(false);
  const [phrase, setPhrase] = React.useState("");
  const [draftCategory, setDraftCategory] = React.useState("");
  const [draftIntensity, setDraftIntensity] = React.useState<MemeIntensity>(config.defaultIntensity);
  const [draftAdaptation, setDraftAdaptation] = React.useState<MemeAdaptation>(config.defaultAdaptation);
  const [draftCooldown, setDraftCooldown] = React.useState(String(config.cooldownDays));
  const [draftSource, setDraftSource] = React.useState("");
  const [selected, setSelected] = React.useState<Set<string>>(() => new Set());
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [editPhrase, setEditPhrase] = React.useState("");
  const [editCategory, setEditCategory] = React.useState("");
  const [importStrategy, setImportStrategy] = React.useState<"skip" | "update" | "replace">("skip");
  const fileRef = React.useRef<HTMLInputElement | null>(null);

  const load = React.useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ novelId });
      if (query.trim()) params.set("q", query.trim());
      if (category) params.set("category", category);
      if (platformFilter === "pinned") {
        params.set("pinnedOnly", "1");
      } else if (platformFilter !== "all") {
        params.set("platform", platformFilter);
      }
      if (freshness !== "all") params.set("freshness", freshness);
      setData(await apiGet<MemeListResponse>(`/api/memes?${params.toString()}`));
    } catch (cause) {
      toast({ title: tr("热梗库加载失败"), description: cause instanceof Error ? cause.message : undefined, tone: "error" });
    } finally {
      setLoading(false);
    }
  }, [category, freshness, novelId, platformFilter, query, toast, tr]);

  const loadSources = React.useCallback(async () => {
    try {
      const summary = await apiGet<MemeLiveSyncStatusSummary>("/api/memes/sources");
      setSyncSummary(summary);
      setFallbackDrafts((prev) => {
        const next = { ...prev };
        for (const s of summary.sources) {
          if (next[s.id] === undefined) next[s.id] = s.fallbackUrl ?? "";
        }
        return next;
      });
    } catch {
      /* 本地源信息读取失败不阻塞热梗列表 */
    }
  }, []);

  React.useEffect(() => { void load() }, [load]);
  React.useEffect(() => { void loadSources() }, [loadSources]);

  // 仅当 memes.enabled && liveSync.enabled 同时开启时启用定时自动同步心跳，关闭或卸载时严格清理定时器
  React.useEffect(() => {
    if (!config.enabled || !syncSummary?.liveSyncEnabled) return;
    const intervalMs = Math.max(15, syncSummary.syncIntervalMinutes || 60) * 60_000;
    const timer = window.setInterval(() => {
      void apiPost<SyncResponse>("/api/memes/sync", { mode: "auto" })
        .then((res) => {
          if (res.status === "ok" || res.status === "partial") {
            void Promise.all([load(), loadSources()]);
          }
        })
        .catch(() => {
          /* 后台心跳失败静默忽略，状态体现在源健康胶囊中 */
        });
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [config.enabled, load, loadSources, syncSummary?.liveSyncEnabled, syncSummary?.syncIntervalMinutes]);

  const handleSyncNow = async () => {
    if (syncing) return;
    setSyncing(true);
    try {
      const res = await apiPost<SyncResponse>("/api/memes/sync", { mode: "manual" });
      toast({
        title: tr("热梗同步完成"),
        description: tr("新增 {inserted} · 更新 {updated} · 跨平台合并 {merged}", {
          inserted: res.inserted,
          updated: res.updated,
          merged: res.mergedCrossPlatform,
        }),
        tone: "success",
      });
      await Promise.all([load(), loadSources()]);
    } catch (cause) {
      toast({
        title: tr("热梗同步失败"),
        description: cause instanceof Error ? cause.message : undefined,
        tone: "error",
      });
    } finally {
      setSyncing(false);
    }
  };

  const handleTogglePin = async (meme: Meme) => {
    try {
      await apiPatch(`/api/memes/${encodeURIComponent(meme.id)}`, { pinned: !meme.pinned });
      await load();
    } catch (cause) {
      toast({ title: tr("保存失败"), description: cause instanceof Error ? cause.message : undefined, tone: "error" });
    }
  };

  const handleMute = async (meme: Meme) => {
    try {
      await apiPatch(`/api/memes/${encodeURIComponent(meme.id)}`, { muted: true });
      toast({ title: tr("已屏蔽该热梗"), description: meme.phrase, tone: "success" });
      await load();
    } catch (cause) {
      toast({ title: tr("保存失败"), description: cause instanceof Error ? cause.message : undefined, tone: "error" });
    }
  };

  const handleEnrich = async (meme: Meme) => {
    if (enrichingId) return;
    setEnrichingId(meme.id);
    try {
      await apiPost("/api/memes/enrich", { memeIds: [meme.id] });
      toast({ title: tr("已提炼写作梗卡"), description: meme.phrase, tone: "success" });
      await load();
    } catch (cause) {
      toast({ title: tr("梗卡提炼失败"), description: cause instanceof Error ? cause.message : undefined, tone: "error" });
    } finally {
      setEnrichingId(null);
    }
  };

  const handleAddCustomSource = async () => {
    if (!customName.trim() || !customUrl.trim()) return;
    try {
      await apiPost("/api/memes/sources", {
        name: customName.trim(),
        kind: customKind,
        primaryUrl: customUrl.trim(),
      });
      setCustomName("");
      setCustomUrl("");
      toast({ title: tr("已添加自定义热梗源"), tone: "success" });
      await loadSources();
    } catch (cause) {
      toast({ title: tr("添加热梗源失败"), description: cause instanceof Error ? cause.message : undefined, tone: "error" });
    }
  };

  const resetDraft = () => {
    setPhrase("");
    setDraftCategory("");
    setDraftIntensity(config.defaultIntensity);
    setDraftAdaptation(config.defaultAdaptation);
    setDraftCooldown(String(config.cooldownDays));
    setDraftSource("");
  };

  const create = async () => {
    if (!phrase.trim()) return;
    try {
      const meme = await apiPost<Meme>("/api/memes", {
        novelId,
        phrase,
        category: draftCategory,
        intensity: draftIntensity,
        adaptation: draftAdaptation,
        cooldownDays: Number(draftCooldown) || 0,
        source: draftSource,
      });
      setAdding(false);
      resetDraft();
      toast({ title: tr("热梗已保存"), description: meme.phrase, tone: "success" });
      await load();
    } catch (cause) {
      toast({ title: tr("热梗保存失败"), description: cause instanceof Error ? cause.message : undefined, tone: "error" });
    }
  };

  const insert = async (meme: Meme) => {
    if (!bridge) return;
    bridge.insertText(meme.phrase);
    bridge.focus();
    if (chapterId) {
      try {
        await apiPost(`/api/memes/${encodeURIComponent(meme.id)}/use`, { novelId, chapterId });
      } catch {
        // 文本已经写入；计次失败不阻塞写作，刷新后会显示旧统计。
      }
    }
    onInserted?.();
    toast({ title: tr("已插入光标处"), description: meme.phrase, tone: "success" });
    await load();
  };

  const remove = async (meme: Meme) => {
    try {
      await apiDelete(`/api/memes/${encodeURIComponent(meme.id)}`);
      setSelected((current) => { const next = new Set(current); next.delete(meme.id); return next; });
      await load();
    } catch (cause) {
      toast({ title: tr("删除失败"), description: cause instanceof Error ? cause.message : undefined, tone: "error" });
    }
  };

  const saveEdit = async () => {
    if (!editingId) return;
    try {
      await apiPatch(`/api/memes/${encodeURIComponent(editingId)}`, { phrase: editPhrase, category: editCategory });
      setEditingId(null);
      await load();
    } catch (cause) {
      toast({ title: tr("保存失败"), description: cause instanceof Error ? cause.message : undefined, tone: "error" });
    }
  };

  const toggleSubscription = async (value: string, enabled: boolean) => {
    try {
      await apiPut("/api/memes/subscriptions", { novelId, category: value, enabled });
      await load();
    } catch (cause) {
      toast({ title: tr("订阅更新失败"), description: cause instanceof Error ? cause.message : undefined, tone: "error" });
    }
  };

  const exportPack = async () => {
    try {
      const pack = await apiGet<MemePack>(`/api/memes/pack?scope=book&novelId=${encodeURIComponent(novelId)}`);
      const blob = new Blob([JSON.stringify(pack, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "yanfield-memes.json";
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (cause) {
      toast({ title: tr("导出梗包失败"), description: cause instanceof Error ? cause.message : undefined, tone: "error" });
    }
  };

  const importPack = async (file: File) => {
    try {
      const pack = JSON.parse(await file.text());
      const result = await apiPost<{ created: number; updated: number; deleted: number }>("/api/memes/pack", { novelId, pack, strategy: importStrategy });
      toast({ title: tr("梗包已导入"), description: tr("新增 {created} · 更新 {updated} · 删除 {deleted}", result), tone: "success" });
      await load();
    } catch (cause) {
      toast({ title: tr("导入梗包失败"), description: cause instanceof Error ? cause.message : undefined, tone: "error" });
    }
  };

  const handoff = async () => {
    const chosen = data.items.filter((meme) => selected.has(meme.id));
    const auto = chosen.length ? [] : filterCoolingMemes(data.items.filter((meme) => meme.enabled), Date.now())
      .filter((meme) => categoryEnabled(meme.category, data.subscriptions))
      .slice(0, INTENSITY_ORDER[config.defaultIntensity]);
    const ids = [...chosen, ...auto].map((meme) => meme.id);
    if (!ids.length) {
      toast({ title: tr("没有可用的热梗"), description: tr("先收集热梗，或等待冷却结束。"), tone: "error" });
      return;
    }
    handToAssistant({
      reference: chapterId ? { type: "chapter", id: chapterId, label: "当前章节" } : null,
      taskId: "meme-inject",
      taskLabel: "热梗自然化用",
      prompt: tr("把选中的热梗自然融入当前章节；保持人物口吻与叙事节奏，不要解释梗，不要硬塞。"),
      selection: bridge?.getSelectionText().trim() || undefined,
      memes: { ids, intensity: config.defaultIntensity, adaptation: config.defaultAdaptation },
    });
    toast({ title: tr("已交给 AI"), description: tr("审阅确认落盘后才会计入使用。"), tone: "success" });
  };

  const categories = [...new Set([...data.categories, ...data.items.map((meme) => meme.category)])];
  const subscriptionMap = new Map(data.subscriptions.map((item) => [item.category, item.enabled]));

  return (
    <div data-yf-layout="memes" className="@container/memes flex h-full min-h-0 flex-col">
      <div className="shrink-0 space-y-2 border-b border-line px-3 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 className="flex items-center gap-1.5 text-[12.5px] font-medium text-ink"><Sparkles className="size-3.5 text-ink-3" aria-hidden />{tr("热梗库")}</h2>
            <p className="mt-0.5 truncate text-[10.5px] text-ink-3">
              {syncSummary?.lastSyncAt
                ? tr("上次更新：{time}", { time: formatRelativeTime(syncSummary.lastSyncAt, tr) })
                : tr("本地收集与按需五平台热梗同步")}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <IconButton label={tr("热梗源配置")} size="sm" onClick={() => setSourcesOpen((v) => !v)}><Settings2 className="size-3.5" /></IconButton>
            <IconButton label={tr("导入梗包")} size="sm" onClick={() => fileRef.current?.click()}><Upload className="size-3.5" /></IconButton>
            <IconButton label={tr("导出本书梗包")} size="sm" onClick={() => void exportPack()}><Download className="size-3.5" /></IconButton>
            <IconButton label={tr("新建热梗")} size="sm" onClick={() => setAdding((value) => !value)}><Plus className="size-3.5" /></IconButton>
          </div>
        </div>

        {/* 顶部实时更新条 + 5 平台健康胶囊 */}
        <div className="flex flex-wrap items-center justify-between gap-1.5 rounded-md border border-line bg-surface-2/60 px-2 py-1.5">
          <Button
            size="sm"
            variant="secondary"
            disabled={syncing}
            onClick={() => void handleSyncNow()}
            icon={<RefreshCw className={cn("size-3", syncing && "animate-spin")} />}
          >
            {syncing ? tr("更新中…") : tr("立即更新热梗")}
          </Button>
          {syncSummary ? (() => {
            const builtins = syncSummary.sources.filter((s) => s.kind === "builtin" && s.enabled);
            const failed = builtins.filter((s) => Boolean(s.lastError));
            const okCount = builtins.length - failed.length;
            return (
              <button
                type="button"
                onClick={() => setSourcesOpen((v) => !v)}
                className={cn(
                  "inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] transition-colors",
                  failed.length > 0
                    ? "border-gold/35 bg-gold/15 text-gold"
                    : "border-line bg-surface text-ink-2 hover:text-ink",
                )}
              >
                <span className="truncate">
                  {failed.length > 0
                    ? tr("{ok}/{total} 平台正常（{failed} 异常）", {
                        ok: okCount,
                        total: builtins.length,
                        failed: failed.map((s) => tr(PLATFORM_LABEL[s.platform])).join("、"),
                      })
                    : tr("{ok}/{total} 平台正常", { ok: okCount, total: builtins.length })}
                </span>
              </button>
            );
          })() : null}
        </div>

        {/* 源配置折叠区 */}
        {sourcesOpen && syncSummary ? (
          <div className="space-y-2 rounded-md border border-line bg-surface-2/40 p-2 text-[11px]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Switch
                checked={syncSummary.liveSyncEnabled}
                label={tr("开启定时自动刷新")}
                onChange={async (liveSyncEnabled) => {
                  try {
                    setSyncSummary(await apiPatch<MemeLiveSyncStatusSummary>("/api/memes/sources", { liveSyncEnabled }));
                  } catch (cause) {
                    toast({ title: tr("保存失败"), description: cause instanceof Error ? cause.message : undefined, tone: "error" });
                  }
                }}
              />
              <label className="flex items-center gap-1 text-[10.5px] text-ink-3">
                {tr("间隔(分)")}
                <input
                  type="number"
                  min={15}
                  max={1440}
                  defaultValue={syncSummary.syncIntervalMinutes}
                  onBlur={async (e) => {
                    const mins = Number.parseInt(e.target.value, 10);
                    if (Number.isFinite(mins) && mins >= 15) {
                      try {
                        setSyncSummary(await apiPatch<MemeLiveSyncStatusSummary>("/api/memes/sources", { syncIntervalMinutes: mins }));
                      } catch {
                        /* ignore */
                      }
                    }
                  }}
                  className="w-16 rounded border border-line bg-surface px-1.5 py-0.5 text-[10.5px] text-ink"
                />
              </label>
            </div>

            <div className="space-y-1.5">
              {syncSummary.sources.map((src) => (
                <div key={src.id} className="space-y-1 rounded border border-line/80 bg-surface p-1.5">
                  <div className="flex items-center justify-between gap-1">
                    <Switch
                      checked={src.enabled}
                      label={src.name}
                      onChange={async (enabled) => {
                        try {
                          setSyncSummary(await apiPatch<MemeLiveSyncStatusSummary>("/api/memes/sources", { sourceId: src.id, enabled }));
                        } catch (cause) {
                          toast({ title: tr("保存失败"), description: cause instanceof Error ? cause.message : undefined, tone: "error" });
                        }
                      }}
                    />
                    <div className="flex items-center gap-1">
                      {src.hasCookie ? <Badge tone="accent">{tr("已配Cookie")}</Badge> : null}
                      {src.kind !== "builtin" ? (
                        <IconButton
                          label={tr("删除自定义源")}
                          size="sm"
                          onClick={async () => {
                            try {
                              await apiDelete(`/api/memes/sources?sourceId=${encodeURIComponent(src.id)}`);
                              await loadSources();
                            } catch (cause) {
                              toast({ title: tr("删除失败"), description: cause instanceof Error ? cause.message : undefined, tone: "error" });
                            }
                          }}
                        >
                          <Trash2 className="size-3" />
                        </IconButton>
                      ) : null}
                    </div>
                  </div>
                  {src.lastError ? <p className="break-words text-[10px] text-danger">{src.lastError}</p> : null}
                  <div className="flex flex-wrap items-center gap-1">
                    <input
                      type="url"
                      value={fallbackDrafts[src.id] ?? ""}
                      onChange={(e) => setFallbackDrafts((p) => ({ ...p, [src.id]: e.target.value }))}
                      placeholder={tr("备用镜像 / RSSHub 地址（可选）")}
                      className="min-w-0 flex-1 rounded border border-line bg-surface px-1.5 py-0.5 text-[10px] text-ink"
                    />
                    <input
                      type="password"
                      value={cookieDrafts[src.id] ?? ""}
                      onChange={(e) => setCookieDrafts((p) => ({ ...p, [src.id]: e.target.value }))}
                      placeholder={src.hasCookie ? tr("留空保持原Cookie") : tr("本地Cookie（可选）")}
                      className="w-28 rounded border border-line bg-surface px-1.5 py-0.5 text-[10px] text-ink"
                    />
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={async () => {
                        try {
                          const payload: Record<string, unknown> = {
                            sourceId: src.id,
                            fallbackUrl: (fallbackDrafts[src.id] ?? "").trim(),
                          };
                          if (cookieDrafts[src.id] !== undefined && cookieDrafts[src.id] !== "") {
                            payload.cookie = cookieDrafts[src.id];
                          }
                          setSyncSummary(await apiPatch<MemeLiveSyncStatusSummary>("/api/memes/sources", payload));
                          setCookieDrafts((p) => ({ ...p, [src.id]: "" }));
                          toast({ title: tr("热梗源已更新"), tone: "success" });
                        } catch (cause) {
                          toast({ title: tr("保存失败"), description: cause instanceof Error ? cause.message : undefined, tone: "error" });
                        }
                      }}
                    >
                      {tr("保存")}
                    </Button>
                  </div>
                </div>
              ))}
            </div>

            {/* 添加自定义 RSS / JSON 源 */}
            <div className="space-y-1 border-t border-line/60 pt-1.5">
              <div className="text-[10.5px] font-medium text-ink-2">{tr("添加自定义 RSS / JSON 源")}</div>
              <div className="flex flex-wrap gap-1">
                <input
                  type="text"
                  value={customName}
                  onChange={(e) => setCustomName(e.target.value)}
                  placeholder={tr("源名称")}
                  className="w-24 rounded border border-line bg-surface px-1.5 py-0.5 text-[10.5px] text-ink"
                />
                <select
                  value={customKind}
                  onChange={(e) => setCustomKind(e.target.value as "rss" | "custom_json")}
                  className="rounded border border-line bg-surface px-1.5 py-0.5 text-[10.5px] text-ink"
                >
                  <option value="rss">RSS / Atom</option>
                  <option value="custom_json">JSON</option>
                </select>
                <input
                  type="url"
                  value={customUrl}
                  onChange={(e) => setCustomUrl(e.target.value)}
                  placeholder="https://..."
                  className="min-w-0 flex-1 rounded border border-line bg-surface px-1.5 py-0.5 text-[10.5px] text-ink"
                />
                <Button size="sm" variant="secondary" disabled={!customName.trim() || !customUrl.trim()} onClick={() => void handleAddCustomSource()}>
                  {tr("添加")}
                </Button>
              </div>
            </div>
          </div>
        ) : null}

        {/* 平台与新鲜度筛选栏 */}
        <div className="flex flex-wrap items-center gap-1">
          {PLATFORM_FILTERS.map((pf) => (
            <button
              key={pf.id}
              type="button"
              onClick={() => setPlatformFilter(pf.id)}
              className={cn(
                "rounded-full border px-2 py-0.5 text-[10px] transition-colors",
                platformFilter === pf.id
                  ? "border-accent/40 bg-accent-soft text-accent"
                  : "border-line bg-surface text-ink-3 hover:text-ink",
              )}
            >
              {tr(pf.label)}
            </button>
          ))}
          <select
            aria-label={tr("按新鲜度筛选")}
            value={freshness}
            onChange={(e) => setFreshness(e.target.value as "all" | "24h" | "72h")}
            className="ml-auto rounded border border-line bg-surface px-1.5 py-0.5 text-[10px] text-ink-2"
          >
            <option value="all">{tr("全部时间")}</option>
            <option value="24h">{tr("24小时内")}</option>
            <option value="72h">{tr("72小时内")}</option>
          </select>
        </div>
        <div className="flex gap-2">
          <Input aria-label={tr("搜索热梗")} value={query} onChange={(event) => setQuery(event.target.value)} placeholder={tr("搜索短语或标签")} className="min-w-0" />
          <select
            aria-label={tr("按分类筛选")}
            value={category}
            onChange={(event) => setCategory(event.target.value)}
            className="w-28 shrink-0 rounded-md border border-line bg-surface px-2 text-[11.5px] text-ink focus-visible:outline-accent"
          >
            <option value="">{tr("全部分类")}</option>
            {categories.map((item) => <option key={item} value={item}>{item}</option>)}
          </select>
        </div>
        <div className="flex items-center justify-between gap-2 text-[10.5px] text-ink-3">
          <label className="flex items-center gap-1.5">
            {tr("导入策略")}
            <select value={importStrategy} onChange={(event) => setImportStrategy(event.target.value as typeof importStrategy)} className="rounded border border-line bg-surface px-1 py-0.5">
              <option value="skip">{tr("跳过重复")}</option>
              <option value="update">{tr("更新重复")}</option>
              <option value="replace">{tr("替换本书")}</option>
            </select>
          </label>
          <span>{tr("已选 {count} 条", { count: selected.size })}</span>
        </div>
        <input
          ref={fileRef}
          type="file"
          accept=".json,application/json"
          className="hidden"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void importPack(file);
          }}
        />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto scroll-thin">
        {adding ? (
          <Card className="m-3 space-y-2 p-3">
            <Input label={tr("热梗短语")} value={phrase} onChange={(event) => setPhrase(event.target.value)} placeholder={tr("例如：这波不亏")} autoFocus />
            <Input label={tr("分类")} value={draftCategory} onChange={(event) => setDraftCategory(event.target.value)} placeholder={tr("例如：反讽 / 网络 / 方言")} />
            <div className="grid grid-cols-2 gap-2">
              <label className="text-[11px] text-ink-3">
                {tr("浓度")}
                <select value={draftIntensity} onChange={(event) => setDraftIntensity(event.target.value as MemeIntensity)} className="mt-1 w-full rounded-md border border-line bg-surface px-2 py-1.5 text-[11.5px]">
                  {(Object.keys(INTENSITY_LABEL) as MemeIntensity[]).map((value) => <option key={value} value={value}>{tr(INTENSITY_LABEL[value])}</option>)}
                </select>
              </label>
              <label className="text-[11px] text-ink-3">
                {tr("用法")}
                <select value={draftAdaptation} onChange={(event) => setDraftAdaptation(event.target.value as MemeAdaptation)} className="mt-1 w-full rounded-md border border-line bg-surface px-2 py-1.5 text-[11.5px]">
                  {(Object.keys(ADAPTATION_LABEL) as MemeAdaptation[]).map((value) => <option key={value} value={value}>{tr(ADAPTATION_LABEL[value])}</option>)}
                </select>
              </label>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <Input label={tr("冷却天数")} type="number" min={0} max={365} value={draftCooldown} onChange={(event) => setDraftCooldown(event.target.value)} />
              <Input label={tr("来源（纯文本）")} value={draftSource} onChange={(event) => setDraftSource(event.target.value)} placeholder={tr("读稿 / 聊天 / 自拟")} />
            </div>
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => { setAdding(false); resetDraft() }}>{tr("取消")}</Button>
              <Button size="sm" variant="primary" disabled={!phrase.trim()} onClick={() => void create()}>{tr("保存热梗")}</Button>
            </div>
          </Card>
        ) : null}

        {loading ? <p className="px-3 py-4 text-[11px] text-ink-3">{tr("加载中…")}</p> : data.items.length ? (
          <ul className="space-y-1.5 p-2">
            {data.items.map((meme) => {
              const cooling = memeCooldownRemainingDays(meme, Date.now());
              const active = selected.has(meme.id);
              const editing = editingId === meme.id;
              return (
                <li key={meme.id} className={cn("rounded-md border p-2", active ? "border-accent/40 bg-accent-soft/30" : "border-line bg-surface")}>
                  {editing ? (
                    <div className="space-y-2">
                      <Input aria-label={tr("热梗短语")} value={editPhrase} onChange={(event) => setEditPhrase(event.target.value)} />
                      <Input aria-label={tr("分类")} value={editCategory} onChange={(event) => setEditCategory(event.target.value)} />
                      <div className="flex justify-end gap-1">
                        <Button size="sm" variant="ghost" onClick={() => setEditingId(null)}>{tr("取消")}</Button>
                        <Button size="sm" variant="primary" onClick={() => void saveEdit()}>{tr("保存")}</Button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="flex items-start gap-2">
                        <input
                          type="checkbox"
                          aria-label={tr("选择热梗")}
                          checked={active}
                          onChange={(event) => setSelected((current) => {
                            const next = new Set(current);
                            if (event.target.checked) next.add(meme.id); else next.delete(meme.id);
                            return next;
                          })}
                          className="mt-0.5 size-4 shrink-0 accent-accent"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1">
                            {meme.pinned ? <Pin className="size-3 shrink-0 text-gold" aria-label={tr("已置顶")} /> : null}
                            <p className="break-words text-[12px] font-medium text-ink">{meme.phrase}</p>
                          </div>
                          <p className="mt-0.5 flex flex-wrap items-center gap-1 text-[10px] text-ink-3">
                            {(meme.platforms ?? []).map((p) => (
                              <Badge key={p} tone={(meme.platforms?.length ?? 0) >= 2 ? "accent" : "default"}>
                                {tr(PLATFORM_LABEL[p])}
                              </Badge>
                            ))}
                            <Badge tone="default">{meme.category}</Badge>
                            <span>{tr(INTENSITY_LABEL[meme.intensity])} · {tr(ADAPTATION_LABEL[meme.adaptation])}</span>
                            {meme.lastSeenAt ? <span>· {formatRelativeTime(meme.lastSeenAt, tr)}</span> : null}
                            {meme.usageCount ? <span>· {tr("用过 {count} 次", { count: meme.usageCount })}</span> : null}
                            {cooling > 0 ? <span className="text-gold">· {tr("冷却 {count} 天", { count: cooling })}</span> : null}
                            {!meme.enabled ? <span className="text-ink-4">· {tr("已停用")}</span> : null}
                          </p>
                          {meme.enrichedCard ? (
                            <div className="mt-1 space-y-0.5 rounded bg-surface-2/70 px-1.5 py-1 text-[10px] text-ink-2">
                              <p className="break-words">{meme.enrichedCard.meaning}</p>
                              <p className="break-words text-ink-3">{meme.enrichedCard.sampleDialogue}</p>
                            </div>
                          ) : meme.source ? (
                            <p className="mt-0.5 truncate text-[10px] text-ink-4">{meme.source}</p>
                          ) : null}
                        </div>
                        <div className="flex shrink-0 flex-wrap items-center gap-0.5">
                          <IconButton label={tr("插入光标处")} size="sm" onClick={() => void insert(meme)}><Wand2 className="size-3.5" /></IconButton>
                          <IconButton
                            label={tr("AI 提炼梗卡")}
                            size="sm"
                            disabled={enrichingId === meme.id}
                            onClick={() => void handleEnrich(meme)}
                          >
                            <Sparkles className={cn("size-3.5", enrichingId === meme.id && "animate-pulse text-accent")} />
                          </IconButton>
                          <IconButton
                            label={meme.pinned ? tr("取消置顶") : tr("置顶")}
                            size="sm"
                            onClick={() => void handleTogglePin(meme)}
                          >
                            <Pin className={cn("size-3.5", meme.pinned && "text-gold")} />
                          </IconButton>
                          <IconButton label={tr("屏蔽")} size="sm" onClick={() => void handleMute(meme)}><EyeOff className="size-3.5" /></IconButton>
                          <IconButton label={tr("编辑热梗")} size="sm" onClick={() => { setEditingId(meme.id); setEditPhrase(meme.phrase); setEditCategory(meme.category) }}><Pencil className="size-3.5" /></IconButton>
                          <IconButton label={tr("删除热梗")} size="sm" onClick={() => void remove(meme)}><Trash2 className="size-3.5" /></IconButton>
                        </div>
                      </div>
                      <div className="mt-1 flex items-center justify-between gap-2 pl-6">
                        <Switch checked={meme.enabled} label={tr("启用热梗")} onChange={async (enabled) => {
                          try { await apiPatch(`/api/memes/${encodeURIComponent(meme.id)}`, { enabled }); await load(); }
                          catch (cause) { toast({ title: tr("保存失败"), description: cause instanceof Error ? cause.message : undefined, tone: "error" }) }
                        }} />
                        <span className="text-[9.5px] text-ink-4">{meme.cooldownDays ? tr("冷却 {count} 天", { count: meme.cooldownDays }) : tr("无冷却")}</span>
                      </div>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <EmptyState
            icon={<Sparkles className="size-5" />}
            title={tr("还没有热梗")}
            description={tr("在正文里选中一句话，点“收为热梗”；或在这里手动新建。")}
            className="py-10"
          />
        )}
      </div>

      {categories.length ? (
        <div className="shrink-0 border-t border-line px-3 py-2">
          <p className="text-[10.5px] text-ink-3">{tr("分类订阅（自动择梗只从订阅分类里选）")}</p>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {categories.map((item) => {
              const enabled = subscriptionMap.get(item) ?? true;
              return (
                <button
                  key={item}
                  type="button"
                  onClick={() => void toggleSubscription(item, !enabled)}
                  className={cn("rounded-full border px-2 py-0.5 text-[10px] transition-colors", enabled ? "border-accent/40 bg-accent-soft text-accent" : "border-line text-ink-3")}
                  aria-pressed={enabled}
                >
                  {item}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

      <div className="shrink-0 border-t border-line p-2.5">
        <Button variant="primary" size="sm" fullWidth icon={<Sparkles className="size-3.5" />} onClick={() => void handoff()}>
          {selected.size ? tr("把选中的 {count} 条交给 AI", { count: selected.size }) : tr("自动择梗交给 AI")}
        </Button>
        <p className="mt-1 text-center text-[9.5px] text-ink-4">{tr("AI 改动需审阅确认，取消或还原不计次")}</p>
      </div>
    </div>
  );
}
