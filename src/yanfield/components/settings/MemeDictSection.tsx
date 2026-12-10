"use client";

/**
 * 设置 → 梗库词典：词典源与仓库拉取管理 + 全本地统一浏览。
 *
 * - 上方：源卡片（CHIME / 梗吧词典 / 自定义 JSON 仓库），全部拉取均由作者手动触发，
 *   带超时、SSRF 防护与中文拉取诊断；拉取结果只落 userData/meme-dicts/*.json，绝不自动入库。
 * - 下方：全本地秒搜浏览（无在线翻页等待），提供「收入梗库」与「拆壳转译」。
 */
import * as React from "react";
import { BookPlus, Check, RefreshCw, Search, Sparkles, Trash2 } from "lucide-react";
import { Badge, Button, Input, Switch, useToast } from "@/components/ui/kit";
import { apiGet, apiPost, notifyDataChanged } from "@/lib/client/api";
import { handToAssistant } from "@/lib/editor/hand-off";
import { useT } from "@/lib/i18n";
import type { AppSettings, Meme } from "@/lib/types";
import {
  buildMemeWritingHandOff,
  buildPullToBookPayload,
  formatDictMeaningNote,
  type LocalDictMemeEntry,
} from "@/lib/memes/book-bridge";
import { MemeEditorDialog } from "@/components/editor/MemeEditorDialog";

interface DictSettings {
  hideSensitive?: boolean;
  geng8Enabled?: boolean;
  geng8TimeoutMs?: number;
  geng8CacheTtlMinutes?: number;
  customSources?: Array<{ id: string; name: string; url: string }>;
}

type LocalItem = LocalDictMemeEntry & { alreadyImported: boolean };

interface PullResult {
  ok: boolean;
  sourceId: string;
  url: string | null;
  httpStatus: number;
  elapsedMs: number;
  parsedCount: number;
  added: number;
  updated: number;
  total: number;
  sample: Array<{ phrase: string; meaning: string }>;
  error: string | null;
}

const GENG8_CATEGORIES = [
  { value: "internet", label: "网络" },
  { value: "emotion", label: "情感" },
  { value: "work", label: "职场" },
  { value: "life", label: "日常" },
  { value: "game", label: "游戏" },
  { value: "food", label: "美食" },
  { value: "fashion", label: "时尚" },
  { value: "study", label: "学习" },
];

function inferActiveNovelIdFromPath(): string | null {
  if (typeof window === "undefined") return null;
  const match = /\/(?:yanfield\/)?(?:editor|novel)\/([^/?#]+)/.exec(window.location.pathname);
  return match?.[1] ? decodeURIComponent(match[1]) : null;
}

export function MemeDictSection({
  settings,
  update,
  novelId,
  chapterId,
  onCloseDialog,
}: {
  settings: AppSettings | undefined;
  update: (patch: Partial<AppSettings>) => void;
  novelId?: string | null;
  chapterId?: string | null;
  onCloseDialog?: () => void;
}) {
  const tr = useT();
  const { toast } = useToast();
  const activeNovelId = React.useMemo(() => novelId?.trim() || inferActiveNovelIdFromPath(), [novelId]);
  const memes = settings?.memes;
  const dict = ((memes as unknown as { dict?: DictSettings } | undefined)?.dict ?? {}) as DictSettings;
  const enabled = Boolean(memes?.enabled);
  const patchDict = (next: Partial<DictSettings>) =>
    update({ memes: { ...(memes ?? {}), dict: { ...dict, ...next } } as AppSettings["memes"] });

  const [sources, setSources] = React.useState<Array<{ sourceId: string; sourceName: string; count: number; updatedAt: string }>>([]);
  const [pulling, setPulling] = React.useState<string | null>(null);
  const [results, setResults] = React.useState<Record<string, PullResult>>({});
  const [geng8Cats, setGeng8Cats] = React.useState<string[]>(["internet"]);
  const [geng8Pages, setGeng8Pages] = React.useState(3);
  const [customName, setCustomName] = React.useState("");
  const [customUrl, setCustomUrl] = React.useState("");

  const [query, setQuery] = React.useState("");
  const [sourceFilter, setSourceFilter] = React.useState("");
  const [categoryFilter, setCategoryFilter] = React.useState("");
  const [items, setItems] = React.useState<LocalItem[]>([]);
  const [stats, setStats] = React.useState<{ total: number; elapsedMs: number } | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [pullingBookId, setPullingBookId] = React.useState<string | null>(null);
  const [editing, setEditing] = React.useState<Meme | null>(null);

  const loadLocal = React.useCallback(async () => {
    setBusy(true);
    try {
      const params = new URLSearchParams({ page: "1", pageSize: "30" });
      if (activeNovelId) params.set("novelId", activeNovelId);
      if (query.trim()) params.set("q", query.trim());
      if (sourceFilter) params.set("sourceId", sourceFilter);
      if (categoryFilter) params.set("category", categoryFilter);
      if (dict.hideSensitive) params.set("hideSensitive", "1");
      const data = await apiGet<{ items: LocalItem[]; total: number; elapsedMs: number; sources: typeof sources }>(`/api/memes/dict/local?${params.toString()}`);
      setItems(data.items ?? []);
      setSources(data.sources ?? []);
      setStats({ total: data.total, elapsedMs: data.elapsedMs });
    } catch {
      setItems([]);
    } finally {
      setBusy(false);
    }
  }, [activeNovelId, query, sourceFilter, categoryFilter, dict.hideSensitive]);

  React.useEffect(() => {
    if (!enabled) return;
    void loadLocal();
  }, [enabled, loadLocal]);

  const pull = async (sourceId: string, extra: Record<string, unknown> = {}) => {
    setPulling(sourceId);
    try {
      const res = await apiPost<PullResult>("/api/memes/dict/pull", { sourceId, ...extra });
      setResults((prev) => ({ ...prev, [sourceId]: res }));
      if (res.ok) {
        toast({ title: tr("拉取完成：新增 {added} / 更新 {updated}", { added: res.added, updated: res.updated }), tone: "success" });
        await loadLocal();
      } else {
        toast({ title: tr("拉取失败"), description: res.error ?? "", tone: "error" });
      }
    } catch (error) {
      toast({ title: tr("拉取失败"), description: error instanceof Error ? error.message : String(error), tone: "error" });
    } finally {
      setPulling(null);
    }
  };

  const clearSource = async (sourceId: string) => {
    setPulling(sourceId);
    try {
      const res = await apiPost<{ cleared: number }>("/api/memes/dict/pull", { sourceId, action: "clear" });
      toast({ title: tr("已清空缓存（{count} 条）", { count: res.cleared }), tone: "success" });
      await loadLocal();
    } catch (error) {
      toast({ title: tr("清空缓存失败"), description: error instanceof Error ? error.message : String(error), tone: "error" });
    } finally {
      setPulling(null);
    }
  };

  const addCustomSource = () => {
    const name = customName.trim();
    const url = customUrl.trim();
    if (!name || !/^https?:\/\//i.test(url)) {
      toast({ title: tr("请填写名称与 http(s) 远程 JSON 地址"), tone: "error" });
      return;
    }
    const next = [...(dict.customSources ?? []), { id: `custom_${Date.now()}`, name, url }];
    patchDict({ customSources: next });
    setCustomName("");
    setCustomUrl("");
  };

  const pullToBook = async (item: LocalItem) => {
    if (!activeNovelId || pullingBookId) return;
    setPullingBookId(item.id);
    try {
      await apiPost<Meme>("/api/memes", buildPullToBookPayload({ kind: "dict", item }, activeNovelId));
      setItems((prev) => prev.map((row) => (row.id === item.id ? { ...row, inBook: true } : row)));
      notifyDataChanged("memes");
      toast({ title: tr("已拉入本书"), description: `${item.phrase} · ${tr("入库待埋")}`, tone: "success" });
    } catch (error) {
      toast({ title: tr("拉入本书失败"), description: error instanceof Error ? error.message : String(error), tone: "error" });
    } finally {
      setPullingBookId(null);
    }
  };

  const useInWriting = (item: LocalItem) => {
    handToAssistant(buildMemeWritingHandOff({ kind: "dict", item }, { chapterId }));
    onCloseDialog?.();
    toast({
      title: tr("已带入写作助手"),
      description: tr("仅预填参考上下文，补充要埋的段落或转译要求后再发送。"),
      tone: "success",
    });
  };

  const collect = async (item: LocalItem) => {
    try {
      await apiPost("/api/memes", {
        phrase: item.phrase,
        category: item.category ?? item.sourceName,
        source: item.sourceName,
        tags: item.tags ?? [],
        taxonomy: {
          sourceKind: "meme",
          vitalityTier: "T3",
          propagationPath: formatDictMeaningNote(item),
          fermentationStage: null,
          shellSwapReady: false,
        },
      });
      notifyDataChanged("memes");
      toast({ title: tr("已收入梗库"), description: item.phrase, tone: "success" });
      await loadLocal();
    } catch (error) {
      toast({ title: tr("收入梗库失败"), description: error instanceof Error ? error.message : String(error), tone: "error" });
    }
  };

  const translate = async (item: LocalItem) => {
    try {
      const created = await apiPost<Meme>(
        "/api/memes",
        activeNovelId
          ? buildPullToBookPayload({ kind: "dict", item }, activeNovelId)
          : {
              phrase: item.phrase,
              category: item.category ?? item.sourceName,
              source: item.sourceName,
              tags: item.tags ?? [],
              taxonomy: {
                sourceKind: "meme",
                vitalityTier: "T3",
                propagationPath: formatDictMeaningNote(item),
                fermentationStage: null,
                shellSwapReady: false,
              },
            },
      );
      notifyDataChanged("memes");
      setEditing(created);
      await loadLocal();
    } catch (error) {
      toast({ title: tr("打开转译失败"), description: error instanceof Error ? error.message : String(error), tone: "error" });
    }
  };

  if (!settings) return null;

  const renderResult = (sourceId: string) => {
    const res = results[sourceId];
    if (!res) return null;
    return (
      <div className="mt-1.5 space-y-0.5 text-[10.5px] text-ink-3">
        <p className="break-all">{tr("请求 URL：{url}", { url: res.url ?? "-" })}</p>
        <p>{tr("HTTP {status} · 耗时 {ms} ms · 解析 {parsed} 条 · 新增 {added} / 更新 {updated}", { status: res.httpStatus, ms: res.elapsedMs, parsed: res.parsedCount, added: res.added, updated: res.updated })}</p>
        {res.sample.length ? <p className="break-all">{tr("样本：{sample}", { sample: res.sample.map((s) => s.phrase).join(" / ") })}</p> : null}
        {res.error ? <p className="break-all whitespace-pre-wrap text-danger">{res.error}</p> : null}
      </div>
    );
  };

  return (
    <div className="space-y-5">
      <div>
        <h2 className="font-serif text-lg text-ink">{tr("梗库词典")}</h2>
        <p className="mt-1 text-[12px] text-ink-3">
          {tr("词典为全本地统一存储：所有拉取只写入本地缓存文件，只有你点「收入梗库」才入库；所有拉取均由你手动触发，不会定时抓取。")}
        </p>
      </div>

      <section className="space-y-2.5 rounded-md border border-line p-3">
        <h3 className="text-[13px] font-medium text-ink">{tr("词典源与仓库管理")}</h3>

        <div className="flex items-center justify-between gap-3">
          <p className="text-[12px] text-ink">{tr("启用梗库模块")}</p>
          <Switch checked={enabled} aria-label={tr("启用梗库模块")} onChange={(next) => update({ memes: { ...(memes ?? {}), enabled: next } as AppSettings["memes"] })} />
        </div>

        <div className="rounded border border-line/60 px-2.5 py-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[12px] text-ink">{tr("CHIME 中文热梗库（GitHub 仓库）")}</span>
            <Badge tone="default">{tr("已缓存 {count} 条", { count: sources.find((s) => s.sourceId === "chime")?.count ?? 0 })}</Badge>
            <div className="ml-auto flex gap-1">
              <Button size="sm" variant="secondary" icon={<RefreshCw className="size-3.5" />} loading={pulling === "chime"} onClick={() => void pull("chime", { overwrite: true })}>{tr("拉取更新")}</Button>
              <Button size="sm" variant="ghost" icon={<Trash2 className="size-3.5" />} onClick={() => void clearSource("chime")}>{tr("清空缓存")}</Button>
            </div>
          </div>
          <p className="mt-0.5 text-[10.5px] text-ink-4">{tr("yuboxie/chime · MIT · 默认内建全量词条")}</p>
          {renderResult("chime")}
        </div>

        <div className="rounded border border-line/60 px-2.5 py-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[12px] text-ink">{tr("梗吧词典（www.geng8.com 网站源）")}</span>
            <Badge tone="default">{tr("已缓存 {count} 条", { count: sources.find((s) => s.sourceId === "geng8")?.count ?? 0 })}</Badge>
            <div className="ml-auto flex gap-1">
              <Button size="sm" variant="secondary" icon={<RefreshCw className="size-3.5" />} loading={pulling === "geng8"} onClick={() => void pull("geng8", { categories: geng8Cats, maxPages: geng8Pages })}>{tr("拉取到本地")}</Button>
              <Button size="sm" variant="ghost" icon={<Trash2 className="size-3.5" />} onClick={() => void clearSource("geng8")}>{tr("清空缓存")}</Button>
            </div>
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-1">
            {GENG8_CATEGORIES.map((option) => {
              const checked = geng8Cats.includes(option.value);
              return (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={checked}
                  onClick={() => setGeng8Cats((prev) => (checked ? prev.filter((c) => c !== option.value) : [...prev, option.value]))}
                  className={`rounded-full border px-2 py-0.5 text-[10.5px] ${checked ? "border-accent/40 bg-accent/10 text-accent" : "border-line text-ink-3"}`}
                >
                  {tr(option.label)}
                </button>
              );
            })}
            <label className="ml-auto flex items-center gap-1 text-[10.5px] text-ink-3">
              {tr("页数上限")}
              <Input type="number" min={1} max={10} value={String(geng8Pages)} onChange={(event) => setGeng8Pages(Math.min(10, Math.max(1, Number(event.target.value) || 1)))} className="h-7 w-16" />
            </label>
          </div>
          <p className="mt-0.5 text-[10.5px] text-ink-4">{tr("仅拉取选定分类的前若干页，严禁无上限爬全站。")}</p>
          {renderResult("geng8")}
        </div>

        <div className="rounded border border-line/60 px-2.5 py-2">
          <p className="text-[12px] text-ink">{tr("自定义 JSON 词典仓库")}</p>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <Input value={customName} onChange={(event) => setCustomName(event.target.value)} placeholder={tr("名称")} className="h-8 w-36 text-[12px]" />
            <Input value={customUrl} onChange={(event) => setCustomUrl(event.target.value)} placeholder={tr("远程 JSON 地址（http(s)）")} className="h-8 min-w-0 flex-1 text-[12px]" />
            <Button size="sm" variant="secondary" onClick={addCustomSource}>{tr("添加")}</Button>
          </div>
          {(dict.customSources ?? []).map((source) => (
            <div key={source.id} className="mt-1.5 space-y-1 text-[11px]">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-ink">{source.name}</span>
                <span className="min-w-0 flex-1 truncate text-ink-4">{source.url}</span>
                <Badge tone="default">{tr("已缓存 {count} 条", { count: sources.find((s) => s.sourceId === source.id)?.count ?? 0 })}</Badge>
                <Button size="sm" variant="secondary" loading={pulling === source.id} onClick={() => void pull("custom", { sourceId: source.id, name: source.name, url: source.url })}>{tr("拉取到本地")}</Button>
                <Button size="sm" variant="ghost" onClick={() => patchDict({ customSources: (dict.customSources ?? []).filter((s) => s.id !== source.id) })}>{tr("删除")}</Button>
              </div>
              {renderResult(source.id)}
            </div>
          ))}
        </div>
      </section>

      <section className="space-y-2 rounded-md border border-line p-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <h3 className="text-[13px] font-medium text-ink">{tr("统一本地词典浏览")}</h3>
          {stats ? <span className="text-[10.5px] text-ink-4">{tr("命中 {count} 条 · {ms} ms", { count: stats.total, ms: stats.elapsedMs })}</span> : null}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-ink-3" />
            <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={tr("搜索词条 / 释义 / 标签")} className="h-8 pl-7 text-[12px]" />
          </div>
          <select aria-label={tr("来源")} value={sourceFilter} onChange={(event) => setSourceFilter(event.target.value)} className="h-8 rounded border border-line bg-surface px-2 text-[11px] text-ink">
            <option value="">{tr("全部来源")}</option>
            {sources.map((source) => <option key={source.sourceId} value={source.sourceId}>{source.sourceName}</option>)}
          </select>
          <select aria-label={tr("分类")} value={categoryFilter} onChange={(event) => setCategoryFilter(event.target.value)} className="h-8 rounded border border-line bg-surface px-2 text-[11px] text-ink">
            <option value="">{tr("全部分类")}</option>
            {["现象", "引用", "修辞", "谐音", "俗语", "缩写"].map((cat) => <option key={cat} value={cat}>{cat}</option>)}
          </select>
          <label className="flex items-center gap-1 text-[11px] text-ink-3">
            <input type="checkbox" checked={dict.hideSensitive === true} onChange={(event) => patchDict({ hideSensitive: event.target.checked })} />
            {tr("隐藏不雅 / 冒犯")}
          </label>
          <Button size="sm" variant="secondary" loading={busy} onClick={() => void loadLocal()}>{tr("检索")}</Button>
        </div>

        <div className="grid gap-2 @min-[720px]/context:grid-cols-2">
          {items.map((item) => (
            <div key={item.id} className="rounded border border-line/60 px-2.5 py-2">
              <div className="flex items-center gap-1.5">
                <span className="min-w-0 flex-1 truncate text-[12.5px] text-ink">{item.phrase}</span>
                <Badge tone="default">{item.sourceName}</Badge>
                {item.category ? <Badge tone="default">{item.category}</Badge> : null}
                {item.year ? <Badge tone="default">{item.year}</Badge> : null}
                {item.profanity ? <Badge tone="danger">{tr("不雅")}</Badge> : null}
                {item.offense ? <Badge tone="danger">{tr("冒犯")}</Badge> : null}
              </div>
              <p className="mt-1 line-clamp-2 text-[11px] text-ink-3">{item.meaning}</p>
              <details className="mt-1">
                <summary className="cursor-pointer text-[10.5px] text-ink-4">{tr("出处与例句")}</summary>
                {item.origin ? <p className="mt-0.5 whitespace-pre-line text-[10.5px] text-ink-3">{item.origin}</p> : null}
                {(item.examples ?? []).map((example, index) => <p key={index} className="mt-0.5 text-[10.5px] text-ink-4">· {example}</p>)}
              </details>
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                {activeNovelId ? (
                  item.inBook ? (
                    <Button size="sm" variant="subtle" disabled icon={<Check className="size-3" />}>{tr("已在本书")}</Button>
                  ) : (
                    <Button size="sm" variant="secondary" icon={<BookPlus className="size-3" />} loading={pullingBookId === item.id} onClick={() => void pullToBook(item)}>
                      {tr("拉入本书")}
                    </Button>
                  )
                ) : item.alreadyImported ? (
                  <span className="px-1.5 text-[11px] text-ink-4">{tr("已收入")}</span>
                ) : (
                  <Button size="sm" variant="secondary" onClick={() => void collect(item)}>{tr("收入梗库")}</Button>
                )}
                {activeNovelId ? (
                  <Button size="sm" variant="ghost" icon={<Sparkles className="size-3" />} onClick={() => useInWriting(item)}>
                    {tr("带入写作")}
                  </Button>
                ) : null}
                <Button size="sm" variant="ghost" onClick={() => void translate(item)}>{tr("拆壳转译")}</Button>
              </div>
            </div>
          ))}
        </div>
      </section>

      <MemeEditorDialog
        open={Boolean(editing)}
        onClose={() => setEditing(null)}
        novelId={activeNovelId ?? ""}
        chapterId={chapterId}
        meme={editing}
        onSaved={() => {
          notifyDataChanged("memes");
          setEditing(null);
          void loadLocal();
        }}
      />
    </div>
  );
}
