"use client";

import * as React from "react";
import {
  ArchiveRestore,
  CalendarSearch,
  Check,
  Download,
  MoreHorizontal,
  Pin,
  Plus,
  RefreshCw,
  Settings2,
  Sparkles,
  Upload,
  Wand2,
} from "lucide-react";
import { Badge, Button, EmptyState, IconButton, Input, Switch, useToast } from "@/components/ui/kit";
import { apiDelete, apiGet, apiPatch, apiPost } from "@/lib/client/api";
import { useEditorBridge } from "@/lib/editor/bridge";
import { handToAssistant } from "@/lib/editor/hand-off";
import { memeCooldownRemainingDays } from "@/lib/memes/cooldown";
import { useT } from "@/lib/i18n";
import type {
  AppSettings,
  Meme,
  MemeAdaptation,
  MemeHistoryCatalogItem,
  MemeIntensity,
  MemeLiveSyncSourcePublic,
  MemeLiveSyncSourceResult,
  MemeLiveSyncStatusSummary,
  MemePlatform,
  MemeSubscription,
} from "@/lib/types";
import { cn } from "@/lib/ui/cn";
import type { MemePack } from "@/lib/memes/pack";
import { MemeDetailPopover, MemeOverflowMenu, type MemeDetailTarget } from "./MemeDetailPopover";
import { MemeEditorDialog } from "./MemeEditorDialog";
import { MemeTaxonomyBadges, MemeTaxonomyDetail, MemeTaxonomyFilterBar, type MemeOccurrenceView } from "./MemeTaxonomyView";
import { filterMemesByTaxonomy, type MemeTaxonomyFilter } from "@/lib/memes/taxonomy";
import type { MemeGuardrailWarning } from "@/lib/memes/guardrails";

interface MemeListResponse {
  items: Meme[];
  subscriptions: MemeSubscription[];
  categories: string[];
}

interface MemeHistoryResponse {
  archivedItems: Meme[];
  catalogItems: MemeHistoryCatalogItem[];
  archiveSources: MemeLiveSyncSourcePublic[];
  eras: string[];
}

interface RemoteArchivePreviewItem {
  title: string;
  summary: string;
  tags: string[];
  era: string;
  targetDate: string;
  alreadyImported: boolean;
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

type PanelTab = "live" | "history" | "enabled";
type HistorySubSource = "archived" | "catalog" | "remote";

const PLATFORM_LABEL: Record<MemePlatform, string> = {
  bilibili: "B站",
  weibo: "微博",
  zhihu: "知乎",
  douyin: "抖音",
  tieba: "贴吧",
  custom: "自定义",
};

const ERA_LABEL: Record<string, string> = {
  "2010s": "2010s 经典",
  "2020s": "2020–2025",
  ming_qing: "明清市井",
  classic: "经典典故",
};

const HISTORY_GROUP_LABEL: Record<string, string> = {
  internet_2010s: "2010s 经典",
  trending_2020_2025: "2020–2025",
  ancient_idiom: "历史典故",
  webnovel_trope: "网文通用",
};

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

  // 主列表与三页签状态
  const [activeTab, setActiveTab] = React.useState<PanelTab>("live");
  const [data, setData] = React.useState<MemeListResponse>({ items: [], subscriptions: [], categories: [] });
  const [enabledCount, setEnabledCount] = React.useState(0);
  const [loading, setLoading] = React.useState(true);
  const [query, setQuery] = React.useState("");
  const [platformFilter, setPlatformFilter] = React.useState("all");
  const [freshness, setFreshness] = React.useState<"all" | "24h" | "72h">("all");

  // 历史页签状态
  const [historySub, setHistorySub] = React.useState<HistorySubSource>("catalog");
  const [historyEra, setHistoryEra] = React.useState("all");
  const [historyData, setHistoryData] = React.useState<MemeHistoryResponse>({
    archivedItems: [],
    catalogItems: [],
    archiveSources: [],
    eras: ["2020s", "2010s", "ming_qing", "classic"],
  });
  const [historyLoading, setHistoryLoading] = React.useState(false);
  const [selectedCatalogIds, setSelectedCatalogIds] = React.useState<Set<string>>(() => new Set());
  const [selectedArchivedIds, setSelectedArchivedIds] = React.useState<Set<string>>(() => new Set());
  const [pullingHistory, setPullingHistory] = React.useState(false);

  // 按日期拉取远程历史归档状态
  const [archiveSourceId, setArchiveSourceId] = React.useState("");
  const [archiveDate, setArchiveDate] = React.useState(() => new Date().toISOString().slice(0, 10));
  const [remotePreview, setRemotePreview] = React.useState<RemoteArchivePreviewItem[]>([]);
  const [selectedRemoteTitles, setSelectedRemoteTitles] = React.useState<Set<string>>(() => new Set());

  // 源配置与同步状态
  const [syncSummary, setSyncSummary] = React.useState<MemeLiveSyncStatusSummary | null>(null);
  const [syncing, setSyncing] = React.useState(false);
  const [enrichingIds, setEnrichingIds] = React.useState<Set<string>>(() => new Set());
  const [sourcesOpen, setSourcesOpen] = React.useState(false);
  const [customName, setCustomName] = React.useState("");
  const [customKind, setCustomKind] = React.useState<"rss" | "custom_json">("rss");
  const [customUrl, setCustomUrl] = React.useState("");
  const [customArchiveUrl, setCustomArchiveUrl] = React.useState("");
  const [fallbackDrafts, setFallbackDrafts] = React.useState<Record<string, string>>({});
  const [archiveUrlDrafts, setArchiveUrlDrafts] = React.useState<Record<string, string>>({});
  const [cookieDrafts, setCookieDrafts] = React.useState<Record<string, string>>({});

  // 新建 / 编辑 / 勾选 / Portal 浮层状态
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
  const [detailTarget, setDetailTarget] = React.useState<MemeDetailTarget | null>(null);
  const [overflowState, setOverflowState] = React.useState<{ meme: Meme; rect: DOMRect } | null>(null);
  /* ---------- v19 四维筛选 / 防雷预警 / 出场轨迹 ---------- */
  const [taxonomyFilter, setTaxonomyFilter] = React.useState<MemeTaxonomyFilter>({});
  const [guardrailWarnings, setGuardrailWarnings] = React.useState<MemeGuardrailWarning[]>([]);
  const [occurrencesByMemeId, setOccurrencesByMemeId] = React.useState<Record<string, MemeOccurrenceView[]>>({});
  const [expandedMemeId, setExpandedMemeId] = React.useState<string | null>(null);
  const [editorTarget, setEditorTarget] = React.useState<{ open: boolean; meme: Meme | null }>({ open: false, meme: null });

  React.useEffect(() => {
    let live = true;
    void apiGet<{ warnings: MemeGuardrailWarning[]; occurrencesByMemeId: Record<string, MemeOccurrenceView[]> }>(
      `/api/memes/guardrails?novelId=${encodeURIComponent(novelId)}`,
    )
      .then((result) => {
        if (!live) return;
        setGuardrailWarnings(result.warnings ?? []);
        setOccurrencesByMemeId(result.occurrencesByMemeId ?? {});
      })
      .catch(() => {
        if (!live) return;
        setGuardrailWarnings([]);
        setOccurrencesByMemeId({});
      });
    return () => {
      live = false;
    };
  }, [novelId, data.items]);

  const warningsFor = React.useCallback(
    (memeId: string) => guardrailWarnings.filter((item) => item.memeId === memeId),
    [guardrailWarnings],
  );
  const warningIds = React.useMemo(() => new Set(guardrailWarnings.map((item) => item.memeId)), [guardrailWarnings]);
  const filteredItems = React.useMemo(
    () => filterMemesByTaxonomy(data.items, taxonomyFilter, warningIds),
    [data.items, taxonomyFilter, warningIds],
  );
  const fileRef = React.useRef<HTMLInputElement | null>(null);

  const load = React.useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ novelId });
      params.set("tab", activeTab === "enabled" ? "enabled" : "live");
      if (query.trim()) params.set("q", query.trim());
      if (platformFilter === "pinned") {
        params.set("pinnedOnly", "1");
      } else if (platformFilter !== "all") {
        params.set("platform", platformFilter);
      }
      if (freshness !== "all") params.set("freshness", freshness);
      const res = await apiGet<MemeListResponse>(`/api/memes?${params.toString()}`);
      setData(res);
      if (activeTab === "enabled" && !query.trim() && platformFilter === "all" && freshness === "all") {
        setEnabledCount(res.items.length);
      } else {
        const enabledRes = await apiGet<MemeListResponse>(
          `/api/memes?novelId=${encodeURIComponent(novelId)}&tab=enabled`,
        );
        setEnabledCount(enabledRes.items.length);
      }
    } catch (cause) {
      toast({ title: tr("热梗库加载失败"), description: cause instanceof Error ? cause.message : undefined, tone: "error" });
    } finally {
      setLoading(false);
    }
  }, [activeTab, freshness, novelId, platformFilter, query, toast, tr]);

  const loadHistory = React.useCallback(async () => {
    setHistoryLoading(true);
    try {
      const params = new URLSearchParams({ novelId });
      if (query.trim()) params.set("q", query.trim());
      if (historyEra !== "all") params.set("era", historyEra);
      const res = await apiGet<MemeHistoryResponse>(`/api/memes/history?${params.toString()}`);
      setHistoryData(res);
      if (!archiveSourceId && res.archiveSources.length > 0) {
        setArchiveSourceId(res.archiveSources[0].id);
      }
    } catch (cause) {
      toast({ title: tr("历史热梗加载失败"), description: cause instanceof Error ? cause.message : undefined, tone: "error" });
    } finally {
      setHistoryLoading(false);
    }
  }, [archiveSourceId, historyEra, novelId, query, toast, tr]);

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
      setArchiveUrlDrafts((prev) => {
        const next = { ...prev };
        for (const s of summary.sources) {
          if (next[s.id] === undefined) next[s.id] = s.historyArchiveUrl ?? "";
        }
        return next;
      });
    } catch {
      /* 本地源信息读取失败不阻塞列表 */
    }
  }, []);

  React.useEffect(() => {
    setDetailTarget(null);
    setOverflowState(null);
    if (activeTab === "history") {
      void loadHistory();
    } else {
      void load();
    }
  }, [activeTab, historySub, load, loadHistory]);

  React.useEffect(() => {
    void loadSources();
  }, [loadSources]);

  // 仅当 memes.enabled && liveSync.enabled 同时开启时启用自动同步心跳，关闭或卸载时严格清理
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
          /* 后台心跳失败静默忽略 */
        });
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [config.enabled, load, loadSources, syncSummary?.liveSyncEnabled, syncSummary?.syncIntervalMinutes]);

  const refreshAll = async () => {
    await Promise.all([load(), activeTab === "history" ? loadHistory() : Promise.resolve()]);
  };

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
      await Promise.all([refreshAll(), loadSources()]);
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

  const handleToggleEnabled = async (meme: Meme, enabled: boolean) => {
    try {
      await apiPatch(`/api/memes/${encodeURIComponent(meme.id)}`, { enabled });
      await refreshAll();
    } catch (cause) {
      toast({ title: tr("保存失败"), description: cause instanceof Error ? cause.message : undefined, tone: "error" });
    }
  };

  const handleTogglePin = async (meme: Meme) => {
    try {
      await apiPatch(`/api/memes/${encodeURIComponent(meme.id)}`, { pinned: !meme.pinned });
      await refreshAll();
    } catch (cause) {
      toast({ title: tr("保存失败"), description: cause instanceof Error ? cause.message : undefined, tone: "error" });
    }
  };

  const handleToggleArchive = async (meme: Meme) => {
    const nextLifecycle = meme.lifecycle === "archived" ? "active" : "archived";
    try {
      await apiPatch(`/api/memes/${encodeURIComponent(meme.id)}`, { lifecycle: nextLifecycle });
      toast({
        title: nextLifecycle === "active" ? tr("已恢复并启用") : tr("已移入历史归档"),
        description: meme.phrase,
        tone: "success",
      });
      await refreshAll();
    } catch (cause) {
      toast({ title: tr("保存失败"), description: cause instanceof Error ? cause.message : undefined, tone: "error" });
    }
  };

  const handleMute = async (meme: Meme) => {
    try {
      await apiPatch(`/api/memes/${encodeURIComponent(meme.id)}`, { muted: true });
      toast({ title: tr("已屏蔽该热梗"), description: meme.phrase, tone: "success" });
      await refreshAll();
    } catch (cause) {
      toast({ title: tr("保存失败"), description: cause instanceof Error ? cause.message : undefined, tone: "error" });
    }
  };

  const handleEnrichIds = async (ids: string[], label?: string) => {
    const targets = ids.slice(0, 10);
    if (!targets.length || enrichingIds.size > 0) return;
    setEnrichingIds(new Set(targets));
    try {
      await apiPost("/api/memes/enrich", { memeIds: targets });
      toast({
        title: tr("已提炼写作梗卡"),
        description: label ?? tr("已为 {count} 条热梗生成写作梗卡", { count: targets.length }),
        tone: "success",
      });
      await refreshAll();
    } catch (cause) {
      toast({ title: tr("梗卡提炼失败"), description: cause instanceof Error ? cause.message : undefined, tone: "error" });
    } finally {
      setEnrichingIds(new Set());
    }
  };

  const handleImportCatalog = async (ids: string[]) => {
    if (!ids.length || pullingHistory) return;
    setPullingHistory(true);
    try {
      const res = await apiPost<{ inserted: number; restored: number; skipped: number }>("/api/memes/history/pull", {
        mode: "catalog",
        novelId,
        catalogIds: ids,
        enableImported: true,
      });
      setSelectedCatalogIds(new Set());
      toast({
        title: tr("历史梗已加入并启用"),
        description: tr("新增 {inserted} · 恢复 {restored} · 已存在 {skipped}", res),
        tone: "success",
      });
      await Promise.all([load(), loadHistory()]);
    } catch (cause) {
      toast({ title: tr("历史梗导入失败"), description: cause instanceof Error ? cause.message : undefined, tone: "error" });
    } finally {
      setPullingHistory(false);
    }
  };

  const handleBatchRestoreArchived = async () => {
    const ids = [...selectedArchivedIds];
    if (!ids.length || pullingHistory) return;
    setPullingHistory(true);
    try {
      for (const id of ids) {
        await apiPatch(`/api/memes/${encodeURIComponent(id)}`, { lifecycle: "active" });
      }
      setSelectedArchivedIds(new Set());
      toast({ title: tr("已批量恢复历史梗"), description: tr("共恢复并启用 {count} 条", { count: ids.length }), tone: "success" });
      await Promise.all([load(), loadHistory()]);
    } catch (cause) {
      toast({ title: tr("恢复失败"), description: cause instanceof Error ? cause.message : undefined, tone: "error" });
    } finally {
      setPullingHistory(false);
    }
  };

  const handlePreviewRemoteArchive = async () => {
    if (!archiveSourceId || pullingHistory) return;
    setPullingHistory(true);
    try {
      const res = await apiPost<{ previewItems?: RemoteArchivePreviewItem[] }>("/api/memes/history/pull", {
        mode: "remote_archive",
        novelId,
        sourceId: archiveSourceId,
        date: archiveDate,
        previewOnly: true,
      });
      const items = res.previewItems ?? [];
      setRemotePreview(items);
      setSelectedRemoteTitles(new Set(items.filter((i) => !i.alreadyImported).slice(0, 5).map((i) => i.title)));
      if (!items.length) {
        toast({ title: tr("该日期暂无归档条目") });
      }
    } catch (cause) {
      toast({ title: tr("拉取历史归档失败"), description: cause instanceof Error ? cause.message : undefined, tone: "error" });
    } finally {
      setPullingHistory(false);
    }
  };

  const handleCommitRemoteArchive = async () => {
    const titles = [...selectedRemoteTitles];
    if (!archiveSourceId || !titles.length || pullingHistory) return;
    setPullingHistory(true);
    try {
      const res = await apiPost<{ inserted: number; restored: number; skipped: number }>("/api/memes/history/pull", {
        mode: "remote_archive",
        novelId,
        sourceId: archiveSourceId,
        date: archiveDate,
        selectedTitles: titles,
        enableImported: true,
      });
      setRemotePreview([]);
      setSelectedRemoteTitles(new Set());
      toast({
        title: tr("已导入远程历史归档"),
        description: tr("新增 {inserted} · 恢复 {restored} · 跳过 {skipped}", res),
        tone: "success",
      });
      await Promise.all([load(), loadHistory()]);
    } catch (cause) {
      toast({ title: tr("导入历史归档失败"), description: cause instanceof Error ? cause.message : undefined, tone: "error" });
    } finally {
      setPullingHistory(false);
    }
  };

  const handleAddCustomSource = async () => {
    if (!customName.trim() || !customUrl.trim()) return;
    try {
      await apiPost("/api/memes/sources", {
        name: customName.trim(),
        kind: customKind,
        primaryUrl: customUrl.trim(),
        historyArchiveUrl: customArchiveUrl.trim() || null,
      });
      setCustomName("");
      setCustomUrl("");
      setCustomArchiveUrl("");
      toast({ title: tr("已添加自定义热梗源"), tone: "success" });
      await Promise.all([loadSources(), loadHistory()]);
    } catch (cause) {
      toast({ title: tr("添加热梗源失败"), description: cause instanceof Error ? cause.message : undefined, tone: "error" });
    }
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
      setPhrase("");
      setDraftCategory("");
      setDraftSource("");
      toast({ title: tr("热梗已保存"), description: meme.phrase, tone: "success" });
      await refreshAll();
    } catch (cause) {
      toast({ title: tr("热梗保存失败"), description: cause instanceof Error ? cause.message : undefined, tone: "error" });
    }
  };

  const insertPhrase = async (text: string, meme?: Meme) => {
    if (!bridge) {
      toast({ title: tr("请先打开章节编辑器") });
      return;
    }
    bridge.insertText(text);
    bridge.focus();
    if (meme && chapterId) {
      try {
        await apiPost(`/api/memes/${encodeURIComponent(meme.id)}/use`, { novelId, chapterId });
      } catch {
        /* 计次失败不阻塞正文插入 */
      }
    }
    onInserted?.();
    toast({ title: tr("已插入光标处"), description: text, tone: "success" });
    if (meme) await refreshAll();
  };

  const remove = async (meme: Meme) => {
    try {
      await apiDelete(`/api/memes/${encodeURIComponent(meme.id)}`);
      setSelected((cur) => {
        const next = new Set(cur);
        next.delete(meme.id);
        return next;
      });
      await refreshAll();
    } catch (cause) {
      toast({ title: tr("删除失败"), description: cause instanceof Error ? cause.message : undefined, tone: "error" });
    }
  };

  const saveEdit = async () => {
    if (!editingId) return;
    try {
      await apiPatch(`/api/memes/${encodeURIComponent(editingId)}`, { phrase: editPhrase, category: editCategory });
      setEditingId(null);
      await refreshAll();
    } catch (cause) {
      toast({ title: tr("保存失败"), description: cause instanceof Error ? cause.message : undefined, tone: "error" });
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
      const result = await apiPost<{ created: number; updated: number; deleted: number }>("/api/memes/pack", {
        novelId,
        pack,
        strategy: "skip",
      });
      toast({ title: tr("梗包已导入"), description: tr("新增 {created} · 更新 {updated} · 删除 {deleted}", result), tone: "success" });
      await refreshAll();
    } catch (cause) {
      toast({ title: tr("导入梗包失败"), description: cause instanceof Error ? cause.message : undefined, tone: "error" });
    }
  };

  const handoffSelected = () => {
    const ids = data.items.filter((m) => selected.has(m.id)).map((m) => m.id);
    if (!ids.length) return;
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

  const builtins = syncSummary?.sources.filter((s) => s.kind === "builtin" && s.enabled) ?? [];
  const failedBuiltins = builtins.filter((s) => Boolean(s.lastError));
  const okBuiltins = builtins.length - failedBuiltins.length;

  const selectClass =
    "h-7 min-w-0 rounded-md border border-line bg-surface px-1.5 text-[11px] text-ink outline-none focus:border-accent";

  const renderMemeCard = (meme: Meme, mode: "live" | "archived") => {
    const isSelected = mode === "archived" ? selectedArchivedIds.has(meme.id) : selected.has(meme.id);
    const remaining = memeCooldownRemainingDays(meme, Date.now());
    const platforms = meme.platforms ?? [];
    const visibleBadges = platforms.length > 0
      ? platforms.slice(0, 2).map((p) => ({ key: p, label: tr(PLATFORM_LABEL[p]) }))
      : [{ key: "cat", label: meme.category }];
    const overflowBadgeCount = platforms.length > 2 ? platforms.length - 2 : 0;
    const eraText =
      mode === "archived"
        ? (meme.era ? (ERA_LABEL[meme.era] ? tr(ERA_LABEL[meme.era]) : meme.era) : (meme.lastSeenDate ?? tr("已归档")))
        : (meme.lastSeenAt ? formatRelativeTime(meme.lastSeenAt, tr) : (meme.era ?? ""));
    const summaryText = meme.enrichedCard?.meaning ?? meme.summary ?? "";
    const isEnriching = enrichingIds.has(meme.id);

    const toggleSelect = () => {
      if (mode === "archived") {
        setSelectedArchivedIds((cur) => {
          const next = new Set(cur);
          if (next.has(meme.id)) next.delete(meme.id);
          else next.add(meme.id);
          return next;
        });
      } else {
        setSelected((cur) => {
          const next = new Set(cur);
          if (next.has(meme.id)) next.delete(meme.id);
          else next.add(meme.id);
          return next;
        });
      }
    };

    if (editingId === meme.id) {
      return (
        <div key={meme.id} className="min-w-0 space-y-1.5 rounded-lg border border-accent/50 bg-surface p-2">
          <Input value={editPhrase} onChange={(e) => setEditPhrase(e.target.value)} className="h-7 text-[11.5px]" />
          <Input value={editCategory} onChange={(e) => setEditCategory(e.target.value)} className="h-7 text-[11.5px]" />
          <div className="flex justify-end gap-1.5">
            <Button size="sm" variant="ghost" onClick={() => setEditingId(null)}>{tr("取消")}</Button>
            <Button size="sm" variant="primary" onClick={() => void saveEdit()}>{tr("保存")}</Button>
          </div>
        </div>
      );
    }

    return (
      <div
        key={meme.id}
        data-meme-card={meme.id}
        className={cn(
          "group relative flex min-w-0 flex-col gap-1.5 rounded-lg border bg-surface p-2 transition-colors",
          isSelected ? "border-accent/60 bg-accent/5" : "border-line hover:border-line-2",
        )}
      >
        {/* 第 1 层：勾选框 + 全宽标题 + 右侧紧凑 Switch */}
        <div className="flex min-w-0 items-start gap-1.5">
          <input
            type="checkbox"
            aria-label={tr("选中热梗")}
            checked={isSelected}
            onChange={toggleSelect}
            className="mt-0.5 size-3.5 shrink-0 accent-[var(--accent)]"
          />
          <button
            type="button"
            data-meme-title="true"
            onClick={() => setDetailTarget({ kind: "meme", meme })}
            className="min-w-0 flex-1 text-left text-[12px] font-medium leading-snug text-ink line-clamp-2 break-words hover:text-accent"
          >
            {meme.pinned ? <Pin className="mr-1 inline size-3 text-accent" aria-hidden /> : null}
            {meme.phrase}
          </button>
          <div className="shrink-0 pt-0.5">
            {mode === "archived" ? (
              <IconButton
                size="sm"
                label={tr("恢复启用")}
                onClick={() => void handleToggleArchive(meme)}
              >
                <ArchiveRestore className="size-3.5 text-accent" />
              </IconButton>
            ) : (
              <Switch
                checked={meme.enabled}
                onChange={(next) => void handleToggleEnabled(meme, next)}
              />
            )}
          </div>
        </div>

        {/* 第 2 层：最多 2 个紧凑微标（超 2 折叠 +N）+ 时期标签 + 单行摘要 */}
        <div className="flex min-w-0 flex-wrap items-center gap-1 text-[10px] text-ink-3">
          {visibleBadges.map((b) => (
            <Badge key={b.key} tone={platforms.length >= 2 ? "accent" : undefined}>
              {b.label}
            </Badge>
          ))}
          {overflowBadgeCount > 0 ? <Badge>+{overflowBadgeCount}</Badge> : null}
          {eraText ? <span className="truncate">{eraText}</span> : null}
          {remaining > 0 ? (
            <span className="truncate text-gold">{tr("冷却 {days} 天", { days: remaining })}</span>
          ) : null}
        </div>
        {summaryText ? (
          <p className="min-w-0 line-clamp-1 break-words text-[10.5px] leading-snug text-ink-3">
            {summaryText}
          </p>
        ) : null}

        {/* v19：默认只展示 T/L 徽章 + 四阶段微进度条 + 预警点；详情与编辑入口按需展开 */}
        <MemeTaxonomyBadges meme={meme} warningCount={warningsFor(meme.id).length} />
        <div className="flex items-center gap-2 text-[10.5px]">
          <button
            type="button"
            aria-expanded={expandedMemeId === meme.id}
            onClick={() => setExpandedMemeId((cur) => (cur === meme.id ? null : meme.id))}
            className="text-ink-3 hover:text-accent"
          >
            {expandedMemeId === meme.id ? tr("收起详情") : tr("展开详情")}
          </button>
          <button
            type="button"
            onClick={() => setEditorTarget({ open: true, meme })}
            className="ml-auto text-ink-3 hover:text-accent"
          >
            {tr("编辑")}
          </button>
        </div>
        {expandedMemeId === meme.id ? (
          <MemeTaxonomyDetail
            meme={meme}
            occurrences={occurrencesByMemeId[meme.id] ?? []}
            warnings={warningsFor(meme.id)}
          />
        ) : null}

        {/* 第 3 层：按需操作栏（默认隐藏，hover / focus-within / 选中时展开） */}
        <div
          className={cn(
            "items-center justify-between gap-1 border-t border-line/70 pt-1.5",
            isSelected ? "flex" : "hidden group-hover:flex group-focus-within:flex",
          )}
        >
          <div className="flex min-w-0 items-center gap-1">
            <Button
              size="sm"
              variant="secondary"
              aria-label={tr("插入光标处")}
              disabled={!bridge}
              onClick={() => void insertPhrase(meme.phrase, meme)}
              className="h-6 px-2 text-[10.5px]"
            >
              {tr("插入")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={isEnriching}
              onClick={() => void handleEnrichIds([meme.id], meme.phrase)}
              icon={<Wand2 className={cn("size-3", isEnriching && "animate-pulse")} />}
              className="h-6 px-2 text-[10.5px]"
            >
              {tr("AI 提炼")}
            </Button>
          </div>
          <IconButton
            size="sm"
            label={tr("更多操作")}
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              setOverflowState({ meme, rect });
            }}
          >
            <MoreHorizontal className="size-3.5" />
          </IconButton>
        </div>
      </div>
    );
  };

  return (
    <div
      data-yf-layout="memes"
      className="@container/memes flex h-full min-h-0 min-w-0 flex-col overflow-x-hidden"
    >
      {/* 顶部紧凑 3 行控制区 */}
      <div className="shrink-0 space-y-1.5 border-b border-line px-2.5 py-2">
        {/* 第 1 行：搜索框 + 立即更新 + 紧凑健康胶囊 + 源配置 + 新建 */}
        <div className="flex min-w-0 items-center gap-1">
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={tr("搜索热梗或典故…")}
            className="h-7 min-w-0 flex-1 text-[11px]"
          />
          <IconButton
            label={syncing ? tr("更新中…") : tr("立即更新热梗")}
            size="sm"
            disabled={syncing}
            onClick={() => void handleSyncNow()}
          >
            <RefreshCw className={cn("size-3.5", syncing && "animate-spin")} />
          </IconButton>
          {syncSummary ? (
            <button
              type="button"
              onClick={() => setSourcesOpen((v) => !v)}
              title={
                failedBuiltins.length > 0
                  ? tr("{ok}/{total} 平台正常（{failed} 异常）", {
                      ok: okBuiltins,
                      total: builtins.length,
                      failed: failedBuiltins.map((s) => tr(PLATFORM_LABEL[s.platform])).join("、"),
                    })
                  : tr("{ok}/{total} 平台正常", { ok: okBuiltins, total: builtins.length })
              }
              className={cn(
                "inline-flex h-6 shrink-0 items-center gap-1 rounded-full border px-1.5 text-[10px] font-medium transition-colors",
                failedBuiltins.length > 0
                  ? "border-danger/40 bg-danger/10 text-danger"
                  : "border-line bg-surface-2 text-ink-2 hover:text-ink",
              )}
            >
              <span
                className={cn(
                  "size-1.5 rounded-full",
                  failedBuiltins.length > 0 ? "bg-danger" : "bg-emerald-500",
                )}
              />
              <span>{okBuiltins}/{builtins.length}</span>
            </button>
          ) : null}
          <IconButton
            label={tr("热梗源配置")}
            size="sm"
            onClick={() => setSourcesOpen((v) => !v)}
          >
            <Settings2 className="size-3.5" />
          </IconButton>
          <IconButton
            label={tr("新建热梗")}
            size="sm"
            onClick={() => setAdding((v) => !v)}
          >
            <Plus className="size-3.5" />
          </IconButton>
        </div>

        {/* 第 2 行：三段式切换栏 实时 | 历史 | 已启用 (N) */}
        <div
          role="tablist"
          aria-label={tr("热梗视图切换")}
          className="grid grid-cols-3 gap-0.5 rounded-md border border-line bg-surface-2/70 p-0.5 text-[11px]"
        >
          {(
            [
              { id: "live", label: tr("实时") },
              { id: "history", label: tr("历史") },
              { id: "enabled", label: tr("已启用 ({count})", { count: enabledCount }) },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.id}
              data-meme-tab={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={cn(
                "truncate rounded px-1.5 py-1 text-center font-medium transition-colors",
                activeTab === tab.id
                  ? "bg-surface text-ink shadow-xs"
                  : "text-ink-3 hover:text-ink",
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* 第 3 行：单行紧凑筛选 */}
        {activeTab === "history" ? (
          <div className="flex min-w-0 items-center gap-1">
            <select
              aria-label={tr("历史来源")}
              value={historySub}
              onChange={(e) => setHistorySub(e.target.value as HistorySubSource)}
              className={cn(selectClass, "flex-1")}
            >
              <option value="catalog">{tr("经典与典故库")}</option>
              <option value="archived">{tr("往期归档")} ({historyData.archivedItems.length})</option>
              <option value="remote">{tr("按日期拉取")}</option>
            </select>
            {historySub !== "remote" ? (
              <select
                aria-label={tr("年代筛选")}
                value={historyEra}
                onChange={(e) => setHistoryEra(e.target.value)}
                className={cn(selectClass, "w-[44%]")}
              >
                <option value="all">{tr("全部年代")}</option>
                {historyData.eras.map((era) => (
                  <option key={era} value={era}>
                    {ERA_LABEL[era] ? tr(ERA_LABEL[era]) : era}
                  </option>
                ))}
              </select>
            ) : null}
          </div>
        ) : (
          <div className="flex min-w-0 items-center gap-1">
            <select
              aria-label={tr("平台筛选")}
              value={platformFilter}
              onChange={(e) => setPlatformFilter(e.target.value)}
              className={cn(selectClass, "flex-1")}
            >
              <option value="all">{tr("全部平台")}</option>
              <option value="multi">{tr("多平台爆梗")}</option>
              <option value="pinned">{tr("已置顶")}</option>
              <option value="bilibili">{tr("B站")}</option>
              <option value="weibo">{tr("微博")}</option>
              <option value="zhihu">{tr("知乎")}</option>
              <option value="douyin">{tr("抖音")}</option>
              <option value="tieba">{tr("贴吧")}</option>
              <option value="manual">{tr("手工")}</option>
            </select>
            <select
              aria-label={tr("时效筛选")}
              value={freshness}
              onChange={(e) => setFreshness(e.target.value as "all" | "24h" | "72h")}
              className={cn(selectClass, "w-[36%]")}
            >
              <option value="all">{tr("全部时效")}</option>
              <option value="24h">{tr("24h内")}</option>
              <option value="72h">{tr("72h内")}</option>
            </select>
          </div>
        )}

        {/* 折叠抽屉：热梗源配置（默认折叠，不占高度） */}
        {sourcesOpen && syncSummary ? (
          <div className="space-y-2 rounded-lg border border-line bg-surface-2/60 p-2 text-[11px]">
            <div className="flex items-center justify-between gap-2">
              <span className="truncate font-medium text-ink">{tr("定时自动同步")}</span>
              <Switch
                checked={syncSummary.liveSyncEnabled}
                onChange={(next) =>
                  void apiPatch<MemeLiveSyncStatusSummary>("/api/memes/sources", { liveSyncEnabled: next })
                    .then((s) => setSyncSummary(s))
                    .catch((err) => toast({ title: tr("保存失败"), description: err instanceof Error ? err.message : undefined, tone: "error" }))
                }
              />
            </div>

            <div className="flex items-center justify-between gap-1.5 border-y border-line/70 py-1.5">
              <span className="text-[10.5px] text-ink-3">{tr("梗包备份")}</span>
              <div className="flex items-center gap-1">
                <Button size="sm" variant="ghost" icon={<Upload className="size-3" />} onClick={() => fileRef.current?.click()} className="h-6 px-1.5 text-[10px]">
                  {tr("导入")}
                </Button>
                <Button size="sm" variant="ghost" icon={<Download className="size-3" />} onClick={() => void exportPack()} className="h-6 px-1.5 text-[10px]">
                  {tr("导出")}
                </Button>
              </div>
            </div>

            <div className="max-h-52 space-y-1.5 overflow-y-auto pr-0.5">
              {syncSummary.sources.map((src) => (
                <div key={src.id} className="space-y-1 rounded border border-line bg-surface p-1.5">
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="truncate font-medium text-ink">{src.name}</span>
                    <div className="flex shrink-0 items-center gap-1">
                      <Switch
                        checked={src.enabled}
                        onChange={(next) =>
                          void apiPatch<MemeLiveSyncStatusSummary>("/api/memes/sources", { sourceId: src.id, enabled: next })
                            .then((s) => setSyncSummary(s))
                            .catch((err) => toast({ title: tr("保存失败"), description: err instanceof Error ? err.message : undefined, tone: "error" }))
                        }
                      />
                      {src.kind !== "builtin" ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-5 px-1 text-[10px] text-danger"
                          onClick={() =>
                            void apiDelete(`/api/memes/sources?sourceId=${encodeURIComponent(src.id)}`)
                              .then(() => Promise.all([loadSources(), loadHistory()]))
                              .catch((err) => toast({ title: tr("删除失败"), description: err instanceof Error ? err.message : undefined, tone: "error" }))
                          }
                        >
                          {tr("删")}
                        </Button>
                      ) : null}
                    </div>
                  </div>
                  {src.lastError ? <p className="truncate text-[10px] text-danger">{src.lastError}</p> : null}
                  <div className="flex gap-1">
                    <Input
                      value={fallbackDrafts[src.id] ?? ""}
                      onChange={(e) => setFallbackDrafts((prev) => ({ ...prev, [src.id]: e.target.value }))}
                      placeholder={tr("备用 RSS/HTTPS 地址")}
                      className="h-6 min-w-0 flex-1 text-[10px]"
                    />
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 shrink-0 px-1.5 text-[10px]"
                      onClick={() =>
                        void apiPatch<MemeLiveSyncStatusSummary>("/api/memes/sources", {
                          sourceId: src.id,
                          fallbackUrl: (fallbackDrafts[src.id] ?? "").trim() || null,
                        })
                          .then((s) => {
                            setSyncSummary(s);
                            toast({ title: tr("已保存备用地址"), tone: "success" });
                          })
                          .catch((err) => toast({ title: tr("保存失败"), description: err instanceof Error ? err.message : undefined, tone: "error" }))
                      }
                    >
                      {tr("保存")}
                    </Button>
                  </div>
                  <div className="flex gap-1">
                    <Input
                      value={archiveUrlDrafts[src.id] ?? ""}
                      onChange={(e) => setArchiveUrlDrafts((prev) => ({ ...prev, [src.id]: e.target.value }))}
                      placeholder={tr("历史归档模板，如 https://.../{date}.json")}
                      className="h-6 min-w-0 flex-1 text-[10px]"
                    />
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 shrink-0 px-1.5 text-[10px]"
                      onClick={() =>
                        void apiPatch<MemeLiveSyncStatusSummary>("/api/memes/sources", {
                          sourceId: src.id,
                          historyArchiveUrl: (archiveUrlDrafts[src.id] ?? "").trim() || null,
                        })
                          .then((s) => {
                            setSyncSummary(s);
                            void loadHistory();
                            toast({ title: tr("已保存历史归档模板"), tone: "success" });
                          })
                          .catch((err) => toast({ title: tr("保存失败"), description: err instanceof Error ? err.message : undefined, tone: "error" }))
                      }
                    >
                      {tr("保存")}
                    </Button>
                  </div>
                  <div className="flex gap-1">
                    <Input
                      type="password"
                      value={cookieDrafts[src.id] ?? ""}
                      onChange={(e) => setCookieDrafts((prev) => ({ ...prev, [src.id]: e.target.value }))}
                      placeholder={src.hasCookie ? tr("已加密保存 Cookie（留空清空）") : tr("可选 Cookie")}
                      className="h-6 min-w-0 flex-1 text-[10px]"
                    />
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 shrink-0 px-1.5 text-[10px]"
                      onClick={() =>
                        void apiPatch<MemeLiveSyncStatusSummary>("/api/memes/sources", {
                          sourceId: src.id,
                          cookie: (cookieDrafts[src.id] ?? "").trim() || null,
                        })
                          .then((s) => {
                            setSyncSummary(s);
                            setCookieDrafts((prev) => ({ ...prev, [src.id]: "" }));
                            toast({ title: tr("凭据已更新"), tone: "success" });
                          })
                          .catch((err) => toast({ title: tr("保存失败"), description: err instanceof Error ? err.message : undefined, tone: "error" }))
                      }
                    >
                      {tr("保存")}
                    </Button>
                  </div>
                </div>
              ))}
            </div>

            <div className="space-y-1 border-t border-line pt-1.5">
              <div className="text-[10.5px] font-medium text-ink-2">{tr("添加自定义源")}</div>
              <div className="flex gap-1">
                <Input value={customName} onChange={(e) => setCustomName(e.target.value)} placeholder={tr("名称")} className="h-6 min-w-0 flex-1 text-[10.5px]" />
                <select value={customKind} onChange={(e) => setCustomKind(e.target.value as "rss" | "custom_json")} className={cn(selectClass, "h-6 text-[10.5px]")}>
                  <option value="rss">RSS</option>
                  <option value="custom_json">JSON</option>
                </select>
              </div>
              <Input value={customUrl} onChange={(e) => setCustomUrl(e.target.value)} placeholder="https://example.com/feed.xml" className="h-6 text-[10.5px]" />
              <Input value={customArchiveUrl} onChange={(e) => setCustomArchiveUrl(e.target.value)} placeholder={tr("可选历史模板 https://.../{date}.json")} className="h-6 text-[10.5px]" />
              <Button size="sm" variant="secondary" className="w-full" onClick={() => void handleAddCustomSource()}>
                {tr("添加源")}
              </Button>
            </div>
          </div>
        ) : null}

        {/* 折叠抽屉：新建热梗 */}
        {adding ? (
          <div className="space-y-1.5 rounded-lg border border-line bg-surface-2/60 p-2">
            <Input value={phrase} onChange={(e) => setPhrase(e.target.value)} placeholder={tr("热梗短语")} className="h-7 text-[11.5px]" />
            <div className="flex gap-1">
              <Input value={draftCategory} onChange={(e) => setDraftCategory(e.target.value)} placeholder={tr("分类（默认通用）")} className="h-7 min-w-0 flex-1 text-[11px]" />
              <Input value={draftCooldown} type="number" min={0} max={365} onChange={(e) => setDraftCooldown(e.target.value)} placeholder={tr("冷却天")} className="h-7 w-16 text-[11px]" />
            </div>
            <div className="flex gap-1">
              <select value={draftIntensity} onChange={(e) => setDraftIntensity(e.target.value as MemeIntensity)} className={cn(selectClass, "flex-1")}>
                <option value="light">{tr("轻度")}</option>
                <option value="medium">{tr("中度")}</option>
                <option value="heavy">{tr("重度")}</option>
              </select>
              <select value={draftAdaptation} onChange={(e) => setDraftAdaptation(e.target.value as MemeAdaptation)} className={cn(selectClass, "flex-1")}>
                <option value="auto">{tr("自动")}</option>
                <option value="direct">{tr("直用")}</option>
                <option value="adapted">{tr("化用")}</option>
              </select>
            </div>
            <Input value={draftSource} onChange={(e) => setDraftSource(e.target.value)} placeholder={tr("来源说明（纯文本）")} className="h-7 text-[11px]" />
            <div className="flex justify-end gap-1">
              <Button size="sm" variant="ghost" onClick={() => setAdding(false)}>{tr("取消")}</Button>
              <Button size="sm" variant="primary" onClick={() => void create()}>{tr("保存")}</Button>
            </div>
          </div>
        ) : null}

        <input
          ref={fileRef}
          type="file"
          accept=".json,application/json"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void importPack(file);
          }}
        />
      </div>

      {/* 主列表区 */}
      <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto overflow-x-hidden p-2">
        {activeTab === "history" ? (
          historySub === "remote" ? (
            <div className="space-y-2">
              <div className="space-y-1.5 rounded-lg border border-line bg-surface-2/50 p-2">
                <div className="flex items-center gap-1.5 text-[11px] font-medium text-ink">
                  <CalendarSearch className="size-3.5 text-ink-3" />
                  <span>{tr("按日期拉取历史归档")}</span>
                </div>
                {historyData.archiveSources.length === 0 ? (
                  <p className="text-[11px] leading-relaxed text-ink-3">
                    {tr("尚未配置支持历史归档模板的热梗源。请点击右上角「源配置」，为任意源填写含 {date} 的 HTTPS 归档模板地址。")}
                  </p>
                ) : (
                  <>
                    <select
                      aria-label={tr("历史归档源")}
                      value={archiveSourceId}
                      onChange={(e) => setArchiveSourceId(e.target.value)}
                      className={cn(selectClass, "w-full")}
                    >
                      {historyData.archiveSources.map((s) => (
                        <option key={s.id} value={s.id}>{s.name}</option>
                      ))}
                    </select>
                    <div className="flex gap-1">
                      <Input
                        type="date"
                        value={archiveDate}
                        onChange={(e) => setArchiveDate(e.target.value)}
                        className="h-7 min-w-0 flex-1 text-[11px]"
                      />
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={pullingHistory}
                        onClick={() => void handlePreviewRemoteArchive()}
                      >
                        {pullingHistory ? tr("拉取中…") : tr("拉取历史梗")}
                      </Button>
                    </div>
                  </>
                )}
              </div>

              {remotePreview.map((item) => {
                const checked = selectedRemoteTitles.has(item.title);
                return (
                  <div
                    key={item.title}
                    data-meme-card={`remote:${item.title}`}
                    className={cn(
                      "flex min-w-0 flex-col gap-1 rounded-lg border bg-surface p-2",
                      checked ? "border-accent/60 bg-accent/5" : "border-line",
                    )}
                  >
                    <div className="flex min-w-0 items-start gap-1.5">
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={item.alreadyImported}
                        onChange={() =>
                          setSelectedRemoteTitles((cur) => {
                            const next = new Set(cur);
                            if (next.has(item.title)) next.delete(item.title);
                            else next.add(item.title);
                            return next;
                          })
                        }
                        className="mt-0.5 size-3.5 shrink-0 accent-[var(--accent)]"
                      />
                      <div data-meme-title="true" className="min-w-0 flex-1 text-[12px] font-medium leading-snug text-ink line-clamp-2 break-words">
                        {item.title}
                      </div>
                      {item.alreadyImported ? <Badge>{tr("已有")}</Badge> : null}
                    </div>
                    {item.summary ? (
                      <p className="line-clamp-1 text-[10.5px] text-ink-3">{item.summary}</p>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : historySub === "archived" ? (
            historyLoading ? (
              <p className="p-3 text-[11.5px] text-ink-3">{tr("正在加载历史归档…")}</p>
            ) : historyData.archivedItems.length === 0 ? (
              <EmptyState
                title={tr("暂无往期归档热梗")}
                description={tr("超过保留期的同步热梗会自动归档至此，随时可一键恢复。")}
                className="py-8"
              />
            ) : (
              historyData.archivedItems.map((meme) => renderMemeCard(meme, "archived"))
            )
          ) : historyLoading ? (
            <p className="p-3 text-[11.5px] text-ink-3">{tr("正在加载历史梗库…")}</p>
          ) : historyData.catalogItems.length === 0 ? (
            <EmptyState title={tr("没有匹配的历史梗")} description={tr("试试切换年代或清空搜索词。")} className="py-8" />
          ) : (
            historyData.catalogItems.map((item) => {
              const checked = selectedCatalogIds.has(item.id);
              return (
                <div
                  key={item.id}
                  data-meme-card={item.id}
                  className={cn(
                    "group flex min-w-0 flex-col gap-1.5 rounded-lg border bg-surface p-2 transition-colors",
                    checked ? "border-accent/60 bg-accent/5" : "border-line hover:border-line-2",
                  )}
                >
                  <div className="flex min-w-0 items-start gap-1.5">
                    <input
                      type="checkbox"
                      aria-label={tr("选中历史梗")}
                      checked={checked}
                      disabled={item.alreadyImported}
                      onChange={() =>
                        setSelectedCatalogIds((cur) => {
                          const next = new Set(cur);
                          if (next.has(item.id)) next.delete(item.id);
                          else next.add(item.id);
                          return next;
                        })
                      }
                      className="mt-0.5 size-3.5 shrink-0 accent-[var(--accent)]"
                    />
                    <button
                      type="button"
                      data-meme-title="true"
                      onClick={() => setDetailTarget({ kind: "catalog", item })}
                      className="min-w-0 flex-1 text-left text-[12px] font-medium leading-snug text-ink line-clamp-2 break-words hover:text-accent"
                    >
                      {item.title}
                    </button>
                    {item.alreadyImported ? (
                      <Badge className="shrink-0">
                        <Check className="mr-0.5 inline size-2.5" />
                        {tr("已加入")}
                      </Badge>
                    ) : null}
                  </div>
                  <div className="flex min-w-0 flex-wrap items-center gap-1 text-[10px] text-ink-3">
                    <Badge tone="accent">{tr(HISTORY_GROUP_LABEL[item.group] ?? item.era)}</Badge>
                    {item.genreTags.slice(0, 1).map((tag) => (
                      <Badge key={tag}>{tag}</Badge>
                    ))}
                    {item.genreTags.length > 1 ? <Badge>+{item.genreTags.length - 1}</Badge> : null}
                  </div>
                  <p className="min-w-0 line-clamp-1 break-words text-[10.5px] leading-snug text-ink-3">
                    {item.summary}
                  </p>
                </div>
              );
            })
          )
        ) : loading ? (
          <p className="p-3 text-[11.5px] text-ink-3">{tr("正在加载热梗库…")}</p>
        ) : data.items.length === 0 ? (
          <EmptyState
            title={activeTab === "enabled" ? tr("暂无已启用热梗") : tr("还没有热梗")}
            description={
              activeTab === "enabled"
                ? tr("在「实时」或「历史」页签中勾选并启用热梗。")
                : tr("点击右上角刷新同步热梗，或切换到「历史」页挑选经典热梗与典故。")
            }
            className="py-8"
          />
        ) : (
          <>
            <MemeTaxonomyFilterBar filter={taxonomyFilter} onChange={setTaxonomyFilter} />
            {filteredItems.length === 0 ? (
              <p className="p-3 text-[11.5px] text-ink-3">{tr("当前筛选条件下没有热梗。")}</p>
            ) : (
              filteredItems.map((meme) => renderMemeCard(meme, "live"))
            )}
          </>
        )}
      </div>

      <MemeEditorDialog
        open={editorTarget.open}
        onClose={() => setEditorTarget({ open: false, meme: null })}
        novelId={novelId}
        chapterId={chapterId}
        meme={editorTarget.meme}
        onSaved={() => void load()}
      />

      {/* 底部按需悬浮确认条（克制化：无勾选时不占高度） */}
      {activeTab === "history" && historySub === "catalog" && selectedCatalogIds.size > 0 ? (
        <div className="shrink-0 border-t border-line bg-surface-2/90 px-2.5 py-2">
          <Button
            size="sm"
            variant="primary"
            className="w-full"
            disabled={pullingHistory}
            icon={<Plus className="size-3.5" />}
            onClick={() => void handleImportCatalog([...selectedCatalogIds])}
          >
            {tr("已选 {count} 条历史梗 · 加入本书并启用", { count: selectedCatalogIds.size })}
          </Button>
        </div>
      ) : null}

      {activeTab === "history" && historySub === "archived" && selectedArchivedIds.size > 0 ? (
        <div className="shrink-0 border-t border-line bg-surface-2/90 px-2.5 py-2">
          <Button
            size="sm"
            variant="primary"
            className="w-full"
            disabled={pullingHistory}
            icon={<ArchiveRestore className="size-3.5" />}
            onClick={() => void handleBatchRestoreArchived()}
          >
            {tr("恢复并启用已选 {count} 条历史梗", { count: selectedArchivedIds.size })}
          </Button>
        </div>
      ) : null}

      {activeTab === "history" && historySub === "remote" && selectedRemoteTitles.size > 0 ? (
        <div className="shrink-0 border-t border-line bg-surface-2/90 px-2.5 py-2">
          <Button
            size="sm"
            variant="primary"
            className="w-full"
            disabled={pullingHistory}
            icon={<Plus className="size-3.5" />}
            onClick={() => void handleCommitRemoteArchive()}
          >
            {tr("导入已选 {count} 条归档并启用", { count: selectedRemoteTitles.size })}
          </Button>
        </div>
      ) : null}

      {activeTab !== "history" && selected.size > 0 ? (
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-t border-line bg-surface-2/90 px-2.5 py-2">
          <Button
            size="sm"
            variant="secondary"
            className="min-w-0 flex-1"
            disabled={enrichingIds.size > 0}
            icon={<Wand2 className="size-3" />}
            onClick={() => void handleEnrichIds([...selected])}
          >
            <span className="truncate">{tr("批量 AI 提炼梗卡（已选 {count} 条）", { count: selected.size })}</span>
          </Button>
          <Button
            size="sm"
            variant="primary"
            icon={<Sparkles className="size-3" />}
            onClick={handoffSelected}
          >
            {tr("融入")}
          </Button>
        </div>
      ) : null}

      {/* Portal 详情浮卡与溢出菜单 */}
      <MemeDetailPopover
        target={detailTarget}
        onClose={() => setDetailTarget(null)}
        onInsertPhrase={(text, meme) => void insertPhrase(text, meme)}
        onImportCatalog={(item) => void handleImportCatalog([item.id])}
        onRestoreMeme={(meme) => void handleToggleArchive(meme)}
      />

      <MemeOverflowMenu
        meme={overflowState?.meme ?? null}
        anchorRect={overflowState?.rect ?? null}
        onClose={() => setOverflowState(null)}
        onViewDetail={(meme) => setDetailTarget({ kind: "meme", meme })}
        onTogglePin={(meme) => void handleTogglePin(meme)}
        onEdit={(meme) => {
          setEditingId(meme.id);
          setEditPhrase(meme.phrase);
          setEditCategory(meme.category);
        }}
        onToggleArchive={(meme) => void handleToggleArchive(meme)}
        onMute={(meme) => void handleMute(meme)}
        onDelete={(meme) => void remove(meme)}
      />
    </div>
  );
}
