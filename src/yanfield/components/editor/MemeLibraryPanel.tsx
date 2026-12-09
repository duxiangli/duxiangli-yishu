"use client";

/**
 * 梗库面板（去热点化后的写作梗库）。
 *
 * - 彻底移除新闻聚合器遗产：无「实时 / 历史 / 已启用」页签、无平台与时效筛选、无平台徽标与「X 小时前」。
 * - 顶层双视图：① 本书梗库（默认）② 通用技法库。
 * - 筛选器：紧凑搜索框 + 4 个快捷芯片 + 带计数徽标的「筛选」折叠按钮；展开后双列，每个下拉都带中文标签前缀。
 * - 存量热搜噪音：命中时显示紧凑提示条，预检 → 二次确认 → 软删 → 可撤销。
 */
import * as React from "react";
import { Plus, Search, Sparkles, SlidersHorizontal } from "lucide-react";
import { Badge, Button, Input, Select, useToast } from "@/components/ui/kit";
import { apiGet, apiPost } from "@/lib/client/api";
import { useT } from "@/lib/i18n";
import type { Meme, MemeAudienceLayer, MemeCarrierForm, MemeTaxonomySource, MemeTriggerMechanism, MemeVitalityTier } from "@/lib/types";
import {
  MEME_AUDIENCE_LAYERS,
  MEME_CARRIER_FORMS,
  MEME_TAXONOMY_SOURCES,
  MEME_TRIGGER_MECHANISMS,
  MEME_VITALITY_TIERS,
  matchesMemeTaxonomy,
  type MemeTaxonomyFilter,
} from "@/lib/memes/taxonomy";
import { MemeEditorDialog } from "./MemeEditorDialog";
import { MemeTaxonomyBadges, MemeTaxonomyDetail, guardrailMessage } from "./MemeTaxonomyView";

type LibraryView = "book" | "technique" | "dictionary";

interface NoisePreview {
  noiseCount: number;
  keepCount: number;
  noiseSamples: Array<{ id: string; phrase: string; category: string; source: string }>;
  keepSamples: Array<{ id: string; phrase: string; category: string; source: string }>;
}

interface TechniqueSeedView {
  phrase: string;
  category: string;
  tone: string;
  meaning: string;
  usageContext: string;
  taxonomy: { sourceKind: string; vitalityTier: string | null; audienceLayer: string | null; carrierForm: string };
}

/** 梗吧词典单页词条（后端已解析）。 */
interface Geng8ItemView {
  phrase: string;
  summary: string;
  tags: string[];
  year: string;
  category: string;
  sourceUrl: string;
}

interface ChimeItemView {
  phrase: string;
  meaning: string;
  origin: string;
  examples: string[];
  category: string;
}

const CHIME_CATEGORIES = ["现象", "引用", "修辞", "谐音", "俗语", "缩写"];

const GENG8_CATEGORY_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "internet", label: "网络" },
  { value: "work", label: "职场" },
  { value: "emotion", label: "情感" },
  { value: "daily", label: "日常" },
  { value: "game", label: "游戏" },
];

const QUICK_CHIPS: Array<{ key: NonNullable<MemeTaxonomyFilter["quick"]>; label: string }> = [
  { key: "calibrate", label: "待校准" },
  { key: "recall", label: "待回收" },
  { key: "warning", label: "有预警" },
  { key: "unplaced", label: "入库待埋" },
];

export function MemeLibraryPanel({
  novelId,
  chapterId,
  enabled,
}: {
  novelId: string;
  chapterId?: string | null;
  enabled: boolean;
}) {
  const tr = useT();
  const { toast } = useToast();
  const [view, setView] = React.useState<LibraryView>("book");
  const [items, setItems] = React.useState<Meme[]>([]);
  const [warningIds, setWarningIds] = React.useState<Set<string>>(new Set());
  const [warningCount, setWarningCount] = React.useState<Map<string, number>>(new Map());
  const [query, setQuery] = React.useState("");
  const [filter, setFilter] = React.useState<MemeTaxonomyFilter>({});
  const [filterOpen, setFilterOpen] = React.useState(false);
  const [loading, setLoading] = React.useState(true);
  const [editing, setEditing] = React.useState<Meme | null>(null);
  const [creating, setCreating] = React.useState(false);
  const [detail, setDetail] = React.useState<Meme | null>(null);

  const [noise, setNoise] = React.useState<NoisePreview | null>(null);
  const [noiseConfirm, setNoiseConfirm] = React.useState(false);
  const [noiseBusy, setNoiseBusy] = React.useState(false);
  const [undoSince, setUndoSince] = React.useState<string | null>(null);

  const [seeds, setSeeds] = React.useState<TechniqueSeedView[]>([]);
  const [seedNote, setSeedNote] = React.useState("");
  const [seedBusy, setSeedBusy] = React.useState(false);

  // 梗吧词典按需挑梗（仅用户主动浏览/翻页时请求单页，绝不自动灌库）
  const [dictCategory, setDictCategory] = React.useState("internet");
  const [dictPage, setDictPage] = React.useState(1);
  const [dictItems, setDictItems] = React.useState<Geng8ItemView[]>([]);
  const [dictBusy, setDictBusy] = React.useState(false);
  const [dictError, setDictError] = React.useState("");
  const [dictSource, setDictSource] = React.useState<"offline" | "online">("offline");
  const [chimeCategory, setChimeCategory] = React.useState("");
  const [chimeItems, setChimeItems] = React.useState<ChimeItemView[]>([]);
  const [chimePage, setChimePage] = React.useState(1);
  const [chimeTotal, setChimeTotal] = React.useState(0);
  const [collectedPhrases, setCollectedPhrases] = React.useState<Set<string>>(new Set());

  const loadDictionary = React.useCallback(async (page: number) => {
    setDictBusy(true);
    setDictError("");
    try {
      const data = await apiGet<{ items: Geng8ItemView[] }>(
        `/api/memes/geng8?category=${encodeURIComponent(dictCategory)}&page=${page}`,
      );
      setDictItems(data.items ?? []);
      setDictPage(page);
      if (!(data.items ?? []).length) setDictError(tr("未解析到词条，可能是该分类暂无内容或站点结构变化。"));
    } catch (error) {
      setDictItems([]);
      setDictError(error instanceof Error ? error.message : tr("读取梗吧词典失败，请稍后重试。"));
    } finally {
      setDictBusy(false);
    }
  }, [dictCategory, tr]);

  /** 收入梗库：幂等（按 phrase 去重），scope=global、source=梗吧词典、sourceKind=meme，不命中热搜噪音清理规则。 */
  const handleCollectDictItem = async (item: Geng8ItemView) => {
    try {
      await apiPost("/api/memes", {
        phrase: item.phrase,
        category: "梗吧词典",
        source: "梗吧词典",
        tags: item.tags,
        taxonomy: { sourceKind: "meme", vitalityTier: "T3", shellSwapReady: false },
      });
      setCollectedPhrases((prev) => new Set(prev).add(item.phrase));
      toast({ title: tr("已收入梗库"), description: item.phrase, tone: "success" });
      await load();
    } catch (error) {
      toast({ title: tr("收入梗库失败"), description: error instanceof Error ? error.message : String(error), tone: "error" });
    }
  };

  /** CHIME 离线词典检索（零外网依赖，内存常驻懒加载）。 */
  const loadChime = React.useCallback(async (page: number) => {
    setDictBusy(true);
    setDictError("");
    try {
      const params = new URLSearchParams({ page: String(page), pageSize: "20" });
      if (chimeCategory) params.set("category", chimeCategory);
      if (query.trim()) params.set("q", query.trim());
      const data = await apiGet<{ items: ChimeItemView[]; total: number }>(`/api/memes/dict/chime?${params.toString()}`);
      setChimeItems(data.items ?? []);
      setChimeTotal(data.total ?? 0);
      setChimePage(page);
      if (!(data.items ?? []).length) setDictError(tr("离线词典没有匹配词条。"));
    } catch (error) {
      setChimeItems([]);
      setDictError(error instanceof Error ? error.message : tr("离线词典不可用。"));
    } finally {
      setDictBusy(false);
    }
  }, [chimeCategory, query, tr]);

  const handleCollectChime = async (item: ChimeItemView) => {
    try {
      await apiPost("/api/memes", {
        phrase: item.phrase,
        category: item.category,
        source: "CHIME热梗词典",
        tags: [],
        taxonomy: { sourceKind: "meme", vitalityTier: "T2", shellSwapReady: false },
      });
      setCollectedPhrases((prev) => new Set(prev).add(item.phrase));
      toast({ title: tr("已收入梗库"), description: item.phrase, tone: "success" });
      await load();
    } catch (error) {
      toast({ title: tr("收入梗库失败"), description: error instanceof Error ? error.message : String(error), tone: "error" });
    }
  };

  const handleTranslateChime = async (item: ChimeItemView) => {
    try {
      const created = await apiPost<Meme>("/api/memes", {
        phrase: item.phrase,
        category: item.category,
        source: "CHIME热梗词典",
        tags: [],
        taxonomy: { sourceKind: "meme", vitalityTier: "T2", shellSwapReady: false },
      });
      setCollectedPhrases((prev) => new Set(prev).add(item.phrase));
      setCreating(false);
      setEditing(created);
      await load();
    } catch (error) {
      toast({ title: tr("打开转译失败"), description: error instanceof Error ? error.message : String(error), tone: "error" });
    }
  };
  /** 拆壳转译：先幂等创建词条，再打开编辑弹窗（可在弹窗内用「拆壳留核转译」面板转为本书土著梗）。 */
  const handleTranslateDictItem = async (item: Geng8ItemView) => {
    try {
      const created = await apiPost<Meme>("/api/memes", {
        phrase: item.phrase,
        category: "梗吧词典",
        source: "梗吧词典",
        tags: item.tags,
        taxonomy: { sourceKind: "meme" },
      });
      setCreating(false);
      setEditing(created);
      await load();
    } catch (error) {
      toast({ title: tr("打开转译失败"), description: error instanceof Error ? error.message : String(error), tone: "error" });
    }
  };

  const load = React.useCallback(async () => {
    setLoading(true);
    try {
      const [list, guardrails] = await Promise.all([
        apiGet<{ items: Meme[] }>(`/api/memes?novelId=${encodeURIComponent(novelId)}`),
        apiGet<{ warnings: Array<{ memeId: string; code: string }> }>(`/api/memes/guardrails?novelId=${encodeURIComponent(novelId)}`),
      ]);
      setItems(list.items ?? []);
      const ids = new Set<string>();
      const counts = new Map<string, number>();
      for (const warning of guardrails.warnings ?? []) {
        ids.add(warning.memeId);
        counts.set(warning.memeId, (counts.get(warning.memeId) ?? 0) + 1);
      }
      setWarningIds(ids);
      setWarningCount(counts);
    } catch {
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, [novelId]);

  const loadNoise = React.useCallback(async () => {
    try {
      setNoise(await apiGet<NoisePreview>("/api/memes/noise"));
    } catch {
      setNoise(null);
    }
  }, []);

  const loadSeeds = React.useCallback(async () => {
    try {
      const data = await apiGet<{ note: string; seeds: TechniqueSeedView[] }>("/api/memes/techniques");
      setSeeds(data.seeds ?? []);
      setSeedNote(data.note ?? "");
    } catch {
      setSeeds([]);
    }
  }, []);

  React.useEffect(() => {
    if (!enabled) return;
    void load();
    void loadNoise();
    void loadSeeds();
  }, [enabled, load, loadNoise, loadSeeds]);

  const bookItems = React.useMemo(
    () => items.filter((meme) => meme.novelId === novelId || meme.sourceKind === "argot"),
    [items, novelId],
  );
  const techniqueItems = React.useMemo(
    () => items.filter((meme) => meme.novelId == null && (meme.sourceKind === "allusion" || meme.sourceKind === "trend_core")),
    [items],
  );

  const visible = React.useMemo(() => {
    const source = view === "book" ? bookItems : techniqueItems;
    const keyword = query.trim().toLowerCase();
    return source.filter((meme) => {
      if (keyword && !`${meme.phrase} ${meme.category} ${(meme.tags ?? []).join(" ")}`.toLowerCase().includes(keyword)) return false;
      return matchesMemeTaxonomy(meme, filter, warningIds);
    });
  }, [view, bookItems, techniqueItems, query, filter, warningIds]);

  const activeFilterCount = React.useMemo(
    () =>
      [filter.sourceKind, filter.vitalityTier, filter.triggerMechanism, filter.carrierForm, filter.audienceLayer, filter.fermentationStage]
        .filter(Boolean).length + (filter.quick ? 1 : 0),
    [filter],
  );

  const handleCleanNoise = async () => {
    setNoiseBusy(true);
    try {
      const res = await apiPost<{ deleted: number; since: string | null; preview: NoisePreview }>("/api/memes/noise", { action: "delete" });
      setNoise(res.preview);
      setUndoSince(res.since);
      setNoiseConfirm(false);
      toast({ title: tr("已清理 {count} 条热搜噪音", { count: res.deleted }), tone: "success" });
      await load();
    } catch (error) {
      toast({ title: tr("清理失败"), description: error instanceof Error ? error.message : String(error), tone: "error" });
    } finally {
      setNoiseBusy(false);
    }
  };

  const handleUndoNoise = async () => {
    if (!undoSince) return;
    setNoiseBusy(true);
    try {
      const res = await apiPost<{ restored: number; preview: NoisePreview }>("/api/memes/noise", { action: "restore", since: undoSince });
      setNoise(res.preview);
      setUndoSince(null);
      toast({ title: tr("已恢复 {count} 条", { count: res.restored }), tone: "success" });
      await load();
    } catch (error) {
      toast({ title: tr("恢复失败"), description: error instanceof Error ? error.message : String(error), tone: "error" });
    } finally {
      setNoiseBusy(false);
    }
  };

  const handleImportSeeds = async () => {
    setSeedBusy(true);
    try {
      // 显式带 Content-Type 与空 JSON 体，避免后端把缺省 body 判为非法
      const res = await apiPost<{ imported: number; skipped: number }>(
        "/api/memes/techniques",
        {},
        { headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) },
      );
      toast({ title: tr("已导入 {count} 条技法", { count: res.imported }), description: tr("已存在 {count} 条未重复导入", { count: res.skipped }), tone: "success" });
      await load();
    } catch (error) {
      toast({ title: tr("导入失败"), description: error instanceof Error ? error.message : String(error), tone: "error" });
    } finally {
      setSeedBusy(false);
    }
  };

  if (!enabled) {
    // 关闭态不调用任何梗库接口（含 /api/memes/noise，避免 400 误报错），只给清晰引导
    return (
      <div className="space-y-1.5 px-3 py-4 text-[12.5px] text-ink-3">
        <p>{tr("梗库未启用，请到「设置 → 梗库」开启。")}</p>
        <p className="text-[11.5px] text-ink-4">{tr("关闭状态下不会加载词条，也不会触发噪音清理；如需清理历史热搜噪音，请先开启梗库。")}</p>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* 存量热搜噪音清理条：仅在命中时展示 */}
      {noise && noise.noiseCount > 0 ? (
        <div className="mx-2 mt-2 rounded border border-gold/30 bg-gold-soft/40 px-2.5 py-2 text-[11.5px] text-ink-2">
          <p>{tr("检测到 {count} 条外部热搜噪音，建议清理以免污染检索。", { count: noise.noiseCount })}</p>
          {!noiseConfirm ? (
            <div className="mt-1.5 flex gap-1.5">
              <Button size="sm" variant="secondary" onClick={() => setNoiseConfirm(true)}>{tr("查看并清理")}</Button>
              {undoSince ? <Button size="sm" variant="ghost" onClick={() => void handleUndoNoise()} disabled={noiseBusy}>{tr("撤销清理")}</Button> : null}
            </div>
          ) : (
            <div className="mt-1.5 space-y-1.5">
              <p className="text-danger">{tr("将清理 {noise} 条 / 保留 {keep} 条（保留的均为非抓取来源）", { noise: noise.noiseCount, keep: noise.keepCount })}</p>
              <ul className="max-h-24 overflow-auto text-[10.5px] text-ink-3">
                {noise.noiseSamples.map((sample) => <li key={sample.id}>· {sample.phrase}（{sample.source}）</li>)}
              </ul>
              <div className="flex gap-1.5">
                <Button size="sm" variant="primary" onClick={() => void handleCleanNoise()} loading={noiseBusy}>{tr("确认清理")}</Button>
                <Button size="sm" variant="ghost" onClick={() => setNoiseConfirm(false)}>{tr("取消")}</Button>
              </div>
            </div>
          )}
        </div>
      ) : null}

      {/* 顶栏：严格单行、绝不折行 —— 3 个纯文字分段页签 + 右侧紧凑「+」 */}
      <div className="flex items-center gap-1 px-2 pt-2">
        <div className="flex min-w-0 flex-1 items-center gap-0.5 rounded border border-line/70 p-0.5">
          {(
            [
              { value: "book", label: "本书", tip: "本书梗库" },
              { value: "technique", label: "技法", tip: "通用技法库" },
              { value: "dictionary", label: "词典", tip: "热梗词典" },
            ] as const
          ).map((tab) => (
            <button
              key={tab.value}
              type="button"
              title={tr(tab.tip)}
              aria-pressed={view === tab.value}
              onClick={() => setView(tab.value)}
              className={`shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 text-xs transition-colors ${
                view === tab.value ? "bg-accent/10 text-accent" : "text-ink-3 hover:text-ink"
              }`}
            >
              {tr(tab.label)}
            </button>
          ))}
        </div>
        <Button
          size="sm"
          variant="subtle"
          className="shrink-0 whitespace-nowrap px-1.5"
          title={tr("新建词条")}
          aria-label={tr("新建词条")}
          icon={<Plus className="size-3.5" />}
          onClick={() => setCreating(true)}
        />
      </div>

      {/* 紧凑搜索 + 快捷芯片 + 筛选折叠 */}
      <div className="space-y-1.5 px-2 pt-2">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-ink-3" />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={tr("搜索词条、分类或标签")}
            className="h-8 pl-7 text-[12px]"
          />
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {QUICK_CHIPS.map((chip) => {
            const active = filter.quick === chip.key;
            return (
              <button
                key={chip.key}
                type="button"
                aria-pressed={active}
                onClick={() => setFilter((prev) => ({ ...prev, quick: active ? null : chip.key }))}
                className={`rounded-full border px-2 py-0.5 text-[10.5px] transition-colors ${
                  active ? "border-accent/40 bg-accent/10 text-accent" : "border-line text-ink-3 hover:text-ink"
                }`}
              >
                {tr(chip.label)}
              </button>
            );
          })}
          <Button
            size="sm"
            variant="ghost"
            className="ml-auto"
            icon={<SlidersHorizontal className="size-3.5" />}
            onClick={() => setFilterOpen((prev) => !prev)}
          >
            {activeFilterCount ? tr("筛选 ({count})", { count: activeFilterCount }) : tr("筛选")}
          </Button>
        </div>

        {filterOpen ? (
          <div className="grid grid-cols-2 gap-1.5 rounded border border-line/70 p-2">
            <label className="flex items-center gap-1 text-[10.5px] text-ink-3">
              <span className="shrink-0">{tr("来源")}</span>
              <Select
                className="h-7 min-w-0 flex-1 text-[11px]"
                aria-label={tr("来源类型")}
                value={filter.sourceKind ?? ""}
                onChange={(event) => setFilter((prev) => ({ ...prev, sourceKind: (event.target.value || null) as MemeTaxonomySource | null }))}
                options={[{ value: "", label: tr("全部") }, ...MEME_TAXONOMY_SOURCES.map((value) => ({ value, label: value }))]}
              />
            </label>
            <label className="flex items-center gap-1 text-[10.5px] text-ink-3">
              <span className="shrink-0">{tr("分级")}</span>
              <Select
                className="h-7 min-w-0 flex-1 text-[11px]"
                aria-label={tr("生命力分级")}
                value={filter.vitalityTier ?? ""}
                onChange={(event) => setFilter((prev) => ({ ...prev, vitalityTier: (event.target.value || null) as MemeVitalityTier | "ungraded" | null }))}
                options={[{ value: "", label: tr("全部") }, { value: "ungraded", label: tr("未分级") }, ...MEME_VITALITY_TIERS.map((value) => ({ value, label: value }))]}
              />
            </label>
            <label className="flex items-center gap-1 text-[10.5px] text-ink-3">
              <span className="shrink-0">{tr("机制")}</span>
              <Select
                className="h-7 min-w-0 flex-1 text-[11px]"
                aria-label={tr("触发机制")}
                value={filter.triggerMechanism ?? ""}
                onChange={(event) => setFilter((prev) => ({ ...prev, triggerMechanism: (event.target.value || null) as MemeTriggerMechanism | null }))}
                options={[{ value: "", label: tr("全部") }, ...MEME_TRIGGER_MECHANISMS.map((value) => ({ value, label: value }))]}
              />
            </label>
            <label className="flex items-center gap-1 text-[10.5px] text-ink-3">
              <span className="shrink-0">{tr("形态")}</span>
              <Select
                className="h-7 min-w-0 flex-1 text-[11px]"
                aria-label={tr("承载形态")}
                value={filter.carrierForm ?? ""}
                onChange={(event) => setFilter((prev) => ({ ...prev, carrierForm: (event.target.value || null) as MemeCarrierForm | null }))}
                options={[{ value: "", label: tr("全部") }, ...MEME_CARRIER_FORMS.map((value) => ({ value, label: value }))]}
              />
            </label>
            <label className="flex items-center gap-1 text-[10.5px] text-ink-3">
              <span className="shrink-0">{tr("门槛")}</span>
              <Select
                className="h-7 min-w-0 flex-1 text-[11px]"
                aria-label={tr("传播门槛")}
                value={filter.audienceLayer ?? ""}
                onChange={(event) => setFilter((prev) => ({ ...prev, audienceLayer: (event.target.value || null) as MemeAudienceLayer | "ungraded" | null }))}
                options={[{ value: "", label: tr("全部") }, { value: "ungraded", label: tr("未分级") }, ...MEME_AUDIENCE_LAYERS.map((value) => ({ value, label: value }))]}
              />
            </label>
            <label className="flex items-center gap-1 text-[10.5px] text-ink-3">
              <span className="shrink-0">{tr("阶段")}</span>
              <Select
                className="h-7 min-w-0 flex-1 text-[11px]"
                aria-label={tr("发酵阶段")}
                value={filter.fermentationStage ?? ""}
                onChange={(event) => setFilter((prev) => ({ ...prev, fermentationStage: (event.target.value || null) as MemeTaxonomyFilter["fermentationStage"] }))}
                options={[
                  { value: "", label: tr("全部") },
                  { value: "unplaced", label: tr("入库待埋") },
                  { value: "seeded", label: tr("已埋设") },
                  { value: "calibrated", label: tr("已校准") },
                  { value: "inverted", label: tr("已反用") },
                  { value: "recalled", label: tr("已回收") },
                ]}
              />
            </label>
          </div>
        ) : null}
      </div>

      {/* 列表 */}
      <div className="min-h-0 flex-1 overflow-auto px-2 py-2">
        {view === "technique" ? (
          <div className="mb-2 space-y-1.5 rounded border border-line/70 bg-surface-2/40 px-2 py-1.5 text-[11px] text-ink-3">
            <p>{seedNote}</p>
            <Button size="sm" variant="secondary" className="mt-1 shrink-0 whitespace-nowrap" icon={<Sparkles className="size-3.5" />} loading={seedBusy} onClick={() => void handleImportSeeds()}>
              {tr("导入技法种子")}
            </Button>
          </div>
        ) : null}

        {view === "dictionary" ? (
          <div className="mb-2 space-y-1.5 rounded border border-line/70 bg-surface-2/40 px-2 py-1.5 text-[11px] text-ink-3">
            <div className="flex items-center gap-1">
              {([
                { value: "offline", label: "离线经典", tip: "CHIME 开源离线词典（零外网依赖）" },
                { value: "online", label: "在线追新", tip: "梗吧词典（仅在你翻页时请求单页）" },
              ] as const).map((source) => (
                <button
                  key={source.value}
                  type="button"
                  title={tr(source.tip)}
                  aria-pressed={dictSource === source.value}
                  onClick={() => setDictSource(source.value)}
                  className={`shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 text-[10.5px] ${dictSource === source.value ? "bg-accent/10 text-accent" : "text-ink-3 hover:text-ink"}`}
                >
                  {tr(source.label)}
                </button>
              ))}
            </div>
            {dictSource === "offline" ? (
              <div className="space-y-1.5">
                <p className="text-[10.5px] text-ink-4">{tr("CHIME 开源离线词典（MIT），已过滤不雅与冒犯条目。")}</p>
                <div className="flex flex-wrap items-center gap-1">
                  <select aria-label={tr("分类")} value={chimeCategory} onChange={(event) => setChimeCategory(event.target.value)} className="h-7 rounded border border-line bg-surface px-1 text-[10.5px] text-ink">
                    <option value="">{tr("全部分类")}</option>
                    {CHIME_CATEGORIES.map((cat) => (<option key={cat} value={cat}>{cat}</option>))}
                  </select>
                  <Button size="sm" variant="secondary" className="shrink-0 whitespace-nowrap" loading={dictBusy} onClick={() => void loadChime(1)}>{tr("检索")}</Button>
                  {chimeTotal > chimeItems.length ? (<Button size="sm" variant="ghost" className="shrink-0 whitespace-nowrap" onClick={() => void loadChime(chimePage + 1)}>{tr("下一页")}</Button>) : null}
                </div>
                {dictError ? <p className="break-all whitespace-pre-wrap text-[10.5px] text-danger">{dictError}</p> : null}
                <ul className="space-y-1">
                  {chimeItems.map((item) => (
                    <li key={item.phrase} className="rounded border border-line/60 px-2 py-1.5">
                      <div className="flex items-center gap-1">
                        <span className="min-w-0 flex-1 truncate text-[12px] text-ink">{item.phrase}</span>
                        <span className="shrink-0 rounded bg-surface-2 px-1 text-[9.5px] text-ink-4">{item.category}</span>
                      </div>
                      <p className="mt-0.5 line-clamp-2 text-[10.5px] text-ink-3">{item.meaning}</p>
                      <details className="mt-0.5">
                        <summary className="cursor-pointer text-[10px] text-ink-4">{tr("出处与例句")}</summary>
                        {item.origin ? <p className="mt-0.5 whitespace-pre-line text-[10px] text-ink-3">{item.origin}</p> : null}
                        {item.examples.map((example, index) => (<p key={index} className="mt-0.5 text-[10px] text-ink-4">· {example}</p>))}
                      </details>
                      <div className="mt-1 flex gap-1">
                        {collectedPhrases.has(item.phrase) ? (<span className="shrink-0 whitespace-nowrap px-1.5 text-[10.5px] text-ink-4">{tr("已收入")}</span>) : (<Button size="sm" variant="secondary" className="shrink-0 whitespace-nowrap px-1.5 text-[10.5px]" onClick={() => void handleCollectChime(item)}>{tr("收入梗库")}</Button>)}
                        <Button size="sm" variant="ghost" className="shrink-0 whitespace-nowrap px-1.5 text-[10.5px]" onClick={() => void handleTranslateChime(item)}>{tr("拆壳转译")}</Button>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <div className="space-y-1.5">
                <p className="text-[10.5px] text-ink-4">{tr("仅在你主动翻页时请求单页，不会自动灌库。")}</p>
                <div className="flex flex-wrap items-center gap-1">
                  <select aria-label={tr("分类")} value={dictCategory} onChange={(event) => setDictCategory(event.target.value)} className="h-7 rounded border border-line bg-surface px-1 text-[10.5px] text-ink">
                    {GENG8_CATEGORY_OPTIONS.map((option) => (<option key={option.value} value={option.value}>{tr(option.label)}</option>))}
                  </select>
                  <Button size="sm" variant="secondary" className="shrink-0 whitespace-nowrap" loading={dictBusy} onClick={() => void loadDictionary(1)}>{tr("浏览")}</Button>
                  {dictItems.length ? (<Button size="sm" variant="ghost" className="shrink-0 whitespace-nowrap" onClick={() => void loadDictionary(dictPage + 1)}>{tr("下一页")}</Button>) : null}
                </div>
                {dictError ? <p className="break-all whitespace-pre-wrap text-[10.5px] text-danger">{dictError}</p> : null}
                <ul className="space-y-1">
                  {dictItems.map((item) => (
                    <li key={`${item.phrase}-${item.sourceUrl}`} className="rounded border border-line/60 px-2 py-1.5">
                      <div className="flex items-center gap-1">
                        <span className="min-w-0 flex-1 truncate text-[12px] text-ink">{item.phrase}</span>
                        {item.year ? <span className="shrink-0 text-[10px] text-ink-4">{item.year}</span> : null}
                      </div>
                      {item.summary ? <p className="mt-0.5 line-clamp-2 text-[10.5px] text-ink-3">{item.summary}</p> : null}
                      {item.tags.length ? (<div className="mt-0.5 flex flex-wrap gap-1">{item.tags.map((tag) => (<span key={tag} className="rounded bg-surface-2 px-1 text-[9.5px] text-ink-4">{tag}</span>))}</div>) : null}
                      <div className="mt-1 flex gap-1">
                        {collectedPhrases.has(item.phrase) ? (<span className="shrink-0 whitespace-nowrap px-1.5 text-[10.5px] text-ink-4">{tr("已收入")}</span>) : (<Button size="sm" variant="secondary" className="shrink-0 whitespace-nowrap px-1.5 text-[10.5px]" onClick={() => void handleCollectDictItem(item)}>{tr("收入梗库")}</Button>)}
                        <Button size="sm" variant="ghost" className="shrink-0 whitespace-nowrap px-1.5 text-[10.5px]" onClick={() => void handleTranslateDictItem(item)}>{tr("拆壳转译")}</Button>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        ) : null}

        {loading ? (
          <p className="px-1 py-4 text-[12px] text-ink-4">{tr("加载中…")}</p>
        ) : visible.length === 0 ? (
          <p className="px-1 py-4 text-[12px] text-ink-4">
            {view === "book" ? tr("本书还没有梗，点「新建」或从正文划词存入。") : tr("技法库还没有内容，可先导入技法种子。")}
          </p>
        ) : (
          <ul className="space-y-1">
            {visible.map((meme) => (
              <li key={meme.id}>
                <button
                  type="button"
                  onClick={() => setDetail(meme)}
                  className="w-full rounded border border-line/60 px-2 py-1.5 text-left hover:border-accent/40"
                >
                  <div className="flex items-center gap-1.5">
                    <span className="min-w-0 flex-1 truncate text-[12.5px] text-ink">{meme.phrase}</span>
                    {warningCount.get(meme.id) ? <Badge tone="danger">{warningCount.get(meme.id)}</Badge> : null}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-1">
                    <MemeTaxonomyBadges meme={meme} warningCount={warningCount.get(meme.id) ?? 0} />
                  </div>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {detail ? (
        <div className="border-t border-line px-2 py-2">
          <MemeTaxonomyDetail meme={detail} occurrences={[]} warnings={[]} />
          <div className="mt-1.5 flex gap-1.5">
            <Button size="sm" variant="secondary" onClick={() => { setEditing(detail); setDetail(null); }}>{tr("编辑")}</Button>
            <Button size="sm" variant="ghost" onClick={() => setDetail(null)}>{tr("收起")}</Button>
          </div>
          {warningCount.get(detail.id) ? (
            <p className="mt-1 text-[10.5px] text-danger">{tr("有预警：{count} 条", { count: warningCount.get(detail.id) ?? 0 })}</p>
          ) : null}
        </div>
      ) : null}

      <MemeEditorDialog
        open={creating || Boolean(editing)}
        onClose={() => { setCreating(false); setEditing(null); }}
        novelId={novelId}
        chapterId={chapterId}
        meme={editing}
        onSaved={() => void load()}
      />
    </div>
  );
}

export { guardrailMessage };
