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
import { BookOpen, BookPlus, Check, PenLine, Pencil, Plus, Search, Sparkles, SlidersHorizontal, Trash2 } from "lucide-react";
import { Badge, Button, ConfirmDialog, IconButton, Input, Select, useToast } from "@/components/ui/kit";
import { apiDelete, apiGet, apiPost, notifyDataChanged, useDataChanged } from "@/lib/client/api";
import { useEditorBridge } from "@/lib/editor/bridge";
import { handToAssistant } from "@/lib/editor/hand-off";
import { isLocalModeActive } from "@/lib/mobile/hub-connection";
import { useT } from "@/lib/i18n";
import { copyText } from "@/lib/ui/clipboard";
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
import {
  buildMemeInsertSnippet,
  buildMemeWritingHandOff,
  buildPullToBookPayload,
  isMemeInBook,
  type WritableMemeSource,
} from "@/lib/memes/book-bridge";
import { MemeEditorDialog } from "./MemeEditorDialog";
import { MemeDictDialog } from "./MemeDictDialog";
import { MemeTaxonomyBadges, MemeTaxonomyDetail, guardrailMessage } from "./MemeTaxonomyView";

type LibraryView = "book" | "technique";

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
  onMemeInserted,
}: {
  novelId: string;
  chapterId?: string | null;
  enabled: boolean;
  onMemeInserted?: () => void;
}) {
  const tr = useT();
  const { toast } = useToast();
  const bridge = useEditorBridge();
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
  const [dictOpen, setDictOpen] = React.useState(false);
  const [pullingId, setPullingId] = React.useState<string | null>(null);
  const [detail, setDetail] = React.useState<Meme | null>(null);
  const [deleting, setDeleting] = React.useState<Meme | null>(null);
  const [deleteBusy, setDeleteBusy] = React.useState(false);

  const [noise, setNoise] = React.useState<NoisePreview | null>(null);
  const [noiseConfirm, setNoiseConfirm] = React.useState(false);
  const [noiseBusy, setNoiseBusy] = React.useState(false);
  const [undoSince, setUndoSince] = React.useState<string | null>(null);

  const [seeds, setSeeds] = React.useState<TechniqueSeedView[]>([]);
  const [seedNote, setSeedNote] = React.useState("");
  const [seedBusy, setSeedBusy] = React.useState(false);


  /** 收入梗库：幂等（按 phrase 去重），scope=global、source=梗吧词典、sourceKind=meme，不命中热搜噪音清理规则。 */

  /** CHIME 离线词典检索（零外网依赖，内存常驻懒加载）。 */


  /** 拆壳转译：先幂等创建词条，再打开编辑弹窗（可在弹窗内用「拆壳留核转译」面板转为本书土著梗）。 */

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
    if (!enabled || isLocalModeActive()) return;
    void load();
    void loadNoise();
    void loadSeeds();
  }, [enabled, load, loadNoise, loadSeeds]);

  useDataChanged(() => {
    if (!enabled || isLocalModeActive()) return;
    void load();
    void loadNoise();
  }, ["memes"]);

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

  /** 快捷芯片计数：按当前视图词条 + 防雷预警实时计算；编辑/删除后重载即同步刷新。 */
  const chipCounts = React.useMemo(() => {
    const source = view === "book" ? bookItems : techniqueItems;
    return {
      calibrate: source.filter((meme) => meme.fermentationStage === "seeded").length,
      recall: source.filter((meme) => meme.fermentationStage === "inverted").length,
      warning: source.filter((meme) => warningIds.has(meme.id)).length,
      unplaced: source.filter((meme) => !meme.fermentationStage).length,
    } as Record<NonNullable<MemeTaxonomyFilter["quick"]>, number>;
  }, [view, bookItems, techniqueItems, warningIds]);

  const handleCleanNoise = async () => {
    setNoiseBusy(true);
    try {
      const res = await apiPost<{ deleted: number; since: string | null; preview: NoisePreview }>("/api/memes/noise", { action: "delete" });
      setNoise(res.preview ?? { noiseCount: 0, keepCount: 0, noiseSamples: [], keepSamples: [] });
      setUndoSince(res.deleted > 0 ? res.since : null);
      setNoiseConfirm(false);
      notifyDataChanged("memes");
      toast({ title: tr("已清理 {count} 条热搜噪音", { count: res.deleted }), tone: "success" });
      await Promise.all([load(), loadNoise()]);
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
      notifyDataChanged("memes");
      toast({ title: tr("已恢复 {count} 条", { count: res.restored }), tone: "success" });
      await Promise.all([load(), loadNoise()]);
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
      notifyDataChanged("memes");
      toast({ title: tr("已导入 {count} 条技法", { count: res.imported }), description: tr("已存在 {count} 条未重复导入", { count: res.skipped }), tone: "success" });
      await load();
    } catch (error) {
      toast({ title: tr("导入失败"), description: error instanceof Error ? error.message : String(error), tone: "error" });
    } finally {
      setSeedBusy(false);
    }
  };

  const handlePullTechniqueToBook = React.useCallback(
    async (meme: Meme) => {
      if (pullingId) return;
      setPullingId(meme.id);
      try {
        await apiPost<Meme>("/api/memes", buildPullToBookPayload({ kind: "technique", meme }, novelId));
        notifyDataChanged("memes");
        await load();
        toast({ title: tr("已拉入本书"), description: `${meme.phrase} · ${tr("入库待埋")}`, tone: "success" });
      } catch (error) {
        toast({ title: tr("拉入本书失败"), description: error instanceof Error ? error.message : String(error), tone: "error" });
      } finally {
        setPullingId(null);
      }
    },
    [load, novelId, pullingId, toast, tr],
  );

  const handleDelete = async () => {
    if (!deleting) return;
    setDeleteBusy(true);
    try {
      await apiDelete(`/api/memes/${encodeURIComponent(deleting.id)}`);
      if (detail?.id === deleting.id) setDetail(null);
      if (editing?.id === deleting.id) setEditing(null);
      toast({ title: tr("已删除"), description: deleting.phrase, tone: "success" });
      setDeleting(null);
      notifyDataChanged("memes");
      await load();
    } catch (error) {
      toast({ title: tr("删除失败"), description: error instanceof Error ? error.message : String(error), tone: "error" });
    } finally {
      setDeleteBusy(false);
    }
  };

  const handleUseInWriting = React.useCallback(
    (source: WritableMemeSource) => {
      handToAssistant(buildMemeWritingHandOff(source, { chapterId }));
      toast({
        title: tr("已带入写作助手"),
        description: tr("仅预填参考上下文，补充要埋的段落或转译要求后再发送。"),
        tone: "success",
      });
    },
    [chapterId, toast, tr],
  );

  const handleInsertToEditor = React.useCallback(
    (source: WritableMemeSource) => {
      const snippet = buildMemeInsertSnippet(source);
      if (bridge?.insertInlineText?.(snippet)) {
        if (source.kind !== "dict") {
          void apiPost(`/api/memes/${encodeURIComponent(source.meme.id)}/use`, { novelId, chapterId: chapterId ?? null }).catch(() => undefined);
        }
        onMemeInserted?.();
        toast({ title: tr("已插入光标处"), description: snippet, tone: "success" });
        return;
      }
      void copyText(snippet)
        .then(() => toast({ title: tr("已复制词条备注"), description: tr("当前未聚焦正文编辑器，已复制为可粘贴备注。"), tone: "success" }))
        .catch(() => toast({ title: tr("复制失败"), description: tr("请手动选中内容复制。"), tone: "error" }));
    },
    [bridge, chapterId, novelId, onMemeInserted, toast, tr],
  );

  if (isLocalModeActive()) {
    // 纯本地离线模式：梗库属云端中枢能力，优雅降级为说明文案，零接口调用、零 404。
    return (
      <div data-yf-layout="memes" className="space-y-1.5 px-3 py-4 text-[12.5px] text-ink-3">
        <p>{tr("梗库是云端中枢功能，本地离线模式暂不可用。")}</p>
        <p className="text-[11.5px] text-ink-4">{tr("绑定云端中枢后即可使用梗库；本地模式不会加载词条，也不会产生请求报错。")}</p>
      </div>
    );
  }

  if (!enabled) {
    // 关闭态不调用任何梗库接口（含 /api/memes/noise，避免 400 误报错），只给清晰引导
    return (
      <div data-yf-layout="memes" className="space-y-1.5 px-3 py-4 text-[12.5px] text-ink-3">
        <p>{tr("梗库未启用，请到「设置 → 梗库」开启。")}</p>
        <p className="text-[11.5px] text-ink-4">{tr("关闭状态下不会加载词条，也不会触发噪音清理；如需清理历史热搜噪音，请先开启梗库。")}</p>
      </div>
    );
  }

  return (
    <div data-yf-layout="memes" className="flex h-full min-h-0 flex-col">
      {/* 存量热搜噪音清理条：仅在命中时展示；清理完毕后立即消失 */}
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
      ) : undoSince ? (
        <div className="mx-2 mt-2 flex items-center justify-between gap-1.5 rounded border border-line/70 bg-surface-2/50 px-2.5 py-1.5 text-[11px] text-ink-3">
          <span>{tr("本次热搜噪音已清理")}</span>
          <div className="flex items-center gap-1">
            <Button size="sm" variant="ghost" onClick={() => void handleUndoNoise()} disabled={noiseBusy}>{tr("撤销清理")}</Button>
            <Button size="sm" variant="ghost" onClick={() => setUndoSince(null)}>{tr("关闭")}</Button>
          </div>
        </div>
      ) : null}

      {/* 顶栏：严格单行、绝不折行 —— 3 个纯文字分段页签 + 右侧紧凑「+」 */}
      <div className="flex items-center gap-1 px-2 pt-2">
        <div className="flex min-w-0 flex-1 items-center gap-0.5 rounded border border-line/70 p-0.5">
          {(
            [
              { value: "book", label: "本书", tip: "本书梗库" },
              { value: "technique", label: "技法", tip: "通用技法库" },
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
        <Button
          size="sm"
          variant="ghost"
          className="shrink-0 whitespace-nowrap px-1.5"
          title={tr("浏览本地梗词典")}
          aria-label={tr("浏览本地梗词典")}
          icon={<BookOpen className="size-3.5" />}
          onClick={() => setDictOpen(true)}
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
                <span className="ml-1 text-[10px] text-ink-4">{chipCounts[chip.key]}</span>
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


        {loading ? (
          <p className="px-1 py-4 text-[12px] text-ink-4">{tr("加载中…")}</p>
        ) : visible.length === 0 ? (
          <p className="px-1 py-4 text-[12px] leading-relaxed text-ink-4">
            {view === "book"
              ? tr("本书还没有梗，可点「新建」、正文划词存入，或从「技法」/「词典」拉入。")
              : tr("技法库还没有内容，可先导入技法种子。")}
          </p>
        ) : (
          <ul className="space-y-1.5">
            {visible.map((meme) => {
              const sourceKind: WritableMemeSource["kind"] = view === "technique" ? "technique" : "book";
              const alreadyInBook = view === "technique" && isMemeInBook({ phrase: meme.phrase, sourceEntryId: meme.id }, bookItems, novelId);
              return (
                <li
                  key={meme.id}
                  draggable
                  onDragStart={(event) => {
                    event.dataTransfer.setData("text/plain", buildMemeInsertSnippet({ kind: sourceKind, meme }));
                    event.dataTransfer.effectAllowed = "copy";
                  }}
                  className="rounded border border-line/60 px-2 py-1.5 transition-colors hover:border-accent/40"
                >
                  <button
                    type="button"
                    onClick={() => setDetail(meme)}
                    className="w-full text-left"
                  >
                    <div className="flex items-center gap-1.5">
                      <span className="min-w-0 flex-1 truncate text-[12.5px] text-ink">{meme.phrase}</span>
                      {meme.usageCount ? <Badge>{tr("引用 {count}", { count: meme.usageCount })}</Badge> : null}
                      {warningCount.get(meme.id) ? <Badge tone="danger">{warningCount.get(meme.id)}</Badge> : null}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-1">
                      <MemeTaxonomyBadges meme={meme} warningCount={warningCount.get(meme.id) ?? 0} />
                    </div>
                  </button>
                  <div className="mt-1.5 flex items-center gap-1 border-t border-line/40 pt-1.5">
                    {view === "technique" ? (
                      alreadyInBook ? (
                        <Button size="sm" variant="subtle" disabled className="h-6 shrink-0 whitespace-nowrap px-1.5 text-[10.5px]" icon={<Check className="size-3" />}>
                          {tr("已在本书")}
                        </Button>
                      ) : (
                        <Button
                          size="sm"
                          variant="secondary"
                          className="h-6 shrink-0 whitespace-nowrap px-1.5 text-[10.5px]"
                          icon={<BookPlus className="size-3" />}
                          loading={pullingId === meme.id}
                          onClick={() => void handlePullTechniqueToBook(meme)}
                        >
                          {tr("拉入本书")}
                        </Button>
                      )
                    ) : null}
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 shrink-0 whitespace-nowrap px-1.5 text-[10.5px]"
                      icon={<Sparkles className="size-3" />}
                      onClick={() => handleUseInWriting({ kind: sourceKind, meme })}
                    >
                      {tr("带入写作")}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 shrink-0 whitespace-nowrap px-1.5 text-[10.5px]"
                      aria-label={tr("插入光标处")}
                      icon={<PenLine className="size-3" />}
                      onClick={() => handleInsertToEditor({ kind: sourceKind, meme })}
                    >
                      {tr("插入正文")}
                    </Button>
                    <div className="ml-auto flex shrink-0 items-center gap-0.5">
                      <IconButton label={tr("编辑梗条目")} size="sm" onClick={() => setEditing(meme)}>
                        <Pencil className="size-3.5" />
                      </IconButton>
                      <IconButton label={tr("删除梗条目")} size="sm" onClick={() => setDeleting(meme)}>
                        <Trash2 className="size-3.5" />
                      </IconButton>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {detail ? (
        <div className="border-t border-line px-2 py-2">
          <MemeTaxonomyDetail meme={detail} occurrences={[]} warnings={[]} />
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {detail.novelId == null ? (
              isMemeInBook({ phrase: detail.phrase, sourceEntryId: detail.id }, bookItems, novelId) ? (
                <Button size="sm" variant="subtle" disabled icon={<Check className="size-3" />}>{tr("已在本书")}</Button>
              ) : (
                <Button size="sm" variant="secondary" icon={<BookPlus className="size-3" />} loading={pullingId === detail.id} onClick={() => void handlePullTechniqueToBook(detail)}>
                  {tr("拉入本书")}
                </Button>
              )
            ) : null}
            <Button size="sm" variant="secondary" icon={<Sparkles className="size-3" />} onClick={() => handleUseInWriting({ kind: detail.novelId == null ? "technique" : "book", meme: detail })}>
              {tr("带入写作")}
            </Button>
            <Button size="sm" variant="ghost" icon={<PenLine className="size-3" />} onClick={() => handleInsertToEditor({ kind: detail.novelId == null ? "technique" : "book", meme: detail })}>
              {tr("插入正文")}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => { setEditing(detail); setDetail(null); }}>{tr("编辑")}</Button>
            <Button size="sm" variant="ghost" onClick={() => setDetail(null)}>{tr("收起")}</Button>
          </div>
          {warningCount.get(detail.id) ? (
            <p className="mt-1 text-[10.5px] text-danger">{tr("有预警：{count} 条", { count: warningCount.get(detail.id) ?? 0 })}</p>
          ) : null}
        </div>
      ) : null}

      <MemeDictDialog
        open={dictOpen}
        onClose={() => setDictOpen(false)}
        novelId={novelId}
        chapterId={chapterId}
        bookItems={bookItems}
        onPulledToBook={load}
        onUseInWriting={handleUseInWriting}
        onInsertToEditor={handleInsertToEditor}
        onTranslateMeme={(meme) => setEditing(meme)}
      />

      <MemeEditorDialog
        open={creating || Boolean(editing)}
        onClose={() => { setCreating(false); setEditing(null); }}
        novelId={novelId}
        chapterId={chapterId}
        meme={editing}
        onSaved={() => {
          notifyDataChanged("memes");
          void load();
        }}
      />

      <ConfirmDialog
        open={deleting !== null}
        title={tr("删除梗「{phrase}」", { phrase: deleting?.phrase ?? "" })}
        description={
          deleting && (warningCount.get(deleting.id) || deleting.usageCount)
            ? tr("该条目有 {warnings} 条防雷预警、{usages} 次章节引用；删除后不再出现在梗库与注入候选，已写好的章节正文不受影响。", {
                warnings: warningCount.get(deleting.id) ?? 0,
                usages: deleting.usageCount ?? 0,
              })
            : tr("删除后不再出现在梗库与注入候选，已写好的章节正文不受影响。")
        }
        confirmText={tr("删除条目")}
        danger
        loading={deleteBusy}
        onConfirm={() => void handleDelete()}
        onClose={() => setDeleting(null)}
      />
    </div>
  );
}

export { guardrailMessage };
