"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { BookOpenText, Plus, RotateCcw, Sparkles, TriangleAlert, Upload } from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { Button, ConfirmDialog, EmptyState, useToast } from "@/components/ui/kit";
import { apiDelete, apiGet, apiPost, notifyDataChanged, useApi, useDataChanged } from "@/lib/client/api"; import { formatWords } from "@/lib/ui/cn";
import { useMediaQuery } from "@/lib/ui/hooks"; import { t, useT } from "@/lib/i18n"; import type { Novel } from "@/lib/types";
import { LibraryToolbar } from "@/components/library/LibraryToolbar"; import { NovelGrid, NovelGridSkeleton } from "@/components/library/NovelGrid";
import { CreateNovelDialog } from "@/components/library/CreateNovelDialog"; import { EditNovelDialog } from "@/components/library/EditNovelDialog";
import { ImportDialog } from "@/components/import/ImportDialog"; import { filterAndSortNovels } from "@/components/library/utils";
import { GENRE_ALL, type NovelListItem, type NovelListResponse, type NovelMeta, type SortKey } from "@/components/library/types";

interface NovelTreeResponse { volumes?: { chapters?: unknown[] }[]; looseChapters?: unknown[]; }
type Translate = ReturnType<typeof useT>;

const PAGE_BOX = "yf-library-body mx-auto w-full max-w-6xl px-4 py-6 md:px-8 md:py-8";
const CARD_BOX = "rounded-lg border border-line bg-surface shadow-xs";
const SEARCH_CLASS = "w-full rounded-lg border border-line bg-surface px-3 py-2 text-[14px] text-ink placeholder:text-ink-4 focus:border-line-strong focus:outline-none";

const unwrapNovel = (payload: Novel | { novel: Novel }): Novel => ("novel" in payload ? payload.novel : payload);
const failureText = (cause: unknown): string => (cause instanceof Error ? cause.message : t("操作失败，请稍后再试。"));
const mergeMeta = (novel: NovelListItem, meta: NovelMeta | undefined): NovelListItem => (meta ? {
  ...novel, volumeCount: novel.volumeCount ?? meta.volumeCount, chapterCount: novel.chapterCount ?? meta.chapterCount,
  wordCount: novel.wordCount ?? meta.wordCount, doneChapters: novel.doneChapters ?? meta.doneChapters, lastChapterId: novel.lastChapterId ?? meta.lastChapterId,
} : novel);

function HeaderBar({ busy, count, words, chapters, loading, onDemo, onImport, onCreate, tr }: {
  busy: boolean; count: number; words: number; chapters: number; loading: boolean;
  onDemo: () => void; onImport: () => void; onCreate: () => void; tr: Translate;
}) {
  return (
    <header className="hidden flex-col gap-4 md:flex md:flex-row md:items-end md:justify-between">
      <div>
        <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-ink-3">Library</p>
        <h1 className="mt-1.5 font-serif text-[26px] leading-tight text-ink sm:text-[30px]">{tr("我的书架")}</h1>
        <p className="mt-2 text-[12.5px] text-ink-3">{loading ? tr("正在打开书架…") : <>{tr("共 {count} 部作品", { count })} · {tr("{words} 字", { words: formatWords(words) })} · {tr("{count} 章", { count: chapters })}</>}</p>
      </div>
      <div className="flex items-center gap-2">
        <Button variant="secondary" icon={<Upload className="size-4" />} onClick={onImport} data-yf-import-entry="library">{tr("导入书稿")}</Button>
        <Button variant="secondary" icon={<Sparkles className="size-4" />} onClick={onDemo} loading={busy} className="hidden sm:inline-flex">{tr("示例作品")}</Button>
        <Button variant="primary" icon={<Plus className="size-4" />} onClick={onCreate}>{tr("新建作品")}</Button>
      </div>
    </header>
  );
}

function BlankShelf({ busy, onCreate, onImport, onDemo, tr }: { busy: boolean; onCreate: () => void; onImport: () => void; onDemo: () => void; tr: Translate }) {
  return (
    <div className={CARD_BOX}>
      <EmptyState icon={<BookOpenText className="size-7" />} title={tr("书架还是空的")} description={tr("写一本自己的书，或者先创建示例作品《更漏亭》，看看长篇在易书里长什么样。")}
        action={<div className="flex flex-col gap-2 sm:flex-row">
          <Button variant="primary" icon={<Plus className="size-4" />} onClick={onCreate}>{tr("新建作品")}</Button>
          <Button variant="secondary" icon={<Upload className="size-4" />} onClick={onImport}>{tr("导入书稿")}</Button>
          <Button variant="secondary" icon={<Sparkles className="size-4" />} onClick={onDemo} loading={busy}>{tr("创建示例作品")}</Button>
        </div>} />
    </div>
  );
}

export default function LibraryPage() {
  const router = useRouter(); const { toast } = useToast(); const tr = useT();
  const { data: payload, error: loadError, loading, refresh } = useApi<NovelListResponse>("/api/novels");
  const [keyword, setKeyword] = React.useState(""); const [kind, setKind] = React.useState<string>(GENRE_ALL); const [order, setOrder] = React.useState<SortKey>("recent");
  const [metaMap, setMetaMap] = React.useState<Record<string, NovelMeta>>({});
  const [creating, setCreating] = React.useState(false); const [importing, setImporting] = React.useState(false);
  const [editing, setEditing] = React.useState<NovelListItem | null>(null); const [deleting, setDeleting] = React.useState<NovelListItem | null>(null);
  const [removing, setRemoving] = React.useState(false); const [sampling, setSampling] = React.useState(false);
  const [queryOpen, setQueryOpen] = React.useState(false); const narrow = useMediaQuery("(max-width: 767px)");

  const novels = React.useMemo<NovelListItem[]>(() => (payload?.items ?? []).map((novel) => mergeMeta(novel, metaMap[novel.id])), [payload, metaMap]);

  // 契约已附带汇总字段；这里只对缺失字段做一次兜底补全
  React.useEffect(() => {
    const lacking = (payload?.items ?? []).filter((novel) => novel.wordCount === undefined);
    if (lacking.length === 0) return;
    let cancelled = false;
    void (async () => {
      for (const novel of lacking) {
        try {
          const tree = await apiGet<NovelTreeResponse>(`/api/novels/${novel.id}/tree`);
          if (cancelled) return;
          const volumes = tree.volumes ?? []; const loose = tree.looseChapters ?? [];
          const chapters = volumes.reduce((sum, volume) => sum + (volume.chapters?.length ?? 0), 0) + loose.length;
          const extra: NovelMeta = { volumeCount: volumes.length, chapterCount: chapters, wordCount: novel.wordCount ?? 0, doneChapters: novel.doneChapters ?? 0, lastChapterId: novel.lastChapterId ?? null };
          setMetaMap((previous) => ({ ...previous, [novel.id]: extra }));
        } catch { /* 补全失败保持原样，不影响书架可用性 */ }
      }
    })();
    return () => { cancelled = true; };
  }, [payload]);

  const reloadList = React.useCallback(() => { void refresh(); }, [refresh]);
  useDataChanged(reloadList, ["novels", "chapters"]);

  const visible = React.useMemo(() => filterAndSortNovels(novels, { search: keyword, genre: kind, sort: order }), [novels, keyword, kind, order]);
  const totals = React.useMemo(() => novels.reduce((acc, novel) => ({ words: acc.words + (novel.wordCount ?? 0), chapters: acc.chapters + (novel.chapterCount ?? 0) }), { words: 0, chapters: 0 }), [novels]);

  const makeDemo = async () => {
    setSampling(true);
    try {
      const created = unwrapNovel(await apiPost<Novel | { novel: Novel }>("/api/demo"));
      notifyDataChanged("novels"); await refresh();
      toast({ title: tr("示例作品已创建"), description: tr("《{title}》已放进书架", { title: created.title }), tone: "success" });
    } catch (cause) { toast({ title: tr("创建示例作品失败"), description: failureText(cause), tone: "error" }); } finally { setSampling(false); }
  };

  const removeNovel = async () => {
    if (!deleting) return;
    setRemoving(true);
    try {
      await apiDelete(`/api/novels/${deleting.id}`); notifyDataChanged("novels");
      toast({ title: tr("作品已删除"), description: tr("《{title}》已移除", { title: deleting.title }), tone: "success" });
      setDeleting(null); await refresh();
    } catch (cause) { toast({ title: tr("删除失败"), description: failureText(cause), tone: "error" }); } finally { setRemoving(false); }
  };

  const finishCreate = (novel: Novel) => { setCreating(false); toast({ title: tr("作品已创建"), description: tr("《{title}》可以开始写了", { title: novel.title }), tone: "success" }); router.push(`/novel/${novel.id}`); };
  const finishImport = async (result: { novelId: string }) => { setImporting(false); await refresh(); toast({ title: tr("导入完成"), tone: "success" }); router.push(`/novel/${result.novelId}`); };

  // 窄屏顶栏（AppShell）把书架的高频动作交给页面处理：搜索 / 新建 / 导入 / 示例
  React.useEffect(() => {
    const onAction = (event: Event) => {
      const action = (event as CustomEvent<string>).detail;
      if (action === "search") setQueryOpen(true); else if (action === "create") setCreating(true); else if (action === "import") setImporting(true); else if (action === "demo") void makeDemo();
    };
    window.addEventListener("yanfield:library-action", onAction);
    return () => window.removeEventListener("yanfield:library-action", onAction);
  }, [makeDemo]);

  const hasNovels = (payload?.items ?? []).length > 0;
  const toolbar = (margin: string) => (
    <div className={margin}><LibraryToolbar search={keyword} onSearchChange={setKeyword} genre={kind} onGenreChange={setKind} sort={order} onSortChange={setOrder} count={visible.length} /></div>
  );

  return (
    <AppShell active="library">
      <div className={PAGE_BOX}>
        {/* 窄屏不渲染页头：品牌、搜索、新建、设置都在外壳顶栏一行里 */}
        <HeaderBar busy={sampling} count={novels.length} words={totals.words} chapters={totals.chapters} loading={Boolean(loading && !payload)} onDemo={() => { void makeDemo(); }} onImport={() => setImporting(true)} onCreate={() => setCreating(true)} tr={tr} />

        {queryOpen ? <div className="mt-3 md:hidden"><input type="search" value={keyword} onChange={(event) => setKeyword(event.target.value)} placeholder={tr("搜索作品名、类型或简介")} aria-label={tr("搜索作品")} autoFocus className={SEARCH_CLASS} /></div> : null}

        {/* 作品少时（≤3）窄屏不占位；宽屏照常保留工具栏 */}
        {narrow ? (novels.length > 3 || Boolean(keyword) ? toolbar("mt-4") : null) : toolbar("mt-6")}

        <div className="mt-4">
          {loading && !payload ? <NovelGridSkeleton /> : loadError ? (
            <div className="flex flex-col items-center gap-3 rounded-lg border border-line bg-surface px-6 py-12 text-center shadow-xs">
              <span className="flex size-10 items-center justify-center rounded-full bg-danger/10 text-danger"><TriangleAlert className="size-5" aria-hidden /></span>
              <div><p className="text-[14px] font-medium text-ink">{tr("书架没能打开")}</p><p className="mt-1 text-[12px] text-ink-3">{loadError}</p></div>
              <Button variant="secondary" icon={<RotateCcw className="size-4" />} onClick={reloadList}>{tr("重试")}</Button>
            </div>
          ) : !hasNovels ? (
            <BlankShelf busy={sampling} onCreate={() => setCreating(true)} onImport={() => setImporting(true)} onDemo={() => { void makeDemo(); }} tr={tr} />
          ) : visible.length === 0 ? (
            <div className={CARD_BOX}>
              <EmptyState icon={<BookOpenText className="size-7" />} title={tr("没有匹配的作品")} description={tr("换个关键词，或者清空筛选条件。")}
                action={<Button variant="secondary" onClick={() => { setKeyword(""); setKind(GENRE_ALL); }}>{tr("清空筛选")}</Button>} />
            </div>
          ) : <NovelGrid items={visible} onDelete={setDeleting} onEdit={setEditing} />}
        </div>
      </div>

      <CreateNovelDialog open={creating} onClose={() => setCreating(false)} onCreated={finishCreate} />
      <ImportDialog open={importing} onClose={() => setImporting(false)} defaultTargetMode="new" onImported={(result) => void finishImport(result)} />
      <EditNovelDialog open={editing !== null} novel={editing ?? undefined} onClose={() => setEditing(null)} onSaved={(novel) => { setEditing(null); toast({ title: tr("作品信息已更新"), description: novel.title, tone: "success" }); }} />
      <ConfirmDialog
        open={deleting !== null} title={deleting ? tr("删除《{title}》？", { title: deleting.title }) : tr("删除作品？")}
        description={deleting ? tr("这部作品的所有卷、章节、大纲、设定与故事档案都会被一并删除，无法恢复。") : undefined}
        confirmText={tr("删除作品")} danger loading={removing} onConfirm={() => { void removeNovel(); }} onClose={() => { if (!removing) setDeleting(null); }}
      />
    </AppShell>
  );
}
