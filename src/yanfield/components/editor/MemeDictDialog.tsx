"use client";

/**
 * 编辑器侧栏 `📖` 本地梗词典浏览弹窗：
 * - 毫秒级检索本地缓存词典（CHIME / 梗吧词典 / 自定义 JSON 源），零自动入库；
 * - 每条词条直达当前书与写作链路：「拉入本书 / 已在本书」「带入写作」「插入正文」「拆壳转译」；
 * - 右上/底部保留「管理词典源」快捷入口，一键跳转设置页拉取或配置外部源。
 */
import * as React from "react";
import { BookPlus, Check, Copy, PenLine, Search, Settings2, Sparkles } from "lucide-react";
import { Badge, Button, Dialog, Input, useToast } from "@/components/ui/kit";
import { apiGet, apiPost, notifyDataChanged } from "@/lib/client/api";
import { useT } from "@/lib/i18n";
import type { Meme } from "@/lib/types";
import {
  buildPullToBookPayload,
  isMemeInBook,
  type LocalDictMemeEntry,
  type WritableMemeSource,
} from "@/lib/memes/book-bridge";
import { openSettingsDialog } from "@/components/settings/open";

interface DictSourceSummary {
  sourceId: string;
  sourceName: string;
  count: number;
  updatedAt: string;
}

const DICT_CATEGORIES = ["现象", "引用", "修辞", "谐音", "俗语", "缩写"];

export function MemeDictDialog({
  open,
  onClose,
  novelId,
  chapterId,
  bookItems,
  onPulledToBook,
  onUseInWriting,
  onInsertToEditor,
  onTranslateMeme,
}: {
  open: boolean;
  onClose: () => void;
  novelId: string;
  chapterId?: string | null;
  bookItems: readonly Meme[];
  onPulledToBook: () => Promise<void> | void;
  onUseInWriting: (source: WritableMemeSource) => void;
  onInsertToEditor: (source: WritableMemeSource) => void;
  onTranslateMeme: (meme: Meme) => void;
}) {
  const tr = useT();
  const { toast } = useToast();
  const [query, setQuery] = React.useState("");
  const [sourceFilter, setSourceFilter] = React.useState("");
  const [categoryFilter, setCategoryFilter] = React.useState("");
  const [hideSensitive, setHideSensitive] = React.useState(false);
  const [sources, setSources] = React.useState<DictSourceSummary[]>([]);
  const [items, setItems] = React.useState<LocalDictMemeEntry[]>([]);
  const [stats, setStats] = React.useState<{ total: number; elapsedMs: number } | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [busyId, setBusyId] = React.useState<string | null>(null);

  const loadLocal = React.useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ page: "1", pageSize: "30", novelId });
      if (query.trim()) params.set("q", query.trim());
      if (sourceFilter) params.set("sourceId", sourceFilter);
      if (categoryFilter) params.set("category", categoryFilter);
      if (hideSensitive) params.set("hideSensitive", "1");
      const data = await apiGet<{
        items: LocalDictMemeEntry[];
        total: number;
        elapsedMs: number;
        sources: DictSourceSummary[];
      }>(`/api/memes/dict/local?${params.toString()}`);
      setItems(data.items ?? []);
      setSources(data.sources ?? []);
      setStats({ total: data.total, elapsedMs: data.elapsedMs });
    } catch {
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, [novelId, query, sourceFilter, categoryFilter, hideSensitive]);

  React.useEffect(() => {
    if (!open) return;
    void loadLocal();
  }, [open, loadLocal]);

  const handlePullToBook = async (item: LocalDictMemeEntry) => {
    if (busyId) return;
    setBusyId(`pull:${item.id}`);
    try {
      await apiPost<Meme>("/api/memes", buildPullToBookPayload({ kind: "dict", item }, novelId));
      setItems((prev) => prev.map((row) => (row.id === item.id ? { ...row, inBook: true } : row)));
      notifyDataChanged("memes");
      await onPulledToBook();
      toast({ title: tr("已拉入本书"), description: `${item.phrase} · ${tr("入库待埋")}`, tone: "success" });
    } catch (error) {
      toast({ title: tr("拉入本书失败"), description: error instanceof Error ? error.message : String(error), tone: "error" });
    } finally {
      setBusyId(null);
    }
  };

  const handleTranslate = async (item: LocalDictMemeEntry) => {
    if (busyId) return;
    setBusyId(`translate:${item.id}`);
    try {
      const created = await apiPost<Meme>("/api/memes", buildPullToBookPayload({ kind: "dict", item }, novelId));
      setItems((prev) => prev.map((row) => (row.id === item.id ? { ...row, inBook: true } : row)));
      notifyDataChanged("memes");
      await onPulledToBook();
      onClose();
      onTranslateMeme(created);
    } catch (error) {
      toast({ title: tr("打开转译失败"), description: error instanceof Error ? error.message : String(error), tone: "error" });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      width={860}
      title={
        <div className="flex flex-wrap items-center gap-2">
          <span>{tr("本地梗词典")}</span>
          {stats ? (
            <span className="text-[11px] font-normal text-ink-4">
              {tr("命中 {count} 条 · {ms} ms", { count: stats.total, ms: stats.elapsedMs })}
            </span>
          ) : null}
        </div>
      }
      description={tr("可直接拉入本书（默认入库待埋），或一键带入写作助手 / 插入当前光标处。")}
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <Button
            size="sm"
            variant="ghost"
            icon={<Settings2 className="size-3.5" />}
            onClick={() => {
              onClose();
              openSettingsDialog("memeDict", { novelId, chapterId: chapterId ?? null });
            }}
          >
            {tr("管理词典源")}
          </Button>
          <Button size="sm" variant="secondary" onClick={onClose}>
            {tr("关闭")}
          </Button>
        </div>
      }
    >
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="relative min-w-[180px] flex-1">
            <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-ink-3" />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={tr("搜索词条 / 释义 / 标签")}
              className="h-8 pl-7 text-[12px]"
            />
          </div>
          <select
            aria-label={tr("来源")}
            value={sourceFilter}
            onChange={(event) => setSourceFilter(event.target.value)}
            className="h-8 rounded border border-line bg-surface px-2 text-[11px] text-ink"
          >
            <option value="">{tr("全部来源")}</option>
            {sources.map((source) => (
              <option key={source.sourceId} value={source.sourceId}>
                {source.sourceName}
              </option>
            ))}
          </select>
          <select
            aria-label={tr("分类")}
            value={categoryFilter}
            onChange={(event) => setCategoryFilter(event.target.value)}
            className="h-8 rounded border border-line bg-surface px-2 text-[11px] text-ink"
          >
            <option value="">{tr("全部分类")}</option>
            {DICT_CATEGORIES.map((cat) => (
              <option key={cat} value={cat}>
                {cat}
              </option>
            ))}
          </select>
          <label className="flex items-center gap-1 text-[11px] text-ink-3">
            <input
              type="checkbox"
              checked={hideSensitive}
              onChange={(event) => setHideSensitive(event.target.checked)}
            />
            {tr("隐藏不雅 / 冒犯")}
          </label>
          <Button size="sm" variant="secondary" loading={loading} onClick={() => void loadLocal()}>
            {tr("检索")}
          </Button>
        </div>

        <div className="scroll-thin max-h-[58vh] overflow-y-auto pr-0.5">
          {loading && items.length === 0 ? (
            <p className="py-8 text-center text-[12px] text-ink-4">{tr("加载中…")}</p>
          ) : items.length === 0 ? (
            <p className="py-8 text-center text-[12px] text-ink-4">{tr("未匹配到本地词典词条，可切换关键词或前往「管理词典源」拉取词库。")}</p>
          ) : (
            <div className="grid gap-2 sm:grid-cols-2">
              {items.map((item) => {
                const inBook = Boolean(item.inBook) || isMemeInBook({ phrase: item.phrase, sourceEntryId: item.id }, bookItems, novelId);
                return (
                  <div key={item.id} className="flex flex-col rounded border border-line/70 bg-surface-2/25 px-2.5 py-2">
                    <div className="flex items-center gap-1.5">
                      <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-ink">{item.phrase}</span>
                      <Badge tone="default">{item.sourceName}</Badge>
                      {item.category ? <Badge tone="default">{item.category}</Badge> : null}
                      {item.year ? <Badge tone="default">{item.year}</Badge> : null}
                      {item.profanity ? <Badge tone="danger">{tr("不雅")}</Badge> : null}
                      {item.offense ? <Badge tone="danger">{tr("冒犯")}</Badge> : null}
                    </div>
                    <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-ink-3">{item.meaning}</p>
                    {item.origin || (item.examples?.length ?? 0) > 0 ? (
                      <details className="mt-1">
                        <summary className="cursor-pointer text-[10.5px] text-ink-4">{tr("出处与例句")}</summary>
                        {item.origin ? <p className="mt-0.5 whitespace-pre-line text-[10.5px] text-ink-3">{item.origin}</p> : null}
                        {(item.examples ?? []).map((example, index) => (
                          <p key={index} className="mt-0.5 text-[10.5px] text-ink-4">
                            · {example}
                          </p>
                        ))}
                      </details>
                    ) : null}
                    <div className="mt-2 flex flex-wrap items-center gap-1 pt-1">
                      {inBook ? (
                        <Button size="sm" variant="subtle" disabled icon={<Check className="size-3" />}>
                          {tr("已在本书")}
                        </Button>
                      ) : (
                        <Button
                          size="sm"
                          variant="secondary"
                          icon={<BookPlus className="size-3" />}
                          loading={busyId === `pull:${item.id}`}
                          onClick={() => void handlePullToBook(item)}
                        >
                          {tr("拉入本书")}
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="ghost"
                        icon={<Sparkles className="size-3" />}
                        onClick={() => {
                          onUseInWriting({ kind: "dict", item });
                          onClose();
                        }}
                      >
                        {tr("带入写作")}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        icon={<PenLine className="size-3" />}
                        onClick={() => {
                          onInsertToEditor({ kind: "dict", item });
                          onClose();
                        }}
                      >
                        {tr("插入正文")}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        icon={<Copy className="size-3" />}
                        loading={busyId === `translate:${item.id}`}
                        onClick={() => void handleTranslate(item)}
                      >
                        {tr("拆壳转译")}
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </Dialog>
  );
}
