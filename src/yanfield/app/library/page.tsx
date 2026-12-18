"use client";

import * as React from "react";
import { BookOpenText, PenLine, Plus, RotateCcw, Sparkles, TriangleAlert, Upload } from "lucide-react";
import { useRouter } from "next/navigation";
import { LibraryToolbar } from "@/components/library/LibraryToolbar";
import { NovelGrid, NovelGridSkeleton } from "@/components/library/NovelGrid";
import { AppShell } from "@/components/layout/AppShell";
import { Button, ConfirmDialog, EmptyState, useToast } from "@/components/ui/kit";
import { CreateNovelDialog } from "@/components/library/CreateNovelDialog";
import { EditNovelDialog } from "@/components/library/EditNovelDialog";
import { ImportDialog } from "@/components/import/ImportDialog";
import { filterAndSortNovels } from "@/components/library/utils";
import {
  editorHref,
  GENRE_ALL,
  type NovelListItem,
  type NovelListResponse,
  type NovelMeta,
  type SortKey,
} from "@/components/library/types";
import { formatWords } from "@/lib/ui/cn";
import { useMediaQuery } from "@/lib/ui/hooks";
import { apiDelete, apiGet, apiPost, notifyDataChanged, useApi, useDataChanged } from "@/lib/client/api";
import { t, useT } from "@/lib/i18n";
import type { Novel } from "@/lib/types";

type Translate = ReturnType<typeof useT>;
type ToastFn = ReturnType<typeof useToast>["toast"];

/** 目录树的响应形状：只取补全汇总数字要用的两段。 */
interface NovelTreeResponse {
  volumes?: { chapters?: unknown[] }[];
  looseChapters?: unknown[];
}

/* ------------------------------------------------------------------ *
 * 提示
 * ------------------------------------------------------------------ */

/** 成功提示：标题必填，说明按需。 */
function notifyOk(toast: ToastFn, title: string, description?: string): void {
  toast({ title, description, tone: "success" });
}

/** 失败提示：标题 + 原因。 */
function notifyFail(toast: ToastFn, title: string, description: string): void {
  toast({ title, description, tone: "error" });
}

/* ------------------------------------------------------------------ *
 * 页面状态机
 * ------------------------------------------------------------------ */

interface ShelfState {
  keyword: string;
  genre: string;
  sort: SortKey;
  searchOpen: boolean;
  creating: boolean;
  importing: boolean;
  sampling: boolean;
  editing: NovelListItem | null;
  deleting: NovelListItem | null;
  removing: boolean;
  metaById: Record<string, NovelMeta>;
}

type Action =
  | { kind: "keyword"; value: string }
  | { kind: "genre"; value: string }
  | { kind: "sort"; value: SortKey }
  | { kind: "clearFilters" }
  | { kind: "searchOpen"; value: boolean }
  | { kind: "creating"; value: boolean }
  | { kind: "importing"; value: boolean }
  | { kind: "sampling"; value: boolean }
  | { kind: "editing"; novel: NovelListItem | null }
  | { kind: "deleting"; novel: NovelListItem | null }
  | { kind: "removing"; value: boolean }
  | { kind: "meta"; id: string; meta: NovelMeta };

const INITIAL: ShelfState = {
  keyword: "",
  genre: GENRE_ALL,
  sort: "recent",
  searchOpen: false,
  creating: false,
  importing: false,
  sampling: false,
  editing: null,
  deleting: null,
  removing: false,
  metaById: {},
};

function reduce(state: ShelfState, action: Action): ShelfState {
  switch (action.kind) {
    case "keyword":
      return { ...state, keyword: action.value };
    case "genre":
      return { ...state, genre: action.value };
    case "sort":
      return { ...state, sort: action.value };
    case "clearFilters":
      return { ...state, keyword: "", genre: GENRE_ALL };
    case "searchOpen":
      return { ...state, searchOpen: action.value };
    case "creating":
      return { ...state, creating: action.value };
    case "importing":
      return { ...state, importing: action.value };
    case "sampling":
      return { ...state, sampling: action.value };
    case "editing":
      return { ...state, editing: action.novel };
    case "deleting":
      return { ...state, deleting: action.novel };
    case "removing":
      return { ...state, removing: action.value };
    case "meta":
      return { ...state, metaById: { ...state.metaById, [action.id]: action.meta } };
  }
}

/* ------------------------------------------------------------------ *
 * 纯函数
 * ------------------------------------------------------------------ */

/** 创建接口可能直接给作品，也可能包一层 `{ novel }`。 */
function pickNovel(payload: Novel | { novel: Novel }): Novel {
  return "novel" in payload ? payload.novel : payload;
}

/** 兜底的失败文案：异常自带 message 时优先用它。 */
function failureText(cause: unknown): string {
  return cause instanceof Error ? cause.message : t("操作失败，请稍后再试。");
}

/** 汇总字段的键；列表没带的那些用目录树算出来的补上。 */
const META_KEYS = ["volumeCount", "chapterCount", "wordCount", "doneChapters", "lastChapterId"] as const;

/** 列表自带汇总字段优先；缺失时用单独拉到的目录树汇总补齐。 */
function withMeta(novel: NovelListItem, meta: NovelMeta | undefined): NovelListItem {
  if (!meta) return novel;
  const merged: NovelListItem = { ...novel };
  for (const key of META_KEYS) {
    if (merged[key] === undefined) {
      Object.assign(merged, { [key]: meta[key] });
    }
  }
  return merged;
}

/** 从目录树里数出卷数与章数（含未分卷的散章）。 */
function countTree(tree: NovelTreeResponse): { volumeCount: number; chapterCount: number } {
  const volumes = tree.volumes ?? [];
  const loose = tree.looseChapters ?? [];
  const nested = volumes.reduce((sum, volume) => sum + (volume.chapters?.length ?? 0), 0);
  return { volumeCount: volumes.length, chapterCount: nested + loose.length };
}

/* ------------------------------------------------------------------ *
 * 局部组件
 * ------------------------------------------------------------------ */

const PAGE_BOX = "yf-library-body mx-auto w-full max-w-6xl px-4 py-6 md:px-8 md:py-8";
const PANEL_BOX = "rounded-2xl border border-line bg-surface shadow-xs";
const SEARCH_BOX =
  "w-full rounded-xl border border-line bg-surface px-3 py-2 text-[14px] text-ink placeholder:text-ink-4 focus:border-line-strong focus:outline-none";

/** 书架概览条里的单个数字。 */
function Figure({ value, label }: { value: string; label: string }) {
  return (
    <span className="flex items-baseline gap-1">
      <span className="font-serif text-[15px] text-ink">{value}</span>
      <span className="text-[11.5px] text-ink-3">{label}</span>
    </span>
  );
}

/**
 * 宽屏页头：标题、概览条与主操作。
 * 窄屏不渲染——品牌、搜索、新建与设置都交给外壳顶栏。
 */
function ShelfHeader({
  busy,
  count,
  words,
  chapters,
  loading,
  resume,
  onResume,
  onDemo,
  onImport,
  onCreate,
  tr,
}: {
  busy: boolean;
  count: number;
  words: number;
  chapters: number;
  loading: boolean;
  resume: NovelListItem | null;
  onResume: (novel: NovelListItem) => void;
  onDemo: () => void;
  onImport: () => void;
  onCreate: () => void;
  tr: Translate;
}) {
  return (
    <header className="hidden flex-col gap-5 md:flex md:flex-row md:items-end md:justify-between">
      <div className="min-w-0">
        <h1 className="font-serif text-[28px] leading-tight text-ink">{tr("我的书架")}</h1>
        <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1">
          {loading ? (
            <span className="text-[12.5px] text-ink-3">{tr("正在打开书架…")}</span>
          ) : (
            <>
              <Figure value={String(count)} label={tr("部作品", { count })} />
              <Figure value={formatWords(words)} label={tr("字", { count: words })} />
              <Figure value={String(chapters)} label={tr("章", { count: chapters })} />
            </>
          )}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2">
        {resume ? (
          <Button variant="secondary" onClick={() => onResume(resume)} icon={<PenLine className="size-4" />}>
            {tr("继续写作")}
          </Button>
        ) : null}
        <Button
          variant="secondary"
          onClick={onImport}
          icon={<Upload className="size-4" />}
          data-yf-import-entry="library"
        >
          {tr("导入书稿")}
        </Button>
        <Button
          variant="secondary"
          onClick={onDemo}
          loading={busy}
          icon={<Sparkles className="size-4" />}
          className="hidden sm:inline-flex"
        >
          {tr("示例作品")}
        </Button>
        <Button variant="primary" onClick={onCreate} icon={<Plus className="size-4" />}>
          {tr("新建作品")}
        </Button>
      </div>
    </header>
  );
}

/** 空书架：给三条起步路径，让第一次进来的人有事可做。 */
function EmptyShelf({
  busy,
  onCreate,
  onImport,
  onDemo,
  tr,
}: {
  busy: boolean;
  onCreate: () => void;
  onImport: () => void;
  onDemo: () => void;
  tr: Translate;
}) {
  return (
    <div className={PANEL_BOX}>
      <EmptyState
        icon={<BookOpenText className="size-7" />}
        description={tr("写一本自己的书，或者先创建示例作品《更漏亭》，看看长篇在易书里长什么样。")}
        title={tr("书架还是空的")}
        action={
          <div className="flex flex-col gap-2 sm:flex-row">
            <Button variant="primary" onClick={onCreate} icon={<Plus className="size-4" />}>
              {tr("新建作品")}
            </Button>
            <Button variant="secondary" onClick={onImport} icon={<Upload className="size-4" />}>
              {tr("导入书稿")}
            </Button>
            <Button variant="secondary" onClick={onDemo} loading={busy} icon={<Sparkles className="size-4" />}>
              {tr("创建示例作品")}
            </Button>
          </div>
        }
      />
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * 页面
 * ------------------------------------------------------------------ */

export default function LibraryPage() {
  const router = useRouter();
  const { toast } = useToast();
  const tr = useT();
  const [state, dispatch] = React.useReducer(reduce, INITIAL);
  const narrow = useMediaQuery("(max-width: 767px)");
  const shelf = useApi<NovelListResponse>("/api/novels");

  const items = shelf.data?.items ?? [];

  const novels = React.useMemo(
    () => items.map((novel) => withMeta(novel, state.metaById[novel.id])),
    [items, state.metaById],
  );

  // 列表没带汇总字段时，逐本拉一次目录树补齐；补不上就保持原样，不影响书架可用
  React.useEffect(() => {
    const lacking = items.filter((novel) => novel.wordCount === undefined);
    if (lacking.length === 0) return;
    let cancelled = false;

    void (async () => {
      for (const novel of lacking) {
        try {
          const tree = await apiGet<NovelTreeResponse>(`/api/novels/${novel.id}/tree`);
          if (cancelled) return;
          const { volumeCount, chapterCount } = countTree(tree);
          dispatch({
            kind: "meta",
            id: novel.id,
            meta: {
              volumeCount,
              chapterCount,
              wordCount: novel.wordCount ?? 0,
              doneChapters: novel.doneChapters ?? 0,
              lastChapterId: novel.lastChapterId ?? null,
            },
          });
        } catch {
          /* 补全失败保持原样 */
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [items]);

  const reload = React.useCallback(() => {
    void shelf.refresh();
  }, [shelf]);
  useDataChanged(reload, ["novels", "chapters"]);

  const visible = React.useMemo(
    () => filterAndSortNovels(novels, { search: state.keyword, genre: state.genre, sort: state.sort }),
    [novels, state.keyword, state.genre, state.sort],
  );

  const totals = React.useMemo(
    () =>
      novels.reduce(
        (sum, novel) => ({
          words: sum.words + (novel.wordCount ?? 0),
          chapters: sum.chapters + (novel.chapterCount ?? 0),
        }),
        { words: 0, chapters: 0 },
      ),
    [novels],
  );

  const makeDemo = React.useCallback(async () => {
    dispatch({ kind: "sampling", value: true });
    try {
      const created = pickNovel(await apiPost<Novel | { novel: Novel }>("/api/demo"));
      notifyDataChanged("novels");
      await shelf.refresh();
      notifyOk(toast, tr("示例作品已创建"), tr("《{title}》已放进书架", { title: created.title }));
    } catch (cause) {
      notifyFail(toast, tr("创建示例作品失败"), failureText(cause));
    } finally {
      dispatch({ kind: "sampling", value: false });
    }
  }, [shelf, toast, tr]);

  const removeNovel = async () => {
    const target = state.deleting;
    if (!target) return;
    dispatch({ kind: "removing", value: true });
    try {
      await apiDelete(`/api/novels/${target.id}`);
      notifyDataChanged("novels");
      notifyOk(toast, tr("作品已删除"), tr("《{title}》已移除", { title: target.title }));
      dispatch({ kind: "deleting", novel: null });
      await shelf.refresh();
    } catch (cause) {
      notifyFail(toast, tr("删除失败"), failureText(cause));
    } finally {
      dispatch({ kind: "removing", value: false });
    }
  };

  // 窄屏顶栏把书架的高频动作交给页面处理：搜索 / 新建 / 导入 / 示例
  React.useEffect(() => {
    const onAction = (event: Event) => {
      const action = (event as CustomEvent<string>).detail;
      if (action === "search") dispatch({ kind: "searchOpen", value: true });
      else if (action === "create") dispatch({ kind: "creating", value: true });
      else if (action === "import") dispatch({ kind: "importing", value: true });
      else if (action === "demo") void makeDemo();
    };
    window.addEventListener("yanfield:library-action", onAction);
    return () => window.removeEventListener("yanfield:library-action", onAction);
  }, [makeDemo]);

  const onCreated = (novel: Novel) => {
    dispatch({ kind: "creating", value: false });
    notifyOk(toast, tr("作品已创建"), tr("《{title}》可以开始写了", { title: novel.title }));
    router.push(`/novel/${novel.id}`);
  };

  const onImported = async (result: { novelId: string }) => {
    dispatch({ kind: "importing", value: false });
    await shelf.refresh();
    notifyOk(toast, tr("导入完成"));
    router.push(`/novel/${result.novelId}`);
  };

  const onSaved = (novel: Novel) => {
    dispatch({ kind: "editing", novel: null });
    notifyOk(toast, tr("作品信息已更新"), novel.title);
  };

  const openCreate = () => dispatch({ kind: "creating", value: true });
  const openImport = () => dispatch({ kind: "importing", value: true });
  const runDemo = () => {
    void makeDemo();
  };

  const toolbar = (margin: string) => (
    <div className={margin}>
      <LibraryToolbar
        count={visible.length}
        sort={state.sort}
        onSortChange={(value) => dispatch({ kind: "sort", value })}
        genre={state.genre}
        onGenreChange={(value) => dispatch({ kind: "genre", value })}
        search={state.keyword}
        onSearchChange={(value) => dispatch({ kind: "keyword", value })}
      />
    </div>
  );

  const body = () => {
    if (shelf.loading && !shelf.data) return <NovelGridSkeleton />;

    if (shelf.error) {
      return (
        <div className="flex flex-col items-center gap-3 rounded-2xl border border-line bg-surface px-6 py-14 text-center">
          <span className="flex size-11 items-center justify-center rounded-2xl bg-danger/10 text-danger">
            <TriangleAlert className="size-5" aria-hidden />
          </span>
          <p className="text-[14px] font-medium text-ink">{tr("书架没能打开")}</p>
          <p className="text-[12px] text-ink-3">{shelf.error}</p>
          <Button variant="secondary" icon={<RotateCcw className="size-4" />} onClick={reload}>
            {tr("重试")}
          </Button>
        </div>
      );
    }

    if (items.length === 0) {
      return (
        <EmptyShelf busy={state.sampling} onCreate={openCreate} onImport={openImport} onDemo={runDemo} tr={tr} />
      );
    }

    if (visible.length === 0) {
      return (
        <div className={PANEL_BOX}>
          <EmptyState
            icon={<BookOpenText className="size-7" />}
            description={tr("换个关键词，或者清空筛选条件。")}
            title={tr("没有匹配的作品")}
            action={
              <Button variant="secondary" onClick={() => dispatch({ kind: "clearFilters" })}>
                {tr("清空筛选")}
              </Button>
            }
          />
        </div>
      );
    }

    return (
      <NovelGrid
        items={visible}
        onEdit={(novel) => dispatch({ kind: "editing", novel })}
        onDelete={(novel) => dispatch({ kind: "deleting", novel })}
      />
    );
  };

  return (
    <AppShell active="library">
      <div className={PAGE_BOX}>
        <ShelfHeader
          busy={state.sampling}
          count={novels.length}
          words={totals.words}
          chapters={totals.chapters}
          loading={Boolean(shelf.loading && !shelf.data)}
          resume={visible[0] ?? null}
          onResume={(novel) => router.push(editorHref(novel.id, novel.lastChapterId))}
          onDemo={runDemo}
          onImport={openImport}
          onCreate={openCreate}
          tr={tr}
        />

        {state.searchOpen ? (
          <div className="mt-3 md:hidden">
            <input
              type="search"
              value={state.keyword}
              onChange={(event) => dispatch({ kind: "keyword", value: event.target.value })}
              placeholder={tr("搜索作品名、类型或简介")}
              aria-label={tr("搜索作品")}
              autoFocus
              className={SEARCH_BOX}
            />
          </div>
        ) : null}

        {/* 作品少时（≤3）窄屏不占位；宽屏照常保留工具栏 */}
        {narrow ? (novels.length > 3 || Boolean(state.keyword) ? toolbar("mt-4") : null) : toolbar("mt-6")}

        <div className="mt-4">{body()}</div>
      </div>

      <CreateNovelDialog
        open={state.creating}
        onClose={() => dispatch({ kind: "creating", value: false })}
        onCreated={onCreated}
      />
      <ImportDialog
        open={state.importing}
        onClose={() => dispatch({ kind: "importing", value: false })}
        defaultTargetMode="new"
        onImported={(result) => void onImported(result)}
      />
      <EditNovelDialog
        open={state.editing !== null}
        novel={state.editing ?? undefined}
        onClose={() => dispatch({ kind: "editing", novel: null })}
        onSaved={onSaved}
      />
      {state.deleting ? (
        <ConfirmDialog
          open
          danger
          loading={state.removing}
          confirmText={tr("删除作品")}
          title={tr("删除《{title}》？", { title: state.deleting.title })}
          description={tr("这部作品的所有卷、章节、大纲、设定与故事档案都会被一并删除，无法恢复。")}
          onConfirm={() => {
            void removeNovel();
          }}
          onClose={() => {
            if (!state.removing) dispatch({ kind: "deleting", novel: null });
          }}
        />
      ) : null}
    </AppShell>
  );
}
